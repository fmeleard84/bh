import Link from "next/link";
import { Activity, Building, ShieldCheck } from "lucide-react";
import { requireUser } from "@/server/auth";
import { Coque } from "../coque";
import { NavLien } from "../nav-lien";

/** Hors société : l'accueil (les sociétés), le pilotage technique et la conformité. */
export default async function GlobalLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  return (
    <Coque user={user} haut={<Link href="/" className="font-bold text-lg">BH</Link>} nav={<>
      <NavLien href="/"><Building size={16} /> Sociétés</NavLien>
      <NavLien href="/pilotage"><Activity size={16} /> Pilotage</NavLien>
      <NavLien href="/conformite"><ShieldCheck size={16} /> Conformité</NavLien>
    </>}>
      {children}
    </Coque>
  );
}
