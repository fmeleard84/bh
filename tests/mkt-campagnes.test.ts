import { brancherMesuresFactices, outilsMesurant } from "./mesures-factices";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, creerMission, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM } from "../src/server/mkt/llm";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { brancherConnexionDirecteur } from "../src/server/mkt/directeur";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { agenda, approuverCampagne, avancerSimulations, brancherConnexionCampagnes, controlerPlan, totaux } from "../src/server/mkt/campagnes";
import { estimerAudience, journee, qualite, validerCampagne, type PlanCampagne } from "../src/server/mkt/simulateur-linkedin";
import "../src/server/mkt/executeurs";

const plan = (o: Partial<PlanCampagne> = {}): PlanCampagne => ({
  nom: "Mutuelles — diagnostic IA", objectif: "génération de leads",
  ciblage: { fonctions: ["Marketing", "Direction générale"], seniorites: ["Directeur"], secteurs: ["Mutuelles et prévoyance", "Assurance"], tailles: ["201-500", "501-1000"], zones: ["France"] },
  budget_quotidien_eur: 20, duree_jours: 5,
  creations: [{ titre: "Ce que les IA disent de votre mutuelle", texte: "Les assistants IA répondent déjà à vos adhérents. Vérifiez qu'ils citent vos vraies garanties et vos vrais tarifs, sans rien ajouter à votre site.", appel_action: "Demander le diagnostic" }],
  regles_arret: { cout_par_lead_max_eur: 200, depense_max_eur: 500, ctr_min_pct: 0.1 }, ...o,
});

