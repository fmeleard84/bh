import type { MesureLinkedin } from "./audiences-linkedin";
import type { Mesure } from "./volumes-recherche";
import { HYPOTHESES } from "./volumes-recherche";

/**
 * Contrôles fondés sur les mesures de marché faites pendant la mission (mkt.mesures) : une régie
 * payante n'est retenue qu'après avoir été mesurée et jugée ; une campagne n'est proposée qu'avec des
 * mots-clés ou un ciblage mesurés, une estimation qui ne dépasse pas la mesure, et un budget que le
 * marché peut absorber. Une mesure indisponible (accès refusé) ne bloque pas : elle doit être dite.
 */
export interface MesureEnregistree { type: "volumes_google" | "audience_linkedin" | "comptage_entreprises"; statut: string; entree: Record<string, unknown>; resultat: unknown }

const OUTIL: Record<string, { type: MesureEnregistree["type"]; outil: string; nom: string }> = {
  google_ads: { type: "volumes_google", outil: "volumes_recherche", nom: "Google Ads" },
  linkedin_ads: { type: "audience_linkedin", outil: "audience_linkedin", nom: "LinkedIn Ads" },
};

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const cleMot = (m: string) => norm(m).replace(/\b(\w+?)s\b/g, "$1");
const reussies = <T>(ms: MesureEnregistree[], type: MesureEnregistree["type"]) => ms.filter((m) => m.type === type && m.statut === "mesure").map((m) => m.resultat as T);

/** Mots courts du métier à mesurer avant de conclure à une demande nulle. */
export const MOTS_COURTS_MIN = 3, MOTS_COURTS_LONGUEUR = 2;
/** Au-delà de ce nombre de membres par compte visé, un ciblage LinkedIn sort du segment ; tolérance pour les petits marchés. */
export const MEMBRES_PAR_COMPTE_MAX = 20, AUDIENCE_LARGE_TOLEREE = 5000;

export interface ValidationCanal {
  moyen: string; mesure: string; demande_mesuree: number; pertinent: boolean; suffit_objectif: boolean;
  resultats_attendus_mois?: { leads: number; rendez_vous: number; cout_par_lead_eur: number }; verdict: string;
}

/** Plus forte demande mesurée pour une régie : recherches par mois (toutes zones) ou membres LinkedIn. */
function demandeMax(moyen: string, ms: MesureEnregistree[]): number {
  if (moyen === "google_ads") return Math.max(0, ...reussies<Extract<Mesure, { statut: "mesure" }>>(ms, "volumes_google")
    .map((m) => m.zones.reduce((a, z) => a + z.demandes.reduce((b, d) => b + d.recherches_mois, 0) + z.idees.reduce((b, d) => b + d.recherches_mois, 0), 0)));
  return Math.max(0, ...reussies<Extract<MesureLinkedin, { statut: "mesure" }>>(ms, "audience_linkedin").map((m) => m.total));
}

/** Le marché se compte en entreprises : ni une audience LinkedIn en membres, ni plus que ce que le registre a compté. */
function controlerMarche(d: { entonnoir?: { taille_marche_cible?: number }; diagnostic_achat?: { nombre_comptes?: number } }, ms: MesureEnregistree[]): string[] {
  const problemes: string[] = [];
  const comptages = reussies<{ total: number }>(ms, "comptage_entreprises").map((m) => m.total);
  const registre = comptages.reduce((a, n) => a + n, 0);
  const audiences = reussies<Extract<MesureLinkedin, { statut: "mesure" }>>(ms, "audience_linkedin").map((m) => m.total).filter((n) => n >= AUDIENCE_LARGE_TOLEREE);
  for (const [nom, n] of [["taille_marche_cible", d.entonnoir?.taille_marche_cible ?? 0], ["nombre_comptes", d.diagnostic_achat?.nombre_comptes ?? 0]] as const) {
    if (audiences.some((a) => n >= a * 0.5)) problemes.push(`${nom} = ${n} : c'est l'ordre de grandeur de l'audience LinkedIn, en membres. Le marché se compte en ENTREPRISES : reprends le résultat de compter_entreprises.`);
    else if (comptages.length && n > registre * 1.05) problemes.push(`${nom} = ${n} : au-delà des ${registre} entreprises comptées au registre. Reprends le chiffre du comptage, ou compte le marché visé avec compter_entreprises.`);
  }
  return problemes;
}

