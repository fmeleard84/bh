import { defautsAllegations } from "../flux/allegations";
import type postgres from "postgres";
import { sysSql } from "../db";
import { synchroniserRedaction } from "./redaction";
import { synchroniserProspection } from "./leads";
import { assurerAnalyse } from "./analyse";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import type { Livrable } from "./controles";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { signaler } from "./evenements";
import { annoncer } from "./annonces";
import { creerMission, enregistrerExecuteur, ErreurBloquante, type Contexte, type Issue } from "./orchestrateur";
import { reserverBudget } from "./strategie";
import { graineDe } from "./simulateur-linkedin";
import { estQualifie, leadSimule, plateforme, type IdPlateforme, type PlanGenerique, type ReglesArret } from "./plateformes";
import { codeCampagne, connexionLive, lienSuivi } from "./connexions-regies";
import { cablageIgnore, verifierCablage, type Cablage } from "./cablage";
import * as li from "./regie-linkedin";
import * as g from "./regie-google";
import * as o from "./regie-chatgpt";
import { depenseMois, horsPlafond, NOM_PORTEE, plafonds, poserChezOpenai, reglerPlafond, type PorteePlafond } from "./plafonds-pub";
import { jetonValide } from "./jetons-regies";

/**
 * Campagnes (lots L9 à L11), communes à toutes les régies (LinkedIn Ads, Google Ads, publicité
 * ChatGPT : voir plateformes.ts). L'expert de la régie propose un plan ; le code le valide contre les
 * règles de la plateforme et le plafond du canal ; chaque campagne devient une demande de dépense
 * à périmètre ; après approbation, une mission durable réserve le budget, crée, relit et active la
 * campagne sur la régie (simulateur en mode simulation), chaque action étant idempotente. Le
 * simulateur avance jour par jour ; les règles d'arrêt mettent en pause sans attendre personne
 * (action couverte par l'approbation) ; la fin de campagne déclenche le bilan du directeur.
 */
type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;

let connexion: () => Sql = sysSql;
/** Tests : connexion de la base jetable pour l'exécuteur de campagne. */
export function brancherConnexionCampagnes(f: () => Sql) { connexion = f; }

const MINUTES_PAR_JOUR = () => Number(process.env.MKT_SIM_MINUTES_PAR_JOUR ?? 10);

// ─── Contrôles du plan ─────────────────────────────────────────────────────

export function controlerPlan(l: Livrable, plafondMensuelEur: number | null, idPlateforme: IdPlateforme = "linkedin_ads"): string[] {
  const P = plateforme(idPlateforme);
  const plans = (l.donnees?.campagnes as PlanGenerique[] | undefined) ?? [];
  const problemes: string[] = [];
  if (!plans.length) problemes.push("Aucune campagne proposée.");
  let mensuel = 0;
  for (const c of plans) {
    for (const e of P.valider(c)) problemes.push(`Campagne « ${c.nom || "?"} » refusée par ${P.nom} : ${e}.`);
    for (const cr of c.creations ?? []) {
      for (const d of defautsAllegations(Object.values(cr).flat().filter((v) => typeof v === "string").join("\n"))) problemes.push(`Campagne « ${c.nom || "?"} », annonce « ${String(cr.titre ?? cr.texte ?? "").slice(0, 40)} » : ${d}.`);
    }
    mensuel += c.budget_quotidien_eur * Math.min(c.duree_jours, 30);
  }
  if (plafondMensuelEur !== null && mensuel > plafondMensuelEur * 1.001) {
    problemes.push(`Dépense prévue de ${Math.round(mensuel)} € sur un mois, au-delà du plafond du canal (${plafondMensuelEur} €/mois) fixé par la stratégie validée.`);
  }
  return problemes;
}

/**
 * Plafond mensuel (€) du canal de la stratégie validée qui utilise cette régie : le canal dont les
 * moyens la déclarent, sinon celui dont le nom la désigne.
 */
export async function plafondCanal(sql: Sql | Tx, dep: string, idPlateforme: IdPlateforme): Promise<{ canal: string; plafond: number } | null> {
  const P = plateforme(idPlateforme);
  const [s] = await sql`select contenu->'canaux_retenus' as canaux from mkt.strategies where departement_id = ${dep} and statut = 'validee' order by version desc limit 1`;
  const canaux = ((s?.canaux ?? []) as { canal: string; moyens?: string[] }[]);
  const choisi = canaux.find((c) => c.moyens?.includes(idPlateforme)) ?? canaux.find((c) => P.motCanal.test(c.canal));
  const allocations = await sql`select canal, montant_cents::int as c from mkt.budget_mouvements where departement_id = ${dep} and type = 'allocation' order by montant_cents desc`;
  const a = allocations.find((x) => x.canal === choisi?.canal) ?? allocations.find((x) => P.motCanal.test(x.canal));
  return a ? { canal: a.canal, plafond: a.c / 100 } : null;
}
export const plafondLinkedin = (sql: Sql | Tx, dep: string) => plafondCanal(sql, dep, "linkedin_ads");

// ─── Plan accepté → campagnes proposées, chacune avec sa demande de dépense ─

export async function proposerCampagnes(sql: Sql, m: { id: string; departement_id: string }, l: Livrable, idPlateforme: IdPlateforme = "linkedin_ads"): Promise<number> {
  const dep = m.departement_id;
  const P = plateforme(idPlateforme);
  const [deja] = await sql`select 1 from mkt.campagnes where mission_id = ${m.id} limit 1`;
  if (deja) return 0;
  const p = await plafondCanal(sql, dep, idPlateforme);
  const plans = (l.donnees?.campagnes as PlanGenerique[] | undefined) ?? [];
  // Compte réel connecté et actif : la campagne sera créée sur la vraie régie. Sinon, simulateur.
  const live = REELLES.includes(idPlateforme) ? await connexionLive(sql, dep, idPlateforme) : null;
  const reel = live?.statut === "active";
  await sql.begin(async (tx) => {
    const [cx] = reel ? [{ id: live!.id }]
      : await tx`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle)
                 values (${dep}, ${idPlateforme}, 'simulation', ${`SIM-${dep.slice(0, 8)}`}, ${`Compte ${P.nom} (simulateur)`})
                 on conflict (departement_id, fournisseur, compte_externe) do update set statut = 'active' returning id`;
    const mode = reel ? "live" : "simulation";
    const compte = reel ? live!.compte_externe : `SIM-${dep.slice(0, 8)}`;
    for (const c of plans) {
      const total = c.budget_quotidien_eur * c.duree_jours;
      const [a] = await tx`insert into mkt.approbations (departement_id, type, objet_type, titre, perimetre, montant_cents, valide_du, valide_au, demandee_par_type, justification)
        values (${dep}, 'depense', 'campagne', ${`Campagne ${P.nom} « ${c.nom} »`},
                ${tx.json({ plateforme: idPlateforme, mode, compte, campagne: c.nom, canal: p?.canal ?? P.nom,
                            budget_quotidien_eur: c.budget_quotidien_eur, duree_jours: c.duree_jours, budget_total_eur: total,
                            actions: ["creer", "activer", "mettre_en_pause"], regles_arret: c.regles_arret } as never)},
                ${Math.round(total * 100)}, now(), now() + make_interval(days => ${c.duree_jours + 14}), 'directeur', ${`Objectif : ${c.objectif}`})
        returning id`;
      // La cible de qualification (Google, ChatGPT) voyage avec le ciblage : c'est elle qui juge les leads.
      const ciblage = c.cible_qualification ? { ...c.ciblage, cible_qualification: c.cible_qualification } : c.ciblage;
      await tx`insert into mkt.campagnes (departement_id, connexion_id, mission_id, approbation_id, plateforme, nom, objectif, ciblage, creations, regles_arret,
                                          budget_quotidien_cents, duree_jours, audience_estimee, simulation, objectif_regie, estimation)
               values (${dep}, ${cx.id}, ${m.id}, ${a.id}, ${idPlateforme}, ${c.nom}, ${c.objectif}, ${tx.json(ciblage as never)}, ${tx.json(c.creations as never)},
                       ${tx.json(c.regles_arret as never)}, ${Math.round(c.budget_quotidien_eur * 100)}, ${c.duree_jours}, ${Number(c.estimation?.audience) || P.audience(c)}, ${!reel},
                       ${reel ? OBJECTIF_REEL[idPlateforme] : null}, ${c.estimation ? tx.json(c.estimation as never) : null})`;
    }
    await journaliser(tx, { departementId: dep, acteurType: "directeur", action: "campagnes.proposees", metadonnees: { nombre: plans.length, plateforme: idPlateforme, mode } });
  });
  await signaler(dep, "campagne_proposee", { nombre: plans.length, plateforme: idPlateforme }, sql);
  // L'expert peut ajuster le plafond publicitaire de sa régie, sous le maximum du propriétaire.
  const plafondPropose = Number((l.donnees as { plafond_compte_mensuel_eur?: number } | undefined)?.plafond_compte_mensuel_eur ?? 0);
  if (plafondPropose > 0) {
    await reglerPlafond(sql, dep, idPlateforme, { courantEur: plafondPropose, motif: `proposé avec le plan « ${plans[0]?.nom ?? ""} »` }, { type: "agent", id: m.id })
      .catch((e) => journaliser(sql, { departementId: dep, acteurType: "agent", acteurId: m.id, action: "plafond_pub.refuse", resultat: "refuse", metadonnees: { motif: (e as Error).message } }));
  }
  return plans.length;
}

