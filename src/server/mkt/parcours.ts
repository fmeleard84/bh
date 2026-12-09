import type postgres from "postgres";
import { ESSAIS_EQUIPE } from "./equipe";
import { ETAPES, questionsOuvertes, type CleEtape, type Verbe } from "./a-faire";

/**
 * Parcours d'une direction marketing, calculé depuis l'état réel : où en est-on, qu'est-ce qui
 * attend le propriétaire, et où cliquer. Affiché en tête de la vue d'ensemble.
 */
type Sql = postgres.Sql | postgres.TransactionSql;

export type EtatEtape = "fait" | "en_cours" | "a_vous" | "a_venir";
export interface Etape { cle: string; titre: string; detail: string; etat: EtatEtape; lien: string }
export interface ActionProprietaire { quoi: string; pourquoi: string; lien: string; libelle: string; facultatif?: boolean; verbe: Verbe }
/** Les quatre grandes étapes vues par le propriétaire (les six étapes détaillées y sont regroupées). */
export interface Phase { cle: CleEtape; titre: string; but: string; sortie: string; detail: string; etat: EtatEtape; lien: string }

export async function parcours(sql: Sql, dep: string, soc: string): Promise<{ etapes: Etape[]; actions: ActionProprietaire[]; phases: Phase[]; questions: number }> {
  const b = `/s/${soc}`;
  // Missions de l'équipe de la dernière stratégie validée (essais compris) : equipe-<spécialiste>-v<version>[-essaiN].
  const [v] = await sql`select version from mkt.strategies where departement_id = ${dep} and statut = 'validee' order by version desc limit 1`;
  const reEquipe = `^equipe-.+-v${v?.version ?? 0}(-essai[0-9]+)?$`;
  const [r] = await sql`select
      exists (select 1 from mkt.profils where departement_id = ${dep} and valide_le is not null) as profil_valide,
      (select valide_le is null from mkt.profils where departement_id = ${dep} order by version desc limit 1) as profil_maj_a_relire,
      (select max(version) from mkt.profils where departement_id = ${dep}) as profil_version,
      (select count(*)::int from mkt.missions where departement_id = ${dep} and type = 'agent' and contexte->>'agent_slug' in ('business-analyst', 'market-researcher', 'competitor-analyst') and statut = 'succeeded') as audits_finis,
      (select count(*)::int from mkt.missions where departement_id = ${dep} and type = 'agent' and contexte->>'agent_slug' in ('business-analyst', 'market-researcher', 'competitor-analyst')) as audits,
      (select statut from mkt.strategies where departement_id = ${dep} order by version desc limit 1) as strategie,
      (select version from mkt.strategies where departement_id = ${dep} and statut = 'validee' order by version desc limit 1) as strategie_validee,
      (select count(*)::int from mkt.missions where departement_id = ${dep} and cle like 'equipe-%' and statut in ('planned', 'queued', 'running', 'waiting')) as equipe_en_cours,
      (select count(*)::int from mkt.missions where departement_id = ${dep} and cle ~ ${reEquipe} and statut = 'succeeded' and coalesce(resultat->>'accepte', 'true') <> 'false') as equipe_finie,
      (select count(*)::int from (select bool_or(not (statut in ('failed', 'cancelled', 'expired', 'rejected') or (statut = 'succeeded' and resultat->>'accepte' = 'false')))
                                         as vivant, count(*) as n
                                  from mkt.missions where departement_id = ${dep} and cle ~ ${reEquipe} group by regexp_replace(cle, '-essai[0-9]+$', '')) g
       where not g.vivant and g.n >= ${ESSAIS_EQUIPE}) as equipe_non_aboutie,
      (select count(*)::int from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'marketing-strategist' and statut in ('planned', 'queued', 'running', 'waiting')) as strategie_en_cours,
      (select count(*)::int from mkt.contenus where departement_id = ${dep} and statut = 'a_valider') as contenus,
      (select count(*)::int from mkt.commandes_editoriales where departement_id = ${dep} and statut = 'proposee') as sujets,
      (select count(*)::int from mkt.commandes_editoriales where departement_id = ${dep} and statut in ('envoyee', 'en_production', 'a_relire', 'publiee')) as sujets_lances,
      (select count(*)::int from mkt.campagnes where departement_id = ${dep} and statut = 'proposee') as campagnes,
      (select count(*)::int from mkt.campagnes where departement_id = ${dep} and statut in ('approuvee', 'brouillon', 'active', 'terminee', 'en_pause')) as campagnes_lancees,
      (select count(*)::int from mkt.propositions_cibles where departement_id = ${dep} and statut = 'proposee') as cibles,
      (select count(*)::int from mkt.analyses where departement_id = ${dep}) as analyses,
      (select count(*)::int from mkt.analyses where departement_id = ${dep} and statut = 'proposee') as reallocations,
      (select count(*)::int from mkt.missions m where m.departement_id = ${dep} and m.type = 'agent' and m.statut in ('blocked', 'failed') and m.maj_le > now() - interval '14 days'
         and not exists (select 1 from mkt.missions x where x.departement_id = m.departement_id and x.type = 'agent' and x.cree_le > m.cree_le
                         and x.contexte->>'agent_slug' = m.contexte->>'agent_slug' and x.statut not in ('blocked', 'failed', 'cancelled'))) as arretees,
      (select count(*)::int from hub.echanges e join hub.lignes l on l.code = e.ligne_code join mkt.departements d on d.societe_code = l.societe_code
         where d.id = ${dep} and e.sens = 'sortant' and e.statut_envoi = 'a_valider') as emails_a_valider,
      (select count(*)::int from mkt.leads where departement_id = ${dep} and qualification = 'qualifie' and etape in ('nouveau', 'contacte', 'rendez_vous', 'demo')) as leads_ouverts`;
  // Questions en attente : le dernier message est du directeur et pose des questions numérotées.
  const ouvertes = await questionsOuvertes(sql, dep);
  r.questions = ouvertes.length;
  const actions: ActionProprietaire[] = [];
  if (r.questions) actions.push({ quoi: `${r.questions} question${r.questions > 1 ? "s" : ""} attend${r.questions > 1 ? "ent" : ""} votre réponse`, pourquoi: "Répondez à celles que vous pouvez, une par une ; « je ne sais pas » est une réponse utile.", lien: `${b}/direction#a-vous`, libelle: "Répondre", verbe: "repondre" });
  if (r.profil_valide === false && r.audits_finis >= 1 && !r.questions) actions.push({ quoi: "Validez le profil de l'entreprise", pourquoi: "La stratégie se lance dès que le profil est validé.", lien: `${b}/direction#valider`, libelle: "Relire et valider", verbe: "valider" });
  if (r.strategie === "proposee") actions.push({ quoi: "Une stratégie attend votre décision", pourquoi: "Canaux, budgets et objectifs : rien ne démarre sans votre validation.", lien: `${b}/strategie`, libelle: "Décider", verbe: "valider" });
  if (r.strategie === "non_aboutie") actions.push({ quoi: "La stratégie n'a pas abouti", pourquoi: "Un contrôle bloque (souvent un chiffre qui manque, comme la valeur d'un client) : lisez pourquoi, puis précisez-le ou demandez une nouvelle version.", lien: `${b}/strategie`, libelle: "Voir pourquoi", verbe: "completer" });
  if (r.campagnes) actions.push({ quoi: `${r.campagnes} campagne${r.campagnes > 1 ? "s" : ""} : dépense à approuver`, pourquoi: "Aucune dépense sans votre accord, campagne par campagne.", lien: `${b}/campagnes`, libelle: "Examiner", verbe: "valider" });
  if (r.sujets) actions.push({ quoi: `${r.sujets} sujet${r.sujets > 1 ? "s" : ""} du calendrier éditorial`, pourquoi: "Cochez ceux à commander à la Rédaction.", lien: `${b}/contenus`, libelle: "Choisir", verbe: "valider" });
  if (r.contenus) actions.push({ quoi: `${r.contenus} message${r.contenus > 1 ? "s" : ""} à valider`, pourquoi: "Messages de prospection et annonces rédigés par le Rédacteur.", lien: `${b}/contenus`, libelle: "Valider", verbe: "valider" });
  if (r.emails_a_valider) actions.push({ quoi: `${r.emails_a_valider} email${r.emails_a_valider > 1 ? "s" : ""} de prospection à valider`, pourquoi: "La séquence de prospection directe n'envoie rien tant que vous ne les avez pas validés.", lien: `/s/${soc}/prospection`, libelle: "Valider", verbe: "valider" });
  if (r.cibles) actions.push({ quoi: "Une cible de prospection est proposée", pourquoi: "Créez-la pour que la prospection trouve les comptes.", lien: `${b}/equipe`, libelle: "Voir la cible", verbe: "valider" });
  if (r.reallocations) actions.push({ quoi: "L'analyse propose de déplacer du budget", pourquoi: "Rien ne change sans votre approbation.", lien: `${b}/resultats`, libelle: "Décider", verbe: "valider" });
  if (r.profil_valide && r.profil_maj_a_relire) actions.push({ quoi: `Le directeur a enrichi le profil (v${r.profil_version})`, pourquoi: "Facultatif : relisez-le et validez cette version si elle vous convient.", lien: `${b}/direction#profil`, libelle: "Relire", facultatif: true, verbe: "completer" });
  if (r.equipe_non_aboutie) actions.push({ quoi: `${r.equipe_non_aboutie > 1 ? `${r.equipe_non_aboutie} plans de l'équipe n'ont` : "Un plan de l'équipe n'a"} pas abouti`, pourquoi: "Rien n'est proposé ni dépensé pour ce canal : dites au directeur si vous voulez le relancer autrement ou y renoncer.", lien: `${b}/direction`, libelle: "En parler", facultatif: true, verbe: "completer" });
  if (r.arretees) actions.push({ quoi: `${r.arretees > 1 ? `${r.arretees} travaux de l'équipe se sont arrêtés` : "Un travail de l'équipe s'est arrêté"} avant la fin`, pourquoi: "Rien ne se relance tout seul : dites au directeur s'il faut le refaire, ou autrement.", lien: `${b}/direction`, libelle: "En parler", verbe: "completer" });
  if (r.leads_ouverts) actions.push({ quoi: `${r.leads_ouverts} lead${r.leads_ouverts > 1 ? "s" : ""} en cours`, pourquoi: "Indiquez les rendez-vous, démos et clients : c'est ce qui mesure l'objectif.", lien: `${b}/leads`, libelle: "Mettre à jour", verbe: "completer" });

  const e = (cle: string, titre: string, detail: string, etat: EtatEtape, lien: string): Etape => ({ cle, titre, detail, etat, lien });
  const strategieFaite = Boolean(r.strategie_validee);
  const execution = r.campagnes_lancees + r.sujets_lances;
  const etapes: Etape[] = [
    e("profil", "Profil", r.profil_valide ? (r.profil_maj_a_relire ? `validé (v${r.profil_version} à relire)` : "validé") : r.questions ? "questions du directeur" : "à valider", r.profil_valide ? "fait" : "a_vous", `${b}/direction`),
    e("audit", "Audit", r.audits ? `${r.audits_finis}/${r.audits} études terminées` : "à lancer par le directeur", r.audits && r.audits_finis === r.audits ? "fait" : r.audits ? "en_cours" : "a_venir", b),
    e("strategie", "Stratégie", strategieFaite ? `v${r.strategie_validee} validée` : r.strategie === "proposee" ? "à décider" : r.strategie_en_cours ? "en préparation" : "après le profil", strategieFaite ? "fait" : r.strategie === "proposee" ? "a_vous" : r.strategie_en_cours ? "en_cours" : "a_venir", `${b}/strategie`),
    e("equipe", "Équipe et plans", !strategieFaite ? "après la stratégie" : r.equipe_en_cours ? "les spécialistes préparent leurs plans" : `${r.equipe_finie} plan${r.equipe_finie > 1 ? "s" : ""} livré${r.equipe_finie > 1 ? "s" : ""}${r.equipe_non_aboutie ? `, ${r.equipe_non_aboutie} non abouti${r.equipe_non_aboutie > 1 ? "s" : ""}` : ""}`, !strategieFaite ? "a_venir" : r.equipe_en_cours ? "en_cours" : (r.campagnes + r.sujets + r.contenus + r.cibles) ? "a_vous" : "fait", `${b}/equipe`),
    e("execution", "Exécution", execution ? `${r.campagnes_lancees} campagne${r.campagnes_lancees > 1 ? "s" : ""}, ${r.sujets_lances} sujet${r.sujets_lances > 1 ? "s" : ""} lancés` : "après vos approbations", execution ? "en_cours" : "a_venir", `${b}/campagnes`),
    e("pilotage", "Résultats et pilotage", r.analyses ? `${r.analyses} analyse${r.analyses > 1 ? "s" : ""}${r.reallocations ? ", réallocation à décider" : ""}` : "analyse mensuelle", r.reallocations ? "a_vous" : r.analyses ? "fait" : execution ? "en_cours" : "a_venir", `${b}/resultats`),
  ];
  if (!r.profil_valide && r.audits_finis >= 1) actions.push({ quoi: `${r.audits_finis} étude${r.audits_finis > 1 ? "s" : ""} de l'audit livrée${r.audits_finis > 1 ? "s" : ""}`, pourquoi: "Ce que l'équipe a appris de votre offre, du marché et des concurrents : utile pour répondre et pour relire le profil.", lien: `${b}/direction#etudes`, libelle: "Lire", facultatif: true, verbe: "lire" });

  // Quatre grandes étapes : découverte (profil + audit), stratégie, mise en œuvre (équipe + exécution), pilotage.
  const x = Object.fromEntries(etapes.map((y) => [y.cle, y]));
  const decouverte: EtatEtape = r.profil_valide ? "fait" : r.questions || r.audits_finis >= 1 && !(r.audits > r.audits_finis) ? "a_vous" : "en_cours";
  const detailDecouverte = r.profil_valide ? `profil v${r.profil_version} validé` : [
    r.questions ? `${r.questions} question${r.questions > 1 ? "s" : ""} pour vous` : "",
    r.audits ? `${r.audits_finis}/${r.audits} études` : "audit à lancer",
    r.audits_finis && !r.questions ? "profil à valider" : "",
  ].filter(Boolean).join(" · ");
  const miseEnOeuvre: EtatEtape = x.equipe.etat === "a_vous" ? "a_vous" : x.equipe.etat === "en_cours" || x.execution.etat === "en_cours" ? "en_cours" : x.equipe.etat === "a_venir" ? "a_venir" : "fait";
  const detail: Record<CleEtape, [string, EtatEtape, string]> = {
    decouverte: [detailDecouverte, decouverte, `${b}/direction`],
    strategie: [x.strategie.detail, x.strategie.etat, x.strategie.lien],
    mise_en_oeuvre: [x.execution.etat === "en_cours" ? x.execution.detail : x.equipe.detail, miseEnOeuvre, x.equipe.lien],
    pilotage: [x.pilotage.detail, x.pilotage.etat, x.pilotage.lien],
  };
  const phases: Phase[] = ETAPES.map((p) => ({ ...p, detail: detail[p.cle][0], etat: detail[p.cle][1], lien: detail[p.cle][2] }));
  return { etapes, actions, phases, questions: r.questions };
}

/** Spécialistes de ces rôles qui préparent leur livrable (pour les onglets encore vides). */
export async function enPreparation(sql: postgres.Sql | postgres.TransactionSql, dep: string, slugs: string[]): Promise<{ slug: string; nom: string; etat: string }[]> {
  const rows = await sql`select distinct on (contexte->>'agent_slug') contexte->>'agent_slug' as slug, contexte->>'agent_nom' as nom, statut from mkt.missions
                         where departement_id = ${dep} and type = 'agent' and contexte->>'agent_slug' in ${sql(slugs)} and statut in ('planned', 'queued', 'running', 'waiting')
                         order by contexte->>'agent_slug', cree_le desc`;
  const etat: Record<string, string> = { planned: "prévu", queued: "en attente de son tour", running: "au travail", waiting: "attend une réponse" };
  return rows.map((r) => ({ slug: String(r.slug), nom: String(r.nom), etat: etat[r.statut] ?? r.statut }));
}
