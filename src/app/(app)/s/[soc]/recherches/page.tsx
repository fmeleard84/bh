import Link from "next/link";
import { notFound } from "next/navigation";
import { MessagesSquare, Plus } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { societe } from "@/server/societe";
import { nouvelleRecherche } from "./actions";

export const dynamic = "force-dynamic";

/** Mes recherches : les conversations avec le conseiller, la plus récente d'abord. */
export default async function Recherches({ params, searchParams }: {
  params: Promise<{ soc: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ soc }, sp] = await Promise.all([params, searchParams]);
  const user = await requireUser();
  const s = await societe(user.id, soc);
  if (!s) notFound();
  const liste = await asUser(user.id, (sql) => sql`
    select r.id, r.titre, r.maj_le,
      (select count(*)::int from hub.recherche_messages m where m.recherche_id = r.id and m.role = 'utilisateur') as messages,
      (select coalesce(array_agg(distinct l.nom), '{}') from hub.recherche_messages m join hub.lignes l on l.code = m.appliquee_a where m.recherche_id = r.id) as cibles
    from hub.recherches r where r.societe_code = ${soc} order by r.maj_le desc`);
  const ajuster = s.cibles.find((c) => c.code === sp.cible);

  return (
    <div className="space-y-6">
      <header>
        <div className="muted text-sm">{s.nom}</div>
        <h1 className="text-2xl font-bold">Mes recherches</h1>
        <p className="muted text-sm max-w-3xl">Expliquez au conseiller ce que vous vendez et à qui. Il pose les bonnes questions, propose des cibles (codes NAF, zones, taille, accroche, séquence) et BH compte les entreprises qui correspondent. Rien ne s'applique sans votre clic.</p>
      </header>

      <form action={nouvelleRecherche} className="card p-4 flex flex-wrap gap-3 items-center">
        <input type="hidden" name="soc" value={soc} />
        {ajuster ? <>
          <input type="hidden" name="titre" value={`Ajuster « ${ajuster.nom} »`} />
          <span className="text-sm">Ajuster la cible <strong>{ajuster.nom}</strong> :</span>
          <button className="btn" type="submit"><MessagesSquare size={16} /> Ouvrir une conversation</button>
        </> : (
          <button className="btn" type="submit"><Plus size={16} /> Nouvelle recherche</button>
        )}
      </form>

      {liste.length === 0 ? <p className="muted text-sm">Aucune recherche pour l'instant.</p> : (
        <ul className="card divide-y" style={{ borderColor: "var(--border)" }}>
          {liste.map((r) => (
            <li key={r.id} style={{ borderColor: "var(--border)" }}>
              <Link href={`/s/${soc}/recherches/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-[var(--surface-2)] text-sm">
                <MessagesSquare size={16} className="muted" />
                <span className="font-medium">{r.titre}</span>
                {(r.cibles as string[]).map((c) => <span key={c} className="pill pill-ok">{c}</span>)}
                <span className="muted ml-auto text-xs">{r.messages} message{r.messages > 1 ? "s" : ""} · {new Date(r.maj_le).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
