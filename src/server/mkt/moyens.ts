import type postgres from "postgres";
import { clientRedaction, connexionRedaction, type EtatMedia } from "./redaction";
import { mesureDuSite } from "./umami";

/**
 * Moyens à la disposition d'une direction marketing : ce que l'équipe sait réellement faire, avec
 * l'état de chaque moyen (réel, simulé, non connecté). Construit par le code, jamais par le modèle.
 *
 * Les régies publicitaires (LinkedIn Ads, Google Ads, publicité ChatGPT) sont des moyens au même
 * titre que les autres : simulées tant que leur connecteur réel n'est pas branché.
 * Le stratège choisit, pour chaque canal retenu, les moyens qu'il utilise ; le recrutement de
 * l'équipe suit ces choix. Un moyen non connecté peut être recommandé (pour décision du
 * propriétaire) mais pas utilisé.
 */
type Sql = postgres.Sql;

export type IdMoyen = "mesure_audience" | "prospection_directe" | "signaux_achat" | "messages" | "redaction" | "linkedin_ads" | "google_ads" | "chatgpt_ads" | "linkedin_organique"
  | "reseau_proprietaire" | "telephone" | "salons_evenements" | "partenaires";
export interface Moyen {
  id: IdMoyen; nom: string; permet: string; etat: "reel" | "simulation" | "non_connecte" | "humain";
  /** Spécialiste qui le met en œuvre (null : pas encore d'équipe). */
  specialiste: string | null; detail?: string;
}

export const SPECIALISTE_DU_MOYEN: Record<IdMoyen, string | null> = {
  mesure_audience: null,
  prospection_directe: "lead-generation-expert", signaux_achat: "lead-generation-expert", messages: "copywriter", redaction: "editorial-manager",
  linkedin_ads: "linkedin-ads-expert", google_ads: "google-ads-expert", chatgpt_ads: "chatgpt-ads-expert", linkedin_organique: null,
  reseau_proprietaire: null, telephone: null, salons_evenements: null, partenaires: null,
};

