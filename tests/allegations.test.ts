import { describe, expect, it } from "vitest";
import { defautsAllegations } from "../src/server/flux/allegations";
import { controler } from "../src/server/flux/gabarit";

describe("allégations interdites dans les messages et les annonces", () => {
  it("un prix d'abonnement sans sa période est refusé", () => {
    expect(defautsAllegations("Nous proposons un Palier Constat à 350 € HT pour diagnostiquer vos réponses.").join()).toMatch(/prix sans sa période \(350 € HT\)/);
    expect(defautsAllegations("Pour seulement 350 € HT, notre offre analyse votre présence.")).toHaveLength(1);
  });
  it("un prix avec sa période passe, quelle que soit l'écriture", () => {
    for (const t of ["Le Constat coûte 350 € HT / mois, sans engagement.", "350 € HT par mois", "350 €/mois", "un abonnement mensuel de 350 € HT", "le Complet (890 € HT par mois)", "un audit à 1 200 € HT, payé une fois"]) {
      expect(defautsAllegations(t), t).toEqual([]);
    }
  });
  it("une garantie de résultat est refusée, pas son absence", () => {
    expect(defautsAllegations("Isoligne garantit que les assistants IA transmettent vos vrais chiffres.").join()).toMatch(/promesse de résultat/);
    expect(defautsAllegations("Nous vous garantissons des réponses exactes.")).toHaveLength(1);
    expect(defautsAllegations("Sans engagement et sans garantie de classement.")).toEqual([]);
    expect(defautsAllegations("Un test gratuit en deux minutes.")).toEqual([]);
    expect(defautsAllegations("Vérifiez ce que les assistants disent de vos garanties de mutuelle.")).toEqual([]);
    expect(defautsAllegations("Résultat garanti en 30 jours.")).toHaveLength(1);
  });
  it("le contrôle des séquences de prospection l'applique", () => {
    const c = controler("j7", { objet: "diagnostic de vos réponses", corps: "Bonjour Olivier,\n\nNous proposons un Palier Constat à 350 € HT pour diagnostiquer vos réponses. Est-ce un sujet chez vous ?" }, { prenom: "Olivier", constats: [], autres: "Palier Constat (350 € HT)" });
    expect(c.ok).toBe(false);
    expect(c.defauts.join()).toMatch(/prix sans sa période/);
  });
});
