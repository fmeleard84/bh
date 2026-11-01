"use client";

import { useActionState, useState } from "react";
import { Check, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ajouterLeadAction, deplacerLeadAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

const ETAPES: [string, string][] = [["nouveau", "Nouveau"], ["contacte", "Contacté"], ["rendez_vous", "Rendez-vous"], ["demo", "Démo"], ["client", "Client"], ["perdu", "Perdu"]];

/** Faire avancer un lead : étape, note, et valeur mensuelle quand il devient client. */
export function AvancerLead({ leadId, etape, valeur }: { leadId: string; etape: string; valeur: number | null }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deplacerLeadAction, {});
  const [choix, setChoix] = useState(etape);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="lead" value={leadId} />
      <select name="etape" value={choix} onChange={(e) => setChoix(e.target.value)} aria-label="Étape"
        className="h-8 rounded-md border border-border bg-surface px-2 text-sm">
        {ETAPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      {choix === "client" && <input name="valeur" defaultValue={valeur ?? ""} inputMode="decimal" placeholder="€ / mois" aria-label="Valeur mensuelle" className="h-8 w-24 rounded-md border border-border bg-surface px-2 text-sm" />}
      <input name="note" placeholder="Note (facultatif)" aria-label="Note" className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-sm" />
      <Button size="sm" variant="secondary" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Check />} Enregistrer</Button>
      {etat.erreur && <span className="text-xs text-danger">{etat.erreur}</span>}
    </form>
  );
}

/** Ajouter un lead venu d'ailleurs. */
export function AjouterLead({ departementId }: { departementId: string }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(ajouterLeadAction, {});
  const [ouvert, setOuvert] = useState(false);
  if (!ouvert) return <Button variant="outline" onClick={() => setOuvert(true)}><Plus /> Ajouter un lead</Button>;
  return (
    <form action={action} key={etat.envoye ?? 0} className="grid gap-2 rounded-lg border border-border p-4 sm:grid-cols-2">
      <input type="hidden" name="departement" value={departementId} />
      <input name="entreprise" required placeholder="Entreprise *" className="h-9 rounded-md border border-border bg-surface px-3 text-sm" />
      <input name="contact" placeholder="Contact (nom, fonction)" className="h-9 rounded-md border border-border bg-surface px-3 text-sm" />
      <input name="email" type="email" placeholder="Email" className="h-9 rounded-md border border-border bg-surface px-3 text-sm" />
      <input name="source" placeholder="Provenance (salon, appel, site…)" className="h-9 rounded-md border border-border bg-surface px-3 text-sm" />
      <input name="note" placeholder="Note" className="h-9 rounded-md border border-border bg-surface px-3 text-sm sm:col-span-2" />
      <div className="flex items-center gap-2 sm:col-span-2">
        <Button disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Plus />} Ajouter</Button>
        <Button type="button" variant="ghost" onClick={() => setOuvert(false)}>Fermer</Button>
        {etat.erreur && <span className="text-sm text-danger">{etat.erreur}</span>}
        {etat.envoye && !etat.erreur && <span className="text-sm text-success">Lead ajouté.</span>}
      </div>
    </form>
  );
}
