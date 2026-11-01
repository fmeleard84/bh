"use client";

import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronsUpDown, LayoutDashboard } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const Pastille = ({ couleur }: { couleur: string | null }) => (
  <span className="size-2.5 shrink-0 rounded-full" style={{ background: couleur ?? "var(--c-primary)", boxShadow: `0 0 8px ${couleur ?? "var(--c-primary)"}` }} />
);

/**
 * Passer d'une entreprise à l'autre en restant dans la même rubrique (/s/ttgg/cibles/x →
 * /s/velosiq/cibles) : le détail d'un objet n'existe pas ailleurs. « Vue Direction » ramène
 * à l'accueil de toutes les entreprises.
 */
export function SelecteurSociete({ courante, societes }: { courante?: string; societes: { code: string; nom: string; accent: string | null }[] }) {
  const chemin = usePathname();
  const router = useRouter();
  const rubrique = chemin.startsWith("/s/") ? chemin.split("/")[3] : undefined;
  const s = societes.find((x) => x.code === courante);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex w-full items-center gap-2.5 rounded-md border border-border bg-card px-3 py-2 text-left text-sm hover:border-primary/50">
        {s ? <Pastille couleur={s.accent} /> : <LayoutDashboard size={15} className="text-primary" />}
        <span className="min-w-0 flex-1 truncate font-medium">{s ? s.nom : "Vue Direction"}</span>
        <ChevronsUpDown size={14} className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[var(--radix-dropdown-menu-trigger-width)]">
        <DropdownMenuItem onSelect={() => router.push("/")}><LayoutDashboard className="text-primary" /> Vue Direction {!s && <Check className="ml-auto" />}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Entreprises</DropdownMenuLabel>
        {societes.map((x) => (
          <DropdownMenuItem key={x.code} onSelect={() => router.push(`/s/${x.code}${rubrique ? `/${rubrique}` : ""}`)}>
            <Pastille couleur={x.accent} /> {x.nom} {x.code === courante && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
