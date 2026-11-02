import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { coffreDisponible } from "./coffre";
import * as li from "./regie-linkedin";

/**
 * Connexion d'une direction à son compte publicitaire LinkedIn réel : autorisation chez LinkedIn
 * (OAuth), choix du compte publicitaire, page d'arrivée des annonces, déconnexion. Une seule
 * connexion réelle par direction et par régie ; tant qu'elle n'est pas active, la régie reste simulée.
 */
type Sql = postgres.Sql | postgres.TransactionSql;

export interface EtatConnexion {
  id: string; statut: string; libelle: string; compte_externe: string; devise: string | null; organisation: string | null;
  page_arrivee: string | null; jeton_expire_le: Date | null; renouvellement_expire_le: Date | null; derniere_erreur: string | null;
  comptes_disponibles: li.CompteLinkedin[];
}

export async function connexionLive(sql: Sql, dep: string, fournisseur = "linkedin_ads"): Promise<EtatConnexion | null> {
  const [c] = await sql`select id, statut, libelle, compte_externe, devise, organisation, page_arrivee, jeton_expire_le, renouvellement_expire_le, derniere_erreur, comptes_disponibles
                        from mkt.connexions where departement_id = ${dep} and fournisseur = ${fournisseur} and mode = 'live' and statut <> 'revoquee' limit 1`;
  return (c as unknown as EtatConnexion) ?? null;
}

/** Première étape : l'adresse de LinkedIn où le propriétaire autorise l'application. */
export async function demarrerConnexion(user: Pick<SessionUser, "id">, dep: string, sql: Sql = sysSql()): Promise<string> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  if (!li.linkedinConfigure()) throw new ErreurMetier("l'application LinkedIn n'est pas encore configurée sur le serveur (clés absentes)");
  if (!coffreDisponible()) throw new ErreurMetier("la clé de chiffrement des jetons n'est pas configurée sur le serveur");
  const etat = li.nouvelEtat();
  await sql`delete from mkt.oauth_etats where cree_le < now() - interval '15 minutes'`;
  await sql`insert into mkt.oauth_etats (etat, departement_id, fournisseur, utilisateur_id) values (${etat}, ${dep}, 'linkedin_ads', ${user.id})`;
  return li.urlAutorisation(etat);
}

/**
 * Retour de LinkedIn : l'état doit être celui émis il y a moins de 15 minutes pour le même
 * utilisateur (sinon refus) ; le code est échangé contre les jetons, gardés chiffrés ; les comptes
 * publicitaires gérables sont listés. S'il n'y en a qu'un, il est choisi d'office.
 */
