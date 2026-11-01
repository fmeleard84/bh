import { Badge } from "@/components/ui/badge";

/** Libellés et couleurs des statuts d'un département et de son directeur. */
const DEPARTEMENT: Record<string, { libelle: string; variant: "info" | "violet" | "alerte" | "succes" | "neutre" }> = {
  discovery: { libelle: "Découverte", variant: "info" },
  audit: { libelle: "Audit en cours", variant: "violet" },
  strategie_proposee: { libelle: "Stratégie à valider", variant: "alerte" },
  actif: { libelle: "Actif", variant: "succes" },
  en_pause: { libelle: "En pause", variant: "neutre" },
  archive: { libelle: "Archivé", variant: "neutre" },
};

export function StatutDepartement({ statut, suspendu }: { statut: string; suspendu?: boolean }) {
  if (suspendu) return <Badge variant="danger">Suspendu</Badge>;
  const s = DEPARTEMENT[statut] ?? { libelle: statut, variant: "neutre" as const };
  return <Badge variant={s.variant}>{s.libelle}</Badge>;
}

export function EtatDirecteur({ etat }: { etat: string }) {
  const actif = etat === "actif";
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className={`size-1.5 rounded-full ${actif ? "bg-success animate-pulse" : etat === "suspendu" ? "bg-danger" : "bg-muted-foreground"}`} />
      Directeur {actif ? "actif" : etat === "suspendu" ? "suspendu" : "en pause"}
    </span>
  );
}
