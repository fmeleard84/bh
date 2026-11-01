import { redirect } from "next/navigation";
import { LogOut } from "lucide-react";
import { logout, type SessionUser } from "@/server/auth";

async function deconnexion() {
  "use server";
  await logout();
  redirect("/login");
}

/** Coque commune : barre latérale (en haut sur mobile) et contenu pleine largeur, 10 % de marge. */
export function Coque({ user, haut, children, nav }: { user: SessionUser; haut: React.ReactNode; nav: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="min-h-screen md:flex">
      <aside className="md:w-60 md:min-h-screen md:sticky md:top-0 md:self-start border-b md:border-b-0 md:border-r p-4 flex flex-wrap md:flex-col md:flex-nowrap gap-1"
        style={{ borderColor: "var(--border)" }}>
        <div className="w-full md:mb-4">{haut}</div>
        <nav className="flex md:flex-col gap-1 overflow-x-auto w-full">{nav}</nav>
        <form action={deconnexion} className="md:mt-auto pt-4 hidden md:block">
          <div className="muted text-xs mb-2">{user.nom}</div>
          <button className="flex items-center gap-2 text-sm muted" type="submit"><LogOut size={14} /> Sortir</button>
        </form>
      </aside>
      <main className="flex-1 min-w-0 px-4 py-4 md:px-[10%] md:py-8">{children}</main>
    </div>
  );
}
