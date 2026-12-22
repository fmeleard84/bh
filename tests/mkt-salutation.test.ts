import { describe, expect, it } from "vitest";
import { SANS_SALUTATION, SCHEMA, noteAvecSalutation } from "../src/server/flux/f6-sequencer";

// Mesure de la nuit du 2026-12-22 (Muse Glimmer) : « Bonjour Jean » dans 5 notes LinkedIn sur 5 malgré la consigne.
describe("salutation écrite par le code", () => {
  const motif = new RegExp(SANS_SALUTATION);
  it("le schéma refuse une salutation en tête des emails et de la note, pas une phrase ordinaire", () => {
    for (const t of ["Bonjour Jean, j'ai vu", "  bonjour,", "Chère Anne", "Madame,", "À l'attention de M. Dupont :", "Hello Jean"]) expect(motif.test(t), t).toBe(false);
    for (const t of ["Claire, Cuvalis. J'ai vu vos 64 cuves.", "Cherchez-vous un suivi des cuves ?", "Je reviens vers vous"]) expect(motif.test(t), t).toBe(true);
    expect((SCHEMA.properties.linkedin_note as { pattern?: string }).pattern).toBe(SANS_SALUTATION);
    expect((SCHEMA.properties.j0 as { properties: { corps: { pattern?: string } } }).properties.corps.pattern).toBe(SANS_SALUTATION);
  });
  it("la note LinkedIn reçoit une seule salutation, avec le prénom quand on l'a", () => {
    expect(noteAvecSalutation("Bonjour Jean, Claire de Cuvalis. J'ai vu vos 64 cuves.", "Jean")).toBe("Bonjour Jean,\nClaire de Cuvalis. J'ai vu vos 64 cuves.");
    expect(noteAvecSalutation("Claire de Cuvalis.", null)).toBe("Bonjour,\nClaire de Cuvalis.");
  });
});
