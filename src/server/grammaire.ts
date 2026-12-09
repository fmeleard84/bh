/**
 * Correction grammaticale par LanguageTool (libre, hébergé sur la machine, aucun texte ne sort) : le
 * contrôle au dictionnaire (francais.ts) voit les mots inconnus, pas les fautes entre mots connus
 * (« Je vous écrive », « une échange », « de Hervé »). Seules des règles mesurées fiables sur nos textes
 * sont appliquées, sans modèle : la correction de LanguageTool elle-même, quand il n'en propose qu'une
 * ou quand la règle désigne sans ambiguïté la bonne (élision). Si le service ne répond pas, le texte
 * reste tel quel : la grammaire ne bloque jamais un envoi.
 */
export interface Constat { regle: string; categorie: string; debut: number; longueur: number; remplacements: string[]; message: string }

const URL_LT = () => process.env.BH_LANGUAGETOOL_URL ?? "http://languagetool:8010";

/**
 * Règles appliquées automatiquement (catégorie/identifiant). Mesure du 2026-12-08 sur 300 messages de
 * prospection et 120 livrables d'agents réels : voir docs/marketing-department/MODEL_BENCHMARK.md § 10.
 */
export const REGLES_SURES = new Set<string>([
  "CAT_ELISION/ELISION",
  "CAT_GRAMMAIRE/V_SUB_V_IND",
  "AGREEMENT/D_N",
  "CAT_GRAMMAIRE/CET_CE",
  "CAT_REGLES_DE_BASE/FRENCH_WORD_REPEAT_RULE", // « ne ne », « pas pas » : le mot répété est retiré
  "PONCTUATION_VIRGULE/PLACE_DE_LA_VIRGULE",
]);

/**
 * Fautes confiées au modèle (la correction de LanguageTool n'est pas sûre), liste fermée : seules les règles
 * qui, sur 115 000 mots de livrables et 15 000 mots de messages réels (2026-12-08), ne relevaient que de
 * vraies fautes. Écartées après mesure, faute de fiabilité : P_V_PAS (« L'activité est quasi nulle » → « n'est »),
 * AU_MOIS_AU_MOINS (« au mois 3 »), OU, LA_LA, DES_DES_ACCENT, J_N, ACCORD_SUJET_VERBE, AGREEMENT_POSTPONED_ADJ,
 * AGREEMENT_PARTICULAR, AGREEMENT_NUMERAL_SINGULAR (« 1,1 démos »), COND_VS_FUTUR.
 */
const REGLES_A_RELIRE = new Set([
  "CAT_GRAMMAIRE/ACCORD_R_PERS_VERBE",       // « Je closes », « il rémunèrent »
  "CAT_GRAMMAIRE/PRONSUJ_NONVERBE",          // « Je clore »
  "CAT_GRAMMAIRE/ETRE_VPPA_OU_ADJ",          // « la sous-traitance est lié »
  "CAT_GRAMMAIRE/ILS_VERBE",                 // « ils préferent »
  "CAT_GRAMMAIRE/ON_VERBE",                  // « on echange »
  "CAT_GRAMMAIRE/AUX_ETRE_VCONJ",            // « a été interromps » (directeur TTGG, 2026-12-09)
  "AGREEMENT/AGREEMENT_NUMERAL_PLURAL",      // « 15 email »
  "CAT_HOMONYMES_PARONYMES/A_A_ACCENT2",     // « spécifique a ce segment »
]);
export function aConfierAuModele(c: Constat): boolean {
  return REGLES_A_RELIRE.has(`${c.categorie}/${c.regle}`);
}

/** Toute faute de grammaire suivie (corrigée par le code ou confiée au modèle) : sert à valider une proposition. */
export function fauteDeGrammaire(c: Constat): boolean {
  return aConfierAuModele(c) || REGLES_SURES.has(`${c.categorie}/${c.regle}`);
}

/** Constats de LanguageTool sur un texte ; null si le service ne répond pas. */
export async function verifier(texte: string): Promise<Constat[] | null> {
  try {
    const res = await fetch(`${URL_LT()}/v2/check`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ language: "fr", text: texte, level: "default" }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const d = (await res.json()) as { matches: { offset: number; length: number; message: string; replacements: { value: string }[]; rule: { id: string; category: { id: string } } }[] };
    return d.matches.map((m) => ({ regle: m.rule.id, categorie: m.rule.category.id, debut: m.offset, longueur: m.length,
      remplacements: m.replacements.map((r) => r.value), message: m.message }));
  } catch {
    return null;
  }
}

