import type postgres from "postgres";
import { asUser, sysSql } from "../db";
import type { SessionUser } from "../auth";
import { versCode } from "../societe";
import { journaliser } from "./audit";

/**
 * Départements marketing (lot L1). Un département = une société de hub.societes, avec un
 * directeur, des membres et un profil versionné. Les lectures passent par la RLS (asUser) ;
 * les écritures par le propriétaire du schéma, après contrôle des droits ici même.
 * La connexion d'écriture est injectable pour les tests sur base jetable.
 */
export class ErreurDroit extends Error {}
export class ErreurMetier extends Error {}

type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;

export interface EntreeDepartement {
  societe: { code: string } | { nom: string; site?: string; presentation?: string };
  secteur?: string;
  objectifs?: string;
  description?: string;
  accent?: string;
}

export interface DepartementResume {
  id: string;
  societe_code: string;
  nom: string;
  site: string | null;
  secteur: string | null;
  statut: string;
  suspendu: boolean;
  accent: string | null;
  directeur_etat: string;
  profil_version: number | null;
  profil_valide: boolean;
  cree_le: Date;
}

const ACCENT = /^#[0-9a-fA-F]{6}$/;

async function estSuperAdmin(sql: Sql | Tx, userId: string): Promise<boolean> {
  const [u] = await sql`select super_admin from hub.utilisateurs where id = ${userId} and actif`;
  return !!u?.super_admin;
}

/** Peut créer le département d'une société existante : super-admin ou responsable d'une de ses cibles. */
async function peutPiloterSociete(sql: Sql | Tx, userId: string, code: string): Promise<boolean> {
  if (await estSuperAdmin(sql, userId)) return true;
  const [a] = await sql`select 1 from hub.acces_lignes a join hub.lignes l on l.code = a.ligne_code
                        where a.utilisateur_id = ${userId} and l.societe_code = ${code} and a.role = 'responsable'`;
  return !!a;
}

/** Peut gérer un département (suspendre, valider, régler) : super-admin ou propriétaire. */
export async function peutGerer(userId: string, departementId: string, sql: Sql | Tx = sysSql()): Promise<boolean> {
  if (await estSuperAdmin(sql, userId)) return true;
  const [m] = await sql`select 1 from mkt.membres where departement_id = ${departementId} and utilisateur_id = ${userId} and role = 'proprietaire'`;
  return !!m;
}

async function codeLibre(tx: Tx, nom: string): Promise<string> {
  const base = versCode(nom);
  for (let i = 1; i < 100; i++) {
    const code = i === 1 ? base : `${base.slice(0, 27)}_${i}`;
    const [x] = await tx`select 1 from hub.societes where code = ${code}`;
    if (!x) return code;
  }
  throw new ErreurMetier("impossible de trouver un code de société libre");
}

export async function creerDepartement(user: Pick<SessionUser, "id">, e: EntreeDepartement, sql: Sql = sysSql()): Promise<string> {
  if (e.accent && !ACCENT.test(e.accent)) throw new ErreurMetier("accent : couleur #rrggbb attendue");
  return sql.begin(async (tx) => {
    let code: string;
    if ("code" in e.societe) {
      code = e.societe.code;
      const [s] = await tx`select 1 from hub.societes where code = ${code}`;
      if (!s) throw new ErreurMetier(`société inconnue : ${code}`);
      if (!(await peutPiloterSociete(tx, user.id, code))) throw new ErreurDroit("droit insuffisant sur cette société");
    } else {
      if (!(await estSuperAdmin(tx, user.id))) throw new ErreurDroit("seul un administrateur crée une nouvelle société");
      const nom = e.societe.nom.trim();
      if (!nom) throw new ErreurMetier("nom de société obligatoire");
      code = await codeLibre(tx, nom);
      await tx`insert into hub.societes (code, nom, site, presentation, cree_par)
               values (${code}, ${nom}, ${e.societe.site?.trim() || null}, ${e.societe.presentation?.trim() || null}, ${user.id})`;
    }
    const [deja] = await tx`select id from mkt.departements where societe_code = ${code}`;
    if (deja) throw new ErreurMetier("cette société a déjà son département marketing");

    const [d] = await tx`insert into mkt.departements (societe_code, proprietaire_id, secteur, objectifs_initiaux, accent)
                         values (${code}, ${user.id}, ${e.secteur?.trim() || null}, ${e.objectifs?.trim() || null}, ${e.accent ?? null})
                         returning id`;
    await tx`insert into mkt.membres (departement_id, utilisateur_id, role) values (${d.id}, ${user.id}, 'proprietaire')`;
    await tx`insert into mkt.directeurs (departement_id) values (${d.id})`;
    const [p] = await tx`insert into mkt.profils (departement_id, version, description, cree_par_type, cree_par_id)
                         values (${d.id}, 1, ${e.description?.trim() || null}, 'proprietaire', ${user.id}) returning id`;
    await journaliser(tx, {
      departementId: d.id, acteurType: "utilisateur", acteurId: user.id, action: "departement.cree",
      cibleType: "departement", cibleId: d.id, metadonnees: { societe: code, profil: p.id },
    });
    return d.id as string;
  }) as Promise<string>;
}

