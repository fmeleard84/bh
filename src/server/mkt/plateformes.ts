/**
 * Régies publicitaires : une interface commune (règles de la plateforme, audience, journées de
 * diffusion, leads), une implémentation par régie. Le moteur de campagnes (approbation de dépense,
 * réservation au grand livre, actions idempotentes, règles d'arrêt, bilans) est le même pour toutes.
 *
 * Aujourd'hui toutes les régies sont simulées : reproductibles (graine), sensibles aux choix,
 * et tout ce qui en sort est marqué simulation. Les ordres de grandeur sont des valeurs publiques
 * courantes du B2B en France (pas des mesures) ; ils sont écrits ici pour être relus et discutés.
 * Un connecteur réel remplacera journee() par la lecture des statistiques de la régie.
 */
import * as li from "./simulateur-linkedin";

export type IdPlateforme = "linkedin_ads" | "google_ads" | "chatgpt_ads";
export interface CibleQualification { secteurs: string[]; tailles: string[]; fonctions: string[] }
export interface ReglesArret { cout_par_lead_max_eur: number; depense_max_eur: number; ctr_min_pct: number }
export interface PlanGenerique {
  nom: string; objectif: string; ciblage: Record<string, unknown>; budget_quotidien_eur: number; duree_jours: number;
  creations: Record<string, unknown>[]; regles_arret: ReglesArret; cible_qualification?: CibleQualification;
  /** Estimation tirée des mesures (Google : recherches, prix du clic ; LinkedIn : audience, prix du clic), contrôlée contre elles. */
  estimation?: { audience?: number; recherches_mois?: number; cpc_eur?: number; cpc_moyen_eur?: number; clics_mois?: number; leads_mois?: number };
}
export interface Journee { impressions: number; clics: number; depense_cents: number; leads: number }
export interface LeadSimule { entreprise: string; secteur: string; taille: string; fonction: string; seniorite: string }

export interface Plateforme {
  id: IdPlateforme; nom: string; specialiste: string; prefixeExterne: string; sourceLead: string;
  /** Reconnaît un canal de stratégie qui relève de cette régie (repli quand les moyens ne sont pas déclarés). */
  motCanal: RegExp;
  valider(p: PlanGenerique): string[];
  audience(p: PlanGenerique): number;
  journee(p: PlanGenerique, jour: number, graine: number): Journee;
  /** Ce qui fait un lead qualifié : la cible du plan. */
  qualification(p: PlanGenerique): CibleQualification;
  /** Règles et facettes données au spécialiste dans son brief. */
  regles(): string;
}

// ─── Outils communs ───────────────────────────────────────────────────────

export function hasard(graine: number) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const liste = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : []);
const reglesManquantes = (p: PlanGenerique) => !(p.regles_arret?.cout_par_lead_max_eur > 0) || !(p.regles_arret?.depense_max_eur > 0);
const leadsDuJour = (r: () => number, clics: number, conversion: number) => { let n = 0; for (let i = 0; i < clics; i++) if (r() < conversion) n++; return n; };
const ZONES = li.FACETTES.zones as readonly string[];

/** Lead simulé : une part tombe hors cible, comme en vrai ; la qualification doit le voir. */
export function leadSimule(cible: CibleQualification, graine: number, i: number, horsCiblePart = 0.3): LeadSimule {
  const r = hasard(graine + 104729 * (i + 1));
  const choisir = <T,>(xs: readonly T[], defaut: readonly T[]) => (xs.length ? xs : defaut)[Math.floor(r() * (xs.length ? xs.length : defaut.length))];
  const horsCible = r() < horsCiblePart;
  const secteur = horsCible ? choisir(li.FACETTES.secteurs, li.FACETTES.secteurs) : choisir(cible.secteurs, li.FACETTES.secteurs);
  const taille = horsCible ? choisir(["1-10", "11-50"] as const, li.FACETTES.tailles) : choisir(cible.tailles, li.FACETTES.tailles);
  const fonction = horsCible ? choisir(["Ressources humaines", "Finance", "Achats"] as const, li.FACETTES.fonctions) : choisir(cible.fonctions, li.FACETTES.fonctions);
  const seniorite = choisir(["Directeur", "Responsable", "Cadre dirigeant"] as const, li.FACETTES.seniorites);
  const noms = ["Atlas", "Boréal", "Cassiopée", "Delta", "Éole", "Fénix", "Granit", "Hélios", "Iris", "Jade", "Kairos", "Lumen", "Mistral", "Nova", "Opale"];
  return { entreprise: `${noms[Math.floor(r() * noms.length)]} ${secteur.split(" ")[0]} (fictive)`, secteur, taille, fonction, seniorite };
}
export function estQualifie(l: LeadSimule, c: CibleQualification): boolean {
  return (c.secteurs.length === 0 || c.secteurs.includes(l.secteur)) && (c.tailles.length === 0 || c.tailles.includes(l.taille)) && (c.fonctions.length === 0 || c.fonctions.includes(l.fonction));
}
function validerCible(c: CibleQualification | undefined): string[] {
  if (!c) return ["cible de qualification manquante (secteurs, tailles, fonctions d'un lead qualifié)"];
  const e: string[] = [];
  for (const [f, v] of [["secteurs", c.secteurs], ["tailles", c.tailles], ["fonctions", c.fonctions]] as const) {
    const connues = li.FACETTES[f] as readonly string[];
    const inconnues = (v ?? []).filter((x) => !connues.includes(x));
    if (inconnues.length) e.push(`cible de qualification : ${f} inconnu(s) : ${inconnues.join(", ")}`);
  }
  if (!c.secteurs?.length && !c.fonctions?.length) e.push("cible de qualification trop large : au moins des secteurs ou des fonctions");
  return e;
}

