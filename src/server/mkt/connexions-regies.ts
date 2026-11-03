import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { coffreDisponible } from "./coffre";
import * as li from "./regie-linkedin";
import * as g from "./regie-google";
import * as o from "./regie-chatgpt";
import { garderJetons, jetonValide, type Jetons } from "./jetons-regies";
import { ErreurRegie } from "./regie-commun";

/**
 * Connexion d'une direction à son compte publicitaire LinkedIn réel : autorisation chez LinkedIn
 * (OAuth), choix du compte publicitaire, page d'arrivée des annonces, déconnexion. Une seule
 * connexion réelle par direction et par régie ; tant qu'elle n'est pas active, la régie reste simulée.
 */
type Sql = postgres.Sql | postgres.TransactionSql;
export type Fournisseur = "linkedin_ads" | "google_ads" | "chatgpt_ads";

interface CompteRegie { id: string; nom: string; devise: string; organisation: string | null; statut: string; fuseau?: string; page?: string | null }
/** Ce qui change d'une régie à l'autre ; tout le reste (état, jetons, choix, déconnexion) est commun. */
const REGIES: Record<Fournisseur, { nom: string; configure: () => boolean; url: (etat: string) => string;
  echanger: (code: string) => Promise<Jetons>; comptes: (jeton: string) => Promise<CompteRegie[]>; page: boolean }> = {
  linkedin_ads: { nom: "LinkedIn Ads", configure: li.linkedinConfigure, url: li.urlAutorisation, echanger: li.echangerCode, comptes: li.comptes, page: true },
  google_ads: { nom: "Google Ads", configure: g.googleConfigure, url: g.urlAutorisationGoogle, echanger: g.echangerCodeGoogle, comptes: g.comptesGoogle, page: false },
  // ChatGPT Ads : pas d'autorisation OAuth, une clé API par compte publicitaire (voir connecterCle).
  chatgpt_ads: { nom: "ChatGPT Ads", configure: () => true, url: () => { throw new ErreurMetier("ChatGPT Ads se connecte par clé API"); },
    echanger: () => { throw new ErreurMetier("ChatGPT Ads se connecte par clé API"); }, comptes: async () => [], page: false },
};
export const regieConfiguree = (f: Fournisseur) => REGIES[f].configure();

export interface EtatConnexion {
  id: string; fournisseur: Fournisseur; statut: string; libelle: string; compte_externe: string; devise: string | null; organisation: string | null;
  page_arrivee: string | null; maj_le: Date; jeton_expire_le: Date | null; renouvellement_expire_le: Date | null; derniere_erreur: string | null;
  comptes_disponibles: CompteRegie[]; dernier_essai: import("./essai-regies").RapportEssai | null;
}

export async function connexionLive(sql: Sql, dep: string, fournisseur = "linkedin_ads"): Promise<EtatConnexion | null> {
  const [c] = await sql`select id, fournisseur, statut, libelle, compte_externe, devise, organisation, page_arrivee, maj_le, jeton_expire_le, renouvellement_expire_le, derniere_erreur, comptes_disponibles, dernier_essai
                        from mkt.connexions where departement_id = ${dep} and fournisseur = ${fournisseur} and mode = 'live' and statut <> 'revoquee' limit 1`;
  return (c as unknown as EtatConnexion) ?? null;
}

/** Première étape : l'adresse de LinkedIn où le propriétaire autorise l'application. */
export async function demarrerConnexion(user: Pick<SessionUser, "id">, dep: string, sql: Sql = sysSql(), fournisseur: Fournisseur = "linkedin_ads"): Promise<string> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const R = REGIES[fournisseur];
  if (!R.configure()) throw new ErreurMetier(`${R.nom} n'est pas encore configuré sur le serveur (clés absentes)`);
  if (!coffreDisponible()) throw new ErreurMetier("la clé de chiffrement des jetons n'est pas configurée sur le serveur");
  const etat = li.nouvelEtat();
  await sql`delete from mkt.oauth_etats where cree_le < now() - interval '15 minutes'`;
  await sql`insert into mkt.oauth_etats (etat, departement_id, fournisseur, utilisateur_id) values (${etat}, ${dep}, ${fournisseur}, ${user.id})`;
  return R.url(etat);
}

