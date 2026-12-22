import { manquantsBloquants } from "./decouverte";
import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import { inventaireMoyens, texteMoyens } from "./moyens";
import { texteApprentissages } from "./analyse";
import { versionPubliee } from "./catalogue";
import type { Livrable } from "./controles";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { signaler } from "./evenements";
import type { ValidationCanal } from "./controles-mesures";
import { annoncer, sansFaisabiliteContraire, texteStrategieProposee } from "./annonces";
import { creerMission } from "./orchestrateur";

/**
 * Stratégie (lot L6). Le Marketing Strategist propose ; le CODE recalcule l'entonnoir et vérifie
 * la cohérence (MODEL_BENCHMARK.md : Gemma ne croise pas spontanément entonnoir, capacité, budget
 * et taille de marché) ; le directeur relit ; le propriétaire valide, demande des modifications
 * ou refuse. Valider une stratégie alloue des plafonds budgétaires par canal, mais n'autorise
 * aucune dépense : chaque dépense passera par sa propre approbation.
 */
type Sql = postgres.Sql;

export interface DonneesStrategie {
  segments_prioritaires: { segment: string; pourquoi: string }[];
  positionnement: string;
  propositions_valeur: string[];
  canaux_retenus: { canal: string; pourquoi: string; moyens?: string[]; budget_mensuel_eur: number; indicateur: string; objectif_mensuel: number }[];
  canaux_ecartes: { canal: string; pourquoi: string }[];
  entonnoir: { objectif_clients: number; echeance: string; taux_contact_demo: number; taux_demo_client: number; cout_par_contact_eur: number;
    demos_par_semaine_max: number; taille_marche_cible: number; bases: string[];
    /** Clients déjà gagnés, comptés dans taille_marche_cible : ils ne sont plus à démarcher. */
    clients_actuels?: number };
  budget_mensuel_total_eur: number;
  validation_canaux_payants?: ValidationCanal[];
  faisabilite: { atteignable: boolean; explication: string };
  diagnostic_achat?: { comment_ils_achetent: string; recherche_active: boolean; declencheurs: string[]; acheteurs_nommables: boolean; nombre_comptes: number; freins: string[]; familles_de_canaux: string };
  economie?: { valeur_client_annuelle_eur: number; marge_pct: number; cout_max_par_client_eur: number; base: string };
  plan_tests: { hypothese: string; test: string; critere_succes: string; duree_semaines: number }[];
  planning: { periode: string; actions: string[] }[];
  risques: string[];
}

export interface Entonnoir {
  semaines: number; mois: number; clients: number; demos_necessaires: number; contacts_necessaires: number;
  capacite_demos: number; budget_necessaire_eur: number; budget_disponible_eur: number; saturation_marche: number | null;
  /** Contacts obtenus par la publicité (ils coûtent de l'argent) et contacts faits à la main par semaine (ils coûtent du temps). */
  contacts_payants?: number; contacts_main_par_semaine?: number;
  /** Démos que les objectifs mensuels des canaux produisent d'ici l'échéance (null : aucun canal ne vise des démos). */
  demos_prevues?: number | null;
  atteignable: boolean; raisons: string[];
}

/** Montant mensuel lu dans un texte libre (« 500 € / mois », « 1 000 € »), ou null. */
export function montantMensuel(texte: string | undefined | null): number | null {
  const m = String(texte ?? "").replace(/ /g, " ").match(/(\d[\d\s.,]*)\s*(k|K)?\s*(€|eur|euros)/i);
  if (!m) return null;
  const n = Number(m[1].replace(/[\s.]/g, "").replace(",", "."));
  return Number.isFinite(n) ? n * (m[2] ? 1000 : 1) : null;
}

