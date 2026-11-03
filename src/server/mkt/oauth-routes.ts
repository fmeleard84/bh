import { currentUser } from "../auth";
import { sysSql } from "../db";
import { departementParSociete, ErreurDroit, ErreurMetier } from "./departements";
import { demarrerConnexion, terminerConnexion, type Fournisseur } from "./connexions-regies";
import { ErreurRegie } from "./regie-commun";
import { urlPublique } from "../url-publique";

/** Routes de connexion d'une régie (LinkedIn Ads, Google Ads) : départ vers la régie, retour. */
const page = (req: Request, soc: string, message: string) => Response.redirect(urlPublique(`/s/${soc}/campagnes?regie=${encodeURIComponent(message)}`, req), 303);

export async function connecter(req: Request, f: Fournisseur): Promise<Response> {
  const soc = new URL(req.url).searchParams.get("soc") ?? "";
  const user = await currentUser();
  if (!user) return Response.redirect(urlPublique("/login", req), 303);
  const d = await departementParSociete(user.id, soc);
  if (!d) return new Response("direction introuvable", { status: 404 });
  try {
    return Response.redirect(await demarrerConnexion(user, d.id, undefined, f), 303);
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return page(req, soc, e.message);
    throw e;
  }
}

/** Retour de la régie après autorisation ; le message affiché ne montre jamais de jeton. */
export async function retour(req: Request, nom: string): Promise<Response> {
  const u = new URL(req.url);
  const etat = u.searchParams.get("state") ?? "";
  const user = await currentUser();
  if (!user) return Response.redirect(urlPublique("/login", req), 303);
  const [e] = etat ? await sysSql()`select d.societe_code from mkt.oauth_etats o join mkt.departements d on d.id = o.departement_id where o.etat = ${etat}` : [];
  const soc = e?.societe_code ?? "";
  const erreur = u.searchParams.get("error");
  if (erreur) {
    if (etat) await sysSql()`delete from mkt.oauth_etats where etat = ${etat}`;
    const message = /scope/i.test(erreur)
      ? `${nom} n'a pas encore accordé l'accès à son API publicitaire à l'application : réessayez après son email de validation.`
      : `Autorisation refusée sur ${nom} : rien n'a été connecté.`;
    return soc ? page(req, soc, message) : Response.redirect(urlPublique("/", req), 303);
  }
  try {
    const r = await terminerConnexion(user.id, etat, u.searchParams.get("code") ?? "");
    return page(req, r.soc, r.statut === "active" ? "ok" : "choisir");
  } catch (err) {
    if (err instanceof ErreurDroit || err instanceof ErreurMetier || err instanceof ErreurRegie) {
      return soc ? page(req, soc, `Connexion ${nom} impossible : ${err.message}`) : new Response(err.message, { status: 400 });
    }
    throw err;
  }
}
