"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Hand } from "lucide-react";
import type { ActionProprietaire } from "@/server/mkt/parcours";

/**
 * Ligne discrète en tête des écrans de mise en œuvre et de pilotage : ce qui vous attend AILLEURS
 * (l'écran courant le dit lui-même dans son bandeau d'état). La vue d'ensemble, la Découverte et
 * la Stratégie ont leur propre « À vous ».
 */
export function BandeauOnglets({ base, actions }: { base: string; actions: ActionProprietaire[] }) {
  const p = usePathname();
  const onglets = ["equipe", "contenus", "campagnes", "leads", "resultats", "missions"];
  if (!onglets.some((o) => p === `${base}/${o}` || p.startsWith(`${base}/${o}/`))) return null;
  const ailleurs = actions.filter((a) => !a.facultatif && a.lien.split("#")[0] !== p && a.verbe !== "lire");
  if (!ailleurs.length) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-2 text-xs">
      <span className="flex items-center gap-1 text-muted-foreground"><Hand size={12} className="text-warning" /> Ailleurs, à vous :</span>
      {ailleurs.map((a) => (
        <Link key={a.quoi} href={a.lien} className="rounded-full border border-warning/40 px-2.5 py-0.5 text-text-2 transition-colors hover:border-warning hover:text-foreground">{a.quoi}</Link>
      ))}
    </div>
  );
}
