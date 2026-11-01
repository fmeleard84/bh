import NAF from "./naf.json";
import { normaliser } from "./texte";

/**
 * Nomenclature NAF rév. 2 (732 sous-classes, libellés INSEE). Le modèle se trompe de code
 * sans se tromper d'activité (« 46.37Z », café et thé, pour du vin). Il décrit donc chaque
 * activité visée ; BH cherche les codes dont le libellé officiel en est proche (candidats),
 * puis le modèle choisit parmi ces seuls codes réels (conseiller.ts).
 */
export const LIBELLES = NAF as Record<string, string>;

export const libelle = (code: string): string | null => LIBELLES[code] ?? null;

/** Préfixes de 3 lettres : « vins », « vinification », « viniculture » se rejoignent. */
const prefixes = (t: string) => new Set(normaliser(t).split(" ").filter((m) => m.length >= 3).map((m) => m.slice(0, 3)));

// Un mot présent dans beaucoup de libellés (« commerce », « fabrication ») pèse peu.
const INDEX = Object.entries(LIBELLES).map(([code, l]) => ({ code, l, p: prefixes(l) }));
const DF = new Map<string, number>();
for (const { p } of INDEX) for (const x of p) DF.set(x, (DF.get(x) ?? 0) + 1);
const poids = (x: string) => Math.log(INDEX.length / (DF.get(x) ?? INDEX.length));

/** Codes dont le libellé officiel est le plus proche d'une activité décrite, le plus proche d'abord. */
export function candidats(activite: string, n = 12): { code: string; libelle: string }[] {
  const q = prefixes(activite);
  return INDEX
    .map(({ code, l, p }) => ({ code, libelle: l, s: [...q].filter((x) => p.has(x)).reduce((a, x) => a + poids(x), 0) / Math.sqrt(p.size || 1) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map(({ code, libelle }) => ({ code, libelle }));
}

export const normaliserCode = (c: string) => c.trim().toUpperCase().replace(/^(\d{2})(\d{2}[A-Z])$/, "$1.$2");
