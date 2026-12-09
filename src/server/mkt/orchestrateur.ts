import { hostname } from "node:os";
import type postgres from "postgres";
import { sysSql } from "../db";
import { journaliser } from "./audit";

/**
 * Orchestrateur des missions (lot L2, docs/marketing-department/PROJECT_ARCHITECTURE.md §4).
 *
 * - L'état vit en base (mkt.missions) ; Redis ne porte que des réveils (`reveiller`).
 * - Un worker prend une mission par un bail qu'il renouvelle ; perdu, il cesse d'écrire.
 * - Chaque étape (appel de modèle, d'outil, calcul) est enregistrée sous une clé : une reprise
 *   renvoie le résultat enregistré au lieu de rejouer l'étape.
 * - Les erreurs sont classées : transitoire (nouvel essai avec délai croissant), définitive
 *   (échec, visible dans la file morte), bloquante (prérequis, plafond, accès : « blocked »).
 * Toutes les fonctions prennent la connexion propriétaire en paramètre (tests sur base jetable).
 */
type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;

export const STATUTS_FINAUX = ["succeeded", "rejected", "cancelled", "expired"] as const;
const BAIL_S = 120;
const BATTEMENT_MS = 30_000;
const DELAI_ESSAI_S = 60;

export class ErreurTransitoire extends Error {}
export class ErreurDefinitive extends Error {}
/** Prérequis manquant, plafond atteint, accès plateforme absent : la mission attend une action. */
export class ErreurBloquante extends Error {
  constructor(message: string, readonly code = "bloque") { super(message); }
}
export class ErreurPlafond extends ErreurBloquante {
  constructor(message: string) { super(message, "plafond"); }
}
export class BailPerdu extends Error {}
class ArretDemande extends Error {}

export interface Plafonds { pas?: number; jetons?: number; cout_cents?: number; duree_s?: number }
export interface Mission {
  id: string; departement_id: string; parent_id: string | null; type: string; cle: string | null; titre: string;
  brief: Record<string, unknown>; criteres_acceptation: unknown[]; outils_accordes: string[]; contexte: Record<string, unknown>;
  resultat: unknown; priorite: number; statut: string; motif_statut: string | null; attend: Attente | null;
  essais: number; essais_max: number; plafonds: Plafonds; consommation: { pas: number; jetons: number; cout_cents: number };
  lease_par: string | null; echeance: Date | null;
}
export type Attente = { type: "echeance"; le: string } | { type: "missions"; ids: string[] } | { type: "evenement"; nom: string };

export interface Acteur { type: "utilisateur" | "directeur" | "agent" | "systeme"; id?: string | null }

// ─── Réveils ────────────────────────────────────────────────────────────────
type Reveil = (missionId: string, delaiMs?: number) => Promise<void>;
// Par défaut : un travail BullMQ « executer » (web comme worker). Un réveil en double est sans
// effet : la mission n'est prise que si elle est encore en file.
// Les tours du directeur ont leur propre file : une réponse au propriétaire n'attend jamais
// derrière les missions longues des spécialistes.
let reveilleur: Reveil = async (missionId, delaiMs = 0) => {
  const { queue } = await import("../queue");
  const [m] = await sysSql()`select type from mkt.missions where id = ${missionId}`;
  const file = m?.type === "tour_directeur" ? "mkt-directeur" : "mkt";
  await queue(file).add("executer", { missionId }, { delay: delaiMs, attempts: 1, removeOnComplete: 1000, removeOnFail: 1000 });
};
/** Remplace le réveil (tests : fonction vide, aucune dépendance à Redis). */
export function brancherReveil(fn: Reveil) { reveilleur = fn; }
const reveiller: Reveil = (id, delai) => reveilleur(id, delai).catch(() => {});
/** Réveil explicite d'une mission (après une transition faite hors de l'orchestrateur). */
export const reveillerMission = (id: string, delaiMs?: number) => reveiller(id, delaiMs);