// ─── Décisions du propriétaire ─────────────────────────────────────────────

/**
 * Approbation de la dépense. Pour une campagne réelle, LinkedIn exige que l'annonceur confirme qu'il
 * ne s'agit pas de publicité politique (ciblage dans l'Union européenne) : la case est cochée par
 * défaut dans l'interface et sa valeur voyage jusqu'à la régie.
 */
export async function approuverCampagne(user: Pick<SessionUser, "id">, campagneId: string, sql: Sql = sysSql(), o: { nonPolitique?: boolean } = {}): Promise<string> {
  let dep = "";
  let nomRegie = "";
  // Page d'arrivée câblée (script d'origine) : sans elle, les leads du site ne seraient pas rattachés.
  const cablage = await cablageAvantApprobation(sql, campagneId);
  if (cablage && !cablage.ok) throw new ErreurMetier(`page d'arrivée non câblée : ${cablage.detail}. Ajoutez le script d'origine à la page (page Campagnes, « Entrée des leads »), puis approuvez.`);
  await sql.begin(async (tx) => {
    const [c] = await tx`select * from mkt.campagnes where id = ${campagneId} for update`;
    if (!c) throw new ErreurMetier("campagne introuvable");
    if (!(await peutGerer(user.id, c.departement_id, tx))) throw new ErreurDroit("droit insuffisant");
    if (c.statut !== "proposee") throw new ErreurMetier(`campagne déjà ${c.statut}`);
    if (!c.simulation && !o.nonPolitique) throw new ErreurMetier("confirmez qu'il ne s'agit pas de publicité politique : la régie l'exige pour diffuser dans l'Union européenne");
    // Plafonds publicitaires de la société (dépense réelle) : vérifiés dès l'approbation.
    const hp = c.simulation ? null : await horsPlafond(tx, c.departement_id, c.plateforme, Number(c.budget_quotidien_cents) * Math.min(c.duree_jours, 30));
    if (hp) throw new ErreurMetier(`dépense refusée : ${hp}. Relevez le plafond (page Campagnes) ou réduisez la campagne.`);
    dep = c.departement_id;
    nomRegie = plateforme(c.plateforme).nom;
    await tx`update mkt.approbations set statut = 'approuvee', decidee_par = ${user.id}, decidee_le = now() where id = ${c.approbation_id} and statut = 'demandee'`;
    await tx`update mkt.campagnes set statut = 'approuvee', non_politique_confirme = ${c.simulation ? null : true}, cablage = ${cablage ? tx.json(cablage as never) : null}, maj_le = now() where id = ${campagneId}`;
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "depense.approuvee", cibleType: "campagne", cibleId: campagneId, autorisationRef: c.approbation_id });
  });
  return creerMission({ departementId: dep, type: "execution_campagne", titre: `Lancement de la campagne ${nomRegie}`, cle: `execution-${campagneId}`,
    contexte: { campagne_id: campagneId }, priorite: 70, enFile: true, acteur: { type: "utilisateur", id: user.id } }, sql);
}

/** Pages d'arrivée d'une campagne réelle (page du compte, URL finale des annonces). */
async function pagesArrivee(sql: Sql, c: postgres.Row): Promise<string[]> {
  const [x] = c.connexion_id ? await sql`select page_arrivee from mkt.connexions where id = ${c.connexion_id}` : [await connexionLive(sql, c.departement_id, c.plateforme)];
  const finales = (c.creations as { url_finale?: string }[] ?? []).map((a) => a.url_finale).filter((u): u is string => !!u);
  return finales.length ? finales : x?.page_arrivee ? [x.page_arrivee] : [];
}

/** Vérification du câblage avant approbation : seulement pour une campagne réelle (null sinon). */
async function cablageAvantApprobation(sql: Sql, campagneId: string): Promise<Cablage | null> {
  if (cablageIgnore()) return null;
  const [c] = await sql`select * from mkt.campagnes where id = ${campagneId}`;
  if (!c || c.simulation || c.statut !== "proposee") return null;
  return verifierCablage(await pagesArrivee(sql, c));
}

export async function refuserCampagne(user: Pick<SessionUser, "id">, campagneId: string, motif: string, sql: Sql = sysSql()): Promise<void> {
  await sql.begin(async (tx) => {
    const [c] = await tx`select * from mkt.campagnes where id = ${campagneId} for update`;
    if (!c) throw new ErreurMetier("campagne introuvable");
    if (!(await peutGerer(user.id, c.departement_id, tx))) throw new ErreurDroit("droit insuffisant");
    if (c.statut !== "proposee") throw new ErreurMetier(`campagne déjà ${c.statut}`);
    await tx`update mkt.approbations set statut = 'refusee', decidee_par = ${user.id}, decidee_le = now(), motif = ${motif || null} where id = ${c.approbation_id}`;
    await tx`update mkt.campagnes set statut = 'refusee', motif_statut = ${motif || null}, maj_le = now() where id = ${campagneId}`;
    await journaliser(tx, { departementId: c.departement_id, acteurType: "utilisateur", acteurId: user.id, action: "depense.refusee", cibleType: "campagne", cibleId: campagneId });
  });
}

/**
 * Campagne LinkedIn proposée en simulation avant la connexion du compte réel : le propriétaire peut
 * la préparer sur le compte réel. Elle reste « dépense à approuver » ; seule la demande change de
 * mode (le montant approuvé sera réel).
 */
export async function basculerEnReel(user: Pick<SessionUser, "id">, campagneId: string, sql: Sql = sysSql()): Promise<void> {
  await sql.begin(async (tx) => {
    const [c] = await tx`select * from mkt.campagnes where id = ${campagneId} for update`;
    if (!c) throw new ErreurMetier("campagne introuvable");
    if (!(await peutGerer(user.id, c.departement_id, tx))) throw new ErreurDroit("droit insuffisant");
    if (c.statut !== "proposee" || !c.simulation || !REELLES.includes(c.plateforme)) throw new ErreurMetier("seule une campagne LinkedIn ou Google simulée, encore à approuver, peut passer sur le compte réel");
    const live = await connexionLive(tx, c.departement_id, c.plateforme);
    if (live?.statut !== "active") throw new ErreurMetier(`connectez d'abord le compte ${plateforme(c.plateforme).nom} réel`);
    await tx`update mkt.campagnes set simulation = false, connexion_id = ${live.id}, objectif_regie = ${OBJECTIF_REEL[c.plateforme as IdPlateforme]}, maj_le = now() where id = ${campagneId}`;
    await tx`update mkt.approbations set perimetre = perimetre || ${tx.json({ mode: "live", compte: live.compte_externe } as never)} where id = ${c.approbation_id}`;
    await journaliser(tx, { departementId: c.departement_id, acteurType: "utilisateur", acteurId: user.id, action: "campagne.passee_en_reel", cibleType: "campagne", cibleId: campagneId });
  });
}

/** Arrêt manuel par le propriétaire (toujours possible, sans approbation). */
export async function arreterCampagne(user: Pick<SessionUser, "id">, campagneId: string, sql: Sql = sysSql()): Promise<void> {
  const [c] = await sql`select departement_id, statut from mkt.campagnes where id = ${campagneId}`;
  if (!c) throw new ErreurMetier("campagne introuvable");
  if (!(await peutGerer(user.id, c.departement_id, sql))) throw new ErreurDroit("droit insuffisant");
  if (c.statut !== "active") throw new ErreurMetier("la campagne n'est pas active");
  await mettreEnPause(sql, campagneId, "arrêtée par le propriétaire", { type: "utilisateur", id: user.id });
}

// ─── Actions sur la régie : idempotentes, contrôlées au moment de l'action ─

async function actionExterne<T>(sql: Sql, o: { dep: string; campagneId: string; approbationId: string | null; capacite: string; cle: string; requete: unknown; mode?: "simulation" | "live" },
  faire: (tx: Tx) => Promise<T>): Promise<T | null> {
  return sql.begin(async (tx) => {
    const [deja] = await tx`select reponse from mkt.actions_externes where cle_idempotence = ${o.cle} and statut = 'confirmee'`;
    if (deja) return deja.reponse as T; // une reprise ne rejoue jamais une action déjà confirmée
    const reponse = await faire(tx);
    await tx`insert into mkt.actions_externes (departement_id, campagne_id, approbation_id, capacite, mode, cle_idempotence, requete, reponse, statut)
             values (${o.dep}, ${o.campagneId}, ${o.approbationId}, ${o.capacite}, ${o.mode ?? "simulation"}, ${o.cle}, ${tx.json(o.requete as never)}, ${tx.json((reponse ?? null) as never)}, 'confirmee')
             on conflict (cle_idempotence) do nothing`;
    return reponse;
  }) as Promise<T | null>;
}

/** Vérifie, au moment même de l'action, que l'approbation couvre cette action et reste valable. */
async function couverte(tx: Tx, approbationId: string, action: string): Promise<void> {
  const [a] = await tx`select statut, valide_au, perimetre from mkt.approbations where id = ${approbationId}`;
  if (!a || a.statut !== "approuvee") throw new ErreurBloquante("approbation de dépense absente ou révoquée", "approbation");
  if (a.valide_au && new Date(a.valide_au) < new Date()) throw new ErreurBloquante("approbation de dépense expirée", "approbation");
  if (!((a.perimetre as { actions?: string[] }).actions ?? []).includes(action)) throw new ErreurBloquante(`action « ${action} » hors du périmètre approuvé`, "perimetre");
}

