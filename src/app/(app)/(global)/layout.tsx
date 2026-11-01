import { Activity, Bot, LayoutDashboard, ShieldCheck } from "lucide-react";
import { requireUser } from "@/server/auth";
import { societes } from "@/server/societe";
import { Coque, NavSection } from "../coque";
import { NavLien } from "../nav-lien";

/** Hors entreprise : la vue Direction (toutes les entreprises), le pilotage technique et la conformité. */
export default async function GlobalLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const liste = await societes(user.id);
  return (
    <Coque user={user} societes={liste} nav={<>
      <NavSection titre="Direction">
        <NavLien href="/"><LayoutDashboard /> Vue d'ensemble</NavLien>
        <NavLien href="/specialistes"><Bot /> Spécialistes</NavLien>
      </NavSection>
      <NavSection titre="Exploitation">
        <NavLien href="/pilotage"><Activity /> Pilotage</NavLien>
        <NavLien href="/conformite"><ShieldCheck /> Conformité</NavLien>
      </NavSection>
    </>}>
      {children}
    </Coque>
  );
}
