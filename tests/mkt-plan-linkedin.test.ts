import { brancherMesuresFactices } from "./mesures-factices";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, creerMission, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM, type Message, type Reponse } from "../src/server/mkt/llm";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { brancherConnexionDirecteur } from "../src/server/mkt/directeur";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { brancherConnexionCampagnes } from "../src/server/mkt/campagnes";
import { remplacerOutil } from "../src/server/mkt/outils";
import { annoncerLivrable } from "../src/server/mkt/annonces";
import "../src/server/mkt/executeurs";

/**
 * Plan LinkedIn DeltaPro v11, rejoué : l'expert mesure un ciblage large (950 000 membres) puis
 * recopie dans sa campagne un ciblage qu'il n'a jamais mesuré, à chaque version. Avec les ciblages
 * resserrés mesurés par le stratège, la campagne les reprend (dernier recours) et est proposée ;
 * sans eux, le plan n'aboutit pas, le propriétaire en est informé et le directeur le relance une fois.
 */
const LARGE = { zones: ["France", "Antilles-Guyane"], secteurs: ["Transport et logistique"], fonctions: ["Direction générale", "Opérations", "Achats"], seniorites: ["Directeur"], tailles: [] as string[] };
const ETROIT = { zones: ["France"], secteurs: ["Fret et transit"], fonctions: ["Direction générale", "Opérations"], seniorites: ["Directeur", "Responsable"], tailles: ["11-50", "51-200"] };
const campagne = { nom: "Renfort douane", objectif: "génération de leads", ciblage: LARGE, budget_quotidien_eur: 13, duree_jours: 30,
  creations: [{ titre: "Vos pics de déclarations sans recruter", texte: "Une équipe de déclarants en renfort, payée au volume de vos flux.", appel_action: "Simuler mon coût" }],
  regles_arret: { cout_par_lead_max_eur: 150, depense_max_eur: 390, ctr_min_pct: 0.2 } };

