import { CheckCircle2, Ruler, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ValidationCanal } from "@/server/mkt/controles-mesures";

const NOM: Record<string, string> = { google_ads: "Google Ads", linkedin_ads: "LinkedIn Ads", chatgpt_ads: "Publicité ChatGPT" };
const eur = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n).toLocaleString("fr-FR")} €`);
const nb = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
const prix = (n: number) => n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface VolumeMot { mot: string; recherches_mois: number; cpc_bas_eur: number | null; cpc_haut_eur: number | null }
export interface MesureAffichee {
  type: "volumes_google" | "audience_linkedin"; statut: string; cree_le: Date;
  resultat: {
    motif?: string; le?: string;
    zones?: { zone: string; demandes: VolumeMot[]; projection: { recherches_mois: number } }[];
    total?: number; ciblage?: Record<string, string[] | undefined>; cpc?: { suggere: number } | null;
  };
}

function Mesure({ m }: { m: MesureAffichee }) {
  const r = m.resultat;
  if (m.statut !== "mesure") return <li className="text-text-2">{m.type === "volumes_google" ? "Recherches Google" : "Audience LinkedIn"} : non mesurée ({r.motif})</li>;
  if (m.type === "volumes_google") {
    return (
      <li>
        <div className="font-medium">Recherches Google ({r.le}) : {r.zones?.map((z) => `${z.zone} ${nb(z.projection.recherches_mois)}/mois`).join(" · ")}</div>
        <ul className="mt-1 grid gap-x-4 gap-y-0.5 text-xs text-text-2 sm:grid-cols-2">
          {r.zones?.flatMap((z) => z.demandes.filter((d) => d.recherches_mois > 0).map((d) => (
            <li key={`${z.zone}-${d.mot}`} className="flex justify-between gap-2"><span>« {d.mot} » {r.zones!.length > 1 ? `(${z.zone})` : ""}</span><span className="tabular-nums">{nb(d.recherches_mois)}/mois{d.cpc_haut_eur != null ? ` · ${prix(d.cpc_bas_eur ?? d.cpc_haut_eur)} à ${prix(d.cpc_haut_eur)} €` : ""}</span></li>
          )))}
        </ul>
        {r.zones?.some((z) => z.demandes.some((d) => d.recherches_mois === 0)) && (
          <div className="mt-1 text-xs text-muted-foreground">Sans aucune recherche : {r.zones.flatMap((z) => z.demandes.filter((d) => d.recherches_mois === 0).map((d) => d.mot)).filter((x, i, a) => a.indexOf(x) === i).join(", ")}</div>
        )}
      </li>
    );
  }
  const c = r.ciblage ?? {};
  return (
    <li>
      <div className="font-medium">Audience LinkedIn ({r.le}) : {r.total ? `${nb(r.total)} membres` : "moins de 300 membres (LinkedIn ne diffuse pas)"}{r.cpc ? ` · clic suggéré ${prix(r.cpc.suggere)} €` : ""}</div>
      <div className="text-xs text-text-2">{Object.entries(c).filter(([, v]) => v?.length).map(([k, v]) => `${k} : ${v!.join(", ")}`).join(" · ")}</div>
    </li>
  );
}

/** Canaux payants de la stratégie : mesurés (recherches, audience), puis jugés par le stratège. */
export function CanauxPayants({ validations, mesures }: { validations: ValidationCanal[]; mesures: MesureAffichee[] }) {
  if (!validations.length && !mesures.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Ruler size={16} className="text-primary" /> Canaux payants : mesurés avant d'être retenus</CardTitle>
        <CardDescription>Chaque régie envisagée est mesurée chez Google ou LinkedIn (recherches réelles, audience réelle), puis jugée : touche-t-elle les acheteurs, et suffit-elle pour l'objectif ?</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {validations.map((v) => (
          <div key={v.moyen} className="rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{NOM[v.moyen] ?? v.moyen}</span>
              <Badge variant={v.pertinent ? "succes" : "danger"}>{v.pertinent ? <><CheckCircle2 className="mr-1 size-3.5" />pertinent</> : <><XCircle className="mr-1 size-3.5" />non pertinent</>}</Badge>
              {v.pertinent && <Badge variant={v.suffit_objectif ? "succes" : "alerte"}>{v.suffit_objectif ? "suffit pour l'objectif" : "ne suffit pas seul"}</Badge>}
            </div>
            <p className="mt-2 text-text-2">{v.verdict}</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-4">
              <div><dt className="text-muted-foreground">Demande d'acheteurs mesurée</dt><dd className="font-medium tabular-nums">{nb(v.demande_mesuree)}{v.moyen === "google_ads" ? " recherches/mois" : v.moyen === "linkedin_ads" ? " membres" : ""}</dd></div>
              {v.resultats_attendus_mois && <>
                <div><dt className="text-muted-foreground">Leads attendus / mois</dt><dd className="font-medium tabular-nums">{nb(v.resultats_attendus_mois.leads)}</dd></div>
                <div><dt className="text-muted-foreground">Rendez-vous / mois</dt><dd className="font-medium tabular-nums">{nb(v.resultats_attendus_mois.rendez_vous)}</dd></div>
                <div><dt className="text-muted-foreground">Coût par lead</dt><dd className="font-medium tabular-nums">{eur(v.resultats_attendus_mois.cout_par_lead_eur || null)}</dd></div>
              </>}
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">Mesure : {v.mesure}</p>
          </div>
        ))}
        {mesures.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Mesures faites par l'équipe ({mesures.length})</summary>
            <ul className="mt-2 space-y-3">{mesures.map((m, i) => <Mesure key={i} m={m} />)}</ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
