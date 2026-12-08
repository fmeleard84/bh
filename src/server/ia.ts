import { readFile } from "node:fs/promises";
import path from "node:path";
import { connu, motsDe, motsSuspects, remplacementsPour, textesLibres } from "./francais";
import { aConfierAuModele, corrigerGrammaire, fauteDeGrammaire, verifier } from "./grammaire";

/**
 * Appels au LLM local (Trooper) avec sortie JSON contrainte par schéma. Depuis le 2026-12-05,
 * Trooper sert Qwen sous les anciens noms (gemma-26b, mistral-small3.2:24b…) : seuls les
 * paramètres changent, pas l'adresse ni le nom.
 * Une sortie non conforme est relancée une fois, puis l'erreur remonte (cahier §5).
 * Concurrence bornée : le GPU est partagé avec la Rédaction et les autres services.
 *
 * Règles Qwen (brief infra du 2026-12-05) :
 * - priorité 0 pour ce qu'un utilisateur attend en direct, 5 pour les traitements de fond ;
 * - rappel de langue (et de longueur) à la FIN du message utilisateur ;
 * - un message utilisateur vide est refusé avant l'appel (Qwen répondrait par son raisonnement) ;
 * - balises ```json retirées avant lecture ; caractères chinois, japonais ou coréens → nouvel essai ;
 * - jamais de réflexion (enable_thinking) ni de message assistant pré-rempli ;
 * - texte libre en français : relecture des seules phrases suspectes, filtrée mot à mot (ligne
 *   directrice Qwen du 2026-12-07) ;
 * - alias introuvable (404) : repli sur l'autre alias.
 */
const MODELE = process.env.BH_LLM_MODEL ?? "gemma-26b";
const MAX_PARALLELE = Number(process.env.BH_LLM_CONCURRENCE ?? 2);
export const RAPPEL_FRANCAIS = "Réponds en français.";
export const PRIORITE_DIRECT = 0;
export const PRIORITE_FOND = 5;

let enCours = 0;
const attente: (() => void)[] = [];

async function jeton() {
  if (enCours < MAX_PARALLELE) { enCours++; return; }
  await new Promise<void>((r) => attente.push(r));
  enCours++;
}
function rendre() {
  enCours--;
  attente.shift()?.();
}

export async function prompt(nom: string): Promise<string> {
  return readFile(path.join(process.cwd(), "prompts", `${nom}.md`), "utf8");
}

/** Caractères chinois, japonais ou coréens : signe que Qwen a changé de langue. */
const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿ｦ-ﾟ]/;
export function contientCJK(t: string): boolean { return CJK.test(t); }

/**
 * Sortie écrite sans accents : Qwen rend parfois un livrable entier sans aucun accent
 * (« fiscalite », « reseau », « demarrage »), que la relecture phrase à phrase corrigerait mal.
 * Mesuré sur 190 sorties de plus de 800 lettres (Gemma et Qwen) : la sortie fautive a 0,16 %
 * de lettres accentuées, la plus basse des autres 1,7 %, la médiane 3,2 %. Seuil : 0,8 %.
 */
export function sortieSansAccents(v: unknown): boolean {
  const t = textesLibres(typeof v === "string" ? v : v ?? "").join(" ");
  const lettres = t.match(/[a-zA-ZÀ-ÿ]/g)?.length ?? 0;
  if (lettres < 800) return false;
  const accents = t.match(/[À-ÿ]/g)?.length ?? 0;
  return accents / lettres < 0.008;
}

