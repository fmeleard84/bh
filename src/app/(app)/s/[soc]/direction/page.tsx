import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, Bot, ChevronDown, CircleHelp, FileText, Hand, Loader2, PartyPopper, Search, Stamp, TriangleAlert } from "lucide-react";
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
import { EtapesCompactes } from "@/components/mkt/parcours";
import { VosReponses } from "@/components/mkt/vos-reponses";
import { ProfilTiroir } from "@/components/mkt/profil-tiroir";
import { parcours } from "@/server/mkt/parcours";
import { sansMarqueur } from "@/server/mkt/controles";
import { lireAnnonce } from "@/server/mkt/annonces";
import { champsProfil, choixDe, CONFIRMEE, ENTETE_REPONSES, estConfirmee, questionsOuvertes, type ChampProfil } from "@/server/mkt/a-faire";

export const dynamic = "force-dynamic";

const liste = (x: unknown) => (Array.isArray(x) ? (x as unknown[]).map((y) => sansMarqueur(String(y))) : []);
const phrases = (t: string, max: number) => { const x = t.replace(/\s+/g, " ").trim(); if (x.length <= max) return x; const c = x.slice(0, max); const p = c.lastIndexOf(". "); return p > max * 0.5 ? c.slice(0, p + 1) : `${c.replace(/\s+\S*$/, "")}…`; };

/** Message du directeur découpé : ce qu'il dit, les blocs écrits par la plateforme (terminé, fait…), ses questions. */
function decouper(contenu: string) {
  const texte: string[] = [], details: { titre: string; lignes: string[] }[] = [], questions: string[] = [];
  for (const b of contenu.split(/\n{2,}/)) {
    const l = b.split("\n");
    if (/^(Terminé|Fait|Pas fait) :$/.test(l[0])) details.push({ titre: l[0].replace(" :", ""), lignes: l.slice(1).map((x) => x.replace(/^-\s*/, "")) });
    else if (l.every((x) => /^\d+\.\s/.test(x))) questions.push(...l.map((x) => x.replace(/^\d+\.\s*/, "")));
    else texte.push(b);
  }
  return { texte: texte.join("\n\n"), details, questions };
}

/** Bulle du directeur, avec son avatar. */
function BulleDirecteur({ children, accent, heure }: { children: React.ReactNode; accent?: "attente" | "succes"; heure?: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="mt-1 grid size-8 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Bot size={16} /></div>
      <div className={`min-w-0 flex-1 space-y-2.5 rounded-2xl rounded-tl-sm border bg-card px-4 py-3 text-sm ${accent === "attente" ? "border-warning/50 shadow-[0_0_24px_var(--c-warning-soft)]" : accent === "succes" ? "border-success/50" : "border-border"}`}>
        {children}
        {heure && <div className="text-[11px] text-muted-foreground">Directeur · {heure}</div>}
      </div>
    </div>
  );
}

/**
 * Découverte : le directeur apprend l'entreprise. Un fil d'échange : ses messages, les résultats des
 * études, ses questions ; en bas, ce qu'il attend de vous maintenant (répondre, confirmer, valider).
 * Le profil est résumé par un anneau de progression, détaillé dans un panneau à droite.
 */
