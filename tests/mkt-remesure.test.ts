import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM, type Message, type DefOutil, type Reponse } from "../src/server/mkt/llm";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { brancherConnexionDirecteur } from "../src/server/mkt/directeur";
import { BLOQUANTS } from "../src/server/mkt/decouverte";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { remplacerOutil } from "../src/server/mkt/outils";
import { assurerMissionStrategie, type DonneesStrategie } from "../src/server/mkt/strategie";
import "../src/server/mkt/executeurs";

/**
 * Un contrôle qui demande une nouvelle mesure doit pouvoir être satisfait : avant de réécrire, le
 * stratège retrouve ses outils de mesure. Ici, le premier ciblage LinkedIn est trop large pour un
 * marché de 800 comptes ; le stratège mesure de nouveau un ciblage resserré et la version passe.
 */
const LARGE = { zones: ["France"], secteurs: ["Transport et logistique", "Services aux entreprises"], fonctions: ["Achats"], budget_mensuel_eur: 200 };
const ETROIT = { zones: ["France"], secteurs: ["Fret et transit"], fonctions: ["Direction générale"], budget_mensuel_eur: 200 };

const strategie = (audience: number, atteignable = true): DonneesStrategie => ({
  segments_prioritaires: [{ segment: "Transitaires", pourquoi: "besoin" }], positionnement: "p", propositions_valeur: ["v"],
  canaux_retenus: [{ canal: "Prospection directe", pourquoi: "cible étroite", moyens: ["prospection_directe", "messages"], budget_mensuel_eur: 300, indicateur: "rendez-vous", objectif_mensuel: 8 },
    { canal: "LinkedIn", pourquoi: "décideurs", moyens: ["linkedin_ads"], budget_mensuel_eur: 200, indicateur: "démos", objectif_mensuel: 4 }],
  canaux_ecartes: [{ canal: "Meta", pourquoi: "B2C" }],
  entonnoir: { objectif_clients: 5, echeance: new Date(Date.now() + 8 * 7 * 86_400_000).toISOString().slice(0, 10), taux_contact_demo: 0.1, taux_demo_client: 0.25,
    cout_par_contact_eur: 4, demos_par_semaine_max: atteignable ? 4 : 1, taille_marche_cible: 800, bases: ["comptage registre"] },
  budget_mensuel_total_eur: 500, faisabilite: { atteignable: true, explication: "ok" },
  validation_canaux_payants: [{ moyen: "linkedin_ads", mesure: "audience LinkedIn des décideurs", demande_mesuree: audience, pertinent: true, suffit_objectif: false,
    resultats_attendus_mois: { leads: 1.6, rendez_vous: 0.8, cout_par_lead_eur: 125 }, verdict: "Complète la prospection directe." }],
  diagnostic_achat: { comment_ils_achetent: "Par recommandation.", recherche_active: false, declencheurs: ["départ d'un déclarant"], acheteurs_nommables: true, nombre_comptes: 800, freins: ["confiance"], familles_de_canaux: "approche directe" },
  economie: { valeur_client_annuelle_eur: 7000, marge_pct: 70, cout_max_par_client_eur: 2000, base: "hypothèse de marge" },
  plan_tests: [], planning: [], risques: ["budget serré"],
});

