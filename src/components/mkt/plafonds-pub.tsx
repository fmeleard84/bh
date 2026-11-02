"use client";

import { useActionState } from "react";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { reglerPlafondAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

export interface LignePlafond { regie: string; nom: string; maximum: number | null; courant: number | null; depense: number; engage: number; regle_par: string | null; motif: string | null; chez_regie: boolean }
const eur = (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €`;

/**
 * Plafonds publicitaires mensuels de la société (dépense réelle). Vous fixez le maximum ; le
 * directeur et les experts de campagne peuvent régler le plafond courant en dessous, et vous êtes
 * prévenu de chaque changement. Vide ou 0 : pas de plafond (seuls les budgets des canaux s'appliquent).
 */
export function PlafondsPub({ departement, lignes }: { departement: string; lignes: LignePlafond[] }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(reglerPlafondAction, {});
  return (
    <section className="rounded-lg border border-border bg-card p-4 text-sm">
      <h2 className="font-semibold">Plafonds publicitaires du mois</h2>
      <p className="mt-1 text-text-2">Dépense réelle maximale par mois, pour toute la société et par régie. Vous fixez le <b>maximum</b> ; le directeur et les experts de campagne peuvent régler le plafond <b>courant</b> en dessous (freiner, redistribuer) et vous en sont informés. Quand un plafond est atteint, les campagnes concernées sont mises en pause sur la régie, et aucune nouvelle dépense n&apos;est approuvée au-delà. Laisser vide ou 0 : pas de plafond.</p>
      <form action={action} className="mt-3 space-y-2">
        <input type="hidden" name="departement" value={departement} />
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead className="text-left text-muted-foreground"><tr><th className="py-1">Portée</th><th>Maximum (vous)</th><th>Courant</th><th className="text-right">Dépensé ce mois</th><th className="text-right">Engagé</th><th className="pl-3">Dernier réglage</th></tr></thead>
            <tbody className="divide-y divide-border">{lignes.map((l) => (
              <tr key={l.regie}>
                <td className="py-1.5 font-medium">{l.nom}</td>
                <td className="pr-2"><Input name={`max_${l.regie}`} type="number" min={0} step={10} defaultValue={l.maximum ?? ""} placeholder="aucun" className="h-8 w-28" /></td>
                <td className="pr-2"><Input name={`cour_${l.regie}`} type="number" min={0} step={10} defaultValue={l.courant ?? ""} placeholder="= maximum" className="h-8 w-28" /></td>
                <td className="text-right">{eur(l.depense)}{l.courant ? ` / ${eur(l.courant)}` : ""}</td>
                <td className="text-right">{eur(l.engage)}</td>
                <td className="pl-3 text-muted-foreground">{l.regle_par ? `${l.regle_par}${l.motif ? ` : ${l.motif}` : ""}` : "—"}{l.chez_regie ? " · posé aussi chez OpenAI" : ""}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="flex items-center gap-3">
          <Button variant="outline" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Save />} Enregistrer les plafonds</Button>
          {etat.erreur && <span className="text-danger">{etat.erreur}</span>}
          {!etat.erreur && etat.envoye && <span className="text-success">Plafonds enregistrés.</span>}
        </div>
      </form>
    </section>
  );
}
