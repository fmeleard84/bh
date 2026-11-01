import type postgres from "postgres";

/**
 * Suivi des prises de contact d'une société : une ligne par séquence, son avancement
 * (étape x sur y du canal principal), le dernier et le prochain envoi, la réponse.
 */
export type Etat = "a_valider" | "planifiee" | "en_cours" | "repondu" | "terminee" | "arretee";
export const ETATS: [Etat, string][] = [
  ["a_valider", "À valider"], ["planifiee", "Planifiée"], ["en_cours", "En cours"],
  ["repondu", "A répondu"], ["terminee", "Terminée sans réponse"], ["arretee", "Arrêtée"],
];

export interface Message { id: string; canal: string; etape: number; objet: string | null; corps: string; statut: string; quand: string | null }
export interface LigneSuivi {
  id: string; etat: Etat; cible: string; cible_code: string; canal: string; gabarit: string | null;
  siren: string; entreprise: string; contact: string; email: string | null;
  envoyes: number; total: number; dernier: Date | null; prochain: Date | null; ouvert: Date | null;
  reponse: string | null; repondu_le: Date | null; stop_motif: string | null;
  messages: Message[];
}

export function etat(r: { statut: string; a_valider: boolean; reponse: string | null; envoyes: number }): Etat {
  if (r.reponse && r.reponse !== "absent") return "repondu";
  if (r.statut === "stoppee") return "arretee";
  if (r.statut === "terminee") return "terminee";
  if (r.a_valider) return "a_valider";
  return r.envoyes > 0 ? "en_cours" : "planifiee";
}

export async function suivi(sql: postgres.TransactionSql, cibles: string[], f: { cible?: string; etat?: string; q?: string }): Promise<LigneSuivi[]> {
  const rows = await sql`
    select s.id, s.statut, s.canal, s.gabarit, s.stop_motif, s.ligne_code as cible_code, l.nom as cible,
      e.siren, e.nom as entreprise, trim(coalesce(ct.prenom || ' ', '') || ct.nom) as contact, ct.email,
      count(x.id) filter (where x.canal = s.canal)::int as total,
      count(x.id) filter (where x.canal = s.canal and x.statut_envoi = 'envoye')::int as envoyes,
      coalesce(bool_or(x.statut_envoi = 'a_valider'), false) as a_valider,
      max(x.envoye_le) as dernier,
      min(x.planifie_le) filter (where x.statut_envoi = 'planifie') as prochain,
      max(x.ouvert_le) as ouvert,
      r.classe_reponse as reponse, r.repondu_le,
      coalesce(json_agg(json_build_object('id', x.id, 'canal', x.canal, 'etape', x.etape, 'objet', x.objet, 'corps', x.corps,
                                          'statut', x.statut_envoi, 'quand', coalesce(x.envoye_le, x.planifie_le))
                        order by x.etape, x.canal) filter (where x.id is not null), '[]') as messages
    from hub.sequences s
    join hub.contacts ct on ct.id = s.contact_id
    join hub.entreprises e on e.siren = ct.siren
    join hub.lignes l on l.code = s.ligne_code
    left join hub.echanges x on x.sequence_id = s.id and x.sens = 'sortant' and x.statut_envoi <> 'annule'
    left join lateral (select classe_reponse, repondu_le from hub.echanges r where r.contact_id = s.contact_id and r.sens = 'entrant'
                       order by r.repondu_le desc nulls last limit 1) r on true
    where s.ligne_code = any(${f.cible && cibles.includes(f.cible) ? [f.cible] : cibles})
      ${f.q ? sql`and (e.nom ilike ${"%" + f.q + "%"} or ct.nom ilike ${"%" + f.q + "%"} or ct.email ilike ${"%" + f.q + "%"})` : sql``}
    group by s.id, l.nom, e.siren, e.nom, ct.prenom, ct.nom, ct.email, r.classe_reponse, r.repondu_le
    order by greatest(max(x.envoye_le), r.repondu_le, s.cree_le) desc nulls last
    limit 300`;
  const lignes = rows.map((r) => ({ ...r, etat: etat(r as never) })) as unknown as LigneSuivi[];
  return f.etat ? lignes.filter((l) => l.etat === f.etat) : lignes;
}
