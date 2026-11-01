import type postgres from "postgres";

/**
 * Journal d'audit append-only (mkt.audit). Écrit dans la même transaction que l'action
 * qu'il trace : une action sans trace n'existe pas, une trace sans action non plus.
 */
export interface EntreeAudit {
  departementId: string | null;
  acteurType: "utilisateur" | "directeur" | "agent" | "systeme";
  acteurId?: string | null;
  action: string;
  cibleType?: string;
  cibleId?: string;
  autorisationRef?: string | null;
  resultat?: string;
  metadonnees?: Record<string, unknown>;
}

export async function journaliser(sql: postgres.Sql | postgres.TransactionSql, e: EntreeAudit): Promise<void> {
  await sql`insert into mkt.audit (departement_id, acteur_type, acteur_id, action, cible_type, cible_id, autorisation_ref, resultat, metadonnees)
            values (${e.departementId}, ${e.acteurType}, ${e.acteurId ?? null}, ${e.action}, ${e.cibleType ?? null}, ${e.cibleId ?? null},
                    ${e.autorisationRef ?? null}, ${e.resultat ?? "ok"}, ${sql.json((e.metadonnees ?? {}) as never)})`;
}
