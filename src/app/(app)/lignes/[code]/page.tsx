import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";

/** Ancienne adresse d'une ligne : la cible vit désormais dans sa société. */
export default async function AncienneLigne({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const user = await requireUser();
  const [l] = await asUser(user.id, (sql) => sql`select societe_code from hub.lignes where code = ${code}`);
  if (!l) notFound();
  redirect(`/s/${l.societe_code}/cibles/${code}`);
}
