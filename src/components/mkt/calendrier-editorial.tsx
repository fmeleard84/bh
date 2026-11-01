"use client";

import { useActionState } from "react";
import { Check, Loader2, Send, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { deciderSujetsAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

export interface Sujet {
  id: string; semaine: number; titre: string; angle: string; pourquoi: string; canal: string; segment: string | null;
  formats: string[]; indicateur: string | null; statut: string; url: string | null; vues_30j: number | null; erreur: string | null;
  declinaisons: { format: string; statut: string; url: string | null }[];
}

const STATUT: Record<string, { l: string; v: "alerte" | "succes" | "danger" | "info" | "neutre" | "primaire" }> = {
  proposee: { l: "à approuver", v: "alerte" }, approuvee: { l: "approuvé, envoi en cours", v: "info" }, refusee: { l: "refusé", v: "neutre" },
  envoyee: { l: "commandé", v: "info" }, en_production: { l: "en production", v: "primaire" }, a_relire: { l: "à relire dans la Rédaction", v: "alerte" },
  publiee: { l: "publié", v: "succes" }, erreur: { l: "erreur", v: "danger" },
};
const FORMAT: Record<string, string> = { "linkedin-post": "post LinkedIn", "short-video": "vidéo courte", "cover-image": "couverture", newsletter: "newsletter", "key-figure": "chiffre clé", "instagram-post": "post Instagram", podcast: "podcast", "article-audio": "version audio", "pdf-document": "document PDF" };

export function CalendrierEditorial({ sujets, gerer, autoPublication }: { sujets: Sujet[]; gerer: boolean; autoPublication: boolean }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deciderSujetsAction, {});
  const proposes = sujets.filter((s) => s.statut === "proposee");
  return (
    <form action={action} className="space-y-3">
      {[1, 2, 3, 4].map((sem) => {
        const liste = sujets.filter((s) => s.semaine === sem);
        if (!liste.length) return null;
        return (
          <div key={sem} className="space-y-2">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Semaine {sem}</div>
            {liste.map((s) => {
              const st = STATUT[s.statut] ?? { l: s.statut, v: "neutre" as const };
              return (
                <label key={s.id} className={`flex gap-3 rounded-md border p-3 text-sm ${s.statut === "proposee" ? "cursor-pointer border-warning/40" : "border-border"}`}>
                  {s.statut === "proposee" && gerer && <input type="checkbox" name="sujet" value={s.id} defaultChecked className="mt-1 size-4 accent-[var(--c-primary)]" />}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{s.titre}</span>
                      <Badge variant={st.v}>{st.l}</Badge>
                    </div>
                    <p className="text-text-2">{s.angle}</p>
                    <p className="text-xs text-muted-foreground">Pourquoi : {s.pourquoi}{s.indicateur ? ` · résultat attendu : ${s.indicateur}` : ""}</p>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <Badge variant="info">{s.canal}</Badge>{s.segment && <Badge>{s.segment}</Badge>}
                      <Badge variant="neutre">article</Badge>{s.formats.map((f) => <Badge key={f} variant={f === "short-video" ? "violet" : "neutre"}>{FORMAT[f] ?? f}</Badge>)}
                    </div>
                    {s.url && <a href={s.url} target="_blank" rel="noreferrer" className="block truncate text-xs text-primary underline">{s.url}</a>}
                    {s.statut === "publiee" && <div className="text-xs text-muted-foreground">{s.vues_30j != null ? `${s.vues_30j} vues sur 30 jours` : "Audience non mesurée par article (le site affiche les articles sous ses propres adresses)"}</div>}
                    {s.declinaisons.length > 0 && <div className="text-xs text-muted-foreground">Déclinaisons : {s.declinaisons.map((x) => `${FORMAT[x.format] ?? x.format} (${STATUT[x.statut]?.l ?? x.statut})`).join(", ")}</div>}
                    {s.erreur && s.statut === "erreur" && <div className="text-xs text-danger">{s.erreur}</div>}
                  </div>
                </label>
              );
            })}
          </div>
        );
      })}
      {gerer && proposes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button name="decision" value="approuvee" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Send />} Commander les sujets cochés à la Rédaction</Button>
          <Button name="decision" value="refusee" variant="ghost" disabled={enCours}><X /> Refuser les sujets cochés</Button>
          <span className="text-xs text-muted-foreground">
            {autoPublication ? "Attention : ce média publie automatiquement après les contrôles de la Rédaction." : "La Rédaction vous soumettra chaque article avant publication."}
          </span>
          {etat.erreur && <span className="text-sm text-danger">{etat.erreur}</span>}
          {etat.envoye && !etat.erreur && <span className="flex items-center gap-1 text-sm text-success"><Check size={14} /> Enregistré</span>}
        </div>
      )}
    </form>
  );
}
