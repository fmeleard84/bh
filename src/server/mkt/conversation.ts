import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import { ErreurDroit, ErreurMetier } from "./departements";
import { signaler } from "./evenements";

/**
 * Conversation avec le directeur. Un message du propriétaire est un événement : il déclenche un
 * tour du directeur, prioritaire, qui répond dans la conversation. Valider le profil fige la
 * version courante, qui devient la référence du directeur.
 */
type Sql = postgres.Sql;

async function estMembre(sql: Sql, userId: string, departementId: string, roles: string[]): Promise<boolean> {
  const [r] = await sql`select 1 from hub.utilisateurs u where u.id = ${userId} and u.actif and (u.super_admin or exists (
                          select 1 from mkt.membres m where m.departement_id = ${departementId} and m.utilisateur_id = u.id and m.role = any(${roles})))`;
  return !!r;
}

export async function envoyerMessage(user: Pick<SessionUser, "id">, departementId: string, contenu: string, sql: Sql = sysSql(), jeton?: string): Promise<boolean> {
  const texte = contenu.trim();
  if (!texte) throw new ErreurMetier("message vide");
  if (texte.length > 6000) throw new ErreurMetier("message trop long (6 000 caractères au plus)");
  if (!(await estMembre(sql, user.id, departementId, ["proprietaire", "approbateur"]))) throw new ErreurDroit("droit insuffisant");
  const [m] = await sql`insert into mkt.messages (departement_id, auteur, auteur_id, contenu, jeton)
                        values (${departementId}, 'proprietaire', ${user.id}, ${texte}, ${jeton?.slice(0, 64) || null})
                        on conflict do nothing returning id`;
  if (!m) return false; // même jeton : formulaire renvoyé, déjà enregistré
  await signaler(departementId, "message_proprietaire", { extrait: texte.slice(0, 200) }, sql);
  return true;
}

export async function validerProfil(user: Pick<SessionUser, "id">, departementId: string, sql: Sql = sysSql()): Promise<number> {
  if (!(await estMembre(sql, user.id, departementId, ["proprietaire"]))) throw new ErreurDroit("droit insuffisant");
  const version = await sql.begin(async (tx) => {
    const [p] = await tx`select id, version, valide_le from mkt.profils where departement_id = ${departementId} order by version desc limit 1 for update`;
    if (!p) throw new ErreurMetier("aucun profil");
    if (p.valide_le) return p.version as number;
    await tx`update mkt.profils set valide_le = now(), valide_par = ${user.id} where id = ${p.id}`;
    await tx`update mkt.directeurs set profil_reference_id = ${p.id} where departement_id = ${departementId}`;
    await journaliser(tx, { departementId, acteurType: "utilisateur", acteurId: user.id, action: "profil.valide", cibleType: "profil", cibleId: p.id, metadonnees: { version: p.version } });
    return p.version as number;
  });
  await signaler(departementId, "profil_valide", { version }, sql);
  return version;
}

/** État du directeur pour l'interface : travaille-t-il en ce moment ? */
export async function directeurAuTravail(departementId: string, sql: Sql = sysSql()): Promise<boolean> {
  const [r] = await sql`select 1 from mkt.missions where departement_id = ${departementId} and type = 'tour_directeur' and statut in ('queued', 'running') limit 1`;
  return !!r;
}
