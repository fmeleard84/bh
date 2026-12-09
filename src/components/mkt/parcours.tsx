import Link from "next/link";
import { ArrowRight, BookOpen, Check, CircleDot, CircleHelp, Hand, Loader2, PencilLine, Stamp } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionProprietaire, Etape, Phase } from "@/server/mkt/parcours";
import { VERBES, type Verbe } from "@/server/mkt/a-faire";

/** Lien d'action : un lien à ancre (#…) est un lien ordinaire, pour que le navigateur défile jusqu'au bloc et le mette en évidence, même sur la page déjà ouverte. */
function Lien({ href, ...p }: React.ComponentProps<"a"> & { href: string }) {
  return href.includes("#") ? <a href={href} {...p} /> : <Link href={href} {...p} />;
}

const STYLE = {
  fait: { icone: <Check size={14} />, rond: "bg-success text-white", texte: "text-text-2" },
  en_cours: { icone: <Loader2 size={14} className="animate-spin" />, rond: "bg-primary-soft text-primary", texte: "text-foreground" },
  a_vous: { icone: <Hand size={14} />, rond: "bg-warning text-black", texte: "text-foreground font-medium" },
  a_venir: { icone: <CircleDot size={14} />, rond: "bg-surface-2 text-muted-foreground", texte: "text-muted-foreground" },
} as const;

/** Icône et couleur de chaque verbe : on reconnaît d'un coup d'œil ce qu'on attend de vous. */
export const STYLE_VERBE: Record<Verbe, { icone: React.ReactNode; classe: string }> = {
  repondre: { icone: <CircleHelp size={13} />, classe: "bg-warning-soft text-warning" },
  valider: { icone: <Stamp size={13} />, classe: "bg-primary-soft text-primary" },
  completer: { icone: <PencilLine size={13} />, classe: "bg-violet/15 text-violet" },
  lire: { icone: <BookOpen size={13} />, classe: "bg-muted text-muted-foreground" },
};
export function PastilleVerbe({ verbe }: { verbe: Verbe }) {
  const v = STYLE_VERBE[verbe];
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${v.classe}`}>{v.icone}{VERBES[verbe].libelle}</span>;
}

/**
 * Les quatre grandes étapes, de gauche à droite, avec l'étape courante expliquée : à quoi elle
 * sert et ce qui la termine. Première chose à lire en arrivant.
 */
export function Phases({ phases }: { phases: Phase[] }) {
  const courante = phases.find((p) => p.etat === "a_vous" || p.etat === "en_cours") ?? phases.find((p) => p.etat === "a_venir") ?? phases.at(-1)!;
  const i = phases.indexOf(courante);
  return (
    <section className="space-y-2">
      <ol className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {phases.map((p, n) => {
          const st = STYLE[p.etat];
          return (
            <li key={p.cle}>
              <Link href={p.lien} className={`flex h-full items-start gap-2.5 rounded-lg border p-3 transition-colors hover:bg-surface-2 ${p === courante ? (p.etat === "a_vous" ? "border-warning/70 bg-warning-soft/20" : "border-primary/50 bg-primary-soft/20") : "border-border"}`}>
                <span className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full ${st.rond}`}>{st.icone}</span>
                <span className="min-w-0">
                  <span className={`block text-sm ${st.texte}`}>{n + 1}. {p.titre}</span>
                  <span className="block text-xs text-muted-foreground">{p.etat === "fait" ? "terminé" : p.etat === "a_venir" ? "plus tard" : p.etat === "a_vous" ? "à vous" : "en cours"}{p.detail ? ` · ${p.detail}` : ""}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-muted-foreground"><span className="font-medium text-text-2">Étape {i + 1} sur 4 · {courante.titre} :</span> {courante.but} {courante.sortie}</p>
    </section>
  );
}

