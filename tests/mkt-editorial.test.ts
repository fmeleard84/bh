import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, creerMission, ErreurTransitoire, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM } from "../src/server/mkt/llm";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { brancherConnexionDirecteur } from "../src/server/mkt/directeur";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { brancherConnexionCampagnes } from "../src/server/mkt/campagnes";
import { ErreurMetier } from "../src/server/mkt/departements";
import {
  brancherRedaction, clientSimule, controlerCalendrier, deciderSujets, mediaDe, proximite, synchroniserRedaction,
  type ClientRedaction, type EtatMedia, type SujetCalendrier,
} from "../src/server/mkt/redaction";
import "../src/server/mkt/executeurs";

const CANAL = "Inbound (articles et baromètres sectoriels)";
const sujet = (o: Partial<SujetCalendrier> = {}): SujetCalendrier => ({
  semaine: 1, titre: "Mutuelles : ce que les assistants IA disent de vos garanties", angle: "Trois questions réelles d'adhérents posées à quatre assistants",
  pourquoi: "Amener les directions marketing des mutuelles à demander un diagnostic", canal: CANAL, segment: "Directions marketing des mutuelles",
  formats: ["linkedin-post"], indicateur: "demandes de diagnostic", ...o,
});
const calendrier = (s: SujetCalendrier[]) => ({ resume: "", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [], donnees: { calendrier: s, formats_a_activer: [] } });