/**
 * Retour de LinkedIn : l'état doit être celui émis il y a moins de 15 minutes pour le même
 * utilisateur (sinon refus) ; le code est échangé contre les jetons, gardés chiffrés ; les comptes
 * publicitaires gérables sont listés. S'il n'y en a qu'un, il est choisi d'office.
 */
export async function terminerConnexion(userId: string, etat: string, code: string, sql: postgres.Sql = sysSql()): Promise<{ soc: string; statut: string }> {
  const [e] = await sql`delete from mkt.oauth_etats where etat = ${etat} returning departement_id, utilisateur_id, cree_le, fournisseur`;
  if (!e || e.utilisateur_id !== userId || new Date(e.cree_le).getTime() < Date.now() - 15 * 60_000) throw new ErreurMetier("demande de connexion expirée ou inconnue : recommencez depuis la page Campagnes");
  const dep = e.departement_id as string;
  if (!(await peutGerer(userId, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const [{ societe_code: soc }] = await sql`select societe_code from mkt.departements where id = ${dep}`;
  const f = e.fournisseur as Fournisseur;
  const R = REGIES[f];
  const jetons = await R.echanger(code);
  const comptes = await R.comptes(jetons.access_token);

  const id = await sql.begin(async (tx) => {
    const [deja] = await tx`select id from mkt.connexions where departement_id = ${dep} and fournisseur = ${f} and mode = 'live' and statut <> 'revoquee' for update`;
    const [c] = deja
      ? await tx`update mkt.connexions set comptes_disponibles = ${tx.json(comptes as never)}, connecte_par = ${userId}, maj_le = now(),
                   statut = case when statut = 'a_reconnecter' and compte_externe <> 'a-choisir' then 'active' else statut end where id = ${deja.id} returning id`
      : await tx`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle, statut, comptes_disponibles, connecte_par)
                 values (${dep}, ${f}, 'live', 'a-choisir', ${`Compte ${R.nom} (à choisir)`}, 'a_choisir', ${tx.json(comptes as never)}, ${userId}) returning id`;
    await garderJetons(tx, c.id, jetons);
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: userId, action: `connexion.${f}.autorisee`, metadonnees: { comptes: comptes.length } });
    return c.id as string;
  });
  const cx = await connexionLive(sql, dep, f);
  // Reconnexion d'un compte déjà choisi : il doit toujours figurer parmi les comptes autorisés.
  if (cx && cx.compte_externe !== "a-choisir" && !comptes.some((x) => x.id === cx.compte_externe)) {
    await sql`update mkt.connexions set statut = 'a_choisir', derniere_erreur = 'le compte choisi n''est plus accessible avec ce profil' where id = ${id}`;
    return { soc, statut: "a_choisir" };
  }
  if (cx?.statut === "a_choisir" && comptes.length === 1 && comptes[0].statut === "ACTIVE" && (!R.page || comptes[0].organisation)) { await choisirCompte({ id: userId }, dep, comptes[0].id, sql, f); return { soc, statut: "active" }; }
  return { soc, statut: cx?.statut ?? "a_choisir" };
}

export async function choisirCompte(user: Pick<SessionUser, "id">, dep: string, compteId: string, sql: Sql = sysSql(), f: Fournisseur = "linkedin_ads"): Promise<void> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const R = REGIES[f];
  const cx = await connexionLive(sql, dep, f);
  if (!cx) throw new ErreurMetier(`aucun compte ${R.nom} connecté`);
  const c = cx.comptes_disponibles.find((x) => x.id === compteId);
  if (!c) throw new ErreurMetier("ce compte publicitaire n'est pas accessible avec le profil connecté");
  if (c.statut === "NON_ACTIVE") throw new ErreurMetier(`ce compte n'est pas encore activé chez ${R.nom} : terminez sa configuration (facturation), puis « Rechercher à nouveau »`);
  if (c.statut !== "ACTIVE") throw new ErreurMetier(`ce compte publicitaire est « ${c.statut} » chez ${R.nom} : il doit être actif (moyen de paiement enregistré)`);
  if (R.page && !c.organisation) throw new ErreurMetier("ce compte publicitaire n'est rattaché à aucune page entreprise : rattachez-le à la page dans Campaign Manager");
  const [{ site }] = await sql`select s.site from mkt.departements d join hub.societes s on s.code = d.societe_code where d.id = ${dep}`;
  const pageParDefaut = site ? `https://${String(site).replace(/^https?:\/\//, "").replace(/\/$/, "")}/` : null;
  await sql`update mkt.connexions set compte_externe = ${c.id}, libelle = ${`${c.nom} (${R.nom}, compte ${c.id})`}, devise = ${c.devise},
              organisation = ${c.organisation}, statut = 'active', page_arrivee = coalesce(page_arrivee, ${pageParDefaut}), derniere_erreur = null,
              dernier_essai = case when compte_externe = ${c.id} then dernier_essai end, maj_le = now()
            where id = ${cx.id}`;
  await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: `connexion.${f}.compte_choisi`, metadonnees: { compte: c.id, nom: c.nom } });
}