const RESUME = (sql: Tx) => sql`
  select d.id, d.societe_code, s.nom, s.site, d.secteur, d.statut, d.suspendu, d.accent, d.cree_le,
         dir.etat as directeur_etat,
         p.version as profil_version, (p.valide_le is not null) as profil_valide
  from mkt.departements d
  join hub.societes s on s.code = d.societe_code
  join mkt.directeurs dir on dir.departement_id = d.id
  left join lateral (select version, valide_le from mkt.profils where departement_id = d.id order by version desc limit 1) p on true`;

export async function departementsVisibles(userId: string): Promise<DepartementResume[]> {
  return (await asUser(userId, (sql) => sql`${RESUME(sql)} where d.statut <> 'archive' order by s.nom`)) as unknown as DepartementResume[];
}

export async function departementParSociete(userId: string, societeCode: string): Promise<DepartementResume | null> {
  const [d] = await asUser(userId, (sql) => sql`${RESUME(sql)} where d.societe_code = ${societeCode}`);
  return (d as unknown as DepartementResume) ?? null;
}

export async function suspendre(user: Pick<SessionUser, "id">, departementId: string, motif: string, sql: Sql = sysSql()): Promise<void> {
  if (!motif.trim()) throw new ErreurMetier("motif obligatoire");
  await sql.begin(async (tx) => {
    if (!(await peutGerer(user.id, departementId, tx))) throw new ErreurDroit("droit insuffisant");
    await tx`update mkt.departements set suspendu = true, suspendu_motif = ${motif.trim()}, suspendu_le = now(), maj_le = now() where id = ${departementId}`;
    await tx`update mkt.directeurs set etat = 'suspendu' where departement_id = ${departementId}`;
    await journaliser(tx, { departementId, acteurType: "utilisateur", acteurId: user.id, action: "departement.suspendu", metadonnees: { motif } });
  });
}

export async function reprendre(user: Pick<SessionUser, "id">, departementId: string, sql: Sql = sysSql()): Promise<void> {
  await sql.begin(async (tx) => {
    if (!(await peutGerer(user.id, departementId, tx))) throw new ErreurDroit("droit insuffisant");
    await tx`update mkt.departements set suspendu = false, suspendu_motif = null, suspendu_le = null, maj_le = now() where id = ${departementId}`;
    await tx`update mkt.directeurs set etat = 'actif' where departement_id = ${departementId}`;
    await journaliser(tx, { departementId, acteurType: "utilisateur", acteurId: user.id, action: "departement.repris" });
  });
}

/** Arrêt d'urgence de toutes les directions (super-admin). Vérifié par mkt.arret_effectif(). */
export async function arretGlobal(user: Pick<SessionUser, "id">, actif: boolean, sql: Sql = sysSql()): Promise<void> {
  await sql.begin(async (tx) => {
    if (!(await estSuperAdmin(tx, user.id))) throw new ErreurDroit("réservé à l'administrateur");
    await tx`update mkt.reglages set valeur = ${tx.json(actif)}, maj_le = now() where cle = 'arret_global'`;
    await journaliser(tx, { departementId: null, acteurType: "utilisateur", acteurId: user.id, action: actif ? "arret_global.active" : "arret_global.leve" });
  });
}

export async function arretEffectif(departementId: string, sql: Sql | Tx = sysSql()): Promise<boolean> {
  const [r] = await sql`select mkt.arret_effectif(${departementId}) as arret`;
  return r.arret as boolean;
}

/**
 * Recommencer une direction depuis le début : missions, livrables, sources, conversation,
 * événements et décisions sont effacés ; le profil revient à la version saisie à la création ;
 * le journal d'audit est conservé (append-only) et trace la réinitialisation. Refusé tant
 * qu'une mission est en cours d'exécution (la suspendre ou attendre sa fin).
 */
export async function reinitialiser(user: Pick<SessionUser, "id">, departementId: string, sql: Sql = sysSql()): Promise<void> {
  await sql.begin(async (tx) => {
    if (!(await peutGerer(user.id, departementId, tx))) throw new ErreurDroit("droit insuffisant");
    const [enCours] = await tx`select count(*)::int as n from mkt.missions where departement_id = ${departementId} and statut = 'running'`;
    if (enCours.n) throw new ErreurMetier(`${enCours.n} mission(s) en cours d'exécution : attendez leur fin ou suspendez la direction`);
    const [n] = await tx`select (select count(*) from mkt.missions where departement_id = ${departementId})::int as missions,
                                (select count(*) from mkt.messages where departement_id = ${departementId})::int as messages`;
    await tx`delete from mkt.sources where departement_id = ${departementId}`;
    await tx`delete from mkt.decisions where departement_id = ${departementId}`;
    await tx`delete from mkt.evenements_directeur where departement_id = ${departementId}`;
    await tx`delete from mkt.messages where departement_id = ${departementId}`;
    await tx`delete from mkt.missions where departement_id = ${departementId}`;
    await tx`delete from mkt.affectations where departement_id = ${departementId}`;
    await tx`update mkt.directeurs set profil_reference_id = null, strategie_reference_id = null, etat = 'actif' where departement_id = ${departementId}`;
    await tx`delete from mkt.profils where departement_id = ${departementId} and version > 1`;
    await tx`update mkt.departements set statut = 'discovery', suspendu = false, suspendu_motif = null, suspendu_le = null, maj_le = now() where id = ${departementId}`;
    await journaliser(tx, { departementId, acteurType: "utilisateur", acteurId: user.id, action: "departement.reinitialise", metadonnees: n });
  });
}