/** Stratégie : chaque régie payante retenue est mesurée, jugée pertinente, et complétée si elle ne suffit pas. */
export function controlerValidationCanaux(d: { canaux_retenus?: { canal: string; moyens?: string[] }[]; validation_canaux_payants?: ValidationCanal[]; entonnoir?: { taille_marche_cible?: number }; diagnostic_achat?: { nombre_comptes?: number } }, ms: MesureEnregistree[]): string[] {
  const problemes: string[] = controlerMarche(d, ms);
  const canaux = d.canaux_retenus ?? [];
  const validations = d.validation_canaux_payants ?? [];
  // Zéro recherche sur des expressions longues ne prouve pas l'absence de demande : il faut aussi les mots courts du métier.
  const google = reussies<Extract<Mesure, { statut: "mesure" }>>(ms, "volumes_google");
  if (google.length && validations.some((v) => v.moyen === "google_ads") && demandeMax("google_ads", ms) === 0) {
    const courts = new Set(google.flatMap((m) => m.zones.flatMap((z) => z.demandes.map((x) => cleMot(x.mot)))).filter((m) => m.split(" ").length <= MOTS_COURTS_LONGUEUR));
    if (courts.size < MOTS_COURTS_MIN) problemes.push(`Google Ads : toutes les expressions mesurées donnent 0 recherche, ce qui ne prouve rien. Mesure aussi au moins ${MOTS_COURTS_MIN} mots courts du métier (1 ou 2 mots) avec volumes_recherche, puis dis qui les cherche (acheteurs, candidats, particuliers, clients de tes clients) avant de conclure.`);
  }
  for (const [moyen, o] of Object.entries(OUTIL)) {
    const retenus = canaux.filter((c) => c.moyens?.includes(moyen));
    const v = validations.find((x) => x.moyen === moyen);
    if (!retenus.length) {
      if (v?.pertinent && v.demande_mesuree > demandeMax(moyen, ms) * 1.05 + 10) problemes.push(`${o.nom} : demande annoncée (${v.demande_mesuree}) au-delà de la mesure (${demandeMax(moyen, ms)}).`);
      continue;
    }
    const faites = ms.filter((m) => m.type === o.type);
    if (!faites.length) { problemes.push(`${o.nom} retenu sans mesure : appelle ${o.outil} (acheteurs de l'offre, zones, budget du canal) avant de le retenir, puis juge-le dans « validation_canaux_payants ».`); continue; }
    if (!v) { problemes.push(`${o.nom} retenu : ajoute sa ligne dans « validation_canaux_payants » (mesure, demande d'acheteurs mesurée, pertinent, suffit pour l'objectif, verdict).`); continue; }
    const mesuree = faites.some((m) => m.statut === "mesure");
    if (!mesuree && !/indisponible|non mesur|pas mesur|en attente/i.test(v.verdict)) problemes.push(`${o.nom} : la mesure était indisponible ; dis-le dans le verdict et limite le canal à un test court et plafonné.`);
    if (v.pertinent === false) problemes.push(`${o.nom} jugé non pertinent dans ta validation, mais retenu dans les canaux : écarte-le (dans canaux_ecartes, avec les chiffres mesurés) et reporte son budget.`);
    if (mesuree && v.demande_mesuree > demandeMax(moyen, ms) * 1.05 + 10) problemes.push(`${o.nom} : demande d'acheteurs annoncée (${v.demande_mesuree}) au-delà de ce qui a été mesuré (${demandeMax(moyen, ms)}) ; reprends le chiffre de la mesure.`);
    const marche = d.entonnoir?.taille_marche_cible ?? 0;
    const audiences = reussies<Extract<MesureLinkedin, { statut: "mesure" }>>(ms, "audience_linkedin").map((m) => m.total).filter((n) => n > 0);
    if (moyen === "linkedin_ads" && mesuree && marche > 0 && audiences.length) {
      const plusEtroite = Math.min(...audiences), plafond = Math.max(marche * MEMBRES_PAR_COMPTE_MAX, AUDIENCE_LARGE_TOLEREE);
      const essais = ms.filter((m) => m.type === "audience_linkedin" && m.statut === "mesure").length;
      const c = (reussies<Extract<MesureLinkedin, { statut: "mesure" }>>(ms, "audience_linkedin").find((m) => m.total === plusEtroite)?.ciblage ?? {}) as Record<string, string[] | undefined>;
      const deja = ["zones", "secteurs", "fonctions", "seniorites", "tailles"].filter((k) => c[k]?.length).map((k) => `${k} ${c[k]!.join(", ")}`).join(" ; ");
      if (plusEtroite > plafond && essais >= 3) problemes.push(`LinkedIn Ads : après ${essais} mesures, l'audience la plus étroite (${plusEtroite} membres) dépasse encore de loin le marché visé (${marche} comptes, soit ${plafond} membres au plus) : LinkedIn ne cible pas assez ce segment. Écarte LinkedIn Ads (dans canaux_ecartes, avec ces chiffres) et reporte son budget.`);
      else if (plusEtroite > plafond) problemes.push(`LinkedIn Ads : l'audience mesurée (${plusEtroite} membres) dépasse de loin le marché visé (${marche} comptes, soit ${plafond} membres au plus) : ce ciblage touche surtout des gens hors cible${deja ? ` (ciblage mesuré : ${deja})` : ""}. Mesure à nouveau avec audience_linkedin un ciblage resserré : UN seul secteur, le plus proche du métier des clients (jamais « Services aux entreprises »), les décideurs de cet achat seulement (Direction générale, plus au plus une fonction opérationnelle), les tailles d'entreprise du segment, et ses zones. Chiffre coût et leads sur cette audience. Si LinkedIn ne permet pas de cibler ce segment, écarte le canal.`);
    }
    if (moyen === "linkedin_ads" && mesuree && marche > 0 && audiences.length) {
      const plafond = Math.max(marche * MEMBRES_PAR_COMPTE_MAX, AUDIENCE_LARGE_TOLEREE), dansLaCible = audiences.filter((n) => n <= plafond);
      if (v.demande_mesuree > plafond && dansLaCible.length) problemes.push(`LinkedIn Ads : ta validation reprend ${v.demande_mesuree} membres, une audience hors cible ; reprends celle du ciblage resserré que tu as mesuré (${Math.max(...dansLaCible)} membres), avec ses leads et son coût par lead.`);
    }
    if (v.suffit_objectif === false && canaux.length <= retenus.length) problemes.push(`${o.nom} ne suffit pas à atteindre l'objectif selon ta validation : propose une ou d'autres actions (autre canal, prospection directe…) qui comblent l'écart, chiffrées.`);
  }
  return problemes;
}

