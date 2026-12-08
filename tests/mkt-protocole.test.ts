import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement, reinitialiser } from "../src/server/mkt/departements";
import { brancherReveil, creerMission, prendre, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM, type Message } from "../src/server/mkt/llm";
import { remplacerOutil } from "../src/server/mkt/outils";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { appliquer, brancherConnexionDirecteur, type Tour } from "../src/server/mkt/directeur";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { envoyerMessage } from "../src/server/mkt/conversation";
import { signaler } from "../src/server/mkt/evenements";
import "../src/server/mkt/executeurs";

/**
 * Lots L3 à L5 — protocole de brief et tours du directeur, avec un modèle simulé déterministe
 * et des outils sans réseau. Ce qui est éprouvé ici, c'est la mécanique (contrôles, droits,
 * allers-retours, idempotence), pas la qualité du modèle (voir l'essai de bout en bout).
 */
const tourVide = (o: Partial<Tour> = {}): Tour => ({
  message_proprietaire: "", questions_au_proprietaire: [], reponses_agents: [], missions: [],
  profil_maj: { offre: [], modele_economique: "", segments: [], zones: [], cycle_vente: "", valeur_client: "", capacite_commerciale: "", contraintes: [], objectifs: "", budget: "", questions_ouvertes: [] },
  ...o,
});

