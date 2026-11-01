import * as React from "react";
import { cn } from "@/lib/utils";

/** Indicateur : valeur, libellé, précision. Une valeur absente s'affiche « — », jamais un 0 inventé. */
export function Chiffre({ valeur, libelle, precision, className }: { valeur: React.ReactNode | null; libelle: string; precision?: string; className?: string }) {
  return (
    <div className={cn("rounded-lg border border-border bg-card p-4", className)}>
      <div className="text-xs text-muted-foreground">{libelle}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{valeur ?? "—"}</div>
      {precision && <div className="mt-0.5 text-xs text-muted-foreground">{precision}</div>}
    </div>
  );
}
