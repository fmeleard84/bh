import Link from "next/link";
import { ArrowRight, Check, CircleDot, Hand, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionProprietaire, Etape } from "@/server/mkt/parcours";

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
          <Hand size={18} className="shrink-0 text-warning" />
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
          Rien ne vous attend : le directeur et son équipe avancent.
          {facultatives.map((a) => <Lien key={a.quoi} href={a.lien} className="ml-2 hover:text-foreground hover:underline">Facultatif : {a.quoi} → {a.libelle}</Lien>)}
        </p>
      );
}