describe("simulateur LinkedIn Ads", () => {
  it("applique les règles de la plateforme", () => {
    expect(validerCampagne(plan())).toEqual([]);
    const e = validerCampagne(plan({ budget_quotidien_eur: 5, ciblage: { ...plan().ciblage, secteurs: ["Pâtisserie"] }, regles_arret: { cout_par_lead_max_eur: 0, depense_max_eur: 0, ctr_min_pct: 0 } }));
    expect(e.join(" ")).toMatch(/au moins 10 €/);
    expect(e.join(" ")).toMatch(/facette secteurs inconnue de la plateforme : Pâtisserie/);
    expect(e.join(" ")).toMatch(/règles d'arrêt manquantes/);
    // LinkedIn refuse un groupe de campagnes sous 100 € au total.
    expect(validerCampagne(plan({ budget_quotidien_eur: 15, duree_jours: 5 })).join(" ")).toMatch(/budget total de 75 € \(15 € × 5 jours\) : la plateforme exige au moins 100 €/);
  });
  it("est reproductible et sensible aux choix", () => {
    expect(journee(plan(), 3, 42)).toEqual(journee(plan(), 3, 42));
    expect(journee(plan(), 3, 42)).not.toEqual(journee(plan(), 4, 42));
    expect(estimerAudience(plan().ciblage)).toBeLessThan(estimerAudience({ ...plan().ciblage, secteurs: [], tailles: [] }));
    const sansAppel = plan({ creations: [{ titre: "x".repeat(150), texte: "court", appel_action: "" }] });
    expect(qualite(plan())).toBeGreaterThan(qualite(sansAppel));
    expect(journee(plan(), 1, 1).depense_cents).toBeLessThanOrEqual(2000);
  });
  it("le plan respecte le plafond mensuel du canal", () => {
    const l = { resume: "", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [], donnees: { campagnes: [plan({ budget_quotidien_eur: 20, duree_jours: 30 })] } };
    expect(controlerPlan(l, 200).join(" ")).toMatch(/au-delà du plafond du canal \(200 €\/mois\)/);
    expect(controlerPlan(l, 1000)).toEqual([]);
  });
});

describe.skipIf(!ADMIN_URL)("mkt : campagne LinkedIn de bout en bout, en simulation (lots L9 à L11)", () => {
  let b: BaseTest;
  let admin = "";
  let dep = "";
  const fauxLLM: FournisseurLLM = {
    async json<T>({ schema }: { schema: object }) {
      const p = (schema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties;
      let data: unknown;
      if ("message_proprietaire" in p) data = { message_proprietaire: "Point.", questions_au_proprietaire: [], reponses_agents: [], missions: [],
        profil_maj: { offre: [], modele_economique: "", segments: [], zones: [], cycle_vente: "", valeur_client: "", capacite_commerciale: "", contraintes: [], objectifs: "", budget: "", questions_ouvertes: [] } };
      else if ("comprehension" in p) data = { comprehension: "c", plan: [], hypotheses: [], questions: [] };
      else if ("questions_pour_le_proprietaire" in p) data = { decision: "valider", consignes: "", reponses: [], questions_pour_le_proprietaire: [] };
      else if ("points_forts" in p) data = { decision: "accepter", points_forts: [], a_corriger: [], synthese: "ok" };
      else if ("affirmations" in p) data = { resume: "Une campagne de test.", affirmations: [{ enonce: "a", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "b", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "c", statut: "inconnu", sources: [], confiance: 0 }] };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p && p.donnees.properties && "campagnes" in p.donnees.properties) data = { donnees: { campagnes: [plan()], hypotheses: ["coût par lead attendu : 80 €"] } };
      else if ("ce_qui_a_fonctionne" in p) data = { ce_qui_a_fonctionne: ["ciblage mutuelles"], ce_qui_na_pas_fonctionne: [], incertain: ["résultats simulés"], recommandations: ["passer en réel"] };
      else throw new Error("schéma inattendu");
      return { data: data as T, jetons: 1, modele: "faux" };
    },
    outils: outilsMesurant((n) => (n === "audience_linkedin" ? { ...plan().ciblage, budget_mensuel_eur: 300 } : null)),
  };
  const vider = async () => { for (let i = 0; i < 40 && (await traiter("w", b.sql)); i++); };

  beforeAll(async () => {
    process.env.MKT_SIM_MINUTES_PAR_JOUR = "0.5"; // fractionnaire, comme en aperçu
    process.env.MKT_RAPPORT_HEURES = "1";
    brancherReveil(async () => {});
    brancherLLM(fauxLLM);
    brancherMesuresFactices();
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    brancherConnexionCampagnes(() => b.sql);
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    // Stratégie validée avec un canal LinkedIn Ads à 200 €/mois.
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", positionnement: "p", propositions_valeur: [], segments_prioritaires: [],
                  canaux_retenus: [{ canal: "LinkedIn Ads (campagnes sponsorisées)", budget_mensuel_eur: 200, indicateur: "démos", objectif_mensuel: 2 }] } as never)}, 20000)`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values (${dep}, 'LinkedIn Ads (campagnes sponsorisées)', 'allocation', 20000, '*******')`;
  }, 120_000);
  afterAll(async () => { brancherLLM(null); await b?.fermer(); });

  it("recrutement → plan contrôlé → campagne proposée avec sa demande de dépense ; rien n'est lancé sans approbation", async () => {
    const t = await creerMission({ departementId: dep, type: "tour_directeur", titre: "tour", enFile: true, acteur: { type: "systeme" } }, b.sql);
    expect(t).toBeTruthy();
    await vider();
    const agents = await b.sql`select contexte->>'agent_slug' as a from mkt.missions where departement_id = ${dep} and type = 'agent' order by a`;
    expect(agents.map((x) => x.a)).toEqual(["copywriter", "linkedin-ads-expert"]);
    const [c] = await b.sql`select id, statut, audience_estimee, simulation from mkt.campagnes where departement_id = ${dep}`;
    expect(c).toMatchObject({ statut: "proposee", simulation: true });
    const [a] = await b.sql`select type, statut, perimetre from mkt.approbations where departement_id = ${dep} and type = 'depense'`;
    expect(a.statut).toBe("demandee");
    expect(a.perimetre.actions).toEqual(["creer", "activer", "mettre_en_pause"]);
    expect((await b.sql`select count(*)::int as n from mkt.actions_externes`)[0].n).toBe(0);
  });

  it("approbation → réservation, création, relecture, activation idempotentes ; journées simulées ; budget consommé ; leads qualifiés", async () => {
    const [c] = await b.sql`select id from mkt.campagnes where departement_id = ${dep}`;
    await approuverCampagne({ id: admin }, c.id, b.sql);
    await vider();
    const [x] = await b.sql`select statut, id_externe from mkt.campagnes where id = ${c.id}`;
    expect(x.statut).toBe("active");
    expect(x.id_externe).toMatch(/^sim-urn:li:sponsoredCampaign:/);
    const actions = await b.sql`select capacite from mkt.actions_externes where campagne_id = ${c.id} order by cree_le`;
    expect(actions.map((r) => r.capacite)).toEqual(["creer_brouillon", "activer"]);
    const [res] = await b.sql`select montant_cents::int from mkt.budget_mouvements where reference = ${`campagne:${c.id}`} and type = 'reservation'`;
    expect(res.montant_cents).toBe(2000 * 5);
    for (let j = 0; j < 6; j++) {
      await avancerSimulations(b.sql);
      if (j === 0) {
        const [p] = await b.sql`select extract(epoch from prochain_jour_le - now())::int as s from mkt.campagnes where id = ${c.id}`;
        expect(p.s).toBeGreaterThan(20);
        expect(p.s).toBeLessThanOrEqual(30);
      }
      await b.sql`update mkt.campagnes set prochain_jour_le = now() where id = ${c.id} and statut = 'active'`;
    }
    const t = await totaux(b.sql, c.id);
    expect(t.jours).toBe(5);
    expect(t.depense_eur).toBeGreaterThan(0);
    expect((await b.sql`select statut from mkt.campagnes where id = ${c.id}`)[0].statut).toBe("terminee");
    const [cons] = await b.sql`select coalesce(sum(montant_cents), 0)::int as c from mkt.budget_mouvements where reference like ${`campagne:${c.id}:j%`} and type = 'consommation'`;
    expect(cons.c).toBe(Math.round(t.depense_eur * 100));
    const leads = await b.sql`select qualification, simulation from mkt.leads where campagne_id = ${c.id}`;
    expect(leads.length).toBe(t.leads);
    expect(leads.every((l) => l.simulation)).toBe(true);
    // Fin de campagne : le reliquat de réservation est libéré, l'engagé égale la dépense réelle (simulée).
    await agenda(b.sql);
    const [eng] = await b.sql`select sum(case when type in ('reservation', 'consommation') then montant_cents when type = 'liberation' then -montant_cents else 0 end)::int as e
                              from mkt.budget_mouvements where departement_id = ${dep} and reference like ${`campagne:${c.id}%`}`;
    expect(eng.e).toBe(Math.round(t.depense_eur * 100));
  });

  it("bilan de fin de campagne enregistré comme apprentissage marqué simulation ; rapport chiffré par le code", async () => {
    await vider();
    const [a] = await b.sql`select bilan, issu_de_simulation from mkt.apprentissages where departement_id = ${dep}`;
    expect(a.issu_de_simulation).toBe(true);
    expect(a.bilan.recommandations).toEqual(["passer en réel"]);
    const msgs = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and contenu like 'Point.%Chiffres de la semaine%'`;
    expect(msgs.length).toBe(1);
  });

  it("une règle d'arrêt met la campagne en pause sans attendre personne", async () => {
    const t = await creerMission({ departementId: dep, type: "tour_directeur", titre: "tour", enFile: true, acteur: { type: "systeme" } }, b.sql);
    expect(t).toBeTruthy();
    // Deuxième campagne, approuvée, avec une dépense maximale minuscule.
    const [m] = await b.sql`select mission_id, connexion_id from mkt.campagnes where departement_id = ${dep} limit 1`;
    const [ap] = await b.sql`insert into mkt.approbations (departement_id, type, objet_type, titre, perimetre, statut, demandee_par_type)
                             values (${dep}, 'depense', 'campagne', 'c2', ${b.sql.json({ actions: ["creer", "activer", "mettre_en_pause"] } as never)}, 'approuvee', 'directeur') returning id`;
    const p = plan({ regles_arret: { cout_par_lead_max_eur: 200, depense_max_eur: 1, ctr_min_pct: 0.1 } });
    const [c2] = await b.sql`insert into mkt.campagnes (departement_id, connexion_id, mission_id, approbation_id, nom, objectif, ciblage, creations, regles_arret, budget_quotidien_cents, duree_jours, statut, prochain_jour_le)
                             values (${dep}, ${m.connexion_id}, ${m.mission_id}, ${ap.id}, 'c2', ${p.objectif}, ${b.sql.json(p.ciblage as never)}, ${b.sql.json(p.creations as never)},
                                     ${b.sql.json(p.regles_arret as never)}, 1500, 10, 'active', now()) returning id`;
    await avancerSimulations(b.sql);
    const [x] = await b.sql`select statut, motif_statut from mkt.campagnes where id = ${c2.id}`;
    expect(x.statut).toBe("en_pause");
    expect(x.motif_statut).toMatch(/dépense maximale atteinte/);
    expect((await b.sql`select count(*)::int as n from mkt.actions_externes where campagne_id = ${c2.id} and capacite = 'mettre_en_pause'`)[0].n).toBe(1);
    await vider();
    expect((await b.sql`select count(*)::int as n from mkt.apprentissages where campagne_id = ${c2.id}`)[0].n).toBe(1);
  });
});
