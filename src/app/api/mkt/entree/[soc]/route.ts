import { sysSql } from "@/server/db";
import { departementParCle, recevoirEvenement, validerEvenement } from "@/server/mkt/entree-leads";

export const dynamic = "force-dynamic";

/**
 * Entrée des leads du site d'une société : POST JSON, en-tête « Authorization: Bearer <clé> ».
 * Corps : { type: "interet" | "lead" | "rendez_vous" | "client", ref, email, prenom, nom,
 * entreprise, domaine, message, valeur_mensuelle_eur, origine: { source, medium, campagne } }.
 * Réponses : 200 (enregistré ou déjà reçu), 400 (demande invalide), 401 (clé refusée).
 */
export async function POST(req: Request, { params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const cle = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const sql = sysSql();
  const dep = await departementParCle(sql, soc, cle);
  if (!dep) return Response.json({ ok: false, erreur: "clé refusée" }, { status: 401 });
  const brut = await req.text();
  if (brut.length > 20_000) return Response.json({ ok: false, erreur: "demande trop volumineuse" }, { status: 400 });
  let corps: unknown;
  try { corps = JSON.parse(brut); } catch { return Response.json({ ok: false, erreur: "corps JSON attendu" }, { status: 400 }); }
  const e = validerEvenement(corps);
  if (typeof e === "string") return Response.json({ ok: false, erreur: e }, { status: 400 });
  const r = await recevoirEvenement(dep, e, sql);
  return Response.json({ ok: true, ...r });
}
