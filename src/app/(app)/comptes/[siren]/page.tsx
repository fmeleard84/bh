import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";

/** Ancienne adresse d'une fiche compte : ouverte dans la société de son premier ciblage. */
export default async function AncienCompte({ params }: { params: Promise<{ siren: string }> }) {
  const { siren } = await params;
  const user = await requireUser();
  const [c] = await asUser(user.id, (sql) => sql`select l.societe_code from hub.ciblages c join hub.lignes l on l.code = c.ligne_code
                                                 where c.siren = ${siren} order by c.maj_le desc limit 1`);
  if (!c) notFound();
  redirect(`/s/${c.societe_code}/comptes/${siren}`);
}
