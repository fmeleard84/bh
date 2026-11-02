import { currentUser } from "@/server/auth";
import { departementParSociete, ErreurDroit, ErreurMetier } from "@/server/mkt/departements";
import { demarrerConnexion } from "@/server/mkt/connexions-regies";

export const dynamic = "force-dynamic";

/** Bouton « Connecter LinkedIn Ads » : envoie le propriétaire autoriser l'application chez LinkedIn. */
export async function GET(req: Request) {
  const soc = new URL(req.url).searchParams.get("soc") ?? "";
  const user = await currentUser();
  if (!user) return Response.redirect(new URL("/login", req.url), 303);
  const d = await departementParSociete(user.id, soc);
  if (!d) return new Response("direction introuvable", { status: 404 });
  try {
    return Response.redirect(await demarrerConnexion(user, d.id), 303);
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return Response.redirect(new URL(`/s/${soc}/campagnes?linkedin=${encodeURIComponent(e.message)}`, req.url), 303);
    throw e;
  }
}