async function executerCampagne(ctx: Contexte): Promise<Issue> {
  const sql = connexion();
  const id = ctx.mission.contexte.campagne_id as string;
  const [c] = await sql`select * from mkt.campagnes where id = ${id}`;
  if (!c) throw new ErreurBloquante("campagne introuvable", "campagne");
  const dep = c.departement_id as string;
  const P = plateforme(c.plateforme);
  const plafond = await plafondCanal(sql, dep, P.id);
  const montant = Number(c.budget_quotidien_cents) * Math.min(c.duree_jours, 30);
  if (!c.simulation) {
    const canal = plafond?.canal ?? P.nom;
    if (P.id === "google_ads") return executerReelleGoogle(ctx, c, montant, canal);
    if (P.id === "chatgpt_ads") return executerReelleChatgpt(ctx, c, montant, canal);
    return executerReelle(ctx, c, montant, canal);
  }

  await ctx.etape("reservation", { type: "calcul", nom: "réservation au grand livre", entree: { montant_cents: montant } }, async () => {
    try {
      if (!(await dejaReservee(sql, id))) await sql.begin((tx) => reserverBudget(tx, { departementId: dep, canal: plafond?.canal ?? P.nom, montantCents: montant, approbationId: c.approbation_id, reference: `campagne:${id}`, simulation: true }));
    } catch (e) {
      throw new ErreurBloquante(`réservation refusée : ${(e as Error).message}`, "budget");
    }
    return { sortie: { reserve_cents: montant } };
  });

  const brouillon = await ctx.etape("creer", { type: "outil", nom: `${P.id}.creer_brouillon (simulateur)` }, async () => {
    const r = await actionExterne(sql, { dep, campagneId: id, approbationId: c.approbation_id, capacite: "creer_brouillon", cle: `${id}:creer`, requete: { nom: c.nom, ciblage: c.ciblage } }, async (tx) => {
      await couverte(tx, c.approbation_id, "creer");
      const erreurs = P.valider(planDe(c));
      if (erreurs.length) throw new ErreurBloquante(`refusée par ${P.nom} : ${erreurs.join(" ; ")}`, "plateforme");
      const idExterne = `${P.prefixeExterne}${graineDe(id) % 900000000 + 100000000}`;
      await tx`update mkt.campagnes set id_externe = ${idExterne}, statut = 'brouillon', maj_le = now() where id = ${id}`;
      return { id_externe: idExterne, statut: "DRAFT" };
    });
    return { sortie: r };
  });

  // Relecture : le statut affiché est celui que la régie renvoie, pas celui qu'on croit avoir posé.
  await ctx.etape("relire-brouillon", { type: "controle", nom: "relecture du brouillon" }, async () => {
    const [x] = await sql`select statut, id_externe from mkt.campagnes where id = ${id}`;
    if (x.id_externe !== (brouillon as { id_externe: string }).id_externe) throw new ErreurBloquante("brouillon introuvable sur la régie", "plateforme");
    return { sortie: x };
  });

  await ctx.etape("activer", { type: "outil", nom: `${P.id}.activer (simulateur)` }, async () => {
    const r = await actionExterne(sql, { dep, campagneId: id, approbationId: c.approbation_id, capacite: "activer", cle: `${id}:activer`, requete: { id_externe: c.id_externe } }, async (tx) => {
      await couverte(tx, c.approbation_id, "activer");
      const [arret] = await tx`select mkt.arret_effectif(${dep}) as a`;
      if (arret.a) throw new ErreurBloquante("arrêt d'urgence ou direction suspendue", "arret");
      await tx`update mkt.campagnes set statut = 'active', jour_simule = 0, prochain_jour_le = now(), maj_le = now() where id = ${id}`;
      return { statut: "ACTIVE" };
    });
    return { sortie: r };
  });
  await journaliser(sql, { departementId: dep, acteurType: "systeme", action: "campagne.activee", cibleType: "campagne", cibleId: id, autorisationRef: c.approbation_id });
  await signaler(dep, "campagne_active", { campagne_id: id, nom: c.nom }, sql);
  return { statut: "succeeded", resultat: { campagne: id, statut: "active" } };
}
enregistrerExecuteur("execution_campagne", executerCampagne);

/** Plan relu depuis la campagne enregistrée (la cible de qualification est rangée dans le ciblage). */
function planDe(c: postgres.Row): PlanGenerique {
  const { cible_qualification, ...ciblage } = c.ciblage as Record<string, unknown>;
  return { nom: c.nom, objectif: c.objectif, ciblage, creations: c.creations, regles_arret: c.regles_arret,
    budget_quotidien_eur: Number(c.budget_quotidien_cents) / 100, duree_jours: c.duree_jours,
    ...(cible_qualification ? { cible_qualification: cible_qualification as PlanGenerique["cible_qualification"] } : {}) };
}

async function mettreEnPause(sql: Sql, id: string, motif: string, acteur: { type: "systeme" | "utilisateur"; id?: string }) {
  const [c] = await sql`select c.departement_id, c.approbation_id, c.jour_simule, c.simulation, c.id_externe, c.connexion_id, c.plateforme, x.compte_externe
                        from mkt.campagnes c left join mkt.connexions x on x.id = c.connexion_id where c.id = ${id}`;
  await actionExterne(sql, { dep: c.departement_id, campagneId: id, approbationId: c.approbation_id, capacite: "mettre_en_pause", cle: `${id}:pause:${c.jour_simule}:${c.simulation ? "s" : Date.now()}`,
    requete: { motif }, mode: c.simulation ? "simulation" : "live" }, async (tx) => {
    // Campagne réelle : la pause est d'abord demandée à LinkedIn ; si LinkedIn refuse, rien n'est marqué en pause.
    if (!c.simulation && c.id_externe) {
      const jeton = await jetonValide(tx, c.connexion_id);
      if (c.plateforme === "google_ads") await g.statutCampagneGoogle(jeton, c.compte_externe, c.id_externe, "PAUSED");
      else if (c.plateforme === "chatgpt_ads") await o.pauseChatgpt(jeton, c.id_externe);
      else await li.statutCampagne(jeton, c.compte_externe, c.id_externe, "PAUSED");
    }
    await tx`update mkt.campagnes set statut = 'en_pause', motif_statut = ${motif}, prochain_jour_le = null, maj_le = now() where id = ${id}`;
    return { statut: "PAUSED" };
  });
  await journaliser(sql, { departementId: c.departement_id, acteurType: acteur.type, acteurId: acteur.id, action: "campagne.en_pause", cibleType: "campagne", cibleId: id, metadonnees: { motif } });
  await signaler(c.departement_id, "campagne_alerte", { campagne_id: id, motif }, sql);
}

// ─── Simulation : une journée de diffusion par pas d'horloge ───────────────

/**
 * Totaux d'une campagne. Les leads sont ceux que compte la régie (simulation) plus ceux du site
 * rattachés à la campagne (entrée des leads : première demande identifiée) ; les rendez-vous sont
 * ces leads arrivés à l'étape rendez-vous ou au-delà ; les signaux d'intérêt (test anonyme) ne sont
 * pas des leads.
 */
export interface Totaux { jours: number; impressions: number; clics: number; depense_eur: number; leads: number; leads_qualifies: number; cout_par_lead_eur: number | null; ctr_pct: number | null;
  leads_site: number; rendez_vous: number; interets: number; cout_par_rdv_eur: number | null }
export async function totaux(sql: Sql | Tx, campagneId: string): Promise<Totaux> {
  const [t] = await sql`select count(*)::int as jours, coalesce(sum(impressions), 0)::int as impressions, coalesce(sum(clics), 0)::int as clics,
                               coalesce(sum(depense_cents), 0)::int as depense, coalesce(sum(leads), 0)::int as leads,
                               (select count(*)::int from mkt.leads where campagne_id = ${campagneId} and qualification = 'qualifie') as qualifies,
                               (select count(*)::int from mkt.leads where campagne_id = ${campagneId} and origine is not null and not simulation) as site,
                               (select count(*)::int from mkt.leads where campagne_id = ${campagneId} and origine is not null and not simulation and etape in ('rendez_vous', 'demo', 'client')) as rdv,
                               (select count(*)::int from mkt.leads_evenements where campagne_id = ${campagneId} and type = 'interet' and not essai) as interets
                        from mkt.metriques where campagne_id = ${campagneId}`;
  const depense = t.depense / 100;
  const leads = t.leads + t.site;
  const par = (n: number) => (n ? Math.round((depense / n) * 100) / 100 : null);
  return { jours: t.jours, impressions: t.impressions, clics: t.clics, depense_eur: depense, leads, leads_qualifies: t.qualifies,
    cout_par_lead_eur: par(leads), ctr_pct: t.impressions ? Math.round((t.clics / t.impressions) * 10000) / 100 : null,
    leads_site: t.site, rendez_vous: t.rdv, interets: t.interets, cout_par_rdv_eur: par(t.rdv) };
}

