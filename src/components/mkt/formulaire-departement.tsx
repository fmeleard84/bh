"use client";

import { useActionState, useState, useTransition } from "react";
import { Globe, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Champ, Input, Select, Textarea } from "@/components/ui/field";
import { creerDepartementAction, decrireSiteAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

const COULEURS = ["#00ffbf", "#8b5cf6", "#f59e0b", "#3b82f6", "#ec4899", "#22c55e", "#ef4444", "#06b6d4"];

/**
 * Création d'une direction marketing : pour une entreprise existante (sans direction), ou
 * pour une nouvelle entreprise (administrateur). Ce qui est saisi devient le profil v1,
 * que le directeur complétera pendant l'entretien de découverte.
 * La description peut être proposée depuis le site de la marque ; le propriétaire la relit avant de valider.
 */
export function FormulaireDepartement({ societes, societeFixe, peutCreerSociete }: {
  societes: { code: string; nom: string; site?: string | null }[]; societeFixe?: { code: string; site?: string | null }; peutCreerSociete: boolean;
}) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(creerDepartementAction, {});
  const [choix, setChoix] = useState(societeFixe?.code ?? societes[0]?.code ?? "__nouvelle");
  const [accent, setAccent] = useState(COULEURS[0]);
  const siteDe = (code: string) => societeFixe?.code === code ? societeFixe.site ?? "" : societes.find((s) => s.code === code)?.site ?? "";
  const [site, setSite] = useState(siteDe(choix));
  const [description, setDescription] = useState("");
  const [secteur, setSecteur] = useState("");
  const [analyse, setAnalyse] = useState<{ erreur?: string; a_preciser?: string[]; pages?: string[] }>({});
  const [analyseEnCours, demarrer] = useTransition();
  const nouvelle = choix === "__nouvelle";

  const analyser = () => demarrer(async () => {
    setAnalyse({});
    const r = await decrireSiteAction(site);
    if (r.erreur) { setAnalyse({ erreur: r.erreur }); return; }
    setDescription(r.description ?? "");
    if (!secteur.trim() && r.secteur) setSecteur(r.secteur);
    setAnalyse({ a_preciser: r.a_preciser, pages: r.pages });
  });

  return (
    <form action={action} className="space-y-4">
      {societeFixe ? <input type="hidden" name="societe" value={societeFixe.code} /> : (
        <Champ label="Entreprise">
          <Select name="societe" value={choix} onChange={(e) => { setChoix(e.target.value); setSite(siteDe(e.target.value)); }}>
            {societes.map((s) => <option key={s.code} value={s.code}>{s.nom}</option>)}
            {peutCreerSociete && <option value="__nouvelle">+ Nouvelle entreprise</option>}
          </Select>
        </Champ>
      )}
      {nouvelle && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Champ label="Nom de l'entreprise"><Input name="nom" required placeholder="Maison Alba" /></Champ>
          <Champ label="Ce qu'elle vend, en deux phrases" className="sm:col-span-2"><Textarea name="presentation" rows={2} /></Champ>
        </div>
      )}
      <Champ label="Site de la marque" aide="Analysez-le pour obtenir une description à relire et compléter.">
        <div className="flex gap-2">
          <Input name="site" value={site} onChange={(e) => setSite(e.target.value)} placeholder="exemple.fr" />
          <Button type="button" variant="outline" onClick={analyser} disabled={analyseEnCours || !site.trim()}>
            {analyseEnCours ? <Loader2 className="animate-spin" /> : <Globe />} {analyseEnCours ? "Lecture du site…" : "Analyser le site"}
          </Button>
        </div>
      </Champ>
      {analyse.erreur && <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{analyse.erreur}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Champ label="Secteur d'activité"><Input name="secteur" value={secteur} onChange={(e) => setSecteur(e.target.value)} placeholder="Logiciel B2B, vins, cosmétique…" /></Champ>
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
      <Champ label="Description, comme vous la présenteriez à un directeur marketing que vous recrutez">
        <Textarea name="description" rows={analyse.pages ? 8 : 3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Champ>
      {analyse.pages && (
        <div className="space-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
          <p className="text-muted-foreground">Rédigée à partir de {analyse.pages.length} page{analyse.pages.length > 1 ? "s" : ""} du site : relisez-la et corrigez ce qui ne va pas.</p>
          {!!analyse.a_preciser?.length && (
            <>
              <p className="font-medium">Le site ne le dit pas, le directeur vous le demandera :</p>
              <ul className="list-disc pl-5 text-muted-foreground">{analyse.a_preciser.map((x) => <li key={x}>{x}</li>)}</ul>
            </>
          )}
        </div>
      )}
      <Champ label="Objectifs" aide="Facultatif. Le directeur les précisera avec vous pendant l'entretien de découverte.">
        <Textarea name="objectifs" rows={2} placeholder="15 nouveaux clients d'ici juin, ouvrir les Antilles…" />
      </Champ>
      {etat.erreur && <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{etat.erreur}</p>}
      <Button type="submit" disabled={enCours || analyseEnCours} className="w-full sm:w-auto">
        {enCours ? <Loader2 className="animate-spin" /> : <Sparkles />} Recruter le directeur marketing
      </Button>
    </form>
  );
}