export default async function Decouverte({ params }: { params: Promise<{ soc: string }> }) {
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
      profil: (await sql`select *, (select max(version) from mkt.profils where departement_id = ${d.id} and valide_le is not null) as version_validee
                         from mkt.profils where departement_id = ${d.id} order by version desc limit 1`)[0],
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
  const toutes = liste(profil?.hypotheses);
  const hypotheses = toutes.filter((h) => !estConfirmee(h));
  const confirmees = toutes.filter(estConfirmee).map((h) => h.slice(0, -CONFIRMEE.length));
  const aCompleter = champs.filter((c) => c.etat === "manquant") as (ChampProfil & { etat: "manquant" })[];
  // Découverte terminée dès qu'une version a été validée ; une version plus récente (enrichie par le directeur) se relit et se valide à part.
  const valide = !!profil?.version_validee;
  const aRelire = valide && !profil.valide_le;
  const etudesFinies = etudes.filter((e) => e.statut === "succeeded").length;
  const peutValider = gerer && !!profil && !profil.valide_le && etudesFinies >= 1;
  const ouvertesTextes = new Set(ouvertes.map((q) => q.texte));
  const essentielsInconnus = champs.filter((c) => c.essentiel && c.etat === "manquant").map((c) => c.libelle.toLowerCase());
  const etudesVue = etudes.map((e) => {
    const revue = (e.revue ?? {}) as { a_corriger?: string[] };
    return {
      id: String(e.id), titre: String(e.titre), agent: String(e.agent ?? ""),
      etat: (e.statut !== "succeeded" ? "en_cours" : e.livrable === "accepte" ? "fiable" : "incomplet") as "en_cours" | "fiable" | "incomplet",
      resume: e.resume ? phrases(sansMarqueur(String(e.resume)), 260) : "",
      prudence: e.statut === "succeeded" && e.livrable !== "accepte" ? `À lire avec prudence : ${revue.a_corriger?.[0] ? phrases(revue.a_corriger[0], 140) : "la relecture n'a pas validé toutes les exigences."} Rien à faire de votre part.` : "",
    };
  });
  // Étude citée dans un bloc « Terminé » d'un message : affichée en carte dans le fil.
  const etudeDe = (ligne: string) => etudesVue.find((e) => ligne.includes(`« ${e.titre} »`));
  const autres = etapes.actions.filter((a) => !["repondre", "lire"].includes(a.verbe) && !a.lien.endsWith("#valider") && !a.lien.endsWith("#a-vous") && !a.lien.endsWith("#profil"));

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Rafraichir actif={travaille || enAttente > 0} />
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><Search size={20} className="text-primary" /> Découverte</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">Le directeur apprend {s.nom} : il vous pose ses questions, ses spécialistes étudient l'offre, le marché et la concurrence. Elle se termine quand vous validez le profil.</p>
        </div>
        <ProfilTiroir departementId={d.id} version={profil?.version ?? null} versionValidee={profil?.version_validee ?? null} valide={valide} aRelire={aRelire} champs={champs} hypotheses={hypotheses} confirmees={confirmees}
          etudes={etudesVue} peutValider={peutValider} ouvertes={ouvertes.length} soc={soc} />
      </header>
      <EtapesCompactes phases={etapes.phases} />

      {/* ── Le fil ─────────────────────────────────────────────── */}
      <div className="space-y-4 pt-2">
        {messages.length === 0 && (
          <BulleDirecteur>
            {travaille
              ? <p className="flex items-center gap-2"><Loader2 size={14} className="animate-spin text-primary" /> Je prends connaissance de l'entreprise et je prépare mes premières questions…</p>
              : <p>Présentez-moi votre activité comme à un directeur marketing que vous recrutez.</p>}
          </BulleDirecteur>
        )}
        {messages.map((m) => {
          const contenu = String(m.contenu);
          if (m.auteur === "systeme") {
            const a = lireAnnonce(contenu);
            return (
              <div key={m.id} className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-soft/20 px-4 py-3 text-sm">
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
                <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-primary-soft px-4 py-3 text-sm">
                  {reponses ? (
                    <ul className="space-y-2">{reponses.map((r, i) => { const [q, rep] = r.split(" → "); return <li key={i} className="leading-snug">{rep !== undefined ? <><span className="text-xs text-text-2">{q.replace(/^«\s*|\s*»$/g, "")}</span><br /><span className="font-medium">{rep}</span></> : r}</li>; })}</ul>
                  ) : <div className="whitespace-pre-wrap leading-relaxed">{contenu}</div>}
                  <div className="mt-1.5 text-[11px] text-muted-foreground">Vous · {heure(m.cree_le)}</div>
                </div>
              </div>
            );
          }
          const x = decouper(contenu);
          const termines = x.details.find((b) => b.titre === "Terminé")?.lignes ?? [];
          const autresDetails = x.details.filter((b) => b.titre !== "Terminé");
          return (
            <BulleDirecteur key={m.id} heure={heure(m.cree_le)}>
              {m.mission_id && (
                <Link href={`/s/${soc}/missions/${m.mission_id}`} className="flex items-center gap-1.5 text-xs font-medium text-warning hover:underline">
                  <CircleHelp size={13} /> Question d'un spécialiste · {m.mission_titre}{m.mission_statut !== "waiting" ? " (répondue)" : ""}
                </Link>
              )}
              {x.texte && <div className="whitespace-pre-wrap leading-relaxed">{x.texte}</div>}
              {termines.length > 0 && (
                <div className="grid gap-2">
                  {termines.map((l, i) => {
                    const e = etudeDe(l);
                    return e ? (
                      <Link key={i} href={`/s/${soc}/missions/${e.id}`} className="group flex items-start gap-3 rounded-lg border border-border bg-background/50 p-3 hover:border-primary/40">
                        <FileText size={16} className="mt-0.5 shrink-0 text-primary" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{e.titre}</span>{e.etat === "fiable" ? <Badge variant="succes">fiable</Badge> : <Badge variant="alerte">à lire avec prudence</Badge>}</div>
                          {e.resume && <p className="mt-1 line-clamp-2 text-xs text-text-2">{e.resume}</p>}
                          <span className="mt-1 inline-flex items-center gap-1 text-xs text-primary">Lire l'étude <ArrowRight size={11} className="transition-transform group-hover:translate-x-0.5" /></span>
                        </div>
                      </Link>
                    ) : <p key={i} className="rounded-lg bg-background/50 px-3 py-2 text-xs text-text-2">{phrases(l, 260)}</p>;
                  })}
                </div>
              )}
              {x.questions.length > 0 && (
                <ol className="space-y-1 rounded-lg bg-background/50 px-3 py-2">
                  {x.questions.map((q, i) => {
                    const ouverte = ouvertesTextes.has(q);
                    return <li key={i} className={`flex gap-2 ${ouverte ? "" : "text-muted-foreground"}`}><span className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full text-[10px] font-semibold ${ouverte ? "bg-warning-soft text-warning" : "bg-success-soft text-success"}`}>{ouverte ? i + 1 : "✓"}</span><span>{q}</span></li>;
                  })}
                  {x.questions.some((q) => ouvertesTextes.has(q)) && <li className="pt-1 text-xs text-warning">↓ à répondre en bas</li>}
                </ol>
              )}
              {autresDetails.length > 0 && (
                <details className="group text-xs text-muted-foreground">
                  <summary className="flex cursor-pointer list-none items-center gap-1 hover:text-foreground">
                    <ChevronDown size={12} className="transition-transform group-open:rotate-180" /> Ce que j'ai lancé ({autresDetails.map((b) => `${b.titre.toLowerCase()} : ${b.lignes.length}`).join(" · ")})
                  </summary>
                  <div className="mt-1.5 space-y-1.5">{autresDetails.map((b) => <div key={b.titre}><div className="font-medium text-text-2">{b.titre}</div><ul className="list-disc space-y-0.5 pl-4">{b.lignes.map((l, i) => <li key={i}>{phrases(l, 220)}</li>)}</ul></div>)}</div>
                </details>
              )}
            </BulleDirecteur>
          );
        })}

        {/* ── Maintenant ─────────────────────────────────────────── */}
        <div id="a-vous" className="scroll-mt-24 space-y-4">
          {travaille && messages.length > 0 && (
            <BulleDirecteur><p className="flex items-center gap-2 text-text-2"><Loader2 size={14} className="animate-spin text-primary" /> Je lis et je mets le profil à jour…</p></BulleDirecteur>
          )}
          {!travaille && gerer && (ouvertes.length > 0 || (!valide && profil && hypotheses.length > 0 && etudesFinies > 0)) && (
            <BulleDirecteur accent="attente">
              <div className="font-medium">{ouvertes.length ? `À vous : ${ouvertes.length} question${ouvertes.length > 1 ? "s" : ""}` : "À vous : vérifiez mes hypothèses"}</div>
              <p className="text-xs text-text-2">Répondez à ce que vous pouvez ; une question laissée vide reste ouverte, « Je ne sais pas » est une réponse utile. Tout part en un seul envoi.</p>
              <VosReponses key={`${ouvertes.length}-${messages.length}`} departementId={d.id}
                questions={ouvertes.map((q) => ({ id: q.id, texte: sansMarqueur(q.texte), de: q.de, ...choixDe(sansMarqueur(q.texte)) }))}
                hypotheses={valide ? [] : hypotheses} champs={valide ? [] : aCompleter} jetonInitial={randomUUID()} desactive={d.suspendu} />
            </BulleDirecteur>
          )}
          {!travaille && peutValider && !valide && !ouvertes.length && (
            <BulleDirecteur accent="attente">
              <div className="flex items-center gap-2 font-medium"><Stamp size={15} className="text-primary" /> J'ai fait le tour de mes questions</div>
              <p className="text-text-2">Relisez le profil (en haut à droite), puis validez-le : le stratège préparera la stratégie, en une dizaine de minutes.
                {essentielsInconnus.length ? ` Encore inconnus : ${essentielsInconnus.join(", ")}. Je poserai des hypothèses écrites, que vous pourrez corriger dans la stratégie.` : ""}</p>
              <form action={validerProfilAction}><input type="hidden" name="departement" value={d.id} /><Button><Stamp /> Valider le profil</Button></form>
            </BulleDirecteur>
          )}
          {!travaille && peutValider && !valide && ouvertes.length > 0 && (
            <p className="pl-11 text-xs text-muted-foreground">Vous pouvez aussi valider le profil tel quel depuis le détail du profil (en haut à droite) : je poserai alors des hypothèses écrites.</p>
          )}
          {valide && !ouvertes.length && (
            <BulleDirecteur accent="succes">
              <div className="flex items-center gap-2 font-medium text-success"><PartyPopper size={15} /> Découverte terminée : profil v{profil.version_validee} validé</div>
              <p className="text-text-2">Étape suivante : la stratégie. Vous pouvez toujours m'écrire ici pour préciser quelque chose{aRelire ? ` ; j'ai enrichi le profil depuis (v${profil.version}), à relire si vous voulez dans le détail du profil` : ""}.</p>
              <Button asChild size="sm"><Link href={`/s/${soc}/strategie`}>Voir la stratégie <ArrowRight /></Link></Button>
            </BulleDirecteur>
          )}
          {!travaille && enAttente > 0 && (
            <p className="flex items-center gap-2 pl-11 text-xs text-muted-foreground"><Loader2 size={12} className="animate-spin text-primary" /> {travailleurs.join(", ") || "Mon équipe"} travaille : les résultats arriveront dans ce fil.</p>
          )}
          {autres.length > 0 && (
            <div className="space-y-1 pl-11">{autres.map((a) => (
              <Link key={a.quoi} href={a.lien} className="flex items-center gap-2 rounded-lg border border-warning/40 px-3 py-2 text-sm hover:bg-warning-soft/20"><TriangleAlert size={14} className="text-warning" /> {a.quoi} <span className="ml-auto text-xs text-primary">{a.libelle} →</span></Link>
            ))}</div>
          )}
        </div>
        <DefilerEnBas n={messages.length + (travaille ? 1 : 0)} />
      </div>

      <div className="space-y-1 pl-11">
        <div className="text-xs text-muted-foreground">Écrire au directeur : une précision, une consigne, une question.</div>
        <Composeur key={messages.length} departementId={d.id} desactive={d.suspendu} jetonInitial={randomUUID()} />
        {d.suspendu && <p className="text-xs text-danger">Direction suspendue : reprenez-la pour écrire au directeur.</p>}
      </div>
    </div>
  );
}