/** Avance d'une journée chaque campagne simulée dont l'horloge est échue. Appelée par l'agenda. */
export async function avancerSimulations(sql: Sql = sysSql()): Promise<number> {
  const dues = await sql`select * from mkt.campagnes where statut = 'active' and simulation and prochain_jour_le <= now() order by prochain_jour_le limit 20`;
  for (const c of dues) {
    const j = c.jour_simule + 1;
    const P = plateforme(c.plateforme);
    const plan = planDe(c);
    const cible = P.qualification(plan);
    const graine = graineDe(c.id);
    const r = P.journee(plan, j, graine);
    const regles = c.regles_arret as ReglesArret;
    await sql.begin(async (tx) => {
      const [ins] = await tx`insert into mkt.metriques (departement_id, campagne_id, jour, impressions, clics, depense_cents, leads, simulation)
                             values (${c.departement_id}, ${c.id}, ${j}, ${r.impressions}, ${r.clics}, ${r.depense_cents}, ${r.leads}, true)
                             on conflict (campagne_id, jour) do nothing returning id`;
      if (!ins) return; // journée déjà comptée (reprise)
      await tx`insert into mkt.budget_mouvements (departement_id, approbation_id, canal, type, montant_cents, mois, simulation, reference, motif)
               select ${c.departement_id}, ${c.approbation_id}, canal, 'consommation', ${r.depense_cents}, to_char(now(), 'YYYY-MM'), true, ${`campagne:${c.id}:j${j}`}, 'dépense simulée du jour'
               from mkt.budget_mouvements where reference = ${`campagne:${c.id}`} and type = 'reservation' limit 1`;
      // La consommation remplace la réservation correspondante (sinon le montant serait compté deux fois).
      await tx`insert into mkt.budget_mouvements (departement_id, approbation_id, canal, type, montant_cents, mois, simulation, reference, motif)
               select ${c.departement_id}, ${c.approbation_id}, canal, 'liberation', ${r.depense_cents}, to_char(now(), 'YYYY-MM'), true, ${`campagne:${c.id}:j${j}`}, 'réservation consommée'
               from mkt.budget_mouvements where reference = ${`campagne:${c.id}`} and type = 'reservation' limit 1`;
      for (let i = 0; i < r.leads; i++) {
        // Ciblage par profil (LinkedIn) : moins de leads hors cible que sur une intention (Google, ChatGPT).
        const l = leadSimule(cible, graine + j * 31, i, P.id === "linkedin_ads" ? 0.3 : 0.45);
        const qualifie = estQualifie(l, cible);
        await tx`insert into mkt.leads (departement_id, campagne_id, source, entreprise, secteur, taille, fonction, seniorite, qualification, motif, simulation)
                 values (${c.departement_id}, ${c.id}, ${P.sourceLead}, ${l.entreprise}, ${l.secteur}, ${l.taille}, ${l.fonction}, ${l.seniorite},
                         ${qualifie ? "qualifie" : "non_qualifie"}, ${qualifie ? "secteur, taille et fonction dans la cible" : "hors cible (secteur, taille ou fonction)"}, true)`;
      }
      await tx`update mkt.campagnes set jour_simule = ${j}, prochain_jour_le = now() + make_interval(secs => ${MINUTES_PAR_JOUR() * 60}), maj_le = now() where id = ${c.id}`;
    });
    const t = await totaux(sql, c.id);
    // Règles d'arrêt : appliquées sans attendre personne (action couverte par l'approbation).
    const motif = motifArret(t, regles, j, true);
    if (motif) { await mettreEnPause(sql, c.id, `règle d'arrêt : ${motif}`, { type: "systeme" }); continue; }
    if (j >= c.duree_jours) {
      await sql`update mkt.campagnes set statut = 'terminee', prochain_jour_le = null, maj_le = now() where id = ${c.id}`;
      await signaler(c.departement_id, "campagne_terminee", { campagne_id: c.id, nom: c.nom, totaux: t }, sql);
    }
  }
  return dues.length;
}

/**
 * Règles d'arrêt d'une campagne, communes à la simulation et au réel. Les règles sur les leads ne
 * s'appliquent qu'aux campagnes qui en produisent (formulaire de la régie) : une campagne de visites
 * vers le site n'en compte pas sur la régie.
 */
export function motifArret(t: Totaux, regles: ReglesArret | null, j: number, compteLeads: boolean): string {
  if (regles?.depense_max_eur && t.depense_eur >= regles.depense_max_eur) return `dépense maximale atteinte (${t.depense_eur} € ≥ ${regles.depense_max_eur} €)`;
  if (compteLeads && j >= 3 && t.leads > 0 && regles?.cout_par_lead_max_eur && t.cout_par_lead_eur! > regles.cout_par_lead_max_eur) return `coût par lead de ${t.cout_par_lead_eur} € au-delà du maximum (${regles.cout_par_lead_max_eur} €)`;
  if (compteLeads && j >= 3 && t.leads === 0 && regles?.cout_par_lead_max_eur && t.depense_eur >= regles.cout_par_lead_max_eur) return `aucun lead pour ${t.depense_eur} € dépensés`;
  if (j >= 3 && regles?.ctr_min_pct && t.ctr_pct !== null && t.ctr_pct < regles.ctr_min_pct) return `taux de clic de ${t.ctr_pct} % sous le minimum (${regles.ctr_min_pct} %)`;
  return "";
}

/** Une campagne ne réserve son budget qu'une fois, même si son lancement est repris. */
async function dejaReservee(sql: Sql, campagneId: string): Promise<boolean> {
  const [r] = await sql`select 1 from mkt.budget_mouvements where reference = ${`campagne:${campagneId}`} and type = 'reservation' limit 1`;
  return Boolean(r);
}

/** Fin de campagne (terminée ou en pause) : la réservation non consommée est libérée. */
export async function libererReliquat(sql: Sql, campagneId: string): Promise<void> {
  await sql`insert into mkt.budget_mouvements (departement_id, approbation_id, canal, type, montant_cents, mois, simulation, reference, motif)
            select r.departement_id, r.approbation_id, r.canal, 'liberation',
                   greatest(0, r.montant_cents - coalesce((select sum(montant_cents) from mkt.budget_mouvements x where x.reference like ${`campagne:${campagneId}:j%`} and x.type = 'liberation'), 0)),
                   to_char(now(), 'YYYY-MM'), r.simulation, ${`campagne:${campagneId}:fin`}, 'réservation non consommée libérée'
            from mkt.budget_mouvements r where r.reference = ${`campagne:${campagneId}`} and r.type = 'reservation'
              and not exists (select 1 from mkt.budget_mouvements y where y.reference = ${`campagne:${campagneId}:fin`})`;
}

// ─── Rapport hebdomadaire : chiffres calculés par le code ──────────────────

export async function chiffresSemaine(sql: Sql, dep: string): Promise<Record<string, unknown>> {
  const [m] = await sql`select
      (select count(*)::int from mkt.missions where departement_id = ${dep} and type = 'agent' and statut = 'succeeded' and maj_le > now() - interval '7 days') as missions_terminees,
      (select count(*)::int from mkt.contenus where departement_id = ${dep} and statut = 'a_valider') as contenus_a_valider,
      (select count(*)::int from mkt.contenus where departement_id = ${dep} and statut = 'valide') as contenus_valides,
      (select count(*)::int from mkt.campagnes where departement_id = ${dep} and statut = 'active') as campagnes_actives,
      (select coalesce(sum(depense_cents), 0)::int from mkt.metriques where departement_id = ${dep} and collecte_le > now() - interval '7 days') as depense_simulee_cents,
      (select count(*)::int from mkt.leads where departement_id = ${dep} and cree_le > now() - interval '7 days') as leads,
      (select count(*)::int from mkt.leads where departement_id = ${dep} and qualification = 'qualifie' and cree_le > now() - interval '7 days') as leads_qualifies,
      (select count(*)::int from mkt.leads where departement_id = ${dep} and simulation and cree_le > now() - interval '7 days') as leads_simules`;
  const [p] = await sql`select
      (select count(*)::int from hub.ciblages c join hub.lignes l on l.code = c.ligne_code join mkt.departements d on d.societe_code = l.societe_code where d.id = ${dep} and c.statut = 'qualifie') as comptes_qualifies,
      (select count(*)::int from hub.echanges e join hub.lignes l on l.code = e.ligne_code join mkt.departements d on d.societe_code = l.societe_code
         where d.id = ${dep} and e.statut_envoi = 'envoye' and e.envoye_le > now() - interval '7 days') as emails_envoyes,
      (select count(*)::int from hub.echanges e join hub.lignes l on l.code = e.ligne_code join mkt.departements d on d.societe_code = l.societe_code
         where d.id = ${dep} and e.sens = 'entrant' and e.cree_le > now() - interval '7 days') as reponses`;
  return { ...m, depense_simulee_eur: m.depense_simulee_cents / 100, prospection: p };
}

export function texteRapport(c: Record<string, unknown>): string {
  const p = c.prospection as Record<string, number>;
  return [
    "Chiffres de la semaine (calculés par la plateforme) :",
    `- missions terminées : ${c.missions_terminees} ; contenus validés : ${c.contenus_valides}, à valider : ${c.contenus_a_valider}`,
    `- campagnes actives : ${c.campagnes_actives} ; dépense${c.leads_simules ? " simulée" : ""} : ${c.depense_simulee_eur} €`,
    `- leads : ${c.leads} dont ${c.leads_qualifies} qualifiés${c.leads_simules ? ` (${c.leads_simules} issus du simulateur)` : ""}`,
    `- prospection : ${p.comptes_qualifies} comptes qualifiés, ${p.emails_envoyes} emails envoyés, ${p.reponses} réponses`,
  ].join("\n");
}

