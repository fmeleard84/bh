import { redirect } from "next/navigation";
import { logout, type SessionUser } from "@/server/auth";
import type { Societe } from "@/server/societe";
import { CadreMobile } from "./cadre-mobile";
import { MenuUtilisateur } from "./menu-utilisateur";
import { SelecteurSociete } from "./selecteur-societe";

async function deconnexion() {
  "use server";
  await logout();
  redirect("/login");
}

/** Section de navigation titrée. */
export function NavSection({ titre, children }: { titre?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      {titre && <div className="px-3 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">{titre}</div>}
      {children}
    </div>
  );
}

/**
 * Coque commune : barre latérale (repliée derrière un bouton sur mobile), sélecteur
 * d'entreprise, navigation, utilisateur. Dans une entreprise, `accent` (couleur de la marque)
 * est posé sur --marque : on sait toujours où l'on est.
 */
export function Coque({ user, societes, courante, accent, nav, children }: {
  user: SessionUser; societes: Pick<Societe, "code" | "nom" | "accent">[]; courante?: string; accent?: string | null;
  nav: React.ReactNode; children: React.ReactNode;
}) {
  const style = accent ? ({ "--marque": accent } as React.CSSProperties) : undefined;
  const barre = (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="flex items-center gap-2.5 px-2 py-2">
        <div className="grid size-8 place-items-center rounded-md bg-gradient-to-br from-primary to-violet text-sm font-black text-primary-foreground glow-primary">BH</div>
        <div className="leading-tight">
          <div className="text-sm font-semibold">BH</div>
          <div className="text-[11px] text-muted-foreground">Directions marketing</div>
        </div>
      </div>
      <SelecteurSociete courante={courante} societes={societes.map(({ code, nom, accent }) => ({ code, nom, accent }))} />
      <nav className="-mx-1 flex-1 overflow-y-auto px-1">{nav}</nav>
      <MenuUtilisateur nom={user.nom} email={user.email} deconnexion={deconnexion} />
    </div>
  );
  return (
    <div className="min-h-screen md:flex" style={style}>
      <CadreMobile barre={barre} />
      <aside className="hidden md:block md:w-64 md:shrink-0 md:sticky md:top-0 md:h-screen border-r border-border bg-sidebar">
        {barre}
      </aside>
      <main className="flex-1 min-w-0 bg-mesh">
        <div className="mx-auto w-full max-w-7xl px-4 py-6 md:px-8 md:py-8">{children}</div>
      </main>
    </div>
  );
}
