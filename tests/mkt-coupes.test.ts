import { describe, expect, it } from "vitest";
import { coupePropre, sansCoupes } from "../src/server/mkt/llm";

describe("textes coupés par la longueur maximale", () => {
  it("revient au dernier mot, sans parenthèse ouverte", () => {
    const t = "Réseau du fondateur et recommandations (domaines, coopératives, unions régicales";
    expect(coupePropre(t, t.length)).toBe("Réseau du fondateur et recommandations");
  });
  it("revient à la dernière phrase complète", () => {
    const t = "Première phrase assez longue pour compter dans le texte. Deuxième phrase complète aussi, tout aussi longue que la première. Troisième (registre officiel : création";
    expect(coupePropre(t, t.length)).toBe("Première phrase assez longue pour compter dans le texte. Deuxième phrase complète aussi, tout aussi longue que la première.");
  });
  it("ne touche pas un texte sous la limite, suit le schéma", () => {
    expect(coupePropre("Court (NAF", 400)).toBe("Court (NAF");
    const schema = { type: "object", properties: { a: { type: "array", items: { type: "object", properties: { canal: { type: "string", maxLength: 12 } } } } } };
    expect(sansCoupes({ a: [{ canal: "Salons (vins" }] }, schema)).toEqual({ a: [{ canal: "Salons" }] });
  });
});
