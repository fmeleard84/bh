import type postgres from "postgres";
import { sysSql } from "../db";
import { creerMission } from "./orchestrateur";

/**
 * Événements du directeur : message du propriétaire, mission terminée ou échouée, direction
 * créée… Chaque événement garantit qu'un tour du directeur est en attente ; les événements
 * accumulés pendant un tour sont traités ensemble au tour suivant (un seul tour en attente
 * par département, garanti par un index unique).
 */
type Sql = postgres.Sql;

export async function signaler(departementId: string, type: string, charge: Record<string, unknown> = {}, sql: Sql = sysSql()): Promise<void> {
  await sql`insert into mkt.evenements_directeur (departement_id, type, charge) values (${departementId}, ${type}, ${sql.json(charge as never)})`;
  await assurerTour(departementId, sql);
}

export async function assurerTour(departementId: string, sql: Sql = sysSql()): Promise<string | null> {
  const [deja] = await sql`select id from mkt.missions where departement_id = ${departementId} and type = 'tour_directeur' and statut in ('planned', 'queued')`;
  if (deja) return deja.id as string;
  try {
    return await creerMission({
      departementId, type: "tour_directeur", titre: "Tour du directeur", priorite: 80, essaisMax: 3, enFile: true,
      plafonds: { pas: 10, duree_s: 900 }, acteur: { type: "systeme", id: "evenements" },
    }, sql);
  } catch (e) {
    // Deux événements simultanés : l'autre a créé le tour, il traitera aussi celui-ci.
    if ((e as { code?: string }).code === "23505") return null;
    throw e;
  }
}
