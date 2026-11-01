"use client";

import { useActionState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { reinitialiserAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

/** Recommencer la direction depuis le début, après confirmation explicite. */
export function Reinitialiser({ departementId, societe }: { departementId: string; societe: string }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(reinitialiserAction, {});
  return (
    <Dialog>
      <DialogTrigger asChild><Button variant="ghost"><RotateCcw /> Recommencer</Button></DialogTrigger>
      <DialogContent>
        <DialogTitle>Recommencer depuis le début ?</DialogTitle>
        <DialogDescription>
          Missions, livrables, pages lues et conversation seront effacés ; le profil revient à ce que vous avez saisi à la création.
          Le journal d'audit est conservé. Le directeur reprendra aussitôt son entretien de découverte et relancera l'audit.
        </DialogDescription>
        <form action={action} className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <input type="hidden" name="departement" value={departementId} />
          <input type="hidden" name="societe" value={societe} />
          {etat.erreur && <p className="mr-auto text-sm text-danger">{etat.erreur}</p>}
          <DialogClose asChild><Button variant="secondary" type="button">Annuler</Button></DialogClose>
          <Button variant="danger" type="submit" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <RotateCcw />} Tout effacer et recommencer</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
