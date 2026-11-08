import { randomBytes } from "node:crypto";
import { ErreurRegie as ErreurLinkedin, type Jetons, type JourStat } from "./regie-commun";

/**
 * LinkedIn Marketing API (versionnée, rest.li 2.0) : ce dont la direction marketing a besoin et rien
 * de plus. OAuth 3 temps (jeton 60 jours, renouvellement 365 jours), comptes publicitaires,
 * traduction du ciblage en URN, groupe de campagnes plafonné, campagne, création (publication
 * « sombre » de la page), activation, pause, statistiques quotidiennes.
 * Références : learn.microsoft.com/linkedin/marketing (version 202610).
 * Les adresses sont réglables (LINKEDIN_API_URL, LINKEDIN_OAUTH_URL) : les essais tournent contre
 * un faux LinkedIn local, jamais contre le vrai.
 */

const API = () => process.env.LINKEDIN_API_URL ?? "https://api.linkedin.com";
const OAUTH = () => process.env.LINKEDIN_OAUTH_URL ?? "https://www.linkedin.com";
const VERSION = () => process.env.LINKEDIN_VERSION ?? "202610";
export const SCOPES = () => process.env.LINKEDIN_SCOPES ?? "r_ads rw_ads r_ads_reporting w_organization_social";
export const redirection = () => process.env.LINKEDIN_REDIRECT_URI ?? "https://bh.vaya.rip/api/mkt/linkedin/retour";
export const linkedinConfigure = () => Boolean(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET);

export { ErreurRegie as ErreurLinkedin } from "./regie-commun";

// ─── OAuth ────────────────────────────────────────────────────────────────

export function urlAutorisation(etat: string): string {
  const u = new URL("/oauth/v2/authorization", OAUTH());
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", process.env.LINKEDIN_CLIENT_ID ?? "");
  u.searchParams.set("redirect_uri", redirection());
  u.searchParams.set("state", etat);
  u.searchParams.set("scope", SCOPES());
  return u.toString();
}
export const nouvelEtat = () => randomBytes(24).toString("base64url");


