import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, echoue, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil } from "../src/server/mkt/orchestrateur";
import { approuverCampagne, brancherConnexionCampagnes, proposerCampagnes, totaux } from "../src/server/mkt/campagnes";
import { codeCampagne, lienSuivi } from "../src/server/mkt/connexions-regies";
import { campagneDe, creerCleEntree, departementParCle, recevoirEvenement, retirerEssai, validerEvenement, type EvenementSite } from "../src/server/mkt/entree-leads";
import { verifierCablage } from "../src/server/mkt/cablage";
import "../src/server/mkt/executeurs";

describe.skipIf(!ADMIN_URL)("mkt : entrée des leads du site (lead, rendez-vous, client, signal d'intérêt) et câblage des pages", () => {
  let b: BaseTest;
  let admin = "", dep = "", camp = "", cle = "";
  let page: Server, base = "";
  let avecScript = false;

  beforeAll(async () => {
    brancherReveil(async () => {});
    b = await creerBaseTest();
    brancherConnexionCampagnes(() => b.sql);
    (globalThis as { __sys?: unknown }).__sys = b.sql; // la route d'entrée utilise sysSql()
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    [{ id: camp }] = await b.sql`insert into mkt.campagnes (departement_id, plateforme, nom, objectif, ciblage, creations, regles_arret, budget_quotidien_cents, duree_jours, simulation, statut)
                                 values (${dep}, 'google_ads', 'Démos Isoligne — recherche', 'o', '{}', '[]', '{}', 2000, 10, false, 'active') returning id`;
    // Une fausse page d'arrivée : avec ou sans le script d'origine.
    page = createServer((req, res) => {
      res.writeHead(req.url?.startsWith("/absente") ? 404 : 200, { "content-type": "text/html" });
      res.end(`<html><head>${avecScript ? '<script defer src="/origine.js"></script>' : ""}</head><body><a href="/rdv">rdv</a></body></html>`);
    });
    base = await new Promise<string>((ok) => page.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(page.address() as { port: number }).port}`)));
  }, 120_000);
  afterAll(async () => { page?.close(); await b?.fermer(); });

  it("le lien d'une annonce porte la campagne sans ambiguïté (nom lisible + identifiant court)", async () => {
    const code = codeCampagne("Démos Isoligne — recherche", camp);
    expect(code).toMatch(/^demos-isoligne-recherche-[0-9a-f]{8}$/);
    expect(new URL(lienSuivi("https://isoligne.com/", "Démos Isoligne — recherche", "google", camp)).searchParams.get("utm_campaign")).toBe(code);
    expect(await campagneDe(b.sql, dep, code)).toBe(camp);
    expect(await campagneDe(b.sql, dep, "demos-isoligne-recherche")).toBe(camp); // anciens liens : nom seul
    expect(await campagneDe(b.sql, dep, "autre-chose-1234abcd")).toBeNull();
  });

  it("demande contrôlée : e-mail obligatoire sauf pour un signal d'intérêt, origine nettoyée", () => {
    expect(validerEvenement({ type: "lead", ref: "x" })).toMatch(/e-mail/);
    expect(validerEvenement({ type: "autre", ref: "x" })).toMatch(/type attendu/);
    expect(validerEvenement({ type: "interet" })).toMatch(/référence/);
    const e = validerEvenement({ type: "interet", ref: "a1", origine: { source: "google", campagne: "x<script>" } }) as EvenementSite;
    expect(e.origine).toEqual({ source: "google", medium: null, campagne: null });
  });

  it("clé d'entrée : seule son empreinte est gardée ; mauvaise clé ou mauvaise société refusées", async () => {
    cle = await creerCleEntree(b.sql, dep);
    expect(cle).toMatch(/^bhl_/);
    const [r] = await b.sql`select cle_empreinte from mkt.entrees_leads where departement_id = ${dep}`;
    expect(r.cle_empreinte).not.toContain(cle);
    expect(await departementParCle(b.sql, "isoligne", cle)).toBe(dep);
    expect(await departementParCle(b.sql, "isoligne", `${cle}x`)).toBeNull();
    expect(await departementParCle(b.sql, "autre", cle)).toBeNull();
  });

  it("parcours : test anonyme (intérêt) → e-mail laissé (lead) → rendez-vous (le même lead avance) → souscription (client) ; rejouable", async () => {
    const origine = { source: "google", medium: "cpc", campagne: codeCampagne("Démos Isoligne — recherche", camp) };
    await recevoirEvenement(dep, { type: "interet", ref: "audit:1", domaine: "exemple.fr", origine }, b.sql);
    const l1 = await recevoirEvenement(dep, { type: "lead", ref: "contact:1", email: "marie@exemple.fr", domaine: "exemple.fr", message: "Rapport", origine }, b.sql);
    expect(l1).toMatchObject({ statut: "enregistre", campagne_id: camp, etape: "nouveau" });
    expect(await recevoirEvenement(dep, { type: "lead", ref: "contact:1", email: "marie@exemple.fr", origine }, b.sql)).toMatchObject({ statut: "deja_recu" });
    // Rendez-vous pris plus tard, sans origine (venue directement) : même personne, elle avance.
    const r = await recevoirEvenement(dep, { type: "rendez_vous", ref: "rdv:1", email: "Marie@Exemple.fr", prenom: "Marie", nom: "Durand", entreprise: "Exemple SA" }, b.sql);
    expect(r).toMatchObject({ lead_id: l1.lead_id, etape: "rendez_vous" });
    const leads = await b.sql`select id, campagne_id, etape, source, origine, qualification from mkt.leads where departement_id = ${dep}`;
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ campagne_id: camp, etape: "rendez_vous", source: "site : demande", qualification: "a_qualifier", origine });
    const t = await totaux(b.sql, camp);
    expect(t).toMatchObject({ leads: 1, leads_site: 1, rendez_vous: 1, interets: 1 });
    // Souscription : client avec sa valeur ; un nouveau « lead » ne le fait pas reculer.
    await recevoirEvenement(dep, { type: "client", ref: "souscription:1", email: "marie@exemple.fr", valeur_mensuelle_eur: 290 }, b.sql);
    await recevoirEvenement(dep, { type: "lead", ref: "contact:2", email: "marie@exemple.fr" }, b.sql);
    const [x] = await b.sql`select etape, valeur_mensuelle_eur::float as v from mkt.leads where id = ${l1.lead_id}`;
    expect(x).toEqual({ etape: "client", v: 290 });
    const etapes = await b.sql`select de, vers from mkt.leads_etapes where lead_id = ${l1.lead_id} order by id`;
    expect(etapes.map((e) => `${e.de}→${e.vers}`)).toEqual(["null→nouveau", "nouveau→rendez_vous", "rendez_vous→client"]);
    // Le directeur est prévenu (nouveau lead, puis chaque avancée).
    expect((await b.sql`select count(*)::int as n from mkt.evenements_directeur where departement_id = ${dep} and type = 'lead_avance'`)[0].n).toBe(3);
  });

  it("un lead venu sans campagne est rattaché à la première campagne qui se présente", async () => {
    const a = await recevoirEvenement(dep, { type: "lead", ref: "contact:3", email: "paul@ailleurs.fr" }, b.sql);
    expect(a.campagne_id).toBeNull();
    await recevoirEvenement(dep, { type: "rendez_vous", ref: "rdv:3", email: "paul@ailleurs.fr", origine: { source: "linkedin", campagne: codeCampagne("Démos Isoligne — recherche", camp) } }, b.sql);
    expect((await b.sql`select campagne_id from mkt.leads where id = ${a.lead_id}`)[0].campagne_id).toBe(camp);
  });

  it("la route d'entrée : 401 sans la bonne clé, 400 si la demande est invalide, 200 sinon", async () => {
    const { POST } = await import("../src/app/api/mkt/entree/[soc]/route");
    const appel = (corps: unknown, k = cle) => POST(new Request("http://x/api/mkt/entree/isoligne", { method: "POST", headers: { authorization: `Bearer ${k}`, "content-type": "application/json" }, body: JSON.stringify(corps) }),
      { params: Promise.resolve({ soc: "isoligne" }) });
    expect((await appel({ type: "lead", ref: "r1", email: "a@b.fr" }, "mauvaise")).status).toBe(401);
    expect((await appel({ type: "lead", ref: "r1" })).status).toBe(400);
    const ok = await appel({ type: "lead", ref: "r1", email: "nouveau@client.fr", entreprise: "Client SARL" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, statut: "enregistre", etape: "nouveau" });
    const [e] = await b.sql`select receptions from mkt.entrees_leads where departement_id = ${dep}`;
    expect(e.receptions).toBeGreaterThanOrEqual(6);
  });

  it("essai : le lead d'essai est retiré, sans compter dans les réceptions", async () => {
    const [{ receptions: avant }] = await b.sql`select receptions from mkt.entrees_leads where departement_id = ${dep}`;
    await recevoirEvenement(dep, { type: "lead", ref: "essai-bh:1", email: "essai+1@bh.invalid", essai: true }, b.sql);
    await retirerEssai(b.sql, dep, "essai-bh:1");
    expect((await b.sql`select count(*)::int as n from mkt.leads where email = 'essai+1@bh.invalid'`)[0].n).toBe(0);
    expect((await b.sql`select receptions from mkt.entrees_leads where departement_id = ${dep}`)[0].receptions).toBe(avant);
  });

  it("câblage : page sans script d'origine → refus d'approuver une campagne réelle ; page câblée → approuvée, câblage gardé", async () => {
    avecScript = false;
    expect(await verifierCablage([`${base}/absente`])).toMatchObject({ ok: false, detail: expect.stringMatching(/répond 404/) });
    expect(await verifierCablage([`${base}/`])).toMatchObject({ ok: false, detail: expect.stringMatching(/ne charge pas le script d'origine/) });
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", canaux_retenus: [{ canal: "ChatGPT Ads", moyens: ["chatgpt_ads"], budget_mensuel_eur: 1000 }] } as never)}, 100000)`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values (${dep}, 'ChatGPT Ads', 'allocation', 100000, '*******')`;
    await b.sql`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle, statut, page_arrivee) values (${dep}, 'chatgpt_ads', 'live', 'adacct_1', 'Isoligne (ChatGPT Ads)', 'active', ${`${base}/`})`;
    const [m] = await b.sql`insert into mkt.missions (departement_id, type, titre, cree_par_type) values (${dep}, 'agent', 'plan', 'systeme') returning id, departement_id`;
    await proposerCampagnes(b.sql, m as never, { resume: "", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [], donnees: { campagnes: [{
      nom: "Visibilité ChatGPT", objectif: "test", ciblage: { sujets: ["visibilité dans ChatGPT"], zones: ["France"] }, budget_quotidien_eur: 10, duree_jours: 5,
      creations: [{ titre: "Ce que ChatGPT dit de vous", texte: "Vérifiez-le.", url_finale: `${base}/audit` }],
      cible_qualification: { secteurs: ["Logiciels et SaaS"], tailles: [], fonctions: [] }, regles_arret: { cout_par_lead_max_eur: 100, depense_max_eur: 900, ctr_min_pct: 0 } }] } } as never, "chatgpt_ads");
    const [c] = await b.sql`select id, simulation from mkt.campagnes where nom = 'Visibilité ChatGPT'`;
    expect(c.simulation).toBe(false);
    const avant = process.env.MKT_CABLAGE;
    process.env.MKT_CABLAGE = "";
    try {
      await echoue(approuverCampagne({ id: admin }, c.id, b.sql, { nonPolitique: true }), /page d'arrivée non câblée : .*ne charge pas le script d'origine/);
      expect((await b.sql`select statut from mkt.campagnes where id = ${c.id}`)[0].statut).toBe("proposee");
      avecScript = true;
      await approuverCampagne({ id: admin }, c.id, b.sql, { nonPolitique: true });
      const [x] = await b.sql`select statut, cablage from mkt.campagnes where id = ${c.id}`;
      expect(x.statut).toBe("approuvee");
      expect(x.cablage).toMatchObject({ ok: true, pages: [`${base}/audit`] });
    } finally { process.env.MKT_CABLAGE = avant; }
  });
});
