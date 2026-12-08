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
  it("reconnaît les regroupements : Antilles, DOM, outre-mer, océan Indien", () => {
    expect([...z("les transitaires des Antilles et de Guyane, de 5 à 50 salariés")!].sort()).toEqual(["971", "972", "973"]);
    expect([...z("les commissionnaires des DOM")!].sort()).toEqual(["971", "972", "973", "974", "976"]);
    expect([...z("en outre-mer")!].sort()).toEqual(["971", "972", "973", "974", "976"]);
    expect([...z("dans l'océan Indien")!].sort()).toEqual(["974", "976"]);
  });
});

import { decideur } from "../src/server/flux/f1-sourcer";
describe("dirigeants du registre à qui écrire", () => {
  it("écarte commissaires aux comptes, liquidateurs et mandataires ; garde les dirigeants", () => {
    expect(["Commissaire aux comptes suppléant", "Commissaire aux comptes titulaire", "Liquidateur", "Administrateur judiciaire"].map(decideur)).toEqual([false, false, false, false]);
    expect(["Président de SAS", "Gérant", "Directeur Général", "Administrateur", null].map(decideur)).toEqual([true, true, true, true, true]);
  });
});

import { dirigeantDuSite } from "../src/server/flux/f3-extraire";
describe("personnes du site à qui écrire", () => {
  it("garde les dirigeants nommés sur le site, pas la communication ni les contrôleurs", () => {
    expect(["directeur de la publication, représentant légal", "Directeur Général", "Gérante", "Co-fondateur", "CEO"].map(dirigeantDuSite)).toEqual([true, true, true, true, true]);
    expect(["responsable de la communication", "Direction artistique", "Commissaire aux comptes", "Président du jury", null].map(dirigeantDuSite)).toEqual([false, false, false, true, false]);
  });
});
describe("personnes d'autres sociétés citées sur le site", () => {
  it("ne sont pas des contacts à viser", () => {
    expect(["Google Cloud CEO", "Directeur Général Adjoint chez autobiz", "Sr Vice President R&D", "Dirigeant Délégué à la protection des données / Data Protection Officer (DPO)"].map(dirigeantDuSite)).toEqual([false, false, false, false]);
  });
});

import { majorite } from "../src/server/flux/f5-scorer";
describe("note du prospect : majorité de trois lectures", () => {
  it("classe la plus citée, critère vrai s'il l'est deux fois sur trois", () => {
    const l = (classe: string, v: boolean[]) => ({ classe_activite: classe, criteres: v.map((x, i) => ({ vrai: x, faits: x ? [i + 1] : [] })), constats: [], raisons: [classe] });
    const m = majorite([l("transitaire", [true, true, false]), l("commissionnaire", [true, false, false]), l("commissionnaire", [true, true, true])]);
    expect(m.classe_activite).toBe("commissionnaire");
    expect(m.criteres.map((c) => c.vrai)).toEqual([true, true, false]);
    expect(m.raisons).toEqual(["commissionnaire"]);
  });
});

import { lireResultats, nomComparable } from "../src/server/sources/oea";
describe("base européenne des OEA", () => {
  it("lit le tableau de résultats et compare les noms sans forme juridique", () => {
    const html = `<table><tr class="ecl-table__row"><th>Holder</th></tr><tr class="ecl-table__row">
      <td class="ecl-table__cell cert_date" >TTOM</td><td>France</td><td><a href="x">FR750681</a></td>
      <td>AEOF - Application or authorisation for the status of Authorised Economic Operator — Customs simplifications/Security and safety</td>
      <td class="ecl-table__cell">21/05/2012</td></tr></table>`;
    expect(lireResultats(html)).toEqual([{ titulaire: "TTOM", autorite: "FR750681", type: "AEOF", date: "21/05/2012" }]);
    expect(nomComparable("TTOM SAS")).toBe(nomComparable("Société TTOM"));
    expect(nomComparable("Transports Chenue")).not.toBe(nomComparable("Chenue"));
  });
});

import { deMarque } from "../src/server/flux/f6-sequencer";
describe("présentation de l'expéditeur", () => {
  it("élide devant une voyelle", () => {
    expect([deMarque("Isoligne"), deMarque("Velosiq"), deMarque("Hexa")]).toEqual(["d'Isoligne", "de Velosiq", "d'Hexa"]);
  });
});
