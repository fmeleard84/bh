import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { champsProfil, composerReponses, questionsOuvertes, questionsRepondues } from "../src/server/mkt/a-faire";

describe("à vous : réponses structurées", () => {
  it("le message de réponses cite chaque question et ne garde que ce qui est rempli", () => {
    const m = composerReponses({
      questions: [{ texte: "Quel budget ?", reponse: "500 € par mois" }, { texte: "Quelle marge ?", reponse: "" }, { texte: "Quel objectif ?", reponse: "Je ne sais pas." }],
      complements: [{ champ: "Marge", texte: "" }, { champ: "Votre réseau", texte: "Agents du Sud-Est" }],
      hypotheses: [{ texte: "700 coopératives", verdict: "faux", correction: "plutôt 600" }, { texte: "Audience restreinte", verdict: "juste", correction: "" }],
    });
    expect(m).toBe("Mes réponses :\n- « Quel budget ? » → 500 € par mois\n- « Quel objectif ? » → Je ne sais pas.\n- Profil, Votre réseau : Agents du Sud-Est\n- Hypothèse fausse : 700 coopératives Correction : plutôt 600\n- Hypothèse confirmée : Audience restreinte");
    expect(questionsRepondues(m)).toEqual(["Quel budget ?", "Quel objectif ?"]);
    expect(questionsRepondues("« Quel budget ? » → 500")).toEqual([]); // message libre : pas de réponses structurées
  });
  it("un champ du profil est connu, partiel ou inconnu", () => {
    const c = Object.fromEntries(champsProfil({ offre: ["Studio IA (taux non publié)"], cycle_vente: { texte: "Démo de 30 min. Cycle type inconnu." }, clients_actuels: { texte: "Inconnu. Aucun lead." }, budget: { texte: "Non communiqué" } }).map((x) => [x.cle, x.etat]));
    expect([c.offre, c.cycle_vente, c.clients_actuels, c.budget, c.marge]).toEqual(["connu", "partiel", "manquant", "manquant", "manquant"]);
  });
});

describe.skipIf(!ADMIN_URL)("à vous : questions ouvertes", () => {
  let b: BaseTest;
  let dep = "";
  beforeAll(async () => {
    b = await creerBaseTest();
    await synchroniserCatalogue(b.sql);
    const [{ id }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id }, { societe: { code: "isoligne" } }, b.sql);
  });
  afterAll(async () => { await b?.fermer(); });
  const dire = async (auteur: string, contenu: string, s: number) =>
    b.sql`insert into mkt.messages (departement_id, auteur, contenu, cree_le) values (${dep}, ${auteur}, ${contenu}, now() + ${`${s} seconds`}::interval)`;
  const ouvertes = async () => (await questionsOuvertes(b.sql, dep)).map((q) => q.texte);

  it("les questions s'additionnent tant que le propriétaire n'a rien dit", async () => {
    await dire("directeur", "Bonjour.\n\n1. Quel budget ?\n2. Quelle marge ?", 1);
    await dire("directeur", "L'étude est finie.\n\nTerminé :\n- « Étude » : terminé.\n\n1. [fait] Quel objectif ?", 2);
    expect(await ouvertes()).toEqual(["Quel budget ?", "Quelle marge ?", "[fait] Quel objectif ?"]);
  });
  it("une réponse partielle ne clôt que les questions répondues, marqueurs compris", async () => {
    await dire("proprietaire", composerReponses({ questions: [{ texte: "Quel budget ?", reponse: "500 €" }, { texte: "Quel objectif ?", reponse: "Je ne sais pas." }, { texte: "Quelle marge ?", reponse: "" }], complements: [], hypotheses: [] }), 3);
    expect(await ouvertes()).toEqual(["Quelle marge ?"]);
  });
  it("un message libre répond à tout ce qui précède", async () => {
    await dire("proprietaire", "Notre marge est de 40 %.", 4);
    expect(await ouvertes()).toEqual([]);
  });
});
