import Link from "next/link";
import { ArrowRight, Check, CircleDot, Hand, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionProprietaire, Etape } from "@/server/mkt/parcours";

const STYLE = {
  fait: { icone: <Check size={14} />, rond: "bg-success text-white", texte: "text-text-2" },
  en_cours: { icone: <Loader2 size={14} className="animate-spin" />, rond: "bg-primary-soft text-primary", texte: "text-foreground" },
  a_vous: { icone: <Hand size={14} />, rond: "bg-warning text-black", texte: "text-foreground font-medium" },
  a_venir: { icone: <CircleDot size={14} />, rond: "bg-surface-2 text-muted-foreground", texte: "text-muted-foreground" },
} as const;

/** Où en est la direction, et ce qui vous attend : la première chose à lire en arrivant. */
export function Parcours({ etapes, actions }: { etapes: Etape[]; actions: ActionProprietaire[] }) {
  const [premiere, ...autres] = actions;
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
      {premiere ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/50 bg-warning-soft/40 px-4 py-3">
          <Hand size={18} className="shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">À vous : {premiere.quoi}</div>
            <div className="text-xs text-text-2">{premiere.pourquoi}</div>
          </div>
          <Button asChild size="sm"><Link href={premiere.lien}>{premiere.libelle} <ArrowRight /></Link></Button>
          {autres.length > 0 && (
            <ul className="w-full space-y-1 border-t border-warning/30 pt-2 text-xs text-text-2">
              {autres.map((a) => <li key={a.quoi}><Link className="hover:text-foreground hover:underline" href={a.lien}>{a.quoi} → {a.libelle}</Link></li>)}
            </ul>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Rien ne vous attend : le directeur et son équipe avancent.</p>
      )}
    </section>
  );
}
