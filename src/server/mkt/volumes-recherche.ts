import type postgres from "postgres";
import { sysSql } from "../db";
import { jetonValide } from "./jetons-regies";
import { ErreurRegie } from "./regie-commun";
import { traduireCiblageGoogle, volumesGoogle, type VolumeMot } from "./regie-google";

/**
 * Volumes de recherche Google : combien de personnes cherchent les mots d'une cible, par zone, et
 * ce que cela donne en clics, leads, rendez-vous et clients pour un budget. Sert à décider si
 * Google Ads vaut la peine AVANT d'y mettre de l'argent.
 *
 * Ce sont des chiffres de marché publics (les mêmes pour tout annonceur) : la lecture passe par
 * le compte Google Ads de mesure (GOOGLE_ADS_CONNEXION_MESURE, sinon la connexion Google active la
 * plus récente). Rien n'est créé, rien n'est dépensé, et l'agent ne voit ni jeton ni donnée de ce
 * compte : seulement les volumes. Google exige pour cela l'accès « de base » à son API ; en accès
 * d'essai, la mesure répond « accès en attente » et rien n'est inventé.
 */
type Sql = postgres.Sql;

/** Hypothèses de conversion, toutes affichées avec le résultat (modifiables par l'appelant). */
export interface Hypotheses { part_visible: number; taux_clic: number; taux_lead: number; taux_rdv: number; taux_client: number }
export const HYPOTHESES: Hypotheses = {
  part_visible: 0.5,  // part des recherches où l'annonce s'affiche avec un budget modeste
  taux_clic: 0.05,    // clics / affichages, recherche B2B d'intention
  taux_lead: 0.04,    // demandes laissées / visites de la page
  taux_rdv: 0.5,      // rendez-vous / demandes
  taux_client: 0.25,  // clients / rendez-vous
};

export interface Projection {
  recherches_mois: number; cpc_moyen_eur: number | null;
  clics_marche: number; clics_budget: number | null; clics: number; depense_eur: number; limite: "marché" | "budget" | "prix du clic inconnu";
  leads: number; rendez_vous: number; clients: number; cout_par_lead_eur: number | null; mois_par_client: number | null; budget_utile_eur: number | null;
}

const arr1 = (n: number) => Math.round(n * 10) / 10;

/** Entonnoir mensuel : le plus petit de ce que le marché offre et de ce que le budget achète. */
export function projeter(mots: VolumeMot[], budgetMensuelEur: number, h: Hypotheses = HYPOTHESES): Projection {
  const recherches = mots.reduce((a, m) => a + m.recherches_mois, 0);
  const prix = mots.filter((m) => m.recherches_mois > 0 && (m.cpc_bas_eur != null || m.cpc_haut_eur != null));
  const poids = prix.reduce((a, m) => a + m.recherches_mois, 0);
  const cpc = poids ? prix.reduce((a, m) => a + m.recherches_mois * (((m.cpc_bas_eur ?? m.cpc_haut_eur)! + (m.cpc_haut_eur ?? m.cpc_bas_eur)!) / 2), 0) / poids : null;
  const clicsMarche = recherches * h.part_visible * h.taux_clic;
  const clicsBudget = cpc ? Math.max(0, budgetMensuelEur) / cpc : null;
  const clics = clicsBudget === null ? clicsMarche : Math.min(clicsMarche, clicsBudget);
  const leads = clics * h.taux_lead, rdv = leads * h.taux_rdv, clients = rdv * h.taux_client;
  const depense = cpc ? clics * cpc : 0;
  return {
    recherches_mois: recherches, cpc_moyen_eur: cpc === null ? null : Math.round(cpc * 100) / 100,
    clics_marche: arr1(clicsMarche), clics_budget: clicsBudget === null ? null : arr1(clicsBudget), clics: arr1(clics), depense_eur: Math.round(depense),
    limite: cpc === null ? "prix du clic inconnu" : clicsMarche < clicsBudget! ? "marché" : "budget",
    leads: arr1(leads), rendez_vous: arr1(rdv), clients: Math.round(clients * 100) / 100,
    cout_par_lead_eur: cpc && leads > 0 ? Math.round(depense / leads) : null,
    mois_par_client: clients > 0 ? arr1(1 / clients) : null,
    budget_utile_eur: cpc === null ? null : Math.round(clicsMarche * cpc),
  };
}