/**
 * Agenda des directions (toutes les minutes) : journées de simulation, rapport hebdomadaire des
 * directions actives (intervalle réglable par MKT_RAPPORT_HEURES, 168 h par défaut).
 */
export async function agenda(sql: Sql = sysSql()): Promise<{ journees: number; rapports: number; editorial: { envoyees: number; suivies: number; publiees: number } }> {
  const journees = await avancerSimulations(sql);
  // Campagnes réelles : statistiques lues sur la régie, règles d'arrêt, fin de campagne.
  await synchroniserReelles(sql).catch((e) => console.error("régies réelles", e));
  // Pôle éditorial : commandes approuvées envoyées à la Rédaction, suivi de production et de publication.
  const editorial = await synchroniserRedaction(sql).catch((e) => { console.error("rédaction", e); return { envoyees: 0, suivies: 0, publiees: 0 }; });
  // Prospection → leads (réponses « intéressé »), puis analyse mensuelle des directions actives.
  await synchroniserProspection(sql).catch((e) => console.error("prospection → leads", e));
  for (const d of await sql`select id from mkt.departements where statut = 'actif' and not suspendu`) {
    await assurerAnalyse(sql, d.id, { type: "systeme" }).catch((e) => console.error("analyse", e));
  }
  // Campagne finie, arrêtée ou en erreur : ce qui reste réservé retourne au canal.
  for (const c of await sql`select id from mkt.campagnes where statut in ('terminee', 'en_pause', 'erreur') and not exists
                              (select 1 from mkt.budget_mouvements y where y.reference = 'campagne:' || mkt.campagnes.id || ':fin')`) {
    await libererReliquat(sql, c.id);
  }
  let rapports = 0;
  const heures = Number(process.env.MKT_RAPPORT_HEURES ?? 168);
  const deps = await sql`select d.id from mkt.departements d where d.statut = 'actif' and not d.suspendu
                           and not exists (select 1 from mkt.rapports r where r.departement_id = d.id and r.cree_le > now() - make_interval(hours => ${heures}))`;
  for (const d of deps) {
    const chiffres = await chiffresSemaine(sql, d.id);
    const periode = new Date().toISOString().slice(0, 13);
    const [r] = await sql`insert into mkt.rapports (departement_id, periode, chiffres) values (${d.id}, ${periode}, ${sql.json(chiffres as never)})
                          on conflict do nothing returning id`;
    if (r) { await signaler(d.id, "rapport_hebdo", { rapport_id: r.id }, sql); rapports++; }
  }
  return { journees, rapports, editorial };
}

// ─── Régie réelle (LinkedIn Ads) ───────────────────────────────────────────

/** Régies branchables en réel, et l'objectif de campagne créé sur chacune. */
const REELLES: string[] = ["linkedin_ads", "google_ads", "chatgpt_ads"];
const OBJECTIF_REEL: Record<IdPlateforme, string | null> = { linkedin_ads: "WEBSITE_VISIT", google_ads: "SEARCH", chatgpt_ads: "CLICKS" };
/** Fuseau du compte Google (relevé au choix du compte) ; Paris par défaut. */
const fuseauDe = (c: postgres.Row) => ((c.comptes_disponibles ?? []) as { id: string; fuseau?: string }[]).find((x) => x.id === c.compte_externe)?.fuseau ?? "Europe/Paris";

const MINUTES_LECTURE = () => Number(process.env.MKT_LECTURE_REGIE_MINUTES ?? 60);
const JOUR_MS = 86_400_000;

/** Une erreur de LinkedIn sur une demande mal formée ou refusée ne se corrige pas en réessayant. */
function bloquante(e: unknown): never {
  if (e instanceof li.ErreurLinkedin && e.statut >= 400 && e.statut < 500 && e.statut !== 429) throw new ErreurBloquante(e.message, e.jetonInvalide ? "connexion" : "plateforme");
  throw e;
}

/**
 * Lancement d'une campagne réelle : réservation au grand livre, traduction du ciblage dans les
 * référentiels LinkedIn, puis groupe (plafonné au budget total approuvé), campagne et créations,
 * tous en brouillon ; relecture ; activation seulement si l'approbation couvre l'action, qu'aucun
 * arrêt d'urgence n'est actif et que la confirmation « pas de publicité politique » a été donnée.
 * Chaque objet créé est enregistré aussitôt : une reprise ne le recrée pas.
 */
async function executerReelle(ctx: Contexte, c0: postgres.Row, montant: number, canal: string): Promise<Issue> {
  const sql = connexion();
  const id = c0.id as string;
  const dep = c0.departement_id as string;
  const relire = async () => (await sql`select c.*, x.compte_externe, x.devise, x.organisation, x.page_arrivee, x.statut as connexion_statut
                                         from mkt.campagnes c join mkt.connexions x on x.id = c.connexion_id where c.id = ${id}`)[0];
  const echec = async (e: unknown) => {
    if (e instanceof ErreurBloquante) await sql`update mkt.campagnes set statut = 'erreur', motif_statut = ${e.message.slice(0, 500)}, maj_le = now() where id = ${id} and statut in ('approuvee', 'brouillon')`;
    throw e;
  };
  try {
    await ctx.etape("reservation", { type: "calcul", nom: "réservation au grand livre", entree: { montant_cents: montant } }, async () => {
      try {
        if (!(await dejaReservee(sql, id))) {
          const hp = await horsPlafond(sql, dep, c0.plateforme, montant);
          if (hp) throw new Error(hp);
          await sql.begin((tx) => reserverBudget(tx, { departementId: dep, canal, montantCents: montant, approbationId: c0.approbation_id, reference: `campagne:${id}`, simulation: false }));
        }
      } catch (e) {
        throw new ErreurBloquante(`réservation refusée : ${(e as Error).message}`, "budget");
      }
      return { sortie: { reserve_cents: montant } };
    });

    const c = await relire();
    if (c.connexion_statut !== "active") throw new ErreurBloquante("le compte LinkedIn doit être reconnecté (page Campagnes) avant le lancement", "connexion");
    if (!c.organisation || !c.page_arrivee) throw new ErreurBloquante("compte LinkedIn incomplet : page entreprise ou page d'arrivée manquante", "connexion");
    const jeton = await jetonValide(sql, c.connexion_id).catch(bloquante);

    const ciblage = await ctx.etape("ciblage", { type: "outil", nom: "linkedin.traduire_ciblage" }, async () => {
      const t = await li.traduireCiblage(jeton, planDe(c).ciblage as never).catch(bloquante);
      if (t.introuvables.length) throw new ErreurBloquante(`ciblage introuvable sur LinkedIn : ${t.introuvables.join(", ")}`, "plateforme");
      await sql`update mkt.campagnes set ciblage_regie = ${sql.json(t as never)}, maj_le = now() where id = ${id}`;
      return { sortie: t };
    });

    await ctx.etape("creer", { type: "outil", nom: "linkedin.creer_brouillon" }, async () => {
      await sql.begin((tx) => couverte(tx, c.approbation_id, "creer"));
      // Calendrier fixé une fois pour toutes : début maintenant, fin après la durée approuvée.
      const [d] = await sql`update mkt.campagnes set debut_le = coalesce(debut_le, now()), fin_le = coalesce(fin_le, now() + make_interval(days => duree_jours))
                            where id = ${id} returning debut_le, fin_le`;
      const debut = new Date(d.debut_le), fin = new Date(d.fin_le);
      const nom = `${c.nom} [BH ${id.slice(0, 8)}]`;
      let x = await relire();
      try {
        if (!x.groupe_externe) {
          const g = await li.creerGroupe(jeton, { compte: c.compte_externe, nom, debut, fin, totalCentimes: Number(c.budget_quotidien_cents) * c.duree_jours, devise: c.devise });
          await sql`update mkt.campagnes set groupe_externe = ${g} where id = ${id}`;
        }
        x = await relire();
        if (!x.id_externe) {
          const k = await li.creerCampagne(jeton, { compte: c.compte_externe, groupe: x.groupe_externe, nom, objectif: c.objectif_regie ?? "WEBSITE_VISIT", ciblage: ciblage.criteres,
            quotidienCentimes: Number(c.budget_quotidien_cents), devise: c.devise, debut, fin, organisation: c.organisation });
          await sql`update mkt.campagnes set id_externe = ${k}, statut = 'brouillon', maj_le = now() where id = ${id}`;
        }
        x = await relire();
        const lien = lienSuivi(c.page_arrivee, c.nom, "linkedin", c.id);
        const visuel = (c.visuels as { format?: string; images?: { url: string }[] }[]).flatMap((v) => v.images ?? []).map((im) => im.url)[0] ?? null;
        const faites = x.creations_externes as { index: number; id: string; vignette?: string | null }[];
        let vignette = faites.find((f) => f.vignette)?.vignette ?? null;
        for (const [i, cr] of (c.creations as { titre: string; texte: string; appel_action?: string }[]).entries()) {
          if (faites.some((f) => f.index === i)) continue;
          if (visuel && !vignette) vignette = await li.televerserImage(jeton, c.organisation, visuel).catch((e) => { console.error("visuel LinkedIn", e); return null; });
          const cid = await li.creerCreation(jeton, { compte: c.compte_externe, campagne: x.id_externe, organisation: c.organisation, texte: cr.texte, titre: cr.titre,
            description: cr.appel_action, lien, vignette });
          faites.push({ index: i, id: cid, vignette });
          await sql`update mkt.campagnes set creations_externes = ${sql.json(faites as never)} where id = ${id}`;
        }
      } catch (e) { bloquante(e); }
      x = await relire();
      await sql`insert into mkt.actions_externes (departement_id, campagne_id, approbation_id, capacite, mode, cle_idempotence, requete, reponse, statut)
                values (${dep}, ${id}, ${c.approbation_id}, 'creer_brouillon', 'live', ${`${id}:creer`}, ${sql.json({ nom, ciblage: ciblage.libelles, lien: lienSuivi(c.page_arrivee, c.nom, "linkedin", c.id) } as never)},
                        ${sql.json({ groupe: x.groupe_externe, campagne: x.id_externe, creations: x.creations_externes } as never)}, 'confirmee')
                on conflict (cle_idempotence) do nothing`;
      return { sortie: { groupe: x.groupe_externe, campagne: x.id_externe } };
    });

    // Relecture : c'est LinkedIn qui dit où en est la campagne.
    await ctx.etape("relire-brouillon", { type: "controle", nom: "relecture du brouillon sur LinkedIn" }, async () => {
      const x = await relire();
      const r = await li.lireCampagne(jeton, x.compte_externe, x.id_externe).catch(bloquante);
      if (!["DRAFT", "ACTIVE", "PAUSED"].includes(r.status)) throw new ErreurBloquante(`campagne LinkedIn dans un état inattendu : ${r.status}`, "plateforme");
      return { sortie: { statut: r.status } };
    });

    await ctx.etape("activer", { type: "outil", nom: "linkedin.activer" }, async () => {
      const x = await relire();
      await sql.begin(async (tx) => {
        await couverte(tx, x.approbation_id, "activer");
        const [arret] = await tx`select mkt.arret_effectif(${dep}) as a`;
        if (arret.a) throw new ErreurBloquante("arrêt d'urgence ou direction suspendue", "arret");
      });
      if (!x.non_politique_confirme) throw new ErreurBloquante("confirmation « pas de publicité politique » absente", "approbation");
      try {
        for (const cr of x.creations_externes as { id: string }[]) await li.statutCreation(jeton, x.compte_externe, cr.id, "ACTIVE");
        await li.statutGroupe(jeton, x.compte_externe, x.groupe_externe, "ACTIVE");
        await li.statutCampagne(jeton, x.compte_externe, x.id_externe, "ACTIVE");
      } catch (e) { bloquante(e); }
      await sql`update mkt.campagnes set statut = 'active', jour_simule = 0, prochain_jour_le = null, derniere_lecture_le = null, maj_le = now() where id = ${id}`;
      await sql`insert into mkt.actions_externes (departement_id, campagne_id, approbation_id, capacite, mode, cle_idempotence, requete, reponse, statut)
                values (${dep}, ${id}, ${x.approbation_id}, 'activer', 'live', ${`${id}:activer`}, ${sql.json({ campagne: x.id_externe } as never)}, ${sql.json({ statut: "ACTIVE" } as never)}, 'confirmee')
                on conflict (cle_idempotence) do nothing`;
      return { sortie: { statut: "ACTIVE" } };
    });
  } catch (e) { await echec(e); }
  await journaliser(sql, { departementId: dep, acteurType: "systeme", action: "campagne.activee", cibleType: "campagne", cibleId: id, autorisationRef: c0.approbation_id, metadonnees: { mode: "live" } });
  await signaler(dep, "campagne_active", { campagne_id: id, nom: c0.nom, reel: true }, sql);
  return { statut: "succeeded", resultat: { campagne: id, statut: "active", reel: true } };
}

