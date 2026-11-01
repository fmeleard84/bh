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
import { creerMission, enregistrerExecuteur, ErreurBloquante, type Contexte, type Issue } from "./orchestrateur";
import { reserverBudget } from "./strategie";
import { graineDe } from "./simulateur-linkedin";
import { estQualifie, leadSimule, plateforme, type IdPlateforme, type PlanGenerique, type ReglesArret } from "./plateformes";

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
  await sql.begin(async (tx) => {
    const [cx] = await tx`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle)
                          values (${dep}, ${idPlateforme}, 'simulation', ${`SIM-${dep.slice(0, 8)}`}, ${`Compte ${P.nom} (simulateur)`})
                          on conflict (departement_id, fournisseur, compte_externe) do update set statut = 'active' returning id`;
    for (const c of plans) {
      const total = c.budget_quotidien_eur * c.duree_jours;
      const [a] = await tx`insert into mkt.approbations (departement_id, type, objet_type, titre, perimetre, montant_cents, valide_du, valide_au, demandee_par_type, justification)
        values (${dep}, 'depense', 'campagne', ${`Campagne ${P.nom} « ${c.nom} »`},
                ${tx.json({ plateforme: idPlateforme, mode: "simulation", compte: `SIM-${dep.slice(0, 8)}`, campagne: c.nom, canal: p?.canal ?? P.nom,
                            budget_quotidien_eur: c.budget_quotidien_eur, duree_jours: c.duree_jours, budget_total_eur: total,
                            actions: ["creer", "activer", "mettre_en_pause"], regles_arret: c.regles_arret } as never)},
                ${Math.round(total * 100)}, now(), now() + make_interval(days => ${c.duree_jours + 14}), 'directeur', ${`Objectif : ${c.objectif}`})
        returning id`;
      // La cible de qualification (Google, ChatGPT) voyage avec le ciblage : c'est elle qui juge les leads.
      const ciblage = c.cible_qualification ? { ...c.ciblage, cible_qualification: c.cible_qualification } : c.ciblage;
      await tx`insert into mkt.campagnes (departement_id, connexion_id, mission_id, approbation_id, plateforme, nom, objectif, ciblage, creations, regles_arret,
                                          budget_quotidien_cents, duree_jours, audience_estimee)
               values (${dep}, ${cx.id}, ${m.id}, ${a.id}, ${idPlateforme}, ${c.nom}, ${c.objectif}, ${tx.json(ciblage as never)}, ${tx.json(c.creations as never)},
                       ${tx.json(c.regles_arret as never)}, ${Math.round(c.budget_quotidien_eur * 100)}, ${c.duree_jours}, ${P.audience(c)})`;
    }
    await journaliser(tx, { departementId: dep, acteurType: "directeur", action: "campagnes.proposees", metadonnees: { nombre: plans.length, plateforme: idPlateforme } });
  });
  await signaler(dep, "campagne_proposee", { nombre: plans.length, plateforme: idPlateforme }, sql);
  return plans.length;
}

// ─── Décisions du propriétaire ─────────────────────────────────────────────

export async function approuverCampagne(user: Pick<SessionUser, "id">, campagneId: string, sql: Sql = sysSql()): Promise<string> {
  let dep = "";
  let nomRegie = "";
  await sql.begin(async (tx) => {
    const [c] = await tx`select * from mkt.campagnes where id = ${campagneId} for update`;
    if (!c) throw new ErreurMetier("campagne introuvable");
    if (!(await peutGerer(user.id, c.departement_id, tx))) throw new ErreurDroit("droit insuffisant");
    if (c.statut !== "proposee") throw new ErreurMetier(`campagne déjà ${c.statut}`);
    dep = c.departement_id;
    nomRegie = plateforme(c.plateforme).nom;
    await tx`update mkt.approbations set statut = 'approuvee', decidee_par = ${user.id}, decidee_le = now() where id = ${c.approbation_id} and statut = 'demandee'`;
    await tx`update mkt.campagnes set statut = 'approuvee', maj_le = now() where id = ${campagneId}`;
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "depense.approuvee", cibleType: "campagne", cibleId: campagneId, autorisationRef: c.approbation_id });
  });
  return creerMission({ departementId: dep, type: "execution_campagne", titre: `Lancement de la campagne ${nomRegie}`, cle: `execution-${campagneId}`,
    contexte: { campagne_id: campagneId }, priorite: 70, enFile: true, acteur: { type: "utilisateur", id: user.id } }, sql);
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

