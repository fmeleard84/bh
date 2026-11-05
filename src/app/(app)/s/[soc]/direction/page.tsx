import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, Bot, CheckCircle2, CircleHelp, Hand, Loader2 } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { societe } from "@/server/societe";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Composeur } from "@/components/mkt/composeur";
import { Rafraichir } from "@/components/mkt/rafraichir";
import { validerProfilAction } from "../../../mkt-actions";
import { ActiviteEnDirect } from "@/components/mkt/activite";
import { activite } from "@/server/mkt/activite";
import { DefilerEnBas } from "@/components/mkt/defiler-en-bas";
import { AVous } from "@/components/mkt/parcours";
import { parcours } from "@/server/mkt/parcours";
import { sansMarqueur } from "@/server/mkt/controles";
import { lireAnnonce } from "@/server/mkt/annonces";

export const dynamic = "force-dynamic";

const texte = (x: unknown) => (x && typeof x === "object" && "texte" in x ? sansMarqueur(String((x as { texte: string }).texte)) : "");
const liste = (x: unknown) => (Array.isArray(x) ? (x as unknown[]).map((y) => sansMarqueur(String(y))) : []);

/**
 * Conversation avec le directeur marketing. Chaque message déclenche un tour du directeur ;
 * la page se rafraîchit tant qu'il travaille. À droite, le profil tel qu'il le tient à jour.
 */