export async function terminerConnexion(userId: string, etat: string, code: string, sql: postgres.Sql = sysSql()): Promise<{ soc: string; statut: string }> {
  const [e] = await sql`delete from mkt.oauth_etats where etat = ${etat} returning departement_id, utilisateur_id, cree_le`;
  if (!e || e.utilisateur_id !== userId || new Date(e.cree_le).getTime() < Date.now() - 15 * 60_000) throw new ErreurMetier("demande de connexion expirée ou inconnue : recommencez depuis la page Campagnes");
  const dep = e.departement_id as string;
  if (!(await peutGerer(userId, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const [{ societe_code: soc }] = await sql`select societe_code from mkt.departements where id = ${dep}`;
  const jetons = await li.echangerCode(code);
  const comptes = await li.comptes(jetons.access_token);

  const id = await sql.begin(async (tx) => {
    const [deja] = await tx`select id from mkt.connexions where departement_id = ${dep} and fournisseur = 'linkedin_ads' and mode = 'live' and statut <> 'revoquee' for update`;
    const [c] = deja
      ? await tx`update mkt.connexions set comptes_disponibles = ${tx.json(comptes as never)}, connecte_par = ${userId}, maj_le = now(),
                   statut = case when statut = 'a_reconnecter' and compte_externe <> 'a-choisir' then 'active' else statut end where id = ${deja.id} returning id`
      : await tx`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle, statut, comptes_disponibles, connecte_par)
                 values (${dep}, 'linkedin_ads', 'live', 'a-choisir', 'Compte LinkedIn Ads (à choisir)', 'a_choisir', ${tx.json(comptes as never)}, ${userId}) returning id`;
    await li.garderJetons(tx, c.id, jetons);
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: userId, action: "connexion.linkedin.autorisee", metadonnees: { comptes: comptes.length } });
    return c.id as string;
  });
  const cx = await connexionLive(sql, dep);
  // Reconnexion d'un compte déjà choisi : il doit toujours figurer parmi les comptes autorisés.
  if (cx && cx.compte_externe !== "a-choisir" && !comptes.some((x) => x.id === cx.compte_externe)) {
    await sql`update mkt.connexions set statut = 'a_choisir', derniere_erreur = 'le compte choisi n''est plus accessible avec ce profil LinkedIn' where id = ${id}`;
    return { soc, statut: "a_choisir" };
  }
  if (cx?.statut === "a_choisir" && comptes.length === 1) { await choisirCompte({ id: userId }, dep, comptes[0].id, sql); return { soc, statut: "active" }; }
  return { soc, statut: cx?.statut ?? "a_choisir" };
}

export async function choisirCompte(user: Pick<SessionUser, "id">, dep: string, compteId: string, sql: Sql = sysSql()): Promise<void> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const cx = await connexionLive(sql, dep);
  if (!cx) throw new ErreurMetier("aucun compte LinkedIn connecté");
  const c = cx.comptes_disponibles.find((x) => x.id === compteId);
  if (!c) throw new ErreurMetier("ce compte publicitaire n'est pas accessible avec le profil connecté");
  if (c.statut !== "ACTIVE") throw new ErreurMetier(`ce compte publicitaire est « ${c.statut} » chez LinkedIn : il doit être actif (moyen de paiement enregistré)`);
  if (!c.organisation) throw new ErreurMetier("ce compte publicitaire n'est rattaché à aucune page entreprise : rattachez-le à la page dans Campaign Manager");
  const [{ site }] = await sql`select s.site from mkt.departements d join hub.societes s on s.code = d.societe_code where d.id = ${dep}`;
  const pageParDefaut = site ? `https://${String(site).replace(/^https?:\/\//, "").replace(/\/$/, "")}/` : null;
  await sql`update mkt.connexions set compte_externe = ${c.id}, libelle = ${`${c.nom} (LinkedIn Ads, compte ${c.id})`}, devise = ${c.devise},
              organisation = ${c.organisation}, statut = 'active', page_arrivee = coalesce(page_arrivee, ${pageParDefaut}), derniere_erreur = null, maj_le = now()
            where id = ${cx.id}`;
  await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "connexion.linkedin.compte_choisi", metadonnees: { compte: c.id, nom: c.nom } });
}

export async function reglerPageArrivee(user: Pick<SessionUser, "id">, dep: string, url: string, sql: Sql = sysSql()): Promise<void> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new ErreurMetier("adresse invalide"); }
  if (u.protocol !== "https:") throw new ErreurMetier("la page d'arrivée doit être en https");
  const cx = await connexionLive(sql, dep);
  if (!cx) throw new ErreurMetier("aucun compte LinkedIn connecté");
  await sql`update mkt.connexions set page_arrivee = ${u.toString()}, maj_le = now() where id = ${cx.id}`;
}

/** Déconnexion : les jetons sont effacés. Refusée tant qu'une campagne réelle tourne (l'arrêter d'abord). */
export async function deconnecter(user: Pick<SessionUser, "id">, dep: string, sql: Sql = sysSql()): Promise<void> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const cx = await connexionLive(sql, dep);
  if (!cx) return;
  const [actives] = await sql`select count(*)::int as n from mkt.campagnes where connexion_id = ${cx.id} and statut in ('approuvee', 'brouillon', 'active')`;
  if (actives.n) throw new ErreurMetier("une campagne réelle est en cours : arrêtez-la avant de déconnecter le compte");
  await sql`update mkt.connexions set statut = 'revoquee', jetons_chiffres = null, maj_le = now() where id = ${cx.id}`;
  await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "connexion.linkedin.deconnectee" });
}

/** Ajoute les paramètres de suivi (UTM) à la page d'arrivée d'une campagne. */
export function lienSuivi(page: string, campagne: string): string {
  const u = new URL(page);
  u.searchParams.set("utm_source", "linkedin");
  u.searchParams.set("utm_medium", "paid");
  u.searchParams.set("utm_campaign", campagne.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60));
  return u.toString();
}