interface PlanGoogle { nom: string; budget_quotidien_eur: number; duree_jours: number; ciblage: { mots_cles: { texte: string }[] }; estimation?: { recherches_mois: number; cpc_moyen_eur: number; clics_mois: number; leads_mois: number } }
interface PlanLinkedin { nom: string; budget_quotidien_eur: number; duree_jours: number; ciblage: { zones?: string[]; fonctions?: string[]; seniorites?: string[]; secteurs?: string[]; tailles?: string[] }; estimation?: { audience: number; cpc_eur: number; clics_mois: number; leads_mois: number } }

/** Plan Google Ads : mots-clés mesurés et cherchés, estimation dans la mesure, budget absorbable. */
export function controlerPlanGoogle(plans: PlanGoogle[], ms: MesureEnregistree[]): string[] {
  const faites = ms.filter((m) => m.type === "volumes_google");
  if (!faites.length) return ["Mots-clés non mesurés : appelle volumes_recherche sur tes mots-clés candidats (zones de la campagne, plafond du canal) et choisis-les sur ces chiffres."];
  const mesures = reussies<Extract<Mesure, { statut: "mesure" }>>(ms, "volumes_google");
  if (!mesures.length) return []; // mesure indisponible : les hypothèses le disent, la campagne reste un test plafonné
  const vol = new Map<string, { n: number; cpc: number | null }>();
  for (const m of mesures) for (const z of m.zones) for (const d of [...z.demandes, ...z.idees]) {
    const cpc = d.cpc_bas_eur != null || d.cpc_haut_eur != null ? ((d.cpc_bas_eur ?? d.cpc_haut_eur)! + (d.cpc_haut_eur ?? d.cpc_bas_eur)!) / 2 : null;
    for (const k of [d.mot, ...d.variantes].map(cleMot)) {
      const p = vol.get(k);
      vol.set(k, { n: (p?.n ?? 0) + d.recherches_mois, cpc: p?.cpc ?? cpc }); // zones additionnées
    }
  }
  const problemes: string[] = [];
  for (const c of plans) {
    let recherches = 0, poids = 0, cout = 0;
    for (const k of c.ciblage?.mots_cles ?? []) {
      const v = vol.get(cleMot(k.texte));
      if (!v) problemes.push(`Campagne « ${c.nom} » : mot-clé « ${k.texte} » non mesuré ; mesure-le avec volumes_recherche ou retire-le.`);
      else if (v.n === 0) problemes.push(`Campagne « ${c.nom} » : « ${k.texte} » n'a aucune recherche mesurée ; retire-le.`);
      else { recherches += v.n; if (v.cpc !== null) { poids += v.n; cout += v.n * v.cpc; } }
    }
    const cpc = poids ? cout / poids : null;
    if (c.estimation && c.estimation.recherches_mois > recherches * 1.1 + 10) problemes.push(`Campagne « ${c.nom} » : estimation de ${c.estimation.recherches_mois} recherches par mois, la mesure de ses mots-clés en donne ${recherches}.`);
    const absorbable = cpc !== null ? recherches * HYPOTHESES.part_visible * HYPOTHESES.taux_clic * cpc : null;
    const mensuel = c.budget_quotidien_eur * Math.min(c.duree_jours, 30);
    if (absorbable !== null && mensuel > Math.max(absorbable * 1.5, 30)) {
      problemes.push(`Campagne « ${c.nom} » : ${Math.round(mensuel)} € par mois, alors que les recherches mesurées de ses mots-clés (${recherches} par mois, clic ≈ ${cpc!.toFixed(2)} €) n'en absorbent qu'environ ${Math.round(absorbable)} € ; réduis le budget à ce niveau ou ajoute des mots-clés mesurés.`);
    }
  }
  return problemes;
}