// ─── Création et transitions ───────────────────────────────────────────────
export interface NouvelleMission {
  departementId: string; type: string; titre: string; cle?: string; parentId?: string; affectationId?: string;
  brief?: Record<string, unknown>; criteres?: unknown[]; outils?: string[]; contexte?: Record<string, unknown>;
  priorite?: number; plafonds?: Plafonds; essaisMax?: number; planifieeLe?: Date; echeance?: Date;
  dependDe?: string[]; enFile?: boolean; acteur: Acteur;
}

/** Crée une mission (idempotent si `cle` est donnée) et la met en file si demandé. Renvoie son id. */
export async function creerMission(m: NouvelleMission, sql: Sql = sysSql()): Promise<string> {
  const id = await sql.begin(async (tx) => {
    if (m.cle) {
      const [x] = await tx`select id from mkt.missions where departement_id = ${m.departementId} and cle = ${m.cle}`;
      if (x) return x.id as string;
    }
    const [r] = await tx`
      insert into mkt.missions (departement_id, parent_id, affectation_id, type, cle, titre, brief, criteres_acceptation,
                                outils_accordes, contexte, priorite, plafonds, essais_max, planifiee_le, echeance, cree_par_type, cree_par_id)
      values (${m.departementId}, ${m.parentId ?? null}, ${m.affectationId ?? null}, ${m.type}, ${m.cle ?? null}, ${m.titre},
              ${tx.json((m.brief ?? {}) as never)}, ${tx.json((m.criteres ?? []) as never)}, ${m.outils ?? []},
              ${tx.json((m.contexte ?? {}) as never)}, ${m.priorite ?? 50}, ${tx.json((m.plafonds ?? {}) as never)},
              ${m.essaisMax ?? 3}, ${m.planifieeLe ?? null}, ${m.echeance ?? null}, ${m.acteur.type}, ${m.acteur.id ?? null})
      returning id`;
    for (const d of m.dependDe ?? []) {
      await tx`insert into mkt.mission_dependances (mission_id, depend_de) values (${r.id}, ${d})`;
    }
    await tx`insert into mkt.mission_transitions (mission_id, departement_id, de, vers, acteur_type, acteur_id, motif)
             values (${r.id}, ${m.departementId}, 'draft', 'planned', ${m.acteur.type}, ${m.acteur.id ?? null}, 'création')`;
    if (m.enFile) await transition(tx, r.id, "queued", m.acteur, "mise en file");
    await journaliser(tx, { departementId: m.departementId, acteurType: m.acteur.type, acteurId: m.acteur.id, action: "mission.creee",
      cibleType: "mission", cibleId: r.id, metadonnees: { type: m.type, titre: m.titre } });
    return r.id as string;
  });
  if (m.enFile) await reveiller(id, m.planifieeLe ? Math.max(0, m.planifieeLe.getTime() - Date.now()) : 0);
  return id;
}

/** Transition contrôlée par la base. `de` : n'agit que si la mission est encore dans cet état. */
export async function transition(sql: Sql | Tx, missionId: string, vers: string, acteur: Acteur, motif?: string, de?: string): Promise<boolean> {
  const [r] = await sql`select mkt.transition(${missionId}, ${vers}, ${acteur.type}, ${acteur.id ?? null}, ${motif ?? null}, ${de ?? null}) as ok`;
  return r.ok as boolean;
}

export async function mettreEnFile(missionId: string, acteur: Acteur, sql: Sql = sysSql()): Promise<void> {
  await transition(sql, missionId, "queued", acteur, "mise en file");
  await reveiller(missionId);
}

// ─── Prise d'une mission ───────────────────────────────────────────────────
export function identifiantWorker(): string {
  return `${hostname()}:${process.pid}`;
}

/**
 * Prend une mission prête (ou celle demandée) sous bail : en file, délai d'essai passé,
 * dépendances réussies, département ni suspendu ni arrêté, concurrence du département non atteinte.
 * Deux workers ne prennent jamais la même mission (FOR UPDATE SKIP LOCKED).
 */
