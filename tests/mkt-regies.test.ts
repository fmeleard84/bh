import { brancherMesuresFactices, outilsMesurant } from "./mesures-factices";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, creerMission, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM } from "../src/server/mkt/llm";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { brancherConnexionDirecteur } from "../src/server/mkt/directeur";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { approuverCampagne, avancerSimulations, brancherConnexionCampagnes, controlerPlan, totaux } from "../src/server/mkt/campagnes";
import { PLATEFORMES, volumeMotCle, type PlanGenerique } from "../src/server/mkt/plateformes";
import { brancherRedaction, clientSimule } from "../src/server/mkt/redaction";
import "../src/server/mkt/executeurs";

const CQ = { secteurs: ["Mutuelles et prévoyance", "Assurance"], tailles: ["201-500", "501-1000"], fonctions: ["Marketing"] };
const R = { cout_par_lead_max_eur: 400, depense_max_eur: 2000, ctr_min_pct: 0.1 };
const planGoogle = (o: Partial<PlanGenerique> = {}): PlanGenerique => ({
  nom: "Recherche — visibilité IA mutuelles", objectif: "génération de leads", budget_quotidien_eur: 20, duree_jours: 6,
  ciblage: { mots_cles: [{ texte: "visibilité mutuelle chatgpt", correspondance: "expression" }, { texte: "audit visibilité ia entreprise", correspondance: "exacte" }, { texte: "être cité par chatgpt", correspondance: "expression" }],
    mots_cles_negatifs: ["gratuit", "emploi"], zones: ["France"], langues: ["fr"] },
  creations: [{ titres: ["Visibilité IA des mutuelles", "Audit de visibilité IA", "Ce que ChatGPT dit de vous"], descriptions: ["Vérifiez ce que les assistants IA répondent sur vos garanties.", "Diagnostic sans rien changer à votre site."], url_finale: "https://isoligne.com" }],
  cible_qualification: CQ, regles_arret: R, ...o,
});
const planChatgpt = (o: Partial<PlanGenerique> = {}): PlanGenerique => ({
  nom: "ChatGPT — garanties mutuelle", objectif: "génération de leads", budget_quotidien_eur: 15, duree_jours: 5,
  ciblage: { sujets: ["comparer les garanties de mutuelle", "savoir si chatgpt cite mon entreprise"], zones: ["France"], langues: ["fr"] },
  creations: [{ titre: "Ce que ChatGPT dit de votre mutuelle", texte: "Comparer les garanties de mutuelle avec un assistant IA ? Vérifiez ce qu'il répond sur la vôtre.", appel_action: "Demander le diagnostic", url_finale: "https://isoligne.com" }],
  cible_qualification: CQ, regles_arret: R, ...o,
});