/** Arrêt manuel par le propriétaire (toujours possible, sans approbation). */
export async function arreterCampagne(user: Pick<SessionUser, "id">, campagneId: string, sql: Sql = sysSql()): Promise<void> {
  const [c] = await sql`select departement_id, statut from mkt.campagnes where id = ${campagneId}`;
  if (!c) throw new ErreurMetier("campagne introuvable");
  if (!(await peutGerer(user.id, c.departement_id, sql))) throw new ErreurDroit("droit insuffisant");
  if (c.statut !== "active") throw new ErreurMetier("la campagne n'est pas active");
  await mettreEnPause(sql, campagneId, "arrêtée par le propriétaire", { type: "utilisateur", id: user.id });
}

// ─── Actions sur la régie : idempotentes, contrôlées au moment de l'action ─

async function actionExterne<T>(sql: Sql, o: { dep: string; campagneId: string; approbationId: string | null; capacite: string; cle: string; requete: unknown },
  faire: (tx: Tx) => Promise<T>): Promise<T | null> {
  return sql.begin(async (tx) => {
    const [deja] = await tx`select reponse from mkt.actions_externes where cle_idempotence = ${o.cle} and statut = 'confirmee'`;
    if (deja) return deja.reponse as T; // une reprise ne rejoue jamais une action déjà confirmée
    const reponse = await faire(tx);
    await tx`insert into mkt.actions_externes (departement_id, campagne_id, approbation_id, capacite, mode, cle_idempotence, requete, reponse, statut)
             values (${o.dep}, ${o.campagneId}, ${o.approbationId}, ${o.capacite}, 'simulation', ${o.cle}, ${tx.json(o.requete as never)}, ${tx.json((reponse ?? null) as never)}, 'confirmee')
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

  await ctx.etape("reservation", { type: "calcul", nom: "réservation au grand livre", entree: { montant_cents: montant } }, async () => {
    try {
      await sql.begin((tx) => reserverBudget(tx, { departementId: dep, canal: plafond?.canal ?? P.nom, montantCents: montant, approbationId: c.approbation_id, reference: `campagne:${id}`, simulation: true }));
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
  const [c] = await sql`select departement_id, approbation_id, jour_simule from mkt.campagnes where id = ${id}`;
  await actionExterne(sql, { dep: c.departement_id, campagneId: id, approbationId: c.approbation_id, capacite: "mettre_en_pause", cle: `${id}:pause:${c.jour_simule}`, requete: { motif } }, async (tx) => {
    await tx`update mkt.campagnes set statut = 'en_pause', motif_statut = ${motif}, prochain_jour_le = null, maj_le = now() where id = ${id}`;
    return { statut: "PAUSED" };
  });
  await journaliser(sql, { departementId: c.departement_id, acteurType: acteur.type, acteurId: acteur.id, action: "campagne.en_pause", cibleType: "campagne", cibleId: id, metadonnees: { motif } });
  await signaler(c.departement_id, "campagne_alerte", { campagne_id: id, motif }, sql);
}

// ─── Simulation : une journée de diffusion par pas d'horloge ───────────────

export interface Totaux { jours: number; impressions: number; clics: number; depense_eur: number; leads: number; leads_qualifies: number; cout_par_lead_eur: number | null; ctr_pct: number | null }
export async function totaux(sql: Sql | Tx, campagneId: string): Promise<Totaux> {
  const [t] = await sql`select count(*)::int as jours, coalesce(sum(impressions), 0)::int as impressions, coalesce(sum(clics), 0)::int as clics,
                               coalesce(sum(depense_cents), 0)::int as depense, coalesce(sum(leads), 0)::int as leads,
                               (select count(*)::int from mkt.leads where campagne_id = ${campagneId} and qualification = 'qualifie') as qualifies
                        from mkt.metriques where campagne_id = ${campagneId}`;
  const depense = t.depense / 100;
  return { jours: t.jours, impressions: t.impressions, clics: t.clics, depense_eur: depense, leads: t.leads, leads_qualifies: t.qualifies,
    cout_par_lead_eur: t.leads ? Math.round((depense / t.leads) * 100) / 100 : null, ctr_pct: t.impressions ? Math.round((t.clics / t.impressions) * 10000) / 100 : null };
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
    let motif = "";
    if (regles?.depense_max_eur && t.depense_eur >= regles.depense_max_eur) motif = `dépense maximale atteinte (${t.depense_eur} € ≥ ${regles.depense_max_eur} €)`;
    else if (j >= 3 && t.leads > 0 && regles?.cout_par_lead_max_eur && t.cout_par_lead_eur! > regles.cout_par_lead_max_eur) motif = `coût par lead de ${t.cout_par_lead_eur} € au-delà du maximum (${regles.cout_par_lead_max_eur} €)`;
    else if (j >= 3 && t.leads === 0 && regles?.cout_par_lead_max_eur && t.depense_eur >= regles.cout_par_lead_max_eur) motif = `aucun lead pour ${t.depense_eur} € dépensés`;
    else if (j >= 3 && regles?.ctr_min_pct && t.ctr_pct !== null && t.ctr_pct < regles.ctr_min_pct) motif = `taux de clic de ${t.ctr_pct} % sous le minimum (${regles.ctr_min_pct} %)`;
    if (motif) { await mettreEnPause(sql, c.id, `règle d'arrêt : ${motif}`, { type: "systeme" }); continue; }
    if (j >= c.duree_jours) {
      await sql`update mkt.campagnes set statut = 'terminee', prochain_jour_le = null, maj_le = now() where id = ${c.id}`;
      await signaler(c.departement_id, "campagne_terminee", { campagne_id: c.id, nom: c.nom, totaux: t }, sql);
    }
  }
  return dues.length;
}

/** Fin de campagne (terminée ou en pause) : la réservation non consommée est libérée. */
export async function libererReliquat(sql: Sql, campagneId: string): Promise<void> {
  await sql`insert into mkt.budget_mouvements (departement_id, approbation_id, canal, type, montant_cents, mois, simulation, reference, motif)
            select r.departement_id, r.approbation_id, r.canal, 'liberation',
                   greatest(0, r.montant_cents - coalesce((select sum(montant_cents) from mkt.budget_mouvements x where x.reference like ${`campagne:${campagneId}:j%`} and x.type = 'liberation'), 0)),
                   to_char(now(), 'YYYY-MM'), true, ${`campagne:${campagneId}:fin`}, 'réservation non consommée libérée'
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
  // Pôle éditorial : commandes approuvées envoyées à la Rédaction, suivi de production et de publication.
  const editorial = await synchroniserRedaction(sql).catch((e) => { console.error("rédaction", e); return { envoyees: 0, suivies: 0, publiees: 0 }; });
  // Prospection → leads (réponses « intéressé »), puis analyse mensuelle des directions actives.
  await synchroniserProspection(sql).catch((e) => console.error("prospection → leads", e));
  for (const d of await sql`select id from mkt.departements where statut = 'actif' and not suspendu`) {
    await assurerAnalyse(sql, d.id, { type: "systeme" }).catch((e) => console.error("analyse", e));
  }
  for (const c of await sql`select id from mkt.campagnes where statut in ('terminee', 'en_pause') and not exists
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
