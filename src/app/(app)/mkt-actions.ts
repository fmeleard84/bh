"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import { sysSql } from "@/server/db";
import { decrireDepuisSite, type DescriptionSite } from "@/server/mkt/description-site";
import { creerDepartement, ErreurDroit, ErreurMetier, peutGerer, reinitialiser, reprendre, suspendre } from "@/server/mkt/departements";
import { envoyerMessage, validerProfil } from "@/server/mkt/conversation";
import { composerReponses } from "@/server/mkt/a-faire";
import { signaler } from "@/server/mkt/evenements";
import { demanderModifications, refuserStrategie, revoirStrategie, validerStrategie } from "@/server/mkt/strategie";
import { creerCibleProposee, deciderContenu } from "@/server/mkt/equipe";
import { approuverCampagne, arreterCampagne, basculerEnReel, refuserCampagne } from "@/server/mkt/campagnes";
import { plafonds, PORTEES, reglerPlafond } from "@/server/mkt/plafonds-pub";
import { essaiRegie } from "@/server/mkt/essai-regies";
import { creerCleEntree } from "@/server/mkt/entree-leads";
import { actualiserComptes, choisirCompte, connecterCle, deconnecter, reglerPageArrivee, type Fournisseur } from "@/server/mkt/connexions-regies";
import { deciderSujets } from "@/server/mkt/redaction";
import { ajouterLead, deplacerLead, ETAPES, trierLeads, type Etape } from "@/server/mkt/leads";
import { appliquerReallocations, demanderAnalyse, refuserReallocations } from "@/server/mkt/analyse";

/** Actions de la direction marketing. Les droits sont vérifiés dans src/server/mkt, pas ici. */
export interface EtatFormulaire { erreur?: string; envoye?: number }

const texte = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function creerDepartementAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const choix = texte(f, "societe");
  let code: string;
  try {
    const id = await creerDepartement(user, {
      societe: choix && choix !== "__nouvelle" ? { code: choix } : { nom: texte(f, "nom"), site: texte(f, "site"), presentation: texte(f, "presentation") },
      secteur: texte(f, "secteur"), objectifs: texte(f, "objectifs"), description: texte(f, "description") || texte(f, "presentation"),
      accent: texte(f, "accent") || undefined,
    });
    [{ societe_code: code }] = await sysSql()`select societe_code from mkt.departements where id = ${id}`;
    // Le directeur prend son poste : premier tour (présentation, premières questions, audit s'il en sait assez).
    await signaler(id, "departement_cree", {});
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  // On entre directement dans la conversation : c'est là que le directeur se présente et pose ses questions.
  redirect(`/s/${code}/direction`);
}

/** Description proposée depuis le site de la marque (formulaire de création) : le propriétaire la relit avant de valider. */
export async function decrireSiteAction(site: string): Promise<{ erreur?: string } & Partial<DescriptionSite>> {
  await requireUser();
  if (!site.trim()) return { erreur: "Indiquez l'adresse du site de la marque." };
  try {
    return await decrireDepuisSite(site);
  } catch (e) {
    return { erreur: (e as Error).message || "Le site n'a pas pu être analysé." };
  }
}

export async function suspendreAction(f: FormData) {
  const user = await requireUser();
  await suspendre(user, texte(f, "departement"), texte(f, "motif") || "suspendu depuis l'interface");
  revalidatePath("/", "layout");
}

export async function reprendreAction(f: FormData) {
  const user = await requireUser();
  await reprendre(user, texte(f, "departement"));
  revalidatePath("/", "layout");
}

