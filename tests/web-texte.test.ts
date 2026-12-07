import { describe, expect, it } from "vitest";
import { htmlVersTexte } from "../src/server/sources/web";

describe("texte d'une page", () => {
  it("décode toutes les entités HTML, pour que les citations du modèle soient retrouvées", () => {
    expect(htmlVersTexte("<p>Bouches-du-Rh&ocirc;ne &amp; Gard, 11 Rue &Eacute;lie, PR&Egrave;S DE 40, C&OElig;UR &laquo;bio&raquo; &#233;t&#xE9;</p>"))
      .toBe("Bouches-du-Rhône & Gard, 11 Rue Élie, PRÈS DE 40, CŒUR «bio» été");
    expect(htmlVersTexte("a &inconnu; b &amp;eacute;")).toBe("a &inconnu; b &eacute;");
  });
});
