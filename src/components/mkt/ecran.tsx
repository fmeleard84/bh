import Link from "next/link";
import { ArrowRight, CheckCircle2, CircleDashed, Hand, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EtapesCompactes } from "@/components/mkt/parcours";
import type { Phase } from "@/server/mkt/parcours";

/**
 * Grammaire commune des écrans de la direction marketing, de la Découverte aux Résultats :
 * 1. en-tête (titre, une phrase d'utilité, les quatre étapes) ;
 * 2. bandeau d'état : où en est cet écran, et ce qu'on attend de vous (une seule chose) ;
 * 3. « En bref » : quelques tuiles chiffrées ;
 * 4. sections numérotées ; le détail s'ouvre à la demande (repli ou panneau à droite).
 */
export function EnTete({ titre, sousTitre, phases, droite }: { titre: string; sousTitre: string; phases?: Phase[]; droite?: React.ReactNode }) {
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight">{titre}</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{sousTitre}</p>
        </div>
        {droite}
      </div>
      {phases && <EtapesCompactes phases={phases} />}
    </header>
  );
}

export type Ton = "a_vous" | "en_cours" | "succes" | "danger" | "neutre";
const TON: Record<Ton, { cadre: string; icone: React.ReactNode }> = {
  a_vous: { cadre: "border-warning/50 bg-warning-soft/20 shadow-[0_0_24px_var(--c-warning-soft)]", icone: <Hand size={18} className="text-warning" /> },
  en_cours: { cadre: "border-primary/40 bg-primary-soft/20", icone: <Loader2 size={18} className="animate-spin text-primary" /> },
  succes: { cadre: "border-success/40 bg-success-soft/20", icone: <CheckCircle2 size={18} className="text-success" /> },
  danger: { cadre: "border-danger/50 bg-danger-soft/20", icone: <XCircle size={18} className="text-danger" /> },
  neutre: { cadre: "border-border bg-card", icone: <CircleDashed size={18} className="text-muted-foreground" /> },
};

/** Bandeau d'état d'un écran : un titre, une phrase, au plus une action. */
export function Bandeau({ ton, titre, texte, action }: { ton: Ton; titre: string; texte?: React.ReactNode; action?: { libelle: string; lien: string } }) {
  const t = TON[ton];
  return (
    <div className={`flex flex-wrap items-start gap-3 rounded-xl border px-4 py-3 ${t.cadre}`}>
      <span className="mt-0.5 shrink-0">{t.icone}</span>
      <div className="min-w-0 flex-1 text-sm"><div className="font-medium">{titre}</div>{texte && <div className="text-text-2">{texte}</div>}</div>
      {action && <Button asChild size="sm" variant={ton === "a_vous" ? "default" : "outline"} className="shrink-0"><Link href={action.lien}>{action.libelle} <ArrowRight /></Link></Button>}
    </div>
  );
}

export type TonTuile = "succes" | "danger" | "alerte" | undefined;
export function Tuile({ titre, valeur, detail, icone, ton, lien }: { titre: string; valeur: string; detail?: string; icone?: React.ReactNode; ton?: TonTuile; lien?: string }) {
  const couleur = ton === "danger" ? "text-danger" : ton === "succes" ? "text-success" : ton === "alerte" ? "text-warning" : "";
  return (
    <div className={`h-full rounded-lg border p-3 ${ton === "danger" ? "border-danger/40 bg-danger-soft/20" : ton === "succes" ? "border-success/40 bg-success-soft/20" : ton === "alerte" ? "border-warning/40 bg-warning-soft/10" : "border-border"} ${lien ? "transition-colors hover:border-primary/50" : ""}`}>
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">{icone}{titre}</div>
      <div className={`mt-0.5 text-lg font-semibold tabular-nums ${couleur}`}>{valeur}</div>
      {detail && <div className="line-clamp-2 text-[11px] text-text-2">{detail}</div>}
      {lien && <div className="mt-1 text-[11px] text-primary">Voir →</div>}
    </div>
  );
}

/** Rangée de tuiles ; une tuile avec `lien` devient cliquable. */
export function Tuiles({ items }: { items: (React.ComponentProps<typeof Tuile> & { cle?: string })[] }) {
  return (
    <div className={`grid grid-cols-2 gap-2 ${items.length >= 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
      {items.map((t) => t.lien ? <Link key={t.cle ?? t.titre} href={t.lien}><Tuile {...t} /></Link> : <Tuile key={t.cle ?? t.titre} {...t} />)}
    </div>
  );
}

/** Section numérotée ; `action` à droite du titre (Retoucher, Tout valider…). */
export function Section({ n, titre, description, action, children, id }: { n?: number; titre: string; description?: string; action?: React.ReactNode; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} className="scroll-mt-24 rounded-xl border border-border bg-card p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 font-semibold">{n !== undefined && <span className="grid size-6 place-items-center rounded-full bg-surface-2 text-xs text-text-2">{n}</span>}{titre}</h2>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      <div className="space-y-3 text-sm">{children}</div>
    </section>
  );
}
