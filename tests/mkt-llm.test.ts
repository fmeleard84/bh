import { describe, expect, it } from "vitest";
import { degenere, repetitif } from "../src/server/mkt/llm";
import { controler, normaliserUrl, rectifier, surSonSite, NON_VERIFIE } from "../src/server/mkt/controles";
import { fusionnerListes, semblables } from "../src/server/mkt/directeur";

describe("garde-fous de génération", () => {
  it("détecte une sortie qui part en espaces ou qui boucle", () => {
    expect(degenere('{"a": "b"' + " \n".repeat(200))).toBe("suite d'espaces");
    expect(degenere('{"a": "' + "la même phrase qui revient ".repeat(80))).toBe("répétition");
    expect(degenere('{"resume": "Une sortie normale, assez longue.", "affirmations": []}')).toBeNull();
    expect(repetitif("x".repeat(100))).toBe(false);
  });
});

describe("contrôles des livrables", () => {
  const base = { resume: "r", sections: [], donnees: {}, limites: [], questions_ouvertes: [], recommandations: [] };
  it("une citation doit être une page lue (adresse normalisée)", () => {
    expect(normaliserUrl("https://www.Exemple.fr/offre/")).toBe("exemple.fr/offre");
    const l = { ...base, affirmations: [
      { enonce: "a", statut: "fait" as const, sources: ["http://exemple.fr/offre"], confiance: 1 },
      { enonce: "b", statut: "fait" as const, sources: ["https://autre.fr/x"], confiance: 1 },
      { enonce: "c", statut: "hypothese" as const, sources: [], confiance: 0.5 },
    ] };
    const r = controler(l, ["https://www.exemple.fr/offre/"]);
    expect(r.ok).toBe(false);
    expect(r.problemes).toHaveLength(1);
    expect(r.problemes[0]).toMatch(/autre\.fr/);
    expect(r.stats).toMatchObject({ faits: 2, hypotheses: 1, citations_valides: 1 });
  });
  it("un concurrent n'est validé que si SON site a été lu (un comparatif tiers ne suffit pas)", () => {
    const l = { ...base, affirmations: Array(3).fill({ enonce: "x", statut: "inconnu", sources: [], confiance: 0 }),
      donnees: { concurrents: [{ nom: "Acme", site: "acme.fr", sources: ["https://comparatif.fr/acme-vs-x"] }] } };
    expect(controler(l, ["https://comparatif.fr/acme-vs-x"]).problemes[0]).toMatch(/Acme.*propre site/);
    expect(controler(l, ["https://www.acme.fr/tarifs"]).ok).toBe(true);
    expect(surSonSite("https://app.acme.fr", "https://acme.fr/prix")).toBe(true);
    expect(surSonSite("acme.fr", "https://acme-concurrent.fr")).toBe(false);
  });
});

describe("rectification transparente", () => {
  it("déclasse un fait non prouvé et marque un concurrent non vérifié, en le disant", () => {
    const l = { resume: "r", sections: [], limites: [], questions_ouvertes: [], recommandations: [],
      affirmations: [
        { enonce: "prouvé", statut: "fait" as const, sources: ["https://a.fr/x", "https://b.fr/y"], confiance: 0.9 },
        { enonce: "non prouvé", statut: "fait" as const, sources: ["https://c.fr/z"], confiance: 0.9 },
        { enonce: "h", statut: "hypothese" as const, sources: [], confiance: 0.5 },
      ],
      donnees: { concurrents: [{ nom: "Lu", site: "https://www.a.fr", sources: ["https://a.fr/x"], positionnement: "p" }, { nom: "Pas lu", site: "d.fr", sources: ["https://a.fr/x"], positionnement: "p" }] } };
    const r = rectifier(l, ["https://a.fr/x"]);
    expect(r.rectifications).toHaveLength(2);
    expect(r.livrable.affirmations[0]).toMatchObject({ statut: "fait", sources: ["https://a.fr/x"] });
    expect(r.livrable.affirmations[1].statut).toBe("hypothese");
    expect(r.livrable.affirmations[1].enonce).toMatch(/déclassé en hypothèse/);
    expect((r.livrable.donnees.concurrents as { positionnement: string }[])[1].positionnement.startsWith(NON_VERIFIE)).toBe(true);
    expect(controler(r.livrable, ["https://a.fr/x"]).ok).toBe(true);
  });
});

describe("questions du directeur", () => {
  it("reconnaît une question déjà posée, même reformulée", () => {
    expect(semblables("Quel budget marketing global pouvez-vous allouer pour atteindre cet objectif ?",
      "Quel est votre budget marketing global pour atteindre l'objectif de 5 clients ?")).toBe(true);
    expect(semblables("Quel budget marketing pouvez-vous allouer ?", "Ciblez-vous des PME ou des grands comptes ?")).toBe(false);
  });
});

describe("profil", () => {
  it("les listes s'enrichissent sans perdre ce qui était acquis", () => {
    const avant = ["Constat 350 € HT/mois", "Socle 590 € HT/mois", "Complet 890 € HT/mois"];
    expect(fusionnerListes(avant, ["Modèle SaaS par abonnement mensuel sans engagement"])).toEqual([...avant, "Modèle SaaS par abonnement mensuel sans engagement"]);
    expect(fusionnerListes(["France"], ["France"])).toEqual(["France"]);
  });
});

import { reparerJson } from "../src/server/mkt/llm";
import { SCHEMA_TOUR } from "../src/server/mkt/directeur";
describe("réparation d'une sortie coupée", () => {
  it("garde ce qui est complet, écarte l'élément inachevé, complète d'après le schéma", () => {
    const coupe = `{"message_proprietaire": "Je lance la stratégie.", "questions_au_proprietaire": [], "profil_maj": {"offre": ["Constat 350 €"], "budget": "500 €"},
      "missions": [{"cle": "strategie", "agent": "marketing-strategist", "titre": "Stratégie", "objectif": "o", "perimetre": "p", "questions_cles": ["q"], "criteres": [ "Plan d'action détaillé par canal", "Calcul de l'entonnoir"` + " \n".repeat(400);
    const r = reparerJson(coupe, SCHEMA_TOUR) as { message_proprietaire: string; profil_maj: { offre: string[]; segments: string[] }; missions: { cle: string; criteres: string[]; justification: string }[]; reponses_agents: unknown[] };
    expect(r.message_proprietaire).toBe("Je lance la stratégie.");
    expect(r.profil_maj.offre).toEqual(["Constat 350 €"]);
    expect(r.profil_maj.segments).toEqual([]);
    expect(r.reponses_agents).toEqual([]);
    expect(r.missions[0].cle).toBe("strategie");
    expect(r.missions[0].justification).toBe("");
  });
  it("renvoie null si rien n'est exploitable", () => {
    expect(reparerJson("   ", SCHEMA_TOUR)).toBeNull();
  });
});
