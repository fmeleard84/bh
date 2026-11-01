"use client";

import { useActionState } from "react";
import { Check, Loader2, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { deciderCampagneAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

export function DecisionCampagne({ campagneId, statut, total }: { campagneId: string; statut: string; total: string }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deciderCampagneAction, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="campagne" value={campagneId} />
      {statut === "proposee" && <>
        <Button name="decision" value="approuver" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Check />} Approuver la dépense ({total})</Button>
        <Button name="decision" value="refuser" variant="ghost" disabled={enCours}><X /> Refuser</Button>
      </>}
      {statut === "active" && <Button name="decision" value="arreter" variant="outline" disabled={enCours}><Square /> Arrêter la campagne</Button>}
      {etat.erreur && <span className="text-sm text-danger">{etat.erreur}</span>}
    </form>
  );
}
