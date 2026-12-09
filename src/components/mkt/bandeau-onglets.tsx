"use client";
import { usePathname } from "next/navigation";

/**
 * Le bandeau « à vous / en cours » en tête des onglets de la direction marketing. La vue
 * d'ensemble (parcours complet) et la conversation (bandeau au-dessus de la saisie) ont le leur.
 */
export function BandeauOnglets({ base, children }: { base: string; children: React.ReactNode }) {
  const p = usePathname();
  // La page Stratégie a son propre panneau « À trancher par vous ».
  const onglets = ["equipe", "contenus", "campagnes", "leads", "resultats", "missions"];
  if (!onglets.some((o) => p === `${base}/${o}` || p.startsWith(`${base}/${o}/`))) return null;
  return <div className="mb-6">{children}</div>;
}