describe("régies simulées : Google Ads et publicité ChatGPT", () => {
  it("Google : règles de la plateforme", () => {
    expect(PLATEFORMES.google_ads.valider(planGoogle())).toEqual([]);
    const e = PLATEFORMES.google_ads.valider(planGoogle({
      ciblage: { mots_cles: [{ texte: "x", correspondance: "floue" as never }], zones: ["Mars"] },
      creations: [{ titres: ["Un titre beaucoup trop long pour Google Ads"], descriptions: ["d"], url_finale: "http://x" }],
      cible_qualification: { secteurs: ["Pâtisserie"], tailles: [], fonctions: [] },
    })).join("\n");
    expect(e).toMatch(/correspondance inconnue/);
    expect(e).toMatch(/zone inconnue : Mars/);
    expect(e).toMatch(/3 à 15 titres/);
    expect(e).toMatch(/titre de plus de 30 caractères/);
    expect(e).toMatch(/URL finale https/);
    expect(e).toMatch(/secteurs inconnu\(s\) : Pâtisserie/);
  });
  it("Google : reproductible, sensible aux mots-clés et à la qualité des annonces", () => {
    const G = PLATEFORMES.google_ads;
    expect(G.journee(planGoogle(), 2, 7)).toEqual(G.journee(planGoogle(), 2, 7));
    expect(volumeMotCle({ texte: "visibilité ia", correspondance: "large" })).toBeGreaterThan(volumeMotCle({ texte: "visibilité ia", correspondance: "exacte" }));
    const sansMot = planGoogle({ creations: [{ titres: ["Bonjour", "Bienvenue", "Découvrez"], descriptions: ["Texte.", "Autre."], url_finale: "https://isoligne.com" }], ciblage: { ...planGoogle().ciblage, mots_cles_negatifs: [] } });
    const somme = (p: PlanGenerique) => Array.from({ length: 20 }, (_, j) => G.journee(p, j + 1, 3)).reduce((a, d) => a + d.clics, 0);
    expect(somme(planGoogle())).toBeGreaterThan(somme(sansMot));
    for (let j = 1; j < 10; j++) expect(G.journee(planGoogle(), j, 1).depense_cents).toBeLessThanOrEqual(2000);
  });
  it("ChatGPT : règles, reproductible, annonce pertinente au sujet mieux cliquée", () => {
    const C = PLATEFORMES.chatgpt_ads;
    expect(C.valider(planChatgpt())).toEqual([]);
    expect(C.valider(planChatgpt({ budget_quotidien_eur: 2, ciblage: { sujets: [], zones: ["France"] } })).join(" ")).toMatch(/5 €.*1 à 10 sujets|1 à 10 sujets/);
    expect(C.journee(planChatgpt(), 4, 9)).toEqual(C.journee(planChatgpt(), 4, 9));
    const horsSujet = planChatgpt({ creations: [{ titre: "Notre société", texte: "Nous sommes une belle maison, depuis 1990.", appel_action: "Voir", url_finale: "https://isoligne.com" }] });
    const somme = (p: PlanGenerique) => Array.from({ length: 20 }, (_, j) => C.journee(p, j + 1, 5)).reduce((a, d) => a + d.clics, 0);
    expect(somme(planChatgpt())).toBeGreaterThan(somme(horsSujet));
  });
  it("plafond du canal appliqué à chaque régie", () => {
    const l = { resume: "", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [], donnees: { campagnes: [planGoogle({ budget_quotidien_eur: 30, duree_jours: 30 })] } };
    expect(controlerPlan(l, 300, "google_ads").join(" ")).toMatch(/au-delà du plafond du canal \(300 €\/mois\)/);
    expect(controlerPlan(l, 1000, "google_ads")).toEqual([]);
  });
});

