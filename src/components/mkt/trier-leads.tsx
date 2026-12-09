"use client";

import { useActionState, useEffect, useState } from "react";
import { Ban, Check, Loader2, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trierLeadsAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

type Demande = { id: string; entreprise: string; email: string | null; contact: string | null; note: string | null; quand: string; suspect: boolean };

/**
 * Demandes du site à trier, en lot : les indésirables probables sont cochées d'avance, un clic les
 * écarte ; les autres se gardent comme leads. Rien n'est supprimé.
 */
export function TrierLeads({ departementId, demandes }: { departementId: string; demandes: Demande[] }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(trierLeadsAction, {});
  const [coches, setCoches] = useState<Set<string>>(() => new Set(demandes.filter((d) => d.suspect).map((d) => d.id)));
  const [tout, setTout] = useState(false);
  useEffect(() => { setCoches(new Set(demandes.filter((d) => d.suspect).map((d) => d.id))); }, [demandes]);
  const basculer = (id: string) => setCoches((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const vues = tout ? demandes : demandes.slice(0, 12);
  const n = coches.size;
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="departement" value={departementId} />
      {[...coches].map((id) => <input key={id} type="hidden" name="lead" value={id} />)}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button type="button" className="rounded-md border border-border px-2 py-1 hover:bg-muted" onClick={() => setCoches(new Set(demandes.filter((d) => d.suspect).map((d) => d.id)))}>Cocher les indésirables probables ({demandes.filter((d) => d.suspect).length})</button>
        <button type="button" className="rounded-md border border-border px-2 py-1 hover:bg-muted" onClick={() => setCoches(new Set(demandes.map((d) => d.id)))}>Tout cocher</button>
        <button type="button" className="rounded-md border border-border px-2 py-1 hover:bg-muted" onClick={() => setCoches(new Set())}>Rien</button>
        <span className="ml-auto text-muted-foreground">{n} cochée{n > 1 ? "s" : ""}</span>
      </div>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {vues.map((d) => (
          <li key={d.id}>
            <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-surface-2">
              <input type="checkbox" className="mt-1 accent-[var(--c-primary)]" checked={coches.has(d.id)} onChange={() => basculer(d.id)} />
              <div className="min-w-0 flex-1 text-sm">
                <div className="flex flex-wrap items-center gap-x-2"><span className="font-medium">{d.contact || d.entreprise}</span><span className="text-xs text-muted-foreground">{d.email}</span>
                  {d.suspect && <span className="rounded-full bg-danger-soft px-1.5 text-[10px] text-danger">indésirable probable</span>}<span className="ml-auto text-[11px] text-muted-foreground">{d.quand}</span></div>
                {d.note && <p className="line-clamp-2 break-all text-xs text-text-2">{d.note}</p>}
              </div>
            </label>
          </li>
        ))}
      </ul>
      {demandes.length > 12 && <button type="button" className="text-xs text-primary hover:underline" onClick={() => setTout(!tout)}>{tout ? "Replier" : `Voir les ${demandes.length - 12} autres`}</button>}
      <div className="flex flex-wrap gap-2">
        <Button name="verdict" value="non_qualifie" variant="secondary" disabled={!n || enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Ban />} Écarter {n || ""} comme indésirable{n > 1 ? "s" : ""}</Button>
        <Button name="verdict" value="qualifie" variant="outline" disabled={!n || enCours}><UserCheck /> Garder comme lead{n > 1 ? "s" : ""}</Button>
      </div>
      <p className="text-[11px] text-muted-foreground">Rien n'est supprimé : une demande écartée reste consultable et ne compte pas dans l'entonnoir. Une demande gardée devient un lead « nouveau », à faire avancer.</p>
      {etat.erreur && <p className="text-sm text-danger">{etat.erreur}</p>}
      {etat.envoye && !etat.erreur && <p className="flex items-center gap-1 text-xs text-success"><Check size={12} /> Tri enregistré.</p>}
    </form>
  );
}