export interface MesureZone { zone: string; demandes: VolumeMot[]; idees: VolumeMot[]; projection: Projection }
export type Mesure =
  | { statut: "mesure"; le: string; zones: MesureZone[]; introuvables: string[]; hypotheses: Hypotheses; budget_mensuel_eur: number }
  | { statut: "acces_en_attente" | "sans_compte" | "erreur"; motif: string };

/** Connexion Google Ads servant à mesurer (chiffres de marché, indépendants du compte). */
async function connexionMesure(sql: Sql, dep?: string): Promise<{ id: string; client: string } | null> {
  const propre = dep ? (await sql`select id, compte_externe from mkt.connexions where departement_id = ${dep} and fournisseur = 'google_ads' and mode = 'live' and statut = 'active' and compte_externe is not null limit 1`)[0] : undefined;
  if (propre) return { id: propre.id, client: String(propre.compte_externe) };
  const choisie = process.env.GOOGLE_ADS_CONNEXION_MESURE;
  const [c] = choisie
    ? await sql`select id, compte_externe from mkt.connexions where id = ${choisie} and fournisseur = 'google_ads' and statut = 'active' and compte_externe is not null`
    : await sql`select id, compte_externe from mkt.connexions where fournisseur = 'google_ads' and statut = 'active' and compte_externe is not null order by maj_le desc limit 1`;
  return c ? { id: c.id, client: String(c.compte_externe) } : null;
}

const CACHE = new Map<string, { le: number; m: Mesure }>();

/** Mesure les volumes de mots par zone (une zone BH à la fois : France, Guadeloupe, La Réunion…). */
export async function mesurerVolumes(o: { mots: string[]; zones: string[]; budget_mensuel_eur: number; hypotheses?: Partial<Hypotheses> }, sql: Sql = sysSql(), dep?: string): Promise<Mesure> {
  const mots = [...new Set(o.mots.map((m) => m.trim().toLowerCase()).filter((m) => m && m.length <= 80))].slice(0, 30);
  const zones = [...new Set(o.zones.map((z) => z.trim()).filter(Boolean))].slice(0, 5);
  if (!mots.length || !zones.length) return { statut: "erreur", motif: "donner au moins un mot-clé et une zone" };
  const h: Hypotheses = { ...HYPOTHESES };
  for (const [k, v] of Object.entries(o.hypotheses ?? {})) if (k in h && typeof v === "number" && v > 0 && v <= 1) h[k as keyof Hypotheses] = v;
  const cle = JSON.stringify([mots, zones]);
  const enCache = CACHE.get(cle);
  let brut: { le: string; zones: Omit<MesureZone, "projection">[]; introuvables: string[] } | null = enCache && Date.now() - enCache.le < 86_400_000 && enCache.m.statut === "mesure"
    ? { le: enCache.m.le, zones: enCache.m.zones, introuvables: enCache.m.introuvables } : null;
  if (!brut) {
    const c = await connexionMesure(sql, dep);
    if (!c) return { statut: "sans_compte", motif: "aucun compte Google Ads connecté à BH : la mesure des volumes passe par un compte Google Ads (sans dépense)" };
    try {
      const jeton = await jetonValide(sql, c.id);
      const res: Omit<MesureZone, "projection">[] = [], introuvables: string[] = [];
      for (const zone of zones) {
        const g = await traduireCiblageGoogle(jeton, c.client, { zones: [zone], langues: ["français"] });
        if (!g.lieux.length) { introuvables.push(zone); continue; }
        const v = await volumesGoogle(jeton, c.client, { mots, lieux: g.lieux, langue: g.langues[0] });
        res.push({ zone, ...v });
      }
      brut = { le: new Date().toISOString().slice(0, 10), zones: res, introuvables };
    } catch (e) {
      if (e instanceof ErreurRegie && /DEVELOPER_TOKEN_NOT_APPROVED|explorer access/i.test(e.message)) {
        return { statut: "acces_en_attente", motif: "Google n'a pas encore accordé à BH l'accès « de base » à son API, nécessaire pour lire les volumes de recherche" };
      }
      return { statut: "erreur", motif: e instanceof Error ? e.message.slice(0, 300) : "erreur inconnue" };
    }
  }
  const m: Mesure = { statut: "mesure", le: brut.le, introuvables: brut.introuvables, hypotheses: h, budget_mensuel_eur: o.budget_mensuel_eur,
    zones: brut.zones.map((z) => ({ ...z, projection: projeter(z.demandes, o.budget_mensuel_eur / Math.max(1, brut!.zones.length), h) })) };
  CACHE.set(cle, { le: Date.now(), m });
  return m;
}