/**
 * Suivi des campagnes réelles (agenda) : toutes les MKT_LECTURE_REGIE_MINUTES, les statistiques
 * quotidiennes sont relues sur LinkedIn (elles se consolident pendant quelques jours), la dépense
 * réelle passe au grand livre, puis les règles d'arrêt et la fin de campagne s'appliquent. Une
 * campagne arrêtée ou terminée est encore relue trois jours.
 */
export async function synchroniserReelles(sql: Sql = sysSql()): Promise<number> {
  const cs = await sql`select c.*, x.compte_externe, x.comptes_disponibles, a.montant_cents as approuve_cents from mkt.campagnes c
                       join mkt.connexions x on x.id = c.connexion_id left join mkt.approbations a on a.id = c.approbation_id
                       where not c.simulation and c.plateforme in ('linkedin_ads', 'google_ads', 'chatgpt_ads') and c.id_externe is not null and c.debut_le is not null
                         and (c.statut = 'active' or (c.statut in ('en_pause', 'terminee') and c.maj_le > now() - interval '3 days'))
                         and (c.derniere_lecture_le is null or c.derniere_lecture_le < now() - make_interval(mins => ${MINUTES_LECTURE()}))
                       order by c.derniere_lecture_le nulls first limit 20`;
  for (const c of cs) {
    let jours: li.JourStat[];
    try {
      const jeton = await jetonValide(sql, c.connexion_id);
      jours = c.plateforme === "google_ads" ? await g.statistiquesGoogle(jeton, c.compte_externe, c.id_externe, new Date(c.debut_le), fuseauDe(c))
        : c.plateforme === "chatgpt_ads" ? await o.statistiquesChatgpt(jeton, c.id_externe, new Date(c.debut_le))
        : await li.statistiques(jeton, c.id_externe, new Date(c.debut_le));
    } catch (e) {
      await sql`update mkt.campagnes set derniere_lecture_le = now() where id = ${c.id}`;
      if (e instanceof li.ErreurLinkedin && e.jetonInvalide) await signaler(c.departement_id, "campagne_alerte", { campagne_id: c.id, motif: `compte ${plateforme(c.plateforme).nom} à reconnecter : statistiques illisibles` }, sql);
      else console.error("statistiques régie", e);
      continue;
    }
    // Jour 1 = jour du début, dans le calendrier de la régie (UTC chez LinkedIn, fuseau du compte chez Google).
    const jourDebut = c.plateforme === "google_ads" ? g.dateGoogle(new Date(c.debut_le), fuseauDe(c)).slice(0, 10) : new Date(c.debut_le).toISOString().slice(0, 10);
    const debutJour = Date.parse(`${jourDebut}T00:00:00Z`);
    let dernier = 0;
    for (const j of jours) {
      const n = Math.floor((Date.parse(`${j.date}T00:00:00Z`) - debutJour) / JOUR_MS) + 1;
      if (n < 1) continue;
      dernier = Math.max(dernier, n);
      await sql.begin(async (tx) => {
        const [avant] = await tx`select depense_cents::int as d from mkt.metriques where campagne_id = ${c.id} and jour = ${n} for update`;
        await tx`insert into mkt.metriques (departement_id, campagne_id, jour, impressions, clics, depense_cents, leads, simulation)
                 values (${c.departement_id}, ${c.id}, ${n}, ${j.impressions}, ${j.clics}, ${j.depense_cents}, ${j.leads}, false)
                 on conflict (campagne_id, jour) do update set impressions = excluded.impressions, clics = excluded.clics, depense_cents = excluded.depense_cents,
                                                              leads = excluded.leads, collecte_le = now()`;
        // Grand livre : seule la part nouvelle de la dépense est passée (les chiffres se consolident).
        const delta = j.depense_cents - (avant?.d ?? 0);
        if (delta > 0) {
          const ref = `campagne:${c.id}:j${n}:${Date.now()}`;
          for (const [type, motif] of [["consommation", `dépense ${plateforme(c.plateforme).nom} du jour`], ["liberation", "réservation consommée"]] as const) {
            await tx`insert into mkt.budget_mouvements (departement_id, approbation_id, canal, type, montant_cents, mois, simulation, reference, motif)
                     select ${c.departement_id}, ${c.approbation_id}, canal, ${type}, ${delta}, to_char(now(), 'YYYY-MM'), false, ${ref}, ${motif}
                     from mkt.budget_mouvements where reference = ${`campagne:${c.id}`} and type = 'reservation' limit 1`;
          }
        }
      });
    }
    await sql`update mkt.campagnes set derniere_lecture_le = now(), jour_simule = greatest(jour_simule, ${dernier}) where id = ${c.id}`;
    if (c.statut !== "active") continue;
    const t = await totaux(sql, c.id);
    const j = Math.max(1, Math.ceil((Date.now() - new Date(c.debut_le).getTime()) / JOUR_MS));
    let motif = motifArret(t, c.regles_arret as ReglesArret, j, c.objectif_regie === "LEAD_GENERATION" || !!(c.cablage as Cablage | null)?.ok);
    // Garde-fou : jamais au-delà du montant approuvé (LinkedIn plafonne aussi le groupe à ce montant ;
    // Google n'a pas de plafond total : c'est cette règle qui arrête la campagne).
    if (!motif && c.approuve_cents && t.depense_eur * 100 >= Number(c.approuve_cents)) motif = `budget approuvé atteint (${t.depense_eur} €)`;
    if (motif) {
      try { await mettreEnPause(sql, c.id, `règle d'arrêt : ${motif}`, { type: "systeme" }); }
      catch (e) {
        console.error("pause LinkedIn", e);
        await signaler(c.departement_id, "campagne_alerte", { campagne_id: c.id, motif: `règle d'arrêt déclenchée (${motif}) mais la pause sur ${plateforme(c.plateforme).nom} a échoué : arrêtez-la dans l'interface de la régie` }, sql);
      }
      continue;
    }
    // Des clics, mais aucune demande ni aucun signal du site depuis plusieurs jours : le câblage est à
    // vérifier avant de juger la campagne (une seule annonce au propriétaire).
    const cab = c.cablage as (Cablage & { alerte_le?: string }) | null;
    if (cab?.ok && !cab.alerte_le && j >= 4 && t.clics >= 40 && t.leads_site === 0 && t.interets === 0) {
      await sql`update mkt.campagnes set cablage = cablage || ${sql.json({ alerte_le: new Date().toISOString() } as never)} where id = ${c.id}`;
      await annoncer(sql, c.departement_id, `La campagne « ${c.nom} » a reçu ${t.clics} clics, mais le site n'a transmis aucune demande ni aucun test depuis ${j} jours. Avant de juger la campagne, vérifiez le câblage : bouton « Tester de bout en bout » du compte ${plateforme(c.plateforme).nom} (page d'arrivée et entrée des leads).`, "campagnes", "Vérifier le câblage");
    }
    if (c.fin_le && new Date(c.fin_le).getTime() <= Date.now()) {
      await sql`update mkt.campagnes set statut = 'terminee', maj_le = now() where id = ${c.id} and statut = 'active'`;
      await signaler(c.departement_id, "campagne_terminee", { campagne_id: c.id, nom: c.nom, totaux: t, reel: true }, sql);
    }
  }
  await appliquerPlafonds(sql);
  return cs.length;
}

