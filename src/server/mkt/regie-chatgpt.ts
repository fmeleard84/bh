/**
 * API publicitaire d'OpenAI (ChatGPT Ads, bêta, https://api.ads.openai.com/v1). Une clé par compte
 * publicitaire (créée dans Ads Manager), rangée chiffrée sur la connexion de la direction : chaque
 * marque a son compte, son logo, sa clé. Campagne au clic, plafonnée à vie au montant approuvé,
 * pays ciblés, groupe d'annonces avec ses sujets de conversation (context_hints) et une enchère
 * fixe, annonces « chat_card » ; tout est créé en pause, puis activé. Statistiques quotidiennes.
 * Adresse réglable (OPENAI_ADS_API_URL) pour les essais. Références : developers.openai.com/ads.
 */
import { ErreurRegie, type JourStat } from "./regie-commun";

const API = () => process.env.OPENAI_ADS_API_URL ?? "https://api.ads.openai.com/v1";
/** Enchère maximale par clic (€) : prudente par défaut, réglable. */
export const CPC_MAX_EUR = () => Number(process.env.OPENAI_ADS_CPC_MAX_EUR ?? 4);

async function appel<T = Record<string, unknown>>(cle: string, chemin: string, o: { corps?: unknown; methode?: string } = {}): Promise<T> {
  const r = await fetch(`${API()}${chemin}`, {
    method: o.methode ?? (o.corps !== undefined ? "POST" : "GET"),
    headers: { authorization: `Bearer ${cle}`, accept: "application/json", ...(o.corps !== undefined ? { "content-type": "application/json" } : {}) },
    body: o.corps !== undefined ? JSON.stringify(o.corps) : undefined, signal: AbortSignal.timeout(30_000),
  });
  const texte = await r.text();
  let d: unknown = {};
  try { d = texte ? JSON.parse(texte) : {}; } catch { d = { error: { message: texte.slice(0, 300) } }; }
  if (!r.ok) {
    const e = (d as { error?: { message?: string; code?: string; param?: string } }).error;
    throw new ErreurRegie(r.status, `ChatGPT Ads ${r.status} sur ${chemin.split("?")[0]} : ${e?.message ?? "erreur"}${e?.param ? ` (${e.param})` : ""}`, e?.code);
  }
  return d as T;
}

export interface CompteChatgpt { id: string; nom: string; devise: string; statut: string; organisation: null; revue: string | null; fuseau: string }

/** Compte publicitaire de la clé (vérifie la clé, en lecture seule). */
export async function compteChatgpt(cle: string): Promise<CompteChatgpt> {
  const a = await appel<{ id: string; name: string; status: string; currency_code: string; timezone?: string; review?: { status?: string } }>(cle, "/ad_account");
  return { id: a.id, nom: a.name, devise: a.currency_code, statut: a.status === "active" ? "ACTIVE" : a.status, organisation: null, revue: a.review?.status ?? null, fuseau: a.timezone ?? "UTC" };
}

/** Pays ciblables (ChatGPT Ads ne cible que des pays) : zones BH → codes ISO. */
const PAYS: Record<string, string[]> = { "France": ["FR"], "La Réunion": ["RE"], "Antilles-Guyane": ["GP", "MQ", "GF"] };
export function traduireZones(zones: string[]): { pays: string[]; introuvables: string[] } {
  const pays: string[] = [], introuvables: string[] = [];
  for (const z of zones) if (PAYS[z]) pays.push(...PAYS[z]); else introuvables.push(`zone « ${z} » (ChatGPT Ads ne cible que des pays : choisir « France »)`);
  if (!zones.length) introuvables.push("aucune zone");
  return { pays: [...new Set(pays)], introuvables };
}

const micros = (centimes: number) => centimes * 10_000;

export interface ObjetsChatgpt { campagne?: string; groupe?: string; image?: string | null; annonces?: string[] }

/**
 * Crée campagne, groupe et annonces EN PAUSE, chaque objet enregistré aussitôt (`garder`) : une
 * reprise ne recrée rien. Le plafond à vie de la campagne est le montant approuvé : OpenAI ne
 * dépensera pas plus, même si BH tombait en panne.
 */
