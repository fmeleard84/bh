import { createServer, type IncomingMessage, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, echoue, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, traiter } from "../src/server/mkt/orchestrateur";
import { brancherConnexionCampagnes, approuverCampagne, arreterCampagne, basculerEnReel, libererReliquat, proposerCampagnes, synchroniserReelles, totaux } from "../src/server/mkt/campagnes";
import { chiffrer, dechiffrer } from "../src/server/mkt/coffre";
import { essaiRegie } from "../src/server/mkt/essai-regies";
import { choisirCompte, deconnecter, demarrerConnexion, lienSuivi, terminerConnexion } from "../src/server/mkt/connexions-regies";
import { comptes, traduireCiblage } from "../src/server/mkt/regie-linkedin";
import { jetonValide } from "../src/server/mkt/jetons-regies";
import "../src/server/mkt/executeurs";

/**
 * Faux LinkedIn : reproduit les réponses de la Marketing API (OAuth, comptes, référentiels de
 * ciblage, groupes, campagnes, images, créations, mises à jour partielles, statistiques) et garde
 * chaque demande reçue pour vérifier ce que BH envoie vraiment.
 */
interface Recu { methode: string; chemin: string; restli?: string; corps: unknown; jeton?: string }
function fauxLinkedin() {
  const recus: Recu[] = [];
  const etat = { jetonValide: "A1", refreshValide: "R1", statutCampagne: "DRAFT", stats: [] as { d: string; imp: number; cl: number; cout: string; leads?: number }[], comptes: 1, pages: false };
  let base = "";
  const lire = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => ok(s)); });
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const brut = await lire(req);
    let corps: unknown = brut;
    try { corps = brut ? JSON.parse(brut) : null; } catch { corps = Object.fromEntries(new URLSearchParams(brut)); }
    const jeton = req.headers.authorization?.replace("Bearer ", "");
    recus.push({ methode: req.method!, chemin: u.pathname + u.search, restli: req.headers["x-restli-method"] as string | undefined, corps, jeton });
    const json = (code: number, d: unknown, h: Record<string, string> = {}) => { res.writeHead(code, { "content-type": "application/json", ...h }); res.end(d === undefined ? "" : JSON.stringify(d)); };

    if (u.pathname === "/oauth/v2/accessToken") {
      const p = corps as Record<string, string>;
      if (p.client_secret !== "secret-test") return json(401, { error: "invalid_client" });
      if (p.grant_type === "authorization_code" && p.code === "bon") return json(200, { access_token: "A1", expires_in: 5184000, refresh_token: "R1", refresh_token_expires_in: 31536000, scope: "r_ads,rw_ads" });
      if (p.grant_type === "refresh_token" && p.refresh_token === etat.refreshValide) { etat.jetonValide = "A2"; return json(200, { access_token: "A2", expires_in: 5184000, refresh_token: "R1", refresh_token_expires_in: 30000000 }); }
      return json(400, { error: "invalid_request", error_description: "The provided authorization grant or refresh token is invalid, expired or revoked" });
    }
    if (u.pathname === "/visuel.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(Buffer.from([137, 80, 78, 71])); }
    if (u.pathname === "/televersement") return json(201, undefined);
    if (!u.pathname.startsWith("/rest/")) return json(404, { message: "inconnu" });
    if (jeton !== etat.jetonValide) return json(401, { message: "Invalid access token", code: "INVALID_ACCESS_TOKEN" });
    if (req.headers["linkedin-version"] !== "202610" || req.headers["x-restli-protocol-version"] !== "2.0.0") return json(400, { message: "en-têtes de version manquants" });
    const p = u.pathname.slice(5);

    if (p === "/adAccountUsers") return json(200, { elements: [{ account: "urn:li:sponsoredAccount:5001", role: "ACCOUNT_BILLING_ADMIN" }, { account: "urn:li:sponsoredAccount:5002", role: etat.comptes > 1 ? "CAMPAIGN_MANAGER" : "VIEWER" }] });
    if (p === "/organizationsLookup") {
      if (!etat.pages) return json(403, { message: "Not enough permissions to access: organizationsLookup.BATCH_GET" });
      if (u.searchParams.get("ids") !== "List(777,888)") return json(400, { message: "ids attendus List(777,888)" });
      return json(200, { results: { 777: { localizedName: "Isoligne", id: 777 }, 888: { localizedName: "Pim-Bim", id: 888 } }, statuses: {}, errors: {} });
    }
    if (p === "/adAccounts/5001") return json(200, { name: "Isoligne", currency: "EUR", reference: "urn:li:organization:777", status: "ACTIVE" });
    if (p === "/adAccounts/5002") return json(200, { name: "Autre", currency: "EUR", reference: "urn:li:organization:888", status: "ACTIVE" });
    if (p === "/adTargetingEntities") {
      const f = u.searchParams.get("facet")!.split(":").pop();
      const q = u.searchParams.get("query") ?? "";
      if (u.searchParams.get("q") === "adTargetingFacet") {
        const listes: Record<string, [string, string][]> = {
          seniorities: [["1", "Unpaid"], ["3", "Entry"], ["4", "Senior"], ["5", "Manager"], ["6", "Director"], ["7", "VP"], ["8", "CXO"], ["9", "Partner"], ["10", "Owner"]],
          jobFunctions: [["15", "Marketing"], ["25", "Sales"], ["13", "Information Technology"], ["10", "Finance"], ["18", "Operations"]],
          staffCountRanges: [["(11,50)", "11-50"], ["(51,200)", "51-200"], ["(201,500)", "201-500"], ["(501,1000)", "501-1000"]],
        };
        const prefixe: Record<string, string> = { seniorities: "seniority", jobFunctions: "function", staffCountRanges: "staffCountRange" };
        return json(200, { elements: (listes[f!] ?? []).map(([id, name]) => ({ urn: `urn:li:${prefixe[f!]}:${id}`, name, facetUrn: `urn:li:adTargetingFacet:${f}` })) });
      }
      if (f === "locations") return json(200, { elements: q === "France" ? [{ urn: "urn:li:geo:105015875", name: "France" }, { urn: "urn:li:geo:1", name: "France-Ville" }] : [] });
      if (f === "industries") return json(200, { elements: q === "Inexistant" ? [] : [{ urn: `urn:li:industry:${q.length}`, name: q }] });
      return json(200, { elements: [] });
    }
    if (p === "/adAccounts/5001/adCampaignGroups" && req.method === "POST") {
      // Comme LinkedIn : 100 € minimum par groupe de campagnes.
      if (Number((corps as { totalBudget?: { amount?: string } }).totalBudget?.amount) < 100) return json(400, { message: "/CampaignGroup/totalBudget/amount value cannot be lower than 100.00", code: "FIELD_VALUE_TOO_LOW" });
      return json(201, undefined, { "x-restli-id": "9001" });
    }
    if (p === "/adAccounts/5001/adCampaigns" && req.method === "POST") return json(201, undefined, { "x-restli-id": "8001" });
    if (p === "/images" ) return json(200, { value: { uploadUrl: `${base}/televersement`, image: "urn:li:image:IMG1", uploadUrlExpiresAt: 0 } });
    // Comme LinkedIn : réponse d'action, identifiant dans le corps, sans en-tête x-restli-id.
    if (p === "/adAccounts/5001/creatives") return json(200, { value: { creative: "urn:li:sponsoredCreative:7001" } });
    if (req.method === "DELETE" || req.headers["x-restli-method"] === "DELETE") return json(204, undefined);
    if (p === "/adAccounts/5001/creatives/urn%3Ali%3AsponsoredCreative%3A7001") return json(200, { intendedStatus: "DRAFT", isServing: false, content: { reference: "urn:li:share:66" } });
    if (p === "/adAccounts/5001/adCampaignGroups/9001") return json(200, { status: "DRAFT", totalBudget: { amount: "100.00", currencyCode: "EUR" } });
    if (req.headers["x-restli-method"] === "PARTIAL_UPDATE") {
      const st = (corps as { patch: { $set: { status?: string } } }).patch.$set.status;
      if (p === "/adAccounts/5001/adCampaigns/8001" && st) etat.statutCampagne = st;
      return json(204, undefined);
    }
    if (p === "/adAccounts/5001/adCampaigns/8001") return json(200, { status: etat.statutCampagne, name: "x", dailyBudget: { amount: "10.00", currencyCode: "EUR" },
      politicalIntent: "NOT_POLITICAL", associatedEntity: "urn:li:organization:777", targetingCriteria: { include: { and: [{}, {}, {}, {}] } } });
    if (p === "/adAnalytics") return json(200, { elements: etat.stats.map((s) => { const [y, m, d] = s.d.split("-").map(Number); return { dateRange: { start: { year: y, month: m, day: d }, end: { year: y, month: m, day: d } }, impressions: s.imp, clicks: s.cl, costInLocalCurrency: s.cout, oneClickLeads: s.leads ?? 0, pivotValues: ["urn:li:sponsoredCampaign:8001"] }; }) });
    return json(404, { message: `route inconnue ${p}` });
  });
  return { srv, recus, etat, demarrer: () => new Promise<string>((ok) => srv.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`; ok(base); })) };
}

describe("coffre des jetons et liens de suivi", () => {
  it("chiffre, refuse un jeton modifié ou une autre clé", () => {
    process.env.MKT_CLE_COFFRE = randomBytes(32).toString("base64");
    const c = chiffrer("jeton-secret");
    expect(c).not.toContain("jeton-secret");
    expect(dechiffrer(c)).toBe("jeton-secret");
    const [v, iv, tag, d] = c.split(".");
    expect(() => dechiffrer([v, iv, tag, d.slice(0, -2) + (d.endsWith("A") ? "BB" : "AA")].join("."))).toThrow();
    process.env.MKT_CLE_COFFRE = randomBytes(32).toString("base64");
    expect(() => dechiffrer(c)).toThrow();
  });
  it("ajoute les paramètres de suivi à la page d'arrivée", () => {
    expect(lienSuivi("https://isoligne.com/audit?x=1", "Logistique — démo IA")).toBe("https://isoligne.com/audit?x=1&utm_source=linkedin&utm_medium=paid&utm_campaign=logistique-demo-ia");
  });
});

describe.skipIf(!ADMIN_URL)("mkt : LinkedIn Ads réel, contre un faux LinkedIn", () => {
  let b: BaseTest;
  let li: ReturnType<typeof fauxLinkedin>;
  let base = "";
  let admin = "";
  let dep = "";
  const vider = async () => { for (let i = 0; i < 40 && (await traiter("w", b.sql)); i++); };
  const plan = {
    nom: "Logistique — démo IA", objectif: "rendez-vous de démonstration",
    ciblage: { fonctions: ["Marketing", "Direction générale"], seniorites: ["Directeur"], secteurs: ["Logiciels et SaaS", "Transport et logistique"], tailles: ["51-200", "201-500"], zones: ["France"] },
    budget_quotidien_eur: 20, duree_jours: 5,
    creations: [{ titre: "Ce que ChatGPT dit de votre offre", texte: "Les assistants IA lisent votre site avant vos prospects.", appel_action: "Voir le diagnostic" }],
    regles_arret: { cout_par_lead_max_eur: 200, depense_max_eur: 500, ctr_min_pct: 0.1 },
  };
  const livrable = { resume: "", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [], donnees: { campagnes: [plan] } };
  const mission = async () => (await b.sql`insert into mkt.missions (departement_id, type, titre, cree_par_type) values (${dep}, 'agent', 'plan LinkedIn', 'systeme') returning id, departement_id`)[0] as { id: string; departement_id: string };

  beforeAll(async () => {
    li = fauxLinkedin();
    base = await li.demarrer();
    Object.assign(process.env, { LINKEDIN_API_URL: base, LINKEDIN_OAUTH_URL: base, LINKEDIN_CLIENT_ID: "id-test", LINKEDIN_CLIENT_SECRET: "secret-test",
      LINKEDIN_REDIRECT_URI: "https://bh.test/api/mkt/linkedin/retour", MKT_CLE_COFFRE: randomBytes(32).toString("base64"), MKT_LECTURE_REGIE_MINUTES: "60" });
    brancherReveil(async () => {});
    b = await creerBaseTest();
    brancherConnexionCampagnes(() => b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update hub.societes set site = 'isoligne.com' where code = 'isoligne'`;
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", canaux_retenus: [{ canal: "LinkedIn Ads", moyens: ["linkedin_ads"], budget_mensuel_eur: 200 }] } as never)}, 20000)`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values (${dep}, 'LinkedIn Ads', 'allocation', 20000, '*******')`;
  }, 120_000);
  afterAll(async () => { li?.srv.close(); await b?.fermer(); });

  it("sans compte connecté, la campagne proposée reste simulée", async () => {
    await proposerCampagnes(b.sql, await mission(), livrable as never);
    const [c] = await b.sql`select simulation, objectif_regie from mkt.campagnes where departement_id = ${dep}`;
    expect(c).toMatchObject({ simulation: true, objectif_regie: null });
  });

  it("connexion OAuth : état vérifié, jetons chiffrés et illisibles par l'application, compte unique choisi d'office", async () => {
    const url = new URL(await demarrerConnexion({ id: admin }, dep, b.sql));
    expect(url.pathname).toBe("/oauth/v2/authorization");
    expect(url.searchParams.get("redirect_uri")).toBe("https://bh.test/api/mkt/linkedin/retour");
    expect(url.searchParams.get("scope")).toContain("rw_ads");
    const etat = url.searchParams.get("state")!;
    await echoue(terminerConnexion(admin, "etat-inconnu", "bon", b.sql), /expirée ou inconnue/);
    const r = await terminerConnexion(admin, etat, "bon", b.sql);
    expect(r).toEqual({ soc: "isoligne", statut: "active" });
    await echoue(terminerConnexion(admin, etat, "bon", b.sql), /expirée ou inconnue/); // un état ne sert qu'une fois
    const [cx] = await b.sql`select * from mkt.connexions where departement_id = ${dep} and mode = 'live'`;
    expect(cx).toMatchObject({ statut: "active", compte_externe: "5001", devise: "EUR", organisation: "urn:li:organization:777", page_arrivee: "https://isoligne.com/" });
    expect(cx.jetons_chiffres).not.toMatch(/A1|R1/);
    expect(JSON.parse(dechiffrer(cx.jetons_chiffres))).toEqual({ access_token: "A1", refresh_token: "R1" });
    await echoue(b.commeApp(admin, (tx) => tx`select jetons_chiffres from mkt.connexions`), /permission denied/);
    const [vue] = await b.commeApp(admin, (tx) => tx`select statut, libelle from mkt.connexions where mode = 'live'`);
    expect(vue.libelle).toContain("Isoligne");
  });

  it("une campagne simulée déjà proposée peut passer sur le compte réel ; l'approbation exige la confirmation « non politique »", async () => {
    const [c] = await b.sql`select id from mkt.campagnes where departement_id = ${dep}`;
    await basculerEnReel({ id: admin }, c.id, b.sql);
    const [x] = await b.sql`select c.simulation, c.objectif_regie, a.perimetre from mkt.campagnes c join mkt.approbations a on a.id = c.approbation_id where c.id = ${c.id}`;
    expect(x).toMatchObject({ simulation: false, objectif_regie: "WEBSITE_VISIT" });
    expect(x.perimetre).toMatchObject({ mode: "live", compte: "5001" });
    await echoue(approuverCampagne({ id: admin }, c.id, b.sql), /publicité politique/);
    expect((await b.sql`select count(*)::int as n from mkt.actions_externes`)[0].n).toBe(0);
  });

  it("une nouvelle proposition est créée d'emblée en réel ; approbation → brouillon complet sur LinkedIn → relecture → activation", async () => {
    await b.sql`delete from mkt.campagnes where departement_id = ${dep}`;
    await proposerCampagnes(b.sql, await mission(), livrable as never);
    const [c] = await b.sql`select id, simulation from mkt.campagnes where departement_id = ${dep}`;
    expect(c.simulation).toBe(false);
    await b.sql`update mkt.campagnes set visuels = ${b.sql.json([{ format: "linkedin-single", images: [{ url: `${base}/visuel.png` }] }] as never)}, visuels_statut = 'prets' where id = ${c.id}`;
    await approuverCampagne({ id: admin }, c.id, b.sql, { nonPolitique: true });
    await vider();
    const [x] = await b.sql`select * from mkt.campagnes where id = ${c.id}`;
    expect(x.motif_statut).toBeNull();
    expect(x).toMatchObject({ statut: "active", groupe_externe: "9001", id_externe: "8001", non_politique_confirme: true });
    expect(x.creations_externes).toEqual([{ index: 0, id: "7001", vignette: "urn:li:image:IMG1" }]);

    const post = (fin: string) => li.recus.filter((r) => r.methode === "POST" && !r.restli && r.chemin.split("?")[0].endsWith(fin));
    const [g] = post("/adCampaignGroups");
    expect(g.corps).toMatchObject({ account: "urn:li:sponsoredAccount:5001", status: "DRAFT", totalBudget: { amount: "100.00", currencyCode: "EUR" } });
    const [k] = post("/adCampaigns");
    const corps = k.corps as Record<string, unknown>;
    expect(corps).toMatchObject({ campaignGroup: "urn:li:sponsoredCampaignGroup:9001", status: "DRAFT", objectiveType: "WEBSITE_VISIT", optimizationTargetType: "MAX_CLICK",
      politicalIntent: "NOT_POLITICAL", offsiteDeliveryEnabled: false, dailyBudget: { amount: "20.00", currencyCode: "EUR" }, associatedEntity: "urn:li:organization:777" });
    const et = (corps.targetingCriteria as { include: { and: { or: Record<string, string[]> }[] } }).include.and.map((x) => x.or);
    expect(et).toContainEqual({ "urn:li:adTargetingFacet:locations": ["urn:li:geo:105015875"] }); // « France », pas « France-Ville »
    expect(et).toContainEqual({ "urn:li:adTargetingFacet:interfaceLocales": ["urn:li:locale:fr_FR"] });
    // Marketing OU dirigeant (direction générale) dans un même « ou » ; la séniorité « Directeur » ne restreint pas les dirigeants.
    expect(et).toContainEqual({ "urn:li:adTargetingFacet:jobFunctions": ["urn:li:function:15"], "urn:li:adTargetingFacet:seniorities": ["urn:li:seniority:8", "urn:li:seniority:10"] });
    expect(et).toContainEqual({ "urn:li:adTargetingFacet:staffCountRanges": ["urn:li:staffCountRange:(51,200)", "urn:li:staffCountRange:(201,500)"] });
    const [cr] = post("/creatives");
    const article = (cr.corps as { creative: { inlineContent: { post: { author: string; content: { article: { source: string; thumbnail: string } } } }; intendedStatus: string } }).creative;
    expect(article.intendedStatus).toBe("DRAFT");
    expect(article.inlineContent.post.author).toBe("urn:li:organization:777");
    expect(article.inlineContent.post.content.article.source).toMatch(/^https:\/\/isoligne\.com\/\?utm_source=linkedin&utm_medium=paid&utm_campaign=logistique-demo-ia-[0-9a-f]{8}$/);
    expect(article.inlineContent.post.content.article.thumbnail).toBe("urn:li:image:IMG1");
    // Activation dans l'ordre : création, groupe, campagne.
    const majs = li.recus.filter((r) => r.restli === "PARTIAL_UPDATE").map((r) => `${r.chemin.split("/").slice(-2, -1)[0]}:${JSON.stringify(r.corps)}`);
    expect(majs).toEqual([
      `creatives:{"patch":{"$set":{"intendedStatus":"ACTIVE"}}}`,
      `adCampaignGroups:{"patch":{"$set":{"status":"ACTIVE"}}}`,
      `adCampaigns:{"patch":{"$set":{"status":"ACTIVE"}}}`,
    ]);
    const actions = await b.sql`select capacite, mode from mkt.actions_externes where campagne_id = ${c.id} order by cree_le`;
    expect(actions.map((a) => `${a.capacite}:${a.mode}`)).toEqual(["creer_brouillon:live", "activer:live"]);
    const [res] = await b.sql`select simulation from mkt.budget_mouvements where reference = ${`campagne:${c.id}`} and type = 'reservation'`;
    expect(res.simulation).toBe(false);
    // Une reprise ne recrée rien.
    const avant = li.recus.length;
    await vider();
    expect(li.recus.length).toBe(avant);
  });

  it("statistiques réelles relues, dépense consolidée sans double compte ; pause automatique au budget approuvé, demandée à LinkedIn", async () => {
    const [c] = await b.sql`select id, debut_le from mkt.campagnes where departement_id = ${dep}`;
    const j1 = new Date(c.debut_le).toISOString().slice(0, 10);
    const j2 = new Date(new Date(c.debut_le).getTime() + 86400_000).toISOString().slice(0, 10);
    li.etat.stats = [{ d: j1, imp: 1200, cl: 9, cout: "14.50" }];
    expect(await synchroniserReelles(b.sql)).toBe(1);
    expect(await synchroniserReelles(b.sql)).toBe(0); // relue au plus une fois par heure
    li.etat.stats = [{ d: j1, imp: 1300, cl: 10, cout: "15.20" }, { d: j2, imp: 900, cl: 6, cout: "12.00", leads: 1 }];
    await b.sql`update mkt.campagnes set derniere_lecture_le = null where id = ${c.id}`;
    await synchroniserReelles(b.sql);
    const m = await b.sql`select jour, impressions, depense_cents::int as d, leads, simulation from mkt.metriques where campagne_id = ${c.id} order by jour`;
    expect(m.map((x) => [x.jour, x.impressions, x.d, x.leads, x.simulation])).toEqual([[1, 1300, 1520, 0, false], [2, 900, 1200, 1, false]]);
    const [cons] = await b.sql`select sum(montant_cents)::int as c, bool_or(simulation) as sim from mkt.budget_mouvements where reference like ${`campagne:${c.id}:j%`} and type = 'consommation'`;
    expect(cons).toEqual({ c: 2720, sim: false });
    expect((await b.sql`select statut from mkt.campagnes where id = ${c.id}`)[0].statut).toBe("active");

    li.etat.stats.push({ d: j2, imp: 0, cl: 0, cout: "0" });
    li.etat.stats = [{ d: j1, imp: 1300, cl: 10, cout: "15.20" }, { d: j2, imp: 4000, cl: 30, cout: "85.00" }];
    await b.sql`update mkt.campagnes set derniere_lecture_le = null where id = ${c.id}`;
    await synchroniserReelles(b.sql);
    const [x] = await b.sql`select statut, motif_statut from mkt.campagnes where id = ${c.id}`;
    expect(x.statut).toBe("en_pause");
    expect(x.motif_statut).toMatch(/budget approuvé atteint/);
    expect(li.etat.statutCampagne).toBe("PAUSED");
    expect((await totaux(b.sql, c.id)).depense_eur).toBe(100.2);
    await echoue(arreterCampagne({ id: admin }, c.id, b.sql), /n'est pas active/);
  });

  it("jeton renouvelé avant expiration ; renouvellement refusé → compte « à reconnecter », sans rien casser", async () => {
    const [cx] = await b.sql`select id from mkt.connexions where departement_id = ${dep} and mode = 'live'`;
    await b.sql`update mkt.connexions set jeton_expire_le = now() + interval '2 days' where id = ${cx.id}`;
    expect(await jetonValide(b.sql, cx.id)).toBe("A2");
    const [apres] = await b.sql`select jeton_expire_le > now() + interval '50 days' as long from mkt.connexions where id = ${cx.id}`;
    expect(apres.long).toBe(true);
    li.etat.refreshValide = "autre";
    await b.sql`update mkt.connexions set jeton_expire_le = now() + interval '1 day' where id = ${cx.id}`;
    await expect(jetonValide(b.sql, cx.id)).rejects.toThrow(/invalid|expired|revoked/i);
    const [r] = await b.sql`select statut, derniere_erreur from mkt.connexions where id = ${cx.id}`;
    expect(r.statut).toBe("a_reconnecter");
    // Une nouvelle autorisation rétablit le compte déjà choisi.
    li.etat.refreshValide = "R1"; li.etat.jetonValide = "A1";
    const etat = new URL(await demarrerConnexion({ id: admin }, dep, b.sql)).searchParams.get("state")!;
    expect(await terminerConnexion(admin, etat, "bon", b.sql)).toEqual({ soc: "isoligne", statut: "active" });
  });

  it("lancement bloqué (ciblage introuvable) : campagne en erreur, rien créé sur LinkedIn, budget réservé une seule fois puis rendu", async () => {
    const avant = li.recus.filter((r) => r.methode === "POST").length;
    const plan2 = { ...plan, nom: "Secteur absent", ciblage: { ...plan.ciblage, secteurs: ["Inexistant"] } };
    await proposerCampagnes(b.sql, await mission(), { ...livrable, donnees: { campagnes: [plan2] } } as never);
    const [c] = await b.sql`select id from mkt.campagnes where nom = 'Secteur absent'`;
    await approuverCampagne({ id: admin }, c.id, b.sql, { nonPolitique: true });
    await vider();
    await vider();
    const [x] = await b.sql`select statut, motif_statut, groupe_externe from mkt.campagnes where id = ${c.id}`;
    expect(x).toMatchObject({ statut: "erreur", groupe_externe: null });
    expect(x.motif_statut).toMatch(/ciblage introuvable sur LinkedIn : secteur « Inexistant »/);
    expect(li.recus.filter((r) => r.methode === "POST").length).toBe(avant); // rien envoyé à LinkedIn
    const res = await b.sql`select count(*)::int as n from mkt.budget_mouvements where reference = ${`campagne:${c.id}`} and type = 'reservation'`;
    expect(res[0].n).toBe(1);
    await libererReliquat(b.sql, c.id);
    const [solde] = await b.sql`select sum(case when type = 'reservation' then montant_cents when type = 'liberation' then -montant_cents else 0 end)::int as s
                                from mkt.budget_mouvements where reference like ${`campagne:${c.id}%`}`;
    expect(solde.s).toBe(0);
  });

  it("comptes : le nom de la page entreprise quand LinkedIn le donne, sinon rien (l'écran montre un lien)", async () => {
    li.etat.comptes = 2;
    expect((await comptes("A1")).map((c) => c.page)).toEqual([null, null]);
    li.etat.pages = true;
    expect((await comptes("A1")).map((c) => [c.id, c.page])).toEqual([["5001", "Isoligne"], ["5002", "Pim-Bim"]]);
    li.etat.pages = false; li.etat.comptes = 1;
  });

  it("essai à blanc : campagne complète créée en brouillon, relue, JAMAIS activée, puis supprimée ; rapport gardé", async () => {
    li.etat.statutCampagne = "DRAFT";
    const avant = li.recus.length;
    const r = await essaiRegie({ id: admin }, dep, "linkedin_ads", b.sql);
    expect(r.etapes.filter((e) => !e.ok)).toEqual([]);
    expect(r).toMatchObject({ ok: true, nettoye: true });
    expect(r.etapes.map((e) => e.etape)).toEqual(["autorisation", "ciblage", "groupe de campagnes", "campagne", "visuel", "annonce", "relecture chez LinkedIn", "lecture des statistiques", "suppression"]);
    expect(r.etapes.find((e) => e.etape === "relecture chez LinkedIn")!.detail).toMatch(/campagne DRAFT, groupe DRAFT \(plafond 100.00 EUR\), annonce DRAFT.*4 critères.*déclarée non politique, page conforme/);
    const faits = li.recus.slice(avant);
    // Aucune activation : pas une seule mise à jour d'état vers ACTIVE.
    expect(faits.filter((x) => x.restli === "PARTIAL_UPDATE")).toEqual([]);
    expect(faits.filter((x) => x.methode === "DELETE").map((x) => x.chemin.split("/").slice(-2).join("/"))).toEqual(
      ["creatives/urn%3Ali%3AsponsoredCreative%3A7001", "adCampaigns/8001", "adCampaignGroups/9001", "rest/posts/urn%3Ali%3Ashare%3A66"].map((x) => x.replace("rest/", "rest/")).map((x) => x.split("/").slice(-2).join("/")));
    const groupe = faits.find((x) => x.methode === "POST" && x.chemin.endsWith("/adCampaignGroups"))!.corps as { status: string; totalBudget: { amount: string }; name: string };
    expect(groupe).toMatchObject({ status: "DRAFT", totalBudget: { amount: "100.00" } });
    expect(groupe.name).toMatch(/^\[ESSAI BH, ne pas activer\] isoligne/);
    const [cx] = await b.sql`select dernier_essai from mkt.connexions where departement_id = ${dep} and fournisseur = 'linkedin_ads' and mode = 'live' and statut <> 'revoquee'`;
    expect(cx.dernier_essai).toMatchObject({ ok: true, regie: "linkedin_ads" });
  });

  it("ciblage : une valeur introuvable chez LinkedIn est nommée ; choix du compte et déconnexion contrôlés", async () => {
    const t = await traduireCiblage("A1", { zones: ["France", "Atlantide"], secteurs: ["Inexistant"] });
    expect(t.introuvables).toEqual(["zone « Atlantide »", "secteur « Inexistant »"]);
    await echoue(choisirCompte({ id: admin }, dep, "5002", b.sql), /pas accessible/);
    await deconnecter({ id: admin }, dep, b.sql);
    const [cx] = await b.sql`select statut, jetons_chiffres from mkt.connexions where departement_id = ${dep} and mode = 'live'`;
    expect(cx).toEqual({ statut: "revoquee", jetons_chiffres: null });
  });
});
