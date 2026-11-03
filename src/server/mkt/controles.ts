/**
 * Contrôles programmatiques d'un livrable, faits par le code et non par le modèle
 * (docs/marketing-department/MODEL_BENCHMARK.md §4) : une citation doit pointer une page
 * réellement lue pendant la mission, un fait doit être sourcé, les champs essentiels remplis.
 */
export interface Livrable {
  resume: string;
  affirmations: { enonce: string; statut: "fait" | "hypothese" | "inconnu"; sources: string[]; confiance: number }[];
  sections: { titre: string; contenu: string }[];
  donnees: Record<string, unknown>;
  limites: string[]; questions_ouvertes: string[]; recommandations: string[];
}

export function normaliserUrl(u: string): string {
  try {
    const x = new URL(/^https?:\/\//i.test(u.trim()) ? u.trim() : `https://${u.trim()}`);
    const hote = x.hostname.toLowerCase().replace(/^www\./, "");
    return `${hote}${x.pathname.replace(/\/+$/, "")}${x.search}`;
  } catch {
    return u.trim().toLowerCase();
  }
}

/** Domaine d'une adresse (sans www), pour reconnaître le site propre d'un concurrent. */
export function domaine(u: string): string {
  try { return new URL(/^https?:\/\//i.test(u.trim()) ? u.trim() : `https://${u.trim()}`).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
}
/** Une page lue est sur le site du concurrent si son domaine est celui du site déclaré (sous-domaines compris). */
export function surSonSite(site: string, lue: string): boolean {
  const d = domaine(site), l = domaine(lue);
  return !!d && !!l && (l === d || l.endsWith(`.${d}`) || d.endsWith(`.${l}`));
}

export interface ResultatControle { ok: boolean; problemes: string[]; stats: { faits: number; hypotheses: number; inconnues: number; citations_valides: number }; rectifications?: string[]; calculs?: unknown }

export function controler(l: Livrable, lues: string[]): ResultatControle {
  const connues = new Set(lues.map(normaliserUrl));
  const citeeLue = (u: string) => connues.has(normaliserUrl(u));
  const problemes: string[] = [];
  const stats = { faits: 0, hypotheses: 0, inconnues: 0, citations_valides: 0 };

  if (!l.resume?.trim()) problemes.push("Le résumé est vide.");
  if ((l.affirmations?.length ?? 0) < 3) problemes.push("Moins de 3 affirmations : le livrable ne répond pas au brief.");
  for (const a of l.affirmations ?? []) {
    if (a.statut === "fait") stats.faits++; else if (a.statut === "hypothese") stats.hypotheses++; else stats.inconnues++;
    if (a.statut !== "fait") continue;
    if (!a.sources?.length) { problemes.push(`Fait sans source : « ${a.enonce.slice(0, 120)} ». Cite la page lue qui le prouve, ou classe-le en hypothèse.`); continue; }
    const nonLues = a.sources.filter((s) => !citeeLue(s));
    stats.citations_valides += a.sources.length - nonLues.length;
    if (nonLues.length) problemes.push(`Fait cité sur une page non lue (${nonLues.join(", ")}) : « ${a.enonce.slice(0, 120)} ». Lis la page avec lire_page, ou classe l'affirmation en hypothèse.`);
  }
  const concurrents = (l.donnees?.concurrents as { nom: string; sources: string[]; positionnement?: string }[] | undefined) ?? null;
  if (concurrents) {
    if (!concurrents.length) problemes.push("Aucun concurrent identifié.");
    for (const c of concurrents) {
      if (String(c.positionnement ?? "").startsWith(NON_VERIFIE)) continue;
      // La fiche d'un concurrent repose sur SON site (offre, prix), pas sur un comparatif tiers.
      const site = (c as { site?: string }).site ?? "";
      if (!lues.some((u) => surSonSite(site, u))) problemes.push(`Concurrent « ${c.nom} » : son propre site (${site || "non renseigné"}) n'a pas été lu. Lis-le, ou retire ce concurrent.`);
    }
  }
  return { ok: problemes.length === 0, problemes, stats };
}

export const NON_VERIFIE = "[non vérifié : site non lu]";

/** Déclasse ce qui n'est pas prouvé par une page lue, en le disant (voir rectifierSiBesoin). */
export function rectifier(l: Livrable, lues: string[]): { livrable: Livrable; rectifications: string[] } {
  const connues = new Set(lues.map(normaliserUrl));
  const rectifications: string[] = [];
  const affirmations = l.affirmations.map((a) => {
    if (a.statut !== "fait") return a;
    const valides = (a.sources ?? []).filter((u) => connues.has(normaliserUrl(u)));
    if (valides.length) return { ...a, sources: valides };
    rectifications.push(`Fait déclassé en hypothèse (source non lue) : « ${a.enonce.slice(0, 120)} »`);
    return { ...a, statut: "hypothese" as const, enonce: `${a.enonce} (source non lue, déclassé en hypothèse)`, confiance: Math.min(a.confiance ?? 0.5, 0.4) };
  });
  const donnees = { ...l.donnees };
  const concurrents = donnees.concurrents as { nom: string; sources: string[]; positionnement: string }[] | undefined;
  if (concurrents) {
    donnees.concurrents = concurrents.map((c) => {
      if (lues.some((u) => surSonSite((c as { site?: string }).site ?? "", u)) || String(c.positionnement).startsWith(NON_VERIFIE)) return c;
      rectifications.push(`Concurrent marqué non vérifié (aucune page lue) : ${c.nom}`);
      return { ...c, positionnement: `${NON_VERIFIE} ${c.positionnement ?? ""}`.trim() };
    });
  }
  return { livrable: { ...l, affirmations, donnees }, rectifications };
}

/**
 * Retire les références internes de sources (« livrable:strategie-v2-1 », « faits:… ») des textes
 * montrés au propriétaire : elles servent aux contrôles, pas à la lecture.
 */
/** Marqueurs de méthode recopiés par le modèle depuis les audits (« [fait] », « [hypothèse] »…) : pas pour le propriétaire. */
export function sansMarqueur(t: string): string {
  return String(t).replace(/\[(?:faits?|hypoth[eè]ses?|inconnues?|source|citation)\]\s*/gi, "").trim();
}

export function sansReferencesInternes<T>(x: T): T {
  if (typeof x === "string") {
    return x
      .replace(/\s*\((?:sources?\s*:\s*)?(?:livrable|faits|redaction):[^)]*\)/gi, "")
      // La référence avec ses guillemets et le mot qui l'introduit (« via `livrable:audit-marche` ») : rien d'orphelin ne reste.
      .replace(/(?:\s*,)?\s*(?:\b(?:via|selon|d'après|d’après|cf\.?|voir|dans|sur|source\s*:)\s+)?[`«"'“]?\s*\b(?:livrable|faits|redaction):[a-z0-9:_.-]+\s*[`»"'”]?/gi, "")
      .replace(/(?:\s*\b(?:via|selon|d'après|d’après|cf\.?|voir|dans|sur)\b)?\s*``/gi, "")
      .replace(/\(\s*\)/g, "").replace(/\s+([,.;:)])/g, "$1").replace(/\s{2,}/g, " ").trim() as T;
  }
  if (Array.isArray(x)) return x.map((y) => sansReferencesInternes(y)) as T;
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, sansReferencesInternes(v)])) as T;
  return x;
}
