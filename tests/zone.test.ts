import { describe, expect, it } from "vitest";
import { departementsDeLaZone } from "../src/server/departements";
import { normaliser } from "../src/server/texte";

describe("zone nommée par le dirigeant", () => {
  const z = (t: string) => departementsDeLaZone(normaliser(t));
  it("donne les départements des régions nommées, outre-mer compris", () => {
    expect([...z("les commissionnaires en Normandie, PME de 10 à 50")!].sort()).toEqual(["14", "27", "50", "61", "76"]);
    expect([...z("Et les transitaires en Guadeloupe et en Martinique ?")!].sort()).toEqual(["971", "972"]);
  });
  it("garde un département cité en plus de la région, et ne contrôle rien sans région", () => {
    expect(z("Normandie et l'Eure-et-Loir")!.has("28")).toBe(true);
    expect(z("des PME de 10 à 50 salariés")).toBeNull();
    expect(z("export vers la Grande-Bretagne")).toBeNull();
  });
});
