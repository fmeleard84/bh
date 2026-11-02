import type postgres from "postgres";
import { randomBytes } from "node:crypto";
import { chiffrer, dechiffrer } from "./coffre";

/**
 * LinkedIn Marketing API (versionnée, rest.li 2.0) : ce dont la direction marketing a besoin et rien
 * de plus. OAuth 3 temps (jeton 60 jours, renouvellement 365 jours), comptes publicitaires,
 * traduction du ciblage en URN, groupe de campagnes plafonné, campagne, création (publication
 * « sombre » de la page), activation, pause, statistiques quotidiennes.
 * Références : learn.microsoft.com/linkedin/marketing (version 202610).
 * Les adresses sont réglables (LINKEDIN_API_URL, LINKEDIN_OAUTH_URL) : les essais tournent contre
 * un faux LinkedIn local, jamais contre le vrai.
 */
type Sql = postgres.Sql | postgres.TransactionSql;

const API = () => process.env.LINKEDIN_API_URL ?? "https://api.linkedin.com";
const OAUTH = () => process.env.LINKEDIN_OAUTH_URL ?? "https://www.linkedin.com";
const VERSION = () => process.env.LINKEDIN_VERSION ?? "202610";
export const SCOPES = () => process.env.LINKEDIN_SCOPES ?? "r_ads rw_ads r_ads_reporting w_organization_social";
export const redirection = () => process.env.LINKEDIN_REDIRECT_URI ?? "https://bh.vaya.rip/api/mkt/linkedin/retour";
export const linkedinConfigure = () => Boolean(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET);

export class ErreurLinkedin extends Error {
  constructor(public statut: number, message: string, public code?: string) { super(message); }
  /** Jeton refusé : il faut reconnecter le compte. */
  get jetonInvalide() { return this.statut === 401 || /invalid_grant|expired|revoked/i.test(`${this.code} ${this.message}`); }
}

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

export interface Jetons { access_token: string; expires_in: number; refresh_token?: string; refresh_token_expires_in?: number; scope?: string }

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

// ─── Jeton d'une connexion : déchiffré, renouvelé avant expiration ───────

/** Enregistre de nouveaux jetons (chiffrés) sur une connexion. */
export async function garderJetons(sql: Sql, connexionId: string, j: Jetons, anciens?: { refresh_token?: string; renouvellement_expire_le?: Date | null }) {
  const refresh = j.refresh_token ?? anciens?.refresh_token;
  const finRenouvellement = j.refresh_token_expires_in ? new Date(Date.now() + j.refresh_token_expires_in * 1000) : anciens?.renouvellement_expire_le ?? null;
  await sql`update mkt.connexions set jetons_chiffres = ${chiffrer(JSON.stringify({ access_token: j.access_token, refresh_token: refresh }))},
              jeton_expire_le = ${new Date(Date.now() + j.expires_in * 1000)}, renouvellement_expire_le = ${finRenouvellement},
              derniere_erreur = null, maj_le = now() where id = ${connexionId}`;
}

/**
 * Jeton d'accès valable de la connexion. Renouvelé quand il expire dans moins de 7 jours ; si
 * LinkedIn refuse le renouvellement, la connexion passe « à reconnecter » (le propriétaire est
 * prévenu sur la page Campagnes) et l'erreur remonte.
 */
export async function jetonValide(sql: Sql, connexionId: string): Promise<string> {
  const [c] = await sql`select jetons_chiffres, jeton_expire_le, renouvellement_expire_le, statut from mkt.connexions where id = ${connexionId}`;
  if (!c?.jetons_chiffres) throw new ErreurLinkedin(401, "compte LinkedIn non connecté");
  if (c.statut === "a_reconnecter" || c.statut === "revoquee") throw new ErreurLinkedin(401, "compte LinkedIn à reconnecter");
  const j = JSON.parse(dechiffrer(c.jetons_chiffres)) as { access_token: string; refresh_token?: string };
  const restant = new Date(c.jeton_expire_le).getTime() - Date.now();
  if (restant > 7 * 86400_000) return j.access_token;
  if (!j.refresh_token) {
    if (restant > 0) return j.access_token;
    await marquerAReconnecter(sql, connexionId, "jeton expiré, sans renouvellement possible");
    throw new ErreurLinkedin(401, "jeton LinkedIn expiré");
  }
  try {
    const n = await renouveler(j.refresh_token);
    await garderJetons(sql, connexionId, n, { refresh_token: j.refresh_token, renouvellement_expire_le: c.renouvellement_expire_le });
    return n.access_token;
  } catch (e) {
    if (e instanceof ErreurLinkedin && (e.statut === 400 || e.jetonInvalide)) await marquerAReconnecter(sql, connexionId, e.message);
    throw e;
  }
}

export async function marquerAReconnecter(sql: Sql, connexionId: string, motif: string) {
  await sql`update mkt.connexions set statut = 'a_reconnecter', derniere_erreur = ${motif}, maj_le = now() where id = ${connexionId} and statut <> 'revoquee'`;
}

// ─── Comptes publicitaires ────────────────────────────────────────────────

export interface CompteLinkedin { id: string; nom: string; devise: string; organisation: string | null; statut: string; role: string }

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
  return out;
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
  "Transport et logistique": ["Transportation, Logistics, Supply Chain and Storage"], "Immobilier": ["Real Estate"],
  "Agences marketing et communication": ["Advertising Services"],
};
const ZONES: Record<string, string[]> = { "Antilles-Guyane": ["Guadeloupe", "Martinique", "Guyane"] };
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
  const { id } = await appel(jeton, `/adAccounts/${o.compte}/creatives?action=createInline`, { corps: { creative: {
    inlineContent: { post: {
      adContext: { dscAdAccount: urnCompte(o.compte), dscStatus: "ACTIVE" },
      author: o.organisation, commentary: o.texte.slice(0, 2900), visibility: "PUBLIC", lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false,
      content: { article: { source: o.lien, title: o.titre.slice(0, 200), ...(o.description ? { description: o.description.slice(0, 250) } : {}), ...(o.vignette ? { thumbnail: o.vignette } : {}) } },
    } },
    campaign: `urn:li:sponsoredCampaign:${o.campagne}`, intendedStatus: "DRAFT",
  } } });
  const brut = id ?? "";
  if (!brut) throw new ErreurLinkedin(500, "LinkedIn n'a pas renvoyé l'identifiant de la création");
  return brut.startsWith("urn:") ? idDe(brut) : brut;
}

const maj = (jeton: string, chemin: string, champs: Record<string, unknown>) =>
  appel(jeton, chemin, { corps: { patch: { $set: champs } }, restli: "PARTIAL_UPDATE" });
export const statutGroupe = (jeton: string, compte: string, groupe: string, status: string) => maj(jeton, `/adAccounts/${compte}/adCampaignGroups/${groupe}`, { status });
export const statutCampagne = (jeton: string, compte: string, campagne: string, status: string) => maj(jeton, `/adAccounts/${compte}/adCampaigns/${campagne}`, { status });
export const statutCreation = (jeton: string, compte: string, creation: string, intendedStatus: string) =>
  maj(jeton, `/adAccounts/${compte}/creatives/${enc(`urn:li:sponsoredCreative:${creation}`)}`, { intendedStatus });

export async function lireCampagne(jeton: string, compte: string, campagne: string) {
  return (await appel<{ status: string; servingStatuses?: string[]; name: string; runSchedule?: { start: number; end?: number } }>(jeton, `/adAccounts/${compte}/adCampaigns/${campagne}`)).donnees;
}

export interface JourStat { date: string; impressions: number; clics: number; depense_cents: number; leads: number }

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
