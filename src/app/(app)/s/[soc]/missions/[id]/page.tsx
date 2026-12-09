import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, BookOpen, CheckCircle2, ChevronDown, CircleHelp, ExternalLink, FileSearch, ShieldCheck, ShieldX, TriangleAlert, Wrench, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sansMarqueur } from "@/server/mkt/controles";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatutMission } from "@/components/mkt/missions";
import { Rafraichir } from "@/components/mkt/rafraichir";

export const dynamic = "force-dynamic";

type J = Record<string, unknown>;
const LO = (x: unknown) => (Array.isArray(x) ? x : []) as J[];
const LS = (x: unknown) => (Array.isArray(x) ? x : []).map(String);
const libelleCle = (k: string) => k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Affichage générique des données d'un livrable (chaque agent a son schéma). */
function Donnees({ valeur }: { valeur: unknown }) {
  if (Array.isArray(valeur)) {
    if (!valeur.length) return <span className="italic text-muted-foreground">aucun</span>;
    if (typeof valeur[0] !== "object") return <ul className="list-disc space-y-0.5 pl-4">{valeur.map((v, i) => <li key={i}><Texte t={v} /></li>)}</ul>;
    return (
      <div className="grid gap-3 md:grid-cols-2">
        {valeur.map((o, i) => (
          <div key={i} className="rounded-md border border-border p-3">
            {Object.entries(o as J).map(([k, v]) => (
              <div key={k} className="text-sm"><span className="text-xs text-muted-foreground">{libelleCle(k)} : </span>
                {Array.isArray(v) ? (v as string[]).map((u, j) => /^https?:/.test(u) ? <a key={j} href={u} target="_blank" rel="noreferrer" className="mr-2 text-primary hover:underline break-all">{u}</a> : <span key={j}>{u} </span>) : String(v || "—")}
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (valeur && typeof valeur === "object") {
    return <div className="space-y-4">{Object.entries(valeur as J).map(([k, v]) => <div key={k}><div className="mb-1 text-xs font-medium text-muted-foreground">{libelleCle(k)}</div><Donnees valeur={v} /></div>)}</div>;
  }
  return <p className="whitespace-pre-wrap"><Texte t={valeur || "—"} /></p>;
}

/** Texte des agents : le gras Markdown (**…**) est rendu, le reste reste du texte brut. */
function Texte({ t }: { t: unknown }) {
  return <>{String(t ?? "").split(/(\*\*[^*]+\*\*)/g).map((x, i) => x.startsWith("**") && x.endsWith("**") ? <strong key={i} className="font-semibold text-foreground">{x.slice(2, -2)}</strong> : x.replace(/\*\*/g, ""))}</>;
}

const STATUT_AFFIRMATION = { fait: "succes", hypothese: "alerte", inconnu: "neutre" } as const;
const LIBELLE_AFFIRMATION: Record<string, string> = { fait: "fait sourcé", hypothese: "hypothèse", inconnu: "inconnu" };
const court = (t: string, max: number) => { const x = sansMarqueur(t).replace(/\s+/g, " ").trim(); if (x.length <= max) return x; const c = x.slice(0, max); const p = c.lastIndexOf(". "); return p > max * 0.5 ? c.slice(0, p + 1) : `${c.replace(/\s+\S*$/, "")}…`; };

/** Une mission d'agent : le fil du protocole de brief, le livrable contrôlé, les sources lues. */
export default async function MissionPage({ params }: { params: Promise<{ soc: string; id: string }> }) {
  const { soc, id } = await params;
  const user = await requireUser();
  const r = await asUser(user.id, async (sql) => {
    const [m] = await sql`select m.*, s.code as societe_code from mkt.missions m join mkt.departements d on d.id = m.departement_id
                          join hub.societes s on s.code = d.societe_code where m.id::text = ${id}`;
    if (!m || m.societe_code !== soc) return null;
    return {
      m,
      fil: await sql`select * from mkt.mission_messages where mission_id = ${m.id} order by rang`,
      livrable: (await sql`select * from mkt.livrables where mission_id = ${m.id} order by version desc limit 1`)[0],
      sources: await sql`select url, titre, outil, collecte_le from mkt.sources where mission_id = ${m.id} order by collecte_le`,
      etapes: await sql`select nom, type, statut, duree_ms, jetons, erreur, cree_le from mkt.run_etapes where mission_id = ${m.id} order by cree_le`,
    };
  });
  if (!r) notFound();
  const { m, fil, livrable, sources, etapes } = r;
  const ctx = m.contexte as J;
  const contenu = livrable?.contenu as J | undefined;
  const controles = livrable?.controles as { ok: boolean; problemes: string[]; stats: J } | undefined;
  const enCours = ["queued", "running"].includes(m.statut);
  const duree = etapes.reduce((a, e) => a + (e.duree_ms ?? 0), 0);
  const revue = livrable?.revue as { a_corriger?: string[]; synthese?: string } | undefined;

  return (
    <div className="space-y-6">
      <Rafraichir actif={enCours} />
      <Link href={`/s/${soc}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft size={14} /> Direction marketing</Link>
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">{m.titre}</h1>
          <StatutMission statut={m.statut} />
          {livrable && !enCours && <Badge variant={livrable.statut === "accepte" ? "succes" : livrable.statut === "renvoye" ? "alerte" : "info"}>{livrable.statut === "accepte" ? "fiable" : livrable.statut === "renvoye" ? "incomplet · à lire avec prudence" : "en relecture"}</Badge>}
        </div>
        <p className="text-sm text-muted-foreground">Par {String(ctx.agent_nom ?? m.type)} · {sources.length} source{sources.length > 1 ? "s" : ""} consultée{sources.length > 1 ? "s" : ""}{m.motif_statut ? ` · ${m.motif_statut}` : ""}</p>
      </header>

      {/* En bref : ce qu'il faut retenir, si c'est fiable, et ce que vous avez à faire. Le détail vient après, replié. */}
      {contenu && (
        <section className="grid gap-4 rounded-xl border border-border bg-card p-5 md:grid-cols-[1fr_300px]">
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"><BookOpen size={15} /> En bref</h2>
            <p className="leading-relaxed"><Texte t={court(String(contenu.resume ?? ""), 700)} /></p>
            {LS(contenu.recommandations).length > 0 && (
              <div><div className="mb-1 text-xs font-medium text-muted-foreground">Ce que l'équipe recommande</div><ul className="list-disc space-y-0.5 pl-4 text-sm text-text-2">{LS(contenu.recommandations).slice(0, 3).map((x, i) => <li key={i}><Texte t={court(x, 260)} /></li>)}</ul></div>
            )}
          </div>
          <div className="space-y-3 text-sm">
            {livrable?.statut === "accepte" ? (
              <div className="rounded-lg bg-success-soft/40 p-3"><div className="flex items-center gap-1.5 font-medium text-success"><ShieldCheck size={15} /> Fiable</div><p className="mt-1 text-xs text-text-2">Le directeur l'a relue et acceptée : il s'appuie dessus.</p></div>
            ) : livrable?.statut === "renvoye" ? (
              <div className="rounded-lg bg-warning-soft/40 p-3">
                <div className="flex items-center gap-1.5 font-medium text-warning"><TriangleAlert size={15} /> Incomplète : à lire avec prudence</div>
                <p className="mt-1 text-xs text-text-2">Le directeur l'a relue{revue?.a_corriger?.length ? " ; il lui manque :" : "."}</p>
                {!!revue?.a_corriger?.length && <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-text-2">{revue.a_corriger.slice(0, 3).map((x, i) => <li key={i}>{court(x, 170)}</li>)}</ul>}
                <p className="mt-1.5 text-xs text-text-2">Il en garde ce qui est sourcé et traite le reste comme des hypothèses.</p>
              </div>
            ) : null}
            <div className="rounded-lg border border-border p-3">
              <div className="text-xs font-medium text-muted-foreground">Ce que vous avez à faire</div>
              {m.statut === "waiting"
                ? <><p className="mt-1">Répondre à sa question : son travail attend.</p><Button asChild size="sm" className="mt-2"><Link href={`/s/${soc}/direction#a-vous`}>Répondre <ArrowRight /></Link></Button></>
                : <p className="mt-1 text-text-2">Rien. Si un point est faux, dites-le au directeur dans la conversation.</p>}
            </div>
          </div>
        </section>
      )}

      <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          {contenu && (
            <details className="group">
            <summary className="mb-3 flex cursor-pointer list-none items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"><ChevronDown size={15} className="transition-transform group-open:rotate-180" /> Lire l'étude complète</summary>
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle>Livrable v{livrable.version}</CardTitle>
                  {controles && (controles.ok
                    ? <Badge variant="succes"><ShieldCheck /> contrôles passés</Badge>
                    : <Badge variant="danger"><ShieldX /> contrôles échoués</Badge>)}
                </div>
              </CardHeader>
              <CardContent className="space-y-6 text-sm">
                <p className="text-base leading-relaxed"><Texte t={contenu.resume} /></p>
                {controles && !controles.ok && (
                  <ul className="space-y-1 rounded-md bg-danger-soft p-3 text-danger">{controles.problemes.map((p, i) => <li key={i}>{p}</li>)}</ul>
                )}
                <div>
                  <h3 className="mb-2 font-medium">Affirmations</h3>
                  <ul className="space-y-2">
                    {LO(contenu.affirmations).map((a, i) => (
                      <li key={i} className="flex gap-3 rounded-md border border-border p-3">
                        <Badge variant={STATUT_AFFIRMATION[a.statut as keyof typeof STATUT_AFFIRMATION] ?? "neutre"} className="h-fit shrink-0">{LIBELLE_AFFIRMATION[String(a.statut)] ?? String(a.statut)}</Badge>
                        <div className="min-w-0">
                          <div>{String(a.enonce)}</div>
                          {LS(a.sources).map((u) => <a key={u} href={u} target="_blank" rel="noreferrer" className="mt-0.5 flex items-center gap-1 break-all text-xs text-primary hover:underline"><ExternalLink size={11} />{u}</a>)}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
                {LO(contenu.sections).map((s, i) => <div key={i}><h3 className="mb-1 font-medium">{String(s.titre)}</h3><p className="whitespace-pre-wrap text-text-2"><Texte t={s.contenu} /></p></div>)}
                <div><h3 className="mb-2 font-medium">Données</h3><Donnees valeur={contenu.donnees} /></div>
                {(["limites", "questions_ouvertes", "recommandations"] as const).map((k) => LS(contenu[k]).length > 0 && (
                  <div key={k}><h3 className="mb-1 font-medium">{libelleCle(k)}</h3><ul className="list-disc space-y-0.5 pl-4 text-text-2">{LS(contenu[k]).map((x, i) => <li key={i}><Texte t={x} /></li>)}</ul></div>
                ))}
              </CardContent>
            </Card>
            </details>
          )}
          {!contenu && <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{enCours ? "Le spécialiste travaille ; le livrable apparaîtra ici." : "Pas de livrable."}</p>}

          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><FileSearch size={16} className="text-primary" /> Pages lues ({sources.length})</CardTitle></CardHeader>
            <CardContent>
              <ul className="space-y-1.5 text-sm">
                {sources.map((s, i) => (
                  <li key={i} className="flex items-baseline gap-2"><Badge>{s.outil}</Badge><a href={s.url} target="_blank" rel="noreferrer" className="break-all text-primary hover:underline">{s.titre || s.url}</a></li>
                ))}
                {!sources.length && <li className="text-muted-foreground">Aucune pour l'instant.</li>}
              </ul>
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"><Wrench size={14} /> Coulisses</h2>
          <p className="text-xs text-muted-foreground">Comment l'étude a été faite : le brief du directeur, le plan du spécialiste, les relectures. {String(ctx.agent_nom ?? "")} {ctx.agent_version ? `v${ctx.agent_version}` : ""} · {etapes.length} étapes · {Math.round(duree / 1000)} s · {(m.consommation as J).jetons as number} jetons.</p>
          <ol className="relative space-y-3 border-l border-border pl-5">
            {fil.map((f) => {
              const c = f.contenu as J;
              return (
                <li key={f.id} className="relative">
                  <span className={`absolute -left-[26px] top-3 size-2.5 rounded-full ${f.auteur === "directeur" ? "bg-violet" : f.auteur === "agent" ? "bg-primary" : "bg-warning"}`} />
                  <div className="rounded-lg border border-border bg-card p-3 text-sm">
                    <div className="mb-1 text-xs font-medium text-muted-foreground">{f.auteur === "directeur" ? "Directeur" : f.auteur === "agent" ? String(ctx.agent_nom ?? "Spécialiste") : "Propriétaire"} · {
                      { brief: "brief", cadrage: "cadrage", validation_cadrage: "validation du cadrage", escalade: "question au propriétaire", reponse: "réponse", livrable_soumis: "livrable soumis", revue: "revue", clarification_requise: "clarification", note: "note" }[f.type as string] ?? f.type}</div>
                    {f.type === "brief" && <><p>{String(c.objectif)}</p><p className="mt-1 text-xs text-muted-foreground">Périmètre : {String(c.perimetre)}</p>{LS(c.criteres).length > 0 && <ul className="mt-1 list-disc pl-4 text-xs text-text-2">{LS(c.criteres).map((x, i) => <li key={i}>{x}</li>)}</ul>}</>}
                    {f.type === "cadrage" && <><p>{String(c.comprehension)}</p><ol className="mt-1 list-decimal pl-4 text-xs text-text-2">{LS(c.plan).map((x, i) => <li key={i}>{x}</li>)}</ol>{LO(c.questions).map((q, i) => <p key={i} className="mt-1 flex gap-1 text-xs text-warning"><CircleHelp size={12} className="mt-0.5 shrink-0" />{String(q.question)}</p>)}</>}
                    {f.type === "validation_cadrage" && <><Badge variant={c.decision === "valider" ? "succes" : "alerte"}>{c.decision === "valider" ? "validé" : "corrigé"}</Badge>{c.consignes ? <p className="mt-1">{String(c.consignes)}</p> : null}{LO(c.reponses).map((x, i) => <p key={i} className="mt-1 text-xs text-text-2">{String(x.question)} → {String(x.reponse)}</p>)}</>}
                    {f.type === "escalade" && <ul className="list-disc pl-4">{LS(c.questions).map((q, i) => <li key={i}>{q}</li>)}</ul>}
                    {f.type === "reponse" && <p>{String(c.reponse)}</p>}
                    {f.type === "livrable_soumis" && <p className="flex items-center gap-1.5">v{String(c.version)} · {(c.controles as J)?.ok ? <><CheckCircle2 size={14} className="text-success" /> contrôles passés</> : <><XCircle size={14} className="text-danger" /> {LS((c.controles as J)?.problemes).length} problème(s)</>}</p>}
                    {f.type === "revue" && <><Badge variant={c.decision === "accepter" ? "succes" : "danger"}>{c.decision === "accepter" ? "accepté" : "renvoyé"}</Badge><p className="mt-1">{String(c.synthese)}</p>{LS(c.a_corriger).length > 0 && <ul className="mt-1 list-disc pl-4 text-xs text-text-2">{LS(c.a_corriger).map((x, i) => <li key={i}>{x}</li>)}</ul>}</>}
                  </div>
                </li>
              );
            })}
          </ol>
          <details className="rounded-lg border border-border bg-card p-3 text-sm">
            <summary className="cursor-pointer text-muted-foreground">Étapes d'exécution ({etapes.length})</summary>
            <ul className="mt-2 space-y-1 text-xs">
              {etapes.map((e, i) => <li key={i} className="flex justify-between gap-2"><span className={e.statut === "echec" ? "text-danger" : ""}>{e.type} · {e.nom}{e.erreur ? ` : ${e.erreur}` : ""}</span><span className="tabular-nums text-muted-foreground">{Math.round((e.duree_ms ?? 0) / 100) / 10} s</span></li>)}
            </ul>
          </details>
        </aside>
      </div>
    </div>
  );
}
