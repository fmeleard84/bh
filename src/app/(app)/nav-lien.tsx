"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Lien de navigation, marqué quand on est sur sa page (ou une de ses sous-pages si « prefixe »). */
export function NavLien({ href, prefixe, children, retrait }: { href: string; prefixe?: boolean; children: React.ReactNode; retrait?: boolean }) {
  const chemin = usePathname();
  const actif = chemin === href || (prefixe && chemin.startsWith(`${href}/`));
  return (
    <Link href={href} aria-current={actif ? "page" : undefined}
      className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm whitespace-nowrap hover:bg-[var(--surface-2)] ${retrait ? "md:pl-8 md:py-1.5" : ""}`}
      style={actif ? { background: "var(--accent-soft)", color: "var(--accent)", fontWeight: 600 } : undefined}>
      {children}
    </Link>
  );
}