const memes = (a: string[] = [], b: string[] = []) => { const x = new Set(a.map(norm)), y = new Set(b.map(norm)); return x.size === y.size && [...x].every((v) => y.has(v)); };

const FACETTES_LI = ["zones", "fonctions", "seniorites", "secteurs", "tailles"] as const;
type CiblageLi = PlanLinkedin["ciblage"];
const decrireCiblage = (c: CiblageLi) => (["secteurs", "fonctions", "seniorites", "tailles", "zones"] as const).filter((k) => c[k]?.length).map((k) => `${k} ${c[k]!.join(", ")}`).join(" ; ");
/** Audience au plus admise pour un marché de « marche » comptes (0 : marché inconnu, pas de plafond). */
const plafondAudience = (marche: number) => (marche > 0 ? Math.max(marche * MEMBRES_PAR_COMPTE_MAX, AUDIENCE_LARGE_TOLEREE) : Infinity);
/** Ciblages mesurés diffusables (300 membres au moins) et dans la cible, du plus récent au plus ancien. */
function ciblagesDansLaCible(ms: MesureEnregistree[], marche: number) {
  return [...reussies<Extract<MesureLinkedin, { statut: "mesure" }>>(ms, "audience_linkedin")].reverse().filter((m) => m.total >= 300 && m.total <= plafondAudience(marche));
}

