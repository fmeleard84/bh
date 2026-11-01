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

export interface ResultatControle { ok: boolean; problemes: string[]; stats: { faits: number; hypotheses: number; inconnues: number; citations_valides: number } }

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
  const concurrents = (l.donnees?.concurrents as { nom: string; sources: string[] }[] | undefined) ?? null;
  if (concurrents) {
    if (!concurrents.length) problemes.push("Aucun concurrent identifié.");
    for (const c of concurrents) {
      if (!c.sources?.length || !c.sources.some(citeeLue)) problemes.push(`Concurrent « ${c.nom} » sans page lue : lis son site ou retire-le.`);
    }
  }
  return { ok: problemes.length === 0, problemes, stats };
}
