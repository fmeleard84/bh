import { connecter } from "@/server/mkt/oauth-routes";

export const dynamic = "force-dynamic";

/** Bouton « Connecter mon compte Google Ads » : autorisation chez Google. */
export const GET = (req: Request) => connecter(req, "google_ads");