const MOIS = ["jan", "fev", "mars", "avr", "mai", "juin", "juil", "aou", "sep", "oct", "nov", "dec"];
/** Échéance lue : AAAA-MM-JJ, JJ/MM/AAAA, ou en français (« fin décembre 2026 », « 31 décembre »). Null si illisible. */
export function lireEcheance(t: string, maintenant = new Date()): Date | null {
  const s = String(t ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  const n = s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const i = MOIS.findIndex((x) => n.includes(x));
  if (i < 0) return null;
  const annee = Number(n.match(/20\d{2}/)?.[0] ?? (i < maintenant.getUTCMonth() ? maintenant.getUTCFullYear() + 1 : maintenant.getUTCFullYear()));
  const jour = Number(n.match(/\b([0-3]?\d)\b(?!\d)/)?.[1] ?? 0);
  return jour >= 1 && jour <= 31 && !/fin/.test(n) ? new Date(Date.UTC(annee, i, jour)) : new Date(Date.UTC(annee, i + 1, 0));
}

/** Le calcul a le dernier mot : une stratégie ne se dit pas atteignable quand l'entonnoir dit le contraire. */
export function faisabiliteCalculee(f: DonneesStrategie["faisabilite"], calculs: Pick<Entonnoir, "atteignable" | "raisons"> & Partial<Entonnoir>): DonneesStrategie["faisabilite"] {
  if (calculs.atteignable) return f;
  const faudrait = ceQuIlFaudrait(calculs);
  const main = calculs.contacts_main_par_semaine ? ` Le plan suppose aussi environ ${calculs.contacts_main_par_semaine} contacts par semaine faits à la main (réseau, messages, téléphone).` : "";
  return { atteignable: false, explication: `Non atteignable d'après le calcul : ${calculs.raisons.join(" ; ")}.${faudrait ? ` Il faudrait ${faudrait}.` : ""}${main}` };
}

/** Ce qui rendrait l'objectif atteignable, d'après l'entonnoir : budget mensuel, rythme de démos. */
export function ceQuIlFaudrait(k: Partial<Entonnoir>): string {
  const p: string[] = [];
  if (k.budget_necessaire_eur && k.budget_disponible_eur !== undefined && k.budget_necessaire_eur > k.budget_disponible_eur * 1.05 && k.mois)
    p.push(`environ ${Math.ceil(k.budget_necessaire_eur / Math.max(k.mois, 1) / 10) * 10} € par mois de budget d'acquisition (au lieu de ${Math.round(k.budget_disponible_eur / Math.max(k.mois, 1))} €), ou une échéance plus lointaine`);
  if (k.demos_necessaires && Number.isFinite(k.demos_necessaires) && k.capacite_demos !== undefined && k.demos_necessaires > k.capacite_demos && k.semaines)
    p.push(`pouvoir tenir ${(Math.ceil((k.demos_necessaires / k.semaines) * 10) / 10).toLocaleString("fr-FR")} démos par semaine (capacité actuelle : ${k.capacite_demos} d'ici l'échéance)`);
  if (k.demos_prevues != null && k.demos_necessaires && Number.isFinite(k.demos_necessaires) && k.demos_prevues < k.demos_necessaires * 0.9 && k.mois)
    p.push(`des canaux qui produisent environ ${Math.ceil(k.demos_necessaires / Math.max(k.mois, 1))} démos par mois (au lieu de ${(Math.round((k.demos_prevues / Math.max(k.mois, 1)) * 10) / 10).toLocaleString("fr-FR")})`);
  return p.join(" ; ");
}

/**
 * Une révision de stratégie corrige un point et en perd souvent un autre : diagnostic d'achat,
 * économie, canaux écartés ou validation d'une régie retenue omis alors que la version précédente
 * les avait. Le code les reprend, et calcule le budget total s'il manque (somme des canaux).
 */
export function reprendreManquants(l: Livrable, precedent?: Livrable): { livrable: Livrable; rectifications: string[] } {
  const d = { ...(l.donnees ?? {}) } as unknown as DonneesStrategie;
  const p = precedent?.donnees as unknown as DonneesStrategie | undefined;
  const r: string[] = [];
  if (p?.diagnostic_achat?.comment_ils_achetent?.trim() && !d.diagnostic_achat?.comment_ils_achetent?.trim()) { d.diagnostic_achat = p.diagnostic_achat; r.push("Diagnostic d'achat omis dans la révision : repris de la version précédente."); }
  if (p?.economie && p.economie.cout_max_par_client_eur > 0 && !((d.economie?.cout_max_par_client_eur ?? 0) > 0)) { d.economie = p.economie; r.push("Économie omise dans la révision : reprise de la version précédente."); }
  if (p?.canaux_ecartes?.length && !d.canaux_ecartes?.length) { d.canaux_ecartes = p.canaux_ecartes; r.push("Canaux écartés omis dans la révision : repris de la version précédente."); }
  const sections: [keyof DonneesStrategie, string][] = [["segments_prioritaires", "Cibles prioritaires"], ["propositions_valeur", "Propositions de valeur"], ["plan_tests", "Plan de tests"], ["planning", "Planning"], ["risques", "Risques"]];
  for (const [k, nom] of sections) {
    const avant = p?.[k] as unknown[] | undefined, apres = d[k] as unknown[] | undefined;
    if (avant?.length && !apres?.length) { (d as unknown as Record<string, unknown>)[k] = avant; r.push(`${nom} omis dans la révision : repris de la version précédente.`); }
  }
  if (p?.positionnement?.trim() && !d.positionnement?.trim()) { d.positionnement = p.positionnement; r.push("Positionnement omis dans la révision : repris de la version précédente."); }
  const retenus = new Set((d.canaux_retenus ?? []).flatMap((c) => c.moyens ?? []));
  for (const v of p?.validation_canaux_payants ?? []) {
    if (retenus.has(v.moyen) && !(d.validation_canaux_payants ?? []).some((x) => x.moyen === v.moyen)) {
      d.validation_canaux_payants = [...(d.validation_canaux_payants ?? []), v];
      r.push(`Validation de ${v.moyen} omise dans la révision : reprise de la version précédente.`);
    }
  }
  const somme = (d.canaux_retenus ?? []).reduce((a, c) => a + (Number(c.budget_mensuel_eur) || 0), 0);
  if (!(d.budget_mensuel_total_eur > 0) && somme > 0) { d.budget_mensuel_total_eur = somme; r.push(`Budget mensuel total manquant : ${somme} €, somme des budgets des canaux.`); }
  return r.length ? { livrable: { ...l, donnees: d as unknown as Livrable["donnees"] }, rectifications: r } : { livrable: l, rectifications: [] };
}

/**
 * Une stratégie qui se dit encore atteignable contre le calcul, après qu'on le lui a signalé : le code
 * écrit la faisabilité (non atteignable, et ce qu'il faudrait) au lieu de la refuser pour ce seul motif.
 */
export function rectifierFaisabilite(l: Livrable): { livrable: Livrable; rectification: string | null } {
  const d = l.donnees as unknown as DonneesStrategie | undefined;
  if (!d?.entonnoir) return { livrable: l, rectification: null };
  const k = calculerEntonnoir(d);
  if (k.atteignable) return { livrable: l, rectification: null };
  const faisabilite = faisabiliteCalculee(d.faisabilite, k);
  const resume = resumeSelonCalcul(l.resume ?? "", k);
  if (resume === l.resume && faisabilite.explication === d.faisabilite?.explication && !d.faisabilite?.atteignable) return { livrable: l, rectification: null };
  return { livrable: { ...l, resume, donnees: { ...l.donnees, faisabilite } }, rectification: `Faisabilité réécrite par le calcul : ${faisabilite.explication}` };
}

/**
 * Résumé d'une stratégie que le calcul dit non atteignable : sans phrase « atteignable / réalisable »
 * contraire, sans ancienne explication recopiée (chiffres périmés), et terminé par celle du calcul.
 */
export function resumeSelonCalcul(resume: string, k: Entonnoir): string {
  if (k.atteignable) return resume;
  const explication = faisabiliteCalculee({ atteignable: true, explication: "" }, k).explication;
  const nettoye = sansFaisabiliteContraire(resume, k).split(/(?<=[.!?])\s+/)
    .filter((p) => !/^(Non atteignable d'après le calcul|Il faudrait (environ|pouvoir|des canaux)|Le plan suppose aussi environ)/.test(p.trim())).join(" ").trim();
  return `${nettoye} ${explication}`.trim();
}

/**
 * Doublons d'une liste de canaux (même nom, à la casse et aux espaces près) : le premier est gardé.
 * Glimmer, en recopiant un JSON mal refermé, répétait un canal ou écartait trois fois « Google Ads » (2026-12-22).
 */
export function sansDoublons(l: Livrable): { livrable: Livrable; rectification: string | null } {
  const d = l.donnees as unknown as DonneesStrategie | undefined;
  if (!d) return { livrable: l, rectification: null };
  const cle = (c: { canal?: string }) => String(c.canal ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const retires: string[] = [];
  const unique = <T extends { canal?: string }>(xs: T[] | undefined): T[] | undefined => {
    if (!Array.isArray(xs)) return xs;
    const vus = new Set<string>();
    return xs.filter((c) => { const k = cle(c); if (!k || !vus.has(k)) { vus.add(k); return true; } retires.push(c.canal ?? ""); return false; });
  };
  const retenus = unique(d.canaux_retenus), ecartes = unique(d.canaux_ecartes);
  if (!retires.length) return { livrable: l, rectification: null };
  return { livrable: { ...l, donnees: { ...l.donnees, canaux_retenus: retenus, canaux_ecartes: ecartes } as Livrable["donnees"] },
    rectification: `Canal répété retiré : ${[...new Set(retires)].map((c) => `« ${c} »`).join(", ")}.` };
}

/**
 * Taux de l'entonnoir relevé d'une version à l'autre sans chiffre réel pour le justifier : le modèle
 * ajustait son hypothèse pour faire tenir le calcul (20 % → 25 %, 2026-12-22). Le code reprend le taux
 * précédent ; le calcul dit ensuite honnêtement si l'objectif tient.
 */
export function tauxSansRelevement(l: Livrable, precedent: Livrable | undefined): { livrable: Livrable; rectification: string | null } {
  const d = l.donnees as unknown as DonneesStrategie | undefined, p = precedent?.donnees as unknown as DonneesStrategie | undefined;
  if (!d?.entonnoir || !p?.entonnoir) return { livrable: l, rectification: null };
  // Relèvement permis seulement si la révision apporte une base nouvelle qui cite un chiffre réel (propriétaire, mesure).
  const anciennes = new Set(p.entonnoir.bases ?? []);
  if (tauxJustifie((d.entonnoir.bases ?? []).filter((x) => !anciennes.has(x)))) return { livrable: l, rectification: null };
  const e = { ...d.entonnoir }; const faits: string[] = [];
  for (const [t, nom] of [["taux_contact_demo", "contact → démo"], ["taux_demo_client", "démo → client"]] as const) {
    const avant = Number(p.entonnoir[t]), apres = Number(e[t]);
    if (avant > 0 && avant <= 1 && apres > avant * 1.001) { e[t] = avant; faits.push(`${nom} ${pourcent(apres)} ramené à ${pourcent(avant)}`); }
  }
  if (!faits.length) return { livrable: l, rectification: null };
  return { livrable: { ...l, donnees: { ...l.donnees, entonnoir: e } as Livrable["donnees"] },
    rectification: `Taux relevé sans chiffre réel pour le justifier, repris de la version précédente : ${faits.join(", ")}.` };
}
const pourcent = (x: number) => `${(Math.round(x * 1000) / 10).toLocaleString("fr-FR")} %`;

/**
 * Repères donnés au stratège avant qu'il chiffre l'entonnoir : la date, les comptages du registre et
 * les règles que le code vérifiera. Sans eux, Glimmer raisonnait sur deux ans et visait plus de
 * contacts que le marché n'en compte (5 sorties sur 5, 2026-12-22).
 */
export function reperesEntonnoir(mesures: { type: string; statut: string; entree: Record<string, unknown>; resultat: unknown }[], maintenant = new Date()): string {
  const comptages = mesures.filter((m) => m.type === "comptage_entreprises" && m.statut === "mesure")
    .map((m) => ({ total: Number((m.resultat as { total?: number })?.total), entree: m.entree }))
    .filter((m) => m.total > 0)
    .map((m) => `- ${m.total.toLocaleString("fr-FR")} entreprises (${Object.entries(m.entree).map(([k, v]) => `${k} : ${Array.isArray(v) ? v.join(", ") : v}`).join(" ; ")})`);
  return [
    `Repères calculés par BH pour l'entonnoir (le code le recalcule ensuite avec ces règles) :`,
    `- nous sommes le ${maintenant.toISOString().slice(0, 10)} ; l'horizon est l'échéance du profil, jamais au-delà : compte les semaines d'ici là ;`,
    comptages.length ? `- comptages au registre pendant ta mission :\n${comptages.join("\n")}` : "- aucun comptage au registre pendant ta mission : estime le marché et dis-le dans « bases » ;",
    `- « clients_actuels » : le nombre de clients actuels du profil, déjà comptés dans le marché ; il reste taille_marche_cible − clients_actuels comptes à démarcher ;`,
    `- démos nécessaires = objectif_clients ÷ taux_demo_client ; elles ne dépassent pas demos_par_semaine_max × semaines d'ici l'échéance ;`,
    `- contacts nécessaires = démos nécessaires ÷ taux_contact_demo ; ils ne dépassent pas la moitié des comptes restant à démarcher ;`,
    `- taux contact → démo : 2 à 10 % en prospection B2B ; au-delà de ${Math.round(TAUX_CONTACT_DEMO_MAX * 100)} %, refusé sans chiffre réel du propriétaire sur ce taux ;`,
    `- si l'objectif ne tient pas, ne relève pas les taux pour le faire tenir : dis qu'il n'est pas atteignable tel quel et ce qu'il faudrait.`,
  ].join("\n");
}

/** Entonnoir recalculé par le code, avec les raisons d'impossibilité. */
export function calculerEntonnoir(d: DonneesStrategie, maintenant = new Date()): Entonnoir {
  const e = d.entonnoir;
  const fin = lireEcheance(e.echeance, maintenant);
  const semaines = fin ? Math.max(0, (fin.getTime() - maintenant.getTime()) / (7 * 86_400_000)) : 0;
  const mois = Math.max(semaines / 4.345, 0);
  const clients = Math.max(0, e.objectif_clients);
  const demos = e.taux_demo_client > 0 ? Math.ceil(clients / e.taux_demo_client) : Infinity;
  const capacite = Math.floor(e.demos_par_semaine_max * semaines);
  // Les canaux du plan disent d'où viennent les démos. Une régie payante mesurée apporte ses rendez-vous
  // et ses leads mesurés (validation_canaux_payants), pour le budget du canal : elle coûte de l'argent.
  // Le reste (réseau, prospection, téléphone) coûte du temps : contacts par semaine, au taux contact → démo.
  const canaux = d.canaux_retenus ?? [];
  const payant = (c: { moyens?: string[] }) => (c.moyens ?? []).some((m) => REGIES_PAYANTES.includes(m));
  const canauxDemos = canaux.filter((c) => /rendez|d[ée]mo|rdv/i.test(c.indicateur ?? ""));
  const validation = (c: { moyens?: string[] }) => d.validation_canaux_payants?.find((v) => v.pertinent && c.moyens?.includes(v.moyen))?.resultats_attendus_mois;
  const apports = canaux.map((c) => ({ payant: payant(c), budget: Math.max(0, Number(c.budget_mensuel_eur) || 0), leads: payant(c) ? validation(c)?.leads ?? 0 : 0,
    n: Math.max(0, canauxDemos.includes(c) ? Number(c.objectif_mensuel) || 0 : validation(c)?.rendez_vous ?? 0) }));
  const rythme = apports.reduce((a, x) => a + x.n, 0);
  const payants = apports.filter((x) => x.payant && x.budget > 0);
  const mesures = payants.length > 0 && payants.every((x) => x.n > 0 && x.leads > 0);
  let demosPayees: number, contactsPayants: number, budgetNecessaire: number;
  if (mesures) {
    // Démos apportées par la publicité d'ici l'échéance (au plus celles qu'il faut), leads et dépense correspondants.
    const rdvMois = payants.reduce((a, x) => a + x.n, 0);
    demosPayees = Math.min(Number.isFinite(demos) ? demos : 0, rdvMois * mois);
    const moisPayes = rdvMois > 0 ? demosPayees / rdvMois : 0;
    contactsPayants = Math.ceil(payants.reduce((a, x) => a + x.leads, 0) * moisPayes);
    budgetNecessaire = payants.reduce((a, x) => a + x.budget, 0) * moisPayes;
  } else {
    // Régie sans mesure : sa part des démos, au coût par contact du stratège.
    const part = rythme > 0 ? apports.filter((x) => x.payant).reduce((a, x) => a + x.n, 0) / rythme : payants.length ? 1 : 0;
    demosPayees = Number.isFinite(demos) ? demos * part : 0;
    contactsPayants = e.taux_contact_demo > 0 ? Math.ceil(demosPayees / e.taux_contact_demo) : 0;
    budgetNecessaire = contactsPayants * Math.max(0, e.cout_par_contact_eur);
  }
  const contactsMain = e.taux_contact_demo > 0 && Number.isFinite(demos) ? Math.ceil(Math.max(0, demos - demosPayees) / e.taux_contact_demo) : Infinity;
  const contacts = contactsPayants + contactsMain;
  const contactsMainSemaine = Number.isFinite(contactsMain) && semaines > 0 ? Math.ceil(contactsMain / semaines) : 0;
  const budgetDisponible = d.budget_mensuel_total_eur * Math.max(mois, 1);
  // Le marché compté au registre contient les clients actuels : on ne démarche que les autres.
  const dejaClients = Number(e.clients_actuels) > 0 && Number(e.clients_actuels) < e.taille_marche_cible ? Math.round(Number(e.clients_actuels)) : 0;
  const restants = e.taille_marche_cible - dejaClients;
  const saturation = restants > 0 ? contacts / restants : null;
  const raisons: string[] = [];
  if (!fin) raisons.push(`échéance illisible (« ${e.echeance} ») : format AAAA-MM-JJ attendu`);
  else if (!semaines) raisons.push(`échéance dépassée (${e.echeance}, nous sommes le ${maintenant.toISOString().slice(0, 10)})`);
  if (demos > capacite) raisons.push(`${Number.isFinite(demos) ? demos : "∞"} démos nécessaires pour ${clients} clients, capacité de ${capacite} démos d'ici l'échéance`);
  if (budgetNecessaire > budgetDisponible * 1.05) raisons.push(`${Math.round(budgetNecessaire)} € nécessaires pour ${contactsPayants} contacts obtenus par la publicité, ${Math.round(budgetDisponible)} € disponibles d'ici l'échéance`);
  if (saturation !== null && saturation > 0.5) raisons.push(dejaClients
    ? `${contacts} contacts nécessaires pour ${restants} comptes restant à démarcher (${e.taille_marche_cible} au marché moins ${dejaClients} clients actuels) : plus de la moitié de ce qui reste`
    : `${contacts} contacts nécessaires pour un marché de ${e.taille_marche_cible} : plus de la moitié du marché`);
  // Le plan lui-même : les objectifs mensuels des canaux qui visent des rendez-vous ou des démos
  // doivent produire, d'ici l'échéance, les démos que l'entonnoir exige.
  const prevues = canauxDemos.length || rythme > 0 ? Math.floor(rythme * mois) : null;
  if (prevues !== null && Number.isFinite(demos) && prevues < demos * 0.9) {
    raisons.push(`les objectifs des canaux (${(Math.round(rythme * 10) / 10).toLocaleString("fr-FR")} démos par mois) donnent ${prevues} démos d'ici l'échéance, il en faut ${demos}`);
  }
  return {
    semaines: Math.round(semaines * 10) / 10, mois: Math.round(mois * 10) / 10, clients,
    demos_necessaires: demos, contacts_necessaires: contacts, capacite_demos: capacite,
    budget_necessaire_eur: Math.round(budgetNecessaire), budget_disponible_eur: Math.round(budgetDisponible),
    contacts_payants: contactsPayants, contacts_main_par_semaine: contactsMainSemaine,
    saturation_marche: saturation === null ? null : Math.round(saturation * 1000) / 1000,
    demos_prevues: prevues,
    atteignable: raisons.length === 0, raisons,
  };
}

/** Contrôles propres à une stratégie, ajoutés aux contrôles communs des livrables. */
/** Le diagnostic d'achat et l'économie décident des canaux : le code vérifie que la stratégie leur obéit. */
export function controlerDiagnostic(d: DonneesStrategie, calculs: Pick<Entonnoir, "mois" | "clients">): string[] {
  const p: string[] = [];
  const g = d.diagnostic_achat, e = d.economie;
  const moyens = new Set((d.canaux_retenus ?? []).flatMap((c) => c.moyens ?? []));
  if (!g?.comment_ils_achetent?.trim()) p.push("Diagnostic d'achat manquant : commence par dire comment les clients achètent, en partant des clients actuels.");
  else {
    if (!g.recherche_active) for (const [m, nom] of [["google_ads", "Google Ads"], ["chatgpt_ads", "la publicité ChatGPT"]] as const) {
      if (moyens.has(m)) p.push(`Ton diagnostic dit que les clients ne cherchent pas ce service : ${nom} ne peut pas être retenu. Écarte-le ou corrige le diagnostic.`);
    }
    if (g.declencheurs?.length && g.acheteurs_nommables && !DIRECTS.some((m) => moyens.has(m))) p.push(`Tes clients achètent sur un événement et se nomment un par un : retiens au moins une approche directe (${DIRECTS.join(", ")}).`);
  }
  if (!e || !(e.cout_max_par_client_eur > 0)) p.push("Économie manquante : calcule d'abord ce qu'un client peut coûter (valeur annuelle, marge, coût maximal par client). Si la marge est inconnue, pose une hypothèse dite dans « base ».");
  else {
    const plafond = e.valeur_client_annuelle_eur * e.marge_pct / 100;
    if (plafond > 0 && e.cout_max_par_client_eur > plafond) p.push(`Coût maximal par client (${e.cout_max_par_client_eur} €) au-delà de ce qu'un client rapporte en un an (${Math.round(plafond)} € de marge).`);
    const clients = calculs.clients > 0 ? calculs.clients : d.entonnoir?.objectif_clients;
    if (clients > 0 && calculs.mois > 0) {
      const coutClient = d.budget_mensuel_total_eur * calculs.mois / clients;
      if (coutClient > e.cout_max_par_client_eur * 1.05) p.push(`Le plan coûte environ ${Math.round(coutClient)} € par client, au-delà de ton maximum (${e.cout_max_par_client_eur} €). Réduis le budget ou revois le plafond.`);
    }
  }
  return p;
}

export function controlerStrategie(l: Livrable, budgetAnnonce: number | null): { problemes: string[]; calculs: Entonnoir } {
  const d = l.donnees as unknown as DonneesStrategie;
  const problemes: string[] = [];
  const e = d.entonnoir;
  if (!d.canaux_retenus?.length) problemes.push("Aucun canal retenu.");
  if (!d.canaux_ecartes?.length) problemes.push("Aucun canal écarté : dis lesquels tu as écartés et pourquoi.");
  for (const t of ["taux_contact_demo", "taux_demo_client"] as const) {
    // « 25 » pour 25 % : converti par le code (sinon 4 démos suffiraient pour 100 clients et le calcul dirait « atteignable »).
    if (e[t] > 1 && e[t] <= 100) e[t] = Math.round(e[t] * 100) / 10_000;
    if (!(e[t] > 0 && e[t] <= 1)) problemes.push(`Entonnoir : ${t} doit être une proportion entre 0 et 1 (reçu ${e[t]}).`);
  }
  const somme = (d.canaux_retenus ?? []).reduce((a, c) => a + (c.budget_mensuel_eur || 0), 0);
  if (Math.abs(somme - d.budget_mensuel_total_eur) > Math.max(10, d.budget_mensuel_total_eur * 0.05)) {
    problemes.push(`Les budgets des canaux (${somme} €) ne correspondent pas au budget mensuel total (${d.budget_mensuel_total_eur} €).`);
  }
  if (budgetAnnonce !== null && d.budget_mensuel_total_eur > budgetAnnonce * 1.1 && !/budget/i.test(`${d.faisabilite?.explication} ${d.risques?.join(" ")}`)) {
    problemes.push(`Budget proposé (${d.budget_mensuel_total_eur} €/mois) au-delà du budget annoncé (${budgetAnnonce} €/mois) sans l'expliquer dans la faisabilité.`);
  }
  for (const c of d.canaux_retenus ?? []) {
    if (/clic|impression|vue|like|abonn|follower|port[ée]e/i.test(c.indicateur) && !/rendez|d[ée]mo|lead|client|contact|inscription|t[ée]l[ée]chargement|demande|diagnostic|formulaire/i.test(c.indicateur)) {
      problemes.push(`Canal « ${c.canal} » : indicateur de vanité (${c.indicateur}) ; donne un indicateur de résultat (rendez-vous, démos, clients).`);
    }
  }
  if (e.taux_contact_demo > TAUX_CONTACT_DEMO_MAX && !tauxJustifie(e.bases ?? []))
    problemes.push(`Entonnoir : ${Math.round(e.taux_contact_demo * 100)} % des contacts deviendraient des démos ; en prospection B2B, c'est plutôt 2 à 10 %. Reprends un taux prudent, ou cite dans « bases » le chiffre réel du propriétaire qui le justifie.`);
  // Le coût par contact ne sert qu'aux régies payantes sans mesure : les autres ont leurs leads et rendez-vous mesurés.
  const regiesSansMesure = (d.canaux_retenus ?? []).filter((c) => (c.budget_mensuel_eur ?? 0) > 0 && (c.moyens ?? []).some((m) => REGIES_PAYANTES.includes(m))
    && !d.validation_canaux_payants?.some((v) => v.pertinent && c.moyens?.includes(v.moyen) && (v.resultats_attendus_mois?.rendez_vous ?? 0) > 0 && (v.resultats_attendus_mois?.leads ?? 0) > 0));
  if (regiesSansMesure.length && !(e.cout_par_contact_eur > 0))
    problemes.push(`Entonnoir : coût par contact nul alors que ${regiesSansMesure.map((c) => `« ${c.canal} »`).join(", ")} dépense${regiesSansMesure.length > 1 ? "nt" : ""} sans leads ni rendez-vous mesurés. Donne le coût d'un contact obtenu par la publicité, ou ses résultats attendus dans « validation_canaux_payants ».`);
  const fin = lireEcheance(e.echeance);
  if (!fin) problemes.push(`Échéance illisible (« ${e.echeance} ») : donne-la au format AAAA-MM-JJ.`);
  else if (fin.getTime() < Date.now()) problemes.push(`Échéance ${e.echeance} déjà passée : nous sommes le ${new Date().toISOString().slice(0, 10)}. Reprends l'échéance du profil avec la bonne année.`);
  if (!(e.taille_marche_cible > 0 && e.taille_marche_cible <= 10_000_000)) problemes.push(`Entonnoir : taille_marche_cible = ${e.taille_marche_cible} ne peut pas être un nombre de comptes. C'est le NOMBRE D'ENTREPRISES (ou de décideurs) que la stratégie vise, par exemple 200 ou 1 500, jamais un chiffre d'affaires ni un nombre d'habitants. Compte-le ou estime-le (hypothèse dans « bases »).`);
  const calculs = calculerEntonnoir(d);
  problemes.push(...controlerDiagnostic(d, calculs));
  if (d.faisabilite?.atteignable && !calculs.atteignable) {
    problemes.push(`${ECART_FAISABILITE}, mais le calcul de l'entonnoir dit le contraire : ${calculs.raisons.join(" ; ")}. Corrige l'entonnoir ou dis honnêtement ce qu'il faudrait.`);
  }
  return { problemes, calculs };
}

// ─── Missions de stratégie ─────────────────────────────────────────────────

/** Résumé utile d'un livrable d'audit pour le brief du stratège. */
function annexe(cle: string, contenu: Record<string, unknown>): string {
  const aff = ((contenu.affirmations as { enonce: string; statut: string }[]) ?? []).slice(0, 12).map((a) => `- [${a.statut}] ${a.enonce}`).join("\n");
  return `<source url="livrable:${cle}">\nRésumé : ${contenu.resume}\n${aff}\nDonnées : ${JSON.stringify(contenu.donnees).slice(0, 3500)}\n</source>`;
}

/**
 * Lance (une fois) la mission de stratégie quand le profil est validé et que l'audit est fini,
 * ou une nouvelle version quand le propriétaire demande des modifications. Appelée par le directeur.
 */
/** Moyens d'approche directe, pour une clientèle qu'on peut nommer et qui achète sur un événement. */
const ECART_FAISABILITE = "Tu annonces l'objectif atteignable";
/** Moyens qui achètent des contacts : leur coût par contact s'applique ; les autres coûtent du temps. */
const REGIES_PAYANTES = ["linkedin_ads", "google_ads", "chatgpt_ads", "meta_ads"];
/** Au-delà, un taux contact → démo doit venir d'un chiffre réel du propriétaire. */
const TAUX_CONTACT_DEMO_MAX = 0.25;
/**
 * Un taux est justifié par une base qui parle du taux lui-même et cite un chiffre réel (propriétaire, mesure,
 * constat), sans le dire hypothèse. Avant, « propriétaire » n'importe où dans les bases (« capacité selon le
 * profil propriétaire ») suffisait : Glimmer passait à 50 % contact → démo pour tenir le marché (2026-12-22).
 */
export function tauxJustifie(bases: string[]): boolean {
  return bases.some((b) => /taux|contact\S*\s*(?:→|->|vers|en)\s*d[ée]mo|d[ée]mo\S*\s*(?:→|->|vers|en)\s*client|\d\s*%/i.test(b)
    && /propri[ée]taire|mesur|r[ée]el|constat/i.test(b) && !/hypoth|[àa] tester|non (?:prouv|sourc|mesur)|suppos|estim/i.test(b));
}
const DIRECTS = ["prospection_directe", "signaux_achat", "reseau_proprietaire", "telephone"];

/** Régies payantes et la mesure qui les justifie. */
const MESURE_DE: Record<string, { type: string; nom: string }> = { google_ads: { type: "volumes_google", nom: "Google Ads" }, linkedin_ads: { type: "audience_linkedin", nom: "LinkedIn Ads" } };

/** Régies payantes retenues par une stratégie sans mesure de la demande ni jugement (validation_canaux_payants). */
export async function regiesNonMesurees(sql: Sql | postgres.TransactionSql, s: { contenu: Record<string, unknown>; mission_id: string | null }): Promise<string[]> {
  const c = s.contenu as { canaux_retenus?: { moyens?: string[] }[]; validation_canaux_payants?: { moyen: string }[] };
  const payants = [...new Set((c.canaux_retenus ?? []).flatMap((x) => x.moyens ?? []).filter((m) => MESURE_DE[m]))];
  if (!payants.length) return [];
  const faites = s.mission_id ? (await sql`select distinct type from mkt.mesures where mission_id = ${s.mission_id}`).map((r) => r.type as string) : [];
  return payants.filter((m) => !faites.includes(MESURE_DE[m].type) || !(c.validation_canaux_payants ?? []).some((v) => v.moyen === m));
}

/**
 * Stratégie proposée (pas encore décidée) qui retient une régie payante sans en avoir mesuré la
 * demande : le directeur la refait lui-même, avec les mesures, plutôt que de la laisser décider sur
 * des suppositions. La version reste consultable (« à réexaminer ») ; le propriétaire est prévenu.
 */
export async function reexaminerSiNonMesuree(sql: Sql, dep: string): Promise<boolean> {
  const [s] = await sql`select id, version, contenu, mission_id from mkt.strategies where departement_id = ${dep} and statut = 'proposee' order by version desc limit 1`;
  if (!s) return false;
  const manque = await regiesNonMesurees(sql, s as never);
  const sansDiagnostic = !(s.contenu as DonneesStrategie).diagnostic_achat;
  if (!manque.length && !sansDiagnostic) return false;
  const noms = manque.map((m) => MESURE_DE[m].nom).join(" et ");
  await sql.begin(async (tx) => {
    await tx`update mkt.strategies set statut = 'a_reexaminer' where id = ${s.id} and statut = 'proposee'`;
    await tx`update mkt.approbations set statut = 'expiree' where objet_id = ${s.id} and type = 'strategie' and statut = 'demandee'`;
    await journaliser(tx, { departementId: dep, acteurType: "directeur", action: "strategie.a_reexaminer", cibleType: "strategie", cibleId: s.id, metadonnees: { version: s.version, regies: manque } });
  });
  if (!manque.length) {
    await annoncer(sql, dep, `Je reprends la stratégie v${s.version} : elle partait des canaux, sans avoir établi comment vos clients achètent ni ce qu'un client peut coûter. Je vous pose d'abord les questions qui manquent ; la nouvelle version en découlera.`, "strategie", "Voir la stratégie");
    return true;
  }
  await annoncer(sql, dep, `Je refais la stratégie v${s.version} : elle retenait ${noms} sans avoir mesuré la demande. Mes spécialistes mesurent maintenant les volumes de recherche et l'audience réelle, jugent si chaque canal payant est pertinent et suffit pour l'objectif, et proposent d'autres actions sinon. Vous n'avez rien à faire : la nouvelle version vous sera présentée.`, "strategie", "Voir la stratégie");
  return true;
}

export async function assurerMissionStrategie(sql: Sql, dep: string, profilTexte: string, acteur: { type: "directeur"; id: string }, forcer = false): Promise<string | null> {
  const [p] = await sql`select valide_le from mkt.profils where departement_id = ${dep} and valide_le is not null order by version desc limit 1`;
  if (!p) return null;
  await reexaminerSiNonMesuree(sql, dep);
  const [dernierProfil] = await sql`select * from mkt.profils where departement_id = ${dep} order by version desc limit 1`;
  if (manquantsBloquants(dernierProfil).length) return null; // le directeur pose d'abord les questions
  const [actif] = await sql`select 1 from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'marketing-strategist' and statut in ('planned', 'queued', 'running', 'waiting')`;
  if (actif) return null;
  // Stratège arrêté deux fois (limite de travail, réponses inutilisables…) depuis la dernière stratégie et
  // depuis le dernier message du propriétaire : plus de relance automatique. Un message de sa part relance.
  const [arrets] = await sql`select count(*)::int as n from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'marketing-strategist' and statut in ('blocked', 'failed')
                             and cree_le > greatest(coalesce((select max(cree_le) from mkt.strategies where departement_id = ${dep}), '-infinity'),
                                                    coalesce((select max(cree_le) from mkt.messages where departement_id = ${dep} and auteur = 'proprietaire'), '-infinity'))`;
  const plusDEssai = arrets.n >= 2 && !forcer; // « forcer » : relance demandée explicitement (administrateur)
  const [auditEnCours] = await sql`select 1 from mkt.missions where departement_id = ${dep} and type = 'agent' and statut in ('planned', 'queued', 'running', 'waiting')`;
  if (auditEnCours) return null;
  const [derniere] = await sql`select id, version, statut, commentaire_proprietaire from mkt.strategies where departement_id = ${dep} order by version desc limit 1`;
  // Une stratégie validée n'est refaite que si le propriétaire l'a demandé ; elle reste en vigueur d'ici là.
  const revision = derniere?.statut === "validee" && (await revisionDemandee(sql, derniere.id));
  if (derniere && ["proposee", "validee", "refusee", "non_aboutie"].includes(derniere.statut) && !revision) return null;
  // Une stratégie dont le livrable a été jugé insuffisant est relancée une fois, pas indéfiniment.
  const essais = await sql`select l.statut from mkt.missions m join mkt.livrables l on l.mission_id = m.id
                           where m.departement_id = ${dep} and m.contexte->>'agent_slug' = 'marketing-strategist'
                             and l.version = (select max(version) from mkt.livrables x where x.mission_id = m.id)
                             and m.cree_le > coalesce((select max(cree_le) from mkt.strategies where departement_id = ${dep}), '-infinity')`;
  // Deux livrables renvoyés, ou plus de relance permise alors qu'une version complète existe : la meilleure est soumise.
  if (essais.filter((e) => e.statut === "renvoye").length >= 2 || (plusDEssai && essais.some((e) => e.statut === "renvoye"))) {
    // Deux essais sans livrable conforme : plutôt qu'un arrêt silencieux, la meilleure version (le
    // moins de problèmes restants) est soumise au propriétaire, problèmes affichés comme réserves.
    const [meilleur] = await sql`select l.id, l.contenu, l.controles, l.revue, m.id as mission_id, m.departement_id, m.contexte
                                 from mkt.missions m join mkt.livrables l on l.mission_id = m.id
                                 where m.departement_id = ${dep} and m.contexte->>'agent_slug' = 'marketing-strategist' and l.contenu->'donnees' ? 'canaux_retenus'
                                   and m.cree_le > coalesce((select max(cree_le) from mkt.strategies where departement_id = ${dep}), '-infinity')
                                 order by jsonb_array_length(coalesce(l.controles->'problemes', '[]'::jsonb)), l.cree_le desc limit 1`;
    if (!meilleur) return null;
    // Contrôle non passé : rien à décider. Le propriétaire apprend que ça n'a pas abouti, et pourquoi.
    // L'écart de faisabilité ne bloque pas : le calcul corrige lui-même ce que la stratégie annonce.
    const echecs = ((meilleur.controles?.problemes as string[]) ?? []).filter((p) => !p.startsWith(ECART_FAISABILITE));
    if (echecs.length) {
      await consignerEchec(sql, { id: meilleur.mission_id, departement_id: dep }, meilleur.id, meilleur.contenu as Livrable, echecs,
        (meilleur.controles?.calculs ?? calculerEntonnoir((meilleur.contenu as Livrable).donnees as unknown as DonneesStrategie)) as Entonnoir);
      return null;
    }
    const reserves = ((meilleur.revue?.a_corriger as string[]) ?? []);
    await proposerStrategie(sql, { id: meilleur.mission_id, departement_id: dep, contexte: meilleur.contexte }, meilleur.id, meilleur.contenu as Livrable,
      (meilleur.controles?.calculs ?? calculerEntonnoir((meilleur.contenu as Livrable).donnees as unknown as DonneesStrategie)) as Entonnoir, reserves);
    return null;
  }
  if (plusDEssai) return null;
  const v = await versionPubliee("marketing-strategist", sql);
  if (!v) return null;
  const audits = await sql`
    select m.cle, l.contenu from mkt.missions m
    join lateral (select contenu, statut from mkt.livrables where mission_id = m.id order by version desc limit 1) l on true
    where m.departement_id = ${dep} and m.type = 'agent' and m.statut = 'succeeded' and m.contexte->>'agent_slug' <> 'marketing-strategist'
    order by m.cree_le`;
  const version = (derniere?.version ?? 0) + 1;
  const cle = `strategie-v${version}-${essais.length + 1}`;
  const moyens = await inventaireMoyens(sql, dep);
  const brief = {
    objectif: `Proposer la stratégie d'acquisition (version ${version}) qui permet d'atteindre l'objectif du profil avec ses moyens réels.`,
    perimetre: "Canaux retenus et écartés, budget mensuel par canal, entonnoir chiffré, faisabilité, plan de tests, planning.",
    questions_cles: ["Quels canaux, pourquoi, et lesquels écarter ?", "L'objectif est-il atteignable avec ce budget et cette capacité ? Sinon, que faudrait-il ?"],
    criteres: ["2 à 4 canaux retenus, chacun avec budget, indicateur de résultat et objectif mensuel", "canaux écartés justifiés", "entonnoir chiffré et sourcé ou en hypothèse", "faisabilité dite honnêtement"],
    contexte_entreprise: profilTexte,
    annexes: [
      `MOYENS À DISPOSITION DE L'ÉQUIPE (identifiants à reprendre dans « moyens ») :\n${texteMoyens(moyens)}`,
      await texteApprentissages(sql, dep),
      derniere?.statut === "modifications_demandees" && derniere.commentaire_proprietaire ? `DEMANDE DU PROPRIÉTAIRE sur la version ${derniere.version} : ${derniere.commentaire_proprietaire}` : "",
      revision ? `DEMANDE DU PROPRIÉTAIRE : refaire la stratégie validée v${derniere.version}, qui reste en vigueur jusqu'à ce qu'il valide la tienne. Sa demande : ${derniere.commentaire_proprietaire ?? ""}\nRepars de la situation d'aujourd'hui (date, échéance, résultats réels, réponses du profil) : ne recopie ni les hypothèses ni le planning de la v${derniere.version}.` : "",
      derniere?.statut === "a_reexaminer" ? `RÉEXAMEN DE LA VERSION ${derniere.version} (décidé par le directeur) : elle retenait une régie payante sans mesure de la demande. Mesure chaque régie payante envisagée (volumes_recherche, audience_linkedin), juge-la dans « validation_canaux_payants », écarte celles qui ne touchent pas les acheteurs, et refais l'entonnoir et les canaux sur ces chiffres.` : "",
      ...audits.map((a) => annexe(a.cle, a.contenu)),
    ].filter(Boolean).join("\n\n"),
  };
  const [aff] = await sql`insert into mkt.affectations (departement_id, agent_version_id, objet, justification)
                          values (${dep}, ${v.id}, ${`Stratégie v${version}`}, 'profil validé, audit terminé') returning id`;
  return creerMission({
    departementId: dep, type: "agent", titre: `Stratégie d'acquisition v${version}`, cle, affectationId: aff.id,
    brief, criteres: brief.criteres, outils: v.outils,
    contexte: { agent_version_id: v.id, agent_slug: v.slug, agent_nom: v.nom, agent_version: v.version,
      sources_internes: audits.map((a) => `livrable:${a.cle}`), strategie_version: version, moyens },
    plafonds: { pas: v.plafonds.pas, jetons: v.plafonds.jetons, duree_s: v.plafonds.duree_s }, enFile: true, acteur,
  }, sql);
}

/** Livrable du stratège accepté : nouvelle version de stratégie et demande d'approbation au propriétaire. */
export async function proposerStrategie(sql: Sql, m: { id: string; departement_id: string; contexte: Record<string, unknown> }, livrableId: string, l: Livrable, calculs: Entonnoir, reserves: string[] = []): Promise<void> {
  const d = l.donnees as unknown as DonneesStrategie;
  let version = 0;
  await sql.begin(async (tx) => {
    const [deja] = await tx`select 1 from mkt.strategies where mission_id = ${m.id}`;
    if (deja) return;
    const [{ v }] = await tx`select coalesce(max(version), 0)::int + 1 as v from mkt.strategies where departement_id = ${m.departement_id}`;
    version = v;
    // Une proposition restée sans décision est remplacée ; une version commentée garde sa trace (modifications demandées).
    await tx`update mkt.strategies set statut = 'remplacee' where departement_id = ${m.departement_id} and statut = 'proposee'`;
    await tx`update mkt.approbations set statut = 'expiree' where departement_id = ${m.departement_id} and type = 'strategie' and statut = 'demandee'`;
    const [s] = await tx`insert into mkt.strategies (departement_id, version, mission_id, livrable_id, contenu, calculs, budget_mensuel_cents)
                         values (${m.departement_id}, ${v}, ${m.id}, ${livrableId}, ${tx.json({ resume: resumeSelonCalcul(l.resume, calculs), ...d, faisabilite: faisabiliteCalculee(d.faisabilite, calculs), reserves_directeur: reserves } as never)},
                                 ${tx.json(calculs as never)}, ${Math.round(d.budget_mensuel_total_eur * 100)}) returning id`;
    await tx`insert into mkt.approbations (departement_id, type, objet_type, objet_id, objet_version, titre, perimetre, montant_cents, demandee_par_type, justification)
             values (${m.departement_id}, 'strategie', 'strategie', ${s.id}, ${v}, ${`Stratégie d'acquisition v${v}`},
                     ${tx.json({ canaux: d.canaux_retenus.map((c) => ({ canal: c.canal, budget_mensuel_eur: c.budget_mensuel_eur })) } as never)},
                     ${Math.round(d.budget_mensuel_total_eur * 100)}, 'directeur', ${l.resume})`;
    await tx`update mkt.departements set statut = 'strategie_proposee', maj_le = now() where id = ${m.departement_id}`;
    await journaliser(tx, { departementId: m.departement_id, acteurType: "directeur", action: "strategie.proposee", cibleType: "strategie", cibleId: s.id, metadonnees: { version: v } });
  });
  if (version) await annoncer(sql, m.departement_id, texteStrategieProposee(version, calculs as never, reserves.length), "strategie", "Voir la stratégie");
  await signaler(m.departement_id, "strategie_proposee", {}, sql);
}

/** Stratégie qui ne passe pas les contrôles : gardée pour trace, jamais proposée à la validation. */
export async function consignerEchec(sql: Sql, m: { id: string; departement_id: string }, livrableId: string, l: Livrable, echecs: string[], calculs: Entonnoir): Promise<void> {
  const d = l.donnees as unknown as DonneesStrategie;
  let version = 0;
  await sql.begin(async (tx) => {
    const [deja] = await tx`select 1 from mkt.strategies where mission_id = ${m.id}`;
    if (deja) return;
    const [{ v }] = await tx`select coalesce(max(version), 0)::int + 1 as v from mkt.strategies where departement_id = ${m.departement_id}`;
    version = v;
    await tx`update mkt.strategies set statut = 'remplacee' where departement_id = ${m.departement_id} and statut = 'proposee'`;
    await tx`update mkt.approbations set statut = 'expiree' where departement_id = ${m.departement_id} and type = 'strategie' and statut = 'demandee'`;
    await tx`insert into mkt.strategies (departement_id, version, mission_id, livrable_id, contenu, calculs, budget_mensuel_cents, statut)
             values (${m.departement_id}, ${v}, ${m.id}, ${livrableId}, ${tx.json({ resume: resumeSelonCalcul(l.resume, calculs), ...d, faisabilite: faisabiliteCalculee(d.faisabilite, calculs), echecs } as never)},
                     ${tx.json(calculs as never)}, ${Math.round((d.budget_mensuel_total_eur ?? 0) * 100)}, 'non_aboutie')`;
    await journaliser(tx, { departementId: m.departement_id, acteurType: "directeur", action: "strategie.non_aboutie", cibleType: "mission", cibleId: m.id, metadonnees: { version: v, echecs } });
  });
  if (!version) return;
  await annoncer(sql, m.departement_id, `Je n'ai pas réussi à établir une stratégie fiable : après plusieurs essais, la version ${version} ne passe pas ${echecs.length} contrôle${echecs.length > 1 ? "s" : ""}. Je ne vous la propose donc pas à la validation. Le détail est dans l'onglet Stratégie, où vous pouvez aussi me dire quoi changer.`, "strategie", "Voir pourquoi");
  await signaler(m.departement_id, "strategie_non_aboutie", { echecs: echecs.length }, sql);
}

// ─── Décisions du propriétaire ─────────────────────────────────────────────

async function strategieDecidable(tx: postgres.TransactionSql, userId: string, id: string, statuts: string[] = ["proposee"]) {
  const [s] = await tx`select * from mkt.strategies where id = ${id} for update`;
  if (!s) throw new ErreurMetier("stratégie introuvable");
  if (!(await peutGerer(userId, s.departement_id, tx))) throw new ErreurDroit("droit insuffisant");
  if (!statuts.includes(s.statut)) throw new ErreurMetier(`cette version est déjà ${s.statut}`);
  return s;
}

/** Valide : la stratégie devient la référence ; plafonds mensuels alloués par canal. Aucune dépense autorisée. */
export async function validerStrategie(user: Pick<SessionUser, "id">, id: string, sql: Sql = sysSql()): Promise<void> {
  let dep = "";
  await sql.begin(async (tx) => {
    const s = await strategieDecidable(tx, user.id, id);
    dep = s.departement_id;
    await tx`update mkt.strategies set statut = 'validee', decidee_par = ${user.id}, decidee_le = now() where id = ${id}`;
    await tx`update mkt.strategies set statut = 'remplacee' where departement_id = ${dep} and statut = 'validee' and id <> ${id}`;
    const [a] = await tx`update mkt.approbations set statut = 'approuvee', decidee_par = ${user.id}, decidee_le = now()
                         where objet_id = ${id} and type = 'strategie' and statut = 'demandee' returning id`;
    await tx`update mkt.directeurs set strategie_reference_id = ${id} where departement_id = ${dep}`;
    await tx`update mkt.departements set statut = 'actif', maj_le = now() where id = ${dep}`;
    // Plafonds : la nouvelle stratégie remplace les plafonds de la précédente.
    await tx`delete from mkt.budget_mouvements where departement_id = ${dep} and type = 'allocation'`;
    for (const c of (s.contenu as DonneesStrategie).canaux_retenus ?? []) {
      await tx`insert into mkt.budget_mouvements (departement_id, approbation_id, canal, type, montant_cents, mois, reference, motif)
               values (${dep}, ${a?.id ?? null}, ${c.canal}, 'allocation', ${Math.round((c.budget_mensuel_eur || 0) * 100)}, '*******', ${`strategie:v${s.version}`}, 'plafond mensuel de la stratégie validée')`;
    }
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "strategie.validee", cibleType: "strategie", cibleId: id, autorisationRef: a?.id ?? null, metadonnees: { version: s.version } });
  });
  await signaler(dep, "strategie_validee", { strategie_id: id }, sql);
}

export async function demanderModifications(user: Pick<SessionUser, "id">, id: string, commentaire: string, sql: Sql = sysSql()): Promise<void> {
  if (!commentaire.trim()) throw new ErreurMetier("dites ce qu'il faut modifier");
  let dep = "";
  await sql.begin(async (tx) => {
    const s = await strategieDecidable(tx, user.id, id, ["proposee", "non_aboutie"]);
    dep = s.departement_id;
    await tx`update mkt.strategies set statut = 'modifications_demandees', commentaire_proprietaire = ${commentaire.trim()}, decidee_par = ${user.id}, decidee_le = now() where id = ${id}`;
    await tx`update mkt.approbations set statut = 'modifications_demandees', decidee_par = ${user.id}, decidee_le = now(), motif = ${commentaire.trim()}
             where objet_id = ${id} and type = 'strategie' and statut = 'demandee'`;
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "strategie.modifications_demandees", cibleType: "strategie", cibleId: id, metadonnees: { version: s.version, commentaire } });
  });
  await signaler(dep, "strategie_modifications", { strategie_id: id, commentaire: commentaire.trim() }, sql);
}

/** Le propriétaire a demandé une nouvelle version de cette stratégie validée (journal). */
export async function revisionDemandee(sql: Sql | postgres.TransactionSql, strategieId: string): Promise<boolean> {
  const [r] = await sql`select 1 from mkt.audit where action = 'strategie.revision_demandee' and cible_type = 'strategie' and cible_id = ${strategieId}::text limit 1`;
  return !!r;
}

/**
 * Nouvelle version demandée sur la stratégie validée (objectif, échéance ou situation qui ont changé).
 * La version validée reste la référence (plafonds, équipe) jusqu'à ce que le propriétaire valide la suivante ;
 * le directeur pose d'abord les questions de découverte qui manquent, puis le stratège la rédige.
 */
export async function revoirStrategie(user: Pick<SessionUser, "id">, id: string, commentaire: string, sql: Sql = sysSql()): Promise<void> {
  if (!commentaire.trim()) throw new ErreurMetier("dites ce qui doit changer");
  let dep = "";
  await sql.begin(async (tx) => {
    const s = await strategieDecidable(tx, user.id, id, ["validee"]);
    dep = s.departement_id;
    const [plusRecente] = await tx`select version from mkt.strategies where departement_id = ${dep} and version > ${s.version} limit 1`;
    if (plusRecente) throw new ErreurMetier(`une version plus récente existe déjà (v${plusRecente.version})`);
    await tx`update mkt.strategies set commentaire_proprietaire = ${commentaire.trim()} where id = ${id}`;
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "strategie.revision_demandee", cibleType: "strategie", cibleId: id, metadonnees: { version: s.version, commentaire: commentaire.trim() } });
  });
  await signaler(dep, "strategie_modifications", { strategie_id: id, commentaire: commentaire.trim(), validee_reste_en_vigueur: true }, sql);
}

export async function refuserStrategie(user: Pick<SessionUser, "id">, id: string, motif: string, sql: Sql = sysSql()): Promise<void> {
  let dep = "";
  await sql.begin(async (tx) => {
    const s = await strategieDecidable(tx, user.id, id);
    dep = s.departement_id;
    await tx`update mkt.strategies set statut = 'refusee', commentaire_proprietaire = ${motif.trim() || null}, decidee_par = ${user.id}, decidee_le = now() where id = ${id}`;
    await tx`update mkt.approbations set statut = 'refusee', decidee_par = ${user.id}, decidee_le = now(), motif = ${motif.trim() || null}
             where objet_id = ${id} and type = 'strategie' and statut = 'demandee'`;
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "strategie.refusee", cibleType: "strategie", cibleId: id, metadonnees: { version: s.version, motif } });
  });
  await signaler(dep, "strategie_refusee", { strategie_id: id, motif }, sql);
}

/**
 * Contrôle avant toute dépense (lot L9) : arrêt d'urgence, approbation couvrante, plafond du canal.
 * Réserve le montant dans la même transaction. Lève une erreur explicite sinon.
 */
export async function reserverBudget(tx: postgres.TransactionSql, o: { departementId: string; canal: string; montantCents: number; approbationId: string; reference: string; simulation: boolean }): Promise<void> {
  const [arret] = await tx`select mkt.arret_effectif(${o.departementId}) as a`;
  if (arret.a) throw new ErreurMetier("arrêt d'urgence ou direction suspendue");
  const [a] = await tx`select statut, valide_au, montant_cents from mkt.approbations where id = ${o.approbationId} and departement_id = ${o.departementId}`;
  if (!a || a.statut !== "approuvee") throw new ErreurMetier("aucune approbation de dépense en vigueur");
  if (a.valide_au && new Date(a.valide_au) < new Date()) throw new ErreurMetier("approbation expirée");
  await tx`select pg_advisory_xact_lock(hashtext(${`budget:${o.departementId}:${o.canal}`}))`;
  const mois = new Date().toISOString().slice(0, 7);
  const [b] = await tx`select coalesce(sum(case when type = 'allocation' then montant_cents end), 0)::bigint as plafond,
                              coalesce(sum(case when mois = ${mois} and type in ('reservation', 'consommation') then montant_cents
                                                when mois = ${mois} and type = 'liberation' then -montant_cents end), 0)::bigint as engage
                       from mkt.budget_mouvements where departement_id = ${o.departementId} and lower(canal) = lower(${o.canal})`;
  if (Number(b.engage) + o.montantCents > Number(b.plafond)) {
    throw new ErreurMetier(`plafond du canal ${o.canal} dépassé : ${Number(b.engage) / 100} € engagés + ${o.montantCents / 100} € > ${Number(b.plafond) / 100} € par mois`);
  }
  await tx`insert into mkt.budget_mouvements (departement_id, approbation_id, canal, type, montant_cents, mois, simulation, reference, motif)
           values (${o.departementId}, ${o.approbationId}, ${o.canal}, 'reservation', ${o.montantCents}, ${mois}, ${o.simulation}, ${o.reference}, 'réservation avant dépense')`;
}

/** Au démarrage : chaque direction dont la stratégie proposée retient une régie payante non mesurée est réveillée (son directeur la refait). */
export async function reveillerReexamens(sql: Sql = sysSql()): Promise<number> {
  const ss = await sql`select s.departement_id, s.contenu, s.mission_id from mkt.strategies s
                       where s.statut = 'proposee' and s.version = (select max(version) from mkt.strategies x where x.departement_id = s.departement_id)`;
  let n = 0;
  for (const s of ss) {
    if (!(await regiesNonMesurees(sql, s as never)).length && (s.contenu as DonneesStrategie).diagnostic_achat) continue;
    await signaler(s.departement_id as string, "regles_canaux_payants", {}, sql);
    n++;
  }
  return n;
}