async function demanderJetons(params: Record<string, string>): Promise<Jetons> {
  const r = await fetch(new URL("/oauth/v2/accessToken", OAUTH()), {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: process.env.LINKEDIN_CLIENT_ID ?? "", client_secret: process.env.LINKEDIN_CLIENT_SECRET ?? "" }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = await r.json().catch(() => ({})) as Jetons & { error?: string; error_description?: string };
  if (!r.ok || !j.access_token) throw new ErreurLinkedin(r.status, j.error_description ?? `échange de jeton refusé (${r.status})`, j.error);
  return j;
}
export const echangerCode = (code: string) => demanderJetons({ grant_type: "authorization_code", code, redirect_uri: redirection() });
export const renouveler = (refresh: string) => demanderJetons({ grant_type: "refresh_token", refresh_token: refresh });

// ─── Appels à l'API ───────────────────────────────────────────────────────

export const enc = (urn: string) => encodeURIComponent(urn);
const idDe = (urn: string) => urn.split(":").pop()!;

export async function appel<T = Record<string, unknown>>(jeton: string, chemin: string, o: { methode?: string; corps?: unknown; restli?: string } = {}):
  Promise<{ donnees: T; id: string | null; statut: number }> {
  const r = await fetch(`${API()}/rest${chemin}`, {
    method: o.methode ?? (o.corps ? "POST" : "GET"),
    headers: {
      authorization: `Bearer ${jeton}`, "linkedin-version": VERSION(), "x-restli-protocol-version": "2.0.0",
      ...(o.corps ? { "content-type": "application/json" } : {}), ...(o.restli ? { "x-restli-method": o.restli } : {}),
    },
    body: o.corps ? JSON.stringify(o.corps) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const texte = await r.text();
  let donnees: unknown = {};
  try { donnees = texte ? JSON.parse(texte) : {}; } catch { donnees = { message: texte.slice(0, 300) }; }
  if (!r.ok) {
    const d = donnees as { message?: string; code?: string; serviceErrorCode?: number; errorDetails?: unknown };
    const detail = d.errorDetails ? ` ${JSON.stringify(d.errorDetails).slice(0, 400)}` : "";
    throw new ErreurLinkedin(r.status, `LinkedIn ${r.status} sur ${chemin.split("?")[0]} : ${d.message ?? "erreur"}${detail}`, d.code);
  }
  return { donnees: donnees as T, id: r.headers.get("x-restli-id"), statut: r.status };
}

// ─── Comptes publicitaires ────────────────────────────────────────────────

export interface CompteLinkedin { id: string; nom: string; devise: string; organisation: string | null; statut: string; role: string; page?: string | null }

/**
 * Noms des pages entreprise (pour reconnaître le bon compte quand plusieurs portent le même nom).
 * LinkedIn ne les donne qu'avec la permission rw_organization_admin : sans elle, rien (l'écran
 * affiche alors un lien vers la page).
 */
export async function nomsPages(jeton: string, ids: string[]): Promise<Record<string, string>> {
  if (!ids.length) return {};
  try {
    const { donnees } = await appel<{ results?: Record<string, { localizedName?: string }> }>(jeton, `/organizationsLookup?ids=List(${ids.join(",")})`);
    return Object.fromEntries(Object.entries(donnees.results ?? {}).filter(([, o]) => o.localizedName).map(([id, o]) => [id, o.localizedName!]));
  } catch { return {}; }
}

/** Comptes publicitaires où le membre connecté a un rôle qui permet de gérer des campagnes. */
export async function comptes(jeton: string): Promise<CompteLinkedin[]> {
  const { donnees } = await appel<{ elements: { account: string; role: string }[] }>(jeton, "/adAccountUsers?q=authenticatedUser");
  const gerables = (donnees.elements ?? []).filter((e) => ["ACCOUNT_BILLING_ADMIN", "ACCOUNT_MANAGER", "CAMPAIGN_MANAGER", "CREATIVE_MANAGER"].includes(e.role));
  const out: CompteLinkedin[] = [];
  for (const e of gerables) {
    const id = idDe(e.account);
    const { donnees: a } = await appel<{ name: string; currency: string; reference?: string; status: string; type?: string; test?: boolean }>(jeton, `/adAccounts/${id}`);
    out.push({ id, nom: a.name, devise: a.currency, organisation: a.reference?.startsWith("urn:li:organization:") ? a.reference : null, statut: a.status, role: e.role });
  }
  const noms = await nomsPages(jeton, [...new Set(out.flatMap((c) => (c.organisation ? [idDe(c.organisation)] : [])))]);
  return out.map((c) => ({ ...c, page: c.organisation ? noms[idDe(c.organisation)] ?? null : null }));
}

// ─── Ciblage : facettes BH → URN LinkedIn ────────────────────────────────

const FONCTIONS: Record<string, string> = {
  "Marketing": "Marketing", "Commercial": "Sales", "Informatique": "Information Technology", "Communication": "Media and Communication",
  "Achats": "Purchasing", "Finance": "Finance", "Ressources humaines": "Human Resources", "Opérations": "Operations", "Produit": "Product Management",
};
const SENIORITES: Record<string, string[]> = {
  "Directeur": ["Director"], "Vice-président": ["VP"], "Cadre dirigeant": ["CXO", "Owner", "Partner"], "Responsable": ["Manager"],
  "Senior": ["Senior"], "Confirmé": ["Senior"], "Débutant": ["Entry"],
};
/** « Direction générale » n'est pas une fonction chez LinkedIn : ce sont les séniorités de dirigeant. */
const DIRECTION_GENERALE = ["CXO", "Owner"];
const SECTEURS: Record<string, string[]> = {
  "Assurance": ["Insurance"], "Mutuelles et prévoyance": ["Insurance"], "Banque": ["Banking"], "Commerce de détail": ["Retail"],
  "E-commerce": ["Online and Mail Order Retail"], "Industrie": ["Manufacturing"], "Logiciels et SaaS": ["Software Development"],
  "Services aux entreprises": ["Business Consulting and Services"], "Santé": ["Hospitals and Health Care"], "Énergie": ["Utilities"],
  "Vins et spiritueux": ["Wineries"], "Enseignement supérieur": ["Higher Education"],
  "Transport et logistique": ["Transportation, Logistics, Supply Chain and Storage"],
  "Fret et transit": ["Freight and Package Transportation"], "Immobilier": ["Real Estate"],
  "Agences marketing et communication": ["Advertising Services"],
};
const ZONES: Record<string, string[]> = { "Antilles-Guyane": ["Guadeloupe", "Martinique", "Guyane"] };
/** Valeurs de ciblage reconnues d'office (d'autres valeurs sont cherchées telles quelles dans les référentiels LinkedIn). */
export const VOCABULAIRE_LINKEDIN = () => ({ fonctions: [...Object.keys(FONCTIONS), "Direction générale"], seniorites: Object.keys(SENIORITES), secteurs: Object.keys(SECTEURS), tailles: Object.keys(TAILLES) });
const TAILLES: Record<string, string> = {
  "1-10": "(2,10)", "11-50": "(11,50)", "51-200": "(51,200)", "201-500": "(201,500)", "501-1000": "(501,1000)",
  "1001-5000": "(1001,5000)", "5001-10000": "(5001,10000)", "10001+": "(10001,",
};

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();
type Entite = { urn: string; name: string };

async function facette(jeton: string, f: string): Promise<Entite[]> {
  const { donnees } = await appel<{ elements: Entite[] }>(jeton, `/adTargetingEntities?q=adTargetingFacet&queryVersion=QUERY_USES_URNS&facet=${enc(`urn:li:adTargetingFacet:${f}`)}&locale=(language:en,country:US)`);
  return donnees.elements ?? [];
}
async function chercher(jeton: string, f: string, texte: string, langue: "en" | "fr"): Promise<Entite | null> {
  const loc = langue === "fr" ? "(language:fr,country:FR)" : "(language:en,country:US)";
  const { donnees } = await appel<{ elements: Entite[] }>(jeton, `/adTargetingEntities?q=typeahead&queryVersion=QUERY_USES_URNS&facet=${enc(`urn:li:adTargetingFacet:${f}`)}&query=${encodeURIComponent(texte)}&locale=${loc}`);
  const els = donnees.elements ?? [];
  const n = norm(texte);
  return els.find((e) => norm(e.name) === n) ?? els.find((e) => norm(e.name).startsWith(n)) ?? null;
}

export interface CiblageRegie { criteres: Record<string, unknown>; libelles: Record<string, string[]>; introuvables: string[] }

/**
 * Traduit le ciblage d'un plan (facettes BH) en critères LinkedIn. Chaque valeur est retrouvée sur
 * LinkedIn même (référentiels de la plateforme) : rien n'est deviné ; une valeur introuvable bloque
 * la création et est nommée.
 */
export async function traduireCiblage(jeton: string, c: { fonctions?: string[]; seniorites?: string[]; secteurs?: string[]; tailles?: string[]; zones?: string[] }): Promise<CiblageRegie> {
  const introuvables: string[] = [];
  const libelles: Record<string, string[]> = {};
  const garder = (k: string, e: Entite) => { (libelles[k] ??= []).includes(e.name) || libelles[k].push(e.name); };
  const et: Record<string, string[]>[] = [];

  // Zones (obligatoires) : lieux LinkedIn, noms français.
  const lieux: string[] = [];
  for (const z of c.zones ?? []) for (const q of ZONES[z] ?? [z]) {
    const e = await chercher(jeton, "locations", q, "fr");
    if (e) { lieux.push(e.urn); garder("zones", e); } else introuvables.push(`zone « ${q} »`);
  }
  if (lieux.length) et.push({ "urn:li:adTargetingFacet:locations": [...new Set(lieux)] });
  et.push({ "urn:li:adTargetingFacet:interfaceLocales": ["urn:li:locale:fr_FR"] });

  // Fonctions et séniorités de dirigeant : un même « ou » (Marketing OU dirigeant).
  const seniorites = (c.seniorites?.length || c.fonctions?.includes("Direction générale")) ? await facette(jeton, "seniorities") : [];
  const parNom = (liste: Entite[], nom: string) => liste.find((e) => norm(e.name) === norm(nom));
  const fonctionsUrn: string[] = [];
  const dirigeants: string[] = [];
  if (c.fonctions?.length) {
    const toutes = await facette(jeton, "jobFunctions");
    for (const f of c.fonctions) {
      if (f === "Direction générale") {
        for (const s of DIRECTION_GENERALE) { const e = parNom(seniorites, s); if (e) { dirigeants.push(e.urn); garder("fonctions", { urn: e.urn, name: `${e.name} (direction générale)` }); } else introuvables.push(`séniorité « ${s} »`); }
        continue;
      }
      const e = FONCTIONS[f] ? parNom(toutes, FONCTIONS[f]) : undefined;
      if (e) { fonctionsUrn.push(e.urn); garder("fonctions", e); } else introuvables.push(`fonction « ${f} »`);
    }
  }
  const ouFonctions: Record<string, string[]> = {};
  if (fonctionsUrn.length) ouFonctions["urn:li:adTargetingFacet:jobFunctions"] = fonctionsUrn;
  if (dirigeants.length) ouFonctions["urn:li:adTargetingFacet:seniorities"] = dirigeants;
  if (Object.keys(ouFonctions).length) et.push(ouFonctions);

  // Séniorités demandées en plus : elles ne s'appliquent qu'aux fonctions, pas aux dirigeants déjà inclus.
  if (c.seniorites?.length && !dirigeants.length) {
    const urns: string[] = [];
    for (const s of c.seniorites) for (const nom of SENIORITES[s] ?? []) { const e = parNom(seniorites, nom); if (e) { urns.push(e.urn); garder("seniorites", e); } else introuvables.push(`séniorité « ${s} »`); }
    if (urns.length) et.push({ "urn:li:adTargetingFacet:seniorities": [...new Set(urns)] });
  }

  if (c.secteurs?.length) {
    const urns: string[] = [];
    for (const s of c.secteurs) for (const q of SECTEURS[s] ?? [s]) { const e = await chercher(jeton, "industries", q, "en"); if (e) { urns.push(e.urn); garder("secteurs", e); } else introuvables.push(`secteur « ${s} »`); }
    if (urns.length) et.push({ "urn:li:adTargetingFacet:industries": [...new Set(urns)] });
  }
  if (c.tailles?.length) {
    const toutes = await facette(jeton, "staffCountRanges");
    const urns: string[] = [];
    for (const t of c.tailles) { const e = TAILLES[t] ? toutes.find((x) => x.urn.includes(TAILLES[t])) : undefined; if (e) { urns.push(e.urn); garder("tailles", e); } else introuvables.push(`taille « ${t} »`); }
    if (urns.length) et.push({ "urn:li:adTargetingFacet:staffCountRanges": urns });
  }
  return { criteres: { include: { and: et.map((or) => ({ or })) } }, libelles, introuvables };
}

// ─── Objets de campagne ───────────────────────────────────────────────────

const montant = (centimes: number, devise: string) => ({ amount: (centimes / 100).toFixed(2), currencyCode: devise });
export const urnCompte = (id: string) => `urn:li:sponsoredAccount:${id}`;

/** Groupe de campagnes en brouillon, plafonné au budget total approuvé : LinkedIn ne dépassera jamais ce montant. */
export async function creerGroupe(jeton: string, o: { compte: string; nom: string; debut: Date; fin: Date; totalCentimes: number; devise: string }): Promise<string> {
  const { id } = await appel(jeton, `/adAccounts/${o.compte}/adCampaignGroups`, { corps: {
    account: urnCompte(o.compte), name: o.nom.slice(0, 190), status: "DRAFT",
    runSchedule: { start: o.debut.getTime(), end: o.fin.getTime() }, totalBudget: montant(o.totalCentimes, o.devise),
  } });
  if (!id) throw new ErreurLinkedin(500, "LinkedIn n'a pas renvoyé l'identifiant du groupe de campagnes");
  return id.startsWith("urn:") ? idDe(id) : id;
}

export async function creerCampagne(jeton: string, o: { compte: string; groupe: string; nom: string; objectif: string; ciblage: Record<string, unknown>;
  quotidienCentimes: number; devise: string; debut: Date; fin: Date; organisation: string }): Promise<string> {
  const { id } = await appel(jeton, `/adAccounts/${o.compte}/adCampaigns`, { corps: {
    account: urnCompte(o.compte), campaignGroup: `urn:li:sponsoredCampaignGroup:${o.groupe}`, associatedEntity: o.organisation,
    name: o.nom.slice(0, 190), type: "SPONSORED_UPDATES", objectiveType: o.objectif, costType: "CPM",
    // Enchère automatique : LinkedIn maximise les clics (ou les leads) dans le budget du jour, sans enchère à fixer.
    optimizationTargetType: o.objectif === "LEAD_GENERATION" ? "MAX_LEAD" : "MAX_CLICK",
    dailyBudget: montant(o.quotidienCentimes, o.devise),
    runSchedule: { start: o.debut.getTime(), end: o.fin.getTime() }, locale: { country: "FR", language: "fr" },
    targetingCriteria: o.ciblage, offsiteDeliveryEnabled: false, audienceExpansionEnabled: false,
    politicalIntent: "NOT_POLITICAL", status: "DRAFT",
  } });
  if (!id) throw new ErreurLinkedin(500, "LinkedIn n'a pas renvoyé l'identifiant de la campagne");
  return id.startsWith("urn:") ? idDe(id) : id;
}

/** Téléverse une image (visuel de la Rédaction) au nom de la page ; renvoie l'URN de l'image. */
export async function televerserImage(jeton: string, organisation: string, url: string): Promise<string> {
  const img = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!img.ok) throw new ErreurLinkedin(img.status, `visuel inaccessible (${img.status})`);
  const octets = Buffer.from(await img.arrayBuffer());
  const { donnees } = await appel<{ value: { uploadUrl: string; image: string } }>(jeton, "/images?action=initializeUpload", { corps: { initializeUploadRequest: { owner: organisation } } });
  const r = await fetch(donnees.value.uploadUrl, { method: "PUT", headers: { authorization: `Bearer ${jeton}`, "content-type": img.headers.get("content-type") ?? "image/png" }, body: octets, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new ErreurLinkedin(r.status, `téléversement du visuel refusé (${r.status})`);
  return donnees.value.image;
}

/**
 * Création publicitaire : une publication « sombre » de la page (invisible sur la page, diffusée
 * seulement par la campagne), au format article : texte, titre, lien vers la page d'arrivée et
 * vignette quand un visuel existe. Créée en brouillon.
 */
export async function creerCreation(jeton: string, o: { compte: string; campagne: string; organisation: string; texte: string; titre: string; lien: string; vignette?: string | null; description?: string }): Promise<string> {
  // Action Rest.li : l'identifiant revient dans le corps (value.creative), parfois aussi en en-tête.
  const { id, donnees } = await appel<{ value?: { creative?: string } }>(jeton, `/adAccounts/${o.compte}/creatives?action=createInline`, { corps: { creative: {
    inlineContent: { post: {
      adContext: { dscAdAccount: urnCompte(o.compte), dscStatus: "ACTIVE" },
      author: o.organisation, commentary: o.texte.slice(0, 2900), visibility: "PUBLIC", lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false,
      content: { article: { source: o.lien, title: o.titre.slice(0, 200), ...(o.description ? { description: o.description.slice(0, 250) } : {}), ...(o.vignette ? { thumbnail: o.vignette } : {}) } },
    } },
    campaign: `urn:li:sponsoredCampaign:${o.campagne}`, intendedStatus: "DRAFT",
  } } });
  const brut = donnees.value?.creative ?? id ?? "";
  if (!brut) throw new ErreurLinkedin(500, `LinkedIn n'a pas renvoyé l'identifiant de la création (${JSON.stringify(donnees).slice(0, 200)})`);
  return brut.startsWith("urn:") ? idDe(brut) : brut;
}

const maj = (jeton: string, chemin: string, champs: Record<string, unknown>) =>
  appel(jeton, chemin, { corps: { patch: { $set: champs } }, restli: "PARTIAL_UPDATE" });
export const statutGroupe = (jeton: string, compte: string, groupe: string, status: string) => maj(jeton, `/adAccounts/${compte}/adCampaignGroups/${groupe}`, { status });
export const statutCampagne = (jeton: string, compte: string, campagne: string, status: string) => maj(jeton, `/adAccounts/${compte}/adCampaigns/${campagne}`, { status });
export const statutCreation = (jeton: string, compte: string, creation: string, intendedStatus: string) =>
  maj(jeton, `/adAccounts/${compte}/creatives/${enc(`urn:li:sponsoredCreative:${creation}`)}`, { intendedStatus });

/**
 * Suppression des objets d'un brouillon (essai à blanc, ou abandon avant activation). LinkedIn
 * n'accepte de supprimer que ce qui est encore en brouillon : rien d'actif n'est touché ici.
 */
export const supprimerCreation = (jeton: string, compte: string, creation: string) =>
  appel(jeton, `/adAccounts/${compte}/creatives/${enc(`urn:li:sponsoredCreative:${creation}`)}`, { methode: "DELETE", restli: "DELETE" });
export const supprimerCampagne = (jeton: string, compte: string, campagne: string) => appel(jeton, `/adAccounts/${compte}/adCampaigns/${campagne}`, { methode: "DELETE" });
export const supprimerGroupe = (jeton: string, compte: string, groupe: string) => appel(jeton, `/adAccounts/${compte}/adCampaignGroups/${groupe}`, { methode: "DELETE" });
export const supprimerPublication = (jeton: string, post: string) => appel(jeton, `/posts/${enc(post)}`, { methode: "DELETE" });
export async function lireCreation(jeton: string, compte: string, creation: string) {
  return (await appel<{ intendedStatus: string; content?: { reference?: string }; isServing?: boolean }>(jeton, `/adAccounts/${compte}/creatives/${enc(`urn:li:sponsoredCreative:${creation}`)}`)).donnees;
}
export async function lireGroupe(jeton: string, compte: string, groupe: string) {
  return (await appel<{ status: string; totalBudget?: { amount: string; currencyCode: string } }>(jeton, `/adAccounts/${compte}/adCampaignGroups/${groupe}`)).donnees;
}

export async function lireCampagne(jeton: string, compte: string, campagne: string) {
  return (await appel<{ status: string; servingStatuses?: string[]; name: string; runSchedule?: { start: number; end?: number };
    dailyBudget?: { amount: string; currencyCode: string }; politicalIntent?: string; targetingCriteria?: { include?: { and?: unknown[] } }; associatedEntity?: string }>(jeton, `/adAccounts/${compte}/adCampaigns/${campagne}`)).donnees;
}

export type { JourStat };

/** Statistiques quotidiennes d'une campagne depuis son début (dates UTC, dépense en devise du compte). */
export async function statistiques(jeton: string, campagne: string, debut: Date): Promise<JourStat[]> {
  const d = `(start:(year:${debut.getUTCFullYear()},month:${debut.getUTCMonth() + 1},day:${debut.getUTCDate()}))`;
  const champs = "dateRange,impressions,clicks,costInLocalCurrency,oneClickLeads,externalWebsiteConversions";
  const { donnees } = await appel<{ elements: { dateRange: { start: { year: number; month: number; day: number } }; impressions?: number; clicks?: number; costInLocalCurrency?: string; oneClickLeads?: number; externalWebsiteConversions?: number }[] }>(
    jeton, `/adAnalytics?q=analytics&pivot=CAMPAIGN&timeGranularity=DAILY&dateRange=${d}&campaigns=List(${enc(`urn:li:sponsoredCampaign:${campagne}`)})&fields=${champs}`);
  return (donnees.elements ?? []).map((e) => ({
    date: `${e.dateRange.start.year}-${String(e.dateRange.start.month).padStart(2, "0")}-${String(e.dateRange.start.day).padStart(2, "0")}`,
    impressions: e.impressions ?? 0, clics: e.clicks ?? 0, depense_cents: Math.round(Number(e.costInLocalCurrency ?? 0) * 100),
    leads: (e.oneClickLeads ?? 0) + (e.externalWebsiteConversions ?? 0),
  })).sort((a, b) => a.date.localeCompare(b.date));
}


// ─── Audience et prix (mesure avant campagne) ─────────────────────────────

/** Valeur Rest.li 2.0 d'un paramètre de requête (objets, listes, URN encodées). */
export function restli(v: unknown): string {
  const e = (s: string) => encodeURIComponent(s).replace(/[()',!*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  if (Array.isArray(v)) return `List(${v.map(restli).join(",")})`;
  if (v && typeof v === "object") return `(${Object.entries(v).map(([k, x]) => `${e(k)}:${restli(x)}`).join(",")})`;
  return e(String(v));
}

/** Membres LinkedIn correspondant au ciblage : total (0 sous 300, par discrétion) et actifs. */
export async function audienceLinkedin(jeton: string, criteres: Record<string, unknown>): Promise<{ total: number; actifs: number }> {
  const { donnees } = await appel<{ elements?: { total?: number; active?: number }[] }>(jeton, `/audienceCounts?q=targetingCriteriaV2&targetingCriteria=${restli(criteres)}`);
  const x = donnees.elements?.[0] ?? {};
  return { total: Number(x.total ?? 0), actifs: Number(x.active ?? 0) };
}

export interface PrixLinkedin { suggere: number; min: number; max: number; plancher: number | null; devise: string }
type Montant = { amount?: string; currencyCode?: string };

/** Enchère suggérée par LinkedIn pour ce ciblage (au clic ou aux mille affichages), pour un budget quotidien. */
export async function prixLinkedin(jeton: string, o: { compte: string; criteres: Record<string, unknown>; objectif: string; enchere: "CPC" | "CPM"; quotidienCentimes: number; devise: string }): Promise<PrixLinkedin | null> {
  const q = [
    `account=${restli(urnCompte(o.compte))}`, `bidType=${o.enchere}`, "campaignType=SPONSORED_UPDATES", "matchType=EXACT", "q=criteriaV2",
    `objectiveType=${o.objectif}`, `optimizationTargetType=${o.enchere === "CPC" ? "NONE" : o.objectif === "LEAD_GENERATION" ? "MAX_LEAD" : "MAX_CLICK"}`,
    `currency=${o.devise}`, `targetingCriteria=${restli(o.criteres)}`, `dailyBudget=(amount:${(o.quotidienCentimes / 100).toFixed(2)},currencyCode:${o.devise})`,
  ].join("&");
  const { donnees } = await appel<{ elements?: { suggestedBid?: { default?: Montant; min?: Montant; max?: Montant }; bidLimits?: { min?: Montant } }[] }>(jeton, `/adBudgetPricing?${q}`);
  const x = donnees.elements?.[0];
  if (!x?.suggestedBid?.default?.amount) return null;
  const n = (m?: Montant) => (m?.amount != null ? Number(m.amount) : null);
  return { suggere: n(x.suggestedBid.default)!, min: n(x.suggestedBid.min) ?? n(x.suggestedBid.default)!, max: n(x.suggestedBid.max) ?? n(x.suggestedBid.default)!, plancher: n(x.bidLimits?.min), devise: x.suggestedBid.default.currencyCode ?? o.devise };
}
