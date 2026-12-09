"use client";

import { useActionState, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { deciderContenusAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

export type Message = { id: string; canal: string; format: string; titre: string | null; texte: string; appel_action: string | null; cible: string | null; variante: string | null; pour: string };

/**
 * Messages à valider, groupés par canal de la stratégie : tous cochés d'avance, on décoche ce qui
 * ne va pas, puis on valide (ou refuse) le lot. Valider ne publie ni n'envoie rien.
 */
export function ValiderMessages({ messages }: { messages: Message[] }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deciderContenusAction, {});
  const [coches, setCoches] = useState<Set<string>>(() => new Set(messages.map((m) => m.id)));
  const [refus, setRefus] = useState(false);
  const groupes = [...new Set(messages.map((m) => m.pour))];
  const basculer = (id: string) => setCoches((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const n = coches.size;
  return (
    <form action={action} className="space-y-4">
      {[...coches].map((id) => <input key={id} type="hidden" name="contenu" value={id} />)}
      {groupes.map((g) => (
        <div key={g} className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">Pour le canal « {g} »</div>
          <div className="grid gap-2 lg:grid-cols-2">
            {messages.filter((m) => m.pour === g).map((m) => {
              const on = coches.has(m.id);
              return (
                <label key={m.id} className={`flex cursor-pointer gap-3 rounded-lg border p-3 text-sm transition-colors ${on ? "border-primary/50 bg-primary-soft/10" : "border-border opacity-70"}`}>
                  <input type="checkbox" checked={on} onChange={() => basculer(m.id)} className="mt-1 accent-[var(--c-primary)]" />
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5"><Badge variant="info">{m.canal}</Badge><Badge>{m.format}</Badge>{m.variante && <Badge variant="violet">variante {m.variante}</Badge>}</div>
                    {m.cible && <div className="text-xs text-muted-foreground">Pour : {m.cible}</div>}
                    {m.titre && <div className="font-semibold">{m.titre}</div>}
                    <p className="whitespace-pre-wrap leading-relaxed text-text-2">{m.texte}</p>
                    {m.appel_action && <div className="text-xs"><span className="text-muted-foreground">Appel à l'action : </span>{m.appel_action}</div>}
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      ))}
      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3 shadow-[0_-12px_24px_var(--c-bg)]">
        {refus && <input name="commentaire" autoFocus placeholder="Pourquoi (le rédacteur s'en servira)" className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm" />}
        {!refus ? <>
          <Button name="decision" value="valide" disabled={!n || enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Check />} Valider {n > 1 ? `les ${n} messages cochés` : n ? "le message coché" : ""}</Button>
          <Button type="button" variant="ghost" disabled={!n} onClick={() => setRefus(true)}><X /> Refuser les cochés</Button>
          <span className="ml-auto text-xs text-muted-foreground">Valider ne publie ni n'envoie rien : les emails validés deviennent le modèle des séquences de prospection.</span>
        </> : <>
          <Button name="decision" value="refuse" variant="danger" disabled={!n || enCours}><X /> Refuser {n}</Button>
          <Button type="button" variant="ghost" onClick={() => setRefus(false)}>Annuler</Button>
        </>}
      </div>
      {etat.erreur && <p className="text-sm text-danger">{etat.erreur}</p>}
    </form>
  );
}
