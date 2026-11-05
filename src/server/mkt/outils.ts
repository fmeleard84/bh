import { promises as dns } from "node:dns";
import { isIP } from "node:net";
import { lire, rechercher } from "../sources/web";
import { chercher } from "../sources/recherche-entreprises";
import { lireSite, volume } from "../conseiller";
import { libelle } from "../naf";
import { ErreurDefinitive } from "./orchestrateur";
import type { DefOutil } from "./llm";
import { mesurerVolumes, texteMesure } from "./volumes-recherche";
import { mesurerAudienceLinkedin, texteMesureLinkedin } from "./audiences-linkedin";
import { VOCABULAIRE_LINKEDIN } from "./regie-linkedin";
import { sysSql } from "../db";

/**
 * Outils réels des agents (Tool Registry). Chaque outil déclare son schéma ; le runtime
 * vérifie à chaque appel qu'il est accordé (version d'agent ∩ mission) avant de l'exécuter.
 * Les pages lues deviennent des sources (seules citables) ; les résultats de recherche ne
 * sont que des pistes à lire.
 */
export interface PageSource { url: string; titre?: string; texte: string }
/** Mesure de marché rendue par un outil : gardée par mission (preuve vérifiée par les contrôles). */
export interface MesureOutil { type: "volumes_google" | "audience_linkedin" | "comptage_entreprises"; statut: string; entree: Record<string, unknown>; resultat: unknown }
export interface ResultatOutil { texte: string; sources?: PageSource[]; mesure?: MesureOutil }
/** Contexte d'exécution : la direction et la mission qui appellent l'outil. */
export interface ContexteOutil { departementId?: string; missionId?: string }
export interface Outil {
  nom: string;
  description: string;
  parametres: object;
  executer(args: Record<string, unknown>, ctx?: ContexteOutil): Promise<ResultatOutil>;
}

/** Au-delà, une liste de départements vaut toute la France (l'API refuse les listes trop longues). */
const DEPARTEMENTS_LISTE_MAX = 30;

const S = { type: "string" };
const obj = (props: Record<string, object>, requis = Object.keys(props)) => ({ type: "object", additionalProperties: false, required: requis, properties: props });

