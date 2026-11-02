import { retour } from "@/server/mkt/oauth-routes";

export const dynamic = "force-dynamic";

/** Retour de LinkedIn après autorisation (adresse déclarée dans l'application LinkedIn). */
export const GET = (req: Request) => retour(req, "LinkedIn");
