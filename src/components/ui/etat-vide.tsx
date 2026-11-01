import * as React from "react";
import { cn } from "@/lib/utils";

/** État vide honnête : dit ce qui manque et ce qui le fera apparaître, sans contenu inventé. */
export function EtatVide({ icone, titre, texte, action, className }: { icone?: React.ReactNode; titre: string; texte?: string; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-6 py-10 text-center", className)}>
      {icone && <div className="mb-1 text-muted-foreground [&_svg]:size-6">{icone}</div>}
      <div className="font-medium">{titre}</div>
      {texte && <p className="max-w-md text-sm text-muted-foreground">{texte}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
