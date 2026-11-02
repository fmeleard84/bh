import { retour } from "@/server/mkt/oauth-routes";

export const dynamic = "force-dynamic";

/** Retour de Google après autorisation (URI de redirection déclarée dans le client OAuth). */
export const GET = (req: Request) => retour(req, "Google Ads");
