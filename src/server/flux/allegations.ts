/**
 * Ce qu'aucun message ni aucune publicité ne doit affirmer, contrôlé par le code :
 * - un prix sans sa période (« 350 € HT » pour un abonnement de 350 € HT par mois) : le prospect
 *   croit à un achat unique et se sent trompé au devis ;
 * - une garantie de résultat (« Isoligne garantit que… ») : promesse qu'on ne peut pas tenir.
 */
const MONTANT = /(\d[\d\s .,]*)\s?(€|euros?\b)(\s?(HT|TTC|H\.T\.))?/gi;
const PERIODE = /^\s*[,.)]?\s*((payée?s?|payables?|réglée?s?|facturée?s?)\s+)?(\/\s?(mois|an|année|jour|semaine|utilisateur|mo)\b|par (mois|an|année|jour|semaine|utilisateur)\b|mensuel|annuel|chaque mois|une fois|en une fois|unique|offert|hors taxes? par)/i;
const AVANT_PERIODE = /(par mois|mensuel(le)?|chaque mois|abonnement|une fois|forfait unique|paiement unique|par an|annuel(le)?)\s*(de|à|:)?\s*$/i;
// Le verbe et l'adjectif masculin seulement : « vos garanties » (contrat d'assurance) est un nom légitime.
const GARANTIE = /(?<!\p{L})garanti(t|s|ssons|ssez|ssent|r)?(?!\p{L})/iu;
const NEGATION_GARANTIE = /(sans|aucune|pas de|ne .{0,20}pas)\s+(\p{L}+\s+){0,2}garanti/iu;

export function defautsAllegations(texte: string): string[] {
  const t = String(texte ?? "");
  const defauts: string[] = [];
  const sansPeriode = [...t.matchAll(MONTANT)].filter((m) => {
    const apres = t.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 30);
    const avant = t.slice(Math.max(0, (m.index ?? 0) - 30), m.index ?? 0);
    return !PERIODE.test(apres) && !AVANT_PERIODE.test(avant);
  }).map((m) => m[0].trim());
  if (sansPeriode.length) defauts.push(`prix sans sa période (${[...new Set(sansPeriode)].join(", ")}) : écris « par mois », « par an » ou « une fois », comme dans l'offre`);
  if (GARANTIE.test(t) && !NEGATION_GARANTIE.test(t)) defauts.push("promesse de résultat (« garantir ») : dis ce que l'offre fait, pas un résultat garanti");
  return defauts;
}
