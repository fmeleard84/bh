import { describe, expect, it } from "vitest";
import { pointsATrancher } from "@/server/mkt/arbitrages";
import { choixDe } from "@/server/mkt/a-faire";

const base = {
  entonnoir: { objectif_clients: 100, echeance: "2027-12-31", taux_contact_demo: 0.05, taux_demo_client: 0.25, cout_par_contact_eur: 0, demos_par_semaine_max: 5, taille_marche_cible: 10000, bases: [] },
  budget_mensuel_total_eur: 0,
  economie: { valeur_client_annuelle_eur: 1200, marge_pct: 25, cout_max_par_client_eur: 600, base: "" },
};
const profil = { valeur_client: { texte: "plusieurs milliers d'euros" }, budget: { texte: "Non communiqué." } };
const k = { atteignable: false, raisons: ["il faut 400 démos;"], demos_necessaires: 400, capacite_demos: 441, demos_prevues: 279 };

describe("points à trancher d'une stratégie", () => {
  it("valeur d'un client bloquante, budget inconnu, objectif hors de portée", () => {
    const p = pointsATrancher({ ...base, echecs: ["Coût maximal par client (600 €) au-delà de ce qu'un client rapporte en un an (300 € de marge)."] }, k, profil);
    expect(p.map((x) => x.id)).toEqual(["valeur_client", "budget", "objectif"]);
    expect(p[0].gravite).toBe("bloquant");
    expect(p[2].titre).toContain("31 déc. 2027");
    expect(p[2].actuel).toBe("il faut 400 démos, les canaux prévus en produisent 279");
    const s = p[2].saisie;
    expect(s.type === "choix" && s.options[0].libelle).toBe("Viser 69 clients (ce que les moyens permettent)");
    expect(p[2].explication).toBe("Il faut 400 démos.");
  });
  it("profil chiffré, objectif atteignable : rien à trancher", () => {
    expect(pointsATrancher(base, { ...k, atteignable: true }, { valeur_client: { texte: "3 000 € par an" }, budget: { texte: "800 € par mois" } })).toEqual([]);
  });
  it("un chiffre déjà demandé n'est pas redemandé", () => {
    const p = pointsATrancher(base, { ...k, atteignable: true }, profil, ["- Valeur d'un client : 3 000 € de chiffre d'affaires par an\n- Budget marketing : 800 € par mois au maximum."]);
    expect(p).toEqual([]);
  });
  it("autres contrôles et réserves du directeur", () => {
    const p = pointsATrancher({ ...base, echecs: ["Aucun canal retenu."], reserves_directeur: ["Budget non communiqué"] }, null, null);
    expect(p.map((x) => [x.id, x.gravite])).toEqual([["valeur_client", "a_trancher"], ["echec_0", "bloquant"], ["reserve_0", "a_trancher"]]);
  });
});

describe("réponses rapides d'une question", () => {
  it("options entre parenthèses", () => {
    expect(choixDe("Comment les avez-vous gagnés (bouche-à-oreille, réseau, salons, autre) ?")).toEqual({ choix: ["Bouche-à-oreille", "Réseau", "Salons", "Autre"], multiple: true });
  });
  it("question fermée : oui ou non, même avec une parenthèse", () => {
    expect(choixDe("Existe-t-il un abonnement pour accéder aux modules (Studio IA, Espace Pro) ? Si oui, quel montant ?").choix).toEqual(["Oui", "Non"]);
  });
  it("options après deux-points", () => {
    expect(choixDe("Qu'est-ce qui fait hésiter : la crainte de perdre ses clients, le prix, la méfiance envers le digital ?").choix).toEqual(["Crainte de perdre ses clients", "Prix", "Méfiance envers le digital"]);
  });
  it("question ouverte : pas de boutons", () => {
    expect(choixDe("Combien de domaines utilisent la plateforme ?").choix).toEqual([]);
  });
});
