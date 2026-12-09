"use client";

import * as React from "react";
import * as D from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/** Panneau latéral (à droite), pour le détail d'un élément sans quitter la page. */
export const Tiroir = D.Root;
export const TiroirDeclencheur = D.Trigger;

export function TiroirContenu({ titre, description, className, children, pied }: { titre: string; description?: string; className?: string; children: React.ReactNode; pied?: React.ReactNode }) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] fondu-entree" />
      <D.Content className={cn("fixed inset-y-0 right-0 z-50 flex w-full max-w-lg flex-col border-l border-border bg-elevated shadow-2xl outline-none tiroir-entree", className)}>
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div>
            <D.Title className="text-base font-semibold">{titre}</D.Title>
            {description ? <D.Description className="mt-0.5 text-xs text-muted-foreground">{description}</D.Description> : <D.Description className="sr-only">{titre}</D.Description>}
          </div>
          <D.Close className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Fermer"><X size={16} /></D.Close>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {pied && <div className="border-t border-border px-5 py-4">{pied}</div>}
      </D.Content>
    </D.Portal>
  );
}