/**
 * Plafonds publicitaires de chaque société : quand la dépense réelle du mois atteint le plafond
 * courant d'une portée (une régie, ou toutes), les campagnes réelles actives de cette portée sont
 * mises en pause sur la régie. ChatGPT Ads : la limite du mois est aussi posée chez OpenAI quand
 * c'est possible.
 */
export async function appliquerPlafonds(sql: Sql): Promise<void> {
  const mois = new Date().toISOString().slice(0, 7);
  const deps = await sql`select distinct departement_id as d from mkt.plafonds_pub`;
  for (const { d } of deps) {
    for (const p of await plafonds(sql, d)) {
      if (p.regie === "chatgpt_ads" && p.applique_regie !== `openai:${mois}`) await poserChezOpenai(sql, d).catch(() => false);
      const depense = await depenseMois(sql, d, p.regie);
      if (depense < p.courant_cents) continue;
      const actives = await sql`select id from mkt.campagnes where departement_id = ${d} and statut = 'active' and not simulation and (${p.regie} = 'toutes' or plateforme = ${p.regie})`;
      for (const a of actives) {
        const motif = `plafond publicitaire ${NOM_PORTEE[p.regie as PorteePlafond]} du mois atteint (${depense / 100} € dépensés, plafond ${p.courant_cents / 100} €)`;
        try { await mettreEnPause(sql, a.id, motif, { type: "systeme" }); }
        catch (e) {
          console.error("pause au plafond", e);
          await signaler(d, "campagne_alerte", { campagne_id: a.id, motif: `${motif}, mais la pause sur la régie a échoué : arrêtez-la dans l'interface de la régie` }, sql);
        }
      }
    }
  }
}

/**
 * Lancement d'une campagne Google Ads réelle (réseau de recherche) : réservation unique, ciblage
 * traduit (zones, langues ; valeur introuvable nommée, rien créé), puis budget, campagne EN PAUSE,
 * critères, groupe, mots-clés et annonces responsives, chaque objet enregistré aussitôt ; relecture ;
 * activation seulement si l'approbation couvre l'action, sans arrêt d'urgence, avec la déclaration
 * « pas de publicité politique » confirmée. Google n'a pas de plafond total par campagne : la
 * campagne a une date de fin et BH la met en pause dès que le montant approuvé est atteint.
 */
async function executerReelleGoogle(ctx: Contexte, c0: postgres.Row, montant: number, canal: string): Promise<Issue> {
  const sql = connexion();
  const id = c0.id as string;
  const dep = c0.departement_id as string;
  const relire = async () => (await sql`select c.*, x.compte_externe, x.comptes_disponibles, x.page_arrivee, x.statut as connexion_statut
                                         from mkt.campagnes c join mkt.connexions x on x.id = c.connexion_id where c.id = ${id}`)[0];
  try {
    await ctx.etape("reservation", { type: "calcul", nom: "réservation au grand livre", entree: { montant_cents: montant } }, async () => {
      try {
        if (!(await dejaReservee(sql, id))) {
          const hp = await horsPlafond(sql, dep, c0.plateforme, montant);
          if (hp) throw new Error(hp);
          await sql.begin((tx) => reserverBudget(tx, { departementId: dep, canal, montantCents: montant, approbationId: c0.approbation_id, reference: `campagne:${id}`, simulation: false }));
        }
      } catch (e) {
        throw new ErreurBloquante(`réservation refusée : ${(e as Error).message}`, "budget");
      }
      return { sortie: { reserve_cents: montant } };
    });
    const c = await relire();
    if (c.connexion_statut !== "active") throw new ErreurBloquante("le compte Google Ads doit être reconnecté (page Campagnes) avant le lancement", "connexion");
    const jeton = await jetonValide(sql, c.connexion_id).catch(bloquante);
    const plan = c.ciblage as { mots_cles?: { texte: string; correspondance: string }[]; mots_cles_negatifs?: string[]; zones?: string[]; langues?: string[] };

    const ciblage = await ctx.etape("ciblage", { type: "outil", nom: "google.traduire_ciblage" }, async () => {
      const t = await g.traduireCiblageGoogle(jeton, c.compte_externe, plan).catch(bloquante);
      if (t.introuvables.length) throw new ErreurBloquante(`ciblage introuvable sur Google Ads : ${t.introuvables.join(", ")}`, "plateforme");
      await sql`update mkt.campagnes set ciblage_regie = ${sql.json(t as never)}, maj_le = now() where id = ${id}`;
      return { sortie: t };
    });

    await ctx.etape("creer", { type: "outil", nom: "google.creer_en_pause" }, async () => {
      await sql.begin((tx) => couverte(tx, c.approbation_id, "creer"));
      const [d] = await sql`update mkt.campagnes set debut_le = coalesce(debut_le, now() + interval '10 minutes'), fin_le = coalesce(fin_le, now() + make_interval(days => duree_jours))
                            where id = ${id} returning debut_le, fin_le`;
      const nom = `${c.nom} [BH ${id.slice(0, 8)}]`;
      const page = c.page_arrivee as string | null;
      const annonces = (c.creations as { titres?: string[]; descriptions?: string[]; url_finale?: string }[]).map((a) => {
        const url = a.url_finale ?? page;
        if (!url) throw new ErreurBloquante("annonce sans page d'arrivée : renseignez-la sur la page Campagnes", "plateforme");
        return { titres: a.titres ?? [], descriptions: a.descriptions ?? [], url: lienSuivi(url, c.nom, "google", c.id) };
      });
      const deja = ((await relire()).creations_externes as g.ObjetsGoogle[])[0] ?? {};
      let f: g.ObjetsGoogle = deja;
      try {
        f = await g.creerCampagneGoogle(jeton, { client: c.compte_externe, nom, quotidienCentimes: Number(c.budget_quotidien_cents), debut: new Date(d.debut_le), fin: new Date(d.fin_le),
          fuseau: fuseauDe(c), ciblage, motsCles: plan.mots_cles ?? [], negatifs: plan.mots_cles_negatifs ?? [], annonces }, deja,
          async (x) => { await sql`update mkt.campagnes set creations_externes = ${sql.json([x] as never)}, id_externe = ${x.campagne ?? null},
                                   statut = case when ${Boolean(x.campagne)} then 'brouillon' else statut end, maj_le = now() where id = ${id}`; });
      } catch (e) { bloquante(e); }
      await sql`insert into mkt.actions_externes (departement_id, campagne_id, approbation_id, capacite, mode, cle_idempotence, requete, reponse, statut)
                values (${dep}, ${id}, ${c.approbation_id}, 'creer_brouillon', 'live', ${`${id}:creer`}, ${sql.json({ nom, ciblage: ciblage.libelles, liens: annonces.map((a) => a.url) } as never)},
                        ${sql.json(f as never)}, 'confirmee') on conflict (cle_idempotence) do nothing`;
      return { sortie: f };
    });

    await ctx.etape("relire-brouillon", { type: "controle", nom: "relecture de la campagne sur Google Ads" }, async () => {
      const x = await relire();
      const r = await g.lireCampagneGoogle(jeton, x.compte_externe, x.id_externe).catch(bloquante);
      if (!["PAUSED", "ENABLED"].includes(r.status)) throw new ErreurBloquante(`campagne Google Ads dans un état inattendu : ${r.status}`, "plateforme");
      return { sortie: { statut: r.status } };
    });

    await ctx.etape("activer", { type: "outil", nom: "google.activer" }, async () => {
      const x = await relire();
      await sql.begin(async (tx) => {
        await couverte(tx, x.approbation_id, "activer");
        const [arret] = await tx`select mkt.arret_effectif(${dep}) as a`;
        if (arret.a) throw new ErreurBloquante("arrêt d'urgence ou direction suspendue", "arret");
      });
      if (!x.non_politique_confirme) throw new ErreurBloquante("confirmation « pas de publicité politique » absente", "approbation");
      await g.statutCampagneGoogle(jeton, x.compte_externe, x.id_externe, "ENABLED").catch(bloquante);
      await sql`update mkt.campagnes set statut = 'active', jour_simule = 0, prochain_jour_le = null, derniere_lecture_le = null, maj_le = now() where id = ${id}`;
      await sql`insert into mkt.actions_externes (departement_id, campagne_id, approbation_id, capacite, mode, cle_idempotence, requete, reponse, statut)
                values (${dep}, ${id}, ${x.approbation_id}, 'activer', 'live', ${`${id}:activer`}, ${sql.json({ campagne: x.id_externe } as never)}, ${sql.json({ statut: "ENABLED" } as never)}, 'confirmee')
                on conflict (cle_idempotence) do nothing`;
      return { sortie: { statut: "ENABLED" } };
    });
  } catch (e) {
    if (e instanceof ErreurBloquante) await sql`update mkt.campagnes set statut = 'erreur', motif_statut = ${e.message.slice(0, 500)}, maj_le = now() where id = ${id} and statut in ('approuvee', 'brouillon')`;
    throw e;
  }
  await journaliser(sql, { departementId: dep, acteurType: "systeme", action: "campagne.activee", cibleType: "campagne", cibleId: id, autorisationRef: c0.approbation_id, metadonnees: { mode: "live", regie: "google_ads" } });
  await signaler(dep, "campagne_active", { campagne_id: id, nom: c0.nom, reel: true }, sql);
  return { statut: "succeeded", resultat: { campagne: id, statut: "active", reel: true } };
}