// ─── LinkedIn Ads (ciblage par facettes de profil) ─────────────────────────

const linkedin: Plateforme = {
  id: "linkedin_ads", nom: "LinkedIn Ads", specialiste: "linkedin-ads-expert", prefixeExterne: "sim-urn:li:sponsoredCampaign:",
  sourceLead: "formulaire LinkedIn Lead Gen (simulation)", motCanal: /linkedin/i,
  valider: (p) => li.validerCampagne(p as unknown as li.PlanCampagne),
  audience: (p) => li.estimerAudience(p.ciblage as unknown as li.Ciblage),
  journee: (p, j, g) => li.journee(p as unknown as li.PlanCampagne, j, g),
  qualification: (p) => { const c = p.ciblage as unknown as li.Ciblage; return { secteurs: c.secteurs ?? [], tailles: c.tailles ?? [], fonctions: c.fonctions ?? [] }; },
  regles: () => `Facettes disponibles sur la plateforme (orthographe exacte) :\n${Object.entries(li.FACETTES).map(([k, v]) => `- ${k} : ${v.join(" | ")}`).join("\n")}\nBudget minimum 10 €/jour et 100 € au total (budget du jour × durée) ; audience d'au moins 300 membres ; titre ≤ 200 caractères, texte ≤ 600.`,
};

// ─── Google Ads (réseau de recherche : intention exprimée par une requête) ─

export interface MotCle { texte: string; correspondance: "exacte" | "expression" | "large" }
const CORRESPONDANCES = ["exacte", "expression", "large"];

/** Recherches mensuelles estimées d'un mot-clé : reproductible, plus faible pour une requête longue. */
export function volumeMotCle(k: MotCle): number {
  const r = hasard(li.graineDe(k.texte.toLowerCase().trim()));
  const mots = k.texte.trim().split(/\s+/).length;
  const base = Math.round((40 + r() * 1500) / Math.max(1, mots - 1));
  return Math.round(base * (k.correspondance === "exacte" ? 1 : k.correspondance === "expression" ? 1.8 : 4));
}

