import { createServer, type IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { chiffrer } from "../src/server/mkt/coffre";
import { brancherReveil } from "../src/server/mkt/orchestrateur";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { restli } from "../src/server/mkt/regie-linkedin";
import { mesurerAudienceLinkedin, projeterLinkedin, texteMesureLinkedin } from "../src/server/mkt/audiences-linkedin";
import { alignerCiblagesLinkedin, alignerValidationLinkedin, controlerPlanGoogle, controlerPlanLinkedin, controlerValidationCanaux, type MesureEnregistree, type ValidationCanal } from "../src/server/mkt/controles-mesures";
import { BLOQUANTS } from "../src/server/mkt/decouverte";
import { assurerMissionStrategie, calculerEntonnoir, ceQuIlFaudrait, controlerStrategie, faisabiliteCalculee, reexaminerSiNonMesuree, reprendreManquants, resumeSelonCalcul } from "../src/server/mkt/strategie";
import { sansFaisabiliteContraire } from "../src/server/mkt/annonces";
import { demandeUneMesure } from "../src/server/mkt/runtime-agent";

const volumes = (mots: [string, number][], zone = "France"): MesureEnregistree => ({
  type: "volumes_google", statut: "mesure", entree: {},
  resultat: { statut: "mesure", le: "2026-11-03", introuvables: [], hypotheses: {}, budget_mensuel_eur: 250,
    zones: [{ zone, demandes: mots.map(([mot, n]) => ({ mot, recherches_mois: n, concurrence: "LOW", cpc_bas_eur: 1, cpc_haut_eur: 3, variantes: [] })), idees: [], projection: {} }] },
});
const audience = (ciblage: Record<string, string[]>, total: number): MesureEnregistree => ({
  type: "audience_linkedin", statut: "mesure", entree: {}, resultat: { statut: "mesure", le: "2026-11-03", ciblage, total, actifs: 0, libelles: {}, introuvables: [], cpc: null, cpm: null, objectif: "WEBSITE_VISIT", budget_mensuel_eur: 250, projection: {} },
});
const valide = (o: Partial<ValidationCanal> = {}): ValidationCanal => ({ moyen: "google_ads", mesure: "recherches d'acheteurs", demande_mesuree: 200, pertinent: true, suffit_objectif: true, verdict: "Assez de recherches d'acheteurs.", ...o });
const canaux = (...moyens: string[][]) => moyens.map((m, i) => ({ canal: `canal ${i}`, moyens: m }));

describe("mesures : encodage et entonnoir LinkedIn", () => {
  it("encode les critères de ciblage en Rest.li 2.0 (URN encodées, parenthèses comprises)", () => {
    expect(restli({ include: { and: [{ or: { "urn:li:adTargetingFacet:staffCountRanges": ["urn:li:staffCountRange:(501,1000)"] } }] } }))
      .toBe("(include:(and:List((or:(urn%3Ali%3AadTargetingFacet%3AstaffCountRanges:List(urn%3Ali%3AstaffCountRange%3A%28501%2C1000%29))))))");
  });
  it("le budget achète des clics, plafonnés par la taille de l'audience", () => {
    // 2 000 membres × 8 affichages × 0,5 % = 80 clics au plus ; 500 € à 5 € le clic en achèteraient 100.
    expect(projeterLinkedin({ audience: 2000, cpm: null, cpc: 5, budgetMensuelEur: 500, formulaire: false })).toMatchObject({ clics: 80, limite: "audience", depense_eur: 400, leads: 3.2 });
    expect(projeterLinkedin({ audience: 200_000, cpm: null, cpc: 5, budgetMensuelEur: 500, formulaire: true })).toMatchObject({ clics: 100, limite: "budget", leads: 10, cout_par_lead_eur: 50 });
  });
  it("indisponible : consigne de ne rien inventer", () => {
    expect(texteMesureLinkedin({ statut: "sans_compte", motif: "aucun compte" })).toMatch(/N'invente aucune audience/);
  });
});

describe("stratégie : une régie payante retenue est mesurée et jugée", () => {
  it("retenue sans mesure : refusée", () => {
    expect(controlerValidationCanaux({ canaux_retenus: canaux(["google_ads"], ["prospection_directe"]), validation_canaux_payants: [valide()] }, []).join(" "))
      .toMatch(/Google Ads retenu sans mesure : appelle volumes_recherche/);
  });
  it("mesurée mais pas jugée : refusée", () => {
    expect(controlerValidationCanaux({ canaux_retenus: canaux(["linkedin_ads"]) }, [audience({ zones: ["France"] }, 5000)]).join(" "))
      .toMatch(/LinkedIn Ads retenu : ajoute sa ligne dans « validation_canaux_payants »/);
  });
  it("jugée non pertinente mais retenue : refusée ; écartée : acceptée", () => {
    const ms = [volumes([["déclarant en douane", 1000], ["sous traitance douane", 0]])];
    expect(controlerValidationCanaux({ canaux_retenus: canaux(["google_ads"], ["prospection_directe"]), validation_canaux_payants: [valide({ pertinent: false, demande_mesuree: 0 })] }, ms).join(" "))
      .toMatch(/jugé non pertinent dans ta validation, mais retenu/);
    expect(controlerValidationCanaux({ canaux_retenus: canaux(["prospection_directe"]), validation_canaux_payants: [valide({ pertinent: false, demande_mesuree: 0 })] }, ms)).toEqual([]);
  });
  it("ne suffit pas seule : d'autres actions exigées", () => {
    const ms = [volumes([["audit seo", 800]])];
    expect(controlerValidationCanaux({ canaux_retenus: canaux(["google_ads"]), validation_canaux_payants: [valide({ suffit_objectif: false })] }, ms).join(" "))
      .toMatch(/ne suffit pas à atteindre l'objectif selon ta validation : propose une ou d'autres actions/);
    expect(controlerValidationCanaux({ canaux_retenus: canaux(["google_ads"], ["prospection_directe"]), validation_canaux_payants: [valide({ suffit_objectif: false })] }, ms)).toEqual([]);
  });
  it("demande annoncée au-delà de la mesure : refusée", () => {
    expect(controlerValidationCanaux({ canaux_retenus: canaux(["google_ads"], ["prospection_directe"]), validation_canaux_payants: [valide({ demande_mesuree: 5000 })] }, [volumes([["audit seo", 800]])]).join(" "))
      .toMatch(/demande d'acheteurs annoncée \(5000\) au-delà de ce qui a été mesuré \(800\)/);
  });
  it("Google écarté sur 0 recherche : les mots courts du métier doivent avoir été mesurés", () => {
    const ecarte = { canaux_retenus: canaux(["prospection_directe"]), validation_canaux_payants: [valide({ pertinent: false, demande_mesuree: 0 })] };
    expect(controlerValidationCanaux(ecarte, [volumes([["service dédouanement prestataire", 0], ["sous-traitance douane", 0]])]).join(" ")).toMatch(/ne prouve rien/);
    expect(controlerValidationCanaux(ecarte, [volumes([["dédouanement", 0], ["transitaire", 0], ["agence douane", 0]])])).toEqual([]);
  });
  it("LinkedIn : audience sans commune mesure avec le marché visé refusée, même si une mesure plus large existe à côté", () => {
    const d = { canaux_retenus: canaux(["linkedin_ads"], ["prospection_directe"]), validation_canaux_payants: [valide({ moyen: "linkedin_ads", demande_mesuree: 1_300_000 })], entonnoir: { taille_marche_cible: 96 } };
    expect(controlerValidationCanaux(d, [audience({ zones: ["France"] }, 1_300_000)]).join(" ")).toMatch(/hors cible/);
    expect(controlerValidationCanaux({ ...d, validation_canaux_payants: [valide({ moyen: "linkedin_ads", demande_mesuree: 3000 })] }, [audience({ zones: ["France"] }, 1_300_000), audience({ zones: ["Guadeloupe"] }, 3000)])).toEqual([]);
    expect(controlerValidationCanaux({ ...d, entonnoir: { taille_marche_cible: 70_000 } }, [audience({ zones: ["France"] }, 1_300_000)])).toEqual([]);
    // 6 478 transitaires : 450 000 membres, c'est 69 par entreprise, bien plus que ses décideurs.
    expect(controlerValidationCanaux({ ...d, entonnoir: { taille_marche_cible: 6478 } }, [audience({ zones: ["France"], secteurs: ["Transport et logistique", "Fret et transit"] }, 450_000)]).join(" ")).toMatch(/hors cible/);
  });
  it("LinkedIn trop large : le contrôle rappelle le ciblage mesuré et demande de resserrer ; après 3 mesures trop larges, d'écarter le canal", () => {
    const d = { canaux_retenus: canaux(["linkedin_ads"], ["prospection_directe"]), validation_canaux_payants: [valide({ moyen: "linkedin_ads", demande_mesuree: 740_000 })], entonnoir: { taille_marche_cible: 6478 } };
    const large = audience({ zones: ["France"], secteurs: ["Transport et logistique", "Services aux entreprises"], fonctions: ["Achats"] }, 740_000);
    const une = controlerValidationCanaux(d, [large]).join(" ");
    expect(une).toMatch(/ciblage mesuré : zones France ; secteurs Transport et logistique, Services aux entreprises ; fonctions Achats/);
    expect(une).toMatch(/UN seul secteur/);
    expect(demandeUneMesure(une)).toBe(true);
    const trois = controlerValidationCanaux(d, [large, audience({ zones: ["France"] }, 900_000), audience({ zones: ["France"], secteurs: ["Fret et transit"] }, 700_000)]).join(" ");
    expect(trois).toMatch(/après 3 mesures.*Écarte LinkedIn Ads/);
    expect(demandeUneMesure(trois)).toBe(false);
    expect(controlerValidationCanaux({ ...d, canaux_retenus: canaux(["prospection_directe"]) }, [large])).toEqual([]);
  });
  it("seuls les contrôles qui demandent une mesure rouvrent les outils de mesure avant la réécriture", () => {
    expect(demandeUneMesure("Google Ads : toutes les expressions mesurées donnent 0 recherche, ce qui ne prouve rien. Mesure aussi au moins 3 mots courts du métier (1 ou 2 mots) avec volumes_recherche.")).toBe(true);
    expect(demandeUneMesure("taille_marche_cible = 9000 : au-delà des 6478 entreprises comptées au registre. Reprends le chiffre du comptage, ou compte le marché visé avec compter_entreprises.")).toBe(true);
    expect(demandeUneMesure("Google Ads : la mesure était indisponible ; dis-le dans le verdict.")).toBe(false);
    expect(demandeUneMesure("Aucun canal écarté : dis lesquels tu as écartés et pourquoi.")).toBe(false);
  });
  it("mesure indisponible : acceptée si le verdict le dit", () => {
    const ms: MesureEnregistree[] = [{ type: "volumes_google", statut: "acces_en_attente", entree: {}, resultat: {} }];
    const d = (verdict: string) => ({ canaux_retenus: canaux(["google_ads"], ["prospection_directe"]), validation_canaux_payants: [valide({ verdict })] });
    expect(controlerValidationCanaux(d("Bon canal."), ms).join(" ")).toMatch(/la mesure était indisponible/);
    expect(controlerValidationCanaux(d("Demande non mesurée (accès Google en attente) : test court plafonné."), ms)).toEqual([]);
  });
});

describe("entonnoir plausible", () => {
  const livrable = (e: Record<string, unknown>, budget = 500) => ({ resume: "r", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [],
    donnees: { canaux_retenus: [{ canal: "c", moyens: ["prospection_directe"], budget_mensuel_eur: budget, indicateur: "rendez-vous", objectif_mensuel: 4 }], canaux_ecartes: [{ canal: "x", pourquoi: "y" }],
      budget_mensuel_total_eur: budget, faisabilite: { atteignable: false, explication: "" },
      entonnoir: { objectif_clients: 2, echeance: "2099-12-31", taux_contact_demo: 0.05, taux_demo_client: 0.25, cout_par_contact_eur: 10, demos_par_semaine_max: 4, taille_marche_cible: 6478, bases: [], ...e } } }) as never;
  it("50 % des contacts en démos sans chiffre réel : refusé ; avec le chiffre du propriétaire : accepté", () => {
    expect(controlerStrategie(livrable({ taux_contact_demo: 0.5 }), null).problemes.join(" ")).toMatch(/50 % des contacts deviendraient des démos/);
    expect(controlerStrategie(livrable({ taux_contact_demo: 0.5, bases: ["taux réel constaté par le propriétaire sur ses appels"] }), null).problemes.join(" ")).not.toMatch(/deviendraient des démos/);
  });
  it("coût par contact nul : sans objet pour la prospection, qui coûte du temps", () => {
    expect(controlerStrategie(livrable({ cout_par_contact_eur: 0 }), null).problemes.join(" ")).not.toMatch(/coût par contact nul/);
  });
  it("un résumé qui dit « réalisable » contre le calcul perd cette phrase", () => {
    expect(sansFaisabiliteContraire("Approche directe. L'objectif de 2 clients est réalisable en combinant les canaux. Budget concentré.", { atteignable: false })).toBe("Approche directe. Budget concentré.");
    expect(sansFaisabiliteContraire("Ce n'est pas réalisable en l'état.", { atteignable: false })).toBe("Ce n'est pas réalisable en l'état.");
  });
  it("ce qu'il faudrait quand les canaux ne produisent pas assez de démos", () => {
    expect(ceQuIlFaudrait({ demos_prevues: 7, demos_necessaires: 8, mois: 1.7 })).toBe("des canaux qui produisent environ 5 démos par mois (au lieu de 4,1)");
  });
});

describe("faisabilité : le calcul a le dernier mot", () => {
  it("annoncée atteignable contre le calcul : corrigée ; sinon inchangée", () => {
    const f = { atteignable: true, explication: "Tout va bien." };
    expect(faisabiliteCalculee(f, { atteignable: false, raisons: ["3 démos sur 8 nécessaires"] })).toEqual({ atteignable: false, explication: "Non atteignable d'après le calcul : 3 démos sur 8 nécessaires." });
    expect(faisabiliteCalculee(f, { atteignable: true, raisons: [] })).toBe(f);
    const k = { atteignable: false, raisons: ["1296 € nécessaires pour 16 contacts, 861 € disponibles d'ici l'échéance", "8 démos nécessaires pour 2 clients, capacité de 5 démos d'ici l'échéance"],
      mois: 1.7, semaines: 7.5, budget_necessaire_eur: 1296, budget_disponible_eur: 861, demos_necessaires: 8, capacite_demos: 5 };
    expect(ceQuIlFaudrait(k)).toBe("environ 770 € par mois de budget d'acquisition (au lieu de 506 €), ou une échéance plus lointaine ; pouvoir tenir 1,1 démos par semaine (capacité actuelle : 5 d'ici l'échéance)");
    expect(faisabiliteCalculee(f, k).explication).toMatch(/Il faudrait environ 770 € par mois/);
    const non = { atteignable: false, explication: "Il faudrait plus de temps." };
    // Le calcul a le dernier mot même quand le stratège dit non : son explication peut être périmée.
    expect(faisabiliteCalculee({ atteignable: false, explication: "0 € disponibles." }, { atteignable: false, raisons: ["x"] })).toEqual({ atteignable: false, explication: "Non atteignable d'après le calcul : x." });
    expect(faisabiliteCalculee(non, { atteignable: true, raisons: [] })).toBe(non);
  });
});

describe("plans : mots-clés et ciblages mesurés", () => {
  const planG = (mots: string[], quotidien = 5) => ({ nom: "G", budget_quotidien_eur: quotidien, duree_jours: 30, ciblage: { mots_cles: mots.map((texte) => ({ texte })) } });
  it("Google : mot-clé non mesuré ou sans recherche refusé ; variantes d'accent reconnues", () => {
    const ms = [volumes([["déclarant en douane", 1000], ["sous traitance douane", 0]])];
    const p = controlerPlanGoogle([planG(["Declarant en douane", "sous traitance douane", "externalisation douane"])], ms).join(" ");
    expect(p).not.toMatch(/Declarant en douane/);
    expect(p).toMatch(/« sous traitance douane » n'a aucune recherche mesurée/);
    expect(p).toMatch(/« externalisation douane » non mesuré/);
    expect(controlerPlanGoogle([planG(["x"])], []).join(" ")).toMatch(/Mots-clés non mesurés : appelle volumes_recherche/);
  });
  it("Google : budget au-delà de ce que les recherches absorbent refusé", () => {
    // 200 recherches × 50 % × 5 % × 2 € = 10 € absorbables ; 30 €/jour = 900 €/mois.
    expect(controlerPlanGoogle([planG(["audit seo"], 30)], [volumes([["audit seo", 200]])]).join(" ")).toMatch(/n'en absorbent qu'environ 10 €/);
    expect(controlerPlanGoogle([planG(["audit seo"], 1)], [volumes([["audit seo", 200]])])).toEqual([]);
  });
  it("LinkedIn : ciblage exact mesuré, 300 membres au moins", () => {
    const ciblage = { zones: ["France"], secteurs: ["Transport et logistique"], fonctions: ["Opérations"] };
    const plan = { nom: "L", budget_quotidien_eur: 10, duree_jours: 30, ciblage };
    expect(controlerPlanLinkedin([plan], [audience({ zones: ["France"], secteurs: ["Transport et logistique"] }, 5000)]).join(" ")).toMatch(/ce ciblage exact n'a pas été mesuré/);
    expect(controlerPlanLinkedin([plan], [audience({ ...ciblage, tailles: [] }, 0)]).join(" ")).toMatch(/moins de 300 membres/);
    expect(controlerPlanLinkedin([{ ...plan, estimation: { audience: 90_000, cpc_eur: 5, clics_mois: 1, leads_mois: 1 } }], [audience(ciblage, 4000)]).join(" ")).toMatch(/audience estimée 90000, mesurée 4000/);
    expect(controlerPlanLinkedin([plan], [audience(ciblage, 4000)])).toEqual([]);
  });
  it("LinkedIn (plan DeltaPro v11) : 950 000 membres pour 6 478 entreprises refusés, avec le ciblage resserré mesuré à reprendre", () => {
    const large = { zones: ["France", "Antilles-Guyane"], secteurs: ["Transport et logistique"], fonctions: ["Direction générale", "Opérations", "Achats"] };
    const etroit = { zones: ["France"], secteurs: ["Fret et transit"], fonctions: ["Direction générale", "Opérations"] };
    const plan = { nom: "Renfort", budget_quotidien_eur: 13, duree_jours: 30, ciblage: large };
    const ms = [audience(etroit, 53_000), audience(large, 950_000)];
    expect(controlerPlanLinkedin([plan], ms, 6478).join(" ")).toMatch(/950000 membres pour un marché de 6478 entreprises \(129560 membres au plus\).*Reprends le ciblage mesuré dans la cible \(53000 membres : secteurs Fret et transit/);
    expect(controlerPlanLinkedin([plan], ms)).toEqual([]); // marché inconnu : pas de plafond
    expect(controlerPlanLinkedin([plan], [audience(large, 950_000)], 6478).join(" ")).toMatch(/Mesure avec audience_linkedin un ciblage resserré/);
  });
  it("LinkedIn : dernier recours, la campagne au ciblage non mesuré ou hors cible reprend le ciblage mesuré dans la cible", () => {
    const etroit = { zones: ["France"], secteurs: ["Fret et transit"], fonctions: ["Direction générale", "Opérations"] };
    const ms = [audience(etroit, 53_000), audience({ zones: ["France"], secteurs: ["Transport et logistique"] }, 950_000)];
    const plan = (ciblage: Record<string, string[]>) => ({ nom: "Renfort", budget_quotidien_eur: 13, duree_jours: 30, ciblage, estimation: { audience: 1, cpc_eur: 5, clics_mois: 1, leads_mois: 1 } });
    const r = alignerCiblagesLinkedin({ campagnes: [plan({ zones: ["France"], secteurs: ["Transport et logistique"], fonctions: ["Achats"] })] }, ms, 6478);
    expect(r.rectifications.join(" ")).toMatch(/ciblage non mesuré .* remplacé par le ciblage mesuré dans la cible : 53000 membres/);
    expect(r.donnees.campagnes[0].ciblage).toEqual({ ...etroit, seniorites: [], tailles: [] });
    expect(r.donnees.campagnes[0].estimation.audience).toBe(53_000);
    expect(controlerPlanLinkedin(r.donnees.campagnes, ms, 6478)).toEqual([]);
    expect(alignerCiblagesLinkedin({ campagnes: [plan({ zones: ["France"], secteurs: ["Transport et logistique"] })] }, ms, 6478).rectifications.join(" ")).toMatch(/hors cible \(950000 membres\)/);
    expect(alignerCiblagesLinkedin({ campagnes: [plan(etroit)] }, ms, 6478).rectifications).toEqual([]);
  });
});

/** Faux LinkedIn : référentiels de ciblage, taille d'audience, prix suggérés. */
let prixIdentiques = false;
function fauxLinkedin() {
  const recus: string[] = [];
  const lire = (req: IncomingMessage) => new Promise<string>((ok) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => ok(s)); });
  const srv = createServer(async (req, res) => {
    await lire(req);
    const u = new URL(req.url!, "http://x");
    recus.push(req.url!);
    const json = (code: number, d: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(d)); };
    if (req.headers.authorization !== "Bearer L1") return json(401, { message: "Invalid access token" });
    const p = u.pathname.slice(5);
    if (p === "/adTargetingEntities") {
      const f = u.searchParams.get("facet")!.split(":").pop();
      if (u.searchParams.get("q") === "adTargetingFacet") return json(200, { elements: f === "jobFunctions" ? [{ urn: "urn:li:function:18", name: "Operations" }] : [] });
      const q = u.searchParams.get("query") ?? "";
      if (f === "locations") return json(200, { elements: q === "Guadeloupe" ? [{ urn: "urn:li:geo:104232339", name: "Guadeloupe" }] : [] });
      if (f === "industries") return json(200, { elements: [{ urn: "urn:li:industry:116", name: q }] });
      return json(200, { elements: [] });
    }
    if (p === "/audienceCounts") return json(200, { elements: [{ total: 1200, active: 900 }] });
    if (p === "/adBudgetPricing") {
      const cpc = prixIdentiques || u.searchParams.get("bidType") === "CPC";
      return json(200, { elements: [{ suggestedBid: { default: { amount: cpc ? "4.20" : "38.00", currencyCode: "EUR" }, min: { amount: cpc ? "3.10" : "30.00", currencyCode: "EUR" }, max: { amount: cpc ? "6.00" : "50.00", currencyCode: "EUR" } }, bidLimits: { min: { amount: "2.00", currencyCode: "EUR" } } }] });
    }
    return json(404, { message: `route inconnue ${p}` });
  });
  return { srv, recus, demarrer: () => new Promise<string>((ok) => srv.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(srv.address() as { port: number }).port}`))) };
}

describe.skipIf(!ADMIN_URL)("mesures : LinkedIn réel (faux serveur) et réexamen des stratégies", () => {
  let b: BaseTest;
  let li: ReturnType<typeof fauxLinkedin>;
  let admin = "", dep = "";
  beforeAll(async () => {
    li = fauxLinkedin();
    const base = await li.demarrer();
    Object.assign(process.env, { LINKEDIN_API_URL: base, MKT_CLE_COFFRE: randomBytes(32).toString("base64") });
    brancherReveil(async () => {});
    b = await creerBaseTest();
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`insert into mkt.connexions (departement_id, fournisseur, mode, libelle, statut, compte_externe, devise, jetons_chiffres, jeton_expire_le)
                values (${dep}, 'linkedin_ads', 'live', 'LinkedIn', 'active', '5001', 'EUR', ${chiffrer(JSON.stringify({ access_token: "L1", refresh_token: "R1" }))}, now() + interval '30 days')`;
  }, 120_000);
  afterAll(async () => { li?.srv.close(); await b?.fermer(); });

  it("audience et prix mesurés chez LinkedIn pour le ciblage traduit, entonnoir calculé", async () => {
    const m = await mesurerAudienceLinkedin({ ciblage: { zones: ["Guadeloupe"], secteurs: ["Transport et logistique"], fonctions: ["Opérations"] }, budget_mensuel_eur: 300 }, b.sql, dep);
    if (m.statut !== "mesure") throw new Error(m.motif);
    expect(m).toMatchObject({ total: 1200, actifs: 900, cpc: { suggere: 4.2, min: 3.1, max: 6 }, cpm: { suggere: 38 } });
    // 900 actifs × 8 × 0,5 % = 36 clics au plus ; 300 € à 4,20 € en achèteraient 71.
    expect(m.projection).toMatchObject({ clics: 36, limite: "audience" });
    const compte = li.recus.find((r) => r.startsWith("/rest/audienceCounts"))!;
    expect(compte).toContain("targetingCriteria=(include:(and:List((or:(urn%3Ali%3AadTargetingFacet%3Alocations:List(urn%3Ali%3Ageo%3A104232339)))");
    const prix = li.recus.find((r) => r.includes("bidType=CPC"))!;
    expect(prix).toContain("account=urn%3Ali%3AsponsoredAccount%3A5001");
    expect(prix).toContain("dailyBudget=(amount:10.00,currencyCode:EUR)");
    expect(texteMesureLinkedin(m)).toMatch(/1\u202f200 membres correspondent, dont 900 actifs/);
  });

  it("LinkedIn rend la même enchère au clic et aux mille affichages : le chiffre vaut pour le clic seul", async () => {
    prixIdentiques = true;
    const m = await mesurerAudienceLinkedin({ ciblage: { zones: ["Guadeloupe"] }, budget_mensuel_eur: 300 }, b.sql, dep);
    prixIdentiques = false;
    if (m.statut !== "mesure") throw new Error(m.motif);
    expect(m).toMatchObject({ cpc: { suggere: 4.2 }, cpm: null });
    expect(texteMesureLinkedin(m)).not.toMatch(/mille affichages/);
  });

  it("stratégie proposée qui retient Google Ads sans mesure : le directeur la refait, prévient, et le stratège reçoit la consigne", async () => {
    const achat = Object.fromEntries(BLOQUANTS.map(([c]) => [c, b.sql.json({ texte: "connu" })]));
    await b.sql`update mkt.profils set ${b.sql(achat)}, valide_le = now() where departement_id = ${dep}`;
    const [s] = await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                            values (${dep}, 1, 'proposee', ${b.sql.json({ resume: "r", canaux_retenus: [{ canal: "Recherche Google", moyens: ["google_ads"], budget_mensuel_eur: 250 }] } as never)}, 25000) returning id`;
    await b.sql`insert into mkt.approbations (departement_id, type, objet_type, objet_id, objet_version, titre, montant_cents, demandee_par_type) values (${dep}, 'strategie', 'strategie', ${s.id}, 1, 'Stratégie v1', 25000, 'directeur')`;
    const mission = await assurerMissionStrategie(b.sql, dep, "profil", { type: "directeur", id: "t" });
    expect((await b.sql`select statut from mkt.strategies where id = ${s.id}`)[0].statut).toBe("a_reexaminer");
    expect((await b.sql`select statut from mkt.approbations where objet_id = ${s.id}`)[0].statut).toBe("expiree");
    const [msg] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} order by cree_le desc limit 1`;
    expect(msg.contenu).toMatch(/Je refais la stratégie v1 : elle retenait Google Ads sans avoir mesuré la demande/);
    expect(mission).toBeTruthy();
    const [m] = await b.sql`select brief, outils_accordes from mkt.missions where id = ${mission}`;
    expect(m.brief.annexes).toMatch(/RÉEXAMEN DE LA VERSION 1/);
    expect(m.outils_accordes).toEqual(expect.arrayContaining(["volumes_recherche", "audience_linkedin"]));
    expect(await reexaminerSiNonMesuree(b.sql, dep)).toBe(false); // plus rien de proposé à refaire
  });

  it("stratégie mesurée et jugée : laissée au propriétaire", async () => {
    const [mi] = await b.sql`insert into mkt.missions (departement_id, type, titre, cree_par_type) values (${dep}, 'agent', 'stratégie', 'systeme') returning id`;
    await b.sql`insert into mkt.mesures (departement_id, mission_id, type, statut, entree, resultat) values (${dep}, ${mi.id}, 'volumes_google', 'mesure', '{}', '{}')`;
    await b.sql`update mkt.strategies set statut = 'remplacee' where departement_id = ${dep}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, mission_id, contenu, budget_mensuel_cents)
                values (${dep}, 2, 'proposee', ${mi.id}, ${b.sql.json({ resume: "r", canaux_retenus: [{ canal: "Recherche Google", moyens: ["google_ads"], budget_mensuel_eur: 250 }], validation_canaux_payants: [valide()], diagnostic_achat: { comment_ils_achetent: "x" } } as never)}, 25000)`;
    expect(await reexaminerSiNonMesuree(b.sql, dep)).toBe(false);
  });
});

describe("révision : ce qu'elle perd est repris", () => {
  const precedent = { resume: "r", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [],
    donnees: { diagnostic_achat: { comment_ils_achetent: "Par recommandation." }, economie: { cout_max_par_client_eur: 36000 }, canaux_ecartes: [{ canal: "Meta", pourquoi: "B2C" }],
      validation_canaux_payants: [{ moyen: "linkedin_ads", verdict: "test" }], canaux_retenus: [], budget_mensuel_total_eur: 500 } } as never;
  it("diagnostic, économie, canaux écartés, validation d'une régie retenue et budget total repris ; rien n'est remplacé", () => {
    const l = { ...(precedent as object), donnees: { canaux_retenus: [{ canal: "LinkedIn", moyens: ["linkedin_ads"], budget_mensuel_eur: 250 }, { canal: "Prospection", moyens: ["prospection_directe"], budget_mensuel_eur: 250 }], budget_mensuel_total_eur: 0 } } as never;
    const r = reprendreManquants(l, precedent);
    const d = r.livrable.donnees as Record<string, any>;
    expect(d.diagnostic_achat.comment_ils_achetent).toBe("Par recommandation.");
    expect(d.economie.cout_max_par_client_eur).toBe(36000);
    expect(d.canaux_ecartes).toHaveLength(1);
    expect(d.validation_canaux_payants).toEqual([{ moyen: "linkedin_ads", verdict: "test" }]);
    expect(d.budget_mensuel_total_eur).toBe(500);
    expect(r.rectifications).toHaveLength(5);
    const complet = { ...(precedent as object), donnees: { ...(precedent as any).donnees, diagnostic_achat: { comment_ils_achetent: "Nouveau." } } } as never;
    expect(reprendreManquants(complet, precedent).rectifications).toEqual([]);
  });
});

describe("v8 : faisabilité et LinkedIn alignés sur le calcul et la mesure", () => {
  it("le résumé perd l'ancienne explication recopiée et finit par celle du calcul", () => {
    const k = { atteignable: false, raisons: ["1778 € nécessaires pour 160 contacts, 860 € disponibles d'ici l'échéance"] } as never;
    expect(resumeSelonCalcul("Mix humain et LinkedIn. Non atteignable d'après le calcul : 0 € disponibles. Il faudrait environ 1050 € par mois.", k))
      .toBe("Mix humain et LinkedIn. Non atteignable d'après le calcul : 1778 € nécessaires pour 160 contacts, 860 € disponibles d'ici l'échéance.");
  });
  it("validation LinkedIn restée à 430 000 membres alors que 53 000 ont été mesurés : refusée, puis alignée par le code", () => {
    const etroit = audience({ zones: ["France"], secteurs: ["Fret et transit"], fonctions: ["Direction générale", "Opérations"] }, 53_000);
    (etroit.resultat as any).projection = { leads: 3.1, rendez_vous: 1.5, cout_par_lead_eur: 160 };
    const ms = [audience({ zones: ["France"], secteurs: ["Transport et logistique"] }, 430_000), etroit];
    const d = { canaux_retenus: canaux(["linkedin_ads"], ["prospection_directe"]), validation_canaux_payants: [valide({ moyen: "linkedin_ads", demande_mesuree: 430_000, suffit_objectif: false })], entonnoir: { taille_marche_cible: 6478 } };
    expect(controlerValidationCanaux(d, ms).join(" ")).toMatch(/ta validation reprend 430000 membres.*53000 membres/);
    const a = alignerValidationLinkedin(d, ms);
    expect(a.donnees.validation_canaux_payants![0]).toMatchObject({ demande_mesuree: 53_000, resultats_attendus_mois: { leads: 3.1, rendez_vous: 1.5, cout_par_lead_eur: 160 } });
    expect(a.donnees.validation_canaux_payants![0].mesure).toMatch(/53000 membres \(Fret et transit ; Direction générale, Opérations ; France\)/);
    expect(controlerValidationCanaux(a.donnees, ms)).toEqual([]);
    expect(alignerValidationLinkedin(a.donnees, ms).rectifications).toEqual([]);
  });
});

describe("entonnoir : la publicité coûte de l'argent, la prospection du temps", () => {
  const d = (echeance: string) => ({
    canaux_retenus: [{ canal: "Réseau", moyens: ["reseau_proprietaire"], budget_mensuel_eur: 0, indicateur: "Nombre de RDV", objectif_mensuel: 1 },
      { canal: "Prospection", moyens: ["prospection_directe", "telephone"], budget_mensuel_eur: 0, indicateur: "Nombre de RDV", objectif_mensuel: 2 },
      { canal: "LinkedIn Ads", moyens: ["linkedin_ads"], budget_mensuel_eur: 500, indicateur: "Nombre de leads", objectif_mensuel: 1 }],
    validation_canaux_payants: [{ moyen: "linkedin_ads", pertinent: true, resultats_attendus_mois: { leads: 1, rendez_vous: 0.5, cout_par_lead_eur: 111 } }],
    budget_mensuel_total_eur: 500,
    entonnoir: { objectif_clients: 2, echeance, taux_contact_demo: 0.03, taux_demo_client: 0.125, cout_par_contact_eur: 11.11, demos_par_semaine_max: 2.5, taille_marche_cible: 6478, bases: [] },
  }) as never;
  const maintenant = new Date("2026-11-08T17:00:00Z");
  it("v9 DeltaPro : LinkedIn compte pour ses leads et rendez-vous mesurés ; la prospection en contacts par semaine", () => {
    const dec = calculerEntonnoir(d("2026-12-31"), maintenant);
    // 0,5 rendez-vous par mois mesurés chez LinkedIn pour 500 € : sur 1,7 mois, 2 leads et 860 € ; le reste des 16 démos se fait à la main.
    expect(dec).toMatchObject({ demos_necessaires: 16, contacts_payants: 2, contacts_main_par_semaine: 68, budget_necessaire_eur: 860, atteignable: false });
    expect(dec.raisons.join(" ")).not.toMatch(/€ nécessaires/);
    expect(faisabiliteCalculee({ atteignable: true, explication: "" }, dec).explication).toMatch(/environ 68 contacts par semaine faits à la main/);
    const mars = calculerEntonnoir(d("2027-03-31"), maintenant);
    expect(mars).toMatchObject({ contacts_payants: 5, contacts_main_par_semaine: 23, budget_necessaire_eur: 2339, budget_disponible_eur: 2339, atteignable: true });
  });
  it("v10 DeltaPro : coût par contact à 0 accepté quand LinkedIn a ses résultats mesurés ; refusé pour une régie sans mesure", () => {
    const l = (validation: unknown[]) => ({ resume: "r", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [],
      donnees: { ...(d("2027-03-31") as object), validation_canaux_payants: validation, entonnoir: { ...(d("2027-03-31") as any).entonnoir, cout_par_contact_eur: 0 } } }) as never;
    expect(controlerStrategie(l([{ moyen: "linkedin_ads", pertinent: true, resultats_attendus_mois: { leads: 2.3, rendez_vous: 1.1, cout_par_lead_eur: 111 } }]), 500).problemes.join(" ")).not.toMatch(/coût par contact nul/);
    expect(controlerStrategie(l([]), 500).problemes.join(" ")).toMatch(/coût par contact nul alors que « LinkedIn Ads » dépense sans leads ni rendez-vous mesurés/);
  });
});
