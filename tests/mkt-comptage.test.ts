import { describe, expect, it, vi } from "vitest";

const volume = vi.hoisted(() => vi.fn(async (_p: { departements: string[] }) => 6341 as number | null));
vi.mock("../src/server/conseiller", async (origine) => ({ ...(await origine<object>()), volume }));

import { outil } from "../src/server/mkt/outils";
import { controlerValidationCanaux, type MesureEnregistree } from "../src/server/mkt/controles-mesures";
import { calculerEntonnoir, type DonneesStrategie } from "../src/server/mkt/strategie";

const compter = (departements: string[]) => outil("compter_entreprises")!.executer({ naf: ["52.29B"], departements, effectif_min: "", effectif_max: "" });
const comptage = (total: number): MesureEnregistree => ({ type: "comptage_entreprises", statut: "mesure", entree: {}, resultat: { total } });
const audience = (total: number): MesureEnregistree => ({ type: "audience_linkedin", statut: "mesure", entree: {}, resultat: { statut: "mesure", total } });
const marche = (n: number) => ({ canaux_retenus: [], entonnoir: { taille_marche_cible: n }, diagnostic_achat: { nombre_comptes: n } });

describe("comptage des entreprises", () => {
  it("un département vide ou « France » vaut toute la France", async () => {
    for (const liste of [[""], ["France"], []]) {
      const r = await compter(liste);
      expect(volume.mock.lastCall![0].departements).toEqual([]);
      expect(r.texte).toContain("toute la France");
      expect(r.mesure).toMatchObject({ type: "comptage_entreprises", statut: "mesure", resultat: { total: 6341 } });
    }
  });
  it("garde les vrais départements", async () => {
    await compter(["971", "2A"]);
    expect(volume.mock.lastCall![0].departements).toEqual(["971", "2A"]);
  });
  it("comptage impossible : gardé comme erreur", async () => {
    volume.mockResolvedValueOnce(null);
    expect((await compter(["971"])).mesure?.statut).toBe("erreur");
  });
});

describe("le marché se compte en entreprises", () => {
  it("une audience LinkedIn prise pour le marché : refusée, même sans comptage", () => {
    expect(controlerValidationCanaux(marche(580000), [audience(580000)]).join(" ")).toMatch(/taille_marche_cible = 580000 .*ENTREPRISES/);
  });
  it("au-delà du registre : refusé ; dans le registre : accepté", () => {
    expect(controlerValidationCanaux(marche(10000), [comptage(48), comptage(6341)]).join(" ")).toMatch(/au-delà des 6389 entreprises/);
    expect(controlerValidationCanaux(marche(6389), [comptage(48), comptage(6341)])).toEqual([]);
  });
  it("sans comptage ni grande audience (hors registre français) : rien à contrôler", () => {
    expect(controlerValidationCanaux(marche(250), [audience(300)])).toEqual([]);
    expect(controlerValidationCanaux(marche(1000000), [])).toEqual([]);
  });
});

describe("entonnoir : rendez-vous des régies", () => {
  const strategie = (pertinent: boolean) => ({
    budget_mensuel_total_eur: 500,
    entonnoir: { echeance: "2026-12-31", objectif_clients: 2, taux_demo_client: 0.25, taux_contact_demo: 0.5, taille_marche_cible: 2000, cout_par_contact_eur: 0, demos_par_semaine_max: 3, bases: [] },
    canaux_retenus: [
      { canal: "Prospection", moyens: ["prospection_directe"], indicateur: "Nombre de rendez-vous", objectif_mensuel: 2, budget_mensuel_eur: 0, pourquoi: "" },
      { canal: "LinkedIn Ads", moyens: ["linkedin_ads"], indicateur: "Nombre de leads", objectif_mensuel: 6, budget_mensuel_eur: 500, pourquoi: "" },
    ],
    validation_canaux_payants: [{ moyen: "linkedin_ads", mesure: "", demande_mesuree: 2000, pertinent, suffit_objectif: false, verdict: "", resultats_attendus_mois: { leads: 6, rendez_vous: 3, cout_par_lead_eur: 84 } }],
  }) as unknown as DonneesStrategie;
  const quand = new Date("2026-11-05T12:00:00Z");
  it("une régie suivie en leads apporte ses rendez-vous mesurés", () => {
    expect(calculerEntonnoir(strategie(true), quand).demos_prevues).toBe(9);
  });
  it("pas ceux d'une régie jugée non pertinente", () => {
    expect(calculerEntonnoir(strategie(false), quand).demos_prevues).toBe(3);
  });
});
