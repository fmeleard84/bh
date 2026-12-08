import { normaliser } from "../texte";

/**
 * Base européenne des opérateurs économiques agréés (OEA), consultée nom par nom : gratuite, publique,
 * sans clé. Le statut OEA d'un commissionnaire est un fait officiel (agrément douanier), plus sûr que
 * ce qu'en dit son site. N'y figurent que les titulaires qui ont accepté la publication : une absence
 * ne prouve rien.
 */
const BASE = "https://ec.europa.eu/taxation_customs/dds2/eos";

export interface AgrementOea { titulaire: string; type: string; date: string; autorite: string; url: string }

/** « TTOM SAS », « Société TTOM » → « ttom » : forme juridique et mots vides retirés pour comparer les noms. */
export function nomComparable(nom: string): string {
  return normaliser(nom).split(" ")
    .filter((m) => m && !/^(sas|sasu|sarl|eurl|sa|snc|sca|sci|selarl|societe|ste|ets|etablissements|groupe|france|the|et|de|des|du|la|le|les)$/.test(m))
    .join(" ");
}

/** Lignes du tableau de résultats (titulaire, pays, autorité, type, date d'effet). */
export function lireResultats(html: string): Omit<AgrementOea, "url">[] {
  const cellules = (ligne: string) => [...ligne.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
    .map((c) => c[1].replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim());
  return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => cellules(r[1]))
    .filter((c) => c.length >= 5 && /^AEO[CSF]\b/.test(c[3]))
    .map((c) => ({ titulaire: c[0], autorite: c[2], type: c[3].slice(0, 4), date: c[4] }));
}

/** Agrément OEA français dont le titulaire porte exactement l'un des noms donnés ; null sinon (ou si la base ne répond pas). */
export async function agrementOea(noms: string[]): Promise<AgrementOea | null> {
  const voulus = new Set(noms.map(nomComparable).filter((n) => n.length >= 3));
  for (const nom of [...new Set(noms.filter(Boolean))].slice(0, 3)) {
    const p = new URLSearchParams({ Lang: "fr", offset: "1", holderName: nom, aeoCountry: "FR", showRecordsCount: "50" });
    for (const t of ["AEOC", "AEOS", "AEOF"]) p.append("certificatesTypes", t);
    const url = `${BASE}/certificates.jsp?${p}`;
    try {
      const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; BH)" }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) continue;
      const trouve = lireResultats(await res.text()).find((r) => voulus.has(nomComparable(r.titulaire)));
      if (trouve) return { ...trouve, url: `${BASE}/aeo_consultation.jsp?${p}&Screen=1&Expand=true` };
    } catch {
      /* base injoignable : pas de fait, rien de plus */
    }
  }
  return null;
}

export const LIBELLE_OEA: Record<string, string> = {
  AEOF: "OEA complet (simplifications douanières et sécurité-sûreté)",
  AEOC: "OEA simplifications douanières",
  AEOS: "OEA sécurité-sûreté",
};