/** Les quatre étapes en une ligne fine (fil d'Ariane), pour les pages Découverte et Stratégie. */
export function EtapesCompactes({ phases }: { phases: Phase[] }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-1 gap-y-1 text-xs">
      {phases.map((p, n) => {
        const st = STYLE[p.etat];
        return (
          <li key={p.cle} className="flex items-center gap-1">
            {n > 0 && <span className="mx-1 h-px w-4 bg-border" />}
            <Link href={p.lien} className={`flex items-center gap-1.5 rounded-full px-2 py-1 hover:bg-surface-2 ${p.etat === "a_vous" || p.etat === "en_cours" ? "bg-card ring-1 ring-border" : ""}`}>
              <span className={`grid size-4 place-items-center rounded-full [&_svg]:size-2.5 ${st.rond}`}>{st.icone}</span>
              <span className={st.texte}>{p.titre}</span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

/** Tout ce qui vous attend, regroupé par verbe : répondre et valider d'abord, compléter et lire ensuite. */
export function ListeAVous({ actions }: { actions: ActionProprietaire[] }) {
  const ordre: Verbe[] = ["repondre", "valider", "completer", "lire"];
  const triees = [...actions].sort((a, b) => ordre.indexOf(a.verbe) - ordre.indexOf(b.verbe) || Number(!!a.facultatif) - Number(!!b.facultatif));
  if (!triees.length) return <p className="rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">Rien ne vous attend pour l'instant.</p>;
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {triees.map((a) => (
        <li key={a.quoi} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${a.facultatif ? "" : "bg-warning-soft/10"}`}>
          <PastilleVerbe verbe={a.verbe} />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{a.quoi}{a.facultatif && <span className="ml-2 text-xs font-normal text-muted-foreground">facultatif</span>}</div>
            <div className="text-xs text-text-2">{a.pourquoi}</div>
          </div>
          <Button asChild size="sm" variant={a.facultatif ? "outline" : "default"}><Lien href={a.lien}>{a.libelle} <ArrowRight /></Lien></Button>
        </li>
      ))}
    </ul>
  );
}

/** Où en est la direction, et ce qui vous attend : la première chose à lire en arrivant. */
export function Parcours({ etapes, actions }: { etapes: Etape[]; actions: ActionProprietaire[] }) {
  return (
    <section className="space-y-4">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {etapes.map((e, i) => {
          const st = STYLE[e.etat];
          return (
            <li key={e.cle}>
              <Link href={e.lien} className={`flex h-full items-start gap-2.5 rounded-lg border p-3 transition-colors hover:bg-surface-2 ${e.etat === "a_vous" ? "border-warning/60" : "border-border"}`}>
                <span className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full ${st.rond}`}>{st.icone}</span>
                <span className="min-w-0">
                  <span className={`block text-sm ${st.texte}`}>{i + 1}. {e.titre}</span>
                  <span className="block text-xs text-muted-foreground">{e.detail}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
      <AVous etapes={etapes} actions={actions} />
    </section>
  );
}

/**
 * Ce qui vous attend, sinon ce qui est en cours : affiché sur la vue d'ensemble et en tête de la
 * conversation, pour qu'on sache toujours si le directeur travaille et s'il faut faire quelque chose.
 */
export function AVous({ etapes, actions, travailleurs = [], compact = false }: { etapes: Etape[]; actions: ActionProprietaire[]; travailleurs?: string[]; compact?: boolean }) {
  // Une action facultative (relire un profil enrichi) ne masque pas le travail en cours.
  const [premiere, ...autres] = actions.some((a) => !a.facultatif) ? [...actions.filter((a) => !a.facultatif), ...actions.filter((a) => a.facultatif)] : [];
  const facultatives = actions.some((a) => !a.facultatif) ? [] : actions;
  // Étapes de mise en place : le travail en cours se compte en minutes et mérite d'être montré.
  const enCours = etapes.find((e) => e.etat === "en_cours" && ["profil", "audit", "strategie", "equipe"].includes(e.cle));
  return premiere ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 bg-warning-soft/40 px-4 py-3">
          <PastilleVerbe verbe={premiere.verbe} />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">À vous : {premiere.quoi}</div>
            <div className="text-xs text-text-2">{premiere.pourquoi}</div>
          </div>
          <Button asChild size="sm"><Lien href={premiere.lien}>{premiere.libelle} <ArrowRight /></Lien></Button>
          {autres.length > 0 && compact && (
            <span className="w-full text-xs text-text-2">et {autres.length} autre{autres.length > 1 ? "s" : ""} décision{autres.length > 1 ? "s" : ""} : voir la vue d&apos;ensemble ou les onglets.</span>
          )}
          {autres.length > 0 && !compact && (
            <ul className="w-full space-y-1 border-t border-warning/30 pt-2 text-xs text-text-2">
              {autres.map((a) => <li key={a.quoi}><Lien className="hover:text-foreground hover:underline" href={a.lien}>{a.quoi} → {a.libelle}</Lien></li>)}
            </ul>
          )}
        </div>
      ) : enCours ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-primary-soft/30 px-4 py-3">
          <Loader2 size={18} className="shrink-0 animate-spin text-primary" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">En cours : {enCours.titre.toLowerCase()} ({enCours.detail})</div>
            <div className="text-xs text-text-2">
              {travailleurs.length ? `${travailleurs.join(", ")} ${travailleurs.length > 1 ? "travaillent" : "travaille"} dessus. ` : ""}
              Rien à faire de votre côté<span className="hidden sm:inline"> : comptez quelques minutes, ce bandeau vous dira quand une décision vous revient</span>.
            </div>
            {facultatives.map((a) => <Lien key={a.quoi} href={a.lien} className="mt-1 block text-xs text-text-2 hover:text-foreground hover:underline">Facultatif : {a.quoi} → {a.libelle}</Lien>)}
          </div>
          <Button asChild size="sm" variant="outline"><Link href={enCours.lien}>Suivre <ArrowRight /></Link></Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Rien ne vous attend pour l'instant.
          {facultatives.map((a) => <Lien key={a.quoi} href={a.lien} className="ml-2 hover:text-foreground hover:underline">Facultatif : {a.quoi} → {a.libelle}</Lien>)}
        </p>
      );
}