/**
 * Relit chez la régie les comptes publicitaires accessibles, avec l'autorisation déjà donnée (sans
 * repasser par la régie) : utile quand le compte vient d'être créé. S'il n'y en a qu'un et qu'aucun
 * n'est encore choisi, il est choisi d'office. Rend le nombre de comptes trouvés.
 */
export async function actualiserComptes(user: Pick<SessionUser, "id">, dep: string, sql: Sql = sysSql(), f: Fournisseur = "linkedin_ads"): Promise<number> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const R = REGIES[f];
  const cx = await connexionLive(sql, dep, f);
  if (!cx || f === "chatgpt_ads") throw new ErreurMetier(`aucune autorisation ${R.nom} à relire : connectez le compte`);
  let comptes: CompteRegie[];
  try { comptes = await R.comptes(await jetonValide(sql, cx.id)); }
  catch (e) { if (e instanceof ErreurRegie) throw new ErreurMetier(`${R.nom} ne répond pas à la lecture des comptes (${e.message}) : reconnectez le compte`); throw e; }
  await sql`update mkt.connexions set comptes_disponibles = ${sql.json(comptes as never)}, maj_le = now() where id = ${cx.id}`;
  await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: `connexion.${f}.comptes_relus`, metadonnees: { comptes: comptes.length } });
  if (cx.statut === "a_choisir" && comptes.length === 1 && comptes[0].statut === "ACTIVE" && (!R.page || comptes[0].organisation)) await choisirCompte(user, dep, comptes[0].id, sql, f);
  return comptes.length;
}

export async function reglerPageArrivee(user: Pick<SessionUser, "id">, dep: string, url: string, sql: Sql = sysSql(), f: Fournisseur = "linkedin_ads"): Promise<void> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new ErreurMetier("adresse invalide"); }
  if (u.protocol !== "https:") throw new ErreurMetier("la page d'arrivée doit être en https");
  const cx = await connexionLive(sql, dep, f);
  if (!cx) throw new ErreurMetier(`aucun compte ${REGIES[f].nom} connecté`);
  await sql`update mkt.connexions set page_arrivee = ${u.toString()}, maj_le = now() where id = ${cx.id}`;
}

/** Déconnexion : les jetons sont effacés. Refusée tant qu'une campagne réelle tourne (l'arrêter d'abord). */
export async function deconnecter(user: Pick<SessionUser, "id">, dep: string, sql: Sql = sysSql(), f: Fournisseur = "linkedin_ads"): Promise<void> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const cx = await connexionLive(sql, dep, f);
  if (!cx) return;
  const [actives] = await sql`select count(*)::int as n from mkt.campagnes where connexion_id = ${cx.id} and statut in ('approuvee', 'brouillon', 'active')`;
  if (actives.n) throw new ErreurMetier("une campagne réelle est en cours : arrêtez-la avant de déconnecter le compte");
  await sql`update mkt.connexions set statut = 'revoquee', jetons_chiffres = null, maj_le = now() where id = ${cx.id}`;
  await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: `connexion.${f}.deconnectee` });
}

