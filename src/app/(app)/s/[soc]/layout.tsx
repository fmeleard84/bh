import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Building2, CalendarCheck, Crosshair, MessagesSquare } from "lucide-react";
import { requireUser } from "@/server/auth";
import { societes } from "@/server/societe";
import { Coque } from "../../coque";
import { NavLien } from "../../nav-lien";
import { ChoixSociete } from "../../choix-societe";

/**
 * Dans une société, tout ne concerne qu'elle : tableau de bord, recherches avec le
 * conseiller, cibles (définition et modèle de séquence), comptes.
 */
export default async function SocieteLayout({ children, params }: { children: React.ReactNode; params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const toutes = await societes(user.id);
  const s = toutes.find((x) => x.code === soc);
  if (!s) notFound();
  const base = `/s/${s.code}`;
  return (
    <Coque user={user} haut={<div className="space-y-2">
      <Link href="/" className="muted text-xs flex items-center gap-1 hover:underline"><ArrowLeft size={12} /> Toutes les sociétés</Link>
      <ChoixSociete courante={s.code} societes={toutes.map(({ code, nom }) => ({ code, nom }))} />
    </div>} nav={<>
      <NavLien href={base}><CalendarCheck size={16} /> Tableau de bord</NavLien>
      <NavLien href={`${base}/recherches`} prefixe><MessagesSquare size={16} /> Mes recherches</NavLien>
      <NavLien href={`${base}/cibles`}><Crosshair size={16} /> Mes cibles</NavLien>
      {s.cibles.map((c) => (
        <NavLien key={c.code} href={`${base}/cibles/${c.code}`} retrait>
          <span className="truncate max-w-40" title={c.nom}>{c.nom}</span>
        </NavLien>
      ))}
      <NavLien href={`${base}/comptes`} prefixe><Building2 size={16} /> Comptes</NavLien>
    </>}>
      {children}
    </Coque>
  );
}
