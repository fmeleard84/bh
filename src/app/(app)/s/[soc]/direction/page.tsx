import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, Bot, BookOpen, CheckCircle2, ChevronDown, Circle, CircleDashed, CircleHelp, Hand, Loader2, MessageCircle, Stamp } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { societe } from "@/server/societe";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Composeur } from "@/components/mkt/composeur";
import { Rafraichir } from "@/components/mkt/rafraichir";
import { validerProfilAction } from "../../../mkt-actions";
import { DefilerEnBas } from "@/components/mkt/defiler-en-bas";
import { ListeAVous, PastilleVerbe, Phases } from "@/components/mkt/parcours";
import { VosReponses } from "@/components/mkt/vos-reponses";
import { parcours } from "@/server/mkt/parcours";
import { sansMarqueur } from "@/server/mkt/controles";
import { lireAnnonce } from "@/server/mkt/annonces";
import { champsProfil, ENTETE_REPONSES, questionsOuvertes, type ChampProfil } from "@/server/mkt/a-faire";

export const dynamic = "force-dynamic";

const liste = (x: unknown) => (Array.isArray(x) ? (x as unknown[]).map((y) => sansMarqueur(String(y))) : []);
const phrases = (t: string, max: number) => { const x = t.replace(/\s+/g, " ").trim(); if (x.length <= max) return x; const c = x.slice(0, max); const p = c.lastIndexOf(". "); return p > max * 0.5 ? c.slice(0, p + 1) : `${c.replace(/\s+\S*$/, "")}…`; };

/** Message du directeur découpé : ce qu'il dit, puis les blocs écrits par la plateforme (terminé, fait…), puis ses questions. */
function decouper(contenu: string) {
  const blocs = contenu.split(/\n{2,}/);
  const texte: string[] = [], details: { titre: string; lignes: string[] }[] = [], questions: string[] = [];
  for (const b of blocs) {
    const l = b.split("\n");
    if (/^(Terminé|Fait|Pas fait) :$/.test(l[0])) details.push({ titre: l[0].replace(" :", ""), lignes: l.slice(1).map((x) => x.replace(/^-\s*/, "")) });
    else if (l.every((x) => /^\d+\.\s/.test(x))) questions.push(...l.map((x) => x.replace(/^\d+\.\s*/, "")));
    else texte.push(b);
  }
  return { texte: texte.join("\n\n"), details, questions };
}

const ICONE_CHAMP = {
  connu: <CheckCircle2 size={14} className="text-success" />,
  partiel: <CircleDashed size={14} className="text-warning" />,
  manquant: <Circle size={14} className="text-muted-foreground" />,
};

/**
 * Conversation avec le directeur, organisée autour de ce qu'on attend de vous : l'étape en cours,
 * puis « À vous » (répondre, confirmer, compléter, valider), puis ce que l'équipe a livré (lire),
 * puis l'historique des échanges. À droite, le profil sous forme de liste de contrôle.
 */
