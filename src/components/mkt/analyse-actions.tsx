"use client";

import { useActionState } from "react";
import { Check, Loader2, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { deciderAnalyseAction, demanderAnalyseAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

export function LancerAnalyse({ departementId, enCours: dejaEnCours }: { departementId: string; enCours: boolean }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(demanderAnalyseAction, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="departement" value={departementId} />
      <Button variant="outline" disabled={enCours || dejaEnCours}>{enCours || dejaEnCours ? <Loader2 className="animate-spin" /> : <Sparkles />} {dejaEnCours ? "Analyse en cours…" : "Lancer une analyse maintenant"}</Button>
      {etat.erreur && <span className="text-sm text-danger">{etat.erreur}</span>}
    </form>
  );
}

export function DecisionReallocations({ analyseId }: { analyseId: string }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deciderAnalyseAction, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="analyse" value={analyseId} />
      <Button name="decision" value="appliquer" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Check />} Appliquer ces réallocations</Button>
      <Button name="decision" value="refuser" variant="ghost" disabled={enCours}><X /> Garder les budgets actuels</Button>
      {etat.erreur && <span className="text-sm text-danger">{etat.erreur}</span>}
    </form>
  );
}
