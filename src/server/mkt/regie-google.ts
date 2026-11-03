/**
 * API Google Ads (REST, v26) : ce dont la direction marketing a besoin. OAuth (accès d'une heure,
 * renouvellement sans échéance pour une application « en production »), comptes rattachés au
 * compte administrateur, campagne sur le réseau de recherche créée en pause (budget, ciblage
 * géographique et langue, mots-clés négatifs, groupe d'annonces, mots-clés, annonce responsive),
 * activation, pause, statistiques quotidiennes.
 * Plus de jeton développeur depuis le 9 septembre 2026 : l'accès vient du projet Google Cloud.
 * Adresses réglables (GOOGLE_ADS_API_URL, GOOGLE_OAUTH_URL, GOOGLE_TOKEN_URL) pour les essais.
 */
import { ErreurRegie, type Jetons, type JourStat } from "./regie-commun";

const API = () => process.env.GOOGLE_ADS_API_URL ?? "https://googleads.googleapis.com";
const AUTH = () => process.env.GOOGLE_OAUTH_URL ?? "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = () => process.env.GOOGLE_TOKEN_URL ?? "https://oauth2.googleapis.com/token";
const VERSION = () => process.env.GOOGLE_ADS_VERSION ?? "v26";
const MCC = () => (process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID ?? "").replace(/-/g, "");
export const redirectionGoogle = () => process.env.GOOGLE_ADS_REDIRECT_URI ?? "https://bh.vaya.rip/api/mkt/google/retour";
export const googleConfigure = () => Boolean(process.env.GOOGLE_ADS_CLIENT_ID && process.env.GOOGLE_ADS_CLIENT_SECRET && MCC());

// ─── OAuth ────────────────────────────────────────────────────────────────

export function urlAutorisationGoogle(etat: string): string {
  const u = new URL(AUTH());
  u.searchParams.set("client_id", process.env.GOOGLE_ADS_CLIENT_ID ?? "");
  u.searchParams.set("redirect_uri", redirectionGoogle());
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", "https://www.googleapis.com/auth/adwords");
  u.searchParams.set("access_type", "offline"); // jeton de renouvellement
  u.searchParams.set("prompt", "consent");       // redonné à chaque reconnexion
  u.searchParams.set("state", etat);
  return u.toString();
}

