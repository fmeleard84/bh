/**
 * Simulateur LinkedIn Ads (PROJECT_ARCHITECTURE.md §10, mode « simulation »). Il reproduit ce qui
 * compte pour valider le fonctionnement du directeur et de ses équipes : le modèle d'objets
 * (campagne, ciblage par facettes, créations), les règles de validation de la plateforme, une
 * estimation d'audience, puis des journées de diffusion (impressions, clics, dépense, leads)
 * générées de façon REPRODUCTIBLE (graine) et SENSIBLE aux choix (ciblage, budget, créations).
 * Rien de ce qui en sort n'est un résultat réel : tout est marqué simulation.
 * Les ordres de grandeur (CPC 5 à 12 €, CTR 0,3 à 0,9 %, conversion formulaire 5 à 15 %) sont
 * des valeurs publiques courantes du B2B en France, pas des mesures.
 */

export const FACETTES = {
  fonctions: ["Marketing", "Direction générale", "Commercial", "Informatique", "Communication", "Achats", "Finance", "Ressources humaines", "Opérations", "Produit"],
  seniorites: ["Directeur", "Vice-président", "Cadre dirigeant", "Responsable", "Senior", "Confirmé", "Débutant"],
  secteurs: ["Assurance", "Mutuelles et prévoyance", "Banque", "Commerce de détail", "E-commerce", "Industrie", "Logiciels et SaaS", "Services aux entreprises", "Santé", "Énergie", "Vins et spiritueux", "Enseignement supérieur", "Transport et logistique", "Fret et transit", "Immobilier", "Agences marketing et communication"],
  tailles: ["1-10", "11-50", "51-200", "201-500", "501-1000", "1001-5000", "5001-10000", "10001+"],
  zones: ["France", "Île-de-France", "Auvergne-Rhône-Alpes", "Provence-Alpes-Côte d'Azur", "Occitanie", "Nouvelle-Aquitaine", "Hauts-de-France", "Grand Est", "Pays de la Loire", "Bretagne", "Normandie", "Bourgogne-Franche-Comté", "Centre-Val de Loire", "La Réunion", "Antilles-Guyane"],
} as const;

export interface Ciblage { fonctions: string[]; seniorites: string[]; secteurs: string[]; tailles: string[]; zones: string[] }
export interface Creation { titre: string; texte: string; appel_action: string }
export interface PlanCampagne {
  nom: string; objectif: string; ciblage: Ciblage; budget_quotidien_eur: number; duree_jours: number;
  creations: Creation[]; regles_arret: { cout_par_lead_max_eur: number; depense_max_eur: number; ctr_min_pct: number };
}

/** Règles de validation de la plateforme (simulées sur les règles publiques de LinkedIn Campaign Manager). */
export function validerCampagne(c: PlanCampagne): string[] {
  const e: string[] = [];
  if (!c.nom?.trim()) e.push("nom de campagne manquant");
  if (!(c.budget_quotidien_eur >= 10)) e.push(`budget quotidien de ${c.budget_quotidien_eur} € : la plateforme exige au moins 10 € par jour`);
  if (!(c.duree_jours >= 1 && c.duree_jours <= 90)) e.push("durée hors de 1 à 90 jours");
  else if (c.budget_quotidien_eur >= 10 && c.budget_quotidien_eur * c.duree_jours < 100)
    e.push(`budget total de ${c.budget_quotidien_eur * c.duree_jours} € (${c.budget_quotidien_eur} € × ${c.duree_jours} jours) : la plateforme exige au moins 100 € par groupe de campagnes`);
  for (const [f, valeurs] of Object.entries(c.ciblage ?? {}) as [keyof Ciblage, string[]][]) {
    const connues = FACETTES[f] as readonly string[] | undefined;
    const inconnues = (valeurs ?? []).filter((v) => !connues?.includes(v));
    if (inconnues.length) e.push(`facette ${f} inconnue de la plateforme : ${inconnues.join(", ")}`);
  }
  if (!c.ciblage?.zones?.length) e.push("aucune zone ciblée");
  if (!c.ciblage?.fonctions?.length && !c.ciblage?.secteurs?.length) e.push("ciblage trop large : choisir au moins des fonctions ou des secteurs");
  if (!c.creations?.length) e.push("aucune création");
  for (const [i, x] of (c.creations ?? []).entries()) {
    if (!x.titre?.trim() || x.titre.length > 200) e.push(`création ${i + 1} : titre vide ou de plus de 200 caractères`);
    if (!x.texte?.trim() || x.texte.length > 600) e.push(`création ${i + 1} : texte vide ou de plus de 600 caractères`);
  }
  const audience = estimerAudience(c.ciblage);
  if (audience < 300) e.push(`audience estimée de ${audience} membres : la plateforme exige au moins 300`);
  if (!(c.regles_arret?.cout_par_lead_max_eur > 0) || !(c.regles_arret?.depense_max_eur > 0)) e.push("règles d'arrêt manquantes (coût par lead maximum, dépense maximum)");
  return e;
}

