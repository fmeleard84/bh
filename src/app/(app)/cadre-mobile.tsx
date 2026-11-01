"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";

/** Sur mobile : barre du haut et navigation en tiroir, refermé à chaque changement de page. */
export function CadreMobile({ barre }: { barre: React.ReactNode }) {
  const [ouvert, setOuvert] = useState(false);
  const chemin = usePathname();
  useEffect(() => setOuvert(false), [chemin]);
  return (
    <div className="md:hidden">
      <div className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-border bg-sidebar/90 px-4 backdrop-blur">
        <button onClick={() => setOuvert(true)} className="rounded-md p-1.5 hover:bg-muted" aria-label="Ouvrir la navigation"><Menu size={20} /></button>
        <span className="font-semibold">BH</span>
      </div>
      {ouvert && (
        <div className="fixed inset-0 z-50">
          <div className="absolute inset-0 bg-black/60" onClick={() => setOuvert(false)} />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-border bg-sidebar">
            <button onClick={() => setOuvert(false)} className="absolute right-3 top-3 rounded-md p-1.5 hover:bg-muted" aria-label="Fermer"><X size={18} /></button>
            {barre}
          </div>
        </div>
      )}
    </div>
  );
}