/**
 * ChatGPT Ads : la clé API du compte publicitaire de la marque est vérifiée aussitôt (lecture du
 * compte, sans rien créer), puis gardée chiffrée sur la connexion de la direction. Elle n'est
 * plus jamais affichée ; la remplacer reprend le même chemin.
 */
export async function connecterCle(user: Pick<SessionUser, "id">, dep: string, cle: string, sql: postgres.Sql = sysSql()): Promise<void> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  if (!coffreDisponible()) throw new ErreurMetier("la clé de chiffrement des jetons n'est pas configurée sur le serveur");
  const k = cle.trim();
  if (k.length < 20 || /\s/.test(k)) throw new ErreurMetier("clé API invalide (collez la clé complète, sans espace)");
  let c: o.CompteChatgpt;
  try { c = await o.compteChatgpt(k); } catch (e) { throw new ErreurMetier(`clé refusée par OpenAI : ${(e as Error).message}`); }
  const [{ site }] = await sql`select s.site from mkt.departements d join hub.societes s on s.code = d.societe_code where d.id = ${dep}`;
  const pageParDefaut = site ? `https://${String(site).replace(/^https?:\/\//, "").replace(/\/$/, "")}/` : null;
  await sql.begin(async (tx) => {
    const [deja] = await tx`select id from mkt.connexions where departement_id = ${dep} and fournisseur = 'chatgpt_ads' and mode = 'live' and statut <> 'revoquee' for update`;
    const [x] = deja
      ? await tx`update mkt.connexions set compte_externe = ${c.id}, libelle = ${`${c.nom} (ChatGPT Ads, compte ${c.id})`}, devise = ${c.devise}, statut = 'active',
                   comptes_disponibles = ${tx.json([c] as never)}, connecte_par = ${user.id}, derniere_erreur = null, maj_le = now() where id = ${deja.id} returning id`
      : await tx`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle, statut, devise, comptes_disponibles, connecte_par, page_arrivee)
                 values (${dep}, 'chatgpt_ads', 'live', ${c.id}, ${`${c.nom} (ChatGPT Ads, compte ${c.id})`}, 'active', ${c.devise}, ${tx.json([c] as never)}, ${user.id}, ${pageParDefaut})
                 returning id`;
    // Une clé API n'expire pas : échéance lointaine, jamais renouvelée automatiquement.
    await garderJetons(tx, x.id, { access_token: k, expires_in: 10 * 365 * 86400 });
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "connexion.chatgpt_ads.cle", metadonnees: { compte: c.id, nom: c.nom, revue: c.revue } });
  });
}

/** Nom de campagne tel qu'il voyage dans les liens (utm_campaign) : lisible, suivi de l'identifiant court. */
export function codeCampagne(nom: string, id?: string): string {
  const lisible = nom.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return id ? `${lisible.slice(0, 50).replace(/-$/, "")}-${id.replace(/-/g, "").slice(0, 8)}` : lisible.slice(0, 60);
}

/**
 * Ajoute les paramètres de suivi (UTM) à la page d'arrivée d'une campagne. Avec l'identifiant de
 * la campagne, un lead du site est rattaché sans ambiguïté (deux campagnes peuvent porter le même nom).
 */
export function lienSuivi(page: string, campagne: string, source: "linkedin" | "google" = "linkedin", id?: string): string {
  const u = new URL(page);
  u.searchParams.set("utm_source", source);
  u.searchParams.set("utm_medium", source === "google" ? "cpc" : "paid");
  u.searchParams.set("utm_campaign", codeCampagne(campagne, id));
  return u.toString();
}