/** Correction retenue pour un constat, ou null (règle non sûre, aucune proposition, nom propre en jeu). */
export function correctionSure(texte: string, c: Constat): string | null {
  if (!REGLES_SURES.has(`${c.categorie}/${c.regle}`) || !c.remplacements.length) return null;
  const fautif = texte.slice(c.debut, c.debut + c.longueur);
  // Accord déterminant-nom : « une échange » → « un échange » (même nombre), jamais vers le pluriel proposé en second.
  if (c.regle === "D_N") {
    const singulier = c.remplacements.find((r) => r.split(" ").length === fautif.split(" ").length && !/^(des|les|ces|mes|tes|ses|nos|vos|leurs)\b/i.test(r));
    return /^(des|les|ces|mes|tes|ses|nos|vos|leurs)\b/i.test(fautif) ? null : singulier ?? null;
  }
  // Subjonctif après un sujet à l'indicatif : « Je vous écrive » → « écris » ; le premier choix suit le sujet.
  if (c.regle === "V_SUB_V_IND") return c.remplacements[0];
  return c.remplacements[0];
}

/** Applique les corrections sûres, de la fin vers le début pour garder les positions. */
export function appliquer(texte: string, constats: Constat[]): { texte: string; corrections: { avant: string; apres: string; regle: string }[] } {
  const retenus = constats
    .map((c) => ({ c, r: correctionSure(texte, c) }))
    .filter((x): x is { c: Constat; r: string } => x.r !== null)
    .sort((a, b) => b.c.debut - a.c.debut);
  let t = texte;
  let fin = Infinity;
  const corrections: { avant: string; apres: string; regle: string }[] = [];
  for (const { c, r } of retenus) {
    if (c.debut + c.longueur > fin) continue; // chevauchement : on garde la plus en aval
    const avant = t.slice(c.debut, c.debut + c.longueur);
    t = t.slice(0, c.debut) + r + t.slice(c.debut + c.longueur);
    fin = c.debut;
    corrections.unshift({ avant, apres: r, regle: c.regle });
  }
  return { texte: t, corrections };
}

/** « chiffre d'affaire » (description générée depuis tontongg.com, 2026-12-09) : expressions figées corrigées par le code. */
const FIGEES: [RegExp, string][] = [
  [/\bchiffre d['’]affaire\b/gi, "chiffre d'affaires"],
  [/\bchiffres d['’]affaire\b/gi, "chiffres d'affaires"],
];

/**
 * Élision devant un nom propre à voyelle initiale, que LanguageTool ne contrôle pas (« Francis, de Isoligne »,
 * essai Isoligne du 2026-12-08) : « de » → « d' », « que » → « qu' ».
 */
export function eliderNomsPropres(texte: string): { texte: string; corrections: { avant: string; apres: string; regle: string }[] } {
  const corrections: { avant: string; apres: string; regle: string }[] = [];
  // Expressions figées que LanguageTool laisse passer.
  for (const [re, juste] of FIGEES) texte = texte.replace(re, (tout) => { const apres = tout[0] === tout[0].toUpperCase() ? juste[0].toUpperCase() + juste.slice(1) : juste; if (apres !== tout) corrections.push({ avant: tout, apres, regle: "EXPRESSION_FIGEE" }); return apres; });
  const t = texte.replace(/(?<![\p{L}'’])(de|De|que|Que) ([AEIOUÉÈÊÂÎÔ][\p{L}\p{M}-]+)/gu, (tout, mot: string, nom: string) => {
    const apres = `${mot === "de" || mot === "De" ? mot[0] : mot.slice(0, 2)}'${nom}`;
    corrections.push({ avant: tout, apres, regle: "ELISION_NOM_PROPRE" });
    return apres;
  });
  return { texte: t, corrections };
}

/** Texte corrigé (règles sûres seulement) ; inchangé si le service ne répond pas. */
export async function corrigerGrammaire(texte: string): Promise<{ texte: string; corrections: { avant: string; apres: string; regle: string }[] }> {
  const e = eliderNomsPropres(texte);
  if (e.texte.trim().split(/\s+/).length < 3) return e;
  const constats = await verifier(e.texte);
  if (!constats) return e;
  const r = appliquer(e.texte, constats);
  return { texte: r.texte, corrections: [...e.corrections, ...r.corrections] };
}
