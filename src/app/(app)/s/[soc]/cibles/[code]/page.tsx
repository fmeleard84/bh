import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { MessagesSquare } from "lucide-react";
import { peutPiloter, requireUser } from "@/server/auth";
import { asUser, sysSql } from "@/server/db";
import { enqueue } from "@/server/queue";
import { Reglages } from "./reglages";
import { ModeleSequenceForm } from "./sequence";

async function lancer(form: FormData) {
  "use server";
  const user = await requireUser();
  const code = String(form.get("code"));
  if (!(await peutPiloter(user, code))) throw new Error("Réservé au responsable de la cible.");
  if (form.get("flux") === "sourcer") {
    await enqueue("sourcer", { ligne: code }, code);
  } else {
    const rows = await sysSql()`select e.siren from hub.entreprises e join hub.ciblages c on c.siren = e.siren
                                where c.ligne_code = ${code} and e.site_verifie_le is null`;
    for (const r of rows) await enqueue("resoudre", { siren: r.siren }, r.siren);
  }
  redirect("/pilotage");
}

export const dynamic = "force-dynamic";

const ETAPES: [string, string[]][] = [
  ["sourcés", ["source", "enrichi", "qualifie", "ecarte", "en_sequence", "repondu", "opportunite", "client"]],
  ["qualifiés", ["qualifie", "en_sequence", "repondu", "opportunite", "client"]],
  ["en séquence", ["en_sequence", "repondu", "opportunite", "client"]],
  ["ont répondu", ["repondu", "opportunite", "client"]],
  ["opportunités", ["opportunite", "client"]],
];

/** Une cible : son avancement, sa définition et son modèle de séquence, modifiables. */
export default async function FicheCible({ params }: { params: Promise<{ soc: string; code: string }> }) {
  const { soc, code } = await params;
  const user = await requireUser();
  const data = await asUser(user.id, async (sql) => {
    const [l] = await sql`select * from hub.lignes where code = ${code} and societe_code = ${soc}`;
    if (!l) return null;
    return {
      l,
      statuts: Object.fromEntries((await sql`select statut, count(*)::int n from hub.ciblages where ligne_code = ${code} group by statut`).map((r) => [r.statut, r.n])) as Record<string, number>,
      apercu: await sql`select distinct on (x.canal, x.etape) x.canal, x.etape, x.objet, x.corps, e.nom as entreprise
                        from hub.echanges x join hub.contacts ct on ct.id = x.contact_id join hub.entreprises e on e.siren = ct.siren
                        where x.ligne_code = ${code} and x.sens = 'sortant' order by x.canal, x.etape, x.cree_le desc`,
    };
  });
  if (!data) notFound();
  const { l, statuts, apercu } = data;
  const pilote = await peutPiloter(user, code);

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <div className="muted text-sm">Cible · {l.marque}</div>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">{l.nom}</h1>
          <span className={`pill ${l.active ? "pill-ok" : ""}`}>{l.active ? "envoi ouvert" : "envoi fermé"}</span>
          <span className={`pill ${l.enrichissement_actif ? "pill-ok" : ""}`}>{l.enrichissement_actif ? "enrichissement actif" : "enrichissement en pause"}</span>
        </div>
        {l.description && <p className="text-2 text-sm max-w-3xl">{l.description}</p>}
        <div className="flex gap-2 flex-wrap pt-1">
          <Link href={`/s/${soc}/recherches?cible=${code}`} className="pill items-center gap-1.5" style={{ display: "inline-flex" }}><MessagesSquare size={14} /> Ajuster avec le conseiller</Link>
          {pilote && <>
            <form action={lancer}><input type="hidden" name="code" value={code} /><input type="hidden" name="flux" value="sourcer" />
              <button className="pill" disabled={!l.naf.length || !l.departements.length} title={!l.naf.length || !l.departements.length ? "Codes NAF et départements à définir" : ""}>Chercher des entreprises</button></form>
            <form action={lancer}><input type="hidden" name="code" value={code} /><input type="hidden" name="flux" value="resoudre" /><button className="pill">Trouver les sites manquants</button></form>
          </>}
        </div>
      </header>

      <section className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {ETAPES.map(([etape, liste]) => (
          <Link key={etape} href={`/s/${soc}/comptes?cible=${code}`} className="card p-3 text-center hover:border-[var(--accent)]">
            <div className="text-xl font-bold tabular-nums">{liste.reduce((a, x) => a + (statuts[x] ?? 0), 0)}</div>
            <div className="muted text-xs">{etape}</div>
          </Link>
        ))}
      </section>

      <ModeleSequenceForm l={l} apercu={apercu as never} pilote={pilote} />
      {pilote ? <Reglages l={l} superAdmin={user.superAdmin} /> : (
        <section className="card p-5 text-sm text-2 space-y-1">
          <div>NAF : {l.naf.join(", ") || "—"} · départements : {l.departements.join(", ") || "—"}</div>
          <div>Constat type : {l.constat_type ?? "—"}</div>
          <div>Offre d'entrée : {l.offre_entree ?? "—"}</div>
        </section>
      )}
    </div>
  );
}
