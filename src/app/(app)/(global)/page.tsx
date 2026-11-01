import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, Plus } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser, sysSql } from "@/server/db";
import { versCode } from "@/server/societe";

export const dynamic = "force-dynamic";

/** Nouvelle société : on entre ensuite directement dans une recherche avec le conseiller. */
async function creerSociete(form: FormData) {
  "use server";
  const user = await requireUser();
  if (!user.superAdmin) throw new Error("Réservé à l'administrateur.");
  const nom = String(form.get("nom") ?? "").trim();
  if (!nom) throw new Error("Le nom est obligatoire.");
  const sql = sysSql();
  const base = versCode(nom);
  const pris = new Set((await sql`select code from hub.societes where code like ${base + "%"}`).map((r) => r.code as string));
  let code = base;
  for (let i = 2; pris.has(code); i++) code = `${base}_${i}`;
  const texte = (k: string) => String(form.get(k) ?? "").trim() || null;
  const [r] = await sql.begin(async (tx) => {
    await tx`insert into hub.societes (code, nom, raison_sociale, site, presentation, cree_par)
             values (${code}, ${nom}, ${texte("raison_sociale")}, ${texte("site")}, ${texte("presentation")}, ${user.id})`;
    return tx`insert into hub.recherches (societe_code, cree_par) values (${code}, ${user.id}) returning id`;
  });
  redirect(`/s/${code}/recherches/${r.id}`);
}

/** Accueil : les sociétés, ce qui attend dans chacune, et l'entrée pour en créer une. */
export default async function Societes() {
  const user = await requireUser();
  const liste = await asUser(user.id, (sql) => sql`
    select s.code, s.nom, s.site, s.presentation,
      count(l.code)::int as cibles,
      (select count(*)::int from hub.v_a_traiter v join hub.lignes x on x.code = v.ligne_code where x.societe_code = s.code) as reponses,
      (select count(*)::int from hub.v_brouillons v join hub.lignes x on x.code = v.ligne_code where x.societe_code = s.code) as brouillons,
      (select count(*)::int from hub.taches t join hub.lignes x on x.code = t.ligne_code
         where x.societe_code = s.code and t.fait_le is null and t.echeance < now() + interval '1 day') as taches,
      (select count(*)::int from hub.sequences q join hub.lignes x on x.code = q.ligne_code where x.societe_code = s.code and q.statut = 'en_cours') as en_cours,
      (select count(*)::int from hub.echanges e join hub.lignes x on x.code = e.ligne_code
         where x.societe_code = s.code and e.statut_envoi = 'envoye' and e.envoye_le > now() - interval '30 days') as envoyes,
      (select count(*)::int from hub.ciblages c join hub.lignes x on x.code = c.ligne_code where x.societe_code = s.code and c.statut = 'qualifie') as qualifies
    from hub.societes s left join hub.lignes l on l.societe_code = s.code
    group by s.code order by s.nom`);

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-bold">Sociétés</h1>
        <p className="muted text-sm">Entrez dans une société pour voir sa journée, ses recherches, ses cibles et ses prises de contact.</p>
      </header>

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 items-stretch">
        {liste.map((s) => {
          const aFaire = s.reponses + s.brouillons + s.taches;
          return (
            <Link key={s.code} href={`/s/${s.code}`} className="card p-5 flex flex-col gap-4 hover:border-[var(--accent)] group">
              <div className="flex justify-between items-start gap-3">
                <div>
                  <div className="font-semibold text-lg">{s.nom}</div>
                  <div className="muted text-xs">{s.site ?? "site à renseigner"} · {s.cibles} {s.cibles > 1 ? "cibles" : "cible"}</div>
                </div>
                <span className={`pill whitespace-nowrap ${aFaire ? "" : "pill-ok"}`} style={aFaire ? { background: "var(--accent-soft)", color: "var(--accent)", borderColor: "transparent" } : undefined}>
                  {aFaire ? `${aFaire} à faire` : "rien à faire"}
                </span>
              </div>
              {s.presentation && <p className="text-sm text-2 line-clamp-2">{s.presentation}</p>}
              <dl className="grid grid-cols-3 gap-2 text-center mt-auto">
                {[["qualifiés", s.qualifies], ["séquences en cours", s.en_cours], ["mails, 30 j", s.envoyes]].map(([k, v]) => (
                  <div key={k} className="rounded-lg p-2" style={{ background: "var(--surface-2)" }}>
                    <dd className="text-lg font-bold tabular-nums">{v}</dd>
                    <dt className="muted text-xs">{k}</dt>
                  </div>
                ))}
              </dl>
              <span className="text-sm flex items-center gap-1 muted group-hover:text-[var(--accent)]">Entrer <ArrowRight size={14} /></span>
            </Link>
          );
        })}

        {user.superAdmin && (
          <details className="card p-5 self-start">
            <summary className="cursor-pointer font-semibold flex items-center gap-2"><Plus size={16} /> Créer une société</summary>
            <form action={creerSociete} className="space-y-3 mt-4 text-sm">
              <label className="block space-y-1"><span className="muted text-xs">Nom de la marque</span><input className="input" name="nom" required /></label>
              <label className="block space-y-1"><span className="muted text-xs">Raison sociale qui envoie les messages</span><input className="input" name="raison_sociale" /></label>
              <label className="block space-y-1"><span className="muted text-xs">Site</span><input className="input" name="site" placeholder="exemple.fr" /></label>
              <label className="block space-y-1"><span className="muted text-xs">Ce que vous vendez, en deux phrases</span><textarea className="input" name="presentation" rows={3} /></label>
              <button className="btn" type="submit">Créer et définir les cibles avec le conseiller</button>
            </form>
          </details>
        )}
      </section>
    </div>
  );
}
