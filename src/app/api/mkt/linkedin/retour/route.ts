import { currentUser } from "@/server/auth";
import { sysSql } from "@/server/db";
import { ErreurDroit, ErreurMetier } from "@/server/mkt/departements";
import { terminerConnexion } from "@/server/mkt/connexions-regies";
import { ErreurLinkedin } from "@/server/mkt/regie-linkedin";

export const dynamic = "force-dynamic";

/**
 * Retour de LinkedIn après autorisation (adresse déclarée dans l'application LinkedIn). Le message
 * affiché ensuite sur la page Campagnes dit ce qui s'est passé, sans jamais montrer de jeton.
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const etat = u.searchParams.get("state") ?? "";
  const user = await currentUser();
  if (!user) return Response.redirect(new URL("/login", req.url), 303);
  // Société de la demande, pour revenir au bon endroit même en cas de refus.
  const [e] = etat ? await sysSql()`select d.societe_code from mkt.oauth_etats o join mkt.departements d on d.id = o.departement_id where o.etat = ${etat}` : [];
  const retour = (soc: string, message: string) => Response.redirect(new URL(`/s/${soc}/campagnes?linkedin=${encodeURIComponent(message)}`, req.url), 303);
  const soc = e?.societe_code ?? "";
  const erreur = u.searchParams.get("error");
  if (erreur) {
    if (etat) await sysSql()`delete from mkt.oauth_etats where etat = ${etat}`;
    // Accès à l'API publicitaire pas encore accordé par LinkedIn : les permissions demandées sont refusées.
    const message = /scope/i.test(erreur)
      ? "LinkedIn n'a pas encore accordé l'accès à l'API publicitaire à l'application : réessayez après son email de validation."
      : "Autorisation refusée sur LinkedIn : rien n'a été connecté.";
    return soc ? retour(soc, message) : Response.redirect(new URL("/", req.url), 303);
  }
  try {
    const r = await terminerConnexion(user.id, etat, u.searchParams.get("code") ?? "");
    return retour(r.soc, r.statut === "active" ? "ok" : "choisir");
  } catch (err) {
    if (err instanceof ErreurDroit || err instanceof ErreurMetier || err instanceof ErreurLinkedin) {
      return soc ? retour(soc, `Connexion LinkedIn impossible : ${err.message}`) : new Response(err.message, { status: 400 });
    }
    throw err;
  }
}
