import { createServer, type IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { chiffrer } from "../src/server/mkt/coffre";
import { mesurerVolumes, projeter, texteMesure } from "../src/server/mkt/volumes-recherche";
import { outil } from "../src/server/mkt/outils";
import { CATALOGUE } from "../src/server/mkt/catalogue";

const MCC = "3409334872", CLIENT = "1112223333";
const mot = (m: string, n: number, bas: number | null, haut: number | null) => ({ mot: m, recherches_mois: n, concurrence: null, cpc_bas_eur: bas, cpc_haut_eur: haut, variantes: [] });

describe("volumes de recherche : entonnoir", () => {
  it("marché étroit : le nombre de recherches limite, pas le budget", () => {
    const p = projeter([mot("déclarant en douane", 390, 1.5, 4.5), mot("sous traitance douane", 10, 2, 6)], 500);
    // 400 recherches × 50 % affichées × 5 % de clics = 10 clics ; 500 € achèteraient ~165 clics à ~3 €.
    expect(p).toMatchObject({ recherches_mois: 400, clics_marche: 10, clics: 10, limite: "marché" });
    expect(p.cpc_moyen_eur).toBeCloseTo(3.03, 2);
    expect(p.depense_eur).toBe(30);
    expect(p.leads).toBe(0.4);
    expect(p.budget_utile_eur).toBe(30);
    expect(p.mois_par_client).toBe(20);
  });
  it("marché large : le budget limite", () => {
    const p = projeter([mot("logiciel comptable", 40_000, 2, 6)], 300);
    expect(p).toMatchObject({ clics_budget: 75, clics: 75, limite: "budget", depense_eur: 300, leads: 3, cout_par_lead_eur: 100 });
  });
  it("sans prix de clic connu : le dit, ne divise pas par zéro", () => {
    const p = projeter([mot("x", 100, null, null)], 300);
    expect(p).toMatchObject({ limite: "prix du clic inconnu", cpc_moyen_eur: null, cout_par_lead_eur: null, budget_utile_eur: null });
  });
  it("indisponible : le texte interdit d'inventer", () => {
    expect(texteMesure({ statut: "acces_en_attente", motif: "accès de base en attente" })).toMatch(/N'invente aucun volume/);
  });
  it("outil accordé au chercheur de marché, au stratège et à l'expert Google Ads", () => {
    for (const s of ["market-researcher", "marketing-strategist", "google-ads-expert"]) expect(CATALOGUE.find((a) => a.slug === s)!.outils).toContain("volumes_recherche");
  });
});

/** Faux Google : planificateur de mots clés (historique + idées), zones ; refus « accès d'essai » à la demande. */
function fauxGoogle() {
  const etat = { essai: false, appels: [] as { chemin: string; corps: Record<string, unknown> }[] };
  const lire = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => ok(s)); });
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const brut = await lire(req);
    const json = (code: number, d: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(d)); };
    const corps = brut ? JSON.parse(brut) : {};
    etat.appels.push({ chemin: u.pathname, corps });
    if (req.headers.authorization !== "Bearer G1" || req.headers["login-customer-id"] !== MCC) return json(401, { error: { message: "non autorisé" } });
    if (u.pathname === `/v26/customers/${CLIENT}/googleAds:search`) return json(200, { results: [{ geoTargetConstant: { resourceName: "geoTargetConstants/2312", name: "Guadeloupe" } }] });
    if (etat.essai) return json(403, { error: { code: 403, status: "PERMISSION_DENIED", message: "The caller does not have permission",
      details: [{ errors: [{ errorCode: { authorizationError: "DEVELOPER_TOKEN_NOT_APPROVED" }, message: "This method is not allowed for use with explorer access. Please apply for basic or standard access." }] }] } });
    const fr = (corps.geoTargetConstants as string[])[0] === "geoTargetConstants/2250";
    if (u.pathname === `/v26/customers/${CLIENT}:generateKeywordHistoricalMetrics`) return json(200, { results: [
      { text: "déclarant en douane", closeVariants: ["déclarant en douane", "declarant en douane"], keywordMetrics: { avgMonthlySearches: fr ? "390" : "10", competition: "LOW", lowTopOfPageBidMicros: "1500000", highTopOfPageBidMicros: "4500000" } },
      { text: "sous traitance douane", keywordMetrics: { avgMonthlySearches: fr ? "10" : "0" } },
    ] });
    if (u.pathname === `/v26/customers/${CLIENT}:generateKeywordIdeas`) return json(200, { results: [
      { text: "declarant en douane", keywordIdeaMetrics: { avgMonthlySearches: "390" } }, // variante déjà comptée : écartée
      { text: "formation déclarant en douane", keywordIdeaMetrics: { avgMonthlySearches: fr ? "880" : "20", competition: "MEDIUM" } },
      { text: "rien", keywordIdeaMetrics: { avgMonthlySearches: "0" } },
      { text: "declarant douanes", keywordIdeaMetrics: { avgMonthlySearches: "390" } }, // recherche différente (sans « en ») : gardée
      { text: "Déclarants en douane", keywordIdeaMetrics: { avgMonthlySearches: "390" } }, // pluriel et majuscule : déjà comptée
    ] });
    return json(404, { error: { message: `inconnu ${u.pathname}` } });
  });
  return { srv, etat, demarrer: () => new Promise<string>((ok) => srv.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(srv.address() as { port: number }).port}`))) };
}

describe.skipIf(!ADMIN_URL)("volumes de recherche : contre un faux Google", () => {
  let b: BaseTest;
  let go: ReturnType<typeof fauxGoogle>;
  beforeAll(async () => {
    go = fauxGoogle();
    const base = await go.demarrer();
    Object.assign(process.env, { GOOGLE_ADS_API_URL: base, GOOGLE_ADS_CLIENT_ID: "id-g", GOOGLE_ADS_CLIENT_SECRET: "secret-g", GOOGLE_ADS_LOGIN_CUSTOMER_ID: "340-933-4872", MKT_CLE_COFFRE: randomBytes(32).toString("base64") });
    b = await creerBaseTest();
    const [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    const dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`insert into mkt.connexions (departement_id, fournisseur, mode, libelle, statut, compte_externe, jetons_chiffres, jeton_expire_le)
                values (${dep}, 'google_ads', 'live', 'Google Ads', 'active', ${CLIENT}, ${chiffrer(JSON.stringify({ access_token: "G1", refresh_token: "GR1" }))}, now() + interval '1 hour')`;
  }, 120_000);
  afterAll(async () => { go?.srv.close(); await b?.fermer(); });

  it("accès d'essai : « accès en attente », aucun chiffre", async () => {
    go.etat.essai = true;
    const m = await mesurerVolumes({ mots: ["déclarant en douane"], zones: ["France"], budget_mensuel_eur: 500 }, b.sql);
    expect(m.statut).toBe("acces_en_attente");
    go.etat.essai = false;
  });

  it("mesure par zone : mots demandés (variantes regroupées), idées voisines, entonnoir avec le budget réparti, puis cache", async () => {
    const m = await mesurerVolumes({ mots: ["Déclarant en douane", "sous traitance douane"], zones: ["France", "Guadeloupe"], budget_mensuel_eur: 500 }, b.sql);
    if (m.statut !== "mesure") throw new Error(m.motif);
    expect(m.zones.map((z) => [z.zone, z.projection.recherches_mois])).toEqual([["France", 400], ["Guadeloupe", 10]]);
    expect(m.zones[0].idees.map((i) => i.mot)).toEqual(["formation déclarant en douane", "declarant douanes"]);
    expect(m.zones[0].projection).toMatchObject({ limite: "marché", clics: 10 });
    const corps = go.etat.appels.filter((a) => a.chemin.endsWith(":generateKeywordHistoricalMetrics"))[1].corps;
    expect(corps).toMatchObject({ keywords: ["déclarant en douane", "sous traitance douane"], language: "languageConstants/1002", geoTargetConstants: ["geoTargetConstants/2250"], keywordPlanNetwork: "GOOGLE_SEARCH" });
    const texte = texteMesure(m);
    expect(texte).toMatch(/## France : 400 recherches par mois/);
    expect(texte).toMatch(/## Guadeloupe : 10 recherches par mois/);
    expect(texte).toMatch(/limite : marché/);
    expect(texte).toMatch(/concurrence faible/);
    expect(texte).toMatch(/Hypothèses \(à dire au propriétaire\) : annonce affichée sur 50 %/);
    const n = go.etat.appels.length;
    await mesurerVolumes({ mots: ["déclarant en douane", "sous traitance douane"], zones: ["France", "Guadeloupe"], budget_mensuel_eur: 1000 }, b.sql);
    expect(go.etat.appels.length).toBe(n); // même mesure dans la journée : Google n'est pas rappelé
  });

  it("outil d'agent : décrit son usage (décider avant de dépenser)", () => {
    expect(outil("volumes_recherche")!.description).toMatch(/avant d'y mettre de l'argent/);
  });
});