/**
 * Lancement d'une campagne ChatGPT Ads réelle : réservation unique, pays ciblés (ChatGPT Ads ne
 * cible que des pays ; une région est refusée et nommée), campagne au clic plafonnée à vie au
 * montant approuvé, groupe avec les sujets de conversation et une enchère fixe prudente, annonces ;
 * tout EN PAUSE, chaque objet enregistré aussitôt ; relecture ; activation après approbation (les
 * annonces passent ensuite la revue d'OpenAI avant de diffuser).
 */
async function executerReelleChatgpt(ctx: Contexte, c0: postgres.Row, montant: number, canal: string): Promise<Issue> {
  const sql = connexion();
  const id = c0.id as string;
  const dep = c0.departement_id as string;
  const relire = async () => (await sql`select c.*, x.compte_externe, x.page_arrivee, x.statut as connexion_statut
                                         from mkt.campagnes c join mkt.connexions x on x.id = c.connexion_id where c.id = ${id}`)[0];
  try {
    await ctx.etape("reservation", { type: "calcul", nom: "réservation au grand livre", entree: { montant_cents: montant } }, async () => {
      try {
        if (!(await dejaReservee(sql, id))) {
          const hp = await horsPlafond(sql, dep, c0.plateforme, montant);
          if (hp) throw new Error(hp);
          await sql.begin((tx) => reserverBudget(tx, { departementId: dep, canal, montantCents: montant, approbationId: c0.approbation_id, reference: `campagne:${id}`, simulation: false }));
        }
      } catch (e) {
        throw new ErreurBloquante(`réservation refusée : ${(e as Error).message}`, "budget");
      }
      return { sortie: { reserve_cents: montant } };
    });
    const c = await relire();
    if (c.connexion_statut !== "active") throw new ErreurBloquante("la clé ChatGPT Ads doit être remplacée (page Campagnes) avant le lancement", "connexion");
    const cle = await jetonValide(sql, c.connexion_id).catch(bloquante);
    const plan = c.ciblage as { sujets?: string[]; zones?: string[] };
    const zones = o.traduireZones(plan.zones ?? []);
    if (zones.introuvables.length) throw new ErreurBloquante(`ciblage impossible sur ChatGPT Ads : ${zones.introuvables.join(", ")}`, "plateforme");
    await sql`update mkt.campagnes set ciblage_regie = ${sql.json({ libelles: { zones: zones.pays, sujets: plan.sujets ?? [] } } as never)} where id = ${id}`;

    await ctx.etape("creer", { type: "outil", nom: "chatgpt.creer_en_pause" }, async () => {
      await sql.begin((tx) => couverte(tx, c.approbation_id, "creer"));
      await sql`update mkt.campagnes set debut_le = coalesce(debut_le, now()), fin_le = coalesce(fin_le, now() + make_interval(days => duree_jours)) where id = ${id}`;
      const nom = `${c.nom} [BH ${id.slice(0, 8)}]`;
      const annonces = (c.creations as { titre?: string; texte?: string; url_finale?: string }[]).map((a) => {
        const url = a.url_finale ?? c.page_arrivee;
        if (!url) throw new ErreurBloquante("annonce sans page d'arrivée : renseignez-la sur la page Campagnes", "plateforme");
        return { titre: String(a.titre ?? ""), texte: String(a.texte ?? ""), url };
      });
      const visuel = (c.visuels as { images?: { url: string }[] }[]).flatMap((v) => v.images ?? []).map((im) => im.url)[0] ?? null;
      const utm = codeCampagne(c.nom, c.id);
      const deja = ((await relire()).creations_externes as o.ObjetsChatgpt[])[0] ?? {};
      let f: o.ObjetsChatgpt = deja;
      try {
        f = await o.creerCampagneChatgpt(cle, { nom, totalCentimes: Number(c.budget_quotidien_cents) * c.duree_jours, pays: zones.pays, sujets: plan.sujets ?? [],
          cpcMaxCentimes: Math.round(o.CPC_MAX_EUR() * 100), utmCampagne: utm, annonces, visuel }, deja,
          async (x) => { await sql`update mkt.campagnes set creations_externes = ${sql.json([x] as never)}, id_externe = ${x.campagne ?? null},
                                   statut = case when ${Boolean(x.campagne)} then 'brouillon' else statut end, maj_le = now() where id = ${id}`; });
      } catch (e) { bloquante(e); }
      await sql`insert into mkt.actions_externes (departement_id, campagne_id, approbation_id, capacite, mode, cle_idempotence, requete, reponse, statut)
                values (${dep}, ${id}, ${c.approbation_id}, 'creer_brouillon', 'live', ${`${id}:creer`}, ${sql.json({ nom, pays: zones.pays, sujets: plan.sujets ?? [] } as never)},
                        ${sql.json(f as never)}, 'confirmee') on conflict (cle_idempotence) do nothing`;
      return { sortie: f };
    });

    await ctx.etape("relire-brouillon", { type: "controle", nom: "relecture de la campagne sur ChatGPT Ads" }, async () => {
      const x = await relire();
      const r = await o.lireCampagneChatgpt(cle, x.id_externe).catch(bloquante);
      if (!["paused", "active"].includes(r.status)) throw new ErreurBloquante(`campagne ChatGPT Ads dans un état inattendu : ${r.status}`, "plateforme");
      return { sortie: { statut: r.status } };
    });

    await ctx.etape("activer", { type: "outil", nom: "chatgpt.activer" }, async () => {
      const x = await relire();
      await sql.begin(async (tx) => {
        await couverte(tx, x.approbation_id, "activer");
        const [arret] = await tx`select mkt.arret_effectif(${dep}) as a`;
        if (arret.a) throw new ErreurBloquante("arrêt d'urgence ou direction suspendue", "arret");
      });
      if (!x.non_politique_confirme) throw new ErreurBloquante("confirmation « pas de publicité politique » absente", "approbation");
      await o.activerChatgpt(cle, (x.creations_externes as o.ObjetsChatgpt[])[0]).catch(bloquante);
      await sql`update mkt.campagnes set statut = 'active', jour_simule = 0, prochain_jour_le = null, derniere_lecture_le = null, maj_le = now() where id = ${id}`;
      await sql`insert into mkt.actions_externes (departement_id, campagne_id, approbation_id, capacite, mode, cle_idempotence, requete, reponse, statut)
                values (${dep}, ${id}, ${x.approbation_id}, 'activer', 'live', ${`${id}:activer`}, ${sql.json({ campagne: x.id_externe } as never)}, ${sql.json({ statut: "active" } as never)}, 'confirmee')
                on conflict (cle_idempotence) do nothing`;
      return { sortie: { statut: "active" } };
    });
  } catch (e) {
    if (e instanceof ErreurBloquante) await sql`update mkt.campagnes set statut = 'erreur', motif_statut = ${e.message.slice(0, 500)}, maj_le = now() where id = ${id} and statut in ('approuvee', 'brouillon')`;
    throw e;
  }
  await journaliser(sql, { departementId: dep, acteurType: "systeme", action: "campagne.activee", cibleType: "campagne", cibleId: id, autorisationRef: c0.approbation_id, metadonnees: { mode: "live", regie: "chatgpt_ads" } });
  await signaler(dep, "campagne_active", { campagne_id: id, nom: c0.nom, reel: true }, sql);
  return { statut: "succeeded", resultat: { campagne: id, statut: "active", reel: true } };
}