/** Retire les balises de code (```json … ```) que Qwen ajoute parfois autour d'un JSON. */
export function sansBalises(t: string): string {
  const m = t.trim().match(/^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?```\s*$/);
  return (m ? m[1] : t).trim();
}

/** Message utilisateur final : données, puis consigne de longueur, puis rappel de langue. */
export function finDeMessage(utilisateur: string, rappel?: string): string {
  const fin = [rappel?.trim(), RAPPEL_FRANCAIS].filter(Boolean).join("\n");
  return `${utilisateur.trimEnd()}\n\n${fin}`;
}

const REPLI = process.env.BH_LLM_REPLI ?? "mistral-small3.2:24b";
const URL_CHAT = () => `${process.env.TROOPER_LLM_URL ?? "http://172.18.0.1:17138/v1"}/chat/completions`;

// ─── Relecture du français (ligne directrice Qwen du 2026-12-07, point 3.A) ───────────────
// Qwen glisse parfois un mot anglais, déformé, collé ou sans accents dans un texte français. On ne
// génère qu'une réponse, puis :
//  1. repérer : chaque phrase passe le contrôle du dictionnaire (francais.ts) ;
//  2. relire seulement les phrases suspectes, chacune seule, à température 0, toutes en parallèle
//     (priorité 0 si l'utilisateur attend, 5 sinon) ;
//  3. filtrer mot à mot : une modification n'est gardée que si le mot d'origine était suspect, si
//     seuls les accents changent, ou si elle ne touche que des petits mots d'accord. Partout ailleurs,
//     l'original reste (la relecture du texte entier, abandonnée, réécrivait aussi ce qui était juste).
// « direct » et « lot » suivent la même méthode depuis cette version : le mode ne fixe plus que l'appel.
export type ModeRelecture = "direct" | "lot";
const RELIRE = "Recopie cette phrase à l'identique, en corrigeant UNIQUEMENT les mots qui ne sont pas du français correct (mots anglais, déformés, inexistants, collés, sans accents) et les fautes d'accord. Ne change rien d'autre. Réponds par la phrase seule.";

export interface BilanRelecture {
  /** Phrases suspectes relues. */
  relus: number;
  /** Phrases modifiées après filtrage. */
  corriges: number;
  /** Modifications gardées et écartées par le filtre mot à mot. */
  acceptees: number;
  refusees: number;
  exemples: { avant: string; apres: string }[];
  ecartees: { avant: string; propose: string }[];
  /** Corrections grammaticales sûres (LanguageTool, sans modèle). */
  grammaire: { avant: string; apres: string; regle: string }[];
}
const bilanVide = (): BilanRelecture => ({ relus: 0, corriges: 0, acceptees: 0, refusees: 0, exemples: [], ecartees: [], grammaire: [] });

/** Relit une phrase suspecte ; renvoie la proposition brute du modèle (l'original si vide, coupée ou en échec). */
async function relire(phrase: string, direct: boolean, consigneImposee?: string): Promise<string> {
  const imposes = remplacementsPour(phrase);
  const consigne = consigneImposee ?? (imposes.length ? `${RELIRE} Remplacements imposés : ${imposes.map(([a, b]) => `${a} → ${b}`).join(" ; ")}.` : RELIRE);
  await jeton();
  try {
    const res = await fetch(URL_CHAT(), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: MODELE, temperature: 0, priority: direct ? PRIORITE_DIRECT : PRIORITE_FOND,
        max_tokens: Math.ceil(phrase.length / 2) + 64,
        messages: [{ role: "user", content: `${consigne}\n\nPhrase :\n${phrase.trim()}` }],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return phrase;
    const d = (await res.json()) as { choices: { message: { content: string }; finish_reason: string }[] };
    const c = d.choices?.[0];
    if (!c || c.finish_reason !== "stop") return phrase;
    let r = (c.message.content ?? "").trim();
    // Guillemets ajoutés autour de la réponse.
    if (/^[«"“]/.test(r) && !/^[«"“]/.test(phrase.trim())) r = r.replace(/^[«"“]\s*/, "").replace(/\s*[»"”]$/, "");
    return r ? phrase.match(/^\s*/)![0] + r + phrase.match(/\s*$/)![0] : phrase;
  } catch {
    return phrase;
  } finally {
    rendre();
  }
}

/** Phrases d'un texte (après « . », « ! », « ? » ou « … » suivi d'un espace, et aux sauts de ligne). */
export function phrases(t: string): string[] {
  return t.split(/(?<=[.!?…]\s)|(?<=\n)/);
}

/** Petits mots d'accord et d'élision : seuls mots « justes » que la relecture peut changer. */
const PETITS = new Set("un une le la les l ce cet cette ces c du de des d au aux à mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs je j que qu".split(" "));
const estMot = (t: string) => /^[\p{L}\p{M}\d]/u.test(t);
const sansAccents = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "");
const norme = (t: string) => sansAccents(t).toLowerCase().replace(/[^\p{L}\d]/gu, "");
const tokens = (t: string) => t.match(/[\p{L}\p{M}\d]+|[^\p{L}\p{M}\d]+/gu) ?? [];

/** Différences entre deux suites de jetons (plus longue sous-suite commune), groupées en blocs. */
function blocs(a: string[], b: string[]): ({ egal: string } | { a: string[]; b: string[] })[] {
  const n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: ({ egal: string } | { a: string[]; b: string[] })[] = [];
  let i = 0, j = 0;
  const diff = () => { const d = out[out.length - 1]; if (d && "a" in d) return d; const x = { a: [] as string[], b: [] as string[] }; out.push(x); return x; };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { out.push({ egal: a[i] }); i++; j++; }
    else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) diff().b.push(b[j++]);
    else diff().a.push(a[i++]);
  }
  // Deux changements séparés par un seul espace ou une apostrophe (« une bonne » → « un bon ») sont
  // jugés ensemble : on ne garde pas la moitié d'une correction d'accord.
  for (let k = 1; k + 1 < out.length; k++) {
    const g = out[k - 1], s = out[k], d = out[k + 1];
    if ("a" in g && "egal" in s && "a" in d && /^[\s'’]+$/.test(s.egal)) {
      g.a.push(s.egal, ...d.a); g.b.push(s.egal, ...d.b); out.splice(k, 2); k--;
    }
  }
  return out;
}

/**
 * Filtre mot à mot (obligatoire) : compare l'original et la phrase relue, et ne garde une modification
 * que si (1) tous les mots d'origine touchés étaient suspects, (2) seuls les accents changent (jamais
 * sur un sigle), ou (3) elle ne touche que des petits mots d'accord. Ailleurs, l'original reste. La
 * majuscule de la première lettre est remise comme dans l'original.
 */
export function filtrerMotAMot(original: string, relu: string, permis: Set<string> = new Set()): { texte: string; acceptees: number; refusees: number } {
  const sus = new Set(motsSuspects(original, permis).flatMap((w) => [w, ...w.split("-")]));
  const suspect = (w: string) => sus.has(w);
  const petit = (w: string) => PETITS.has(w.toLowerCase());
  const accents = (x: string, y: string) => x !== y && sansAccents(x) === sansAccents(y) && !(x.length > 1 && x === x.toUpperCase());
  let acceptees = 0, refusees = 0;
  const sortie: string[] = [];
  for (const bl of blocs(tokens(original), tokens(relu))) {
    if ("egal" in bl) { sortie.push(bl.egal); continue; }
    const A = bl.a.filter(estMot), B = bl.b.filter(estMot);
    let ok: boolean;
    if (contientCJK(bl.b.join(""))) ok = false;
    else if (!A.length && !B.length) ok = false;                                     // ponctuation seule
    // Mots suspects remplacés ; un mot juste voisin peut être repris dans le remplacement
    // (« cold email » → « e-mail de prospection »), jamais remplacé.
    // Un mot suspect supprimé sans remplacement (« LinkedIn cold » → « LinkedIn ») : le sens se perd, on le garde.
    else if (A.some(suspect) && A.every((x) => suspect(x) || norme(bl.b.join("")).includes(norme(x)))) ok = B.length > 0 && !motsSuspects(B.join(" "), permis).length;
    else if (A.length === B.length) ok = A.every((x, i) => suspect(x) || accents(x, B[i]) || (petit(x) && petit(B[i])));
    else ok = [...A, ...B].every((x) => petit(x) || (A.includes(x) && suspect(x)));
    if (!ok) { refusees++; sortie.push(...bl.a); continue; }
    acceptees++;
    // Ponctuation autour du changement : celle de l'original (« ONLY. » → « uniquement. », pas « uniquement ! »).
    const bord = (t: string[], fin: boolean) => { if (fin && t.length < 2) return ""; const x = fin ? t[t.length - 1] : t[0]; return x !== undefined && !estMot(x) ? x : ""; };
    const coeur = bl.b.slice(bord(bl.b, false) ? 1 : 0, bl.b.length - (bord(bl.b, true) && bl.b.length > 1 ? 1 : 0));
    const souple = (x: string) => /^[\s'’-]*$/.test(x);
    const choisir = (fin: boolean) => { const a = bord(bl.a, fin), b = bord(bl.b, fin); return !A.length || (souple(a) && souple(b)) ? b : a; };
    sortie.push(choisir(false), ...(B.length ? coeur : []), choisir(true));
  }
  let texte = sortie.join("");
  const i0 = original.search(/\p{L}/u), j0 = texte.search(/\p{L}/u);
  if (i0 >= 0 && j0 >= 0) {
    const o = original[i0], c = texte[j0];
    const remis = o === o.toUpperCase() ? c.toUpperCase() : c.toLowerCase();
    texte = texte.slice(0, j0) + remis + texte.slice(j0 + 1);
  }
  return { texte, acceptees, refusees };
}

/** Champs qui ne sont pas de la prose : jamais relus (liens, sources, extraits cités, codes). */
const NON_PROSE = /url|source|extrait|citation|preuve|lien|^id$|_id$|slug|code|email|siren|naf|cle|statut|decision|type|canal|plateforme/i;

/** Sigles, noms en capitales et marques à capitale interne (CHR, REVES, LinkedIn, DeltaPro) : jamais « corrigés ». */
const PROTEGES = /(?<![\p{L}\d])(?:\p{Lu}[\p{Lu}\d&.-]*\p{Lu}|\p{Lu}\p{Ll}+\p{Lu}[\p{L}\d]*|\p{Ll}\p{Lu}[\p{L}\d]*)(?![\p{L}\d])/gu;

const MOTS = /[\p{L}][\p{L}'’-]*/gu;
const NEGATIONS = /\b(ne|n['’]|pas|jamais|aucun|aucune|rien|personne|sans)\b/giu;

/**
 * Garde-fous maison, gardés en dernier filet après le filtre mot à mot (qui les couvre en principe) :
 * la relecture du texte entier changeait un nom (« Charulié » → « Charlier »), un terme du métier
 * (« commissionnaire » → « commission »), inversait une phrase (« c'était » → « ce n'était ») ou
 * introduisait une faute (« comblent » → « comblient »).
 */
export function relectureSure(avant: string, apres: string, permis: Set<string> = new Set()): boolean {
  const chiffres = (t: string) => (t.match(/\d+/g) ?? []).join(" ");
  const a = avant.trim(), r = apres.trim();
  if (!r || contientCJK(r) || Math.abs(r.length - a.length) > Math.max(12, a.length * 0.2) || chiffres(r) !== chiffres(a)) return false;
  const proteges = new Set(r.match(PROTEGES) ?? []);
  const suspectsAvant = motsSuspects(a, permis);
  if (!(a.match(PROTEGES) ?? []).every((m) => proteges.has(m) || suspectsAvant.includes(m))) return false;
  if (motsSuspects(r, permis).length > suspectsAvant.length) return false;
  if ((a.match(NEGATIONS) ?? []).length !== (r.match(NEGATIONS) ?? []).length) return false;
  const restants = new Set((r.match(MOTS) ?? []));
  const suspects = new Set(suspectsAvant);
  const restantsMin = new Set([...restants].map((x) => x.toLowerCase()));
  const restantsSans = new Set([...restants].map((x) => sansAccents(x).toLowerCase()));
  for (const w of a.match(MOTS) ?? []) {
    if (restants.has(w) || suspects.has(w)) continue;
    if (/^\p{Lu}/u.test(w) && !connu(w) && !restantsSans.has(sansAccents(w).toLowerCase())) return false;  // nom propre
    if (w.length > 3 && permis.has(w.toLowerCase()) && !restantsMin.has(w.toLowerCase())) return false;  // mot de la demande
  }
  return true;
}

/**
 * Grammaire en deux niveaux. 1) Corrections sûres de LanguageTool, appliquées par le code. 2) Les autres
 * fautes de grammaire relevées (conjugaison, accord…) : la phrase est relue par le modèle avec le
 * diagnostic, et sa version n'est gardée que si LanguageTool n'y relève plus rien, que seuls les mots
 * fautifs (et les petits mots d'accord) ont changé, et que les garde-fous habituels passent.
 * (« Je clore ma relance », « Je closes ma séquence » : la proposition de LanguageTool, « close », était fausse.)
 */
async function relireGrammaire(texte: string, direct: boolean, bilan: BilanRelecture): Promise<string> {
  const g = await corrigerGrammaire(texte);
  bilan.grammaire.push(...g.corrections);
  const constats = (await verifier(g.texte))?.filter(aConfierAuModele) ?? [];
  if (!constats.length) return g.texte;
  const morceaux = phrases(g.texte);
  let debut = 0;
  const bornes = morceaux.map((m) => { const b = [debut, debut + m.length]; debut += m.length; return b; });
  await Promise.all(morceaux.map(async (m, i) => {
    const ici = constats.filter((c) => c.debut >= bornes[i][0] && c.debut < bornes[i][1]).map((c) => ({ ...c, debut: c.debut - bornes[i][0] }));
    if (!ici.length) return;
    const fautes = ici.map((c) => `« ${m.slice(c.debut, c.debut + c.longueur)} » : ${c.message}`).join(" ; ");
    bilan.relus++;
    const zone = new Set(ici.flatMap((c) => (m.slice(c.debut, c.debut + c.longueur).match(/[\p{L}\p{M}\d]+/gu) ?? []).map((w) => w.toLowerCase())));
    // Deux essais : corriger la forme ; sinon remplacer le mot fautif par un mot courant de même sens
    // (« Je clore ma relance » : le modèle ne sait pas conjuguer « clore », « Je clos » ou « Je termine » conviennent).
    const consignes = [
      `Recopie cette phrase à l'identique en corrigeant UNIQUEMENT ces fautes de grammaire : ${fautes}. Ne change aucun autre mot. Réponds par la phrase seule.`,
      `Recopie cette phrase à l'identique, sauf ces fautes de grammaire : ${fautes}. Remplace chaque mot fautif par un mot courant de même sens, correctement conjugué ou accordé (par exemple « termine » au lieu d'un verbe rare). Ne change aucun autre mot. Réponds par la phrase seule.`,
    ];
    // D'abord les propositions de LanguageTool, une à une, gardées seulement s'il valide lui-même le résultat
    // (« Je clore » → « Je clos » validé ; « Je closes » → « Je close » rejeté par une autre de ses règles).
    let courant = m;
    for (const c of [...ici].sort((x, y) => y.debut - x.debut)) {
      for (const r of c.remplacements.filter((x) => x && !x.startsWith("(")).slice(0, 4)) {
        const essai = courant.slice(0, c.debut) + r + courant.slice(c.debut + c.longueur);
        const v = await verifier(essai);
        if (v && !v.some((x) => fauteDeGrammaire(x) && x.debut <= c.debut + r.length && x.debut + x.longueur >= c.debut) && relectureSure(courant, essai)) { courant = essai; break; }
      }
    }
    if (courant !== m && (await verifier(courant))?.some(fauteDeGrammaire) === false) {
      bilan.acceptees++; bilan.corriges++;
      bilan.grammaire.push({ avant: m.trim(), apres: courant.trim(), regle: ici.map((c) => c.regle).join("+") });
      morceaux[i] = courant;
      return;
    }
    for (const consigne of consignes) {
      const propose = await relire(m, direct, consigne);
      if (propose.trim() === m.trim()) continue;
      const apres = await verifier(propose);
      const ok = apres !== null && !apres.some(fauteDeGrammaire) && changementsLimites(m, propose, zone) && relectureSure(m, propose);
      if (!ok) { bilan.refusees++; if (bilan.ecartees.length < 30) bilan.ecartees.push({ avant: m.trim(), propose: propose.trim() }); continue; }
      bilan.acceptees++; bilan.corriges++;
      bilan.grammaire.push({ avant: m.trim(), apres: propose.trim(), regle: ici.map((c) => c.regle).join("+") });
      morceaux[i] = propose;
      return;
    }
  }));
  return morceaux.join("");
}

