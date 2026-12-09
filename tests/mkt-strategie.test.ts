import { brancherMesuresFactices, outilsMesurant } from "./mesures-factices";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, creerMission, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM, type Message } from "../src/server/mkt/llm";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { brancherConnexionDirecteur, retirerDeListe, utile, type Tour } from "../src/server/mkt/directeur";
import { BLOQUANTS, manquantsBloquants } from "../src/server/mkt/decouverte";
import { sansFaisabiliteContraire, texteStrategieProposee } from "../src/server/mkt/annonces";
import { controlerMoyens, specialistesDesMoyens } from "../src/server/mkt/moyens";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { envoyerMessage, validerProfil } from "../src/server/mkt/conversation";
import { signaler } from "../src/server/mkt/evenements";
import { calculerEntonnoir, controlerDiagnostic, faisabiliteCalculee, lireEcheance, demanderModifications, montantMensuel, reserverBudget, revoirStrategie, validerStrategie, type DonneesStrategie } from "../src/server/mkt/strategie";
import "../src/server/mkt/executeurs";

const strategie = (o: Partial<DonneesStrategie> = {}, e: Partial<DonneesStrategie["entonnoir"]> = {}): DonneesStrategie => ({
  segments_prioritaires: [{ segment: "Grandes PME", pourquoi: "budget" }], positionnement: "p", propositions_valeur: ["v"],
  canaux_retenus: [{ canal: "Prospection directe", pourquoi: "cible étroite", moyens: ["prospection_directe", "messages"], budget_mensuel_eur: 300, indicateur: "rendez-vous", objectif_mensuel: 8 },
    { canal: "LinkedIn", pourquoi: "décideurs", moyens: ["linkedin_ads"], budget_mensuel_eur: 200, indicateur: "démos", objectif_mensuel: 4 }],
  canaux_ecartes: [{ canal: "Meta", pourquoi: "B2C" }],
  entonnoir: { objectif_clients: 5, echeance: new Date(Date.now() + 8 * 7 * 86_400_000).toISOString().slice(0, 10), taux_contact_demo: 0.1, taux_demo_client: 0.25,
    cout_par_contact_eur: 4, demos_par_semaine_max: 4, taille_marche_cible: 800, bases: ["hypothèse"], ...e },
  budget_mensuel_total_eur: 500, faisabilite: { atteignable: true, explication: "ok" },
  validation_canaux_payants: [{ moyen: "linkedin_ads", mesure: "audience LinkedIn des directions marketing en France", demande_mesuree: 10_000, pertinent: true, suffit_objectif: false,
    resultats_attendus_mois: { leads: 1.6, rendez_vous: 0.8, cout_par_lead_eur: 125 }, verdict: "Audience suffisante, coût par lead élevé : complète la prospection directe." }],
  diagnostic_achat: { comment_ils_achetent: "Les clients actuels sont venus par recommandation.", recherche_active: false, declencheurs: ["changement de direction marketing"], acheteurs_nommables: true, nombre_comptes: 800, freins: ["confiance"], familles_de_canaux: "approche directe" },
  economie: { valeur_client_annuelle_eur: 7000, marge_pct: 70, cout_max_par_client_eur: 2000, base: "hypothèse de marge" },
  plan_tests: [], planning: [], risques: ["budget serré"], ...o,
});