describe("Responsable éditorial : contrôles du calendrier", () => {
  let etat: EtatMedia;
  beforeAll(async () => {
    etat = await clientSimule().etat("isoligne");
    etat.recents = [{ titre: "Agents d'achat : un catalogue mal structuré, c'est une recommandation perdue", statut: "publiee", url: null, publie_le: null, vues_30j: null }];
  });
  it("accepte un calendrier conforme", () => {
    const l = calendrier([sujet(), sujet({ semaine: 2, titre: "Baromètre assurance : 18 % des questions d'achat couvertes", formats: ["short-video"] }), sujet({ semaine: 3, titre: "Comparateurs et IA : qui répond à la place de votre agence ?", formats: [] })]);
    expect(controlerCalendrier(l, etat, [CANAL, "Outbound (prospection directe)"])).toEqual([]);
  });
  it("refuse formats inconnus, canal hors stratégie, doublon d'un article publié, mot banni, indicateur de vanité, calendrier trop court", () => {
    const l = calendrier([
      sujet({ formats: ["tiktok"] }),
      sujet({ semaine: 2, titre: "Un catalogue mal structuré : la recommandation perdue des agents d'achat", canal: "Salons professionnels" }),
      sujet({ semaine: 3, titre: "Le guide incontournable de la visibilité IA", indicateur: "vues et likes" }),
    ]);
    const p = controlerCalendrier(l, etat, [CANAL]).join("\n");
    expect(p).toMatch(/format\(s\) inconnu\(s\) de la Rédaction : tiktok/);
    expect(p).toMatch(/canal « Salons professionnels » absent de la stratégie/);
    expect(p).toMatch(/trop proche d'un article déjà produit/);
    expect(p).toMatch(/mot banni.*incontournable/);
    expect(p).toMatch(/indicateur de vanité/);
    expect(controlerCalendrier(calendrier([sujet()]), etat, [CANAL]).join(" ")).toMatch(/au moins 3/);
  });
  it("proximité de titres et correspondance société → média", () => {
    expect(proximite("Mutuelles et IA : vos garanties", "Vos garanties de mutuelle face à l'IA")).toBeGreaterThan(0.3);
    expect(proximite("Mutuelles et IA", "Prix de l'énergie en 2027")).toBe(0);
    expect(mediaDe("ttgg")).toBe("tontongg");
    expect(mediaDe("isoligne")).toBe("isoligne");
  });
});

describe.skipIf(!ADMIN_URL)("mkt : pôle éditorial de bout en bout, Rédaction simulée", () => {
  let b: BaseTest;
  let admin = "";
  let dep = "";
  const appels: string[] = [];
  let regression = false; // la révision demandée par le directeur casse le calendrier
  let horsStrategie = false; // le directeur tente de recruter un expert que la stratégie n'a pas retenu
  let panne: Error | null = null;
  const base = clientSimule();
  // Client de test : compte les commandes réellement passées et peut simuler une panne.
  const client: ClientRedaction = {
    mode: "simulation",
    etat: (s) => base.etat(s),
    async commander(s, c) { if (panne) throw panne; appels.push(c.cle); return base.commander(s, c); },
    suivre: (s, cles) => base.suivre(s, cles),
    commanderVisuels: (s, c) => base.commanderVisuels(s, c),
    suivreVisuels: (s, cles) => base.suivreVisuels(s, cles),
  };
  const fauxLLM: FournisseurLLM = {
    async json<T>({ schema, messages }: { schema: object; messages: { content: unknown }[] }) {
      const p = (schema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties;
      const revision = String(messages.at(-1)?.content ?? "").includes("À corriger impérativement");
      let data: unknown;
      if ("message_proprietaire" in p) data = { message_proprietaire: "Point.", questions_au_proprietaire: [], reponses_agents: [],
        missions: horsStrategie ? [{ cle: "test-google", agent: "google-ads-expert", objectif: "o", perimetre: "p", questions_cles: [], criteres: [], depend_de: [], justification: "j" }] : [],
        profil_maj: { offre: [], modele_economique: "", segments: [], zones: [], cycle_vente: "", valeur_client: "", capacite_commerciale: "", contraintes: [], objectifs: "", budget: "", questions_ouvertes: [] } };
      else if ("comprehension" in p) data = { comprehension: "c", plan: [], hypotheses: [], questions: [] };
      else if ("questions_pour_le_proprietaire" in p) data = { decision: "valider", consignes: "", reponses: [], questions_pour_le_proprietaire: [] };
      else if ("points_forts" in p) data = regression ? { decision: "renvoyer", points_forts: [], a_corriger: ["varier les angles"], synthese: "à revoir" } : { decision: "accepter", points_forts: [], a_corriger: [], synthese: "ok" };
      else if ("affirmations" in p) data = { resume: "Calendrier de test.", affirmations: [{ enonce: "a", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "b", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "c", statut: "inconnu", sources: [], confiance: 0 }] };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p && p.donnees.properties && "calendrier" in p.donnees.properties) data = regression && revision ? { donnees: { calendrier: [sujet({ formats: ["tiktok"] })], formats_a_activer: [] } } : { donnees: { calendrier: [
        sujet({ formats: ["article", "linkedin-post"] }), sujet({ semaine: 2, titre: "Baromètre assurance : 18 % des questions d'achat couvertes", formats: ["short-video"] }),
        sujet({ semaine: 3, titre: "Comparateurs et IA : qui répond à la place de votre agence ?", formats: [] })], formats_a_activer: [{ format: "short-video", raison: "inbound visuel" }] } };
      else if ("donnees" in p && p.donnees.properties && "contenus" in p.donnees.properties) data = { donnees: { contenus: [{ canal: CANAL, format: "post", cible: "x", variante: "A", titre: "t", texte: "texte sans chiffre", appel_action: "Demander le diagnostic" }] } };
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
    brancherRedaction(client);
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    brancherConnexionCampagnes(() => b.sql);
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", positionnement: "p", propositions_valeur: [], segments_prioritaires: [{ segment: "Directions marketing des mutuelles", pourquoi: "x" }],
                  canaux_retenus: [{ canal: CANAL, moyens: ["redaction"], budget_mensuel_eur: 0, indicateur: "demandes de diagnostic", objectif_mensuel: 4 }] } as never)}, 0)`;
  }, 120_000);
  afterAll(async () => { brancherLLM(null); brancherRedaction(null); await b?.fermer(); });

  it("stratégie avec un canal de contenu → Responsable éditorial recruté avec l'état de la Rédaction ; calendrier contrôlé puis proposé ; rien n'est commandé", async () => {
    await creerMission({ departementId: dep, type: "tour_directeur", titre: "tour", enFile: true, acteur: { type: "systeme" } }, b.sql);
    await vider();
    const recrues = await b.sql`select contexte->>'agent_slug' as a from mkt.missions where departement_id = ${dep} and type = 'agent'`;
    expect(recrues.map((r) => r.a)).toEqual(["editorial-manager"]); // le stratège n'a choisi que la Rédaction : pas de Copywriter d'office
    const [m] = await b.sql`select brief, contexte from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'editorial-manager'`;
    expect(m.brief.annexes).toMatch(/Rédaction simulée|RÉDACTION SIMULÉE/);
    expect(m.contexte.redaction.media).toBe("isoligne");
    const sujets = await b.sql`select semaine, statut, formats from mkt.commandes_editoriales where departement_id = ${dep} order by semaine`;
    expect(sujets.map((s) => s.statut)).toEqual(["proposee", "proposee", "proposee"]);
    expect(sujets[1].formats).toEqual(["short-video"]);
    const [cx] = await b.sql`select fournisseur, mode, compte_externe from mkt.connexions where departement_id = ${dep} and fournisseur = 'redaction'`;
    expect(cx).toMatchObject({ mode: "simulation", compte_externe: "isoligne" });
    await synchroniserRedaction(b.sql);
    expect(appels).toEqual([]);
  });

  it("le propriétaire approuve deux sujets et en refuse un ; seuls les approuvés partent, une seule fois chacun", async () => {
    const s = await b.sql`select id from mkt.commandes_editoriales where departement_id = ${dep} order by semaine`;
    await deciderSujets({ id: admin }, [s[0].id, s[1].id], "approuvee", b.sql);
    await deciderSujets({ id: admin }, [s[2].id], "refusee", b.sql);
    await expect(deciderSujets({ id: admin }, [s[2].id], "approuvee", b.sql)).rejects.toThrow(/déjà traités/);
    await synchroniserRedaction(b.sql);
    await synchroniserRedaction(b.sql);
    expect(appels.length).toBe(2);
    const st = await b.sql`select statut from mkt.commandes_editoriales where departement_id = ${dep} order by semaine`;
    expect(st.map((x) => x.statut)).not.toContain("approuvee");
    expect(st[2].statut).toBe("refusee");
  });

  it("suivi jusqu'à la publication : adresse, déclinaisons, événement pour le directeur", async () => {
    for (let i = 0; i < 4; i++) await synchroniserRedaction(b.sql);
    const pub = await b.sql`select statut, url, declinaisons from mkt.commandes_editoriales where departement_id = ${dep} and statut = 'publiee' order by semaine`;
    expect(pub.length).toBe(2);
    expect(pub[0].url).toMatch(/^https:\/\/exemple\.invalid\/blog\//);
    expect(pub[1].declinaisons[0].format).toBe("short-video");
    const ev = await b.sql`select count(*)::int as n from mkt.evenements_directeur where departement_id = ${dep} and type = 'contenu_publie'`;
    expect(ev[0].n).toBe(2);
  });

  it("une révision qui régresse ne fait pas perdre la version conforme : elle est soumise avec réserves ; « article » cité est ignoré", async () => {
    const dep2 = await creerDepartement({ id: admin }, { societe: { code: "velosiq" } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep2}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep2}, 1, 'validee', ${b.sql.json({ resume: "r", positionnement: "p", propositions_valeur: [], segments_prioritaires: [],
                  canaux_retenus: [{ canal: CANAL, moyens: ["redaction"], budget_mensuel_eur: 0, indicateur: "demandes de diagnostic", objectif_mensuel: 4 }] } as never)}, 0)`;
    regression = true;
    await creerMission({ departementId: dep2, type: "tour_directeur", titre: "tour", enFile: true, acteur: { type: "systeme" } }, b.sql);
    await vider();
    regression = false;
    const l = await b.sql`select l.version, l.statut, l.revue from mkt.livrables l join mkt.missions m on m.id = l.mission_id where m.departement_id = ${dep2} and m.contexte->>'agent_slug' = 'editorial-manager' order by l.version`;
    expect(l.map((x) => x.statut)).toEqual(["accepte", "renvoye"]);
    expect(l[0].revue.reserves.join(" ")).toMatch(/version 1, conforme, est soumise/);
    const sujets = await b.sql`select statut, formats from mkt.commandes_editoriales where departement_id = ${dep2} order by semaine`;
    expect(sujets.length).toBe(3);
    expect(sujets[0].formats).toEqual(["linkedin-post"]);
  });

  it("le directeur ne recrute pas un expert hors stratégie (Google Ads non retenu)", async () => {
    horsStrategie = true;
    await creerMission({ departementId: dep, type: "tour_directeur", titre: "tour", enFile: true, acteur: { type: "systeme" } }, b.sql);
    await vider();
    horsStrategie = false;
    expect((await b.sql`select count(*)::int as n from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'google-ads-expert'`)[0].n).toBe(0);
    const [d] = await b.sql`select resultat as statut, motif from mkt.decisions where departement_id = ${dep} and type = 'creer_mission' order by cree_le desc limit 1`;
    expect(d.statut).toBe("refusee_politique");
    expect(d.motif).toMatch(/moyens retenus par la stratégie/);
  });

  it("panne passagère : la commande reste approuvée et repart ; refus définitif : erreur signalée", async () => {
    const [cx] = await b.sql`select id from mkt.connexions where departement_id = ${dep} and fournisseur = 'redaction'`;
    const [c] = await b.sql`insert into mkt.commandes_editoriales (departement_id, connexion_id, cle, semaine, titre, angle, pourquoi, canal, statut)
                            values (${dep}, ${cx.id}, 'bh-test-panne-1', 4, 'Sujet de panne', 'a', 'p', ${CANAL}, 'approuvee') returning id`;
    panne = new ErreurTransitoire("Rédaction injoignable");
    await synchroniserRedaction(b.sql);
    let [x] = await b.sql`select statut, essais from mkt.commandes_editoriales where id = ${c.id}`;
    expect(x).toMatchObject({ statut: "approuvee", essais: 1 });
    panne = null;
    await synchroniserRedaction(b.sql);
    [x] = await b.sql`select statut from mkt.commandes_editoriales where id = ${c.id}`;
    expect(["envoyee", "en_production"]).toContain(x.statut);
    const [c2] = await b.sql`insert into mkt.commandes_editoriales (departement_id, connexion_id, cle, semaine, titre, angle, pourquoi, canal, statut)
                             values (${dep}, ${cx.id}, 'bh-test-refus-1', 4, 'Sujet refusé', 'a', 'p', ${CANAL}, 'approuvee') returning id`;
    panne = new ErreurMetier("Rédaction 422 : format inconnu");
    await synchroniserRedaction(b.sql);
    panne = null;
    const [y] = await b.sql`select statut, erreur from mkt.commandes_editoriales where id = ${c2.id}`;
    expect(y.statut).toBe("erreur");
    expect(y.erreur).toMatch(/422/);
    expect((await b.sql`select count(*)::int as n from mkt.evenements_directeur where departement_id = ${dep} and type = 'commande_erreur'`)[0].n).toBe(1);
  });
});

