import type postgres from "postgres";
import { sysSql } from "../db";
import { jetonValide } from "./jetons-regies";
import { ErreurRegie } from "./regie-commun";
import { audienceLinkedin, prixLinkedin, traduireCiblage, type PrixLinkedin } from "./regie-linkedin";
import { HYPOTHESES, type Hypotheses } from "./volumes-recherche";

/**
 * Audience et prix LinkedIn d'un ciblage, mesurés chez LinkedIn avant toute campagne : combien de
 * membres correspondent (LinkedIn n'en donne pas le nombre sous 300, et refuse alors de diffuser),
 * l'enchère qu'il suggère au clic et aux mille affichages, puis l'entonnoir mensuel pour le budget.
 * Lecture seule : rien n'est créé ni dépensé. Passe par le compte LinkedIn de la société, sinon par
 * le compte de mesure (LINKEDIN_CONNEXION_MESURE, sinon la connexion LinkedIn active la plus récente).
 */
type Sql = postgres.Sql;

export interface CiblageLinkedin { zones: string[]; fonctions?: string[]; seniorites?: string[]; secteurs?: string[]; tailles?: string[] }
/** Hypothèses propres à LinkedIn, ajoutées à celles de l'entonnoir commun. */
export const HYPOTHESES_LINKEDIN = { taux_clic: 0.005, frequence_max: 8, taux_lead_formulaire: 0.1 };

export interface ProjectionLinkedin {
  audience: number; affichages: number; frequence: number; clics: number; limite: "audience" | "budget";
  depense_eur: number; leads: number; rendez_vous: number; clients: number; cout_par_lead_eur: number | null; mois_par_client: number | null;
}

const arr1 = (n: number) => Math.round(n * 10) / 10;

/** Entonnoir mensuel LinkedIn : le budget achète des affichages, plafonnés par la taille de l'audience. */
export function projeterLinkedin(o: { audience: number; cpm: number | null; cpc: number | null; budgetMensuelEur: number; formulaire: boolean }, h: Hypotheses = HYPOTHESES): ProjectionLinkedin {
  const L = HYPOTHESES_LINKEDIN;
  const budget = Math.max(0, o.budgetMensuelEur);
  // Clics achetables : au prix du clic suggéré, sinon affichages achetables × taux de clic.
  const clicsBudget = o.cpc ? budget / o.cpc : o.cpm ? (budget / o.cpm) * 1000 * L.taux_clic : 0;
  const clicsAudience = o.audience * L.frequence_max * L.taux_clic;
  const clics = Math.min(clicsBudget, clicsAudience);
  const coutClic = o.cpc ?? (o.cpm ? o.cpm / (1000 * L.taux_clic) : 0);
  const depense = Math.min(budget, clics * coutClic);
  const affichages = clics / L.taux_clic;
  const leads = clics * (o.formulaire ? L.taux_lead_formulaire : h.taux_lead), rdv = leads * h.taux_rdv, clients = rdv * h.taux_client;
  return {
    audience: o.audience, affichages: Math.round(affichages), frequence: o.audience ? arr1(affichages / o.audience) : 0, clics: arr1(clics),
    limite: clicsAudience < clicsBudget ? "audience" : "budget", depense_eur: Math.round(depense),
    leads: arr1(leads), rendez_vous: arr1(rdv), clients: Math.round(clients * 100) / 100,
    cout_par_lead_eur: leads > 0 ? Math.round(depense / leads) : null, mois_par_client: clients > 0 ? arr1(1 / clients) : null,
  };
}

export type MesureLinkedin =
  | { statut: "mesure"; le: string; ciblage: CiblageLinkedin; libelles: Record<string, string[]>; introuvables: string[]; total: number; actifs: number;
      cpc: PrixLinkedin | null; cpm: PrixLinkedin | null; objectif: string; budget_mensuel_eur: number; projection: ProjectionLinkedin }
  | { statut: "acces_en_attente" | "sans_compte" | "erreur"; motif: string };

async function connexionMesure(sql: Sql, dep?: string): Promise<{ id: string; compte: string; devise: string } | null> {
  const propre = dep ? (await sql`select id, compte_externe, devise from mkt.connexions where departement_id = ${dep} and fournisseur = 'linkedin_ads' and mode = 'live' and statut = 'active' and compte_externe is not null limit 1`)[0] : undefined;
  const choisie = process.env.LINKEDIN_CONNEXION_MESURE;
  const [c] = propre ? [propre] : choisie
    ? await sql`select id, compte_externe, devise from mkt.connexions where id = ${choisie} and fournisseur = 'linkedin_ads' and statut = 'active' and compte_externe is not null`
    : await sql`select id, compte_externe, devise from mkt.connexions where fournisseur = 'linkedin_ads' and mode = 'live' and statut = 'active' and compte_externe is not null order by maj_le desc limit 1`;
  return c ? { id: c.id, compte: String(c.compte_externe), devise: String(c.devise ?? "EUR") } : null;
}

