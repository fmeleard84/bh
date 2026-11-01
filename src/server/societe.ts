import { asUser, sysSql } from "./db";
import type { SessionUser } from "./auth";

/**
 * Société = la marque qui prospecte (Tonton Gégé, Velosiq…) ; elle porte ses cibles
 * (une cible = une ligne de hub.lignes). La société en cours vient de l'adresse
 * (/s/<code>/…) ; la RLS dit lesquelles l'utilisateur voit.
 */
export interface Cible { code: string; nom: string; active: boolean }
export interface Societe {
  code: string; nom: string; raison_sociale: string | null; site: string | null; presentation: string | null;
  cibles: Cible[];
  /** Direction marketing de la société (mkt.departements), si elle existe et est visible. */
  departement_id: string | null;
  /** Couleur de la marque, affichée sur la coque de la société. */
  accent: string | null;
}

export async function societes(userId: string): Promise<Societe[]> {
  return (await asUser(userId, (sql) => sql`
    select s.*, coalesce((select json_agg(json_build_object('code', l.code, 'nom', l.nom, 'active', l.active) order by l.nom)
                          from hub.lignes l where l.societe_code = s.code), '[]') as cibles,
           d.id as departement_id, d.accent
    from hub.societes s left join mkt.departements d on d.societe_code = s.code
    order by s.nom`)) as unknown as Societe[];
}

export async function societe(userId: string, code: string): Promise<Societe | null> {
  return (await societes(userId)).find((s) => s.code === code) ?? null;
}

/** Créer une cible, converser avec le conseiller : administrateur, ou responsable d'une cible de la société. */
export async function peutPiloterSociete(user: SessionUser, code: string): Promise<boolean> {
  if (user.superAdmin) return true;
  const [a] = await sysSql()`select 1 from hub.acces_lignes a join hub.lignes l on l.code = a.ligne_code
                             where a.utilisateur_id = ${user.id} and l.societe_code = ${code} and a.role = 'responsable'`;
  return !!a;
}

/** « Agences de transit — Sud » → « agences_de_transit_sud » (30 caractères au plus). */
export function versCode(texte: string): string {
  return texte.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30).replace(/_+$/, "") || "cible";
}
