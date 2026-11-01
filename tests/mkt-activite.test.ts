import { describe, expect, it } from "vitest";
import { decrire, phaseDe } from "../src/server/mkt/activite";

describe("activité en direct", () => {
  it("traduit la dernière étape en action lisible", () => {
    expect(decrire("outil:1:0", "lire_page", { url: "https://www.isoligne.com/tarifs/" })).toBe("a lu isoligne.com/tarifs");
    expect(decrire("outil:0:0", "recherche_web", { requete: "outils GEO" })).toBe("a cherché « outils GEO »");
    expect(decrire("redaction:1:constats", "rédaction · constats", null)).toBe("a rédigé ses constats");
    expect(decrire("verification:1:0", "lire_page", { url: "https://a.fr/x" })).toBe("vérifie une source : a.fr/x");
  });
  it("situe la mission dans ses étapes", () => {
    expect(phaseDe("running", null, 0)).toBe("cadrage");
    expect(phaseDe("running", "cadrage", 0)).toBe("cadrage");
    expect(phaseDe("running", "validation-cadrage", 0)).toBe("enquete");
    expect(phaseDe("running", "outil:3:1", 0)).toBe("enquete");
    expect(phaseDe("running", "redaction:1:constats", 0)).toBe("redaction");
    expect(phaseDe("running", "redaction:1:donnees", 1)).toBe("revue");
    expect(phaseDe("succeeded", "revue:1", 1)).toBe("terminee");
    expect(phaseDe("blocked", "outil:0:0", 0)).toBe("bloquee");
  });
});
