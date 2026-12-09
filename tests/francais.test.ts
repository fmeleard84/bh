import { describe, it, expect } from "vitest";
import { motsSuspects, suspectsJson, motsDe } from "../src/server/francais";

describe("contrôle du français (brief commun Qwen, point 6)", () => {
  it("relève les mots anglais et déformés", () => {
    expect(motsSuspects("C'est interesting de voir votre offre.")).toEqual(["interesting"]);
    expect(motsSuspects("Sometimes it's mieux d'attendre.")).toEqual(["Sometimes"]);
    expect(motsSuspects("Nous visons ONLY les clients paying.")).toEqual(["ONLY", "paying"]);
    expect(motsSuspects("Vous laaise le choix.")).toEqual(["laaise"]);
    expect(motsSuspects("Voici 新しい texte.")[0]).toMatch(/chinois/);
  });
  it("laisse passer noms propres, sigles, anglicismes du métier et mots de la demande", () => {
    expect(motsSuspects("Bonjour, Isoligne aide DeltaPro à suivre ses leads et emails sur LinkedIn aujourd'hui (SIREN, CRM).")).toEqual([]);
    expect(motsSuspects("Votre offre Task Force couvre le onboarding.", motsDe("offre « Task Force »", "onboarding"))).toEqual([]);
    expect(motsSuspects("Voir https://exemple.fr/page et contact@exemple.fr, réf. strategie-v1-1.")).toEqual([]);
  });
  it("ne lit que les textes libres d'un JSON (pas les codes ni les énumérations)", () => {
    expect(suspectsJson({ classe: "saas_b2b", decision: "accepter", texte: "Un texte vraiment interesting." })).toEqual(["interesting"]);
  });
}, 30_000);

describe("garde-fous de la relecture (ligne directrice Qwen)", async () => {
  const { relectureSure, phrases, filtrerMotAMot } = await import("../src/server/ia");
  const permis = motsDe("Signataire : Vincent Charulié. commissionnaire en douane");
  it("refuse une relecture qui abîme le texte", () => {
    expect(relectureSure("Je suis Vincent Charulié, de la société.", "Je suis Vincent Charlier, de la société.", permis)).toBe(false);
    expect(relectureSure("entreprises de transitaire, commissionnaire en douane", "entreprises de transit, de commission en douane", permis)).toBe(false);
    expect(relectureSure("les assistants IA comblent ces lacunes", "les assistants IA comblient ces lacunes", permis)).toBe(false);
    expect(relectureSure("Et si c'était le bon moment ?", "Et si ce n'était pas le bon moment ?", permis)).toBe(false);
    expect(relectureSure("la CHR est visée cette année", "la restauration est visée cette année", permis)).toBe(false);
    expect(relectureSure("nous visons 15 clients cette année", "nous visons 16 clients cette année", permis)).toBe(false);
  });
  it("accepte une vraie correction", () => {
    expect(relectureSure("Je écris au nom de l'équipe.", "J'écris au nom de l'équipe.", permis)).toBe(true);
    expect(relectureSure("c'est un maquite important pour vous", "c'est un maillage important pour vous", permis)).toBe(true);
    expect(relectureSure("nous auditions ce site demain", "nous auditons ce site demain", permis)).toBe(true);
  });
  it("filtre mot à mot : garde les mots suspects corrigés, les accents et les petits mots d'accord", () => {
    const f = (a: string, b: string) => filtrerMotAMot(a, b, permis).texte;
    expect(f("C'est un maquee impressionnant.", "C'est un maillage impressionnant.")).toBe("C'est un maillage impressionnant.");
    expect(f("faible bruit dans les inbox de vos clients.", "faible bruit dans les boîtes de réception de vos clients.")).toBe("faible bruit dans les boîtes de réception de vos clients.");
    expect(f("vous exploitez des entrepots et expediez vite.", "vous exploitez des entrepôts et expédiez vite.")).toBe("vous exploitez des entrepôts et expédiez vite.");
    expect(f("Il vientExactly de partir.", "Il vient exactement de partir.")).toBe("Il vient exactement de partir.");
    expect(f("Je écris au nom de l'équipe.", "J'écris au nom de l'équipe.")).toBe("J'écris au nom de l'équipe.");
  });
  it("filtre mot à mot : remet l'original partout ailleurs", () => {
    const f = (a: string, b: string) => filtrerMotAMot(a, b, permis).texte;
    // Le mot suspect est corrigé, le nom propre et le terme du métier réécrits sont remis.
    expect(f("Vincent Charulié, commissionnaire en douane, est interesting.", "Vincent Charlier, commission en douane, est intéressant.")).toBe("Vincent Charulié, commissionnaire en douane, est intéressant.");
    expect(f("Et si c'était le bon moment interesting ?", "Et si ce n'était pas le bon moment intéressant ?")).toBe("Et si c'était le bon moment intéressant ?");
    expect(f("les assistants IA comblent ces shortcomings.", "les assistants IA comblient ces lacunes.")).toBe("les assistants IA comblent ces lacunes.");
    expect(f("la CHR et la société REVES sont visées.", "la restauration et la société RÊVES sont visées.")).toBe("la CHR et la société REVES sont visées.");
    expect(f("C'est une bonne signe.", "C'est un bon signe.")).toBe("C'est une bonne signe.");
    expect(f("cold email envoyé.", "E-mail de prospection envoyé.")).toBe("e-mail de prospection envoyé.");
    expect(f("Nous visons 15 clients ONLY.", "Nous visons 16 clients seulement.")).toBe("Nous visons 15 clients seulement.");
    expect(f("Un texte, sans faute ONLY.", "Un texte sans faute uniquement !")).toBe("Un texte, sans faute uniquement.");
    expect(f("Taux de réponse LinkedIn cold : 15 %.", "Taux de réponse LinkedIn : 15 %.")).toBe("Taux de réponse LinkedIn cold : 15 %.");
  });
  it("découpe en phrases sans rien perdre", () => {
    const t = "Bonjour. Ça va ? Oui !\nFin… suite";
    expect(phrases(t).join("")).toBe(t);
    expect(phrases(t).length).toBe(5);
  });
}, 30_000);

