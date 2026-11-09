import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil, traiter } from "../src/server/mkt/orchestrateur";
import { brancherLLM, type FournisseurLLM, type Message } from "../src/server/mkt/llm";
import { remplacerOutil } from "../src/server/mkt/outils";
import { brancherConnexions } from "../src/server/mkt/runtime-agent";
import { brancherConnexionDirecteur } from "../src/server/mkt/directeur";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { signaler } from "../src/server/mkt/evenements";
import { chiffres, controlerContenus, deciderContenu, mesuresLinkedinDuStratege, specialistesPourCanal } from "../src/server/mkt/equipe";
import { parcours } from "../src/server/mkt/parcours";
import "../src/server/mkt/executeurs";

describe("équipe : règles", () => {
  it("chaque canal appelle ses spécialistes", () => {
    expect(specialistesPourCanal("LinkedIn Ads (campagnes sponsorisées)").sort()).toEqual(["copywriter", "linkedin-ads-expert"]);
    expect(specialistesPourCanal("Prospection directe ciblée (email et LinkedIn)").sort()).toEqual(["copywriter", "lead-generation-expert"]);
    expect(specialistesPourCanal("Contenu : baromètres sectoriels")).toEqual(["editorial-manager", "copywriter"]);
    expect(specialistesPourCanal("Salons professionnels")).toEqual(["copywriter"]);
  });
  it("un chiffre d'un contenu doit exister dans les sources", () => {
    expect(chiffres("Constat à 350 € HT, 1 200 clients, 15 %")).toEqual(["350", "1200", "15"]);
    const l = { resume: "r", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [],
      donnees: { contenus: [{ canal: "email", titre: "Votre site", texte: "Dès 350 € par mois, 98 % de nos clients…" }] } };
    expect(controlerContenus(l, "Offre Constat : 350 € HT par mois").join(" ")).toMatch(/98/);
    const complet = "Dès 350 € par mois, vous voyez ce que les assistants IA répondent sur votre entreprise, question par question, et ce qui manque sur votre site pour qu'ils répondent juste. Voulez-vous un diagnostic ?";
    expect(controlerContenus({ ...l, donnees: { contenus: [{ canal: "email", titre: "", texte: complet }] } }, "Constat 350 €")).toEqual([]);
    // Sortie coupée par le modèle : renvoyée, jamais proposée au propriétaire.
    expect(controlerContenus({ ...l, donnees: { contenus: [{ canal: "email", titre: "t", texte: "Bonjour," }] } }, "")[0]).toMatch(/texte incomplet \(1 mots\)/);
    expect(controlerContenus({ ...l, donnees: { contenus: [{ canal: "LinkedIn Ads", format: "annonce", titre: "t", texte: "Ce que ChatGPT dit de votre mutuelle" }] } }, "")).toEqual([]);
  });
});