export async function prendre(worker: string, sql: Sql = sysSql(), missionId?: string): Promise<Mission | null> {
  return sql.begin(async (tx) => {
    // Prises sérialisées : sans ce verrou, des prises simultanées comptent chacune les missions
    // en cours avant que les autres ne soient enregistrées, et dépassent la concurrence (vu en production).
    await tx`select pg_advisory_xact_lock(hashtext('mkt:prise'))`;
    const [c] = await tx`
      select m.id from mkt.missions m
      where m.statut = 'queued'
        ${missionId ? tx`and m.id = ${missionId}` : tx``}
        and (m.prochain_essai_le is null or m.prochain_essai_le <= now())
        and (m.planifiee_le is null or m.planifiee_le <= now())
        and not mkt.arret_effectif(m.departement_id)
        and not exists (select 1 from mkt.mission_dependances d join mkt.missions x on x.id = d.depend_de
                        where d.mission_id = m.id and x.statut <> 'succeeded')
        -- Un seul tour du directeur à la fois par département (il décide sur un état à jour) ;
        -- les tours ne prennent pas de place aux spécialistes, bornés par la concurrence du département.
        and (m.type <> 'tour_directeur' or not exists (select 1 from mkt.missions t where t.departement_id = m.departement_id
                                                       and t.type = 'tour_directeur' and t.statut = 'running'))
        and (m.type = 'tour_directeur' or (select count(*) from mkt.missions r where r.departement_id = m.departement_id
                                           and r.statut = 'running' and r.type <> 'tour_directeur')
            < (select (valeur #>> '{}')::int from mkt.reglages where cle = 'concurrence_departement'))
      order by m.priorite desc, m.cree_le
      for update skip locked
      limit 1`;
    if (!c) return null;
    await transition(tx, c.id, "running", { type: "systeme", id: worker }, "prise par le worker", "queued");
    const [m] = await tx`update mkt.missions set lease_par = ${worker}, lease_jusqu_a = now() + make_interval(secs => ${BAIL_S}),
                                essais = essais + 1, prochain_essai_le = null
                         where id = ${c.id} returning *`;
    return m as unknown as Mission;
  }) as Promise<Mission | null>;
}

// ─── Contexte d'exécution ──────────────────────────────────────────────────
export interface Contexte {
  mission: Mission;
  runId: string;
  signal: AbortSignal;
  /** Étape enregistrée : rejouée depuis la base si elle a déjà réussi pour cette mission. */
  etape<T>(cle: string, def: { type: "modele" | "outil" | "controle" | "calcul"; nom: string; entree?: unknown }, fn: () => Promise<EtapeResultat<T>>): Promise<T>;
  /** Vérifie l'arrêt d'urgence, la suspension et le bail ; lève si l'exécution doit cesser. */
  verifier(): Promise<void>;
}
export interface EtapeResultat<T> { sortie: T; jetons?: number; cout_cents?: number; modele?: string }

export type Issue =
  | { statut: "succeeded"; resultat?: unknown }
  | { statut: "waiting"; attend: Attente; motif?: string };

export type Executeur = (ctx: Contexte) => Promise<Issue>;
const executeurs = new Map<string, Executeur>();
export function enregistrerExecuteur(type: string, fn: Executeur) { executeurs.set(type, fn); }

export async function ouvrirRun(m: Mission, worker: string, sql: Sql = sysSql()): Promise<string> {
  const [r] = await sql`insert into mkt.runs (departement_id, mission_id, essai, worker) values (${m.departement_id}, ${m.id}, ${m.essais}, ${worker}) returning id`;
  return r.id as string;
}