import { appliquer, type Constat } from "../src/server/grammaire";
describe("grammaire : corrections sûres de LanguageTool", () => {
  const c = (regle: string, categorie: string, texte: string, fautif: string, remplacements: string[]): Constat =>
    ({ regle, categorie, debut: texte.indexOf(fautif), longueur: fautif.length, remplacements, message: "" });
  it("élision, subjonctif, accord du déterminant ; règles non sûres ignorées", () => {
    const t = "Je écris pour une échange. Je vous écrive à propos de Isoligne. Velosiq est utile.";
    const r = appliquer(t, [
      c("ELISION", "CAT_ELISION", t, "Je écris", ["J'écris"]),
      c("D_N", "AGREEMENT", t, "une échange", ["un échange", "des échanges"]),
      c("V_SUB_V_IND", "CAT_GRAMMAIRE", t, "écrive", ["écris", "écrit"]),
      c("FR_SPELLING_RULE", "TYPOS", t, "Velosiq", ["Vélos"]),
    ]);
    expect(r.texte).toBe("J'écris pour un échange. Je vous écris à propos de Isoligne. Velosiq est utile.");
    expect(r.corrections.map((x) => x.regle)).toEqual(["ELISION", "D_N", "V_SUB_V_IND"]);
  });
  it("n'accorde jamais un pluriel vers un singulier", () => {
    const t = "des échange utiles";
    expect(appliquer(t, [c("D_N", "AGREEMENT", t, "des échange", ["des échanges", "un échange"])]).texte).toBe(t);
  });
});

import { eliderNomsPropres } from "../src/server/grammaire";
describe("élision devant un nom propre", () => {
  it("de Isoligne → d'Isoligne, que Orange → qu'Orange ; rien devant une consonne ni dans un mot", () => {
    expect(eliderNomsPropres("Francis, de Isoligne, plus rapide que Orange. Jamil, de Velosiq. Le monde Entier.").texte)
      .toBe("Francis, d'Isoligne, plus rapide qu'Orange. Jamil, de Velosiq. Le monde Entier.");
    expect(eliderNomsPropres("la mode Ete").texte).toBe("la mode Ete");
  });
});
describe("expressions figées", () => {
  it("chiffre d'affaire → chiffre d'affaires", () => {
    expect(eliderNomsPropres("Chiffre d'affaire et objectifs ; notre chiffre d’affaire.").texte).toBe("Chiffre d'affaires et objectifs ; notre chiffre d'affaires.");
  });
});