/**
 * Plan LinkedIn Ads : chaque ciblage exact mesuré, au moins 300 membres, estimation dans la mesure,
 * et, si le marché visé est connu, au plus 20 membres par entreprise visée (sinon la campagne paie
 * surtout des gens hors cible).
 */
export function controlerPlanLinkedin(plans: PlanLinkedin[], ms: MesureEnregistree[], marche = 0): string[] {
  const faites = ms.filter((m) => m.type === "audience_linkedin");
  if (!faites.length) return ["Ciblage non mesuré : appelle audience_linkedin sur le ciblage de chaque campagne (avec son budget mensuel) et règle-le sur ces chiffres."];
  const mesures = reussies<Extract<MesureLinkedin, { statut: "mesure" }>>(ms, "audience_linkedin");
  if (!mesures.length) return [];
  const problemes: string[] = [];
  for (const c of plans) {
    const g = c.ciblage ?? {};
    const m = [...mesures].reverse().find((x) => (["zones", "fonctions", "seniorites", "secteurs", "tailles"] as const).every((k) => memes(x.ciblage[k], g[k])));
    if (!m) { problemes.push(`Campagne « ${c.nom} » : ce ciblage exact n'a pas été mesuré ; appelle audience_linkedin avec ses zones, fonctions, séniorités, secteurs et tailles.`); continue; }
    if (m.total < 300) problemes.push(`Campagne « ${c.nom} » : moins de 300 membres mesurés, LinkedIn ne diffusera pas ; élargis le ciblage.`);
    if (m.total > plafondAudience(marche)) {
      const etroit = ciblagesDansLaCible(ms, marche)[0];
      problemes.push(`Campagne « ${c.nom} » : ${m.total} membres pour un marché de ${marche} entreprises (${plafondAudience(marche)} membres au plus) : ce ciblage paie surtout des gens hors cible. ${etroit ? `Reprends le ciblage mesuré dans la cible (${etroit.total} membres : ${decrireCiblage(etroit.ciblage as CiblageLi)}).` : "Mesure avec audience_linkedin un ciblage resserré : un seul secteur, le plus proche du métier des clients (« Fret et transit » pour les transitaires), la Direction générale plus au plus une fonction opérationnelle, les tailles du segment."}`);
    }
    if (c.estimation && c.estimation.audience > m.total * 1.05 + 10) problemes.push(`Campagne « ${c.nom} » : audience estimée ${c.estimation.audience}, mesurée ${m.total} ; reprends la mesure.`);
  }
  return problemes;
}

/**
 * Dernier recours pour un plan LinkedIn : une campagne dont le ciblage n'a pas été mesuré (ou l'a
 * été hors cible) reprend le ciblage mesuré dans la cible le plus récent, avec son audience. Le
 * modèle mesure souvent le bon ciblage puis en recopie un autre dans son plan.
 */