describe("entonnoir calculé par le code", () => {
  it("la faisabilité annoncée vient du calcul, le directeur ne peut pas la contredire", () => {
    const non = { atteignable: false, raisons: ["80 contacts pour un marché de 96"] };
    expect(texteStrategieProposee(4, non, 2)).toMatch(/v4 est prête\. Attention : .*n'est pas atteignable tel quel \(80 contacts.*\)\. J'ai 2 réserves/);
    expect(texteStrategieProposee(4, { atteignable: true, raisons: [] }, 0)).toMatch(/l'objectif est atteignable\. À vous/);
    expect(sansFaisabiliteContraire("La v4 est prête. L'objectif de 2 clients est atteignable par ce biais. Voyez l'onglet.", non)).toBe("La v4 est prête. Voyez l'onglet.");
    expect(sansFaisabiliteContraire("L'objectif n'est pas atteignable.", non)).toBe("L'objectif n'est pas atteignable.");
    expect(sansFaisabiliteContraire("L'objectif est atteignable.", { atteignable: true })).toBe("L'objectif est atteignable.");
    expect(sansFaisabiliteContraire("Premier.\nSecond.", undefined)).toBe("Premier.\nSecond.");
  });

  it("dit atteignable quand capacité, budget et marché suffisent", () => {
    const k = calculerEntonnoir(strategie());
    // 20 démos : LinkedIn en apporte 0,8 par mois (mesuré), le reste vient de la prospection à 10 %.
    expect(k).toMatchObject({ demos_necessaires: 20, atteignable: true });
    expect(k.contacts_payants! + Math.ceil((20 - 0.8 * k.mois) / 0.1)).toBeGreaterThanOrEqual(k.contacts_necessaires - 2);
    expect(k.contacts_necessaires).toBeLessThan(200);
  });
  it("dit pourquoi ce n'est pas atteignable", () => {
    const k = calculerEntonnoir(strategie({}, { demos_par_semaine_max: 1, taille_marche_cible: 100 }));
    expect(k.atteignable).toBe(false);
    expect(k.raisons.join(" ")).toMatch(/capacité/);
    expect(k.raisons.join(" ")).toMatch(/moitié du marché/);
  });
  it("dit quand les objectifs des canaux ne produisent pas les démos nécessaires", () => {
    const d = strategie();
    d.canaux_retenus = d.canaux_retenus.map((c) => ({ ...c, objectif_mensuel: c.objectif_mensuel / 4 }));
    const k = calculerEntonnoir(d);
    expect(k.atteignable).toBe(false);
    expect(k.raisons.join(" ")).toMatch(/objectifs des canaux \(3 démos par mois\) donnent \d+ démos d'ici l'échéance, il en faut 20/);
  });
  it("lit une échéance écrite en ISO, en JJ/MM/AAAA ou en français", () => {
    const ref = new Date("2026-11-01T00:00:00Z");
    expect(lireEcheance("2026-12-31", ref)?.toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(lireEcheance("31/12/2026", ref)?.toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(lireEcheance("fin décembre", ref)?.toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(lireEcheance("Fin Décbre", ref)?.toISOString().slice(0, 10)).toBe("2026-12-31");
    expect(lireEcheance("mars 2027", ref)?.toISOString().slice(0, 10)).toBe("2027-03-31");
    expect(lireEcheance("bientôt", ref)).toBeNull();
  });
  it("lit un budget écrit en clair", () => {
    expect(montantMensuel("500 € / mois")).toBe(500);
    expect(montantMensuel("1 000 € par mois")).toBe(1000);
    expect(montantMensuel("2k€")).toBe(2000);
    expect(montantMensuel("à voir")).toBeNull();
  });
});

describe("le diagnostic d'achat et le coût acceptable décident", () => {
  const calculs = { mois: 2, clients: 5 };
  it("clients qui ne cherchent pas : Google et ChatGPT refusés", () => {
    const d = strategie({ canaux_retenus: [...strategie().canaux_retenus, { canal: "Google", pourquoi: "x", moyens: ["google_ads"], budget_mensuel_eur: 100, indicateur: "x", objectif_mensuel: 1 }] });
    expect(controlerDiagnostic(d, calculs).join(" ")).toMatch(/Google Ads ne peut pas être retenu/);
  });
  it("achat sur événement et comptes nommables : approche directe exigée ; le réseau compte", () => {
    const pub = { canal: "LinkedIn", pourquoi: "x", moyens: ["linkedin_ads"], budget_mensuel_eur: 500, indicateur: "x", objectif_mensuel: 1 };
    expect(controlerDiagnostic(strategie({ canaux_retenus: [pub] }), calculs).join(" ")).toMatch(/au moins une approche directe/);
    expect(controlerDiagnostic(strategie({ canaux_retenus: [{ ...pub, moyens: ["reseau_proprietaire"] }] }), calculs)).toEqual([]);
  });
  it("sans diagnostic ni économie : refusée", () => {
    const p = controlerDiagnostic(strategie({ diagnostic_achat: undefined, economie: undefined }), calculs).join(" ");
    expect(p).toMatch(/Diagnostic d'achat manquant/); expect(p).toMatch(/Économie manquante/);
  });
  it("coût par client au-delà du maximum, ou maximum au-delà de la marge : refusés", () => {
    const e = strategie().economie!;
    expect(controlerDiagnostic(strategie({ economie: { ...e, cout_max_par_client_eur: 100 } }), calculs).join(" ")).toMatch(/200 € par client, au-delà de ton maximum/);
    expect(controlerDiagnostic(strategie({ economie: { ...e, cout_max_par_client_eur: 9000 } }), calculs).join(" ")).toMatch(/au-delà de ce qu'un client rapporte/);
  });
});

describe("découverte", () => {
  it("les six réponses sur l'achat sont exigées ; « je ne sais pas » compte comme une réponse", () => {
    expect(manquantsBloquants({})).toHaveLength(6);
    const complet = Object.fromEntries(BLOQUANTS.map(([c]) => [c, { texte: "le propriétaire ne sait pas" }]));
    expect(manquantsBloquants(complet)).toEqual([]);
    expect(manquantsBloquants({ ...complet, marge: {} })).toEqual(["la marge"]);
    expect(manquantsBloquants({ ...complet, marge: { texte: "[inconnu]" } })).toEqual(["la marge"]);
    expect(manquantsBloquants({ ...complet, marge: { texte: "Non précisé." } })).toEqual(["la marge"]);
    expect(manquantsBloquants({ ...complet, marge: { texte: "[inconnu] Marge à établir" } })).toEqual(["la marge"]);
    expect(manquantsBloquants({ ...complet, marge: { texte: "Je ne sais pas" } })).toEqual([]);
    expect(utile("[inconnu]")).toBe(false);
  });
  it("ce qui s'est révélé faux sort du profil", () => {
    expect(retirerDeListe(["France", "Martinique"], ["Martinique"])).toEqual(["France"]);
  });
  it("les moyens humains sont retenables, sans spécialiste à recruter", () => {
    expect(controlerMoyens([{ canal: "Réseau", moyens: ["reseau_proprietaire", "telephone"] }], [{ id: "reseau_proprietaire", nom: "R", permet: "", etat: "humain", specialiste: null }, { id: "telephone", nom: "T", permet: "", etat: "humain", specialiste: null }])).toEqual([]);
    expect(specialistesDesMoyens(["reseau_proprietaire", "signaux_achat"])).toEqual(["lead-generation-expert"]);
  });
});

describe.skipIf(!ADMIN_URL)("mkt : découverte bornée et stratégie (lot L6)", () => {
  let b: BaseTest;
  let admin = "";
  let dep = "";
  const tours: Tour[] = [];
  let strategieIncoherente = true;
  let revueRenvoie = false;
  let toujoursFausse = false;
  const vide = (o: Partial<Tour> = {}): Tour => ({
    message_proprietaire: "", questions_au_proprietaire: [], reponses_agents: [], missions: [],
    profil_maj: { offre: [], modele_economique: "", segments: [], zones: [], cycle_vente: "", valeur_client: "", capacite_commerciale: "", contraintes: [], objectifs: "", budget: "", questions_ouvertes: [], clients_actuels: "", reseau: "", marge: "", capacite_production: "", frein_achat: "", hypotheses: [], a_retirer: [] }, ...o,
  });
  const achat = { clients_actuels: "3 clients, tous recommandés", reseau: "Anciens collègues", valeur_client: "7000 € par an", marge: "70 %", capacite_production: "4 clients par mois", frein_achat: "la preuve de résultat" };

  const fauxLLM: FournisseurLLM = {
    async json<T>({ schema, messages }: { schema: object; messages: Message[] }) {
      const p = (schema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties;
      const contenu = String(messages.at(-1)?.content ?? "");
      let data: unknown;
      if ("message_proprietaire" in p) data = tours.shift() ?? vide();
      else if ("comprehension" in p) data = { comprehension: "c", plan: ["p"], hypotheses: [], questions: [] };
      else if ("questions_pour_le_proprietaire" in p) data = { decision: "valider", consignes: "", reponses: [], questions_pour_le_proprietaire: [] };
      else if ("points_forts" in p) data = revueRenvoie ? { decision: "renvoyer", points_forts: [], a_corriger: ["préciser l'usage des 100 € d'outils"], synthese: "réserves" } : { decision: "accepter", points_forts: [], a_corriger: [], synthese: "ok" };
      else if ("affirmations" in p) data = { resume: "Stratégie centrée prospection directe.", affirmations: [
        { enonce: "Offre à 590 €", statut: "fait", sources: ["livrable:audit-offre"], confiance: 0.9 },
        { enonce: "b", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "c", statut: "inconnu", sources: [], confiance: 0 }] };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p && p.donnees.properties && "canaux_retenus" in p.donnees.properties) {
        const corrige = contenu.includes("À corriger impérativement");
        data = { donnees: toujoursFausse ? strategie({ diagnostic_achat: undefined }) : strategieIncoherente && !corrige ? strategie({}, { demos_par_semaine_max: 1 }) : strategie() };
      } else if ("donnees" in p) data = { donnees: { offre: [], cibles: [], modele_economique: "", canaux_existants: [], preuves: [] } };
      else throw new Error("schéma inattendu");
      return { data: data as T, jetons: 1, modele: "faux" };
    },
    outils: outilsMesurant((n) => (n === "audience_linkedin" ? { zones: ["France"], fonctions: ["Marketing"], budget_mensuel_eur: 200 } : null)),
  };
  const vider = async () => { for (let i = 0; i < 40 && (await traiter("w", b.sql)); i++); };

  beforeAll(async () => {
    brancherReveil(async () => {});
    brancherLLM(fauxLLM);
    brancherMesuresFactices({ audience: 10_000 }); // 800 comptes visés : au plus 16 000 décideurs
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" }, description: "GEO" }, b.sql);
    // Un audit d'offre terminé, avec un livrable accepté, comme en production.
    const m = await creerMission({ departementId: dep, type: "agent", titre: "Offre", cle: "audit-offre", acteur: { type: "directeur" } }, b.sql);
    await b.sql`update mkt.missions set statut = 'succeeded', contexte = '{"agent_slug": "business-analyst"}' where id = ${m}`;
    await b.sql`insert into mkt.livrables (departement_id, mission_id, version, contenu, statut) values (${dep}, ${m}, 1, ${b.sql.json({ resume: "Offre SaaS", affirmations: [], donnees: {} } as never)}, 'accepte')`;
  }, 120_000);
  afterAll(async () => { brancherLLM(null); await b?.fermer(); });

  it("la découverte s'arrête quand l'essentiel est connu : plus de question, validation du profil demandée une fois", async () => {
    tours.push(vide({ message_proprietaire: "Merci.", questions_au_proprietaire: ["Quel est votre cycle de vente ?"],
      profil_maj: { ...vide().profil_maj, ...achat, offre: ["Constat 350 €", "Socle 590 €"], segments: ["Grandes PME"], zones: ["France"], capacite_commerciale: "Le dirigeant, 4 démos par semaine", objectifs: "5 clients d'ici fin décembre", budget: "500 € / mois" } }));
    await envoyerMessage({ id: admin }, dep, "Voici tout.", b.sql, "j1");
    await vider();
    const [m] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur' order by cree_le desc limit 1`;
    expect(m.contenu).not.toMatch(/cycle de vente/);
    expect(m.contenu).toMatch(/Valider le profil/);
    tours.push(vide({ message_proprietaire: "Bien noté.", questions_au_proprietaire: ["Avez-vous des références ?"] }));
    await envoyerMessage({ id: admin }, dep, "Autre chose.", b.sql, "j2");
    await vider();
    const [m2] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur' order by cree_le desc limit 1`;
    expect(m2.contenu).toBe("Bien noté.");
    expect((await b.sql`select count(*)::int as n from mkt.decisions where departement_id = ${dep} and type = 'demander_validation_profil'`)[0].n).toBe(1);
  });

  it("profil validé : la stratégie se lance seule, un entonnoir incohérent est renvoyé, la version cohérente est proposée", async () => {
    await validerProfil({ id: admin }, dep, b.sql);
    await traiter("w", b.sql); // tour du directeur : lance la mission de stratégie
    const [m] = await b.sql`select id, cle, contexte from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'marketing-strategist'`;
    expect(m.cle).toBe("strategie-v1-1");
    expect(m.contexte.sources_internes).toEqual(["livrable:audit-offre"]);
    expect(await traiter("w", b.sql, m.id)).toBe("succeeded");
    const l = await b.sql`select version, controles from mkt.livrables where mission_id = ${m.id} order by version`;
    expect(l[0].controles.ok).toBe(false);
    expect(l[0].controles.problemes.join(" ")).toMatch(/calcul de l'entonnoir dit le contraire/);
    expect(l.at(-1)!.controles.ok).toBe(true);
    const [s] = await b.sql`select version, statut, budget_mensuel_cents::int, calculs from mkt.strategies where departement_id = ${dep}`;
    expect(s).toMatchObject({ version: 1, statut: "proposee", budget_mensuel_cents: 50000 });
    expect(s.calculs.atteignable).toBe(true);
    const [a] = await b.sql`select type, statut, montant_cents::int from mkt.approbations where departement_id = ${dep}`;
    expect(a).toEqual({ type: "strategie", statut: "demandee", montant_cents: 50000 });
    expect((await b.sql`select statut from mkt.departements where id = ${dep}`)[0].statut).toBe("strategie_proposee");
  });

  it("demander des modifications relance le stratège avec la demande ; la nouvelle version remplace l'ancienne", async () => {
    await vider();
    const [s1] = await b.sql`select id from mkt.strategies where departement_id = ${dep} and version = 1`;
    await demanderModifications({ id: admin }, s1.id, "Mettre l'accent sur Solimut et les mutuelles.", b.sql);
    // Le directeur garde des réserves même après révision : les contrôles passent, la version est soumise avec ses réserves.
    revueRenvoie = true;
    await vider();
    revueRenvoie = false;
    const [s2] = await b.sql`select contenu from mkt.strategies where departement_id = ${dep} and version = 2`;
    expect(s2.contenu.reserves_directeur).toEqual(["préciser l'usage des 100 € d'outils"]);
    const [m] = await b.sql`select brief from mkt.missions where departement_id = ${dep} and cle = 'strategie-v2-1'`;
    expect(m.brief.annexes).toMatch(/Solimut/);
    const versions = await b.sql`select version, statut from mkt.strategies where departement_id = ${dep} order by version`;
    expect(versions).toEqual([{ version: 1, statut: "modifications_demandees" }, { version: 2, statut: "proposee" }]);
  });

  it("deux essais sans livrable conforme : rien n'est proposé à valider, le propriétaire apprend pourquoi, et peut relancer", async () => {
    const [s2] = await b.sql`select id from mkt.strategies where departement_id = ${dep} and version = 2`;
    await demanderModifications({ id: admin }, s2.id, "Réduire le budget LinkedIn.", b.sql);
    toujoursFausse = true;
    await vider();
    toujoursFausse = false;
    const essais = await b.sql`select cle from mkt.missions where departement_id = ${dep} and cle like 'strategie-v3-%' order by cle`;
    expect(essais.map((e) => e.cle)).toEqual(["strategie-v3-1", "strategie-v3-2"]);
    const [s3] = await b.sql`select statut, contenu from mkt.strategies where departement_id = ${dep} and version = 3`;
    expect(s3.statut).toBe("non_aboutie");
    expect(s3.contenu.echecs.join(" ")).toMatch(/Diagnostic d'achat manquant/);
    expect((await b.sql`select count(*)::int as n from mkt.approbations where departement_id = ${dep} and statut = 'demandee'`)[0].n).toBe(0);
    const [msg] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'systeme' order by cree_le desc limit 1`;
    expect(msg.contenu).toMatch(/Je n'ai pas réussi à établir une stratégie fiable/);
    expect(msg.contenu).toMatch(/\[\[lien:\/s\/isoligne\/strategie\|/);
    await vider();
    expect((await b.sql`select count(*)::int as n from mkt.missions where departement_id = ${dep} and cle like 'strategie-v3-%'`)[0].n).toBe(2);
    const [id3] = await b.sql`select id from mkt.strategies where departement_id = ${dep} and version = 3`;
    await expect(validerStrategie({ id: admin }, id3.id, b.sql)).rejects.toThrow(/déjà non_aboutie/);
    await demanderModifications({ id: admin }, id3.id, "Réduire le budget LinkedIn.", b.sql);
    await vider();
    expect((await b.sql`select statut from mkt.strategies where departement_id = ${dep} and version = 4`)[0].statut).toBe("proposee");
  });

  it("objectif annoncé atteignable contre le calcul, jusqu'au bout : proposée, avec la faisabilité corrigée par le calcul", async () => {
    const d = strategie({}, { demos_par_semaine_max: 1 });
    const k = calculerEntonnoir(d);
    expect(k.atteignable).toBe(false);
    expect(faisabiliteCalculee(d.faisabilite, k).atteignable).toBe(false);
  });

  it("valider fixe les plafonds par canal ; aucune dépense possible sans approbation, ni au-delà du plafond", async () => {
    const [s2] = await b.sql`select id from mkt.strategies where departement_id = ${dep} and statut = 'proposee' order by version desc limit 1`;
    await validerStrategie({ id: admin }, s2.id, b.sql);
    const alloc = await b.sql`select canal, montant_cents::int from mkt.budget_mouvements where departement_id = ${dep} and type = 'allocation' order by canal`;
    expect(alloc).toEqual([{ canal: "LinkedIn", montant_cents: 20000 }, { canal: "Prospection directe", montant_cents: 30000 }]);
    expect((await b.sql`select statut from mkt.departements where id = ${dep}`)[0].statut).toBe("actif");
    // La validation de la stratégie n'est pas une approbation de dépense.
    const [sa] = await b.sql`select id from mkt.approbations where departement_id = ${dep} and type = 'strategie' and statut = 'approuvee'`;
    await expect(b.sql.begin((tx) => reserverBudget(tx, { departementId: dep, canal: "LinkedIn", montantCents: 5000, approbationId: "00000000-0000-0000-0000-000000000000", reference: "x", simulation: true }))).rejects.toThrow(/aucune approbation/);
    const [dp] = await b.sql`insert into mkt.approbations (departement_id, type, objet_type, titre, statut, demandee_par_type) values (${dep}, 'depense', 'campagne', 'Campagne test', 'approuvee', 'directeur') returning id`;
    await b.sql.begin((tx) => reserverBudget(tx, { departementId: dep, canal: "LinkedIn", montantCents: 15000, approbationId: dp.id, reference: "c1", simulation: true }));
    await expect(b.sql.begin((tx) => reserverBudget(tx, { departementId: dep, canal: "LinkedIn", montantCents: 6000, approbationId: dp.id, reference: "c2", simulation: true }))).rejects.toThrow(/plafond du canal LinkedIn dépassé/);
    expect(sa).toBeDefined();
  });

  it("une stratégie validée peut être refaite à la demande : elle reste en vigueur jusqu'à la validation de la suivante", async () => {
    await vider();
    const [v] = await b.sql`select id, version from mkt.strategies where departement_id = ${dep} and statut = 'validee'`;
    const avant = (await b.sql`select count(*)::int as n from mkt.strategies where departement_id = ${dep}`)[0].n;
    // Sans demande, rien ne bouge.
    await signaler(dep, "routine", {}, b.sql);
    await vider();
    expect((await b.sql`select count(*)::int as n from mkt.strategies where departement_id = ${dep}`)[0].n).toBe(avant);
    await expect(revoirStrategie({ id: admin }, v.id, "  ", b.sql)).rejects.toThrow(/ce qui doit changer/);
    await revoirStrategie({ id: admin }, v.id, "Objectif : 5 clients d'ici fin février 2027.", b.sql);
    await vider();
    const [m] = await b.sql`select brief from mkt.missions where departement_id = ${dep} and cle = ${`strategie-v${v.version + 1}-1`}`;
    expect(m.brief.annexes).toMatch(/refaire la stratégie validée v\d.*fin février 2027/s);
    const versions = await b.sql`select version, statut from mkt.strategies where departement_id = ${dep} and version >= ${v.version} order by version`;
    expect(versions).toEqual([{ version: v.version, statut: "validee" }, { version: v.version + 1, statut: "proposee" }]);
    // La validée garde ses plafonds tant que la nouvelle n'est pas validée.
    expect((await b.sql`select count(*)::int as n from mkt.budget_mouvements where departement_id = ${dep} and type = 'allocation'`)[0].n).toBeGreaterThan(0);
    await expect(revoirStrategie({ id: admin }, v.id, "encore", b.sql)).rejects.toThrow(/plus récente/);
    // Une seule nouvelle version : pas de relance en boucle.
    await vider();
    expect((await b.sql`select count(*)::int as n from mkt.strategies where departement_id = ${dep}`)[0].n).toBe(avant + 1);
    const [n] = await b.sql`select id from mkt.strategies where departement_id = ${dep} and version = ${v.version + 1}`;
    await validerStrategie({ id: admin }, n.id, b.sql);
    expect((await b.sql`select statut from mkt.strategies where id = ${v.id}`)[0].statut).toBe("remplacee");
  }, 20_000);
});
