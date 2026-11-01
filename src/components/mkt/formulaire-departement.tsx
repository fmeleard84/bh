"use client";

import { useActionState, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Champ, Input, Select, Textarea } from "@/components/ui/field";
import { creerDepartementAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

const COULEURS = ["#00ffbf", "#8b5cf6", "#f59e0b", "#3b82f6", "#ec4899", "#22c55e", "#ef4444", "#06b6d4"];

/**
 * Création d'une direction marketing : pour une entreprise existante (sans direction), ou
 * pour une nouvelle entreprise (administrateur). Ce qui est saisi devient le profil v1,
 * que le directeur complétera pendant l'entretien de découverte.
 */
export function FormulaireDepartement({ societes, societeFixe, peutCreerSociete }: {
  societes: { code: string; nom: string }[]; societeFixe?: string; peutCreerSociete: boolean;
}) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(creerDepartementAction, {});
  const [choix, setChoix] = useState(societeFixe ?? societes[0]?.code ?? "__nouvelle");
  const [accent, setAccent] = useState(COULEURS[0]);
  const nouvelle = choix === "__nouvelle";
  return (
    <form action={action} className="space-y-4">
      {societeFixe ? <input type="hidden" name="societe" value={societeFixe} /> : (
        <Champ label="Entreprise">
          <Select name="societe" value={choix} onChange={(e) => setChoix(e.target.value)}>
            {societes.map((s) => <option key={s.code} value={s.code}>{s.nom}</option>)}
            {peutCreerSociete && <option value="__nouvelle">+ Nouvelle entreprise</option>}
          </Select>
        </Champ>
      )}
      {nouvelle && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Champ label="Nom de l'entreprise"><Input name="nom" required placeholder="Maison Alba" /></Champ>
          <Champ label="Site"><Input name="site" placeholder="exemple.fr" /></Champ>
          <Champ label="Ce qu'elle vend, en deux phrases" className="sm:col-span-2"><Textarea name="presentation" rows={2} /></Champ>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Champ label="Secteur d'activité"><Input name="secteur" placeholder="Logiciel B2B, vins, cosmétique…" /></Champ>
        <Champ label="Couleur de la marque">
          <div className="flex h-9 items-center gap-1.5">
            {COULEURS.map((c) => (
              <button key={c} type="button" onClick={() => setAccent(c)} aria-label={c}
                className={`size-6 rounded-full border-2 transition-transform ${accent === c ? "scale-110 border-foreground" : "border-transparent"}`} style={{ background: c }} />
            ))}
            <input type="hidden" name="accent" value={accent} />
          </div>
        </Champ>
      </div>
      {!nouvelle && <Champ label="Description, comme vous la présenteriez à un directeur marketing que vous recrutez"><Textarea name="description" rows={3} /></Champ>}
      <Champ label="Objectifs" aide="Facultatif. Le directeur les précisera avec vous pendant l'entretien de découverte.">
        <Textarea name="objectifs" rows={2} placeholder="15 nouveaux clients d'ici juin, ouvrir les Antilles…" />
      </Champ>
      {etat.erreur && <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{etat.erreur}</p>}
      <Button type="submit" disabled={enCours} className="w-full sm:w-auto">
        {enCours ? <Loader2 className="animate-spin" /> : <Sparkles />} Recruter le directeur marketing
      </Button>
    </form>
  );
}