export function alignerCiblagesLinkedin<T extends { campagnes?: PlanLinkedin[] }>(d: T, ms: MesureEnregistree[], marche = 0): { donnees: T; rectifications: string[] } {
  const cible = ciblagesDansLaCible(ms, marche)[0];
  if (!cible || !d.campagnes?.length) return { donnees: d, rectifications: [] };
  const rectifications: string[] = [];
  const campagnes = d.campagnes.map((c) => {
    const g = c.ciblage ?? {};
    const m = audienceMesuree(c, ms);
    if (m !== null && m >= 300 && m <= plafondAudience(marche)) return c;
    const ciblage = Object.fromEntries(FACETTES_LI.map((k) => [k, [...((cible.ciblage as CiblageLi)[k] ?? [])]])) as CiblageLi;
    rectifications.push(`Campagne « ${c.nom} » : ciblage ${m === null ? "non mesuré" : `hors cible (${m} membres)`} (${decrireCiblage(g) || "vide"}) remplacé par le ciblage mesuré dans la cible : ${cible.total} membres (${decrireCiblage(ciblage)}).`);
    return { ...c, ciblage, ...(c.estimation ? { estimation: { ...c.estimation, audience: cible.total } } : {}) };
  });
  return rectifications.length ? { donnees: { ...d, campagnes }, rectifications } : { donnees: d, rectifications };
}

/** Audience mesurée du ciblage exact d'une campagne LinkedIn (sinon null). */
export function audienceMesuree(c: PlanLinkedin, ms: MesureEnregistree[]): number | null {
  const g = c.ciblage ?? {};
  const m = [...reussies<Extract<MesureLinkedin, { statut: "mesure" }>>(ms, "audience_linkedin")].reverse()
    .find((x) => (["zones", "fonctions", "seniorites", "secteurs", "tailles"] as const).every((k) => memes(x.ciblage[k], g[k])));
  return m ? m.total : null;
}

/**
 * Validation LinkedIn restée sur une audience hors cible alors qu'un ciblage resserré a été mesuré :
 * le code reprend la mesure resserrée (la plus large dans la cible), ses leads et son coût par lead.
 */
export function alignerValidationLinkedin<T extends { validation_canaux_payants?: ValidationCanal[]; entonnoir?: { taille_marche_cible?: number } }>(d: T, ms: MesureEnregistree[]): { donnees: T; rectifications: string[] } {
  const marche = d.entonnoir?.taille_marche_cible ?? 0;
  const v = d.validation_canaux_payants?.find((x) => x.moyen === "linkedin_ads");
  const plafond = Math.max(marche * MEMBRES_PAR_COMPTE_MAX, AUDIENCE_LARGE_TOLEREE);
  if (!v || marche <= 0 || v.demande_mesuree <= plafond) return { donnees: d, rectifications: [] };
  const dansLaCible = reussies<Extract<MesureLinkedin, { statut: "mesure" }>>(ms, "audience_linkedin").filter((m) => m.total >= 300 && m.total <= plafond);
  if (!dansLaCible.length) return { donnees: d, rectifications: [] };
  const m = dansLaCible.reduce((a, b) => (b.total > a.total ? b : a));
  const c = m.ciblage as unknown as Record<string, string[] | undefined>;
  const decrit = ["secteurs", "fonctions", "seniorites", "tailles", "zones"].filter((k) => c[k]?.length).map((k) => c[k]!.join(", ")).join(" ; ");
  const p = m.projection as { leads?: number; rendez_vous?: number; cout_par_lead_eur?: number | null } | undefined;
  const nouvelle: ValidationCanal = { ...v, demande_mesuree: m.total, mesure: `Audience LinkedIn de ${m.total} membres (${decrit}), pour ${m.budget_mensuel_eur} € par mois`,
    resultats_attendus_mois: p?.leads !== undefined ? { leads: p.leads, rendez_vous: p.rendez_vous ?? 0, cout_par_lead_eur: p.cout_par_lead_eur ?? v.resultats_attendus_mois?.cout_par_lead_eur ?? 0 } : v.resultats_attendus_mois };
  return { donnees: { ...d, validation_canaux_payants: d.validation_canaux_payants!.map((x) => (x === v ? nouvelle : x)) },
    rectifications: [`Validation LinkedIn alignée sur le ciblage resserré mesuré : ${m.total} membres au lieu de ${v.demande_mesuree}.`] };
}
