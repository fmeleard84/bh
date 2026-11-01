"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Loader2, SendHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { envoyerMessageAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

/** Zone de saisie de la conversation : Entrée envoie, Maj+Entrée va à la ligne. */
export function Composeur({ departementId, desactive, jetonInitial }: { departementId: string; desactive?: boolean; jetonInitial: string }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(envoyerMessageAction, {});
  const form = useRef<HTMLFormElement>(null);
  const zone = useRef<HTMLTextAreaElement>(null);
  // Jeton d'envoi : renouvelé après chaque envoi réussi ; un renvoi du même formulaire est ignoré.
  const [jeton, setJeton] = useState(jetonInitial);
  // Après chaque envoi terminé (réussi ou non), nouveau jeton : le message suivant ne peut jamais
  // être pris pour un doublon. La zone n'est vidée qu'en cas de succès.
  useEffect(() => {
    if (!etat.envoye) return;
    setJeton(crypto.randomUUID());
    if (!etat.erreur && zone.current) zone.current.value = "";
  }, [etat]);
  return (
    <form ref={form} action={action} className="rounded-xl border border-border bg-card p-2 focus-within:border-primary/60 focus-within:shadow-[0_0_0_3px_var(--c-primary-soft)]">
      <input type="hidden" name="departement" value={departementId} />
      <input type="hidden" name="jeton" value={jeton} />
      <textarea ref={zone} name="contenu" rows={3} disabled={desactive} placeholder="Expliquez votre activité, répondez à ses questions, donnez une consigne…"
        className="w-full resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.current?.requestSubmit(); } }} />
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-xs text-danger">{etat.erreur}</span>
        <Button size="sm" type="submit" disabled={enCours || desactive}>{enCours ? <Loader2 className="animate-spin" /> : <SendHorizontal />} Envoyer</Button>
      </div>
    </form>
  );
}
