import { deciderContenu } from "../src/server/mkt/equipe";
import { annoncerLivrable, lireAnnonce } from "../src/server/mkt/annonces";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM } from "../src/server/mkt/llm";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { brancherConnexionDirecteur } from "../src/server/mkt/directeur";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { brancherConnexionCampagnes } from "../src/server/mkt/campagnes";
import { ajouterLead, deplacerLead, entonnoirReel, synchroniserProspection } from "../src/server/mkt/leads";
import { appliquerReallocations, controlerAnalyse, demanderAnalyse, faitsPerformance, refuserReallocations, texteApprentissages, type FaitsPerformance } from "../src/server/mkt/analyse";
import { brancherRedaction, clientSimule, synchroniserRedaction, synchroniserVisuels } from "../src/server/mkt/redaction";
import { brancherUmami } from "../src/server/mkt/umami";
import { parcours } from "../src/server/mkt/parcours";
import "../src/server/mkt/executeurs";

const livrable = (donnees: unknown) => ({ resume: "r", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [], donnees: donnees as Record<string, unknown> });
const FAITS: FaitsPerformance = {
  periode: "2026-12-01",
  strategie: { id: "s", version: 2, objectif_clients: 5, echeance: "2026-12-31", canaux: [
    { canal: "Prospection directe", moyens: ["prospection_directe", "messages"], budget_mensuel_eur: 300, indicateur: "rendez-vous", objectif_mensuel: 6 },
    { canal: "LinkedIn Ads", moyens: ["linkedin_ads"], budget_mensuel_eur: 200, indicateur: "démos", objectif_mensuel: 2 }] },
  budget: [], campagnes: [{ plateforme: "linkedin_ads", nom: "c", statut: "terminee", jours: 17, depense_eur: 156.08, leads: 3, leads_qualifies: 2, cout_par_lead_eur: 52.03, ctr_pct: 0.77, simulation: true }],
  editorial: { proposees: 0, en_cours: 0, a_relire: 0, publiees: 0, erreurs: 0, vues: null }, publications: [],
  entonnoir: [], prospection: { comptes_qualifies: 40, emails_envoyes_30j: 120, reponses_30j: 9, interesses_30j: 3 }, audience: null,
};