/** Vrai si la nouvelle phrase ne change que des mots de la zone fautive ou des petits mots d'accord. */
export function changementsLimites(original: string, nouveau: string, zone: Set<string>): boolean {
  for (const bl of blocs(tokens(original), tokens(nouveau))) {
    if ("egal" in bl) continue;
    const A = bl.a.filter(estMot), B = bl.b.filter(estMot);
    if (!A.length && !B.length) continue; // ponctuation, espaces
    if (!A.every((x) => zone.has(x.toLowerCase()) || PETITS.has(x.toLowerCase()))) return false;
    if (!A.length && !B.every((x) => PETITS.has(x.toLowerCase()))) return false;
    if (B.length > A.length + 2) return false;
  }
  return true;
}

/** Une phrase suspecte : relue, filtrée mot à mot, puis garde-fous. Renvoie la phrase gardée. */
export async function corrigerPhrase(phrase: string, direct: boolean, permis: Set<string> = new Set(), bilan: BilanRelecture = bilanVide()): Promise<string> {
  bilan.relus++;
  const propose = await relire(phrase, direct);
  if (propose.trim() === phrase.trim()) return phrase;
  const f = filtrerMotAMot(phrase, propose, permis);
  let garde = f.texte;
  if (garde !== phrase && !relectureSure(phrase, garde, permis)) { garde = phrase; f.refusees += f.acceptees; f.acceptees = 0; }
  bilan.acceptees += f.acceptees; bilan.refusees += f.refusees;
  if (f.refusees && bilan.ecartees.length < 30) bilan.ecartees.push({ avant: phrase.trim(), propose: propose.trim() });
  if (garde.trim() !== phrase.trim()) {
    bilan.corriges++;
    if (bilan.exemples.length < 30) bilan.exemples.push({ avant: phrase.trim(), apres: garde.trim() });
  }
  return garde;
}