describe.skipIf(!ADMIN_URL)("mkt : la stratégie retient Google Ads et la publicité ChatGPT ; même moteur que LinkedIn", () => {
  let b: BaseTest;
  let admin = "";
  let dep = "";
  const fauxLLM: FournisseurLLM = {
    async json<T>({ schema }: { schema: object }) {
      const p = (schema as { properties: Record<string, { properties?: Record<string, { items?: { properties?: Record<string, { properties?: Record<string, unknown> }> } }> }> }).properties;
      let data: unknown;
      if ("message_proprietaire" in p) data = { message_proprietaire: "Point.", questions_au_proprietaire: [], reponses_agents: [], missions: [],
        profil_maj: { offre: [], modele_economique: "", segments: [], zones: [], cycle_vente: "", valeur_client: "", capacite_commerciale: "", contraintes: [], objectifs: "", budget: "", questions_ouvertes: [] } };
      else if ("comprehension" in p) data = { comprehension: "c", plan: [], hypotheses: [], questions: [] };
      else if ("questions_pour_le_proprietaire" in p) data = { decision: "valider", consignes: "", reponses: [], questions_pour_le_proprietaire: [] };
      else if ("points_forts" in p) data = { decision: "accepter", points_forts: [], a_corriger: [], synthese: "ok" };
      else if ("affirmations" in p) data = { resume: "Plan de test.", affirmations: [{ enonce: "a", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "b", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "c", statut: "inconnu", sources: [], confiance: 0 }] };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p && p.donnees.properties && "campagnes" in p.donnees.properties) {
        const ciblage = p.donnees.properties.campagnes.items?.properties?.ciblage?.properties ?? {};
        data = { donnees: { campagnes: ["mots_cles" in ciblage ? planGoogle() : planChatgpt()], hypotheses: ["coût par lead attendu : 150 €"] } };
      } else throw new Error("schéma inattendu");
      return { data: data as T, jetons: 1, modele: "faux" };
    },
    outils: outilsMesurant((n) => (n === "volumes_recherche" ? { mots: (planGoogle().ciblage.mots_cles as { texte: string }[]).map((m) => m.texte), zones: ["France"], budget_mensuel_eur: 300 } : null)),
  };
  const vider = async () => { for (let i = 0; i < 60 && (await traiter("w", b.sql)); i++); };

  beforeAll(async () => {
    process.env.MKT_SIM_MINUTES_PAR_JOUR = "0";
    brancherReveil(async () => {});
    brancherLLM(fauxLLM);
    brancherMesuresFactices();
    brancherRedaction(clientSimule());
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    brancherConnexionCampagnes(() => b.sql);
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    // Le stratège a choisi deux régies par leurs moyens ; les noms de canaux ne les désignent pas.
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", positionnement: "p", propositions_valeur: [], segments_prioritaires: [],
                  canaux_retenus: [{ canal: "Capter l'intention", moyens: ["google_ads"], budget_mensuel_eur: 600, indicateur: "démos", objectif_mensuel: 2 },
                                   { canal: "Test conversationnel", moyens: ["chatgpt_ads"], budget_mensuel_eur: 450, indicateur: "démos", objectif_mensuel: 1 }] } as never)}, 105000)`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values
                (${dep}, 'Capter l''intention', 'allocation', 60000, '*******'), (${dep}, 'Test conversationnel', 'allocation', 45000, '*******')`;
  }, 120_000);
  afterAll(async () => { brancherLLM(null); brancherRedaction(null); await b?.fermer(); });

  it("recrutement selon les moyens : les deux experts, pas de Copywriter ; une campagne par régie, en attente d'approbation", async () => {
    await creerMission({ departementId: dep, type: "tour_directeur", titre: "tour", enFile: true, acteur: { type: "systeme" } }, b.sql);
    await vider();
    const recrues = await b.sql`select contexte->>'agent_slug' as a from mkt.missions where departement_id = ${dep} and type = 'agent' order by a`;
    expect(recrues.map((r) => r.a)).toEqual(["chatgpt-ads-expert", "google-ads-expert"]);
    const cs = await b.sql`select plateforme, statut, ciblage from mkt.campagnes where departement_id = ${dep} order by plateforme`;
    expect(cs.map((c) => [c.plateforme, c.statut])).toEqual([["chatgpt_ads", "proposee"], ["google_ads", "proposee"]]);
    expect(cs[1].ciblage.cible_qualification).toEqual(CQ);
    const ap = await b.sql`select titre, perimetre from mkt.approbations where departement_id = ${dep} and type = 'depense' order by titre`;
    expect(ap.map((a) => a.titre)).toEqual(["Campagne Google Ads (recherche) « Recherche — visibilité IA mutuelles »", "Campagne Publicité ChatGPT « ChatGPT — garanties mutuelle »"]);
    expect(ap[0].perimetre.canal).toBe("Capter l'intention");
  });

  it("Google approuvée : lancée sur la régie simulée, journées, budget consommé sur son canal, leads jugés contre la cible de qualification", async () => {
    const [c] = await b.sql`select id from mkt.campagnes where departement_id = ${dep} and plateforme = 'google_ads'`;
    await approuverCampagne({ id: admin }, c.id, b.sql);
    await vider();
    const [x] = await b.sql`select statut, id_externe from mkt.campagnes where id = ${c.id}`;
    expect(x.statut).toBe("active");
    expect(x.id_externe).toMatch(/^sim-customers\/campaigns\//);
    for (let j = 0; j < 7; j++) await avancerSimulations(b.sql);
    const t = await totaux(b.sql, c.id);
    expect(t.jours).toBeGreaterThan(0);
    const [cons] = await b.sql`select canal, sum(montant_cents)::int as m from mkt.budget_mouvements where reference like ${`campagne:${c.id}:j%`} and type = 'consommation' group by canal`;
    expect(cons.canal).toBe("Capter l'intention");
    const leads = await b.sql`select secteur, taille, fonction, qualification, source from mkt.leads where campagne_id = ${c.id}`;
    for (const l of leads) {
      const ok = CQ.secteurs.includes(l.secteur) && CQ.tailles.includes(l.taille) && CQ.fonctions.includes(l.fonction);
      expect(l.qualification).toBe(ok ? "qualifie" : "non_qualifie");
      expect(l.source).toMatch(/simulation/);
    }
    // La campagne ChatGPT n'a pas bougé : rien sans approbation.
    expect((await b.sql`select statut from mkt.campagnes where departement_id = ${dep} and plateforme = 'chatgpt_ads'`)[0].statut).toBe("proposee");
  });
});