const eur = (n: number | null) => (n === null ? "inconnu" : `${n.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €`);
const CONCURRENCE: Record<string, string> = { LOW: "faible", MEDIUM: "moyenne", HIGH: "forte" };
const pct = (n: number) => `${Math.round(n * 1000) / 10} %`;
const ligne = (v: VolumeMot) => `- « ${v.mot} » : ${v.recherches_mois} recherches/mois${v.cpc_bas_eur != null || v.cpc_haut_eur != null ? `, clic ${eur(v.cpc_bas_eur)} à ${eur(v.cpc_haut_eur)}` : ""}${v.concurrence ? `, concurrence ${CONCURRENCE[v.concurrence] ?? v.concurrence.toLowerCase()}` : ""}${v.variantes.length > 1 ? ` (avec ${v.variantes.filter((x) => x !== v.mot).slice(0, 3).join(", ")})` : ""}`;

/** Texte lisible (outil des agents, scripts) : volumes, puis l'entonnoir et ses hypothèses. */
export function texteMesure(m: Mesure): string {
  if (m.statut !== "mesure") {
    return `Volumes de recherche indisponibles : ${m.motif}. N'invente aucun volume. Écris que la demande Google n'est pas mesurée, pose une hypothèse prudente et explicite, et prévois un test court et plafonné avant d'engager le budget.`;
  }
  const h = m.hypotheses;
  const blocs = m.zones.map((z) => {
    const p = z.projection;
    return [
      `## ${z.zone} : ${p.recherches_mois} recherches par mois sur les mots demandés (moyenne des 12 derniers mois, planificateur de mots clés Google, ${m.le})`,
      ...z.demandes.sort((a, b) => b.recherches_mois - a.recherches_mois).map(ligne),
      z.idees.length ? `Idées voisines proposées par Google :\n${z.idees.map(ligne).join("\n")}` : "Aucune idée voisine avec des recherches.",
      `Entonnoir mensuel pour ${eur(Math.round(m.budget_mensuel_eur / m.zones.length))} : ${p.clics_marche} clics possibles sur ce marché${p.clics_budget !== null ? `, ${p.clics_budget} achetables avec le budget` : ""} → ${p.clics} clics (limite : ${p.limite}), ${eur(p.depense_eur)} dépensés → ${p.leads} leads → ${p.rendez_vous} rendez-vous → ${p.clients} client(s) par mois${p.mois_par_client ? ` (un client tous les ${p.mois_par_client} mois)` : ""}. Coût par lead : ${eur(p.cout_par_lead_eur)}. Budget que ce marché peut absorber : ${eur(p.budget_utile_eur)} par mois.`,
    ].join("\n");
  });
  return [
    ...blocs,
    m.introuvables.length ? `Zones non reconnues par Google : ${m.introuvables.join(", ")}.` : "",
    `Hypothèses (à dire au propriétaire) : annonce affichée sur ${pct(h.part_visible)} des recherches, ${pct(h.taux_clic)} de clics, ${pct(h.taux_lead)} des visiteurs laissent une demande, ${pct(h.taux_rdv)} des demandes deviennent un rendez-vous, ${pct(h.taux_client)} des rendez-vous un client.`,
    "Si le marché limite (peu de recherches), plus de budget n'apporte rien : le dire, et reporter l'effort sur d'autres canaux.",
  ].filter(Boolean).join("\n\n");
}
