"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** Lien de navigation, marqué quand on est sur sa page (ou une de ses sous-pages si « prefixe »). */
export function NavLien({ href, prefixe, children, retrait }: { href: string; prefixe?: boolean; children: React.ReactNode; retrait?: boolean }) {
  const chemin = usePathname();
  const actif = chemin === href || (prefixe && chemin.startsWith(`${href}/`));
  return (
    <Link href={href} aria-current={actif ? "page" : undefined}
      className={cn(
        "group relative flex items-center gap-2.5 rounded-md px-3 py-1.5 text-sm text-text-2 transition-colors hover:bg-muted hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0",
        retrait && "pl-9 py-1 text-[13px]",
        actif && "bg-muted text-foreground font-medium",
      )}>
      {actif && <span className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-marque" />}
      {children}
    </Link>
  );
}