export function contexte(m: Mission, runId: string, worker: string, sql: Sql = sysSql(), signal: AbortSignal = new AbortController().signal): Contexte {
  let rang = 0;
  const debut = Date.now();
  const plafonds = m.plafonds ?? {};
  const ctx: Contexte = {
    mission: m, runId, signal,
    async verifier() {
      if (signal.aborted) throw new BailPerdu("bail perdu");
      const [r] = await sql`select mkt.arret_effectif(${m.departement_id}) as arret,
                                   (select lease_par from mkt.missions where id = ${m.id}) as bail`;
      if (r.bail !== worker) throw new BailPerdu("bail repris par un autre worker");
      if (r.arret) throw new ArretDemande("arrêt d'urgence ou département suspendu");
      if (plafonds.duree_s && (Date.now() - debut) / 1000 > plafonds.duree_s) throw new ErreurPlafond(`durée maximale de ${plafonds.duree_s} s atteinte`);
    },
    async etape(cle, def, fn) {
      const [deja] = await sql`select sortie from mkt.run_etapes where mission_id = ${m.id} and cle = ${cle} and statut = 'terminee'`;
      if (deja) return deja.sortie;
      await ctx.verifier();
      const conso = m.consommation;
      if (plafonds.pas && conso.pas >= plafonds.pas) throw new ErreurPlafond(`plafond de ${plafonds.pas} étapes atteint`);
      const t0 = Date.now();
      const [{ n }] = await sql`select coalesce(max(rang), 0)::int as n from mkt.run_etapes where run_id = ${runId}`;
      rang = Math.max(rang, n) + 1;
      try {
        const r = await fn();
        const jetons = r.jetons ?? 0, cout = r.cout_cents ?? 0;
        await sql.begin(async (tx) => {
          const [bail] = await tx`select lease_par from mkt.missions where id = ${m.id} for update`;
          if (bail?.lease_par !== worker) throw new BailPerdu("bail perdu avant l'enregistrement de l'étape");
          await tx`insert into mkt.run_etapes (run_id, mission_id, departement_id, rang, cle, type, nom, entree, sortie, modele, jetons, cout_cents, duree_ms, statut)
                   values (${runId}, ${m.id}, ${m.departement_id}, ${rang}, ${cle}, ${def.type}, ${def.nom}, ${tx.json((def.entree ?? null) as never)},
                           ${tx.json((r.sortie ?? null) as never)}, ${r.modele ?? null}, ${jetons}, ${cout}, ${Date.now() - t0}, 'terminee')`;
          conso.pas += 1; conso.jetons += jetons; conso.cout_cents += cout;
          await tx`update mkt.missions set consommation = ${tx.json(conso as never)}, maj_le = now() where id = ${m.id}`;
          await tx`update mkt.runs set jetons = jetons + ${jetons}, cout_cents = cout_cents + ${cout} where id = ${runId}`;
        });
        if (plafonds.jetons && conso.jetons > plafonds.jetons) throw new ErreurPlafond(`plafond de ${plafonds.jetons} jetons dépassé`);
        if (plafonds.cout_cents && conso.cout_cents > plafonds.cout_cents) throw new ErreurPlafond(`plafond de coût (${plafonds.cout_cents} centimes) dépassé`);
        return r.sortie;
      } catch (e) {
        if (!(e instanceof BailPerdu) && !(e instanceof ErreurPlafond)) {
          await sql`insert into mkt.run_etapes (run_id, mission_id, departement_id, rang, cle, type, nom, entree, statut, erreur, duree_ms)
                    values (${runId}, ${m.id}, ${m.departement_id}, ${rang}, ${cle}, ${def.type}, ${def.nom}, ${sql.json((def.entree ?? null) as never)},
                            'echec', ${String((e as Error).message).slice(0, 2000)}, ${Date.now() - t0})`.catch(() => {});
        }
        throw e;
      }
    },
  };
  return ctx;
}

