"use client";

import { useActionState, useState } from "react";
import { Check, Loader2, PencilLine, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { deciderStrategieAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

/** Stratégie validée : le propriétaire demande une nouvelle version (elle reste en vigueur d'ici là). */
export function RevoirStrategie({ strategieId }: { strategieId: string }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deciderStrategieAction, {});
  const [ouvert, setOuvert] = useState(false);
  if (!ouvert) return <Button type="button" variant="secondary" onClick={() => setOuvert(true)}><PencilLine /> Demander une nouvelle version</Button>;
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="strategie" value={strategieId} />
      <Textarea name="commentaire" rows={3} autoFocus required placeholder="Ce qui a changé ou ce qu'il faut revoir : objectif, échéance, budget, cible, canaux…" />
      <div className="flex flex-wrap gap-2">
        <Button name="decision" value="revoir" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <PencilLine />} Envoyer la demande</Button>
        <Button type="button" variant="ghost" onClick={() => setOuvert(false)}>Annuler</Button>
      </div>
      <p className="text-xs text-muted-foreground">Cette version reste en vigueur jusqu'à ce que vous validiez la nouvelle. Le directeur vous posera d'abord les questions qui lui manquent.</p>
      {etat.erreur && <p className="text-sm text-danger">{etat.erreur}</p>}
    </form>
  );
}

/** Les trois décisions du propriétaire sur une stratégie proposée ; seulement les modifications sur une stratégie non aboutie. */
export function DecisionStrategie({ strategieId, budget, modificationsSeules = false }: { strategieId: string; budget: string; modificationsSeules?: boolean }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deciderStrategieAction, {});
  const [mode, setMode] = useState<"" | "modifier" | "refuser">(modificationsSeules ? "modifier" : "");
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="strategie" value={strategieId} />
      {mode && (
        <Textarea name="commentaire" rows={3} autoFocus required={mode === "modifier"}
          placeholder={mode === "modifier" ? "Ce qu'il faut changer : canaux, budget, cible, objectif, échéance…" : "Pourquoi (facultatif)"} />
      )}
      <div className="flex flex-wrap gap-2">
        {!mode && <Button name="decision" value="valider" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Check />} Valider la stratégie ({budget}/mois)</Button>}
        {mode !== "refuser" && (mode === "modifier"
          ? <Button name="decision" value="modifier" disabled={enCours}><PencilLine /> Envoyer la demande de modifications</Button>
          : <Button type="button" variant="secondary" onClick={() => setMode("modifier")}><PencilLine /> Demander des modifications</Button>)}
        {!modificationsSeules && mode !== "modifier" && (mode === "refuser"
          ? <Button name="decision" value="refuser" variant="danger" disabled={enCours}><X /> Confirmer le refus</Button>
          : <Button type="button" variant="ghost" onClick={() => setMode("refuser")}><X /> Refuser</Button>)}
        {mode && !modificationsSeules && <Button type="button" variant="ghost" onClick={() => setMode("")}>Annuler</Button>}
      </div>
      {!modificationsSeules && <p className="text-xs text-muted-foreground">Valider fixe les plafonds mensuels par canal. Aucune dépense n'est engagée sans votre approbation explicite, campagne par campagne.</p>}
      {etat.erreur && <p className="text-sm text-danger">{etat.erreur}</p>}
    </form>
  );
}
