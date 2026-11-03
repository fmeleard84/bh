import { createServer, type IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, echoue, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, traiter } from "../src/server/mkt/orchestrateur";
import { approuverCampagne, brancherConnexionCampagnes, proposerCampagnes, synchroniserReelles, totaux } from "../src/server/mkt/campagnes";
import { dechiffrer } from "../src/server/mkt/coffre";
import { essaiRegie } from "../src/server/mkt/essai-regies";
import { connecterCle } from "../src/server/mkt/connexions-regies";
import { traduireZones } from "../src/server/mkt/regie-chatgpt";
import { plateforme } from "../src/server/mkt/plateformes";
import "../src/server/mkt/executeurs";

const CLE = "sk-ads-" + "x".repeat(40);

/** Faux OpenAI Ads : compte, création, activation, pause, statistiques ; garde chaque demande. */
function fauxOpenai() {
  const recus: { methode: string; chemin: string; corps: Record<string, unknown> }[] = [];
  const etat = { statut: "paused", stats: [] as { d: string; imp: number; cl: number; spend: number }[] };
  const lire = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => ok(s)); });
  let n = 0;
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const brut = await lire(req);
    const corps = brut ? JSON.parse(brut) : {};
    recus.push({ methode: req.method!, chemin: u.pathname + u.search, corps });
    const json = (code: number, d: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(d)); };
    if (req.headers.authorization !== `Bearer ${CLE}`) return json(401, { error: { message: "Invalid API key", code: "invalid_api_key" } });
    const p = u.pathname.replace(/^\/v1/, "");
    if (p === "/ad_account") return json(200, { id: "adacct_42", name: "Isoligne", status: "active", currency_code: "EUR", timezone: "Europe/Paris", review: { status: "approved" } });
    if (p === "/upload") return json(200, { file_id: "file_9" });
    if (["/campaigns", "/ad_groups", "/ads"].includes(p) && req.method === "POST") {
      if (p === "/ads" && String((corps.creative as { title: string }).title).length > 50) return json(400, { error: { message: "title too long", param: "creative.title" } });
      return json(200, { id: `${p === "/campaigns" ? "cmpn" : p === "/ad_groups" ? "adgrp" : "ad"}_${++n}`, status: "paused" });
    }
    const act = p.match(/^\/(campaigns|ad_groups|ads)\/([^/]+)\/(activate|pause|archive)$/);
    if (act) { if (act[1] === "campaigns") etat.statut = { activate: "active", pause: "paused", archive: "archived" }[act[3]]!; return json(200, { id: act[2], status: etat.statut }); }
    if (/^\/ad_groups\/[^/]+$/.test(p)) return json(200, { id: p.split("/")[2], status: "paused", context_hints: ["x"] });
    if (/^\/ads\/[^/]+$/.test(p)) return json(200, { id: p.split("/")[2], status: "paused" });
    if (/^\/campaigns\/[^/]+\/insights$/.test(p)) return json(200, { object: "list", data: etat.stats.map((s) => ({ readable_time: s.d, impressions: s.imp, clicks: s.cl, spend: s.spend, conversions: null })), has_more: false });
    if (/^\/campaigns\/[^/]+$/.test(p)) return json(200, { id: p.split("/")[2], status: etat.statut, budget: { lifetime_spend_limit_micros: 1_000_000 }, targeting: { locations: { countries: ["FR"] } } });
    return json(404, { error: { message: `inconnu ${p}` } });
  });
  return { srv, recus, etat, demarrer: () => new Promise<string>((ok) => srv.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(srv.address() as { port: number }).port}/v1`))) };
}

describe("ChatGPT Ads : règles de la régie réelle", () => {
  it("ne cible que des pays ; annonces de 50 et 100 caractères au plus", () => {
    expect(traduireZones(["France", "Antilles-Guyane"])).toEqual({ pays: ["FR", "GP", "MQ", "GF"], introuvables: [] });
    expect(traduireZones(["Bretagne"]).introuvables[0]).toMatch(/ne cible que des pays/);
    const e = plateforme("chatgpt_ads").valider({ nom: "x", objectif: "o", ciblage: { sujets: ["visibilité ChatGPT"], zones: ["France"] }, budget_quotidien_eur: 10, duree_jours: 5,
      creations: [{ titre: "t".repeat(51), texte: "x".repeat(101), url_finale: "https://isoligne.com" }], regles_arret: { cout_par_lead_max_eur: 1, depense_max_eur: 1, ctr_min_pct: 0 },
      cible_qualification: { secteurs: ["Logiciels et SaaS"], tailles: [], fonctions: [] } });
    expect(e.join(" ")).toMatch(/titre de 3 à 50 caractères/);
    expect(e.join(" ")).toMatch(/plus de 100 caractères/);
  });
});

describe.skipIf(!ADMIN_URL)("mkt : ChatGPT Ads réel, contre un faux OpenAI", () => {
  let b: BaseTest;
  let oa: ReturnType<typeof fauxOpenai>;
  let admin = "", dep = "";
  const vider = async () => { for (let i = 0; i < 40 && (await traiter("w", b.sql)); i++); };
  const plan = {
    nom: "Visible dans ChatGPT", objectif: "demandes de diagnostic",
    ciblage: { sujets: ["comment apparaître dans les réponses de ChatGPT", "visibilité de mon entreprise dans les IA"], zones: ["France"], langues: ["français"] },
    budget_quotidien_eur: 20, duree_jours: 5,
    creations: [{ titre: "Ce que ChatGPT dit de vous", texte: "Vérifiez comment les IA présentent votre offre.", url_finale: "https://isoligne.com/audit" }],
    cible_qualification: { secteurs: ["Logiciels et SaaS"], tailles: [], fonctions: ["Marketing"] },
    regles_arret: { cout_par_lead_max_eur: 150, depense_max_eur: 500, ctr_min_pct: 0.2 },
  };
  const mission = async () => (await b.sql`insert into mkt.missions (departement_id, type, titre, cree_par_type) values (${dep}, 'agent', 'plan ChatGPT', 'systeme') returning id, departement_id`)[0] as { id: string; departement_id: string };

  beforeAll(async () => {
    oa = fauxOpenai();
    Object.assign(process.env, { OPENAI_ADS_API_URL: await oa.demarrer(), MKT_CLE_COFFRE: randomBytes(32).toString("base64"), OPENAI_ADS_CPC_MAX_EUR: "3.5" });
    brancherReveil(async () => {});
    b = await creerBaseTest();
    brancherConnexionCampagnes(() => b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update hub.societes set site = 'isoligne.com' where code = 'isoligne'`;
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", canaux_retenus: [{ canal: "ChatGPT Ads", moyens: ["chatgpt_ads"], budget_mensuel_eur: 400 }] } as never)}, 40000)`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values (${dep}, 'ChatGPT Ads', 'allocation', 40000, '*******')`;
  }, 120_000);
  afterAll(async () => { oa?.srv.close(); await b?.fermer(); });

  it("branchement par clé : refusée si OpenAI la refuse ; sinon vérifiée, chiffrée, illisible par l'application", async () => {
    await echoue(connecterCle({ id: admin }, dep, "sk-ads-mauvaise-cle-0000000000", b.sql), /clé refusée par OpenAI/);
    await echoue(connecterCle({ id: admin }, dep, "trop courte", b.sql), /clé API invalide/);
    await connecterCle({ id: admin }, dep, `  ${CLE}  `, b.sql);
    const [cx] = await b.sql`select * from mkt.connexions where departement_id = ${dep} and fournisseur = 'chatgpt_ads' and mode = 'live'`;
    expect(cx).toMatchObject({ statut: "active", compte_externe: "adacct_42", devise: "EUR", page_arrivee: "https://isoligne.com/" });
    expect(cx.jetons_chiffres).not.toContain("sk-ads");
    expect(JSON.parse(dechiffrer(cx.jetons_chiffres)).access_token).toBe(CLE);
    await echoue(b.commeApp(admin, (tx) => tx`select jetons_chiffres from mkt.connexions`), /permission denied/);
  });

  it("essai à blanc : campagne, groupe et annonce créés EN PAUSE (plafond à vie 1 €), relus, jamais activés, puis archivés", async () => {
    const avant = oa.recus.length;
    const r = await essaiRegie({ id: admin }, dep, "chatgpt_ads", b.sql);
    expect(r.etapes.filter((e) => !e.ok)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.etapes.find((e) => e.etape === "relecture chez OpenAI")!.detail).toBe("campagne paused, plafond à vie 1 €, pays FR, groupe paused (1 sujet), annonce paused");
    const faits = oa.recus.slice(avant);
    expect(faits.filter((x) => x.chemin.endsWith("/activate"))).toEqual([]);
    expect(faits.find((x) => x.chemin === "/v1/campaigns" && x.methode === "POST")!.corps).toMatchObject({ status: "paused", budget: { lifetime_spend_limit_micros: 1_000_000 } });
    expect(faits.filter((x) => x.chemin.endsWith("/archive")).length).toBe(1);
    oa.etat.statut = "paused";
  });

  it("campagne réelle : tout créé en pause (plafond à vie = montant approuvé, pays, sujets, enchère fixe), puis activé", async () => {
    const depart = oa.recus.length;
    await proposerCampagnes(b.sql, await mission(), { resume: "", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [], donnees: { campagnes: [plan] } } as never, "chatgpt_ads");
    const [c] = await b.sql`select id, simulation, objectif_regie from mkt.campagnes where departement_id = ${dep}`;
    expect(c).toMatchObject({ simulation: false, objectif_regie: "CLICKS" });
    await approuverCampagne({ id: admin }, c.id, b.sql, { nonPolitique: true });
    await vider();
    const [x] = await b.sql`select * from mkt.campagnes where id = ${c.id}`;
    expect(x.motif_statut).toBeNull();
    expect(x.statut).toBe("active");
    const post = (chemin: string) => oa.recus.slice(depart).filter((r) => r.methode === "POST" && r.chemin === `/v1${chemin}`).map((r) => r.corps);
    expect(post("/campaigns")[0]).toMatchObject({ status: "paused", bidding_type: "clicks", budget: { lifetime_spend_limit_micros: 100_000_000 },
      targeting: { locations: { countries: ["FR"] } }, landing_page_configuration: { query_string_template: expect.stringMatching(/^utm_source=chatgpt&utm_medium=paid&utm_campaign=visible-dans-chatgpt-[0-9a-f]{8}$/) } });
    expect(post("/ad_groups")[0]).toMatchObject({ status: "paused", context_hints: plan.ciblage.sujets,
      bidding_config: { billing_event_type: "click", strategy: "fixed_bid", max_bid_micros: 3_500_000 } });
    expect(post("/ads")[0]).toMatchObject({ status: "paused", creative: { type: "chat_card", title: "Ce que ChatGPT dit de vous", target_url: "https://isoligne.com/audit" } });
    const activations = oa.recus.slice(depart).filter((r) => r.chemin.endsWith("/activate")).map((r) => r.chemin.split("/")[2]);
    expect(activations).toEqual(["ads", "ad_groups", "campaigns"]);
    const avant = oa.recus.length;
    await vider();
    expect(oa.recus.length).toBe(avant);
  });

  it("statistiques (dépense en euros), pause chez OpenAI au montant approuvé", async () => {
    const [c] = await b.sql`select id, debut_le from mkt.campagnes where departement_id = ${dep}`;
    const j1 = new Date(c.debut_le).toISOString().slice(0, 10);
    const j2 = new Date(new Date(c.debut_le).getTime() + 86400_000).toISOString().slice(0, 10);
    oa.etat.stats = [{ d: j1, imp: 2000, cl: 25, spend: 48.5 }];
    expect(await synchroniserReelles(b.sql)).toBe(1);
    expect((await b.sql`select statut from mkt.campagnes where id = ${c.id}`)[0].statut).toBe("active");
    oa.etat.stats = [{ d: j1, imp: 2000, cl: 25, spend: 48.5 }, { d: j2, imp: 2400, cl: 30, spend: 52 }];
    await b.sql`update mkt.campagnes set derniere_lecture_le = null where id = ${c.id}`;
    await synchroniserReelles(b.sql);
    const [x] = await b.sql`select statut, motif_statut from mkt.campagnes where id = ${c.id}`;
    expect(x.statut).toBe("en_pause");
    expect(x.motif_statut).toMatch(/budget approuvé atteint \(100\.5 €\)/);
    expect(oa.etat.statut).toBe("paused");
    expect((await totaux(b.sql, c.id)).depense_eur).toBe(100.5);
  });
});