export default async function Conversation({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const s = await societe(user.id, soc);
  if (!s) notFound();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);

  const [gerer, { messages, profil, travaille, enAttente, act, etapes, travailleurs }] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, async (sql) => ({
      messages: await sql`select m.id, m.auteur, m.contenu, m.mission_id, m.cree_le, x.statut as mission_statut, x.titre as mission_titre
                          from mkt.messages m left join mkt.missions x on x.id = m.mission_id
                          where m.departement_id = ${d.id} order by m.cree_le`,
      profil: (await sql`select * from mkt.profils where departement_id = ${d.id} order by version desc limit 1`)[0],
      travaille: (await sql`select count(*)::int as n from mkt.missions where departement_id = ${d.id} and type = 'tour_directeur' and statut in ('queued', 'running')`)[0].n > 0,
      enAttente: (await sql`select count(*)::int as n from mkt.missions where departement_id = ${d.id} and type = 'agent' and statut in ('queued', 'running')`)[0].n,
      act: await activite(sql, d.id),
      etapes: await parcours(sql, d.id, soc),
      travailleurs: (await sql`select distinct contexte->>'agent_nom' as nom from mkt.missions where departement_id = ${d.id} and type = 'agent' and statut in ('queued', 'running', 'waiting') and contexte->>'agent_nom' is not null`).map((x) => String(x.nom)),
    })),
  ]);
  // Questions du dernier message du directeur, s'il attend une réponse : épinglées au-dessus de la saisie.
  const dernier = messages.filter((m) => m.auteur !== "systeme").at(-1);
  const questionsEnAttente = dernier && dernier.auteur === "directeur" && !travaille
    ? String(dernier.contenu).split("\n").filter((l) => /^\s*(\d+\.|-)\s/.test(l)).map((l) => l.replace(/^\s*(\d+\.|-)\s*/, ""))
    : [];
  const heure = (x: Date) => new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" }).format(x);
  const lignes: [string, string][] = profil ? [
    ["Offre", liste(profil.offre).join(" · ")], ["Modèle économique", texte(profil.modele_economique)],
    ["Segments", liste(profil.segments).join(" · ")], ["Zones", liste(profil.marches).join(" · ")],
    ["Clients actuels", texte(profil.clients_actuels)], ["Réseau", texte(profil.reseau)],
    ["Cycle de vente", texte(profil.cycle_vente)], ["Valeur d'un client", texte(profil.valeur_client)], ["Marge", texte(profil.marge)],
    ["Capacité de production", texte(profil.capacite_production)], ["Ce qui fait hésiter", texte(profil.frein_achat)],
    ["Capacité commerciale", texte(profil.capacite_commerciale)], ["Objectifs", texte(profil.objectifs)],
    ["Budget", texte(profil.budget)], ["Contraintes", liste(profil.contraintes).join(" · ")],
  ] : [];

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <Rafraichir actif={travaille || enAttente > 0} />
      <section className="flex min-h-[70vh] flex-col">
        <header className="mb-4 flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-primary-soft text-primary"><Bot size={20} /></div>
          <div>
            <h1 className="text-xl font-semibold">Directeur marketing · {s.nom}</h1>
            <p className="text-sm text-muted-foreground">
              {travaille ? <span className="inline-flex items-center gap-1.5 text-primary"><Loader2 size={13} className="animate-spin" /> réfléchit…</span>
                : enAttente ? `Son équipe travaille : ${travailleurs.join(", ") || `${enAttente} mission${enAttente > 1 ? "s" : ""}`}` : "Disponible"}
            </p>
          </div>
        </header>

        <div className="flex-1 space-y-4">
          {messages.length === 0 && (
            travaille ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-primary/40 bg-card p-8 text-center shadow-[0_0_30px_var(--c-primary-soft)]">
                <Loader2 size={26} className="animate-spin text-primary" />
                <div className="font-medium">Votre directeur prend connaissance de l'entreprise</div>
                <p className="max-w-md text-sm text-muted-foreground">Il lit ce que vous avez saisi, prépare ses premières questions et lance l'audit par ses spécialistes. Son premier message arrive dans quelques secondes.</p>
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">Présentez votre activité comme à un directeur marketing que vous recrutez.</p>
            )
          )}
          {messages.map((m) => {
            const moi = m.auteur === "proprietaire";
            if (m.auteur === "systeme") {
              // Annonce écrite par la plateforme : une décision vous revient, avec le bouton qui y mène.
              const a = lireAnnonce(String(m.contenu));
              return (
                <div key={m.id} className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-soft/30 px-4 py-3 text-sm">
                  <Hand size={16} className="mt-0.5 shrink-0 text-warning" />
                  <div className="min-w-0 flex-1">
                    <div className="leading-relaxed">{a.texte}</div>
                    <div className="mt-1 text-[11px] text-muted-foreground">Plateforme · {heure(m.cree_le)}</div>
                  </div>
                  {a.lien && <Button asChild size="sm" variant="outline" className="shrink-0"><Link href={a.lien}>{a.libelle} <ArrowRight /></Link></Button>}
                </div>
              );
            }
            return (
              <div key={m.id} className={`flex ${moi ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm ${moi ? "rounded-br-sm bg-primary-soft" : "rounded-bl-sm border border-border bg-card"}`}>
                  {m.mission_id && (
                    <Link href={`/s/${soc}/missions/${m.mission_id}`} className="mb-2 flex items-center gap-1.5 text-xs font-medium text-warning hover:underline">
                      <CircleHelp size={13} /> Question d'un spécialiste · {m.mission_titre}{m.mission_statut !== "waiting" ? " (répondue)" : ""}
                    </Link>
                  )}
                  <div className="whitespace-pre-wrap leading-relaxed">{m.contenu}</div>
                  <div className="mt-1.5 text-[11px] text-muted-foreground">{moi ? "Vous" : "Directeur"} · {heure(m.cree_le)}</div>
                </div>
              </div>
            );
          })}
          {travaille && messages.length > 0 && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={14} className="animate-spin text-primary" /> Le directeur réfléchit…</div>
          )}
          {!travaille && enAttente > 0 && (
            <div className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary-soft/40 px-4 py-3 text-sm">
              <Loader2 size={15} className="animate-spin text-primary" /> En cours : {travailleurs.join(", ") || `${enAttente} mission${enAttente > 1 ? "s" : ""}`}. Vous n'avez rien à faire, le résultat arrivera ici.
            </div>
          )}
          <DefilerEnBas n={messages.length + (travaille ? 1 : 0) + (enAttente ? 1 : 0)} />
        </div>

        <div className="sticky bottom-4 mt-6 space-y-2">
          {/* Toujours sous les yeux, même en bas de la conversation : ce qui est en cours, ou ce qui vous attend. */}
          {messages.length > 0 && !travaille && questionsEnAttente.length === 0 && (
            <div className="rounded-lg bg-background/95 shadow-lg backdrop-blur"><AVous etapes={etapes.etapes} actions={etapes.actions.filter((a) => a.libelle !== "Répondre")} travailleurs={travailleurs} compact /></div>
          )}
          {questionsEnAttente.length > 0 && (
            <div className="max-h-44 overflow-y-auto rounded-xl border border-warning/40 bg-elevated/95 px-4 py-3 text-sm shadow-lg backdrop-blur">
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-warning"><CircleHelp size={13} /> Les questions du directeur, auxquelles vous répondez</div>
              <ol className="list-decimal space-y-0.5 pl-5 text-text-2">{questionsEnAttente.map((q, i) => <li key={i}>{q}</li>)}</ol>
            </div>
          )}
          <Composeur key={messages.length} departementId={d.id} desactive={d.suspendu} jetonInitial={randomUUID()} />
          {d.suspendu && <p className="mt-2 text-xs text-danger">Direction suspendue : reprenez-la pour converser.</p>}
        </div>
      </section>

      <aside className="space-y-4">
        {(act.missions.length > 0 || act.attend === "strategie") && <ActiviteEnDirect a={{ ...act, attend_proprietaire: act.attend === "strategie", attend: act.attend === "strategie" ? "strategie" : null, directeur_travaille: false }} soc={soc} compact />}
        <Card id="profil" className="scroll-mt-20 transition-shadow target:ring-2 target:ring-primary">
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm">Profil de l'entreprise</CardTitle>
              {profil && <Badge variant={profil.valide_le ? "succes" : "alerte"}>v{profil.version}{profil.valide_le ? " · validé" : ""}</Badge>}
            </div>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {lignes.map(([k, v]) => (
              <div key={k}>
                <div className="text-xs text-muted-foreground">{k}</div>
                <div className={v ? "text-text-2" : "italic text-muted-foreground/70"}>{v || "à établir"}</div>
              </div>
            ))}
            {liste(profil?.hypotheses).length > 0 && (
              <div>
                <div className="text-muted-foreground">Hypothèses à confirmer</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-text-2">{liste(profil.hypotheses).map((q) => <li key={q}>{q}</li>)}</ul>
              </div>
            )}
            {liste(profil?.questions_ouvertes).length > 0 && (
              <div>
                <div className="text-xs text-muted-foreground">Questions ouvertes</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-text-2">{liste(profil.questions_ouvertes).map((q) => <li key={q}>{q}</li>)}</ul>
              </div>
            )}
            {gerer && profil && !profil.valide_le && (
              <form action={validerProfilAction} className="pt-2">
                <input type="hidden" name="departement" value={d.id} />
                <Button variant="secondary" size="sm" className="w-full"><CheckCircle2 /> Valider ce profil</Button>
                <p className="mt-1.5 text-xs text-muted-foreground">Le profil validé devient la référence du directeur ; toute correction créera une nouvelle version.</p>
              </form>
            )}
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}