const google: Plateforme = {
  id: "google_ads", nom: "Google Ads (recherche)", specialiste: "google-ads-expert", prefixeExterne: "sim-customers/campaigns/",
  sourceLead: "formulaire de la page d'arrivée (simulation)", motCanal: /google|adwords|\bsea\b|search|recherche payante|r[ée]f[ée]rencement payant/i,
  valider(p) {
    const e: string[] = [];
    const c = p.ciblage as { mots_cles?: MotCle[]; mots_cles_negatifs?: string[]; zones?: string[]; langues?: string[] };
    if (!p.nom?.trim()) e.push("nom de campagne manquant");
    if (!(p.budget_quotidien_eur >= 1)) e.push("budget quotidien d'au moins 1 €");
    if (!(p.duree_jours >= 1 && p.duree_jours <= 90)) e.push("durée hors de 1 à 90 jours");
    const mc = c.mots_cles ?? [];
    if (!mc.length) e.push("aucun mot-clé");
    if (mc.length > 50) e.push("plus de 50 mots-clés dans un groupe d'annonces");
    for (const k of mc) {
      if (!k.texte?.trim() || k.texte.length > 80) e.push(`mot-clé vide ou trop long : « ${k.texte} »`);
      if (!CORRESPONDANCES.includes(k.correspondance)) e.push(`correspondance inconnue pour « ${k.texte} » (exacte, expression ou large)`);
    }
    const zinc = liste(c.zones).filter((z) => !ZONES.includes(z));
    if (!liste(c.zones).length) e.push("aucune zone ciblée");
    if (zinc.length) e.push(`zone inconnue : ${zinc.join(", ")}`);
    if (!p.creations?.length) e.push("aucune annonce");
    for (const [i, a] of (p.creations ?? []).entries()) {
      const titres = liste(a.titres); const desc = liste(a.descriptions);
      if (titres.length < 3 || titres.length > 15) e.push(`annonce ${i + 1} : 3 à 15 titres (reçu ${titres.length})`);
      for (const t of titres) if (t.length > 30) e.push(`annonce ${i + 1} : titre de plus de 30 caractères (« ${t} »)`);
      if (desc.length < 2 || desc.length > 4) e.push(`annonce ${i + 1} : 2 à 4 descriptions (reçu ${desc.length})`);
      for (const d of desc) if (d.length > 90) e.push(`annonce ${i + 1} : description de plus de 90 caractères`);
      if (!/^https:\/\//.test(String(a.url_finale ?? ""))) e.push(`annonce ${i + 1} : URL finale https manquante`);
    }
    if (mc.length && mc.reduce((s, k) => s + volumeMotCle(k), 0) < 50) e.push("volume de recherche estimé trop faible (moins de 50 recherches par mois) : élargir les mots-clés");
    e.push(...validerCible(p.cible_qualification));
    if (reglesManquantes(p)) e.push("règles d'arrêt manquantes (coût par lead maximum, dépense maximum)");
    return e;
  },
  audience: (p) => ((p.ciblage as { mots_cles?: MotCle[] }).mots_cles ?? []).reduce((s, k) => s + volumeMotCle(k), 0),
  journee(p, jour, graine) {
    const r = hasard(graine + jour * 7919);
    const c = p.ciblage as { mots_cles?: MotCle[]; mots_cles_negatifs?: string[] };
    const mc = c.mots_cles ?? [];
    const recherches = this.audience(p) / 30;
    // Qualité : mots-clés présents dans les titres, mots-clés négatifs, part de correspondances précises.
    const titres = (p.creations ?? []).flatMap((a) => liste(a.titres)).join(" ").toLowerCase();
    const presents = mc.filter((k) => k.texte.toLowerCase().split(/\s+/).some((w) => w.length > 3 && titres.includes(w))).length;
    const precis = mc.filter((k) => k.correspondance !== "large").length;
    let q = 0.75 + 0.35 * (mc.length ? presents / mc.length : 0) + (liste(c.mots_cles_negatifs).length ? 0.1 : -0.1) + 0.15 * (mc.length ? precis / mc.length : 0);
    q = Math.max(0.5, Math.min(1.5, q));
    const cpc = (2.5 + r() * 5) / q; // € par clic, B2B
    const ctr = (0.03 + r() * 0.04) * q; // recherche : 3 à 7 %
    const budget = p.budget_quotidien_eur * (0.85 + r() * 0.15);
    const impressionsMax = Math.round(recherches * (0.5 + r() * 0.4));
    const clicsBudget = Math.floor(budget / cpc);
    const clics = Math.min(clicsBudget, Math.round(impressionsMax * ctr));
    const impressions = Math.max(clics, Math.round(clics / ctr));
    const conversion = (0.02 + r() * 0.05) * q;
    return { impressions, clics, depense_cents: Math.round(clics * cpc * 100), leads: leadsDuJour(r, clics, conversion) };
  },
  qualification: (p) => p.cible_qualification ?? { secteurs: [], tailles: [], fonctions: [] },
  regles: () => `Réseau de recherche Google. Ciblage : mots-clés (texte + correspondance exacte | expression | large), mots-clés négatifs, zones (orthographe exacte : ${ZONES.join(" | ")}), langues.\nAnnonces responsives : 3 à 15 titres de 30 caractères au plus, 2 à 4 descriptions de 90 caractères au plus, URL finale https.\nBudget minimum 1 €/jour ; plus de 50 recherches mensuelles estimées.\nComme Google ne cible pas une fonction ni une entreprise, donne la « cible_qualification » (secteurs, tailles, fonctions d'un lead qualifié), avec ces valeurs exactes :\n- secteurs : ${li.FACETTES.secteurs.join(" | ")}\n- tailles : ${li.FACETTES.tailles.join(" | ")}\n- fonctions : ${li.FACETTES.fonctions.join(" | ")}`,
};

// ─── Publicité dans ChatGPT (annonces contextuelles sous les réponses) ─────

const chatgpt: Plateforme = {
  id: "chatgpt_ads", nom: "Publicité ChatGPT", specialiste: "chatgpt-ads-expert", prefixeExterne: "sim-oai-campaign-",
  sourceLead: "formulaire de la page d'arrivée (simulation)", motCanal: /chatgpt|openai|gpt/i,
  valider(p) {
    const e: string[] = [];
    const c = p.ciblage as { sujets?: string[]; zones?: string[]; langues?: string[] };
    if (!p.nom?.trim()) e.push("nom de campagne manquant");
    if (!(p.budget_quotidien_eur >= 5)) e.push("budget quotidien d'au moins 5 €");
    if (!(p.duree_jours >= 1 && p.duree_jours <= 90)) e.push("durée hors de 1 à 90 jours");
    const s = liste(c.sujets);
    if (!s.length || s.length > 10) e.push(`1 à 10 sujets de conversation (reçu ${s.length})`);
    for (const x of s) if (x.length > 60) e.push(`sujet trop long : « ${x} »`);
    const zinc = liste(c.zones).filter((z) => !ZONES.includes(z));
    if (!liste(c.zones).length) e.push("aucune zone ciblée");
    if (zinc.length) e.push(`zone inconnue : ${zinc.join(", ")}`);
    if (!p.creations?.length) e.push("aucune annonce");
    for (const [i, a] of (p.creations ?? []).entries()) {
      if (String(a.titre ?? "").trim().length < 3 || String(a.titre).length > 50) e.push(`annonce ${i + 1} : titre de 3 à 50 caractères`);
      if (!String(a.texte ?? "").trim() || String(a.texte).length > 100) e.push(`annonce ${i + 1} : texte vide ou de plus de 100 caractères`);
      if (!/^https:\/\//.test(String(a.url_finale ?? ""))) e.push(`annonce ${i + 1} : URL finale https manquante`);
    }
    e.push(...validerCible(p.cible_qualification));
    if (reglesManquantes(p)) e.push("règles d'arrêt manquantes (coût par lead maximum, dépense maximum)");
    return e;
  },
  // Conversations mensuelles estimées sur ces sujets en France (offres gratuite et Go seulement).
  audience: (p) => liste((p.ciblage as { sujets?: string[] }).sujets).reduce((s, x) => s + Math.round(2000 + hasard(li.graineDe(x.toLowerCase()))() * 30000), 0),
  journee(p, jour, graine) {
    const r = hasard(graine + jour * 7919);
    const a = (p.creations ?? []) as { titre?: string; texte?: string }[];
    const sujets = liste((p.ciblage as { sujets?: string[] }).sujets).map((s) => s.toLowerCase());
    // Qualité : l'annonce reprend le sujet de la conversation, texte utile et court.
    const pertinentes = a.filter((x) => sujets.some((s) => s.split(/\s+/).some((w) => w.length > 3 && `${x.titre} ${x.texte}`.toLowerCase().includes(w)))).length;
    const q = Math.max(0.5, Math.min(1.5, 0.8 + 0.5 * (a.length ? pertinentes / a.length : 0)));
    const cpm = 45 + r() * 30; // € pour 1 000 affichages : régie récente, prix élevé
    const budget = p.budget_quotidien_eur * (0.85 + r() * 0.15);
    const impressions = Math.round(Math.min((budget / cpm) * 1000, (this.audience(p) / 30) * 0.6));
    const ctr = (0.006 + r() * 0.01) * q;
    const clics = Math.round(impressions * ctr);
    const conversion = (0.03 + r() * 0.05) * q;
    return { impressions, clics, depense_cents: Math.round(Math.min(budget, (impressions * cpm) / 1000) * 100), leads: leadsDuJour(r, clics, conversion) };
  },
  qualification: (p) => p.cible_qualification ?? { secteurs: [], tailles: [], fonctions: [] },
  regles: () => `Annonces contextuelles affichées sous les réponses de ChatGPT selon le sujet de la conversation, pour les utilisateurs des offres gratuite et Go (pas les offres Team ni Enterprise). Pas de ciblage par fonction ni par entreprise.\nCiblage : 1 à 10 sujets de conversation (formulés comme le ferait l'utilisateur), zones (orthographe exacte : ${ZONES.join(" | ")}), langues.\nAnnonces : titre de 3 à 50 caractères, texte de 100 au plus, URL finale https. Zones : des pays seulement (France). Budget minimum 5 €/jour. Facturation à l'affichage, prix élevé.\nDonne la « cible_qualification » (secteurs, tailles, fonctions d'un lead qualifié), valeurs exactes :\n- secteurs : ${li.FACETTES.secteurs.join(" | ")}\n- tailles : ${li.FACETTES.tailles.join(" | ")}\n- fonctions : ${li.FACETTES.fonctions.join(" | ")}`,
};

export const PLATEFORMES: Record<IdPlateforme, Plateforme> = { linkedin_ads: linkedin, google_ads: google, chatgpt_ads: chatgpt };
export const PLATEFORME_DU_SPECIALISTE: Record<string, IdPlateforme> = { "linkedin-ads-expert": "linkedin_ads", "google-ads-expert": "google_ads", "chatgpt-ads-expert": "chatgpt_ads" };
export function plateforme(id: string): Plateforme {
  const p = PLATEFORMES[id as IdPlateforme];
  if (!p) throw new Error(`régie inconnue : ${id}`);
  return p;
}