/**
 * Relit les textes libres d'une valeur JSON (chaînes d'au moins 4 mots, hors champs non-prose) :
 * seules les phrases suspectes au dictionnaire, chacune à part, toutes en parallèle.
 */
export async function relireJson<T>(data: T, _mode: ModeRelecture, opts: { direct?: boolean; permis?: Set<string> } = {}): Promise<{ data: T; bilan: BilanRelecture }> {
  const bilan = bilanVide();
  const textes: { v: string; poser: (x: string) => void }[] = [];
  const parcourir = (v: unknown, poser: (x: unknown) => void, cle = ""): void => {
    if (typeof v === "string") { if (!NON_PROSE.test(cle) && v.trim().split(/\s+/).length >= 4 && !/^https?:\/\//.test(v.trim())) textes.push({ v, poser }); }
    else if (Array.isArray(v)) v.forEach((x, i) => parcourir(x, (y) => { v[i] = y; }, cle));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) parcourir(x, (y) => { (v as Record<string, unknown>)[k] = y; }, k);
  };
  const copie = structuredClone(data);
  parcourir(copie, () => {});
  await Promise.all(textes.map(async (t) => {
    const morceaux = phrases(t.v);
    await Promise.all(morceaux.map(async (m, i) => {
      if (!motsSuspects(m, opts.permis).length) return;
      morceaux[i] = await corrigerPhrase(m, !!opts.direct, opts.permis, bilan);
    }));
    // Puis la grammaire entre mots connus (accords, conjugaisons, élisions), sur tout le texte.
    t.poser(await relireGrammaire(morceaux.join(""), !!opts.direct, bilan));
  }));
  return { data: copie, bilan };
}

export async function json<T>(opts: {
  systeme: string; utilisateur: string; schema: object; maxTokens?: number;
  /** Un utilisateur attend la réponse à l'écran (priorité 0) ; sinon traitement de fond (5). */
  direct?: boolean;
  /** Limites de longueur ou de forme, répétées à la fin du message utilisateur. */
  rappel?: string;
  /** Texte libre en français : relecture des phrases suspectes, filtrée mot à mot. */
  relecture?: ModeRelecture;
}): Promise<{ data: T; modele: string; relecture: BilanRelecture | null }> {
  if (!opts.utilisateur.trim()) throw new Error("LLM : message utilisateur vide, appel refusé");
  const contenu = finDeMessage(opts.utilisateur, opts.rappel);
  let modele = MODELE;
  let derniere: Error | null = null;
  for (let essai = 0; essai < 2; essai++) {
    let data: T;
    await jeton();
    try {
      const res = await fetch(URL_CHAT(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: modele,
          // Deuxième essai légèrement aléatoire : à température 0, il reproduirait le même échec.
          temperature: essai === 0 ? 0 : 0.4,
          max_tokens: opts.maxTokens ?? 2000,
          priority: opts.direct ? PRIORITE_DIRECT : PRIORITE_FOND,
          messages: [{ role: "system", content: opts.systeme }, { role: "user", content: contenu }],
          response_format: { type: "json_schema", json_schema: { name: "sortie", strict: true, schema: opts.schema } },
        }),
        signal: AbortSignal.timeout(180_000),
      });
      // Nom de modèle introuvable (alias retiré) : repli sur l'autre alias servi par Trooper.
      if (res.status === 404 && modele !== REPLI) { modele = REPLI; essai--; throw new Error(`LLM 404 : repli sur ${REPLI}`); }
      if (!res.ok) throw new Error(`LLM ${res.status} : ${(await res.text()).slice(0, 200)}`);
      const d = (await res.json()) as { choices: { message: { content: string }; finish_reason: string }[] };
      // Sortie tronquée : une erreur, jamais une réponse (brief Qwen, point 4).
      if (d.choices[0].finish_reason === "length") throw new Error("LLM : sortie tronquée");
      const texte = sansBalises(d.choices[0].message.content ?? "");
      if (contientCJK(texte)) throw new Error("LLM : caractères chinois, japonais ou coréens dans la sortie");
      data = JSON.parse(texte) as T;
      // Au dernier essai, la sortie est gardée : la relecture des phrases suspectes prend le relais.
      if (essai === 0 && sortieSansAccents(data)) throw new Error("LLM : sortie écrite sans accents");
    } catch (e) {
      derniere = e as Error;
      continue;
    } finally {
      rendre();
    }
    if (!opts.relecture) return { data, modele, relecture: null };
    const r = await relireJson(data, opts.relecture, { direct: opts.direct, permis: motsDe(opts.systeme, contenu) });
    return { data: r.data, modele, relecture: r.bilan };
  }
  throw derniere!;
}