describe("moyens : le stratège choisit, le recrutement suit", () => {
  it("contrôle les moyens déclarés", async () => {
    const { controlerMoyens, specialistesDesMoyens } = await import("../src/server/mkt/moyens");
    const ms = [
      { id: "prospection_directe", nom: "Prospection", permet: "", etat: "reel", specialiste: "lead-generation-expert" },
      { id: "redaction", nom: "Rédaction", permet: "", etat: "simulation", specialiste: "editorial-manager" },
      { id: "google_ads", nom: "Google Ads", permet: "", etat: "non_connecte", specialiste: null },
    ] as const;
    expect(controlerMoyens([{ canal: "Inbound", moyens: ["redaction"] }], [...ms])).toEqual([]);
    const p = controlerMoyens([{ canal: "SEA", moyens: ["google_ads"] }, { canal: "X", moyens: ["tiktok"] }, { canal: "Y" }], [...ms]).join("\n");
    expect(p).toMatch(/Google Ads » n'est pas connecté/);
    expect(p).toMatch(/moyen inconnu « tiktok »/);
    expect(p).toMatch(/« Y » : dis quels moyens/);
    // Pas de Copywriter d'office : seulement si un canal demande des messages.
    expect(specialistesDesMoyens(["redaction"])).toEqual(["editorial-manager"]);
    expect(specialistesDesMoyens(["prospection_directe", "messages", "linkedin_organique"])).toEqual(["lead-generation-expert", "copywriter"]);
    expect(specialistesDesMoyens(["google_ads", "chatgpt_ads"])).toEqual(["google-ads-expert", "chatgpt-ads-expert"]);
  });
});