describe.skipIf(!ADMIN_URL)("mkt : plan LinkedIn au ciblage non mesuré (DeltaPro v11)", () => {
  let b: BaseTest;
  let admin = "";
  const fini: Reponse = { message: { role: "assistant", content: "Fini." }, jetons: 1, modele: "faux" };
  const fauxLLM: FournisseurLLM = {
    async json<T>({ schema }: { schema: object; messages: Message[] }) {
      const p = (schema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties;
      let data: unknown;
      if ("message_proprietaire" in p) data = { message_proprietaire: "", questions_au_proprietaire: [], reponses_agents: [], missions: [],
        profil_maj: { offre: [], modele_economique: "", segments: [], zones: [], cycle_vente: "", valeur_client: "", capacite_commerciale: "", contraintes: [], objectifs: "", budget: "", questions_ouvertes: [] } };
      else if ("comprehension" in p) data = { comprehension: "c", plan: [], hypotheses: [], questions: [] };
      else if ("questions_pour_le_proprietaire" in p) data = { decision: "valider", consignes: "", reponses: [], questions_pour_le_proprietaire: [] };
      else if ("points_forts" in p) data = { decision: "accepter", points_forts: [], a_corriger: [], synthese: "ok" };
      else if ("affirmations" in p) data = { resume: "Une campagne de test.", affirmations: ["a", "b", "c"].map((enonce) => ({ enonce, statut: "hypothese", sources: [], confiance: 0.5 })) };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p && p.donnees.properties && "campagnes" in p.donnees.properties) data = { donnees: { campagnes: [campagne], hypotheses: ["coût par lead attendu : 110 €"] } };
      else throw new Error(`schéma inattendu ${Object.keys(p)}`);
      return { data: data as T, jetons: 1, modele: "faux" };
    },
    // L'expert mesure toujours un ciblage large voisin, jamais celui qu'il met dans sa campagne.
    async outils({ messages }) {
      if (messages.at(-1)?.role === "tool") return fini;
      return { message: { role: "assistant", content: null, tool_calls: [{ id: "m", type: "function", function: { name: "audience_linkedin",
        arguments: JSON.stringify({ zones: ["France"], secteurs: ["Transport et logistique"], fonctions: ["Achats"], budget_mensuel_eur: 400 }) } }] }, jetons: 1, modele: "faux" };
    },
  };

  /** Direction avec une stratégie validée (marché de 6 478 entreprises, LinkedIn Ads à 400 €/mois), et ses mesures de stratège. */
  const direction = async (code: string, mesuresStratege: { ciblage: object; total: number }[]) => {
    await b.sql`insert into hub.societes (code, nom) values (${code}, ${code}) on conflict do nothing`;
    const dep = await creerDepartement({ id: admin }, { societe: { code } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 11, 'validee', ${b.sql.json({ resume: "r", positionnement: "p", propositions_valeur: [], segments_prioritaires: [],
                  entonnoir: { taille_marche_cible: 6478 }, canaux_retenus: [{ canal: "LinkedIn Ads", moyens: ["linkedin_ads"], budget_mensuel_eur: 400, indicateur: "leads", objectif_mensuel: 4 }] } as never)}, 40000)`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values (${dep}, 'LinkedIn Ads', 'allocation', 40000, '*******')`;
    const [{ id: ms }] = await b.sql`insert into mkt.missions (departement_id, type, titre, contexte, statut, cree_par_type)
                                     values (${dep}, 'agent', 'Stratégie', ${b.sql.json({ agent_slug: "marketing-strategist" } as never)}, 'succeeded', 'systeme') returning id`;
    for (const m of mesuresStratege) await b.sql`insert into mkt.mesures (departement_id, mission_id, type, statut, entree, resultat)
      values (${dep}, ${ms}, 'audience_linkedin', 'mesure', ${b.sql.json({ ciblage: m.ciblage, budget_mensuel_eur: 400 } as never)},
              ${b.sql.json({ statut: "mesure", le: "2026-11-08", ciblage: m.ciblage, total: m.total, actifs: 0, libelles: {}, introuvables: [], cpc: null, cpm: null, objectif: "LEAD_GENERATION", budget_mensuel_eur: 400, projection: { leads: 4.5, rendez_vous: 2.3, cout_par_lead_eur: 111 } } as never)})`;
    return dep;
  };
  const tour = async (dep: string) => traiter("w", b.sql, await creerMission({ departementId: dep, type: "tour_directeur", titre: "tour", enFile: true, acteur: { type: "systeme" } }, b.sql));
  const missionLinkedin = async (dep: string, cle: string) => (await b.sql`select id from mkt.missions where departement_id = ${dep} and cle = ${cle}`)[0]?.id as string | undefined;

  beforeAll(async () => {
    brancherReveil(async () => {});
    brancherLLM(fauxLLM);
    brancherMesuresFactices();
    remplacerOutil("audience_linkedin", async (a) => {
      const l = (k: string) => ((a[k] as string[] | undefined) ?? []);
      const ciblage = { zones: l("zones"), fonctions: l("fonctions"), seniorites: l("seniorites"), secteurs: l("secteurs"), tailles: l("tailles") };
      const total = ciblage.secteurs.includes("Fret et transit") ? 53_000 : 950_000;
      const resultat = { statut: "mesure", le: "2026-11-08", ciblage, libelles: {}, introuvables: [], total, actifs: 0, cpc: null, cpm: null, objectif: "LEAD_GENERATION", budget_mensuel_eur: 400, projection: {} };
      return { texte: `Audience factice : ${total} membres.`, mesure: { type: "audience_linkedin", statut: "mesure", entree: a, resultat } };
    });
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    brancherConnexionCampagnes(() => b.sql);
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
  }, 120_000);
  afterAll(async () => { brancherLLM(null); await b?.fermer(); });

  it("ciblages resserrés mesurés par le stratège : donnés à l'expert, et la campagne non mesurée reprend le ciblage dans la cible", async () => {
    const dep = await direction("deltapro", [{ ciblage: LARGE, total: 950_000 }, { ciblage: ETROIT, total: 53_000 }]);
    await tour(dep);
    const id = (await missionLinkedin(dep, "equipe-linkedin-ads-expert-v11"))!;
    const [m] = await b.sql`select brief, contexte from mkt.missions where id = ${id}`;
    expect(m.brief.annexes).toMatch(/Marché visé : 6478 entreprises, soit 129560 membres/);
    expect(m.brief.annexes).toMatch(/53000 membres : .*Fret et transit/);
    expect(m.brief.annexes).toMatch(/Fret et transit/); // aussi dans les facettes de la régie
    expect(m.contexte.taille_marche_cible).toBe(6478);
    expect(await traiter("w", b.sql, id)).toBe("succeeded");
    const l = await b.sql`select version, controles from mkt.livrables where mission_id = ${id} order by version`;
    // Le ciblage large a été mesuré par le stratège (950 000 membres) : refusé comme hors cible, avec le ciblage resserré à reprendre.
    expect(l[0].controles.problemes.join(" ")).toMatch(/950000 membres pour un marché de 6478 entreprises .* Reprends le ciblage mesuré dans la cible \(53000 membres/);
    expect(l.at(-1)!.controles.ok).toBe(true);
    expect(l.at(-1)!.controles.rectifications.join(" ")).toMatch(/remplacé par le ciblage mesuré dans la cible : 53000 membres/);
    const [c] = await b.sql`select statut, ciblage from mkt.campagnes where mission_id = ${id}`;
    expect(c.statut).toBe("proposee");
    expect(c.ciblage.secteurs).toEqual(["Fret et transit"]);
    const annonces = (await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'systeme'`).map((x) => String(x.contenu)).join("\n");
    expect(annonces).toMatch(/Une campagne LinkedIn Ads est proposée/);
    expect(annonces).not.toMatch(/n'a pas abouti/);
    // Deux campagnes du même plan : une seule annonce qui les nomme.
    await b.sql`insert into mkt.campagnes (departement_id, mission_id, nom, objectif, ciblage, creations, regles_arret, budget_quotidien_cents, duree_jours, plateforme)
                select departement_id, mission_id, 'Pilotage Digital', objectif, ciblage, creations, regles_arret, 1000, 19, plateforme from mkt.campagnes where mission_id = ${id}`;
    await b.sql`update mkt.campagnes set budget_quotidien_cents = 1000, duree_jours = 19 where mission_id = ${id} and nom = 'Renfort douane'`;
    await b.sql`delete from mkt.messages where departement_id = ${dep} and contenu like '%campagne%proposée%'`;
    await annoncerLivrable(b.sql, dep, "linkedin-ads-expert", id);
    const groupees = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and contenu like '%proposées%'`;
    expect(groupees.length).toBe(1);
    expect(groupees[0].contenu).toMatch(/^2 campagnes LinkedIn Ads sont proposées : « Renfort douane » \(10 € par jour pendant 19 jours, 190 € au plus\) et « Pilotage Digital » \(10 € par jour pendant 19 jours, 190 € au plus\), soit 380 € au plus en tout\./);
    expect(groupees[0].contenu).toMatch(/\|Examiner les campagnes\]\]$/);
  });

  it("aucun ciblage dans la cible : le plan n'aboutit pas, le propriétaire le lit dans la conversation, le directeur le relance une fois", async () => {
    const dep = await direction("deltapro2", []);
    await tour(dep);
    const id = (await missionLinkedin(dep, "equipe-linkedin-ads-expert-v11"))!;
    expect(await traiter("w", b.sql, id)).toBe("succeeded");
    expect((await b.sql`select resultat from mkt.missions where id = ${id}`)[0].resultat.accepte).toBe(false);
    expect((await b.sql`select count(*)::int as n from mkt.campagnes where mission_id = ${id}`)[0].n).toBe(0);
    const [annonce] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'systeme' and contenu like '%n''a pas abouti%'`;
    expect(annonce.contenu).toMatch(/« Plan de campagne LinkedIn Ads » n'a pas abouti : aucune version ne passait les contrôles\. Raison principale : Campagne « Renfort douane » : ce ciblage exact n'a pas été mesuré.* Je le relance une fois/);
    // La fin de mission a réveillé le directeur : son tour relance le plan.
    const [t] = await b.sql`select id from mkt.missions where departement_id = ${dep} and type = 'tour_directeur' and statut in ('planned', 'queued')`;
    await traiter("w", b.sql, t.id);
    expect(await missionLinkedin(dep, "equipe-linkedin-ads-expert-v11-essai2")).toBeTruthy();
    // La relance n'est pas présentée comme un nouveau lancement de l'équipe.
    const lancements = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and contenu like 'Stratégie validée%'`;
    expect(lancements.length).toBe(1);
  });
});