export default async function Conversation({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const s = await societe(user.id, soc);
  if (!s) notFound();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);

  const [gerer, { messages, profil, travaille, enAttente, etapes, travailleurs, ouvertes, etudes }] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, async (sql) => ({
      messages: await sql`select m.id, m.auteur, m.contenu, m.mission_id, m.cree_le, x.statut as mission_statut, x.titre as mission_titre
                          from mkt.messages m left join mkt.missions x on x.id = m.mission_id
                          where m.departement_id = ${d.id} order by m.cree_le`,
      profil: (await sql`select * from mkt.profils where departement_id = ${d.id} order by version desc limit 1`)[0],
      travaille: (await sql`select count(*)::int as n from mkt.missions where departement_id = ${d.id} and type = 'tour_directeur' and statut in ('queued', 'running')`)[0].n > 0,
      enAttente: (await sql`select count(*)::int as n from mkt.missions where departement_id = ${d.id} and type = 'agent' and statut in ('queued', 'running')`)[0].n,
      etapes: await parcours(sql, d.id, soc),
      travailleurs: (await sql`select distinct contexte->>'agent_nom' as nom from mkt.missions where departement_id = ${d.id} and type = 'agent' and statut in ('queued', 'running', 'waiting') and contexte->>'agent_nom' is not null`).map((x) => String(x.nom)),
      ouvertes: await questionsOuvertes(sql, d.id),
      etudes: await sql`select m.id, m.titre, m.statut, m.contexte->>'agent_nom' as agent, l.statut as livrable, l.contenu->>'resume' as resume, l.revue
                        from mkt.missions m left join lateral (select statut, contenu, revue from mkt.livrables where mission_id = m.id order by version desc limit 1) l on true
                        where m.departement_id = ${d.id} and m.type = 'agent' and m.contexte->>'agent_slug' in ('business-analyst', 'market-researcher', 'competitor-analyst')
                        order by m.cree_le`,
    })),
  ]);
  const heure = (x: Date) => new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" }).format(x);
  const champs: ChampProfil[] = profil ? champsProfil(profil, sansMarqueur) : [];
  const hypotheses = liste(profil?.hypotheses);
  const aCompleter = champs.filter((c) => c.etat === "manquant") as (ChampProfil & { etat: "manquant" })[];
  const nConnus = champs.filter((c) => c.etat === "connu").length;
  const essentielsInconnus = champs.filter((c) => c.essentiel && c.etat === "manquant").map((c) => c.libelle.toLowerCase());
  const etudesFinies = etudes.filter((e) => e.statut === "succeeded").length;
  const proposerValidation = gerer && profil && !profil.valide_le && etudesFinies >= 1;
  const ouvertesTextes = new Set(ouvertes.map((q) => q.texte));
  const autresActions = etapes.actions.filter((a) => a.verbe !== "repondre" && !(a.verbe === "valider" && a.lien.endsWith("#valider")) && a.verbe !== "lire");

  return (
    <div className="space-y-6">
      <Rafraichir actif={travaille || enAttente > 0} />
      <header className="flex flex-wrap items-center gap-3">
        <div className="grid size-10 place-items-center rounded-xl bg-primary-soft text-primary"><Bot size={20} /></div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">Directeur marketing · {s.nom}</h1>
          <p className="text-sm text-muted-foreground">
            {travaille ? <span className="inline-flex items-center gap-1.5 text-primary"><Loader2 size={13} className="animate-spin" /> lit vos réponses et met le profil à jour…</span>
              : enAttente ? <span className="inline-flex items-center gap-1.5 text-primary"><Loader2 size={13} className="animate-spin" /> Son équipe travaille : {travailleurs.join(", ") || `${enAttente} mission${enAttente > 1 ? "s" : ""}`}</span> : "Disponible"}
          </p>
        </div>
      </header>

      <Phases phases={etapes.phases} />

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-6">
          {/* ── À vous ─────────────────────────────────────────────── */}
          <section id="a-vous" className="scroll-mt-20 space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"><Hand size={15} className="text-warning" /> À vous</h2>
            {messages.length === 0 && travaille && (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-primary/40 bg-card p-8 text-center">
                <Loader2 size={26} className="animate-spin text-primary" />
                <div className="font-medium">Votre directeur prend connaissance de l'entreprise</div>
                <p className="max-w-md text-sm text-muted-foreground">Il lit ce que vous avez saisi, prépare ses premières questions et lance l'audit par ses spécialistes. Ses questions apparaîtront ici dans quelques secondes.</p>
              </div>
            )}
            {gerer && (ouvertes.length > 0 || (profil && !profil.valide_le && (hypotheses.length > 0 || aCompleter.length > 0))) && (
              <div className="rounded-xl border border-warning/40 bg-card p-4">
                <p className="mb-4 text-sm text-text-2">
                  {ouvertes.length
                    ? <>Le directeur a besoin de vous pour finir la découverte. <b className="text-foreground">Répondez aux questions que vous pouvez</b> ; si vous avez un moment, confirmez ses hypothèses et complétez le profil. Tout part en un seul envoi.</>
                    : <>Plus de question en attente. Avant de valider le profil, vous pouvez <b className="text-foreground">confirmer ses hypothèses</b> et <b className="text-foreground">compléter ce qui manque</b>.</>}
                </p>
                <VosReponses key={`${ouvertes.length}-${messages.length}`} departementId={d.id} questions={ouvertes.map((q) => ({ id: q.id, texte: sansMarqueur(q.texte), de: q.de }))}
                  hypotheses={profil?.valide_le ? [] : hypotheses} champs={profil?.valide_le ? [] : aCompleter} jetonInitial={randomUUID()} desactive={d.suspendu} />
              </div>
            )}
            {proposerValidation && (
              <div id="valider" className="scroll-mt-20 rounded-xl border border-primary/40 bg-card p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <PastilleVerbe verbe="valider" />
                  <div className="min-w-0 flex-1 space-y-2 text-sm">
                    <div className="font-medium">Valider le profil de l'entreprise</div>
                    <p className="text-text-2">Une fois validé, le profil devient la référence du directeur et le stratège prépare la stratégie (une dizaine de minutes). Vous pourrez toujours le corriger : une nouvelle version sera créée.</p>
                    <ul className="space-y-1 text-xs">
                      <li className="flex items-center gap-1.5">{etudesFinies === etudes.length ? <CheckCircle2 size={13} className="text-success" /> : <Loader2 size={13} className="animate-spin text-primary" />} Études de l'audit : {etudesFinies}/{etudes.length} terminées</li>
                      <li className="flex items-center gap-1.5">{ouvertes.length ? <CircleDashed size={13} className="text-warning" /> : <CheckCircle2 size={13} className="text-success" />} {ouvertes.length ? `${ouvertes.length} question${ouvertes.length > 1 ? "s" : ""} sans réponse : mieux vaut y répondre d'abord` : "Questions : toutes traitées"}</li>
                      <li className="flex items-center gap-1.5">{essentielsInconnus.length ? <CircleDashed size={13} className="text-warning" /> : <CheckCircle2 size={13} className="text-success" />} {essentielsInconnus.length ? `Encore inconnus : ${essentielsInconnus.join(", ")}. Si vous validez maintenant, le directeur posera des hypothèses écrites noir sur blanc.` : "L'essentiel du profil est connu"}</li>
                    </ul>
                  </div>
                  <form action={validerProfilAction}>
                    <input type="hidden" name="departement" value={d.id} />
                    <Button variant={ouvertes.length ? "outline" : "default"}><Stamp /> {ouvertes.length ? "Valider tel quel" : "Valider le profil"}</Button>
                  </form>
                </div>
              </div>
            )}
            {autresActions.length > 0 && <ListeAVous actions={autresActions} />}
            {!travaille && messages.length > 0 && !ouvertes.length && !proposerValidation && !autresActions.length && (
              <p className="rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
                {enAttente ? `Rien à faire pour l'instant : ${travailleurs.join(", ") || "l'équipe"} travaille. Le résultat et les éventuelles questions arriveront ici.` : "Rien ne vous attend. Vous pouvez écrire au directeur en bas de page."}
              </p>
            )}
          </section>

          {/* ── Ce que l'équipe a livré ────────────────────────────── */}
          {etudes.length > 0 && (
            <section id="etudes" className="scroll-mt-20 space-y-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"><BookOpen size={15} /> Ce que l'équipe a livré <span className="font-normal normal-case tracking-normal">· à lire si vous le souhaitez, rien à faire</span></h2>
              <div className="grid gap-3 md:grid-cols-3">
                {etudes.map((e) => {
                  const revue = (e.revue ?? {}) as { a_corriger?: string[] };
                  const fini = e.statut === "succeeded";
                  return (
                    <Link key={e.id} href={`/s/${soc}/missions/${e.id}`} className="group flex flex-col gap-2 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/40">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">{e.agent}</span>
                        {!fini ? <Badge variant="info"><Loader2 className="animate-spin" /> en cours</Badge>
                          : e.livrable === "accepte" ? <Badge variant="succes">fiable</Badge> : <Badge variant="alerte">incomplet</Badge>}
                      </div>
                      <div className="text-sm font-medium leading-snug">{e.titre}</div>
                      {fini && e.resume && <p className="line-clamp-4 text-xs leading-relaxed text-text-2">{phrases(sansMarqueur(String(e.resume)), 300)}</p>}
                      {fini && e.livrable !== "accepte" && (
                        <p className="rounded-md bg-warning-soft/40 px-2 py-1.5 text-[11px] leading-snug text-text-2">
                          <b className="text-warning">À lire avec prudence :</b> {revue.a_corriger?.[0] ? phrases(revue.a_corriger[0], 150) : "la relecture du directeur n'a pas validé toutes les exigences."} Le directeur en tient compte ; vous n'avez rien à faire.
                        </p>
                      )}
                      <span className="mt-auto inline-flex items-center gap-1 text-xs text-primary">{fini ? "Lire l'étude" : "Suivre"} <ArrowRight size={12} className="transition-transform group-hover:translate-x-0.5" /></span>
                    </Link>
                  );
                })}
              </div>
            </section>
          )}

          {/* ── Échanges ───────────────────────────────────────────── */}
          <section className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"><MessageCircle size={15} /> Échanges avec le directeur</h2>
            <div className="space-y-4">
              {messages.length === 0 && !travaille && <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">Présentez votre activité comme à un directeur marketing que vous recrutez.</p>}
              {messages.map((m) => {
                const contenu = String(m.contenu);
                if (m.auteur === "systeme") {
                  const a = lireAnnonce(contenu);
                  return (
                    <div key={m.id} className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-soft/30 px-4 py-3 text-sm">
                      <Hand size={16} className="mt-0.5 shrink-0 text-warning" />
                      <div className="min-w-0 flex-1"><div className="leading-relaxed">{a.texte}</div><div className="mt-1 text-[11px] text-muted-foreground">Plateforme · {heure(m.cree_le)}</div></div>
                      {a.lien && <Button asChild size="sm" variant="outline" className="shrink-0"><Link href={a.lien}>{a.libelle} <ArrowRight /></Link></Button>}
                    </div>
                  );
                }
                if (m.auteur === "proprietaire") {
                  const reponses = contenu.startsWith(ENTETE_REPONSES) ? contenu.split("\n").slice(1).map((l) => l.replace(/^-\s*/, "")) : null;
                  return (
                    <div key={m.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary-soft px-4 py-3 text-sm">
                        {reponses ? (
                          <>
                            <div className="mb-1.5 text-xs font-medium text-primary">Vos réponses ({reponses.length})</div>
                            <ul className="space-y-1.5">{reponses.map((r, i) => { const [q, rep] = r.split(" → "); return <li key={i} className="leading-snug">{rep !== undefined ? <><span className="text-text-2">{q.replace(/^«\s*|\s*»$/g, "")}</span><br /><span className="font-medium">→ {rep}</span></> : r}</li>; })}</ul>
                          </>
                        ) : <div className="whitespace-pre-wrap leading-relaxed">{contenu}</div>}
                        <div className="mt-1.5 text-[11px] text-muted-foreground">Vous · {heure(m.cree_le)}</div>
                      </div>
                    </div>
                  );
                }
                const x = decouper(contenu);
                const nOuvertes = x.questions.filter((q) => ouvertesTextes.has(q)).length;
                return (
                  <div key={m.id} className="flex justify-start">
                    <div className="max-w-[85%] space-y-2 rounded-2xl rounded-bl-sm border border-border bg-card px-4 py-3 text-sm">
                      {m.mission_id && (
                        <Link href={`/s/${soc}/missions/${m.mission_id}`} className="flex items-center gap-1.5 text-xs font-medium text-warning hover:underline">
                          <CircleHelp size={13} /> Question d'un spécialiste · {m.mission_titre}{m.mission_statut !== "waiting" ? " (répondue)" : ""}
                        </Link>
                      )}
                      {x.texte && <div className="whitespace-pre-wrap leading-relaxed">{x.texte}</div>}
                      {x.questions.length > 0 && (
                        <div className="rounded-lg bg-background/50 px-3 py-2">
                          <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-warning">Ses questions</span>
                            <a href="#a-vous" className={nOuvertes ? "text-warning hover:underline" : "text-success"}>{nOuvertes ? `${nOuvertes} sans réponse → y répondre` : "toutes traitées"}</a>
                          </div>
                          <ol className="list-decimal space-y-0.5 pl-5 text-text-2">{x.questions.map((q, i) => <li key={i} className={ouvertesTextes.has(q) ? "" : "text-muted-foreground line-through decoration-muted-foreground/40"}>{q}</li>)}</ol>
                        </div>
                      )}
                      {x.details.length > 0 && (
                        <details className="group text-xs text-muted-foreground">
                          <summary className="flex cursor-pointer list-none items-center gap-1 hover:text-foreground">
                            <ChevronDown size={12} className="transition-transform group-open:rotate-180" />
                            {x.details.map((b) => `${b.titre.toLowerCase()} : ${b.lignes.length}`).join(" · ")}
                          </summary>
                          <div className="mt-1.5 space-y-1.5">{x.details.map((b) => <div key={b.titre}><div className="font-medium text-text-2">{b.titre}</div><ul className="list-disc space-y-0.5 pl-4">{b.lignes.map((l, i) => <li key={i}>{phrases(l, 260)}</li>)}</ul></div>)}</div>
                        </details>
                      )}
                      <div className="text-[11px] text-muted-foreground">Directeur · {heure(m.cree_le)}</div>
                    </div>
                  </div>
                );
              })}
              {travaille && messages.length > 0 && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={14} className="animate-spin text-primary" /> Le directeur réfléchit…</div>}
              <DefilerEnBas n={messages.length + (travaille ? 1 : 0)} />
            </div>
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">Message libre : une consigne, une précision, une question au directeur.</div>
              <Composeur key={messages.length} departementId={d.id} desactive={d.suspendu} jetonInitial={randomUUID()} />
              {d.suspendu && <p className="text-xs text-danger">Direction suspendue : reprenez-la pour converser.</p>}
            </div>
          </section>
        </div>

        {/* ── Profil : liste de contrôle ──────────────────────────── */}
        <aside id="profil" className="scroll-mt-20 space-y-3 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Profil de l'entreprise</h2>
              {profil && <Badge variant={profil.valide_le ? "succes" : "alerte"}>v{profil.version}{profil.valide_le ? " · validé" : " · à valider"}</Badge>}
            </div>
            {profil ? (
              <>
                <p className="mt-1 text-xs text-muted-foreground">Ce que le directeur sait. {nConnus}/{champs.length} éléments connus{hypotheses.length ? `, ${hypotheses.length} hypothèse${hypotheses.length > 1 ? "s" : ""} à confirmer` : ""}.</p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-success" style={{ width: `${Math.round((nConnus / Math.max(1, champs.length)) * 100)}%` }} /></div>
                <ul className="mt-3 space-y-2.5 text-sm">
                  {champs.map((c) => (
                    <li key={c.cle} className="flex gap-2">
                      <span className="mt-0.5 shrink-0">{ICONE_CHAMP[c.etat]}</span>
                      <div className="min-w-0">
                        <div className="text-xs text-muted-foreground">{c.libelle}{c.essentiel && c.etat !== "connu" ? " · essentiel" : ""}</div>
                        {c.valeur ? <details className="group"><summary className="line-clamp-2 cursor-pointer list-none text-text-2 group-open:line-clamp-none">{c.valeur}</summary></details> : <div className="italic text-muted-foreground/70">inconnu</div>}
                      </div>
                    </li>
                  ))}
                </ul>
                {hypotheses.length > 0 && !profil.valide_le && <a href="#a-vous" className="mt-3 block text-xs text-violet hover:underline">{hypotheses.length} hypothèse{hypotheses.length > 1 ? "s" : ""} à confirmer ou corriger →</a>}
                {profil.valide_le && hypotheses.length > 0 && (
                  <details className="mt-3 text-xs"><summary className="cursor-pointer text-muted-foreground">Hypothèses du directeur ({hypotheses.length})</summary><ul className="mt-1 list-disc space-y-0.5 pl-4 text-text-2">{hypotheses.map((h) => <li key={h}>{h}</li>)}</ul></details>
                )}
                {proposerValidation && <a href="#valider" className="mt-3 flex items-center justify-center gap-1.5 rounded-md bg-primary-soft px-3 py-2 text-xs font-medium text-primary hover:brightness-110"><Stamp size={13} /> Valider le profil</a>}
              </>
            ) : <p className="mt-2 text-sm text-muted-foreground">Le directeur l'établit pendant la découverte.</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}
