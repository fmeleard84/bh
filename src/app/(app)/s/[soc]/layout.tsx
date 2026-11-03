import { notFound } from "next/navigation";
import { BarChart3, Bot, Building2, CalendarCheck, Compass, Crosshair, FileText, Megaphone, MessageCircle, MessagesSquare, Target, UserPlus, Users } from "lucide-react";
import { requireUser } from "@/server/auth";
import { societes } from "@/server/societe";
import { Coque, NavSection } from "../../coque";
import { NavLien } from "../../nav-lien";
import { asUser } from "@/server/db";
import { parcours } from "@/server/mkt/parcours";
import { AVous } from "@/components/mkt/parcours";
import { BandeauOnglets } from "@/components/mkt/bandeau-onglets";

/**
 * Dans une entreprise, tout ne concerne qu'elle : sa direction marketing, puis l'équipe
 * prospection (tableau de bord, recherches avec le conseiller, cibles, comptes).
 */
export default async function SocieteLayout({ children, params }: { children: React.ReactNode; params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const toutes = await societes(user.id);
  const s = toutes.find((x) => x.code === soc);
  if (!s) notFound();
  const base = `/s/${s.code}`;
  // Ce qui vous attend, ou ce qui est en cours : en tête de chaque onglet de la direction.
  const etat = s.departement_id ? await asUser(user.id, async (sql) => ({
    etapes: await parcours(sql, s.departement_id!, s.code),
    travailleurs: (await sql`select distinct contexte->>'agent_nom' as nom from mkt.missions where departement_id = ${s.departement_id!} and type = 'agent' and statut in ('queued', 'running', 'waiting') and contexte->>'agent_nom' is not null`).map((x) => String(x.nom)),
  })) : null;
  return (
    <Coque user={user} societes={toutes} courante={s.code} accent={s.accent} nav={<>
      <NavSection titre="Direction marketing">
        <NavLien href={base}><Compass /> Vue d'ensemble</NavLien>
        {s.departement_id && <NavLien href={`${base}/direction`}><MessageCircle /> Conversation</NavLien>}
        {s.departement_id && <NavLien href={`${base}/strategie`}><Target /> Stratégie</NavLien>}
        {s.departement_id && <NavLien href={`${base}/equipe`}><Users /> Équipe</NavLien>}
        {s.departement_id && <NavLien href={`${base}/contenus`}><FileText /> Contenus</NavLien>}
        {s.departement_id && <NavLien href={`${base}/campagnes`}><Megaphone /> Campagnes</NavLien>}
        {s.departement_id && <NavLien href={`${base}/leads`}><UserPlus /> Leads</NavLien>}
        {s.departement_id && <NavLien href={`${base}/resultats`}><BarChart3 /> Résultats</NavLien>}
        <NavLien href={`${base}/specialistes`}><Bot /> Spécialistes</NavLien>
      </NavSection>
      <NavSection titre="Prospection">
        <NavLien href={`${base}/prospection`}><CalendarCheck /> Tableau de bord</NavLien>
        <NavLien href={`${base}/recherches`} prefixe><MessagesSquare /> Recherches</NavLien>
        <NavLien href={`${base}/cibles`}><Crosshair /> Cibles</NavLien>
        {s.cibles.map((c) => (
          <NavLien key={c.code} href={`${base}/cibles/${c.code}`} retrait>
            <span className="truncate" title={c.nom}>{c.nom}</span>
          </NavLien>
        ))}
        <NavLien href={`${base}/comptes`} prefixe><Building2 /> Comptes</NavLien>
      </NavSection>
    </>}>
      {etat && <BandeauOnglets base={base}><AVous etapes={etat.etapes.etapes} actions={etat.etapes.actions} travailleurs={etat.travailleurs} /></BandeauOnglets>}
      {children}
    </Coque>
  );
}