// ─── Exécution complète d'une mission prise ────────────────────────────────
export async function executer(m: Mission, worker: string, sql: Sql = sysSql()): Promise<string> {
  const fn = executeurs.get(m.type);
  const runId = await ouvrirRun(m, worker, sql);
  const abandon = new AbortController();
  const battement = setInterval(async () => {
    const r = await sql`update mkt.missions set lease_jusqu_a = now() + make_interval(secs => ${BAIL_S})
                        where id = ${m.id} and lease_par = ${worker} and statut = 'running' returning 1`.catch(() => []);
    if (!r.length) abandon.abort();
  }, BATTEMENT_MS);
  const systeme: Acteur = { type: "systeme", id: worker };
  const finRun = (statut: string, code?: string, erreur?: string) =>
    sql`update mkt.runs set statut = ${statut}, fin_le = now(), erreur_code = ${code ?? null}, erreur = ${erreur?.slice(0, 2000) ?? null} where id = ${runId}`;
  try {
    if (!fn) throw new ErreurDefinitive(`aucun exécuteur pour le type « ${m.type} »`);
    const issue = await fn(contexte(m, runId, worker, sql, abandon.signal));
    if (abandon.signal.aborted) throw new BailPerdu("bail perdu");
    await sql.begin(async (tx) => {
      // On ne conclut que si l'on détient encore le bail : sinon la mission a été reprise ailleurs.
      const [b] = await tx`select lease_par, statut from mkt.missions where id = ${m.id} for update`;
      if (b.lease_par !== worker || b.statut !== "running") throw new BailPerdu("bail perdu avant la conclusion");
      if (issue.statut === "succeeded") {
        await tx`update mkt.missions set resultat = ${tx.json((issue.resultat ?? null) as never)} where id = ${m.id}`;
        await transition(tx, m.id, "succeeded", systeme, "terminée", "running");
      } else {
        await tx`update mkt.missions set attend = ${tx.json(issue.attend as never)} where id = ${m.id}`;
        await transition(tx, m.id, "waiting", systeme, issue.motif ?? "en attente", "running");
      }
    });
    await finRun(issue.statut === "succeeded" ? "termine" : "attente");
    if (issue.statut === "succeeded") await reveillerDependants(m.id, sql);
    return issue.statut;
  } catch (e) {
    const msg = (e as Error).message;
    if (e instanceof BailPerdu) {
      await finRun("interrompu", "bail_perdu", msg);
      return "bail_perdu";
    }
    if (e instanceof ArretDemande) {
      await transition(sql, m.id, "paused", systeme, msg, "running");
      await finRun("interrompu", "arret", msg);
      return "paused";
    }
    if (e instanceof ErreurBloquante) {
      await transition(sql, m.id, "blocked", systeme, msg, "running");
      await finRun("echec", e.code, msg);
      // Un spécialiste arrêté ne doit pas laisser le propriétaire croire que « l'équipe avance » : le directeur est prévenu.
      if (m.type === "agent" && m.departement_id) {
        const { signaler } = await import("./evenements");
        await signaler(m.departement_id, "mission_bloquee", { mission_id: m.id, titre: m.titre, agent: (m.contexte as { agent_slug?: string } | null)?.agent_slug ?? null, motif: msg }, sql).catch(() => {});
      }
      return "blocked";
    }
    const transitoire = !(e instanceof ErreurDefinitive);
    if (transitoire && m.essais < m.essais_max) {
      const delai = DELAI_ESSAI_S * 2 ** (m.essais - 1);
      await sql.begin(async (tx) => {
        await tx`update mkt.missions set prochain_essai_le = now() + make_interval(secs => ${delai}) where id = ${m.id}`;
        await transition(tx, m.id, "queued", systeme, `nouvel essai dans ${delai} s : ${msg}`.slice(0, 500), "running");
      });
      await finRun("echec", "transitoire", msg);
      await reveiller(m.id, delai * 1000);
      return "queued";
    }
    await transition(sql, m.id, "failed", systeme, msg.slice(0, 500), "running");
    await finRun("echec", transitoire ? "essais_epuises" : "definitive", msg);
    if (m.type === "agent" && m.departement_id) {
      const { signaler } = await import("./evenements");
      await signaler(m.departement_id, "mission_bloquee", { mission_id: m.id, titre: m.titre, agent: (m.contexte as { agent_slug?: string } | null)?.agent_slug ?? null, motif: msg }, sql).catch(() => {});
    }
    return "failed";
  } finally {
    clearInterval(battement);
  }
}

async function reveillerDependants(missionId: string, sql: Sql) {
  const ids = await sql`select d.mission_id from mkt.mission_dependances d join mkt.missions m on m.id = d.mission_id
                        where d.depend_de = ${missionId} and m.statut = 'queued'`;
  for (const r of ids) await reveiller(r.mission_id);
}

/** Prend puis exécute une mission (celle demandée, sinon la plus prioritaire). */
export async function traiter(worker: string, sql: Sql = sysSql(), missionId?: string): Promise<string | null> {
  const m = await prendre(worker, sql, missionId);
  if (!m) return null;
  return executer(m, worker, sql);
}

// ─── Réconciliation (toutes les minutes) ───────────────────────────────────
export interface BilanReconciliation { baux_expires: number; reveillees: number; bloquees: number; expirees: number; a_reveiller: number }