export async function creerCampagneChatgpt(cle: string, o: {
  nom: string; totalCentimes: number; pays: string[]; sujets: string[]; cpcMaxCentimes: number; utmCampagne: string;
  annonces: { titre: string; texte: string; url: string }[]; visuel: string | null;
}, fait: ObjetsChatgpt, garder: (f: ObjetsChatgpt) => Promise<void>): Promise<ObjetsChatgpt> {
  const f: ObjetsChatgpt = { annonces: [], ...fait };
  if (!f.campagne) {
    f.campagne = (await appel<{ id: string }>(cle, "/campaigns", { corps: {
      name: o.nom, status: "paused", bidding_type: "clicks",
      budget: { lifetime_spend_limit_micros: micros(o.totalCentimes) },
      targeting: { locations: { countries: o.pays } },
      landing_page_configuration: { query_string_template: `utm_source=chatgpt&utm_medium=paid&utm_campaign=${o.utmCampagne}` },
    } })).id;
    await garder(f);
  }
  if (!f.groupe) {
    f.groupe = (await appel<{ id: string }>(cle, "/ad_groups", { corps: {
      campaign_id: f.campagne, name: `${o.nom} — sujets`, status: "paused", context_hints: o.sujets,
      bidding_config: { billing_event_type: "click", strategy: "fixed_bid", max_bid_micros: micros(o.cpcMaxCentimes) },
    } })).id;
    await garder(f);
  }
  if (o.visuel && f.image === undefined) {
    f.image = await appel<{ file_id: string }>(cle, "/upload", { corps: { image_url: o.visuel } }).then((x) => x.file_id).catch(() => null);
    await garder(f);
  }
  for (let i = f.annonces!.length; i < o.annonces.length; i++) {
    const a = o.annonces[i];
    const ad = await appel<{ id: string }>(cle, "/ads", { corps: { ad_group_id: f.groupe, name: `${o.nom} — annonce ${i + 1}`, status: "paused",
      creative: { type: "chat_card", title: a.titre, body: a.texte, target_url: a.url, ...(f.image ? { file_id: f.image } : {}) } } });
    f.annonces!.push(ad.id);
    await garder(f);
  }
  return f;
}

/** Activation : annonces, groupe, puis campagne (la diffusion commence quand la revue les accepte). */
export async function activerChatgpt(cle: string, f: ObjetsChatgpt) {
  for (const a of f.annonces ?? []) await appel(cle, `/ads/${a}/activate`, { corps: {} });
  await appel(cle, `/ad_groups/${f.groupe}/activate`, { corps: {} });
  await appel(cle, `/campaigns/${f.campagne}/activate`, { corps: {} });
}
export const pauseChatgpt = (cle: string, campagne: string) => appel(cle, `/campaigns/${campagne}/pause`, { corps: {} });
/** Archivage (OpenAI ne supprime pas : l'archive est définitive et ne diffuse plus jamais). */
export const archiverChatgpt = (cle: string, campagne: string) => appel(cle, `/campaigns/${campagne}/archive`, { corps: {} });
export const lireGroupeChatgpt = (cle: string, groupe: string) => appel<{ id: string; status: string; context_hints?: string[] }>(cle, `/ad_groups/${groupe}`);
export const lireAnnonceChatgpt = (cle: string, annonce: string) => appel<{ id: string; status: string; review?: { status?: string } }>(cle, `/ads/${annonce}`);
export const lireCampagneChatgpt = (cle: string, campagne: string) => appel<{ id: string; status: string; budget?: { lifetime_spend_limit_micros?: number }; targeting?: { locations?: { countries?: string[] } } }>(cle, `/campaigns/${campagne}`);

/** Statistiques quotidiennes depuis le début (dépense en unités de la devise du compte). */
export async function statistiquesChatgpt(cle: string, campagne: string, debut: Date): Promise<JourStat[]> {
  const j = (d: Date) => d.toISOString().slice(0, 10);
  const q = new URLSearchParams();
  q.set("aggregation_level", "campaign");
  q.set("time_granularity", "daily");
  q.append("time_ranges[]", JSON.stringify({ type: "date_range", since: j(debut), until: j(new Date()), timezone: "UTC" }));
  for (const c of ["readable_time", "impressions", "clicks", "spend", "conversions"]) q.append("fields[]", c);
  const lignes: JourStat[] = [];
  let suite: string | undefined;
  do {
    if (suite) q.set("after", suite);
    const r = await appel<{ data?: { readable_time?: string; start_time?: string | number; impressions?: number | null; clicks?: number | null; spend?: number | string | null; conversions?: number | null }[]; has_more?: boolean; last_id?: string }>(
      cle, `/campaigns/${campagne}/insights?${q.toString()}`);
    for (const x of r.data ?? []) {
      const date = x.readable_time ? String(x.readable_time).slice(0, 10)
        : new Date(typeof x.start_time === "number" ? x.start_time * 1000 : String(x.start_time)).toISOString().slice(0, 10);
      lignes.push({ date, impressions: x.impressions ?? 0, clics: x.clicks ?? 0, depense_cents: Math.round(Number(x.spend ?? 0) * 100), leads: Math.round(x.conversions ?? 0) });
    }
    suite = r.has_more ? r.last_id : undefined;
  } while (suite);
  return lignes.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Limite du compte sur un mois (fenêtre de dépense « BH AAAA-MM »), créée ou mise à jour. Réservé
 * par OpenAI aux comptes payés sur facture : ailleurs, l'appel est refusé et BH applique seul.
 */
export async function plafondMoisChatgpt(cle: string, mois: string, centimes: number): Promise<void> {
  const [a, m] = mois.split("-").map(Number);
  const fin = `${m === 12 ? a + 1 : a}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`;
  const nom = `BH ${mois}`;
  const l = await appel<{ data?: { id: string; name?: string }[] }>(cle, "/ad_account/spend_limit_windows");
  const w = (l.data ?? []).find((x) => x.name === nom);
  const corps = { name: nom, start_date: `${mois}-01`, end_date: fin, amount_micros: micros(centimes) };
  await appel(cle, w ? `/ad_account/spend_limit_windows/${w.id}` : "/ad_account/spend_limit_windows", { corps });
}
