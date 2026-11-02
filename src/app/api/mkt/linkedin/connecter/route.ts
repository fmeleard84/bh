import { connecter } from "@/server/mkt/oauth-routes";

export const dynamic = "force-dynamic";

/** Bouton « Connecter mon compte LinkedIn Ads » : autorisation chez LinkedIn. */
export const GET = (req: Request) => connecter(req, "linkedin_ads");
