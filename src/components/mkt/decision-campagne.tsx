"use client";

import { useActionState } from "react";
import { Check, Loader2, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { deciderCampagneAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

/**
 * Décision sur une campagne. Campagne réelle : la confirmation « pas de publicité politique » est
 * cochée par défaut (exigence de LinkedIn pour l'Union européenne) et l'avertissement sur la
 * discrimination est affiché, comme LinkedIn le demande aux outils qui ciblent.
 */
export function DecisionCampagne({ campagneId, statut, total, reel = false, basculable = false, regie = "linkedin_ads" }: { campagneId: string; statut: string; total: string; reel?: boolean; basculable?: boolean; regie?: string }) {
  const nomRegie = regie === "google_ads" ? "Google Ads" : regie === "chatgpt_ads" ? "OpenAI" : "LinkedIn";
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deciderCampagneAction, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="campagne" value={campagneId} />
      {statut === "proposee" && reel && (
        <div className="basis-full space-y-1 rounded-md border border-border p-3 text-xs">
          <label className="flex items-start gap-2">
            <input type="checkbox" name="non_politique" defaultChecked className="mt-0.5" />
            <span>Je confirme qu&apos;il ne s&apos;agit pas de publicité politique. Aucune de mes annonces ne relève de la publicité politique au sens du droit des pays ciblés, y compris le droit de l&apos;Union européenne pour les annonces diffusées dans l&apos;Union. L&apos;annonceur doit respecter les règles de {nomRegie} et la réglementation.{regie === "linkedin_ads" && <> <a className="underline" href="https://www.linkedin.com/legal/ads-policy" target="_blank" rel="noreferrer">En savoir plus</a></>}</span>
          </label>
          {regie === "linkedin_ads" && <p className="text-muted-foreground">Les outils de LinkedIn ne doivent pas servir à discriminer selon des caractéristiques personnelles comme le genre, l&apos;âge, l&apos;origine ou l&apos;ethnie. <a className="underline" href="https://www.linkedin.com/help/lms/answer/86856" target="_blank" rel="noreferrer">En savoir plus</a></p>}
        </div>
      )}
      {statut === "proposee" && <>
        <Button name="decision" value="approuver" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Check />} {reel ? `Approuver la dépense réelle (${total})` : `Approuver la dépense (${total})`}</Button>
        {basculable && <Button name="decision" value="reel" variant="outline" disabled={enCours}>Préparer sur le compte {nomRegie} réel</Button>}
        <Button name="decision" value="refuser" variant="ghost" disabled={enCours}><X /> Refuser</Button>
      </>}
      {statut === "active" && <Button name="decision" value="arreter" variant="outline" disabled={enCours}><Square /> Arrêter la campagne</Button>}
      {etat.erreur && <span className="text-sm text-danger">{etat.erreur}</span>}
    </form>
  );
}