describe.skipIf(!ADMIN_URL)("mkt : équipe recrutée après la stratégie (lot L7)", () => {
  let b: BaseTest;
  let admin = "";
  let dep = "";
  let inventer = true;
  const fauxLLM: FournisseurLLM = {
    async json<T>({ schema, messages }: { schema: object; messages: Message[] }) {
      const p = (schema as { properties: Record<string, { properties?: Record<string, unknown> }> }).properties;
      const corrige = String(messages.at(-1)?.content ?? "").includes("À corriger impérativement");
      let data: unknown;
      if ("message_proprietaire" in p) data = { message_proprietaire: "", questions_au_proprietaire: [], reponses_agents: [], missions: [],
        profil_maj: { offre: [], modele_economique: "", segments: [], zones: [], cycle_vente: "", valeur_client: "", capacite_commerciale: "", contraintes: [], objectifs: "", budget: "", questions_ouvertes: [] } };
      else if ("comprehension" in p) data = { comprehension: "c", plan: [], hypotheses: [], questions: [] };
      else if ("questions_pour_le_proprietaire" in p) data = { decision: "valider", consignes: "", reponses: [], questions_pour_le_proprietaire: [] };
      else if ("points_forts" in p) data = { decision: "accepter", points_forts: [], a_corriger: [], synthese: "ok" };
      else if ("affirmations" in p) data = { resume: "Messages prêts.", affirmations: [{ enonce: "a", statut: "hypothese", sources: [], confiance: 0.5 },
        { enonce: "b", statut: "hypothese", sources: [], confiance: 0.5 }, { enonce: "c", statut: "inconnu", sources: [], confiance: 0 }] };
      else if ("sections" in p) data = { sections: [], limites: [], questions_ouvertes: [], recommandations: [] };
      else if ("donnees" in p && p.donnees.properties && "contenus" in p.donnees.properties) data = { donnees: { contenus: [
        { canal: "Prospection directe", format: "email", cible: "DG mutuelles", variante: "A", titre: "Ce que les IA disent de vous",
          texte: inventer && !corrige ? "Nos clients gagnent 37 % de visibilité. Dès 590 € par mois." : "Dès 590 € par mois, vos réponses servies directement aux assistants IA, à jour et vérifiées, pour que vos prospects lisent vos vrais tarifs et vos vraies garanties quand ils posent la question. Un échange de vingt minutes ?", appel_action: "Réserver 20 minutes" }] } };
      else throw new Error(`schéma inattendu ${Object.keys(p)}`);
      return { data: data as T, jetons: 1, modele: "faux" };
    },
    async outils({ messages }) {
      if (messages.some((m) => m.role === "tool")) return { message: { role: "assistant", content: "Lu." }, jetons: 1, modele: "faux" };
      return { message: { role: "assistant", content: null, tool_calls: [{ id: "x", type: "function", function: { name: "lire_site", arguments: JSON.stringify({ url: "https://isoligne.example" }) } }] }, jetons: 1, modele: "faux" };
    },
  };

  beforeAll(async () => {
    brancherReveil(async () => {});
    brancherLLM(fauxLLM);
    remplacerOutil("lire_site", async (a) => ({ texte: "Socle 590 € HT par mois", sources: [{ url: String(a.url), texte: "Socle 590 € HT par mois" }] }));
    b = await creerBaseTest();
    brancherConnexions({ proprietaire: () => b.sql, agent: (d, fn) => b.commeAgent(d, fn) });
    brancherConnexionDirecteur(() => b.sql);
    await synchroniserCatalogue(b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    // Stratégie validée : un canal « contenu » (Copywriter seul) — la prospection directe appellerait aussi le Lead Generation Expert.
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "Contenu d'abord", positionnement: "p", propositions_valeur: [], segments_prioritaires: [],
                  canaux_retenus: [{ canal: "Contenu : baromètres sectoriels", budget_mensuel_eur: 500, indicateur: "rendez-vous", objectif_mensuel: 3 }] } as never)}, 50000)`;
  }, 120_000);
  afterAll(async () => { brancherLLM(null); await b?.fermer(); });

  it("le directeur recrute selon les canaux ; le Copywriter rédige ; un chiffre inventé est renvoyé ; le contenu arrive à valider", async () => {
    await signaler(dep, "strategie_validee", {}, b.sql);
    await traiter("w", b.sql); // tour : recrutement
    const missions = await b.sql`select id, cle, contexte->>'agent_slug' as agent from mkt.missions where departement_id = ${dep} and type = 'agent' order by agent`;
    expect(missions.map((m) => m.agent)).toEqual(["copywriter", "editorial-manager"]);
    expect(missions[0].cle).toBe("equipe-copywriter-v1");
    await traiter("w", b.sql, missions[0].id);
    const l = await b.sql`select version, controles from mkt.livrables l join mkt.missions m on m.id = l.mission_id where m.cle = 'equipe-copywriter-v1' order by version`;
    expect(l[0].controles.problemes.join(" ")).toMatch(/37/);
    expect(l.at(-1)!.controles.ok).toBe(true);
    const [c] = await b.sql`select id, statut, texte from mkt.contenus where departement_id = ${dep}`;
    expect(c.statut).toBe("a_valider");
    expect(c.texte).not.toMatch(/37/);
    await deciderContenu({ id: admin }, c.id, "valide", "", b.sql);
    expect((await b.sql`select statut from mkt.contenus where id = ${c.id}`)[0].statut).toBe("valide");
    // Recrutement idempotent : un nouveau tour ne recrute pas une seconde fois.
    await signaler(dep, "message_proprietaire", {}, b.sql);
    await traiter("w", b.sql);
    expect((await b.sql`select count(*)::int as n from mkt.missions where departement_id = ${dep} and type = 'agent'`)[0].n).toBe(2);
  });

  it("un plan qui n'aboutit pas est relancé une fois, puis signalé au propriétaire comme non abouti", async () => {
    const echouer = (cle: string) => b.sql`update mkt.missions set statut = 'succeeded', resultat = ${b.sql.json({ accepte: false } as never)} where departement_id = ${dep} and cle = ${cle}`;
    const cles = async () => (await b.sql`select cle from mkt.missions where departement_id = ${dep} and cle like 'equipe-editorial-manager-v1%' order by cree_le`).map((x) => x.cle);
    await echouer("equipe-editorial-manager-v1");
    await signaler(dep, "mission_terminee", {}, b.sql);
    await traiter("w", b.sql);
    expect(await cles()).toEqual(["equipe-editorial-manager-v1", "equipe-editorial-manager-v1-essai2"]);
    let p = await parcours(b.sql, dep, "isoligne");
    expect(p.actions.map((a) => a.quoi).join(" ")).not.toMatch(/pas abouti/);
    await echouer("equipe-editorial-manager-v1-essai2");
    await signaler(dep, "mission_terminee", {}, b.sql);
    await traiter("w", b.sql);
    expect(await cles()).toHaveLength(2); // pas de troisième essai
    p = await parcours(b.sql, dep, "isoligne");
    expect(p.actions.find((a) => /pas abouti/.test(a.quoi))).toMatchObject({ quoi: "Un plan de l'équipe n'a pas abouti", facultatif: true });
    expect(p.etapes.find((e) => e.cle === "equipe")!.detail).toBe("1 plan livré, 1 non abouti");
  });

  it("le LinkedIn Ads Expert reçoit les ciblages mesurés par le stratège qui restent dans la cible", async () => {
    const [{ id: ms }] = await b.sql`insert into mkt.missions (departement_id, type, titre, contexte, statut, cree_par_type)
                                     values (${dep}, 'agent', 'Stratégie', ${b.sql.json({ agent_slug: "marketing-strategist" } as never)}, 'succeeded', 'systeme') returning id`;
    const mesure = (secteurs: string[], total: number) => b.sql`insert into mkt.mesures (departement_id, mission_id, type, statut, entree, resultat)
      values (${dep}, ${ms}, 'audience_linkedin', 'mesure', ${b.sql.json({ ciblage: { zones: ["France"], secteurs } } as never)}, ${b.sql.json({ total } as never)})`;
    await mesure(["Transport et logistique"], 950_000);
    await mesure(["Fret et transit"], 53_000);
    const r = await mesuresLinkedinDuStratege(b.sql, dep, 6478);
    expect(r.missions).toEqual([ms]);
    expect(r.texte).toMatch(/6478 entreprises, soit 129560 membres/);
    expect(r.texte).toMatch(/53000 membres : .*Fret et transit/);
    expect(r.texte).not.toMatch(/950000/);
  });
});