export async function inventaireMoyens(sql: Sql, dep: string): Promise<Moyen[]> {
  let redaction: Moyen;
  try {
    const cx = await connexionRedaction(sql, dep);
    const e: EtatMedia = await clientRedaction().etat(cx.media);
    const actifs = e.formats_actifs.map((f) => f.format);
    const declinables = e.formats_disponibles.filter((f) => f.type === "derivative" && (f.depuis ?? []).includes("article")).map((f) => `${f.format} (${f.nom})`);
    redaction = {
      id: "redaction", nom: `Rédaction (média ${e.media.nom})`, specialiste: "editorial-manager", etat: cx.mode === "live" ? "reel" : "simulation",
      permet: "articles de blog vérifiés fait par fait, puis déclinaisons : couverture, post LinkedIn, vidéo courte 9:16 (Shorts, Reels), carrousel, chiffre clé, newsletter, version audio ; publication selon l'autonomie du média ; mesure d'audience",
      detail: `formats actifs : ${actifs.join(", ")} ; déclinaisons possibles : ${declinables.join(", ")} ; ${e.recents.filter((r) => r.statut === "publiee").length} articles déjà publiés ; publication ${e.formats_actifs.find((f) => f.format === "article")?.autonomie === "auto" ? "automatique" : "après relecture humaine"}`,
    };
  } catch (err) {
    redaction = { id: "redaction", nom: "Rédaction", specialiste: "editorial-manager", etat: "non_connecte", permet: "articles, déclinaisons, vidéos courtes", detail: `injoignable : ${(err as Error).message.slice(0, 120)}` };
  }
  const mesure = await mesureDuSite(sql, dep);
  return [
    { id: "mesure_audience", nom: "Mesure d'audience du site (Umami)", specialiste: null, etat: mesure ? "reel" : "non_connecte",
      permet: "pages vues, visiteurs, visites, rebond, pages les plus vues, sources de trafic du site, sans cookies : sert à juger contenus et campagnes",
      detail: mesure ? `${mesure.pages_vues} pages vues et ${mesure.visiteurs} visiteurs sur ${mesure.jours} jours` : "lien de lecture non configuré" },
    { id: "prospection_directe", nom: "Prospection directe BH", specialiste: "lead-generation-expert", etat: "reel",
      permet: "cible d'entreprises réelles (codes NAF, registre SIRENE), comptes trouvés et enrichis, décideurs, séquences d'approche ; volume compté avant de promettre" },
    { id: "signaux_achat", nom: "Signaux d'achat", specialiste: "lead-generation-expert", etat: "reel",
      permet: "repérer par recherche web et lecture de pages les entreprises de la cible qui montrent un besoin maintenant (offre d'emploi, déménagement, nouvelle activité…), avec la page qui le prouve ; pour cette société uniquement, sans aucune donnée d'une autre société",
      detail: "liste faite à la demande, pas de surveillance automatique" },
    { id: "messages", nom: "Messages et annonces", specialiste: "copywriter", etat: "reel",
      permet: "emails et messages LinkedIn de prospection, accroches, annonces, pages ; variantes à tester ; aucun chiffre sans source" },
    redaction,
    { id: "linkedin_ads", nom: "LinkedIn Ads", specialiste: "linkedin-ads-expert", etat: "simulation",
      permet: "campagnes sponsorisées ciblées par fonction, séniorité, secteur, taille, zone ; règles d'arrêt automatiques ; dépense approuvée campagne par campagne",
      detail: "simulateur : valide le fonctionnement, pas le marché ; le connecteur réel attend l'accès à l'API LinkedIn" },
    { id: "google_ads", nom: "Google Ads (recherche)", specialiste: "google-ads-expert", etat: "simulation",
      permet: "annonces sur les requêtes Google des acheteurs qui cherchent une solution (intention exprimée) ; mots-clés, négatifs, annonces responsives ; règles d'arrêt automatiques ; dépense approuvée campagne par campagne",
      detail: "simulateur : valide le fonctionnement, pas le marché ; le connecteur réel attend un compte Google Ads et l'accès à son API" },
    { id: "chatgpt_ads", nom: "Publicité dans ChatGPT (OpenAI Ads)", specialiste: "chatgpt-ads-expert", etat: "simulation",
      permet: "annonces contextuelles sous les réponses de ChatGPT, selon le sujet de la conversation (pas de ciblage par fonction ni par entreprise ; offres gratuite et Go seulement) ; régie récente et chère à l'affichage : canal de test ; dépense approuvée campagne par campagne",
      detail: "simulateur ; le connecteur réel attend un compte Ads Manager OpenAI (libre-service ouvert en France depuis fin août 2026, vérification d'entreprise) et sa clé d'API" },
    { id: "linkedin_organique", nom: "Publication LinkedIn organique (page entreprise)", specialiste: null, etat: "non_connecte",
      permet: "publication directe des posts de la Rédaction sur la page", detail: "non connecté : les posts sont produits par la Rédaction, publiés à la main" },
    { id: "reseau_proprietaire", nom: "Réseau du propriétaire", specialiste: null, etat: "humain",
      permet: "anciens collègues, anciens clients, partenaires : souvent le plus rapide quand la vente repose sur la confiance", detail: "chiffre le temps que le propriétaire doit y consacrer" },
    { id: "telephone", nom: "Appels téléphoniques", specialiste: null, etat: "humain",
      permet: "appels directs aux comptes visés, en complément des messages", detail: "chiffre le nombre d'appels par semaine et qui les passe" },
    { id: "salons_evenements", nom: "Salons et événements", specialiste: null, etat: "humain",
      permet: "rencontrer la cible sur ses salons, clubs et réunions professionnelles", detail: "cite un événement réel, avec une page lue et sa date" },
    { id: "partenaires", nom: "Partenaires et recommandations", specialiste: null, etat: "humain",
      permet: "fédérations, prescripteurs, entreprises qui parlent déjà à la cible", detail: "nomme le type de partenaire et ce qu'il y gagne" },
  ];
}

export function texteMoyens(ms: Moyen[]): string {
  const etat = { reel: "RÉEL", simulation: "SIMULÉ", non_connecte: "NON CONNECTÉ", humain: "ACTION HUMAINE, À FAIRE PAR LE PROPRIÉTAIRE" } as const;
  return ms.map((m) => `- ${m.id} — ${m.nom} [${etat[m.etat]}] : ${m.permet}${m.detail ? ` (${m.detail})` : ""}`).join("\n");
}

/** Contrôle des moyens déclarés par le stratège pour chaque canal retenu. */
export function controlerMoyens(canaux: { canal: string; moyens?: string[] }[], ms: Moyen[]): string[] {
  const p: string[] = [];
  const parId = new Map(ms.map((m) => [m.id as string, m]));
  for (const c of canaux) {
    if (!c.moyens?.length) { p.push(`Canal « ${c.canal} » : dis quels moyens de l'équipe il utilise (liste des moyens à disposition).`); continue; }
    for (const id of c.moyens) {
      const m = parId.get(id);
      if (!m) p.push(`Canal « ${c.canal} » : moyen inconnu « ${id} ». Moyens possibles : ${ms.map((x) => x.id).join(", ")}.`);
      else if (m.etat === "non_connecte") p.push(`Canal « ${c.canal} » : « ${m.nom} » n'est pas connecté ; tu peux le recommander dans les risques ou le planning, pas le retenir comme moyen.`);
    }
  }
  return p;
}

/** Spécialistes à recruter : ceux des moyens choisis (repli sur les mots du canal pour une stratégie antérieure). */
export function specialistesDesMoyens(moyens: string[]): string[] {
  return [...new Set(moyens.map((m) => SPECIALISTE_DU_MOYEN[m as IdMoyen]).filter((x): x is string => Boolean(x)))];
}