describe.skipIf(!ADMIN_URL)("mkt : nouvelles mesures avant réécriture", () => {
  let b: BaseTest;
  let dep = "";
  let atteignable = true;
  let repli = false;
  let revues = 0;
  const ciblagesMesures: string[][] = [];
  const appel = (args: object, id: string): Reponse => ({ message: { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "audience_linkedin", arguments: JSON.stringify(args) } }] }, jetons: 1, modele: "faux" });
  const fini: Reponse = { message: { role: "assistant", content: "Fini." }, jetons: 1, modele: "faux" };

  const fauxLLM: FournisseurLLM = {
    async json<T>({ schema, messages }: { schema: object; messages: Message[] }) {
      const p = (schema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties;
      const contenu = String(messages.at(-1)?.content ?? "");
      let data: unknown;
      if ("comprehension" in p) data = { comprehension: "c", plan: ["p"], hypotheses: [], questions: [] };
      else if ("questions_pour_le_proprietaire" in p) data = { decision: "valider", consignes: "", reponses: [], questions_pour_le_proprietaire: [] };
      else if ("points_forts" in p) {
        revues++;
        data = repli ? { decision: "renvoyer", points_forts: [], a_corriger: [`remarque de la revue ${revues}`], synthese: "réserves" } : { decision: "accepter", points_forts: [], a_corriger: [], synthese: "ok" };
      }
      else if ("affirmations" in p) data = { resume: "Stratégie. L'objectif est réalisable.", affirmations: ["a", "b", "c"].map((enonce) => ({ enonce, statut: "hypothese", sources: [], confiance: 0.5 })) };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p) {
        // Le modèle reprend l'audience qu'il voit dans ses notes : la plus étroite mesurée.
        const d = strategie(contenu.includes("Audience factice : 10000") ? 10_000 : 500_000, atteignable);
        // Mode repli : la révision demandée par le directeur rend des données vides.
        data = { donnees: repli && contenu.includes("remarque de la revue") ? { ...d, canaux_retenus: [] } : d };
      } else throw new Error("schéma inattendu");
      return { data: data as T, jetons: 1, modele: "faux" };
    },
    async outils(o: { messages: Message[]; outils: DefOutil[] }): Promise<Reponse> {
      const dernier = o.messages.at(-1)!;
      if (dernier.role === "tool") return fini;
      // Phase de nouvelles mesures : seuls les outils de mesure sont proposés.
      if (String(dernier.content ?? "").startsWith("Avant de réécrire")) {
        expect(o.outils.map((d) => d.function.name).sort()).toEqual(["audience_linkedin", "compter_entreprises", "volumes_recherche"]);
        return appel(ETROIT, "remesure");
      }
      return appel(LARGE, "enquete");
    },
  };

  beforeAll(async () => {
    brancherReveil(async () => {});
    brancherLLM(fauxLLM);
    remplacerOutil("audience_linkedin", async (a) => {
      const secteurs = (a.secteurs as string[]) ?? [];
      ciblagesMesures.push(secteurs);
      const total = secteurs.includes("Services aux entreprises") ? 500_000 : 10_000;
      const resultat = { statut: "mesure", le: "2026-11-08", ciblage: { zones: a.zones, secteurs, fonctions: a.fonctions }, libelles: {}, introuvables: [], total, actifs: 0, cpc: null, cpm: null, objectif: "WEBSITE_VISIT", budget_mensuel_eur: 200, projection: {} };
      return { texte: `Audience factice : ${total} membres.`, mesure: { type: "audience_linkedin", statut: "mesure", entree: a, resultat } };
    });
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    await synchroniserCatalogue(b.sql);
    const [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    const achat = Object.fromEntries(BLOQUANTS.map(([c]) => [c, b.sql.json({ texte: "connu" })]));
    await b.sql`update mkt.profils set ${b.sql(achat)}, valide_le = now() where departement_id = ${dep}`;
  }, 110_000);
  afterAll(async () => { brancherLLM(null); await b?.fermer(); });

  it("ciblage LinkedIn trop large : le stratège mesure de nouveau, resserré, et la version passe les contrôles", async () => {
    const mission = (await assurerMissionStrategie(b.sql, dep, "profil", { type: "directeur", id: "t" }))!;
    expect(await traiter("w", b.sql, mission)).toBe("succeeded");
    const l = await b.sql`select version, controles from mkt.livrables where mission_id = ${mission} order by version`;
    expect(l[0].controles.problemes.join(" ")).toMatch(/hors cible/);
    expect(l.at(-1)!.controles.ok).toBe(true);
    expect(ciblagesMesures).toEqual([["Transport et logistique", "Services aux entreprises"], ["Fret et transit"]]);
    const mesures = await b.sql`select resultat->>'total' as total from mkt.mesures where mission_id = ${mission} order by cree_le`;
    expect(mesures.map((x) => Number(x.total))).toEqual([500_000, 10_000]);
    expect((await b.sql`select statut from mkt.strategies where departement_id = ${dep} order by version desc limit 1`)[0].statut).toBe("proposee");
  });

  it("dite atteignable contre le calcul, même après correction : proposée, faisabilité écrite par le calcul avec ce qu'il faudrait", async () => {
    await b.sql`update mkt.strategies set statut = 'modifications_demandees', commentaire_proprietaire = 'refaire' where departement_id = ${dep}`;
    atteignable = false;
    const mission = (await assurerMissionStrategie(b.sql, dep, "profil", { type: "directeur", id: "t" }))!;
    expect(await traiter("w", b.sql, mission)).toBe("succeeded");
    const l = await b.sql`select version, controles from mkt.livrables where mission_id = ${mission} order by version`;
    expect(l[0].controles.problemes.join(" ")).toMatch(/Tu annonces l'objectif atteignable/);
    expect(l.at(-1)!.controles.rectifications.join(" ")).toMatch(/Faisabilité réécrite par le calcul/);
    const [s] = await b.sql`select statut, contenu from mkt.strategies where departement_id = ${dep} order by version desc limit 1`;
    expect(s.statut).toBe("proposee");
    expect(s.contenu.faisabilite.atteignable).toBe(false);
    expect(s.contenu.faisabilite.explication).toMatch(/Il faudrait pouvoir tenir .* démos par semaine/);
    expect(s.contenu.resume).toMatch(/^Stratégie\. Non atteignable d'après le calcul/);
  });

  it("révision ratée après la revue : la version conforme est soumise avec les remarques faites sur ELLE, pas sur la révision ratée", async () => {
    await b.sql`update mkt.strategies set statut = 'modifications_demandees', commentaire_proprietaire = 'refaire' where departement_id = ${dep}`;
    atteignable = true; repli = true; revues = 0;
    const mission = (await assurerMissionStrategie(b.sql, dep, "profil", { type: "directeur", id: "t" }))!;
    expect(await traiter("w", b.sql, mission)).toBe("succeeded");
    repli = false;
    const [s] = await b.sql`select statut, contenu from mkt.strategies where departement_id = ${dep} order by version desc limit 1`;
    expect(s.statut).toBe("proposee");
    expect(s.contenu.canaux_retenus.length).toBe(2);
    expect(s.contenu.reserves_directeur).toEqual([expect.stringMatching(/la version \d, conforme, est soumise/), "remarque de la revue 1"]);
  });
});