/** Estimation d'audience (membres LinkedIn en France ≈ 27 millions), multiplicative par facette. */
export function estimerAudience(c: Ciblage): number {
  const part = (choisis: number, total: number, defaut = 1) => (choisis ? Math.min(1, choisis / total) * 1.4 : defaut);
  const zones = c.zones?.includes("France") ? 1 : Math.min(1, (c.zones?.length ?? 0) * 0.08) || 1;
  const n = 27_000_000 * zones
    * part(c.fonctions?.length ?? 0, 22, 1) * part(c.seniorites?.length ?? 0, 10, 1)
    * part(c.secteurs?.length ?? 0, 140, 1) * part(c.tailles?.length ?? 0, 8, 1);
  return Math.round(n);
}

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
function hasard(graine: number) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function graineDe(texte: string): number {
  let h = 2166136261;
  for (const c of texte) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

/**
 * Qualité de la campagne (0,5 à 1,5) : ciblage resserré et cohérent, créations claires avec un
 * appel à l'action, objectif génération de leads. Elle module CTR et conversion.
 */
export function qualite(c: PlanCampagne): number {
  const audience = estimerAudience(c.ciblage);
  let q = 1;
  q *= audience < 5_000 ? 0.85 : audience < 300_000 ? 1.2 : audience < 2_000_000 ? 1 : 0.75;
  const crea = c.creations ?? [];
  const bonnes = crea.filter((x) => x.titre.length <= 80 && x.texte.length >= 80 && x.texte.length <= 400 && x.appel_action?.trim()).length;
  q *= crea.length ? 0.85 + 0.3 * (bonnes / crea.length) : 0.7;
  if (/lead|prospect|g[ée]n[ée]ration|formulaire/i.test(c.objectif)) q *= 1.1;
  return Math.max(0.5, Math.min(1.5, q));
}

export interface Journee { impressions: number; clics: number; depense_cents: number; leads: number }

/** Une journée de diffusion simulée. Même campagne, même jour, même graine : mêmes chiffres. */
export function journee(c: PlanCampagne, jour: number, graine: number): Journee {
  const r = hasard(graine + jour * 7919);
  const q = qualite(c);
  const audience = estimerAudience(c.ciblage);
  const cpm = 28 + r() * 22; // € pour 1 000 impressions
  const budget = c.budget_quotidien_eur * (0.85 + r() * 0.15);
  const impressions = Math.round(Math.min((budget / cpm) * 1000, audience * 0.04));
  const ctr = (0.003 + r() * 0.004) * q;
  const clics = Math.round(impressions * ctr);
  const depense = Math.min(budget, impressions * cpm / 1000);
  const conversion = (0.04 + r() * 0.08) * q * (/lead|g[ée]n[ée]ration|formulaire/i.test(c.objectif) ? 1 : 0.35);
  let leads = 0;
  for (let i = 0; i < clics; i++) if (r() < conversion) leads++;
  return { impressions, clics, depense_cents: Math.round(depense * 100), leads };
}

/** Un lead simulé : entreprise fictive mais plausible, cohérente avec le ciblage. */
export function leadSimule(c: PlanCampagne, graine: number, i: number) {
  const r = hasard(graine + 104729 * (i + 1));
  const choisir = <T,>(xs: readonly T[], defaut: readonly T[]) => (xs.length ? xs : defaut)[Math.floor(r() * (xs.length ? xs.length : defaut.length))];
  // Une part des leads tombe hors cible, comme en vrai : la qualification doit le voir.
  const horsCible = r() < 0.3;
  const secteur = horsCible ? choisir(FACETTES.secteurs, FACETTES.secteurs) : choisir(c.ciblage.secteurs, FACETTES.secteurs);
  const taille = horsCible ? choisir(["1-10", "11-50"] as const, FACETTES.tailles) : choisir(c.ciblage.tailles, FACETTES.tailles);
  const fonction = horsCible ? choisir(["Ressources humaines", "Finance", "Achats"] as const, FACETTES.fonctions) : choisir(c.ciblage.fonctions, FACETTES.fonctions);
  const seniorite = choisir(c.ciblage.seniorites, FACETTES.seniorites);
  const noms = ["Atlas", "Boréal", "Cassiopée", "Delta", "Éole", "Fénix", "Granit", "Hélios", "Iris", "Jade", "Kairos", "Lumen", "Mistral", "Nova", "Opale"];
  return { entreprise: `${noms[Math.floor(r() * noms.length)]} ${secteur.split(" ")[0]} (fictive)`, secteur, taille, fonction, seniorite };
}