describe.skipIf(!ADMIN_URL)("mkt : protocole de brief et directeur", () => {
  let b: BaseTest;
  let admin = "";
  let dep = "";
  const tours: Tour[] = [];
  let escalader = false;
  let citerNonLue = true;
  const appelsOutils: string[] = [];

  const fauxLLM: FournisseurLLM = {
    async json<T>({ schema, messages }: { schema: object; messages: Message[] }) {
      const p = (schema as { properties: Record<string, unknown> }).properties;
      const contenu = String(messages.at(-1)?.content ?? "");
      let data: unknown;
      if ("message_proprietaire" in p) data = tours.shift() ?? tourVide();
      else if ("comprehension" in p) data = { comprehension: "Établir l'offre", plan: ["lire le site"], hypotheses: [], questions: escalader ? [{ question: "Quel est votre panier moyen ?", bloquante: true }] : [] };
      else if ("questions_pour_le_proprietaire" in p) data = { decision: "valider", consignes: "Lis aussi les tarifs.", reponses: [], questions_pour_le_proprietaire: escalader ? ["Quel est votre panier moyen ?"] : [] };
      else if ("points_forts" in p) data = { decision: "accepter", points_forts: ["sourcé"], a_corriger: [], synthese: "Bon livrable." };
      else if ("affirmations" in p) {
        const corrige = contenu.includes("À corriger impérativement");
        const source = citerNonLue && !corrige ? "https://ailleurs.example/jamais-lue" : "https://exemple-test.fr/offre";
        data = {
          resume: "L'entreprise vend un audit.",
          affirmations: [
            { enonce: "L'offre est un audit à 490 €", statut: "fait", sources: [source], confiance: 0.9 },
            { enonce: "Les clients sont des PME", statut: "hypothese", sources: [], confiance: 0.5 },
            { enonce: "Le taux de conversion est inconnu", statut: "inconnu", sources: [], confiance: 0 },
          ],
        };
      } else if ("contradictions" in p) data = { contradictions: [{ declaration: "audit à 590 €", source_url: "https://exemple-test.fr/offre", extrait: "Audit à 490 €", ecart: "le propriétaire dit 590 €, la page dit 490 €" }] };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p) {
        data = { donnees: { offre: [{ nom: "Audit", description: "audit", prix: "490 €" }], cibles: [], modele_economique: "vente unitaire", canaux_existants: [], preuves: [] } };
      } else throw new Error("schéma inattendu");
      return { data: data as T, jetons: 10, modele: "faux" };
    },
    async outils({ messages }) {
      const dejaOutil = messages.some((m) => m.role === "tool");
      if (dejaOutil) return { message: { role: "assistant", content: "J'ai assez lu." }, jetons: 5, modele: "faux" };
      return { message: { role: "assistant", content: null, tool_calls: [
        { id: "a1", type: "function", function: { name: "lire_page", arguments: JSON.stringify({ url: "https://exemple-test.fr/offre" }) } },
        { id: "a2", type: "function", function: { name: "compter_entreprises", arguments: "{}" } },
      ] }, jetons: 5, modele: "faux" };
    },
  };

  const viderFile = async () => { for (let i = 0; i < 30 && (await traiter("w", b.sql)); i++); };

  beforeAll(async () => {
    brancherReveil(async () => {});
    brancherLLM(fauxLLM);
    remplacerOutil("lire_page", async (a) => { appelsOutils.push(`lire_page ${a.url}`); return { texte: "<source>Audit à 490 €</source>", sources: [{ url: String(a.url), texte: "Audit à 490 €" }] }; });
    remplacerOutil("compter_entreprises", async () => { appelsOutils.push("compter_entreprises"); return { texte: "12" }; });
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" }, description: "Mesure ce qu'une IA lit d'un site" }, b.sql);
    // Agent de test autorisé à remonter une question au propriétaire (les agents d'audit ne le sont pas).
    await b.sql`insert into mkt.agents (slug, nom, specialite, categorie) values ('test-escalade', 'Test escalade', 'test', 'Test')`;
    await b.sql`insert into mkt.agent_versions (agent_id, version, instructions, empreinte, outils, schema_donnees, plafonds, modele_politique)
                select (select id from mkt.agents where slug = 'test-escalade'), '1.0.0', v.instructions, 'test', v.outils, v.schema_donnees, v.plafonds,
                       '{"escalade_proprietaire": true}'
                from mkt.agent_versions v join mkt.agents a on a.id = v.agent_id where a.slug = 'business-analyst'`;
  }, 120_000);
  afterAll(async () => { brancherLLM(null); await b?.fermer(); });

  it("le catalogue est publié et une version publiée est immuable", async () => {
    const v = await b.sql`select a.slug, v.version from mkt.agent_versions v join mkt.agents a on a.id = v.agent_id order by a.slug`;
    expect(v.map((x) => x.slug).sort()).toEqual(["business-analyst", "chatgpt-ads-expert", "competitor-analyst", "copywriter", "editorial-manager", "google-ads-expert", "lead-generation-expert", "linkedin-ads-expert", "market-researcher", "marketing-strategist", "performance-analyst", "test-escalade"]);
    expect(await synchroniserCatalogue(b.sql)).toEqual([]);
    await expect(b.sql`update mkt.agent_versions set instructions = 'autre'`).rejects.toThrow(/nouvelle version/);
  });

  it("tour du directeur : message, profil, missions par clé avec dépendances, refus de politique tracés", async () => {
    tours.push(tourVide({
      message_proprietaire: "Bonjour, je lance l'audit. Quel est votre objectif à six mois ?",
      profil_maj: { ...tourVide().profil_maj, offre: ["Audit de lisibilité IA à 490 €"], zones: ["France"] },
      missions: [
        { cle: "audit-concurrence", agent: "competitor-analyst", titre: "Concurrents", objectif: "o", perimetre: "p", questions_cles: [], criteres: ["4 concurrents lus"], depend_de: ["audit-offre"], justification: "j" },
        { cle: "audit-offre", agent: "business-analyst", titre: "Offre", objectif: "Établir l'offre", perimetre: "site", questions_cles: ["Quels prix ?"], criteres: ["prix sourcés"], depend_de: [], justification: "j" },
        { cle: "redaction", agent: "seo-expert", titre: "Annonces", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "j" },
        { cle: "x", agent: "market-researcher", titre: "Marché", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: ["inexistante"], justification: "j" },
      ],
    }));
    await signaler(dep, "departement_cree", {}, b.sql);
    citerNonLue = true;
    await traiter("w", b.sql); // le tour seul

    const [msg] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur'`;
    expect(msg.contenu).toMatch(/objectif à six mois/);
    const [p] = await b.sql`select version, offre, cree_par_type from mkt.profils where departement_id = ${dep} order by version desc limit 1`;
    expect(p).toMatchObject({ version: 2, offre: ["Audit de lisibilité IA à 490 €"], cree_par_type: "directeur" });
    const decisions = await b.sql`select type, resultat, motif from mkt.decisions where departement_id = ${dep} order by cree_le`;
    expect(decisions.filter((d) => d.resultat === "appliquee").map((d) => d.type)).toEqual(["mettre_a_jour_profil", "creer_mission", "creer_mission"]);
    expect(decisions.filter((d) => d.resultat === "refusee_politique").map((d) => d.motif)).toEqual(["agent « seo-expert » absent du catalogue", "dépendance inconnue : inexistante"]);
    const [dependance] = await b.sql`select m.cle, x.cle as depend from mkt.mission_dependances d join mkt.missions m on m.id = d.mission_id join mkt.missions x on x.id = d.depend_de`;
    expect(dependance).toEqual({ cle: "audit-concurrence", depend: "audit-offre" });
    expect((await b.sql`select statut from mkt.departements where id = ${dep}`)[0].statut).toBe("audit");
    const [brief] = await b.sql`select contenu from mkt.mission_messages mm join mkt.missions m on m.id = mm.mission_id where m.cle = 'audit-offre' and mm.type = 'brief'`;
    expect(brief.contenu.contexte_entreprise).toMatch(/Audit de lisibilité IA à 490 €/);
  });

  it("mission d'agent : cadrage, validation, outil refusé, source enregistrée, citation non lue rejetée puis corrigée, revue", async () => {
    await b.sql`update mkt.missions set statut = 'cancelled' where cle = 'audit-concurrence'`;
    const [m] = await b.sql`select id from mkt.missions where cle = 'audit-offre'`;
    expect(await traiter("w", b.sql, m.id)).toBe("succeeded");

    const fil = await b.sql`select type from mkt.mission_messages where mission_id = ${m.id} order by rang`;
    expect(fil.map((x) => x.type)).toEqual(["brief", "cadrage", "validation_cadrage", "livrable_soumis", "livrable_soumis", "revue"]);
    // Lecture de l'agent, puis vérification par le runtime de la page citée sans lecture.
    expect(appelsOutils).toEqual(["lire_page https://exemple-test.fr/offre", "lire_page https://ailleurs.example/jamais-lue"]);
    const etapes = await b.sql`select cle from mkt.run_etapes where mission_id = ${m.id} and statut = 'terminee' order by cree_le`;
    expect(etapes.some((e) => e.cle === "verification:1:0")).toBe(true);
    // Une seule page lue pour un minimum de 2 : l'agent a été relancé pour lire avant de conclure.
    const relance = await b.sql`select entree from mkt.run_etapes where mission_id = ${m.id} and cle = 'tour:2'`;
    expect(relance.length).toBe(1);
    const [refus] = await b.sql`select sortie from mkt.run_etapes where mission_id = ${m.id} and nom = 'compter_entreprises'`;
    expect(refus.sortie).toMatch(/non autorisé/);
    const sources = await b.commeAgent(dep, (tx) => tx`select url from mkt.sources where mission_id = ${m.id}`);
    expect(sources.map((s) => s.url).sort()).toEqual(["https://ailleurs.example/jamais-lue", "https://exemple-test.fr/offre"]);

    const livrables = await b.sql`select version, statut, controles from mkt.livrables where mission_id = ${m.id} order by version`;
    expect(livrables[0].controles.ok).toBe(false);
    expect(livrables[0].controles.problemes[0]).toMatch(/page non lue/);
    expect(livrables[1]).toMatchObject({ version: 2, statut: "accepte" });
    expect(livrables[1].controles.ok).toBe(true);
    // Étape dédiée aux contradictions : l'écart vérifié (citation présente dans la page lue) devient une question ouverte.
    const [{ contenu }] = await b.sql`select contenu from mkt.livrables where mission_id = ${m.id} and version = 2`;
    expect(contenu.questions_ouvertes[0]).toMatch(/^Écart à vérifier avec le propriétaire : le propriétaire dit 590 €/);

    const [ev] = await b.sql`select type, charge from mkt.evenements_directeur where departement_id = ${dep} and type = 'mission_terminee'`;
    expect(ev.charge).toMatchObject({ mission_id: m.id, accepte: true });
    const tour = await b.sql`select statut from mkt.missions where departement_id = ${dep} and type = 'tour_directeur' and statut = 'queued'`;
    expect(tour.length).toBe(1);
  });

  it("question bloquante : remontée au propriétaire, réponse transmise par le directeur, reprise avec tous ses essais", async () => {
    await viderFile();
    escalader = true; citerNonLue = false;
    tours.push(tourVide({ missions: [{ cle: "audit-offre-2", agent: "test-escalade", titre: "Offre détaillée", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "j" }] }));
    await signaler(dep, "message_proprietaire", {}, b.sql);
    await traiter("w", b.sql);
    const [m] = await b.sql`select id from mkt.missions where cle = 'audit-offre-2'`;
    expect(await traiter("w", b.sql, m.id)).toBe("waiting");
    const [q] = await b.sql`select contenu from mkt.messages where mission_id = ${m.id}`;
    expect(q.contenu).toMatch(/panier moyen/);

    // Le propriétaire répond dans la conversation ; le directeur transmet au spécialiste.
    tours.push(tourVide({ message_proprietaire: "Merci, je transmets.", reponses_agents: [{ mission_id: m.id, reponse: "Panier moyen : 490 € HT." }] }));
    await envoyerMessage({ id: admin }, dep, "Notre panier moyen est de 490 € HT.", b.sql);
    await traiter("w", b.sql);
    const [apres] = await b.sql`select statut, essais from mkt.missions where id = ${m.id}`;
    expect(apres).toEqual({ statut: "queued", essais: 0 });
    expect(await traiter("w", b.sql, m.id)).toBe("succeeded");
    const fil = await b.sql`select type from mkt.mission_messages where mission_id = ${m.id} order by rang`;
    expect(fil.map((x) => x.type)).toEqual(["brief", "cadrage", "validation_cadrage", "escalade", "reponse", "livrable_soumis", "revue"]);
    escalader = false;
  });

  it("un agent d'audit ne bloque jamais sur une question : elle devient une hypothèse à signaler", async () => {
    await viderFile();
    escalader = true; citerNonLue = false;
    tours.push(tourVide({ missions: [{ cle: "audit-offre-3", agent: "business-analyst", titre: "Offre sans attente", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "j" }] }));
    await signaler(dep, "message_proprietaire", {}, b.sql);
    await traiter("w", b.sql);
    const [m] = await b.sql`select id from mkt.missions where cle = 'audit-offre-3'`;
    expect(await traiter("w", b.sql, m.id)).toBe("succeeded");
    expect((await b.sql`select count(*)::int as n from mkt.messages where mission_id = ${m.id}`)[0].n).toBe(0);
    const [tour] = await b.sql`select entree from mkt.run_etapes where mission_id = ${m.id} and nom = 'tour 1'`;
    expect(tour).toBeDefined();
    escalader = false;
  });

  it("un tour rejoué n'applique pas deux fois ses décisions", async () => {
    const [t] = await b.sql`select id from mkt.missions where type = 'tour_directeur' order by cree_le limit 1`;
    const avant = (await b.sql`select count(*)::int as n from mkt.decisions`)[0].n;
    const c = { d: { statut: "audit" }, p: undefined, conversation: [], missions: [], evenements: [], catalogue: [] } as never;
    await appliquer(b.sql, t.id, dep, tourVide({ missions: [{ cle: "z", agent: "business-analyst", titre: "t", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "" }] }), c, []);
    expect((await b.sql`select count(*)::int as n from mkt.decisions`)[0].n).toBe(avant);
  });

  it("questions posées dans le message, valeurs de remplissage jamais enregistrées dans le profil", async () => {
    await viderFile();
    const avant = (await b.sql`select max(version)::int as v from mkt.profils where departement_id = ${dep}`)[0].v;
    tours.push(tourVide({
      message_proprietaire: "Bonjour.", questions_au_proprietaire: ["Quel est votre budget mensuel ?", "à établir"],
      profil_maj: { ...tourVide().profil_maj, budget: "à établir", objectifs: "—", segments: ["à établir"], cycle_vente: "1 à 2 mois" },
    }));
    await signaler(dep, "message_proprietaire", {}, b.sql);
    await traiter("w", b.sql);
    const [m] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur' order by cree_le desc limit 1`;
    expect(m.contenu).toBe("Bonjour.\n\n1. Quel est votre budget mensuel ?");
    const [p] = await b.sql`select version, budget, objectifs, segments, cycle_vente from mkt.profils where departement_id = ${dep} order by version desc limit 1`;
    expect(p.version).toBeGreaterThanOrEqual(avant);
    expect(p.cycle_vente).toEqual({ texte: "1 à 2 mois" });
    expect(JSON.stringify([p.budget, p.objectifs, p.segments])).not.toMatch(/établir|—/);
  });

  it("le directeur ne repose pas une question restée sans réponse", async () => {
    await viderFile();
    tours.push(tourVide({ message_proprietaire: "Point d'étape.", questions_au_proprietaire: ["Quel budget marketing mensuel pouvez-vous allouer ?"] }));
    tours.push(tourVide({ message_proprietaire: "Nouveau point.", questions_au_proprietaire: ["Quel est votre budget marketing mensuel ?", "Avez-vous déjà des clients références ?"] }));
    await signaler(dep, "mission_terminee", {}, b.sql); await traiter("w", b.sql);
    await signaler(dep, "mission_terminee", {}, b.sql); await traiter("w", b.sql);
    const [m] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur' order by cree_le desc limit 1`;
    expect(m.contenu).toBe("Nouveau point.\n\n1. Avez-vous déjà des clients références ?");
  });

  it("un message renvoyé (même jeton) n'est enregistré et traité qu'une fois", async () => {
    await viderFile();
    expect(await envoyerMessage({ id: admin }, dep, "Bonjour", b.sql, "jeton-1")).toBe(true);
    expect(await envoyerMessage({ id: admin }, dep, "Bonjour", b.sql, "jeton-1")).toBe(false);
    const [n] = await b.sql`select count(*)::int as n from mkt.messages where jeton = 'jeton-1'`;
    expect(n.n).toBe(1);
  });

  it("un seul tour du directeur à la fois, et les tours ne prennent pas de place aux spécialistes", async () => {
    await viderFile();
    await b.sql`update mkt.reglages set valeur = '1' where cle = 'concurrence_departement'`;
    const sys = { type: "systeme" as const };
    const agent = await creerMission({ departementId: dep, type: "agent", titre: "occupe", enFile: true, acteur: sys }, b.sql);
    expect((await prendre("w1", b.sql, agent))?.id).toBe(agent);
    const t1 = await creerMission({ departementId: dep, type: "tour_directeur", titre: "tour 1", enFile: true, acteur: sys }, b.sql);
    expect((await prendre("w2", b.sql))?.id).toBe(t1); // pas bloqué par l'agent en cours
    await creerMission({ departementId: dep, type: "tour_directeur", titre: "tour 2", enFile: true, acteur: sys }, b.sql);
    expect(await prendre("w3", b.sql)).toBeNull(); // le tour 2 attend la fin du tour 1
    await b.sql`update mkt.missions set statut = 'cancelled' where statut in ('running', 'queued')`;
    await b.sql`update mkt.reglages set valeur = '2' where cle = 'concurrence_departement'`;
  });

  it("recommencer : tout est effacé sauf le profil saisi et le journal d'audit ; refusé pendant une exécution", async () => {
    await viderFile();
    const autre = await creerDepartement({ id: admin }, { societe: { code: "ttgg" }, description: "Domaines viticoles" }, b.sql);
    tours.push(tourVide({ message_proprietaire: "Bonjour.", missions: [{ cle: "audit-offre", agent: "business-analyst", titre: "Offre", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "" }] }));
    await signaler(autre, "departement_cree", {}, b.sql);
    await traiter("w", b.sql);
    const [m] = await b.sql`select id from mkt.missions where departement_id = ${autre} and cle = 'audit-offre'`;
    const pris = await prendre("w", b.sql, m.id);
    await expect(reinitialiser({ id: admin }, autre, b.sql)).rejects.toThrow(/en cours/);
    await b.sql`update mkt.missions set statut = 'cancelled', lease_par = null where id = ${pris!.id}`;
    const auditAvant = (await b.sql`select count(*)::int as n from mkt.audit where departement_id = ${autre}`)[0].n;
    await reinitialiser({ id: admin }, autre, b.sql);
    const reste = await b.sql`select
      (select count(*) from mkt.missions where departement_id = ${autre})::int as missions,
      (select count(*) from mkt.messages where departement_id = ${autre})::int as messages,
      (select count(*) from mkt.decisions where departement_id = ${autre})::int as decisions,
      (select max(version) from mkt.profils where departement_id = ${autre})::int as profil,
      (select statut from mkt.departements where id = ${autre}) as statut,
      (select count(*) from mkt.audit where departement_id = ${autre})::int as audit`;
    expect(reste[0]).toEqual({ missions: 0, messages: 0, decisions: 0, profil: 1, statut: "discovery", audit: auditAvant + 1 });
  });

  it("isolation : un autre département ne voit ni sources, ni livrables, ni conversation", async () => {
    const autre = await creerDepartement({ id: admin }, { societe: { code: "velosiq" } }, b.sql);
    for (const t of ["sources", "livrables", "messages", "decisions", "evenements_directeur", "affectations"]) {
      const n = await b.commeAgent(autre, (tx) => tx`select count(*)::int as n from ${tx("mkt")}.${tx(t)}`);
      expect(n[0].n, t).toBe(0);
    }
  });

  it("stratégie établie : une question au plus, jamais une déjà posée ; ce qui est fait, refusé ou terminé est écrit par le code ; sujet proposé à la Rédaction", async () => {
    await viderFile();
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, calculs, budget_mensuel_cents)
                values (${dep}, 1, 'validee', '{}', '{"atteignable": true}', 50000)`;
    // Découverte faite : les six réponses obligatoires sont dans le profil.
    await b.sql`update mkt.profils set clients_actuels = '{"texte":"Un client, Solimut, connu du propriétaire"}', reseau = '{"texte":"Mutuelles"}',
                valeur_client = '{"texte":"7 000 € par an"}', marge = '{"texte":"80 %"}', capacite_production = '{"texte":"10 clients par mois"}',
                frein_achat = '{"texte":"Nouveauté du sujet"}' where departement_id = ${dep}`;
    await b.sql`insert into mkt.messages (departement_id, auteur, contenu) values (${dep}, 'directeur', ${"Point.\n\n1. Quel volume de prospection par semaine souhaitez-vous ?"})`;
    await b.sql`insert into mkt.messages (departement_id, auteur, contenu) values (${dep}, 'proprietaire', 'Je te laisse définir le volume.')`;
    const [m] = await b.sql`insert into mkt.missions (departement_id, type, titre, cle, statut, cree_par_type, contexte) values (${dep}, 'agent', 'Plan de test Google Ads', 'plan-google', 'succeeded', 'directeur', '{"agent_slug": "market-researcher"}') returning id`;
    await b.sql`insert into mkt.livrables (departement_id, mission_id, version, contenu, statut, revue)
                values (${dep}, ${m.id}, 1, ${b.sql.json({ resume: "Résumé." })}, 'renvoye',
                        ${b.sql.json({ synthese: "La demande sur Google est quasi nulle pour ces termes. LinkedIn est plus prometteur.", a_corriger: ["Le coût par lead n'est pas chiffré."] })})`;
    tours.push(tourVide({
      message_proprietaire: "J'ai décidé 20 comptes par semaine. Je lance l'étude de cas avec la Rédaction.",
      questions_au_proprietaire: ["Quel volume de prospection hebdomadaire vous conviendrait ?", "Préférez-vous un PDF détaillé ou des visuels courts pour l'étude de cas ?", "Participez-vous à des salons professionnels ?"],
      missions: [
        { cle: "etude-cas", agent: "redaction", titre: "Étude de cas", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "" },
        { cle: "messages", agent: "copywriter", titre: "Messages étude de cas", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "" },
        { cle: "plan-google-bis", agent: "market-researcher", titre: "Plan de test Google Ads (intention)", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "" },
      ],
      sujets_editoriaux: [
        { titre: "Étude de cas : une mutuelle nationale", angle: "Zéro erreur de prix", elements: "Réponses exactes : 49 % avec le site seul, 71 % avec Isoligne (octobre 2026). Ne pas nommer le client.", segment: "assureurs" },
        { titre: "Nous garantissons vos réponses", angle: "a", elements: "x", segment: "" },
      ],
    }));
    await signaler(dep, "mission_terminee", { mission_id: m.id, titre: "Plan de test Google Ads", agent: "market-researcher", accepte: false }, b.sql);
    await traiter("w", b.sql);

    const [msg] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur' order by cree_le desc limit 1`;
    const t = String(msg.contenu);
    // L'action racontée par le modèle est retirée : le code dit ce qui a été fait.
    expect(t).toMatch(/^J'ai décidé 20 comptes par semaine\.\n\n/);
    expect(t).not.toMatch(/Je lance/);
    expect(t).toMatch(/« Plan de test Google Ads \(intention\) » : déjà faite \(« Plan de test Google Ads »\), pas relancée/);
    expect(t).toMatch(/Terminé :\n- « Plan de test Google Ads » \(Chargé d'études de marché\) : terminé, mais la relecture ne l'a pas validé \(Le coût par lead n'est pas chiffré\.\).*Google est quasi nulle/);
    expect(t).toMatch(/Fait :\n- Sujet proposé à la Rédaction, à approuver dans l'onglet Contenus : « Étude de cas : une mutuelle nationale »/);
    expect(t).not.toMatch(/aucun spécialiste « redaction »/); // le sujet est bien proposé à la Rédaction
    expect(t).toMatch(/« Messages étude de cas » : le Rédacteur ne travaille que sur les canaux de la stratégie validée/);
    expect(t).toMatch(/sujet « Nous garantissons vos réponses » : promesse de résultat/);
    // Une seule question, nouvelle : celle sur le volume (déjà posée et répondue) est retirée.
    expect(t.split("\n").filter((l) => /^\d+\.\s/.test(l))).toEqual(["1. Préférez-vous un PDF détaillé ou des visuels courts pour l'étude de cas ?"]);
    const sujets = await b.sql`select titre, statut, pourquoi, mission_id from mkt.commandes_editoriales where departement_id = ${dep}`;
    expect(sujets).toEqual([{ titre: "Étude de cas : une mutuelle nationale", statut: "proposee", pourquoi: expect.stringMatching(/71 %.*Ne pas nommer/), mission_id: null }]);
  });

  it("stratégie à refaire et réponse obligatoire manquante : la question est posée par le code, une fois tant qu'elle attend", async () => {
    await viderFile();
    await b.sql`update mkt.profils set marge = '{}' where departement_id = ${dep}`;
    await b.sql`insert into mkt.messages (departement_id, auteur, contenu) values (${dep}, 'proprietaire', 'Et pour la suite ?')`;
    tours.push(tourVide({ message_proprietaire: "Je prépare la suite.", questions_au_proprietaire: ["Avez-vous un budget pour un salon professionnel ?", "Souhaitez-vous des visuels animés ?"] }));
    tours.push(tourVide({ message_proprietaire: "Toujours en attente de vos éléments.", questions_au_proprietaire: [] }));
    await signaler(dep, "message_proprietaire", {}, b.sql); await traiter("w", b.sql);
    const [m1] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur' order by cree_le desc limit 1`;
    expect(String(m1.contenu).split("\n").filter((l) => /^\d+\.\s/.test(l))).toEqual([
      "1. Pour refaire la stratégie, il me manque encore la marge. Pouvez-vous me répondre ? Une estimation suffit.",
      "2. Avez-vous un budget pour un salon professionnel ?",
    ]);
    await signaler(dep, "mission_terminee", {}, b.sql); await traiter("w", b.sql);
    const [m2] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur' order by cree_le desc limit 1`;
    expect(m2.contenu).toBe("Toujours en attente de vos éléments.");
  });
});

describe("références internes retirées des textes montrés au propriétaire", async () => {
  const { sansReferencesInternes } = await import("../src/server/mkt/controles");
  it("retire les balises de source, garde le texte", () => {
    expect(sansReferencesInternes("Générer 1 démo par mois (livrable:strategie-v2-1)")).toBe("Générer 1 démo par mois");
    expect(sansReferencesInternes({ a: ["Taux de 50 % (source : livrable:audit-offre)", "vu sur faits:performance-2026-12-01"] })).toEqual({ a: ["Taux de 50 %", "vu"] });
    expect(sansReferencesInternes("la prospection directe (ciblage des 96 entreprises identifiées en DROM via `livrable:audit-marche`) et Google Ads"))
      .toBe("la prospection directe (ciblage des 96 entreprises identifiées en DROM) et Google Ads");
    // Texte déjà enregistré avec la référence retirée mais ses guillemets restés.
    expect(sansReferencesInternes("ciblage des 96 entreprises identifiées en DROM via ``) et")).toBe("ciblage des 96 entreprises identifiées en DROM) et");
    expect(sansReferencesInternes("Le marché est étroit, selon livrable:audit-marche, mais solvable.")).toBe("Le marché est étroit, mais solvable.");
    // Typographie française gardée : espace avant les deux-points et le point-virgule.
    expect(sansReferencesInternes("deux leviers : la prospection ; la publicité")).toBe("deux leviers : la prospection ; la publicité");
    expect(sansReferencesInternes(12)).toBe(12);
  });
});
