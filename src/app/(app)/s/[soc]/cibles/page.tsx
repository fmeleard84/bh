import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { MessagesSquare, Plus } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { peutPiloterSociete, societe } from "@/server/societe";
import { creerCible } from "@/server/cibles";

export const dynamic = "force-dynamic";

async function nouvelleCible(form: FormData) {
  "use server";
  const user = await requireUser();
  const soc = String(form.get("soc"));
  if (!(await peutPiloterSociete(user, soc))) throw new Error("Réservé au responsable de la société.");
  const nom = String(form.get("nom") ?? "").trim();
  if (!nom) throw new Error("Le nom est obligatoire.");
  const code = await creerCible(soc, { nom, description: String(form.get("description") ?? "").trim() }, user.id, user.superAdmin);
  redirect(`/s/${soc}/cibles/${code}`);
}

/** Les cibles d'une société : qui, où en est chacune, et l'entrée pour en ajouter une. */
export default async function Cibles({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const s = await societe(user.id, soc);
  if (!s) notFound();
  const cibles = await asUser(user.id, (sql) => sql`
    select l.code, l.nom, l.description, l.naf, l.departements, l.offre_entree, l.active, l.enrichissement_actif,
      count(c.id)::int as comptes,
      count(c.id) filter (where c.statut in ('qualifie', 'en_sequence', 'repondu', 'opportunite', 'client'))::int as qualifies,
      count(c.id) filter (where c.statut in ('en_sequence', 'repondu', 'opportunite', 'client'))::int as contactes,
      count(c.id) filter (where c.statut in ('repondu', 'opportunite', 'client'))::int as reponses
    from hub.lignes l left join hub.ciblages c on c.ligne_code = l.code
    where l.societe_code = ${soc} group by l.code order by l.nom`);
  const pilote = await peutPiloterSociete(user, soc);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="muted text-sm">{s.nom}</div>
          <h1 className="text-2xl font-bold">Mes cibles</h1>
          <p className="muted text-sm">Chaque cible a sa définition (qui, où, comment les reconnaître) et son modèle de séquence.</p>
        </div>
        <Link href={`/s/${soc}/recherches`} className="btn"><MessagesSquare size={16} /> Définir une cible avec le conseiller</Link>
      </header>

      <section className="grid gap-4 lg:grid-cols-2 items-stretch">
        {cibles.map((c) => (
          <Link key={c.code} href={`/s/${soc}/cibles/${c.code}`} className="card p-5 flex flex-col gap-3 hover:border-[var(--accent)]">
            <div className="flex justify-between items-start gap-3">
              <div className="font-semibold">{c.nom}</div>
              <span className={`pill whitespace-nowrap ${c.active ? "pill-ok" : ""}`}>{c.active ? "envoi ouvert" : "envoi fermé"}</span>
            </div>
            <p className="text-sm text-2 line-clamp-2">{c.description ?? c.offre_entree ?? "Description à écrire."}</p>
            <p className="muted text-xs">
              {c.naf.length ? `NAF ${c.naf.join(", ")}` : "NAF à définir"} · {c.departements.length ? `${c.departements.length} département${c.departements.length > 1 ? "s" : ""}` : "départements à définir"}
            </p>
            <dl className="grid grid-cols-4 gap-2 text-center mt-auto">
              {[["comptes", c.comptes], ["qualifiés", c.qualifies], ["contactés", c.contactes], ["réponses", c.reponses]].map(([k, v]) => (
                <div key={k} className="rounded-lg p-2" style={{ background: "var(--surface-2)" }}>
                  <dd className="font-bold tabular-nums">{v}</dd><dt className="muted text-xs">{k}</dt>
                </div>
              ))}
            </dl>
          </Link>
        ))}

        {pilote && (
          <details className="card p-5 self-start">
            <summary className="cursor-pointer font-semibold flex items-center gap-2"><Plus size={16} /> Créer une cible à la main</summary>
            <form action={nouvelleCible} className="space-y-3 mt-4 text-sm">
              <input type="hidden" name="soc" value={soc} />
              <label className="block space-y-1"><span className="muted text-xs">Nom</span><input className="input" name="nom" required placeholder="Agences de transit — Normandie" /></label>
              <label className="block space-y-1"><span className="muted text-xs">Description (facultatif)</span><textarea className="input" name="description" rows={2} /></label>
              <button className="btn" type="submit">Créer, puis compléter la définition</button>
            </form>
          </details>
        )}
      </section>
    </div>
  );
}