/** Mesure l'audience et le prix d'un ciblage LinkedIn, et l'entonnoir pour un budget mensuel. */
export async function mesurerAudienceLinkedin(o: { ciblage: CiblageLinkedin; objectif?: string; budget_mensuel_eur: number }, sql: Sql = sysSql(), dep?: string): Promise<MesureLinkedin> {
  if (!o.ciblage.zones?.length) return { statut: "erreur", motif: "donner au moins une zone" };
  const objectif = o.objectif === "LEAD_GENERATION" ? "LEAD_GENERATION" : "WEBSITE_VISIT";
  const c = await connexionMesure(sql, dep);
  if (!c) return { statut: "sans_compte", motif: "aucun compte LinkedIn Ads connecté à BH : la mesure d'audience passe par un compte publicitaire LinkedIn (sans dépense)" };
  try {
    const jeton = await jetonValide(sql, c.id);
    const t = await traduireCiblage(jeton, o.ciblage);
    const a = await audienceLinkedin(jeton, t.criteres);
    const quotidien = Math.max(1000, Math.round((o.budget_mensuel_eur / 30) * 100));
    const prix = async (enchere: "CPC" | "CPM") => prixLinkedin(jeton, { compte: c.compte, criteres: t.criteres, objectif, enchere, quotidienCentimes: quotidien, devise: c.devise }).catch(() => null);
    const [cpc, cpmBrut] = a.total >= 300 ? [await prix("CPC"), await prix("CPM")] : [null, null];
    // LinkedIn peut rendre la même enchère pour les deux types : ce chiffre ne vaut alors pas pour les mille affichages.
    const cpm = cpc && cpmBrut && cpmBrut.suggere === cpc.suggere ? null : cpmBrut;
    const audience = a.actifs || a.total;
    return {
      statut: "mesure", le: new Date().toISOString().slice(0, 10), ciblage: o.ciblage, libelles: t.libelles, introuvables: t.introuvables,
      total: a.total, actifs: a.actifs, cpc, cpm, objectif, budget_mensuel_eur: o.budget_mensuel_eur,
      projection: projeterLinkedin({ audience, cpm: cpm?.suggere ?? null, cpc: cpc?.suggere ?? null, budgetMensuelEur: o.budget_mensuel_eur, formulaire: objectif === "LEAD_GENERATION" }),
    };
  } catch (e) {
    if (e instanceof ErreurRegie && e.statut === 403) return { statut: "acces_en_attente", motif: `LinkedIn refuse la mesure à ce compte (${e.message.slice(0, 200)})` };
    return { statut: "erreur", motif: e instanceof Error ? e.message.slice(0, 300) : "erreur inconnue" };
  }
}

const eur = (n: number | null | undefined) => (n == null ? "inconnu" : `${n.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €`);
const pct = (n: number) => `${Math.round(n * 1000) / 10} %`;
const decrire = (c: CiblageLinkedin, l: Record<string, string[]>) =>
  [["zones", c.zones], ["fonctions", c.fonctions], ["séniorités", c.seniorites], ["secteurs", c.secteurs], ["tailles", c.tailles]]
    .filter(([, v]) => (v as string[] | undefined)?.length).map(([k, v]) => `${k} ${(v as string[]).join(", ")}`).join(" ; ") + (Object.keys(l).length ? ` (chez LinkedIn : ${Object.entries(l).map(([k, v]) => `${k} ${v.join(", ")}`).join(" ; ")})` : "");

/** Texte lisible (outil des agents, scripts). */
export function texteMesureLinkedin(m: MesureLinkedin, h: Hypotheses = HYPOTHESES): string {
  if (m.statut !== "mesure") return `Audience LinkedIn indisponible : ${m.motif}. N'invente aucune audience ni aucun prix. Dis que LinkedIn n'est pas mesuré, pose une hypothèse prudente et explicite, et prévois un test court et plafonné.`;
  const p = m.projection, L = HYPOTHESES_LINKEDIN;
  return [
    `## Audience LinkedIn mesurée le ${m.le} : ${decrire(m.ciblage, m.libelles)}`,
    m.total === 0
      ? "Moins de 300 membres correspondent : LinkedIn refuse de diffuser une campagne aussi étroite. Élargir le ciblage (zones, secteurs, fonctions) ou écarter LinkedIn."
      : `${m.total.toLocaleString("fr-FR")} membres correspondent${m.actifs ? `, dont ${m.actifs.toLocaleString("fr-FR")} actifs` : ""}.`,
    m.introuvables.length ? `Valeurs non reconnues par LinkedIn (ignorées) : ${m.introuvables.join(", ")}.` : "",
    m.cpc ? `Prix suggéré par LinkedIn : ${eur(m.cpc.suggere)} le clic (fourchette ${eur(m.cpc.min)} à ${eur(m.cpc.max)})${m.cpm ? `, ${eur(m.cpm.suggere)} les mille affichages` : ""}.` : m.total ? "LinkedIn n'a pas donné de prix suggéré pour ce ciblage." : "",
    m.total ? `Entonnoir mensuel pour ${eur(m.budget_mensuel_eur)} (${m.objectif === "LEAD_GENERATION" ? "formulaire LinkedIn" : "visites du site"}) : ${p.affichages.toLocaleString("fr-FR")} affichages (${p.frequence} par membre) → ${p.clics} clics (limite : ${p.limite}), ${eur(p.depense_eur)} dépensés → ${p.leads} leads → ${p.rendez_vous} rendez-vous → ${p.clients} client(s) par mois${p.mois_par_client ? ` (un client tous les ${p.mois_par_client} mois)` : ""}. Coût par lead : ${eur(p.cout_par_lead_eur)}.` : "",
    `Hypothèses (à dire au propriétaire) : ${pct(L.taux_clic)} de clics, au plus ${L.frequence_max} affichages par membre et par mois, ${pct(m.objectif === "LEAD_GENERATION" ? L.taux_lead_formulaire : h.taux_lead)} des ${m.objectif === "LEAD_GENERATION" ? "clics remplissent le formulaire" : "visiteurs laissent une demande"}, ${pct(h.taux_rdv)} des demandes deviennent un rendez-vous, ${pct(h.taux_client)} des rendez-vous un client.`,
    p.limite === "audience" && m.total ? "L'audience limite : plus de budget ne ferait que répéter les mêmes annonces aux mêmes personnes." : "",
  ].filter(Boolean).join("\n");
}