describe("Analyste de performance : contrôles", () => {
  const bon = { verdicts: [
    { canal: "Prospection directe", realise: "120 emails, 9 réponses dont 3 intéressées", verdict: "continuer", raison: "le canal produit des réponses" },
    { canal: "LinkedIn Ads", realise: "156,08 € pour 3 leads (simulation)", verdict: "tester_davantage", raison: "résultats simulés : pas une preuve de marché" }],
    reallocations: [{ de: "LinkedIn Ads", vers: "Prospection directe", montant_mensuel_eur: 100, raison: "la prospection répond" }],
    tests: [], apprentissages: ["Relancer les intéressés sous 48 h"], priorites: [] };
  it("accepte une analyse fidèle aux faits", () => {
    expect(controlerAnalyse(livrable(bon), FAITS)).toEqual([]);
  });
  it("refuse canal oublié ou inconnu, chiffre inventé, simulation tue, réallocation impossible, aucun apprentissage", () => {
    const p = controlerAnalyse(livrable({ ...bon, apprentissages: [],
      verdicts: [{ canal: "TikTok", realise: "x", verdict: "arreter", raison: "y" }, { canal: "LinkedIn Ads", realise: "47 leads", verdict: "continuer", raison: "excellent" }],
      reallocations: [{ de: "LinkedIn Ads", vers: "Prospection directe", montant_mensuel_eur: 900, raison: "z" }] }), FAITS).join("\n");
    expect(p).toMatch(/Aucun verdict pour le canal « Prospection directe »/);
    expect(p).toMatch(/« TikTok », qui n'est pas un canal/);
    expect(p).toMatch(/Chiffre\(s\) absent\(s\) des faits calculés : 47/);
    expect(p).toMatch(/« LinkedIn Ads » : ses résultats viennent du simulateur/);
    expect(p).toMatch(/900 € depuis « LinkedIn Ads », qui n'a que 200 €/);
    expect(p).toMatch(/Aucun apprentissage/);
  });
});

describe.skipIf(!ADMIN_URL)("mkt : pilotage (leads jusqu'au client, analyse, réallocation, visuels, vues par article, parcours)", () => {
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
      else if ("affirmations" in p) data = { resume: "Le mois en bref.", affirmations: [{ enonce: "a", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "b", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "c", statut: "inconnu", sources: [], confiance: 0 }] };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p && p.donnees.properties && "verdicts" in p.donnees.properties) data = { donnees: {
        verdicts: [{ canal: "Prospection directe", realise: "1 lead réel au stade démo", verdict: "continuer", raison: "le seul canal qui amène une démo" },
                   { canal: "LinkedIn Ads", realise: "aucune campagne lancée", verdict: "tester_davantage", raison: "pas de données" }],
        reallocations: [{ de: "LinkedIn Ads", vers: "Prospection directe", montant_mensuel_eur: 100, raison: "renforcer ce qui produit" }],
        tests: [{ hypothese: "h", test: "t", critere: "c" }], apprentissages: ["Relancer chaque intéressé sous 48 h"], priorites: ["Obtenir 2 démos"] } };
      else throw new Error("schéma inattendu");
      return { data: data as T, jetons: 1, modele: "faux" };
    },
    async outils() { return { message: { role: "assistant", content: "Fini." }, jetons: 1, modele: "faux" }; },
  };
  const vider = async () => { for (let i = 0; i < 40 && (await traiter("w", b.sql)); i++); };

  beforeAll(async () => {
    process.env.MKT_REDACTION_SUIVI_MINUTES = "0";
    brancherReveil(async () => {});
    brancherLLM(fauxLLM);
    brancherRedaction(clientSimule());
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    brancherConnexionCampagnes(() => b.sql);
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, calculs, budget_mensuel_cents, decidee_le)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", positionnement: "p", propositions_valeur: [], segments_prioritaires: [], entonnoir: { objectif_clients: 5, echeance: "2026-12-31" },
                  canaux_retenus: [{ canal: "Prospection directe", moyens: ["prospection_directe"], budget_mensuel_eur: 300, indicateur: "rendez-vous", objectif_mensuel: 6 },
                                   { canal: "LinkedIn Ads", moyens: ["linkedin_ads"], budget_mensuel_eur: 200, indicateur: "démos", objectif_mensuel: 2 }] } as never)},
                        ${b.sql.json({ demos_necessaires: 10, contacts_necessaires: 31 } as never)}, 50000, now())`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values
                (${dep}, 'Prospection directe', 'allocation', 30000, '*******'), (${dep}, 'LinkedIn Ads', 'allocation', 20000, '*******')`;
    // Prospection BH : une ligne d'Isoligne, un contact qui a répondu « intéressé », un autre « objection ».
    await b.sql`insert into hub.societes (code, nom) values ('isoligne', 'Isoligne') on conflict do nothing`;
    await b.sql`insert into hub.lignes (code, marque, nom, societe_expeditrice, societe_code) values ('iso_test', 'Isoligne', 'Mutuelles', 'Isoligne', 'isoligne')`;
    await b.sql`insert into hub.entreprises (siren, nom, source, collecte_le) values ('111111111', 'Mutuelle Alpha', 'test', now()), ('222222222', 'Mutuelle Beta', 'test', now())`;
    const [c1] = await b.sql`insert into hub.contacts (siren, prenom, nom, email, source, collecte_le) values ('111111111', 'Anne', 'Martin', 'anne@alpha.test', 'test', now()) returning id`;
    const [c2] = await b.sql`insert into hub.contacts (siren, prenom, nom, email, source, collecte_le) values ('222222222', 'Paul', 'Durand', 'paul@beta.test', 'test', now()) returning id`;
    await b.sql`insert into hub.echanges (contact_id, ligne_code, canal, sens, classe_reponse, resume, repondu_le) values
                (${c1.id}, 'iso_test', 'email', 'entrant', 'interesse', 'Veut un rendez-vous la semaine prochaine', now()),
                (${c2.id}, 'iso_test', 'email', 'entrant', 'objection', 'Déjà équipé', now())`;
  }, 120_000);
  afterAll(async () => { brancherLLM(null); brancherRedaction(null); brancherUmami(null); await b?.fermer(); });

  it("prospection → lead « contacté » pour la seule réponse intéressée, une seule fois", async () => {
    expect(await synchroniserProspection(b.sql)).toBe(1);
    expect(await synchroniserProspection(b.sql)).toBe(0);
    const [l] = await b.sql`select entreprise, contact, email, etape, source, note from mkt.leads where departement_id = ${dep}`;
    expect(l).toMatchObject({ entreprise: "Mutuelle Alpha", contact: "Anne Martin", email: "anne@alpha.test", etape: "contacte" });
    expect(l.note).toMatch(/rendez-vous/);
  });

  it("le propriétaire fait avancer les leads jusqu'au client ; l'entonnoir réel suit ; historique tenu ; droits vérifiés", async () => {
    const [l] = await b.sql`select id from mkt.leads where departement_id = ${dep}`;
    await deplacerLead({ id: admin }, l.id, "rendez_vous", {}, b.sql);
    await deplacerLead({ id: admin }, l.id, "demo", { note: "démo faite, très intéressée" }, b.sql);
    const autre = await ajouterLead({ id: admin }, dep, { entreprise: "Groupe Gamma", contact: "Léa", source: "salon" }, b.sql);
    await deplacerLead({ id: admin }, autre, "client", { valeur_mensuelle_eur: 590 }, b.sql);
    const [e] = await entonnoirReel(b.sql, dep);
    expect(e).toMatchObject({ simulation: false, leads: 2, contactes: 2, rendez_vous: 2, demos: 2, clients: 1, valeur_mensuelle_eur: 590 });
    expect((await b.sql`select count(*)::int as n from mkt.leads_etapes where lead_id = ${l.id}`)[0].n).toBe(2);
    const [intrus] = await b.sql`insert into hub.utilisateurs (email, nom) values ('intrus@test.local', 'intrus') returning id`;
    await expect(deplacerLead({ id: intrus.id }, l.id, "client", {}, b.sql)).rejects.toThrow(/droit/);
    const ev = await b.sql`select count(*)::int as n from mkt.evenements_directeur where departement_id = ${dep} and type = 'lead_avance'`;
    expect(ev[0].n).toBeGreaterThanOrEqual(3);
  });

  it("analyse demandée : faits calculés par le code, livrable contrôlé, réallocation proposée, apprentissage retenu", async () => {
    const f = await faitsPerformance(b.sql, dep);
    expect(f!.entonnoir[0].demos).toBe(2);
    await demanderAnalyse({ id: admin }, dep, b.sql);
    await expect(demanderAnalyse({ id: admin }, dep, b.sql)).rejects.toThrow(/déjà en cours/);
    await vider();
    const [a] = await b.sql`select id, statut, contenu from mkt.analyses where departement_id = ${dep}`;
    expect(a.statut).toBe("proposee");
    expect(a.contenu.reallocations[0].montant_mensuel_eur).toBe(100);
    expect(await texteApprentissages(b.sql, dep)).toMatch(/Relancer chaque intéressé sous 48 h/);
    const p = await parcours(b.sql, dep, "isoligne");
    expect(p.actions.map((x) => x.quoi)).toContain("L'analyse propose de déplacer du budget");
  });

  it("appliquer : nouvelle version de la stratégie (budgets seuls), plafonds mis à jour, équipe non recrutée à nouveau", async () => {
    const [a] = await b.sql`select id from mkt.analyses where departement_id = ${dep}`;
    await appliquerReallocations({ id: admin }, a.id, b.sql);
    const s = await b.sql`select version, statut, contenu from mkt.strategies where departement_id = ${dep} order by version`;
    expect(s.map((x) => [x.version, x.statut])).toEqual([[1, "remplacee"], [2, "validee"]]);
    expect(s[1].contenu.canaux_retenus.map((c: { budget_mensuel_eur: number }) => c.budget_mensuel_eur)).toEqual([400, 100]);
    const alloc = await b.sql`select canal, montant_cents::int from mkt.budget_mouvements where departement_id = ${dep} and type = 'allocation' order by canal`;
    expect(alloc).toEqual([{ canal: "LinkedIn Ads", montant_cents: 10000 }, { canal: "Prospection directe", montant_cents: 40000 }]);
    await vider();
    expect((await b.sql`select count(*)::int as n from mkt.missions where departement_id = ${dep} and cle like 'equipe-%-v2'`)[0].n).toBe(0);
    await expect(refuserReallocations({ id: admin }, a.id, b.sql)).rejects.toThrow(/déjà traitée/);
  });

  it("visuels d'une campagne LinkedIn commandés à la Rédaction, puis prêts", async () => {
    const [cx] = await b.sql`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle) values (${dep}, 'linkedin_ads', 'simulation', 'SIM', 'sim') returning id`;
    const [c] = await b.sql`insert into mkt.campagnes (departement_id, connexion_id, plateforme, nom, objectif, ciblage, creations, regles_arret, budget_quotidien_cents, duree_jours)
                            values (${dep}, ${cx.id}, 'linkedin_ads', 'Mutuelles', 'génération de leads', '{}', ${b.sql.json([{ titre: "Ce que ChatGPT dit de votre mutuelle", texte: "Vérifiez 18 questions d'adhérents.", appel_action: "Demander le diagnostic" }] as never)}, '{}', 1000, 10) returning id`;
    await synchroniserVisuels(b.sql);
    let [x] = await b.sql`select visuels_statut, visuels_cle from mkt.campagnes where id = ${c.id}`;
    expect(x).toMatchObject({ visuels_statut: "commandes", visuels_cle: `bh-visuel-${c.id}` });
    await synchroniserVisuels(b.sql);
    await synchroniserVisuels(b.sql);
    [x] = await b.sql`select visuels_statut, visuels from mkt.campagnes where id = ${c.id}`;
    expect(x.visuels_statut).toBe("prets");
    expect(x.visuels.map((v: { format: string }) => v.format)).toEqual(["linkedin-post", "key-figure"]); // le message contient un chiffre
    expect(x.visuels[0].images[0].url).toMatch(/^https:\/\//);
  });

  it("visuels rendus sans image : recommandés une fois sous une nouvelle clé, puis plus", async () => {
    const [cx] = await b.sql`select id from mkt.connexions where departement_id = ${dep} and fournisseur = 'linkedin_ads' limit 1`;
    const [c] = await b.sql`insert into mkt.campagnes (departement_id, connexion_id, plateforme, nom, objectif, ciblage, creations, regles_arret, budget_quotidien_cents, duree_jours, visuels_cle, visuels_statut)
                            values (${dep}, ${cx.id}, 'linkedin_ads', 'Relance', 'génération de leads', '{}', ${b.sql.json([{ titre: "Vos prix vus par l'IA", texte: "Ce que les assistants répondent.", appel_action: "Tester" }] as never)}, '{}', 1000, 10, 'ancienne', 'erreur') returning id`;
    await synchroniserVisuels(b.sql);
    let [x] = await b.sql`select visuels_statut, visuels_cle from mkt.campagnes where id = ${c.id}`;
    expect(x).toMatchObject({ visuels_statut: "commandes", visuels_cle: `bh-visuel-${c.id}-r2` });
    await b.sql`update mkt.campagnes set visuels_statut = 'erreur' where id = ${c.id}`;
    await synchroniserVisuels(b.sql);
    [x] = await b.sql`select visuels_statut, visuels_cle from mkt.campagnes where id = ${c.id}`;
    expect(x).toMatchObject({ visuels_statut: "erreur", visuels_cle: `bh-visuel-${c.id}-r2` });
  });

  it("annonces au propriétaire : écrites par le code, avec le lien vers l'onglet ; lues sans le marqueur", async () => {
    const [m] = await b.sql`insert into mkt.missions (departement_id, type, titre, statut, cree_par_type) values (${dep}, 'agent', 'Plan LinkedIn', 'succeeded', 'systeme') returning id`;
    const [cx] = await b.sql`select id from mkt.connexions where departement_id = ${dep} and fournisseur = 'linkedin_ads' limit 1`;
    await b.sql`insert into mkt.campagnes (departement_id, connexion_id, mission_id, plateforme, nom, objectif, ciblage, creations, regles_arret, budget_quotidien_cents, duree_jours)
                values (${dep}, ${cx.id}, ${m.id}, 'linkedin_ads', 'Annonce', 'leads', '{}', '[]', '{}', 2000, 30)`;
    await annoncerLivrable(b.sql, dep, "linkedin-ads-expert", m.id);
    const [msg] = await b.sql`select auteur, contenu from mkt.messages where departement_id = ${dep} and auteur = 'systeme' order by cree_le desc limit 1`;
    const a = lireAnnonce(msg.contenu);
    expect(a.texte).toMatch(/campagne LinkedIn Ads est proposée : 20 € par jour pendant 30 jours, soit 600 € au plus/);
    expect(a.texte).not.toMatch(/\[\[lien/);
    expect(a.lien).toMatch(/^\/s\/[a-z0-9_-]+\/campagnes$/);
    expect(a.libelle).toBe("Examiner la campagne");
  });

  it("messages validés → modèle de séquence de la cible créée ; exemple saisi à la main jamais écrasé ; refus retire l'exemple", async () => {
    const [m] = await b.sql`insert into mkt.missions (departement_id, type, titre, statut, cree_par_type) values (${dep}, 'agent', 'Messages', 'succeeded', 'systeme') returning id`;
    await b.sql`insert into mkt.propositions_cibles (departement_id, mission_id, proposition, statut, ligne_code) values (${dep}, ${m.id}, '{}', 'creee', 'iso_test')`;
    await b.sql`update hub.lignes set sequence_modele = ${b.sql.json({ j14: { consigne: "Court", exemple: "Mon exemple à moi." } } as never)} where code = 'iso_test'`;
    const ids = await b.sql`insert into mkt.contenus (departement_id, mission_id, canal, format, titre, texte) values
      (${dep}, ${m.id}, 'Email', 'Prospection directe', 'A', 'Bonjour [Prénom], Premier message type.'),
      (${dep}, ${m.id}, 'Email', 'Prospection directe', 'B', 'Bonjour, relance type.'),
      (${dep}, ${m.id}, 'Email', 'Prospection directe', 'C', 'Bonjour, Dernier type.'),
      (${dep}, ${m.id}, 'Prospection Directe', 'LinkedIn', 'D', 'Bonjour [Prénom], Note type.'),
      (${dep}, ${m.id}, 'LinkedIn Ads', 'Annonce sponsorisée', 'E', 'Annonce qui ne doit pas servir.') returning id`;
    for (const x of ids) await deciderContenu({ id: admin }, x.id, "valide", "", b.sql);
    let [l] = await b.sql`select sequence_modele as s from hub.lignes where code = 'iso_test'`;
    expect(l.s.j0).toMatchObject({ exemple: "Premier message type.", origine: "copywriter" });
    expect(l.s.j7.exemple).toBe("Relance type.");
    expect(l.s.j14.exemple).toBe("Mon exemple à moi."); // saisi à la main : gardé
    expect(l.s.linkedin_note.exemple).toBe("Note type.");
    await deciderContenu({ id: admin }, ids[1].id, "refuse", "", b.sql);
    [l] = await b.sql`select sequence_modele as s from hub.lignes where code = 'iso_test'`;
    expect(l.s.j7.exemple).toBe("Dernier type."); // les emails validés restants reprennent l'ordre
    expect(l.s.j7.origine).toBe("copywriter");
  });

  it("vues d'un article publié retrouvées par la mesure du site (titre de page) quand la Rédaction ne les a pas", async () => {
    const [cx] = await b.sql`select id from mkt.connexions where departement_id = ${dep} and fournisseur = 'redaction'`;
    await b.sql`update hub.societes set site = 'isoligne.com' where code = 'isoligne'`;
    await b.sql`insert into mkt.commandes_editoriales (departement_id, connexion_id, cle, semaine, titre, angle, pourquoi, canal, statut, publie_le)
                values (${dep}, ${cx?.id ?? (await b.sql`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle) values (${dep}, 'redaction', 'simulation', 'isoligne', 'r') returning id`)[0].id},
                        'bh-vues-1', 1, 'Mutuelles : ce que les assistants IA disent de vos garanties', 'a', 'p', 'Inbound', 'publiee', now())`;
    brancherUmami({ mesurer: async () => null, vuesParTitre: async () => [{ titre: "Mutuelles : ce que les assistants IA disent de vos garanties · Isoligne", vues: 42 }, { titre: "Accueil · Isoligne", vues: 300 }] });
    await synchroniserRedaction(b.sql);
    expect((await b.sql`select vues_30j from mkt.commandes_editoriales where cle = 'bh-vues-1'`)[0].vues_30j).toBe(42);
  });
});
