import { createServer, type IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, echoue, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, traiter } from "../src/server/mkt/orchestrateur";
import { approuverCampagne, brancherConnexionCampagnes, proposerCampagnes, synchroniserReelles, totaux } from "../src/server/mkt/campagnes";
import { dechiffrer } from "../src/server/mkt/coffre";
import { actualiserComptes, choisirCompte, demarrerConnexion, terminerConnexion } from "../src/server/mkt/connexions-regies";
import { essaiRegie } from "../src/server/mkt/essai-regies";
import { jetonValide } from "../src/server/mkt/jetons-regies";
import { dateGoogle } from "../src/server/mkt/regie-google";
import "../src/server/mkt/executeurs";

const MCC = "3409334872", CLIENT = "1112223333";

/** Faux Google Ads : OAuth, recherche GAQL, mutations ; garde chaque demande reçue. */
function fauxGoogle() {
  const recus: { chemin: string; corps: Record<string, unknown>; mcc?: string }[] = [];
  const etat = { sansCompte: false, jeton: "G1", refresh: "GR1", statut: "PAUSED", stats: [] as { d: string; imp: number; cl: number; micros: string; conv?: number }[] };
  const lire = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => ok(s)); });
  let n = 0;
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const brut = await lire(req);
    const json = (code: number, d: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(d)); };
    if (u.pathname === "/token") {
      const p = Object.fromEntries(new URLSearchParams(brut));
      if (p.client_secret !== "secret-g") return json(401, { error: "invalid_client" });
      if (p.grant_type === "authorization_code" && p.code === "bon") return json(200, { access_token: "G1", expires_in: 3599, refresh_token: "GR1", scope: "https://www.googleapis.com/auth/adwords" });
      if (p.grant_type === "refresh_token" && p.refresh_token === etat.refresh) { etat.jeton = "G2"; return json(200, { access_token: "G2", expires_in: 3599 }); }
      return json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
    }
    const corps = brut ? JSON.parse(brut) : {};
    recus.push({ chemin: u.pathname, corps, mcc: req.headers["login-customer-id"] as string });
    if (req.headers.authorization !== `Bearer ${etat.jeton}`) return json(401, { error: { code: 401, status: "UNAUTHENTICATED", message: "Request had invalid authentication credentials." } });
    if (req.headers["login-customer-id"] !== MCC) return json(403, { error: { status: "PERMISSION_DENIED", message: "login-customer-id manquant" } });
    if (u.pathname === "/v26/customers:listAccessibleCustomers") return json(200, { resourceNames: [`customers/${MCC}`, etat.sansCompte ? "customers/8300915878" : `customers/${CLIENT}`] });
    const m = u.pathname.match(/^\/v26\/customers\/(\d+)\/(.+)$/);
    if (!m) return json(404, { error: { message: "inconnu" } });
    const [, client, act] = m;
    if (client === "8300915878") return json(403, { error: { code: 403, status: "PERMISSION_DENIED", message: "The caller does not have permission",
      details: [{ errors: [{ errorCode: { authorizationError: "CUSTOMER_NOT_ENABLED" }, message: "The customer account can't be accessed because it is not yet enabled or has been deactivated." }] }] } });
    if (act === "googleAds:search") {
      const q = String(corps.query);
      if (q.includes("FROM customer_client")) return json(200, { results: [
        ...(etat.sansCompte ? [] : [{ customerClient: { id: CLIENT, descriptiveName: "Isoligne", currencyCode: "EUR", manager: false, status: "ENABLED", timeZone: "Europe/Paris" } }]),
        { customerClient: { id: MCC, descriptiveName: "LUNA admin", currencyCode: "EUR", manager: true, status: "ENABLED", timeZone: "Europe/Paris" } }] });
      if (q.includes("FROM geo_target_constant")) return json(200, { results: [
        { geoTargetConstant: { resourceName: "geoTargetConstants/20321", name: "Brittany" } }, { geoTargetConstant: { resourceName: "geoTargetConstants/20330", name: "Ile-de-France" } }] });
      if (q.includes("metrics.")) return json(200, { results: etat.stats.map((s) => ({ segments: { date: s.d }, metrics: { impressions: String(s.imp), clicks: String(s.cl), costMicros: s.micros, conversions: s.conv ?? 0 } })) });
      if (q.includes("campaign.advertising_channel_type")) return json(200, { results: [{ campaign: { status: etat.statut, advertisingChannelType: "SEARCH" }, campaignBudget: { amountMicros: "1000000" } }] });
      if (q.includes("FROM campaign_criterion")) return json(200, { results: [{ campaignCriterion: { type: "LOCATION" } }, { campaignCriterion: { type: "LOCATION" } }, { campaignCriterion: { type: "LANGUAGE" } }, { campaignCriterion: { type: "KEYWORD" } }] });
      if (q.includes("FROM ad_group_criterion")) return json(200, { results: [{ adGroupCriterion: { keyword: { text: "essai bh technique" } } }] });
      if (q.includes("FROM ad_group_ad")) return json(200, { results: [{ adGroupAd: { ad: { id: "1" } } }] });
      if (q.includes("campaign.status")) return json(200, { results: [{ campaign: { status: etat.statut } }] });
      return json(400, { error: { message: `requête inattendue ${q}` } });
    }
    const r = act.match(/^(\w+):mutate$/);
    if (!r) return json(404, { error: { message: "inconnu" } });
    const ops = corps.operations as { create?: unknown; update?: { status?: string } }[];
    if (r[1] === "campaigns" && ops[0].update?.status) etat.statut = ops[0].update.status;
    // Comme Google : journées entières seulement.
    const cree = ops[0].create as { startDateTime?: string; endDateTime?: string } | undefined;
    if (r[1] === "campaigns" && cree && (!cree.startDateTime?.endsWith(" 00:00:00") || !cree.endDateTime?.endsWith(" 23:59:59")))
      return json(400, { error: { message: "DATE_RANGE_ERROR_START_TIME_MUST_BE_THE_START_OF_A_DAY" } });
    return json(200, { results: ops.map(() => ({ resourceName: `customers/${client}/${r[1]}/${500 + ++n}` })) });
  });
  return { srv, recus, etat, demarrer: () => new Promise<string>((ok) => srv.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(srv.address() as { port: number }).port}`))) };
}

describe("Google Ads : dates", () => {
  it("écrit la date au format Google, dans le fuseau du compte", () => {
    expect(dateGoogle(new Date("2026-11-02T23:30:00Z"), "Europe/Paris")).toBe("2026-11-03 00:30:00");
  });
});

describe.skipIf(!ADMIN_URL)("mkt : Google Ads réel, contre un faux Google", () => {
  let b: BaseTest;
  let go: ReturnType<typeof fauxGoogle>;
  let admin = "", dep = "";
  const vider = async () => { for (let i = 0; i < 40 && (await traiter("w", b.sql)); i++); };
  const plan = {
    nom: "Visibilité IA — recherche", objectif: "demandes de diagnostic",
    ciblage: { mots_cles: [{ texte: "visibilité chatgpt entreprise", correspondance: "expression" }, { texte: "audit geo site", correspondance: "exacte" }], mots_cles_negatifs: ["gratuit", "emploi"], zones: ["France", "Bretagne"], langues: ["français"] },
    budget_quotidien_eur: 10, duree_jours: 5,
    creations: [{ titres: ["Votre site lu par ChatGPT", "Audit de visibilité IA", "Isoligne"], descriptions: ["Voyez ce que les IA disent de votre offre.", "Diagnostic en 2 minutes."], url_finale: "https://isoligne.com/audit" }],
    cible_qualification: { secteurs: ["Logiciels et SaaS"], tailles: [], fonctions: ["Marketing"] },
    regles_arret: { cout_par_lead_max_eur: 150, depense_max_eur: 500, ctr_min_pct: 1 },
  };
  const mission = async () => (await b.sql`insert into mkt.missions (departement_id, type, titre, cree_par_type) values (${dep}, 'agent', 'plan Google', 'systeme') returning id, departement_id`)[0] as { id: string; departement_id: string };

  beforeAll(async () => {
    go = fauxGoogle();
    const base = await go.demarrer();
    Object.assign(process.env, { GOOGLE_ADS_API_URL: base, GOOGLE_OAUTH_URL: `${base}/auth`, GOOGLE_TOKEN_URL: `${base}/token`, GOOGLE_ADS_CLIENT_ID: "id-g", GOOGLE_ADS_CLIENT_SECRET: "secret-g",
      GOOGLE_ADS_LOGIN_CUSTOMER_ID: "340-933-4872", GOOGLE_ADS_REDIRECT_URI: "https://bh.test/api/mkt/google/retour", MKT_CLE_COFFRE: randomBytes(32).toString("base64") });
    brancherReveil(async () => {});
    b = await creerBaseTest();
    brancherConnexionCampagnes(() => b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", canaux_retenus: [{ canal: "Recherche Google", moyens: ["google_ads"], budget_mensuel_eur: 300 }] } as never)}, 30000)`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values (${dep}, 'Recherche Google', 'allocation', 30000, '*******')`;
  }, 120_000);
  afterAll(async () => { go?.srv.close(); await b?.fermer(); });

  it("connexion : autorisation hors ligne demandée ; sans compte, on attend ; compte créé ensuite, relu sans réautoriser et choisi d'office", async () => {
    const url = new URL(await demarrerConnexion({ id: admin }, dep, b.sql, "google_ads"));
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/adwords");
    expect(url.searchParams.get("access_type")).toBe("offline");
    go.etat.sansCompte = true;
    expect(await terminerConnexion(admin, url.searchParams.get("state")!, "bon", b.sql)).toEqual({ soc: "isoligne", statut: "a_choisir" });
    // Compte créé mais pas encore activé chez Google (facturation) : montré avec son motif, non choisissable.
    const [att] = await b.sql`select comptes_disponibles from mkt.connexions where departement_id = ${dep} and fournisseur = 'google_ads' and mode = 'live'`;
    expect(att.comptes_disponibles).toMatchObject([{ id: "8300915878", nom: "Compte 830-091-5878", statut: "NON_ACTIVE" }]);
    await echoue(choisirCompte({ id: admin }, dep, "8300915878", b.sql, "google_ads"), /pas encore activé chez Google Ads : terminez sa configuration \(facturation\)/);
    expect(await actualiserComptes({ id: admin }, dep, b.sql, "google_ads")).toBe(1);
    go.etat.sansCompte = false; // le compte vient d'être créé sous le compte administrateur
    expect(await actualiserComptes({ id: admin }, dep, b.sql, "google_ads")).toBe(1);
    const [cx] = await b.sql`select * from mkt.connexions where departement_id = ${dep} and fournisseur = 'google_ads' and mode = 'live'`;
    expect(cx).toMatchObject({ statut: "active", compte_externe: CLIENT, devise: "EUR" });
    expect(cx.comptes_disponibles.map((c: { id: string }) => c.id)).toEqual([CLIENT]); // le compte administrateur n'est pas proposé
    expect(JSON.parse(dechiffrer(cx.jetons_chiffres))).toEqual({ access_token: "G1", refresh_token: "GR1" });
    expect(go.recus.every((r) => r.mcc === MCC)).toBe(true);
  });

  it("essai à blanc : campagne de recherche créée EN PAUSE, relue, jamais activée, puis supprimée avec son budget", async () => {
    await b.sql`update mkt.connexions set page_arrivee = 'https://isoligne.com/' where departement_id = ${dep} and fournisseur = 'google_ads'`;
    const avant = go.recus.length;
    const r = await essaiRegie({ id: admin }, dep, "google_ads", b.sql);
    expect(r.etapes.filter((e) => !e.ok)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.etapes.find((e) => e.etape === "relecture chez Google")!.detail).toBe("campagne PAUSED (SEARCH), 1 €/jour, 2 zones, 1 langue, 1 mot-clé, 1 annonce");
    const faits = go.recus.slice(avant);
    const camp = faits.find((x) => x.chemin.endsWith("campaigns:mutate"))!.corps as { operations: { create: { status: string; name: string } }[] };
    expect(camp.operations[0].create).toMatchObject({ status: "PAUSED" });
    expect(camp.operations[0].create.name).toMatch(/^\[ESSAI BH, ne pas activer\]/);
    // Jamais d'activation ; suppression de la campagne puis du budget.
    expect(faits.some((x) => JSON.stringify(x.corps).includes('"ENABLED"') && x.chemin.endsWith("campaigns:mutate"))).toBe(false);
    const retraits = faits.filter((x) => JSON.stringify(x.corps).includes('"remove"')).map((x) => x.chemin.split("/").pop());
    expect(retraits).toEqual(["campaigns:mutate", "campaignBudgets:mutate"]);
  });

  it("campagne proposée en réel ; approbation → campagne créée EN PAUSE, complète, puis activée", async () => {
    const depart = go.recus.length;
    await proposerCampagnes(b.sql, await mission(), { resume: "", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [], donnees: { campagnes: [plan] } } as never, "google_ads");
    const [c] = await b.sql`select id, simulation, objectif_regie from mkt.campagnes where departement_id = ${dep}`;
    expect(c).toMatchObject({ simulation: false, objectif_regie: "SEARCH" });
    await echoue(approuverCampagne({ id: admin }, c.id, b.sql), /publicité politique/);
    await approuverCampagne({ id: admin }, c.id, b.sql, { nonPolitique: true });
    await vider();
    const [x] = await b.sql`select * from mkt.campagnes where id = ${c.id}`;
    expect(x.motif_statut).toBeNull();
    expect(x.statut).toBe("active");
    expect(x.id_externe).toMatch(/^customers\/1112223333\/campaigns\/\d+$/);
    const mut = (r: string) => go.recus.slice(depart).filter((q) => q.chemin.endsWith(`/${r}:mutate`)).map((q) => q.corps.operations as Record<string, unknown>[]);
    expect(mut("campaignBudgets")[0][0]).toMatchObject({ create: { amountMicros: "10000000", deliveryMethod: "STANDARD", explicitlyShared: false } });
    const [creation] = mut("campaigns")[0];
    expect(creation.create).toMatchObject({ status: "PAUSED", advertisingChannelType: "SEARCH", targetSpend: {}, containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false } });
    // Journées entières seulement (Google refuse sinon : DATE_RANGE_ERROR_START_TIME_MUST_BE_THE_START_OF_A_DAY).
    const cr = creation.create as { startDateTime: string; endDateTime: string };
    expect(cr.startDateTime).toMatch(/^\d{4}-\d{2}-\d{2} 00:00:00$/);
    expect(cr.endDateTime).toMatch(/^\d{4}-\d{2}-\d{2} 23:59:59$/);
    expect(cr.endDateTime >= cr.startDateTime).toBe(true);
    const criteres = mut("campaignCriteria")[0].map((o) => o.create as Record<string, unknown>);
    expect(criteres).toEqual(expect.arrayContaining([
      expect.objectContaining({ location: { geoTargetConstant: "geoTargetConstants/2250" } }),
      expect.objectContaining({ location: { geoTargetConstant: "geoTargetConstants/20321" } }), // Bretagne = « Brittany » chez Google
      expect.objectContaining({ language: { languageConstant: "languageConstants/1002" } }),
      expect.objectContaining({ negative: true, keyword: { text: "gratuit", matchType: "BROAD" } }),
    ]));
    expect(mut("adGroupCriteria")[0].map((o) => (o.create as { keyword: unknown }).keyword)).toEqual([
      { text: "visibilité chatgpt entreprise", matchType: "PHRASE" }, { text: "audit geo site", matchType: "EXACT" }]);
    const annonce = (mut("adGroupAds")[0][0].create as { ad: { finalUrls: string[]; responsiveSearchAd: { headlines: { text: string }[] } } }).ad;
    expect(annonce.finalUrls).toEqual([expect.stringMatching(/^https:\/\/isoligne\.com\/audit\?utm_source=google&utm_medium=cpc&utm_campaign=visibilite-ia-recherche-[0-9a-f]{8}$/)]);
    expect(annonce.responsiveSearchAd.headlines).toHaveLength(3);
    const maj = mut("campaigns").slice(1).map((o) => o[0]);
    expect(maj).toEqual([{ update: { resourceName: x.id_externe, status: "ENABLED" }, updateMask: "status" }]);
    const avant = go.recus.length;
    await vider();
    expect(go.recus.length).toBe(avant); // une reprise ne recrée rien
  });

  it("statistiques relues (coût en micros), pause sur Google au montant approuvé ; jeton d'une heure renouvelé", async () => {
    const [c] = await b.sql`select id, debut_le, connexion_id from mkt.campagnes where departement_id = ${dep}`;
    const j1 = dateGoogle(new Date(c.debut_le), "Europe/Paris").slice(0, 10);
    const j2 = dateGoogle(new Date(new Date(c.debut_le).getTime() + 86400_000), "Europe/Paris").slice(0, 10);
    await b.sql`update mkt.connexions set jeton_expire_le = now() + interval '2 minutes' where id = ${c.connexion_id}`;
    go.etat.stats = [{ d: j1, imp: 300, cl: 12, micros: "9870000", conv: 1 }];
    expect(await synchroniserReelles(b.sql)).toBe(1);
    expect(go.etat.jeton).toBe("G2"); // renouvelé avant l'appel
    const m = await b.sql`select jour, clics, depense_cents::int as d, leads from mkt.metriques where campagne_id = ${c.id}`;
    expect(m.map((r) => [r.jour, r.clics, r.d, r.leads])).toEqual([[1, 12, 987, 1]]);
    go.etat.stats = [{ d: j1, imp: 300, cl: 12, micros: "9870000" }, { d: j2, imp: 2000, cl: 70, micros: "41000000" }];
    await b.sql`update mkt.campagnes set derniere_lecture_le = null where id = ${c.id}`;
    await synchroniserReelles(b.sql);
    const [x] = await b.sql`select statut, motif_statut from mkt.campagnes where id = ${c.id}`;
    expect(x).toMatchObject({ statut: "en_pause" });
    expect(x.motif_statut).toMatch(/budget approuvé atteint \(50\.87 €\)/);
    expect(go.etat.statut).toBe("PAUSED");
    expect((await totaux(b.sql, c.id)).depense_eur).toBe(50.87);
    // Renouvellement refusé : compte « à reconnecter ».
    go.etat.refresh = "autre";
    await b.sql`update mkt.connexions set jeton_expire_le = now() where id = ${c.connexion_id}`;
    await expect(jetonValide(b.sql, c.connexion_id)).rejects.toThrow(/expired or revoked/);
    expect((await b.sql`select statut from mkt.connexions where id = ${c.connexion_id}`)[0].statut).toBe("a_reconnecter");
  });
});