export async function envoyerMessageAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  try {
    const enregistre = await envoyerMessage(user, texte(f, "departement"), texte(f, "contenu"), undefined, texte(f, "jeton"));
    // Jamais de perte silencieuse : un envoi pris pour un doublon le dit.
    if (!enregistre) return { erreur: "Ce message était déjà enregistré : l'envoi en double a été ignoré.", envoye: Date.now() };
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Formulaire « Vos réponses » : questions, hypothèses et compléments du profil, envoyés en un seul message au directeur. */
export async function repondreAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const tous = (k: string) => f.getAll(k).map((x) => String(x));
  const [qt, qr, ct, cv, ht, hv, hc] = ["q_texte", "q_reponse", "c_champ", "c_texte", "h_texte", "h_verdict", "h_correction"].map(tous);
  const contenu = composerReponses({
    questions: qt.map((texte, i) => ({ texte, reponse: qr[i] ?? "" })),
    complements: ct.map((champ, i) => ({ champ, texte: cv[i] ?? "" })),
    hypotheses: ht.map((texte, i) => ({ texte, verdict: hv[i] as "juste" | "faux", correction: hc[i] ?? "" })).filter((h) => h.verdict === "juste" || h.verdict === "faux"),
  });
  if (!contenu) return { erreur: "Aucune réponse à envoyer : écrivez au moins une réponse." };
  try {
    const enregistre = await envoyerMessage(user, texte(f, "departement"), contenu, undefined, texte(f, "jeton"));
    if (!enregistre) return { erreur: "Ces réponses étaient déjà enregistrées : l'envoi en double a été ignoré.", envoye: Date.now() };
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

export async function validerProfilAction(f: FormData) {
  const user = await requireUser();
  await validerProfil(user, texte(f, "departement"));
  revalidatePath("/", "layout");
}

export async function reinitialiserAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const dep = texte(f, "departement");
  try {
    await reinitialiser(user, dep);
    await signaler(dep, "departement_cree", { reinitialise: true });
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/s/${texte(f, "societe")}/direction`);
}

/** Décision du propriétaire sur une stratégie proposée : valider, demander des modifications, refuser. */
export async function deciderStrategieAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const id = texte(f, "strategie");
  try {
    const d = texte(f, "decision");
    if (d === "valider") await validerStrategie(user, id);
    else if (d === "modifier") await demanderModifications(user, id, texte(f, "commentaire"));
    else if (d === "refuser") await refuserStrategie(user, id, texte(f, "commentaire"));
    else if (d === "revoir") await revoirStrategie(user, id, texte(f, "commentaire"));
    else return { erreur: "décision inconnue" };
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Plusieurs messages d'un coup : les cochés sont validés (ou refusés), les autres restent à valider. */
export async function deciderContenusAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const ids = f.getAll("contenu").map(String);
  if (!ids.length) return { erreur: "Cochez au moins un message." };
  const d = texte(f, "decision") === "valide" ? "valide" : "refuse";
  try {
    for (const id of ids) await deciderContenu(user, id, d, texte(f, "commentaire"));
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

export async function deciderContenuAction(f: FormData) {
  const user = await requireUser();
  const d = texte(f, "decision");
  await deciderContenu(user, texte(f, "contenu"), d === "valide" ? "valide" : "refuse", texte(f, "commentaire"));
  revalidatePath("/", "layout");
}

export async function creerCibleAction(f: FormData) {
  const user = await requireUser();
  const code = await creerCibleProposee(user, texte(f, "proposition"));
  revalidatePath("/", "layout");
  redirect(`/s/${texte(f, "societe")}/cibles/${code}`);
}

/** Décision du propriétaire sur une campagne : approuver la dépense, refuser, ou arrêter une campagne active. */
export async function deciderCampagneAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const id = texte(f, "campagne");
  try {
    const d = texte(f, "decision");
    if (d === "approuver") await approuverCampagne(user, id, undefined, { nonPolitique: f.get("non_politique") === "on" });
    else if (d === "refuser") await refuserCampagne(user, id, texte(f, "motif"));
    else if (d === "arreter") await arreterCampagne(user, id);
    else if (d === "reel") await basculerEnReel(user, id);
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Calendrier éditorial : les sujets cochés sont approuvés (envoyés à la Rédaction par l'agenda) ou refusés. */
export async function deciderSujetsAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const ids = f.getAll("sujet").map(String).filter(Boolean);
  if (!ids.length) return { erreur: "Cochez au moins un sujet." };
  try {
    await deciderSujets(user, ids, texte(f, "decision") === "approuvee" ? "approuvee" : "refusee");
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Fait avancer un lead (rendez-vous, démo, client, perdu), avec une note et une valeur mensuelle facultatives. */
export async function deplacerLeadAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const etape = texte(f, "etape") as Etape;
  if (!ETAPES.includes(etape)) return { erreur: "Étape inconnue." };
  const v = texte(f, "valeur").replace(",", ".");
  try {
    await deplacerLead(user, texte(f, "lead"), etape, { note: texte(f, "note") || undefined, valeur_mensuelle_eur: v ? Number(v) : undefined });
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Ajoute un lead venu d'ailleurs (appel, salon, formulaire du site…). */
export async function trierLeadsAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  try {
    await trierLeads(user, texte(f, "departement"), f.getAll("lead").map(String), texte(f, "verdict") === "qualifie" ? "qualifie" : "non_qualifie");
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

export async function ajouterLeadAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  try {
    await ajouterLead(user, texte(f, "departement"), { entreprise: texte(f, "entreprise"), contact: texte(f, "contact"), email: texte(f, "email"), source: texte(f, "source"), note: texte(f, "note") });
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Lance une analyse de performance tout de suite. */
export async function demanderAnalyseAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  try {
    await demanderAnalyse(user, texte(f, "departement"));
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Applique ou refuse les réallocations proposées par une analyse. */
export async function deciderAnalyseAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  try {
    if (texte(f, "decision") === "appliquer") await appliquerReallocations(user, texte(f, "analyse"));
    else await refuserReallocations(user, texte(f, "analyse"));
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Compte publicitaire réel (LinkedIn Ads, Google Ads) : choix du compte, page d'arrivée, déconnexion. */
export async function connexionRegieAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const dep = texte(f, "departement");
  try {
    const quoi = texte(f, "action");
    const regie: Fournisseur = (["google_ads", "chatgpt_ads"] as const).find((x) => x === texte(f, "fournisseur")) ?? "linkedin_ads";
    if (quoi === "cle") await connecterCle(user, dep, String(f.get("cle") ?? ""));
    else if (quoi === "choisir") await choisirCompte(user, dep, texte(f, "compte"), undefined, regie);
    else if (quoi === "page") await reglerPageArrivee(user, dep, texte(f, "page"), undefined, regie);
    else if (quoi === "deconnecter") await deconnecter(user, dep, undefined, regie);
    else if (quoi === "essai") {
      const r = await essaiRegie(user, dep, regie);
      revalidatePath("/", "layout");
      return r.ok ? { envoye: Date.now() } : { erreur: "L'essai a révélé un problème : voir le détail ci-dessous." };
    }
    else if (quoi === "actualiser") {
      if (!(await actualiserComptes(user, dep, undefined, regie))) return { erreur: "Toujours aucun compte publicitaire : vérifiez qu'il est bien créé (et, pour Google, rattaché au compte administrateur), puis réessayez." };
    }
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Plafonds publicitaires de la société : le propriétaire fixe maximum et courant, portée par portée. */
export async function reglerPlafondAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const dep = texte(f, "departement");
  const nombre = (k: string) => { const v = texte(f, k).replace(",", "."); return v === "" ? null : Number(v); };
  try {
    const avant = new Map((await plafonds(sysSql(), dep)).map((p) => [p.regie, p]));
    for (const r of PORTEES) {
      const max = nombre(`max_${r}`), cour = nombre(`cour_${r}`);
      if ((max !== null && !(max >= 0)) || (cour !== null && !(cour >= 0))) throw new ErreurMetier("montant invalide");
      const a = avant.get(r);
      if (!a && !max) continue; // ni avant ni maintenant
      // Ligne inchangée : on ne touche à rien (un réglage du directeur n'est pas réattribué au propriétaire).
      if (a && max && a.maximum_cents === Math.round(max * 100) && a.courant_cents === Math.round((cour ?? max) * 100)) continue;
      await reglerPlafond(sysSql(), dep, r, { maximumEur: max, courantEur: cour }, { type: "utilisateur", id: user.id });
    }
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  return { envoye: Date.now() };
}

/** Nouvelle clé d'entrée des leads du site (montrée une seule fois ; l'ancienne cesse de fonctionner). */
export async function cleEntreeLeadsAction(_: EtatFormulaire & { cle?: string }, f: FormData): Promise<EtatFormulaire & { cle?: string }> {
  const user = await requireUser();
  const dep = texte(f, "departement");
  if (!(await peutGerer(user.id, dep))) return { erreur: "droit insuffisant" };
  const cle = await creerCleEntree(sysSql(), dep);
  revalidatePath("/", "layout");
  return { envoye: Date.now(), cle };
}
