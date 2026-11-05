/**
 * Ce qu'il faut savoir de la façon dont les clients achètent. Sans ces réponses, pas de stratégie :
 * le directeur les pose au propriétaire, qui peut répondre qu'il ne sait pas (la réponse est gardée).
 */
export const BLOQUANTS: [string, string][] = [
  ["clients_actuels", "les clients actuels et comment ils ont été gagnés"],
  ["reseau", "le réseau du propriétaire"],
  ["valeur_client", "la valeur d'un client"],
  ["marge", "la marge"],
  ["capacite_production", "ce que l'entreprise peut livrer par mois"],
  ["frein_achat", "ce qui fait hésiter un client (risque, responsabilité)"],
];

const texte = (x: unknown) => (typeof x === "object" && x && "texte" in x ? String((x as { texte: string }).texte) : "");
/** Remplissage du modèle (« [inconnu] », « à établir »…) : ce n'est pas une réponse du propriétaire. */
const VIDE = /^(à|a) (établir|etablir|confirmer|préciser|definir|définir)$|^inconnue?s?$|^non (renseigné|connu|précisé)e?s?$|^n\/a$|^aucune?$|^$/i;
/** « [inconnu] Valeur d'un client à établir » : le modèle marque l'absence de réponse, même suivie d'un libellé. */
const MARQUE_INCONNU = /^\s*[[(]\s*(inconnue?s?|à (établir|confirmer|préciser)|a (etablir|confirmer|preciser))\s*[\])]/i;
export const remplissage = (v: string) => MARQUE_INCONNU.test(v) || VIDE.test(v.replace(/[[\](){}«»"'.\s-]+/g, " ").trim());

export function manquantsBloquants(p: Record<string, unknown> | undefined): string[] {
  return BLOQUANTS.filter(([col]) => remplissage(texte(p?.[col]))).map(([, libelle]) => libelle);
}
