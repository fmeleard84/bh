import { describe, expect, it } from "vitest";
import { MODELE_DEFAUT, modele, nettoyer, type Proposition, DEPARTEMENTS_FRANCE, tranchesEntre } from "../src/server/cibles";
import { versCode } from "../src/server/societe";
import { etat } from "../src/server/suivi";

const base: Proposition = {
  cible_existante: "", nom: " Agences de transit — Normandie ", description: "d", naf: ["52.29b", "5229B", "52.29A"], departements: ["76", "14", "2a", "99", "7"],
  effectif_min: "11", effectif_max: "XX", classes: [{ code: "Transit Maritime", definition: "organise le transport" }, { code: "vide", definition: " " }],
  indices_metier: ["Transit", "dédouan*", "ab"], constat_type: "", offre_entree: "", grille: [{ critere: "a", points: 30 }, { critere: "b", points: 0 }, { critere: " ", points: 10 }],
  sequence: {},
};

describe("proposition du conseiller", () => {
  it("garde les codes NAF et départements valides et dit ce qui est écarté", () => {
    const p = nettoyer(base);
    expect(p.naf).toEqual(["52.29B", "52.29A"]);
    expect(p.departements).toEqual(["76", "14", "2A", "07"]);
    expect(p.ecartes).toEqual(["code NAF 5229B", "département 99"]);
  });
  it("écarte les tranches inconnues, les classes vides, les critères sans points", () => {
    const p = nettoyer(base);
    expect([p.effectif_min, p.effectif_max]).toEqual(["11", ""]);
    expect(p.classes).toEqual([{ code: "transit_maritime", definition: "organise le transport" }]);
    expect(p.indices_metier).toEqual(["transit", "dédouan*"]);
    expect(p.grille).toEqual([{ critere: "a", points: 30 }]);
    expect(p.nom).toBe("Agences de transit — Normandie");
  });
});

describe("modèle de séquence", () => {
  it("complète une étape absente par le modèle par défaut", () => {
    const m = modele({ j0: { consigne: "x", exemple: "" } });
    expect(m.j0.consigne).toBe("x");
    expect(m.j14).toEqual(MODELE_DEFAUT.j14);
  });
});

describe("codes", () => {
  it("dérive un code sans accents ni espaces", () => {
    expect(versCode("Agences de transit — Sud-Est")).toBe("agences_de_transit_sud_est");
    expect(versCode("!!!")).toBe("cible");
  });
});

describe("état d'une prise de contact", () => {
  const r = { statut: "en_cours", a_valider: false, reponse: null, envoyes: 1 };
  it("lit l'état de la séquence", () => {
    expect(etat(r)).toBe("en_cours");
    expect(etat({ ...r, envoyes: 0 })).toBe("planifiee");
    expect(etat({ ...r, statut: "planifiee", a_valider: true, envoyes: 0 })).toBe("a_valider");
    expect(etat({ ...r, statut: "terminee" })).toBe("terminee");
  });
  it("une réponse prime, sauf un message d'absence", () => {
    expect(etat({ ...r, statut: "stoppee", reponse: "interesse" })).toBe("repondu");
    expect(etat({ ...r, statut: "stoppee", reponse: "absent" })).toBe("arretee");
  });
});

import { choisirNaf } from "../src/server/conseiller";

describe("codes NAF du conseiller", () => {
  it("garde un code qui concorde, retire un code réel sans rapport, remplace un code inexistant", () => {
    const r = choisirNaf([
      { code: "35.14Z", activite: "commerce d'électricité" },
      { code: "46.37Z", activite: "commerce de gros de boissons" },
      { code: "01.11Z", activite: "culture de la vigne" },
      { code: "66.19Z", activite: "courtage en assurance" },
      { code: "01.21Z", activite: "viticulture" },
    ]);
    // « viticulture » ne partage aucun mot avec « Culture de la vigne » : retiré et signalé, jamais remplacé à l'aveugle.
    expect(r.codes).toEqual(["35.14Z", "66.22Z"]);
    expect(r.notes.at(-1)).toBe("01.21Z retiré : son libellé officiel (« Culture de la vigne ») ne correspond pas à « viticulture »");
    expect(r.notes[0]).toContain("46.37Z retiré");
    expect(r.notes[0]).toContain("46.34Z");
  });
});

describe("toute la France et tranches d'effectif", () => {
  it("liste les 101 départements, Corse et outre-mer compris, sans « 20 »", () => {
    expect(DEPARTEMENTS_FRANCE).toHaveLength(101);
    expect(DEPARTEMENTS_FRANCE).toEqual(expect.arrayContaining(["01", "75", "69", "13", "2A", "2B", "95", "971", "976"]));
    expect(DEPARTEMENTS_FRANCE).not.toContain("20");
  });
  it("donne les tranches comprises entre deux bornes", () => {
    expect(tranchesEntre("22", "42")).toEqual(["22", "31", "32", "41", "42"]);
    expect(tranchesEntre("", "")).toEqual([]);
    expect(tranchesEntre("51", "")).toEqual(["51", "52", "53"]);
  });
});

describe("année de naissance lue dans le registre", () => {
  it("ne rend jamais NaN", async () => {
    const { annee } = await import("../src/server/flux/f1-sourcer");
    expect(annee("1970")).toBe(1970);
    expect(annee("1970-05")).toBe(1970);
    expect(annee("05/1970")).toBe(1970);
    expect(annee("N/A")).toBeNull();
    expect(annee(undefined)).toBeNull();
  });
});