/**
 * Remet le monde d'aplomb après une panne ou une perte de Redis :
 * baux expirés rendus à la file (ou en échec si les essais sont épuisés), attentes satisfaites
 * réveillées, dépendants d'une mission échouée bloqués, échéances dépassées expirées,
 * et un réveil émis pour chaque mission prête.
 */
export async function reconcilier(sql: Sql = sysSql()): Promise<BilanReconciliation> {
  const systeme: Acteur = { type: "systeme", id: "reconciliateur" };
  const bilan: BilanReconciliation = { baux_expires: 0, reveillees: 0, bloquees: 0, expirees: 0, a_reveiller: 0 };

  for (const m of await sql`select id, essais, essais_max from mkt.missions where statut = 'running' and lease_jusqu_a < now()`) {
    await sql.begin(async (tx) => {
      await tx`update mkt.runs set statut = 'interrompu', fin_le = now(), erreur_code = 'bail_expire' where mission_id = ${m.id} and statut = 'en_cours'`;
      const ok = m.essais < m.essais_max
        ? await transition(tx, m.id, "queued", systeme, "bail expiré : worker interrompu, reprise", "running")
        : await transition(tx, m.id, "failed", systeme, "bail expiré, essais épuisés", "running");
      if (ok) bilan.baux_expires++;
    });
  }

  // Missions mises en pause par un arrêt d'urgence ou une suspension, désormais levés.
  for (const m of await sql`select id from mkt.missions where statut = 'paused' and motif_statut like 'arrêt%'
                            and not mkt.arret_effectif(departement_id)`) {
    if (await transition(sql, m.id, "queued", systeme, "arrêt levé : reprise", "paused")) bilan.reveillees++;
  }

  for (const m of await sql`select id, attend from mkt.missions where statut = 'waiting' and attend is not null`) {
    const a = m.attend as Attente;
    let pret = false;
    if (a.type === "echeance") pret = new Date(a.le) <= new Date();
    if (a.type === "missions") {
      const [r] = await sql`select count(*)::int as restantes from mkt.missions where id = any(${a.ids}) and not (statut = any(${[...STATUTS_FINAUX, "failed"]}))`;
      pret = r.restantes === 0;
    }
    if (pret && (await transition(sql, m.id, "queued", systeme, "attente satisfaite", "waiting"))) bilan.reveillees++;
  }

  for (const m of await sql`
      select distinct m.id, x.statut as dep_statut, x.titre as dep_titre from mkt.missions m
      join mkt.mission_dependances d on d.mission_id = m.id join mkt.missions x on x.id = d.depend_de
      where m.statut in ('queued', 'planned') and x.statut in ('failed', 'cancelled', 'rejected', 'expired')`) {
    if (await transition(sql, m.id, "blocked", systeme, `dépendance « ${m.dep_titre} » en ${m.dep_statut}`)) bilan.bloquees++;
  }

  for (const m of await sql`select id, statut from mkt.missions where echeance < now() and statut in ('queued', 'waiting', 'awaiting_approval')`) {
    if (await transition(sql, m.id, "expired", systeme, "échéance dépassée", m.statut)) bilan.expirees++;
  }

  const prets = await sql`
    select m.id from mkt.missions m
    where m.statut = 'queued' and (m.prochain_essai_le is null or m.prochain_essai_le <= now())
      and (m.planifiee_le is null or m.planifiee_le <= now()) and not mkt.arret_effectif(m.departement_id)
      and not exists (select 1 from mkt.mission_dependances d join mkt.missions x on x.id = d.depend_de
                      where d.mission_id = m.id and x.statut <> 'succeeded')
    order by m.priorite desc, m.cree_le limit 200`;
  for (const r of prets) await reveiller(r.id);
  bilan.a_reveiller = prets.length;
  return bilan;
}

/** File morte : missions échouées ou bloquées, pour le pilotage. */
export async function fileMorte(sql: Sql = sysSql()) {
  return sql`select m.id, m.departement_id, s.nom as societe, m.type, m.titre, m.statut, m.motif_statut, m.essais, m.maj_le
             from mkt.missions m join mkt.departements d on d.id = m.departement_id join hub.societes s on s.code = d.societe_code
             where m.statut in ('failed', 'blocked') order by m.maj_le desc limit 100`;
}
