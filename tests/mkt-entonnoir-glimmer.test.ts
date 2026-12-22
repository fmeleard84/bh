import { describe, expect, it } from "vitest";
import { calculerEntonnoir, controlerStrategie, reperesEntonnoir, tauxJustifie, sansDoublons, tauxSansRelevement, type DonneesStrategie } from "../src/server/mkt/strategie";
import type { Livrable } from "../src/server/mkt/controles";

// Mesures de la nuit du 2026-12-22 (Muse Glimmer, corps fictifs Cuvalis) : entonnoir sur deux ans ou au-delà du marché, canaux répétés après recopie d'un JSON mal refermé.
const donnees = (e: Partial<DonneesStrategie["entonnoir"]> = {}, o: Partial<DonneesStrategie> = {}): DonneesStrategie => ({
  segments_prioritaires: [], positionnement: "p", propositions_valeur: [],
  canaux_retenus: [{ canal: "Prospection directe", pourquoi: "comptes nommables", moyens: ["prospection_directe"], budget_mensuel_eur: 0, indicateur: "démos tenues", objectif_mensuel: 12 }],
  canaux_ecartes: [{ canal: "Google Ads", pourquoi: "60 recherches par mois" }],
  entonnoir: { objectif_clients: 30, echeance: "2027-12-31", taux_contact_demo: 0.2, taux_demo_client: 0.25, cout_par_contact_eur: 0,
    demos_par_semaine_max: 4, taille_marche_cible: 612, bases: ["Hypothèse : 20 % des contacts donnent une démo."], ...e },
  budget_mensuel_total_eur: 0, faisabilite: { atteignable: true, explication: "" }, plan_tests: [], planning: [], risques: [], ...o,
});
const livrable = (d: DonneesStrategie): Livrable => ({ resume: "r", affirmations: [], donnees: d as unknown as Livrable["donnees"] } as unknown as Livrable);
const maintenant = new Date("2026-12-22T12:00:00Z");

describe("entonnoir : clients actuels, doublons, taux relevés, repères", () => {
  it("les clients actuels ne sont plus à démarcher : 600 contacts pour 570 comptes restants", () => {
    const k = calculerEntonnoir(donnees({ clients_actuels: 42 }), maintenant);
    expect(k.contacts_necessaires).toBe(600);
    expect(k.atteignable).toBe(false);
    expect(k.raisons.join(" ")).toMatch(/570 comptes restant à démarcher \(612 au marché moins 42 clients actuels\)/);
    // Sans le champ (stratégies déjà enregistrées) : calcul inchangé.
    expect(calculerEntonnoir(donnees(), maintenant).raisons.join(" ")).toMatch(/marché de 612/);
    // Un nombre absurde (plus de clients que le marché) est ignoré.
    expect(calculerEntonnoir(donnees({ clients_actuels: 5000 }), maintenant).raisons.join(" ")).toMatch(/marché de 612/);
  });
  it("retire les canaux répétés, garde le premier", () => {
    const d = donnees({}, {
      canaux_retenus: [donnees().canaux_retenus[0], { ...donnees().canaux_retenus[0], canal: "prospection  directe " }],
      canaux_ecartes: [{ canal: "Google Ads", pourquoi: "a" }, { canal: "Google Ads", pourquoi: "b" }, { canal: "LinkedIn Ads", pourquoi: "c" }],
    });
    const r = sansDoublons(livrable(d));
    const x = r.livrable.donnees as unknown as DonneesStrategie;
    expect(x.canaux_retenus).toHaveLength(1);
    expect(x.canaux_ecartes.map((c) => c.pourquoi)).toEqual(["a", "c"]);
    expect(r.rectification).toMatch(/Canal répété retiré/);
    expect(sansDoublons(livrable(donnees())).rectification).toBeNull();
  });
  it("un taux relevé sans chiffre réel reprend la valeur précédente", () => {
    const avant = livrable(donnees());
    const apres = livrable(donnees({ taux_contact_demo: 0.25, bases: ["Hypothèse : 25 % des contacts donnent une démo."] }));
    const r = tauxSansRelevement(apres, avant);
    expect((r.livrable.donnees as unknown as DonneesStrategie).entonnoir.taux_contact_demo).toBe(0.2);
    expect(r.rectification).toMatch(/contact → démo 25 % ramené à 20 %/);
    // Justifié par une base nouvelle qui cite le propriétaire : gardé.
    const justifie = livrable(donnees({ taux_contact_demo: 0.25, bases: ["Taux réel donné par le propriétaire : 25 % sur ses 42 clients."] }));
    expect(tauxSansRelevement(justifie, avant).rectification).toBeNull();
    // Baisse ou première version : rien à faire.
    expect(tauxSansRelevement(livrable(donnees({ taux_contact_demo: 0.1 })), avant).rectification).toBeNull();
    expect(tauxSansRelevement(apres, undefined).rectification).toBeNull();
  });
  it("donne au stratège la date, les comptages et les règles", () => {
    const t = reperesEntonnoir([{ type: "comptage_entreprises", statut: "mesure", entree: { naf: ["11.02B"], etat: "actives" }, resultat: { total: 612 } },
      { type: "volumes_google", statut: "mesure", entree: {}, resultat: {} }], maintenant);
    expect(t).toMatch(/nous sommes le 2026-12-22/);
    expect(t).toMatch(/612 entreprises \(naf : 11\.02B ; etat : actives\)/);
    expect(t).toMatch(/taille_marche_cible − clients_actuels/);
    expect(t).toMatch(/ne relève pas les taux/);
    expect(reperesEntonnoir([], maintenant)).toMatch(/aucun comptage/);
  });
  it("un taux élevé n'est justifié que par une base sur ce taux, chiffre réel à l'appui", () => {
    // Recette du 2026-12-22 : « propriétaire » ailleurs dans les bases laissait passer 50 %.
    const bases = ["Objectif 30 clients, 4 démos par semaine : profil propriétaire.", "Taux contact vers démo de 50 % : hypothèse de travail, à tester, non sourcée."];
    expect(tauxJustifie(bases)).toBe(false);
    expect(controlerStrategie(livrable(donnees({ taux_contact_demo: 0.5, bases })), null).problemes.join(" ")).toMatch(/50 % des contacts deviendraient des démos/);
    expect(tauxJustifie(["Taux contact → démo réel du propriétaire : 30 % sur ses 42 derniers rendez-vous."])).toBe(true);
    expect(reperesEntonnoir([], maintenant)).toMatch(/2 à 10 % en prospection B2B ; au-delà de 25 %/);
  });
});