async function jetons(params: Record<string, string>): Promise<Jetons> {
  const r = await fetch(TOKEN(), {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: process.env.GOOGLE_ADS_CLIENT_ID ?? "", client_secret: process.env.GOOGLE_ADS_CLIENT_SECRET ?? "" }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = await r.json().catch(() => ({})) as Jetons & { error?: string; error_description?: string };
  if (!r.ok || !j.access_token) throw new ErreurRegie(r.status, `Google : ${j.error_description ?? j.error ?? `échange de jeton refusé (${r.status})`}`, j.error);
  return j;
}
export const echangerCodeGoogle = (code: string) => jetons({ grant_type: "authorization_code", code, redirect_uri: redirectionGoogle() });
export const renouvelerGoogle = (refresh: string) => jetons({ grant_type: "refresh_token", refresh_token: refresh });

// ─── Appels ───────────────────────────────────────────────────────────────

async function appel<T = Record<string, unknown>>(jeton: string, chemin: string, corps?: unknown): Promise<T> {
  const r = await fetch(`${API()}/${VERSION()}/${chemin}`, {
    method: corps ? "POST" : "GET",
    headers: { authorization: `Bearer ${jeton}`, "login-customer-id": MCC(), ...(corps ? { "content-type": "application/json" } : {}) },
    body: corps ? JSON.stringify(corps) : undefined, signal: AbortSignal.timeout(30_000),
  });
  const texte = await r.text();
  let d: unknown = {};
  try { d = texte ? JSON.parse(texte) : {}; } catch { d = { error: { message: texte.slice(0, 300) } }; }
  if (!r.ok) {
    const e = (d as { error?: { message?: string; status?: string; details?: { errors?: { message?: string; errorCode?: Record<string, string> }[] }[] } }).error;
    const precis = e?.details?.flatMap((x) => x.errors ?? []).map((x) => `${Object.values(x.errorCode ?? {}).join("/")} ${x.message ?? ""}`.trim()).join(" ; ");
    throw new ErreurRegie(r.status, `Google Ads ${r.status} sur ${chemin.split("?")[0]} : ${precis || e?.message || "erreur"}`, e?.status);
  }
  return d as T;
}

/** Requête GAQL ; renvoie toutes les lignes (pagination suivie). */
export async function chercher<T = Record<string, unknown>>(jeton: string, client: string, requete: string): Promise<T[]> {
  const lignes: T[] = [];
  let page: string | undefined;
  do {
    const r = await appel<{ results?: T[]; nextPageToken?: string }>(jeton, `customers/${client}/googleAds:search`, { query: requete, ...(page ? { pageToken: page } : {}) });
    lignes.push(...(r.results ?? []));
    page = r.nextPageToken;
  } while (page);
  return lignes;
}

const muter = async (jeton: string, client: string, ressource: string, operations: unknown[]) =>
  (await appel<{ results: { resourceName: string }[] }>(jeton, `customers/${client}/${ressource}:mutate`, { operations })).results.map((x) => x.resourceName);

// ─── Comptes ──────────────────────────────────────────────────────────────

export interface CompteGoogle { id: string; nom: string; devise: string; statut: string; organisation: null; fuseau: string; test: boolean }

const tirets = (id: string) => id.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3");

/**
 * Comptes publicitaires (non administrateurs) rattachés au compte administrateur. Google cache ceux
 * dont la configuration n'est pas terminée (facturation) : ils sont cherchés parmi les comptes
 * accessibles et rendus « NON_ACTIVE », pour que l'écran dise quoi faire au lieu de « aucun compte ».
 */
export async function comptesGoogle(jeton: string): Promise<CompteGoogle[]> {
  type L = { customerClient: { id: string; descriptiveName?: string; currencyCode: string; manager: boolean; status: string; timeZone: string; testAccount?: boolean } };
  const l = await chercher<L>(jeton, MCC(), "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.manager, customer_client.status, customer_client.time_zone, customer_client.test_account FROM customer_client WHERE customer_client.level <= 1");
  const actifs = l.map((x) => x.customerClient).filter((c) => !c.manager)
    .map((c) => ({ id: String(c.id), nom: c.descriptiveName ?? `Compte ${tirets(String(c.id))}`, devise: c.currencyCode, statut: c.status === "ENABLED" ? "ACTIVE" : c.status, organisation: null, fuseau: c.timeZone, test: Boolean(c.testAccount) }));
  const connus = new Set([MCC(), ...l.map((x) => String(x.customerClient.id))]);
  const inactifs: CompteGoogle[] = [];
  const acc = await appel<{ resourceNames?: string[] }>(jeton, "customers:listAccessibleCustomers").catch(() => ({ resourceNames: [] as string[] }));
  for (const id of (acc.resourceNames ?? []).map((r) => r.split("/")[1]).filter((id) => !connus.has(id)).slice(0, 10)) {
    try { await chercher(jeton, id, "SELECT customer.id FROM customer LIMIT 1"); }
    catch (e) { if (e instanceof ErreurRegie && /CUSTOMER_NOT_ENABLED/.test(e.message)) inactifs.push({ id, nom: `Compte ${tirets(id)}`, devise: "", statut: "NON_ACTIVE", organisation: null, fuseau: "", test: false }); }
  }
  return [...actifs, ...inactifs];
}

// ─── Ciblage : zones et langues ───────────────────────────────────────────

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Noms Google des zones BH quand ils diffèrent (régions en anglais, outre-mer = pays). */
const ZONES: Record<string, string[]> = {
  "Bretagne": ["Brittany"], "Normandie": ["Normandy"], "La Réunion": ["Reunion"], "Antilles-Guyane": ["Guadeloupe", "Martinique", "French Guiana"],
  "Provence-Alpes-Côte d'Azur": ["Provence-Alpes-Cote d'Azur"],
};
const LANGUES: Record<string, string> = { "français": "1002", "francais": "1002", "fr": "1002", "anglais": "1000", "en": "1000" };

export interface CiblageGoogle { lieux: string[]; langues: string[]; libelles: Record<string, string[]>; introuvables: string[] }

export async function traduireCiblageGoogle(jeton: string, client: string, c: { zones?: string[]; langues?: string[] }): Promise<CiblageGoogle> {
  const introuvables: string[] = [];
  const libelles: Record<string, string[]> = { zones: [], langues: [] };
  const lieux: string[] = [];
  const autres = (c.zones ?? []).filter((z) => z !== "France");
  if ((c.zones ?? []).includes("France")) { lieux.push("geoTargetConstants/2250"); libelles.zones.push("France"); }
  if (autres.length) {
    type G = { geoTargetConstant: { resourceName: string; name: string } };
    const g = await chercher<G>(jeton, client, "SELECT geo_target_constant.resource_name, geo_target_constant.name FROM geo_target_constant WHERE geo_target_constant.country_code IN ('FR', 'RE', 'GP', 'MQ', 'GF') AND geo_target_constant.target_type IN ('Country', 'Region') AND geo_target_constant.status = 'ENABLED'");
    for (const z of autres) for (const nom of ZONES[z] ?? [z]) {
      const e = g.find((x) => norm(x.geoTargetConstant.name) === norm(nom));
      if (e) { lieux.push(e.geoTargetConstant.resourceName); libelles.zones.push(e.geoTargetConstant.name); } else introuvables.push(`zone « ${nom} »`);
    }
  }
  if (!lieux.length && !introuvables.length) introuvables.push("aucune zone");
  const langues: string[] = [];
  for (const l of c.langues?.length ? c.langues : ["français"]) {
    const id = LANGUES[norm(l)];
    if (id) { langues.push(`languageConstants/${id}`); libelles.langues.push(l); } else introuvables.push(`langue « ${l} »`);
  }
  return { lieux: [...new Set(lieux)], langues: [...new Set(langues)], libelles, introuvables };
}

// ─── Campagne ─────────────────────────────────────────────────────────────

/** Date et heure dans le fuseau du compte, au format attendu par Google (yyyy-MM-dd HH:mm:ss). */
export function dateGoogle(d: Date, fuseau: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: fuseau, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

const CORRESPONDANCE: Record<string, string> = { exacte: "EXACT", expression: "PHRASE", large: "BROAD" };
const id = (ressource: string) => ressource.split("/").pop()!;

export interface ObjetsGoogle { budget?: string; campagne?: string; criteres?: boolean; groupe?: string; mots_cles?: boolean; annonces?: number }

/**
 * Crée la campagne en pause, étape par étape. `fait` reprend ce qui existe déjà (reprise après
 * coupure) et `garder` enregistre chaque objet aussitôt créé : rien n'est créé deux fois.
 */
export async function creerCampagneGoogle(jeton: string, o: {
  client: string; nom: string; quotidienCentimes: number; debut: Date; fin: Date; fuseau: string; ciblage: CiblageGoogle;
  motsCles: { texte: string; correspondance: string }[]; negatifs: string[]; annonces: { titres: string[]; descriptions: string[]; url: string }[];
}, fait: ObjetsGoogle, garder: (f: ObjetsGoogle) => Promise<void>): Promise<ObjetsGoogle> {
  const f = { ...fait };
  if (!f.budget) {
    [f.budget] = await muter(jeton, o.client, "campaignBudgets", [{ create: { name: `${o.nom} (budget)`, amountMicros: String(o.quotidienCentimes * 10_000), deliveryMethod: "STANDARD", explicitlyShared: false } }]);
    await garder(f);
  }
  const jourDebut = dateGoogle(o.debut, o.fuseau).slice(0, 10), jourFin = dateGoogle(new Date(o.fin.getTime() - 1000), o.fuseau).slice(0, 10);
  if (!f.campagne) {
    [f.campagne] = await muter(jeton, o.client, "campaigns", [{ create: {
      name: o.nom, status: "PAUSED", advertisingChannelType: "SEARCH", campaignBudget: f.budget,
      targetSpend: {}, // maximiser les clics dans le budget du jour
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false },
      containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
      // Google n'accepte que des journées entières (début 00:00:00, fin 23:59:59, fuseau du compte) :
      // la campagne court du jour de début au dernier jour couvert (fin exclusive).
      startDateTime: `${jourDebut} 00:00:00`, endDateTime: `${jourFin < jourDebut ? jourDebut : jourFin} 23:59:59`,
    } }]);
    await garder(f);
  }
  if (!f.criteres) {
    await muter(jeton, o.client, "campaignCriteria", [
      ...o.ciblage.lieux.map((l) => ({ create: { campaign: f.campagne, location: { geoTargetConstant: l } } })),
      ...o.ciblage.langues.map((l) => ({ create: { campaign: f.campagne, language: { languageConstant: l } } })),
      ...o.negatifs.map((t) => ({ create: { campaign: f.campagne, negative: true, keyword: { text: t, matchType: "BROAD" } } })),
    ]);
    f.criteres = true; await garder(f);
  }
  if (!f.groupe) {
    [f.groupe] = await muter(jeton, o.client, "adGroups", [{ create: { name: `${o.nom} — groupe 1`, campaign: f.campagne, status: "ENABLED", type: "SEARCH_STANDARD" } }]);
    await garder(f);
  }
  if (!f.mots_cles) {
    await muter(jeton, o.client, "adGroupCriteria", o.motsCles.map((k) => ({ create: { adGroup: f.groupe, status: "ENABLED", keyword: { text: k.texte, matchType: CORRESPONDANCE[k.correspondance] ?? "PHRASE" } } })));
    f.mots_cles = true; await garder(f);
  }
  for (let i = f.annonces ?? 0; i < o.annonces.length; i++) {
    const a = o.annonces[i];
    await muter(jeton, o.client, "adGroupAds", [{ create: { adGroup: f.groupe, status: "ENABLED", ad: { finalUrls: [a.url],
      responsiveSearchAd: { headlines: a.titres.map((text) => ({ text })), descriptions: a.descriptions.map((text) => ({ text })) } } } }]);
    f.annonces = i + 1; await garder(f);
  }
  return f;
}

export async function statutCampagneGoogle(jeton: string, client: string, campagne: string, status: "ENABLED" | "PAUSED") {
  await muter(jeton, client, "campaigns", [{ update: { resourceName: campagne, status }, updateMask: "status" }]);
}

/** Suppression d'une campagne (et de son budget) : essai à blanc, ou abandon avant activation. */
export async function supprimerCampagneGoogle(jeton: string, client: string, f: ObjetsGoogle) {
  if (f.campagne) await muter(jeton, client, "campaigns", [{ remove: f.campagne }]);
  if (f.budget) await muter(jeton, client, "campaignBudgets", [{ remove: f.budget }]);
}

/** Ce que Google a enregistré pour la campagne : état, budget du jour, critères, mots-clés et annonces. */
export async function detailCampagneGoogle(jeton: string, client: string, campagne: string) {
  const n = id(campagne);
  const [c] = await chercher<{ campaign: { status: string; advertisingChannelType: string }; campaignBudget: { amountMicros: string } }>(jeton, client,
    `SELECT campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros FROM campaign WHERE campaign.id = ${n}`);
  if (!c) throw new ErreurRegie(404, "campagne introuvable sur Google Ads");
  const crit = await chercher<{ campaignCriterion: { type: string } }>(jeton, client, `SELECT campaign_criterion.type FROM campaign_criterion WHERE campaign.id = ${n}`);
  const mots = await chercher(jeton, client, `SELECT ad_group_criterion.keyword.text FROM ad_group_criterion WHERE campaign.id = ${n} AND ad_group_criterion.type = 'KEYWORD'`);
  const ads = await chercher<{ adGroupAd: { policySummary?: { approvalStatus?: string } } }>(jeton, client, `SELECT ad_group_ad.ad.id, ad_group_ad.policy_summary.approval_status FROM ad_group_ad WHERE campaign.id = ${n}`);
  return { statut: c.campaign.status, type: c.campaign.advertisingChannelType, quotidien_eur: Number(c.campaignBudget.amountMicros) / 1e6,
    lieux: crit.filter((x) => x.campaignCriterion.type === "LOCATION").length, langues: crit.filter((x) => x.campaignCriterion.type === "LANGUAGE").length,
    mots_cles: mots.length, annonces: ads.length };
}

export async function lireCampagneGoogle(jeton: string, client: string, campagne: string): Promise<{ status: string }> {
  const [l] = await chercher<{ campaign: { status: string } }>(jeton, client, `SELECT campaign.status FROM campaign WHERE campaign.id = ${id(campagne)}`);
  if (!l) throw new ErreurRegie(404, "campagne introuvable sur Google Ads");
  return l.campaign;
}

/** Statistiques quotidiennes depuis le début de la campagne (coût en micros de la devise du compte). */
export async function statistiquesGoogle(jeton: string, client: string, campagne: string, debut: Date, fuseau: string): Promise<JourStat[]> {
  const j = (d: Date) => dateGoogle(d, fuseau).slice(0, 10);
  type L = { segments: { date: string }; metrics: { impressions?: string; clicks?: string; costMicros?: string; conversions?: number } };
  const l = await chercher<L>(jeton, client, `SELECT segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM campaign WHERE campaign.id = ${id(campagne)} AND segments.date BETWEEN '${j(debut)}' AND '${j(new Date())}'`);
  return l.map((x) => ({ date: x.segments.date, impressions: Number(x.metrics.impressions ?? 0), clics: Number(x.metrics.clicks ?? 0),
    depense_cents: Math.round(Number(x.metrics.costMicros ?? 0) / 10_000), leads: Math.round(Number(x.metrics.conversions ?? 0)) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ─── Volumes de recherche (planificateur de mots clés) ───────────────────

export interface VolumeMot { mot: string; recherches_mois: number; concurrence: string | null; cpc_bas_eur: number | null; cpc_haut_eur: number | null; variantes: string[] }
type MetriquesG = { avgMonthlySearches?: string | number; competition?: string; lowTopOfPageBidMicros?: string | number; highTopOfPageBidMicros?: string | number };
const versVolume = (mot: string, m: MetriquesG = {}, variantes: string[] = []): VolumeMot => ({
  mot, recherches_mois: Number(m.avgMonthlySearches ?? 0) || 0, concurrence: m.competition && m.competition !== "UNSPECIFIED" ? m.competition : null,
  cpc_bas_eur: m.lowTopOfPageBidMicros != null ? Number(m.lowTopOfPageBidMicros) / 1e6 : null,
  cpc_haut_eur: m.highTopOfPageBidMicros != null ? Number(m.highTopOfPageBidMicros) / 1e6 : null, variantes,
});

/**
 * Recherches mensuelles moyennes (12 derniers mois) et enchères de haut de page, pour une zone :
 * les mots demandés (variantes proches regroupées par Google) et les idées voisines. Lecture
 * seule : rien n'est créé ni dépensé. Exige l'accès « de base » à l'API (refusé en accès d'essai).
 */
export async function volumesGoogle(jeton: string, client: string, o: { mots: string[]; lieux: string[]; langue: string; idees?: number }): Promise<{ demandes: VolumeMot[]; idees: VolumeMot[] }> {
  const commun = { language: o.langue, geoTargetConstants: o.lieux, keywordPlanNetwork: "GOOGLE_SEARCH" };
  const h = await appel<{ results?: { text: string; closeVariants?: string[]; keywordMetrics?: MetriquesG }[] }>(jeton, `customers/${client}:generateKeywordHistoricalMetrics`, { ...commun, keywords: o.mots });
  const demandes = (h.results ?? []).map((x) => versVolume(x.text, x.keywordMetrics, x.closeVariants ?? []));
  // Google regroupe accents et pluriels (même volume) : une idée qui n'en diffère que par là est déjà comptée.
  const cle = (m: string) => norm(m).replace(/\b(\w+?)s\b/g, "$1");
  const vus = new Set(demandes.flatMap((d) => [d.mot, ...d.variantes].map(cle)));
  const i = await appel<{ results?: { text: string; keywordIdeaMetrics?: MetriquesG }[] }>(jeton, `customers/${client}:generateKeywordIdeas`, { ...commun, keywordSeed: { keywords: o.mots.slice(0, 20) }, pageSize: 100 });
  const idees = (i.results ?? []).filter((x) => { const k = cle(x.text); if (vus.has(k)) return false; vus.add(k); return true; }).map((x) => versVolume(x.text, x.keywordIdeaMetrics))
    .filter((x) => x.recherches_mois > 0).sort((a, b) => b.recherches_mois - a.recherches_mois).slice(0, o.idees ?? 15);
  return { demandes, idees };
}
