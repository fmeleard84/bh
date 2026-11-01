"use client";

import { LogOut, ChevronsUpDown } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export function MenuUtilisateur({ nom, email, deconnexion }: { nom: string; email: string; deconnexion: () => Promise<void> }) {
  const initiales = nom.split(/\s+/).map((m) => m[0]).join("").slice(0, 2).toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left hover:bg-muted">
        <span className="grid size-8 place-items-center rounded-full bg-secondary text-xs font-semibold">{initiales}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{nom}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{email}</span>
        </span>
        <ChevronsUpDown size={14} className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        <DropdownMenuLabel>{email}</DropdownMenuLabel>
        <form action={deconnexion}>
          <DropdownMenuItem asChild><button type="submit" className="w-full"><LogOut /> Se déconnecter</button></DropdownMenuItem>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
