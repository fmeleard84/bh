import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { connexionLive, lienSuivi, type Fournisseur } from "./connexions-regies";
import { jetonValide } from "./jetons-regies";
import * as li from "./regie-linkedin";
import * as g from "./regie-google";
import * as o from "./regie-chatgpt";
import { cablageIgnore, verifierCablage } from "./cablage";
import { recevoirEvenement, retirerEssai } from "./entree-leads";
import { randomUUID } from "node:crypto";

/**
 * Essai à blanc d'une régie, sur le vrai compte publicitaire : une campagne complète (ciblage
 * traduit, visuel, textes, budget minimal) est créée exactement comme une vraie, EN BROUILLON ou
 * EN PAUSE, relue chez la régie, puis supprimée (archivée chez OpenAI, qui ne supprime pas).
 * Ce module n'importe AUCUNE fonction d'activation : il ne peut rien diffuser, donc rien dépenser.
 * Le rapport dit, étape par étape, ce que la régie a accepté et ce qu'elle a enregistré.
 */
type Sql = postgres.Sql;
export interface EtapeEssai { etape: string; ok: boolean; detail: string }
export interface RapportEssai { regie: Fournisseur; ok: boolean; etapes: EtapeEssai[]; nettoye: boolean; le: string }

const NOM = (soc: string) => `[ESSAI BH, ne pas activer] ${soc} ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
const JOUR = 86_400_000;

/** Dernier visuel produit par la Rédaction pour la société (le plus réaliste pour l'essai). */
async function dernierVisuel(sql: Sql, dep: string): Promise<string | null> {
  const [v] = await sql`select jsonb_path_query_first(visuels, '$[*].images[*].url') #>> '{}' as url from mkt.campagnes
                        where departement_id = ${dep} and jsonb_path_exists(visuels, '$[*].images[*].url') order by cree_le desc limit 1`;
  return v?.url && /^https:\/\//.test(v.url) && !v.url.includes(".invalid/") ? v.url : null;
}

export async function essaiRegie(user: Pick<SessionUser, "id">, dep: string, f: Fournisseur, sql: Sql = sysSql()): Promise<RapportEssai> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const cx0 = await connexionLive(sql, dep, f);
  if (!cx0 || cx0.statut !== "active") throw new ErreurMetier("connectez d'abord le compte publicitaire de cette régie");
  const cx = cx0;
  if (!cx.page_arrivee) throw new ErreurMetier("renseignez la page où mènent les annonces");
  const [{ societe_code: soc }] = await sql`select societe_code from mkt.departements where id = ${dep}`;
  const etapes: EtapeEssai[] = [];
  const noter = (etape: string, ok: boolean, detail: string) => { etapes.push({ etape, ok, detail }); return ok; };
  const essayer = async <T>(etape: string, fn: () => Promise<T>, detail: (r: T) => string): Promise<T | null> => {
    try { const r = await fn(); noter(etape, true, detail(r)); return r; }
    catch (e) { noter(etape, false, (e as Error).message.slice(0, 400)); return null; }
  };
  const nom = NOM(String(soc));
  const debut = new Date(Date.now() + 7 * JOUR), fin = new Date(Date.now() + 8 * JOUR); // dans une semaine : rien ne pourrait démarrer avant la suppression
  const visuel = await dernierVisuel(sql, dep);
  let nettoye = false;

  const jeton = await essayer("autorisation", () => jetonValide(sql, cx.id), () => `${cx.libelle} : autorisation valide`);
  if (jeton) await ({ linkedin_ads: linkedin, google_ads: google, chatgpt_ads: chatgpt } as const)[f](jeton);
  if (!cablageIgnore()) await parcoursSite();
  return fin_();

  // Le parcours d'un lead : la page d'arrivée transmet la campagne, le site envoie ses demandes à BH.
  async function parcoursSite() {
    const c = await verifierCablage([cx.page_arrivee!]);
    noter("page d'arrivée câblée", c.ok, c.detail);
    const [e] = await sql`select receptions, derniere_reception_le from mkt.entrees_leads where departement_id = ${dep}`;
    if (!e) { noter("entrée des leads", false, "non configurée : les demandes du site (contact, rendez-vous) ne seraient pas comptées. Page Campagnes, « Entrée des leads »"); return; }
    const ref = `essai-bh:${randomUUID()}`;
    await essayer("entrée des leads", async () => {
      try {
        const r = await recevoirEvenement(dep, { type: "lead", ref, email: `essai+${ref.slice(-8)}@bh.invalid`, entreprise: "Essai BH", origine: { source: "essai", campagne: "essai-bh" }, essai: true }, sql);
        if (r.statut !== "enregistre" || !r.lead_id) throw new Error("le lead d'essai n'a pas été créé");
      } finally { await retirerEssai(sql, dep, ref); }
      return e.derniere_reception_le ? `lead d'essai créé puis retiré ; dernière demande reçue du site le ${new Date(e.derniere_reception_le).toLocaleString("fr-FR", { timeZone: "Europe/Paris" })} (${e.receptions} au total)` : "lead d'essai créé puis retiré ; aucune demande reçue du site pour l'instant";
    }, (x) => x);
  }

  // Chaque régie : création, relecture, puis suppression quoi qu'il arrive (finally).
  async function linkedin(jeton: string) {
    const fait: { groupe?: string; campagne?: string; creation?: string; post?: string } = {};
    try {
      const t = await essayer("ciblage", () => li.traduireCiblage(jeton, { zones: ["France"], secteurs: ["Logiciels et SaaS"], fonctions: ["Marketing"], tailles: ["11-50", "51-200"] } as never),
        (r) => r.introuvables.length ? `introuvables : ${r.introuvables.join(", ")}` : `traduit : ${Object.entries(r.libelles).map(([k, v]) => `${k} ${(v as string[]).join(" / ")}`).join(" ; ")}`);
      if (!t || t.introuvables.length) return;
      if (!(await essayer("groupe de campagnes", async () => (fait.groupe = await li.creerGroupe(jeton, { compte: cx.compte_externe, nom, debut, fin, totalCentimes: 10000, devise: cx.devise ?? "EUR" })),
        (id) => `créé en brouillon (n° ${id}), plafond total 100 € (minimum LinkedIn), jamais activé`))) return;
      if (!(await essayer("campagne", async () => (fait.campagne = await li.creerCampagne(jeton, { compte: cx.compte_externe, groupe: fait.groupe!, nom, objectif: "WEBSITE_VISIT",
        ciblage: t.criteres, quotidienCentimes: 1000, devise: cx.devise ?? "EUR", debut, fin, organisation: cx.organisation! })), (id) => `créée en brouillon (n° ${id}), 10 €/jour, visites du site`))) return;
      const vignette = visuel ? await essayer("visuel", () => li.televerserImage(jeton, cx.organisation!, visuel), () => "image téléversée au nom de la page") : (noter("visuel", true, "aucun visuel de la Rédaction : annonce sans image"), null);
      if (!(await essayer("annonce", async () => (fait.creation = await li.creerCreation(jeton, { compte: cx.compte_externe, campagne: fait.campagne!, organisation: cx.organisation!,
        texte: "Essai technique de BH : cette annonce n'est jamais diffusée.", titre: "Essai BH", description: "Essai", lien: lienSuivi(cx.page_arrivee!, "essai-bh"), vignette })),
        (id) => `créée en brouillon (n° ${id})${vignette ? ", avec visuel" : ""}`))) return;
      await essayer("relecture chez LinkedIn", async () => {
        const [k, gr, cr] = [await li.lireCampagne(jeton, cx.compte_externe, fait.campagne!), await li.lireGroupe(jeton, cx.compte_externe, fait.groupe!), await li.lireCreation(jeton, cx.compte_externe, fait.creation!)];
        fait.post = cr.content?.reference;
        if (k.status !== "DRAFT" || gr.status !== "DRAFT" || cr.intendedStatus !== "DRAFT" || cr.isServing) throw new Error(`état inattendu : campagne ${k.status}, groupe ${gr.status}, annonce ${cr.intendedStatus}`);
        return `campagne ${k.status}, groupe ${gr.status} (plafond ${gr.totalBudget?.amount} ${gr.totalBudget?.currencyCode}), annonce ${cr.intendedStatus}, budget ${k.dailyBudget?.amount} ${k.dailyBudget?.currencyCode}/jour, `
          + `${k.targetingCriteria?.include?.and?.length ?? 0} critères de ciblage, ${k.politicalIntent === "NOT_POLITICAL" ? "déclarée non politique" : `politique : ${k.politicalIntent}`}, page ${k.associatedEntity === cx.organisation ? "conforme" : k.associatedEntity}`;
      }, (x) => x);
      await essayer("lecture des statistiques", () => li.statistiques(jeton, fait.campagne!, new Date()), (j) => `acceptée (${j.length} jour de données, normal pour un brouillon)`);
    } finally {
      const sup: string[] = [];
      try {
        if (fait.creation) { await li.supprimerCreation(jeton, cx.compte_externe, fait.creation); sup.push("annonce"); }
        if (fait.campagne) { await li.supprimerCampagne(jeton, cx.compte_externe, fait.campagne); sup.push("campagne"); }
        if (fait.groupe) { await li.supprimerGroupe(jeton, cx.compte_externe, fait.groupe); sup.push("groupe"); }
        if (fait.post) { await li.supprimerPublication(jeton, fait.post).then(() => sup.push("publication sombre")).catch(() => sup.push("publication sombre non supprimée (invisible, sans effet)")); }
        else if (fait.creation) sup.push("publication sombre laissée chez LinkedIn (invisible sur la page, sans annonce : jamais diffusée)");
        nettoye = true;
        noter("suppression", true, sup.length ? `supprimés chez LinkedIn : ${sup.join(", ")}` : "rien à supprimer");
      } catch (e) { noter("suppression", false, `${(e as Error).message.slice(0, 300)} — déjà supprimés : ${sup.join(", ") || "rien"} ; supprimez le reste dans Campaign Manager (brouillons « ${nom} »)`); }
    }
  }

  async function google(jeton: string) {
    let fait: g.ObjetsGoogle = {};
    const fuseau = cx.comptes_disponibles.find((x) => x.id === cx.compte_externe)?.fuseau ?? "Europe/Paris";
    try {
      const t = await essayer("ciblage", () => g.traduireCiblageGoogle(jeton, cx.compte_externe, { zones: ["France", "Bretagne"], langues: ["français"] }),
        (r) => r.introuvables.length ? `introuvables : ${r.introuvables.join(", ")}` : `traduit : zones ${r.libelles.zones.join(" / ")} ; langue ${r.libelles.langues.join(" / ")}`);
      if (!t || t.introuvables.length) return;
      await essayer("campagne, groupe, mots-clés, annonce", async () => (fait = await g.creerCampagneGoogle(jeton, { client: cx.compte_externe, nom, quotidienCentimes: 100, debut, fin, fuseau, ciblage: t,
        motsCles: [{ texte: "essai bh technique", correspondance: "exacte" }], negatifs: ["gratuit"],
        annonces: [{ titres: ["Essai technique BH", "Annonce jamais diffusée", "Vérification du compte"], descriptions: ["Essai technique de BH : cette annonce n'est jamais diffusée.", "Campagne en pause, supprimée aussitôt."],
          url: lienSuivi(cx.page_arrivee!, "essai-bh", "google") }] }, {}, async (x) => { fait = x; })),
        (x) => `créés, campagne EN PAUSE (${x.annonces ?? 0} annonce)`);
      if (fait.campagne) {
        await essayer("relecture chez Google", async () => {
          const d = await g.detailCampagneGoogle(jeton, cx.compte_externe, fait.campagne!);
          if (d.statut !== "PAUSED") throw new Error(`campagne dans l'état ${d.statut}, attendu PAUSED`);
          return `campagne ${d.statut} (${d.type}), ${d.quotidien_eur} €/jour, ${d.lieux} zones, ${d.langues} langue, ${d.mots_cles} mot-clé, ${d.annonces} annonce`;
        }, (x) => x);
        await essayer("lecture des statistiques", () => g.statistiquesGoogle(jeton, cx.compte_externe, fait.campagne!, new Date(), fuseau), (j) => `acceptée (${j.length} jour de données, normal pour une campagne en pause)`);
      }
    } finally {
      try { await g.supprimerCampagneGoogle(jeton, cx.compte_externe, fait); nettoye = true; noter("suppression", true, fait.campagne ? "campagne et budget supprimés chez Google" : fait.budget ? "budget (créé avant le refus) supprimé chez Google" : "rien à supprimer"); }
      catch (e) { noter("suppression", false, `${(e as Error).message.slice(0, 300)} ; supprimez « ${nom} » dans Google Ads (elle est en pause)`); }
    }
  }

  async function chatgpt(jeton: string) {
    let fait: o.ObjetsChatgpt = {};
    try {
      await essayer("compte", () => o.compteChatgpt(jeton), (a) => `${a.nom}, ${a.devise}, état ${a.statut}${a.revue ? `, revue OpenAI : ${a.revue}` : ""}`);
      await essayer("campagne, groupe, annonce", async () => (fait = await o.creerCampagneChatgpt(jeton, { nom, totalCentimes: 100, pays: o.traduireZones(["France"]).pays,
        sujets: ["visibilité de mon entreprise dans les assistants IA"], cpcMaxCentimes: 50, utmCampagne: "essai-bh",
        annonces: [{ titre: "Essai technique BH", texte: "Essai technique : cette annonce n'est jamais diffusée.", url: cx.page_arrivee! }], visuel }, {}, async (x) => { fait = x; })),
        (x) => `créés EN PAUSE (campagne ${x.campagne}, ${x.annonces?.length ?? 0} annonce${x.image ? ", avec visuel" : ""}), plafond à vie 1 €`);
      if (fait.campagne) await essayer("relecture chez OpenAI", async () => {
        const c = await o.lireCampagneChatgpt(jeton, fait.campagne!);
        const gr = fait.groupe ? await o.lireGroupeChatgpt(jeton, fait.groupe) : null;
        const ad = fait.annonces?.[0] ? await o.lireAnnonceChatgpt(jeton, fait.annonces[0]) : null;
        if (c.status !== "paused") throw new Error(`campagne dans l'état ${c.status}, attendu paused`);
        return `campagne ${c.status}, plafond à vie ${(c.budget?.lifetime_spend_limit_micros ?? 0) / 1e6} €, pays ${c.targeting?.locations?.countries?.join(", ") || "non renvoyés par OpenAI"}, groupe ${gr?.status ?? "?"} (${gr?.context_hints?.length ?? 0} sujet), annonce ${ad?.status ?? "?"}`;
      }, (x) => x);
      if (fait.campagne) await essayer("lecture des statistiques", () => o.statistiquesChatgpt(jeton, fait.campagne!, new Date()), (j) => `acceptée (${j.length} jour de données)`);
    } finally {
      try { if (fait.campagne) await o.archiverChatgpt(jeton, fait.campagne); nettoye = true; noter("suppression", true, fait.campagne ? "campagne archivée chez OpenAI (définitif, ne diffuse jamais)" : "rien à supprimer"); }
      catch (e) { noter("suppression", false, `${(e as Error).message.slice(0, 300)} ; archivez « ${nom} » dans Ads Manager (elle est en pause)`); }
    }
  }

  async function fin_(): Promise<RapportEssai> {
    const r: RapportEssai = { regie: f, ok: etapes.every((e) => e.ok) && etapes.some((e) => e.etape === "suppression"), etapes, nettoye, le: new Date().toISOString() };
    await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: `connexion.${f}.essai`, metadonnees: r as never });
    await sql`update mkt.connexions set dernier_essai = ${sql.json(r as never)} where id = ${cx.id}`;
    return r;
  }
}
