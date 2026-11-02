import Link from "next/link";
import { Badge } from "@/components/ui/badge";

/** Statuts de mission (machine à états de mkt.transition), en clair. */
const STATUT: Record<string, { libelle: string; variant: "neutre" | "primaire" | "succes" | "alerte" | "danger" | "info" | "violet" }> = {
  draft: { libelle: "Brouillon", variant: "neutre" },
  planned: { libelle: "Planifiée", variant: "neutre" },
  awaiting_approval: { libelle: "À valider", variant: "alerte" },
  approved: { libelle: "Validée", variant: "info" },
  queued: { libelle: "En file", variant: "info" },
  running: { libelle: "En cours", variant: "primaire" },
  waiting: { libelle: "En attente", variant: "violet" },
  succeeded: { libelle: "Terminée", variant: "succes" },
  rejected: { libelle: "Refusée", variant: "danger" },
  cancelled: { libelle: "Annulée", variant: "neutre" },
  paused: { libelle: "En pause", variant: "neutre" },
  failed: { libelle: "Échec", variant: "danger" },
  blocked: { libelle: "Bloquée", variant: "alerte" },
  expired: { libelle: "Expirée", variant: "neutre" },
};

/** Libellés vus par le propriétaire sur la page Équipe : ce que fait le spécialiste, pas l'état technique. */
const EQUIPE: Record<string, string> = { planned: "Prévu", queued: "En attente de son tour", running: "Au travail", waiting: "Attend une réponse", succeeded: "Livré", failed: "Échec" };

export function StatutMission({ statut, equipe = false }: { statut: string; equipe?: boolean }) {
  const base = STATUT[statut] ?? { libelle: statut, variant: "neutre" as const };
  const s = equipe && EQUIPE[statut] ? { ...base, libelle: EQUIPE[statut] } : base;
  return <Badge variant={s.variant}>{s.libelle}</Badge>;
}

export interface LigneMission { id: string; titre: string; type: string; statut: string; motif_statut: string | null; essais: number; maj_le: Date; societe?: string; societe_code?: string; agent?: string | null }

/** Liste compacte de missions : titre, statut, motif (ce qui bloque, ce qui est attendu). */
export function ListeMissions({ missions, soc }: { missions: LigneMission[]; soc?: string }) {
  const quand = (d: Date) => new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" }).format(d);
  return (
    <ul className="divide-y divide-border">
      {missions.map((m) => (
        <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3">
          <div className="min-w-0 flex-1">
            {m.type === "agent" && (soc ?? m.societe_code)
              ? <Link href={`/s/${soc ?? m.societe_code}/missions/${m.id}`} className="block truncate text-sm font-medium hover:text-primary">{m.societe ? `${m.societe} · ` : ""}{m.titre}</Link>
              : <div className="truncate text-sm font-medium">{m.societe ? `${m.societe} · ` : ""}{m.titre}</div>}
            <div className="truncate text-xs text-muted-foreground">{m.agent ?? (m.type === "tour_directeur" ? "directeur" : m.type)}{m.motif_statut ? ` · ${m.motif_statut}` : ""}{m.essais > 1 ? ` · ${m.essais} essais` : ""}</div>
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">{quand(m.maj_le)}</span>
          <StatutMission statut={m.statut} />
        </li>
      ))}
    </ul>
  );
}
