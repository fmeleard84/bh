import { describe, expect, it } from "vitest";
import { degenere, repetitif } from "../src/server/mkt/llm";
import { controler, normaliserUrl } from "../src/server/mkt/controles";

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
  it("un concurrent sans page lue est refusé", () => {
    const l = { ...base, affirmations: Array(3).fill({ enonce: "x", statut: "inconnu", sources: [], confiance: 0 }),
      donnees: { concurrents: [{ nom: "Acme", sources: ["https://acme.fr"] }] } };
    expect(controler(l, []).problemes[0]).toMatch(/Acme/);
  });
});