// ─── Sécurité des adresses : jamais d'adresse interne (SSRF) ───────────────
function ipPrivee(ip: string): boolean {
  if (ip.includes(":")) return ip === "::1" || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || ip.startsWith("::ffff:") && ipPrivee(ip.slice(7));
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export async function urlSure(brute: string): Promise<string> {
  const u = new URL(/^https?:\/\//i.test(brute.trim()) ? brute.trim() : `https://${brute.trim()}`);
  if (!["http:", "https:"].includes(u.protocol)) throw new ErreurDefinitive(`protocole refusé : ${u.protocol}`);
  const hote = u.hostname.toLowerCase();
  if (hote === "localhost" || hote.endsWith(".local") || hote.endsWith(".internal") || !hote.includes(".")) throw new Error(`adresse refusée : ${hote}`);
  const ips = isIP(hote) ? [hote] : (await dns.lookup(hote, { all: true }).catch(() => [])).map((x) => x.address);
  if (!ips.length) throw new Error(`domaine introuvable : ${hote}`);
  if (ips.some(ipPrivee)) throw new Error(`adresse interne refusée : ${hote}`);
  return u.toString();
}

const encadrer = (p: PageSource, max: number) => `<source url="${p.url}">\n${p.texte.replace(/\s+/g, " ").slice(0, max)}\n</source>`;

// ─── Outils ────────────────────────────────────────────────────────────────
const OUTILS: Outil[] = [
  {
    nom: "lire_site",
    description: "Lit la page d'accueil d'un site et jusqu'à 6 pages internes utiles (offre, tarifs, clients, secteurs, études). Chaque page lue devient une source citable.",
    parametres: obj({ url: S }),
    async executer(a) {
      const url = await urlSure(String(a.url));
      const pages = await lireSite(url);
      if (!pages.length) return { texte: `Site illisible : ${url}` };
      return { texte: pages.map((p) => encadrer(p, 2500)).join("\n\n"), sources: pages.map((p) => ({ url: p.url, texte: p.texte })) };
    },
  },
  {
    nom: "lire_page",
    description: "Lit une page web précise (texte rendu, JavaScript compris). Obligatoire avant de citer une page comme source.",
    parametres: obj({ url: S }),
    async executer(a) {
      const url = await urlSure(String(a.url));
      const p = await lire(url);
      if (!p) return { texte: `Page illisible : ${url}` };
      const titre = p.html.match(/<title[^>]*>([^<]{0,200})/i)?.[1]?.trim();
      return { texte: encadrer({ url: p.url, texte: p.texte }, 6000), sources: [{ url: p.url, titre, texte: p.texte.replace(/\s+/g, " ").slice(0, 20000) }] };
    },
  },
  {
    nom: "recherche_web",
    description: "Recherche sur le web. Renvoie titres, adresses et extraits : ce sont des pistes, pas des preuves. Lire la page (lire_page) avant de la citer.",
    parametres: obj({ requete: S }),
    async executer(a) {
      const r = (await rechercher(String(a.requete))).slice(0, 8);
      if (!r.length) return { texte: "Aucun résultat." };
      return { texte: `<resultats requete="${String(a.requete).replace(/"/g, "'")}">\n${r.map((x, i) => `${i + 1}. ${x.titre}\n   ${x.url}\n   ${x.extrait}`).join("\n")}\n</resultats>` };
    },
  },
  {
    nom: "entreprise_registre",
    description: "Cherche une entreprise française dans le registre officiel (SIRENE, API Recherche d'entreprises) : SIREN, activité, effectif, date de création, siège, dirigeants.",
    parametres: obj({ nom_ou_siren: S }),
    async executer(a) {
      const q = String(a.nom_ou_siren).trim();
      const page = await chercher({ q, per_page: 5 }, 2);
      if (!page.results.length) return { texte: `Aucune entreprise trouvée pour « ${q} ».` };
      const lignes = page.results.map((r) => [
        `${r.nom_complet} (SIREN ${r.siren})`,
        `activité ${r.activite_principale ?? "?"} ${r.activite_principale ? `(${libelle(r.activite_principale) ?? "?"})` : ""}`,
        `effectif ${r.tranche_effectif_salarie ?? "?"}, catégorie ${r.categorie_entreprise ?? "?"}, créée ${r.date_creation ?? "?"}`,
        `siège ${r.siege.code_postal ?? ""} ${r.siege.libelle_commune ?? ""}, ${r.nombre_etablissements_ouverts ?? "?"} établissement(s), état ${r.etat_administratif}`,
      ].join(" ; "));
      const url = `https://annuaire-entreprises.data.gouv.fr/rechercher?terme=${encodeURIComponent(q)}`;
      const texte = lignes.join("\n");
      return { texte: `<source url="${url}">\n${texte}\n</source>`, sources: [{ url, titre: `Registre : ${q}`, texte }] };
    },
  },
  {
    nom: "compter_entreprises",
    description: "Compte les entreprises françaises actives par codes NAF (format 62.01Z), départements (01 à 976 ; liste VIDE pour toute la France, ne jamais énumérer les départements) et tranches d'effectif INSEE (00, 01, 02, 03, 11, 12, 21, 22, 31, 32, 41…). Un filtre d'effectif exclut les entreprises sans salarié ou d'effectif non déclaré : dis-le en citant le chiffre. Sert à dimensionner un marché.",
    parametres: obj({ naf: { type: "array", items: S }, departements: { type: "array", items: S }, effectif_min: S, effectif_max: S }),
    async executer(a) {
      // Tout ce qui n'est pas un numéro de département (vide, « France ») vaut toute la France.
      const deps = [...new Set(((a.departements as string[]) ?? []).map((x) => String(x).trim()).filter((x) => /^(\d{2,3}|2[AB])$/i.test(x)))], nafs = [...new Set((a.naf as string[]) ?? [])];
      const p = { naf: nafs, departements: deps.length > DEPARTEMENTS_LISTE_MAX ? [] : deps, effectif_min: String(a.effectif_min ?? ""), effectif_max: String(a.effectif_max ?? "") };
      const n = await volume(p);
      const desc = `NAF ${p.naf.map((c) => `${c} (${libelle(c) ?? "code inconnu"})`).join(", ") || "?"} ; départements ${p.departements.join(", ") || "toute la France"} ; effectif ${p.effectif_min || "?"} à ${p.effectif_max || "?"}`;
      const texte = n === null ? `Comptage impossible pour ${desc}.` : `${n} entreprises actives : ${desc} (source : SIRENE via l'API Recherche d'entreprises, ${new Date().toISOString().slice(0, 10)}).`;
      const url = `https://recherche-entreprises.api.gouv.fr/search?activite_principale=${encodeURIComponent(p.naf.join(","))}&departement=${encodeURIComponent(p.departements.join(","))}`;
      const mesure: MesureOutil = { type: "comptage_entreprises", statut: n === null ? "erreur" : "mesure", entree: p, resultat: { total: n } };
      return { texte: `<source url="${url}">\n${texte}\n</source>`, sources: n === null ? [] : [{ url, titre: "Comptage SIRENE", texte }], mesure };
    },
  },
  {
    nom: "volumes_recherche",
    description: "Mesure, par zone, combien de personnes cherchent chaque mot-clé sur Google chaque mois (planificateur de mots clés Google, 12 derniers mois), le prix d'un clic, des idées de mots voisins, puis l'entonnoir mensuel pour le budget donné : clics, leads, rendez-vous, clients, coût par lead. Sert à décider si Google Ads vaut la peine avant d'y mettre de l'argent. Mots-clés en français, tels que les clients les tapent ; zones : France, Guadeloupe, Martinique, La Réunion…",
    parametres: obj({ mots: { type: "array", items: S, maxItems: 30 }, zones: { type: "array", items: S, maxItems: 5 }, budget_mensuel_eur: { type: "number" } }),
    async executer(a, ctx) {
      const entree = { mots: (a.mots as string[]) ?? [], zones: (a.zones as string[]) ?? [], budget_mensuel_eur: Number(a.budget_mensuel_eur) || 0 };
      const m = await mesurerVolumes(entree, sysSql(), ctx?.departementId);
      const texte = texteMesure(m);
      const mesure: MesureOutil = { type: "volumes_google", statut: m.statut, entree, resultat: m };
      if (m.statut !== "mesure") return { texte, mesure };
      const url = "https://ads.google.com/aw/keywordplanner/home";
      return { texte: `<source url="${url}">\n${texte}\n</source>`, sources: [{ url, titre: `Planificateur de mots clés Google (${m.le}) : ${m.zones.map((z) => z.zone).join(", ")}`, texte }], mesure };
    },
  },
  {
    nom: "audience_linkedin",
    description: `Mesure chez LinkedIn, pour un ciblage, combien de membres correspondent (moins de 300 : LinkedIn refuse de diffuser), le prix suggéré du clic et des mille affichages, puis l'entonnoir mensuel pour le budget donné : affichages, clics, leads, rendez-vous, clients, coût par lead. Sert à décider si LinkedIn vaut la peine et à régler le ciblage avant d'y mettre de l'argent. Valeurs reconnues : fonctions ${VOCABULAIRE_LINKEDIN().fonctions.join(", ")} ; séniorités ${VOCABULAIRE_LINKEDIN().seniorites.join(", ")} ; secteurs ${VOCABULAIRE_LINKEDIN().secteurs.join(", ")} (ou le nom anglais d'un secteur LinkedIn) ; tailles ${VOCABULAIRE_LINKEDIN().tailles.join(", ")} ; zones France, Guadeloupe, Martinique, La Réunion, une région… Objectif : WEBSITE_VISIT (visites du site) ou LEAD_GENERATION (formulaire LinkedIn).`,
    parametres: obj({
      zones: { type: "array", items: S, maxItems: 6 }, fonctions: { type: "array", items: S, maxItems: 8 }, seniorites: { type: "array", items: S, maxItems: 6 },
      secteurs: { type: "array", items: S, maxItems: 8 }, tailles: { type: "array", items: S, maxItems: 8 }, objectif: { type: "string", enum: ["WEBSITE_VISIT", "LEAD_GENERATION"] }, budget_mensuel_eur: { type: "number" },
    }, ["zones", "budget_mensuel_eur"]),
    async executer(a, ctx) {
      const l = (k: string) => ((a[k] as string[] | undefined) ?? []).map(String).filter(Boolean);
      const entree = { ciblage: { zones: l("zones"), fonctions: l("fonctions"), seniorites: l("seniorites"), secteurs: l("secteurs"), tailles: l("tailles") }, objectif: String(a.objectif ?? "WEBSITE_VISIT"), budget_mensuel_eur: Number(a.budget_mensuel_eur) || 0 };
      const m = await mesurerAudienceLinkedin(entree, sysSql(), ctx?.departementId);
      const texte = texteMesureLinkedin(m);
      const mesure: MesureOutil = { type: "audience_linkedin", statut: m.statut, entree, resultat: m };
      if (m.statut !== "mesure") return { texte, mesure };
      const url = "https://www.linkedin.com/campaignmanager/";
      return { texte: `<source url="${url}">\n${texte}\n</source>`, sources: [{ url, titre: `Audience LinkedIn (${m.le})`, texte }], mesure };
    },
  },
];

const PAR_NOM = new Map(OUTILS.map((o) => [o.nom, o]));
/** Tests : remplace l'exécution d'un outil (aucun accès réseau). */
export function remplacerOutil(nom: string, executer: Outil["executer"]) {
  const o = PAR_NOM.get(nom);
  if (o) PAR_NOM.set(nom, { ...o, executer });
}
export const NOMS_OUTILS = OUTILS.map((o) => o.nom);
export function outil(nom: string): Outil | undefined { return PAR_NOM.get(nom); }
export function definitions(noms: string[]): DefOutil[] {
  return noms.map((n) => PAR_NOM.get(n)).filter((o): o is Outil => !!o)
    .map((o) => ({ type: "function", function: { name: o.nom, description: o.description, parameters: o.parametres } }));
}
