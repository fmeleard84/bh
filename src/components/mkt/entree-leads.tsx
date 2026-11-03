"use client";

import { useActionState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cleEntreeLeadsAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

export interface EtatEntree { configuree: boolean; receptions: number; derniere: string | null; leads_site: number; adresse: string; script: string }

/**
 * Entrée des leads du site. Ce qui compte : un lead est une personne identifiable (e-mail) qui
 * demande quelque chose sur le site ; un rendez-vous ou une souscription la fait avancer ; un test
 * anonyme n'est qu'un signal d'intérêt. Pour que chaque demande soit rattachée à sa campagne, le site
 * pose le script d'origine sur ses pages et envoie ses demandes à l'adresse d'entrée, avec la clé.
 */
export function EntreeLeads({ departement, etat }: { departement: string; etat: EtatEntree }) {
  const [r, action, enCours] = useActionState<EtatFormulaire & { cle?: string }, FormData>(cleEntreeLeadsAction, {});
  return (
    <section className="rounded-lg border border-border bg-card p-4 text-sm">
      <h2 className="font-semibold">Entrée des leads du site</h2>
      <p className="mt-1 text-text-2">
        Les annonces mènent au site. Pour compter les leads de chaque campagne, le site envoie à BH chaque demande avec la campagne d&apos;où vient le visiteur : <b>lead</b> = une personne qui laisse son e-mail (contact, envoi d&apos;un rapport) ; <b>rendez-vous</b> et <b>client</b> font avancer ce même lead, sans le compter deux fois ; un test anonyme n&apos;est qu&apos;un <b>signal d&apos;intérêt</b>. Ni cookie ni balise publicitaire : rien n&apos;est déposé chez le visiteur.
      </p>
      <p className="mt-2">
        {etat.configuree
          ? etat.derniere
            ? <span className="text-success">Branchée : {etat.receptions} demande{etat.receptions > 1 ? "s" : ""} reçue{etat.receptions > 1 ? "s" : ""}, la dernière le {etat.derniere} · {etat.leads_site} lead{etat.leads_site > 1 ? "s" : ""} du site.</span>
            : <span className="text-warning">Clé créée, aucune demande reçue pour l&apos;instant.</span>
          : <span className="text-warning">Pas encore branchée : les leads du site ne sont pas comptés, et une campagne réelle vers le site ne peut pas être approuvée.</span>}
      </p>
      <details className="mt-2">
        <summary className="cursor-pointer text-muted-foreground">Brancher le site (pour la personne qui s&apos;occupe du site)</summary>
        <ol className="mt-2 list-decimal space-y-2 pl-5 text-text-2">
          <li>Sur chaque page du site, poser le script d&apos;origine : <code className="rounded bg-muted px-1">{"<script defer src=\"/origine.js\"></script>"}</code>, en copiant sur le site le fichier <a className="underline" href={etat.script} target="_blank" rel="noreferrer">origine.js</a>. BH vérifie sa présence avant d&apos;approuver une campagne.</li>
          <li>À chaque demande (contact, rendez-vous, souscription), le serveur du site envoie : <code className="break-all rounded bg-muted px-1">POST {etat.adresse}</code> avec l&apos;en-tête <code className="rounded bg-muted px-1">Authorization: Bearer &lt;clé&gt;</code> et le corps JSON <code className="break-all rounded bg-muted px-1">{"{ type: \"lead\" | \"rendez_vous\" | \"client\" | \"interet\", ref, email, prenom, nom, entreprise, domaine, message, origine: { source, medium, campagne } }"}</code> (origine = utm_source, utm_medium, utm_campaign de l&apos;adresse de la page). Une même ref n&apos;est comptée qu&apos;une fois : le site peut réessayer.</li>
        </ol>
      </details>
      <form action={action} className="mt-3 flex flex-wrap items-center gap-3">
        <input type="hidden" name="departement" value={departement} />
        <Button variant="outline" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <KeyRound />} {etat.configuree ? "Remplacer la clé" : "Créer la clé"}</Button>
        {r.erreur && <span className="text-danger">{r.erreur}</span>}
      </form>
      {r.cle && (
        <div className="mt-3 rounded-md border border-warning/50 bg-warning/5 p-3">
          <p className="font-medium">Clé d&apos;entrée, montrée une seule fois : à ranger dans la configuration du site (jamais dans une page publique).</p>
          <code className="mt-1 block select-all break-all rounded bg-muted p-2 text-xs">{r.cle}</code>
          {etat.configuree && <p className="mt-1 text-xs text-muted-foreground">L&apos;ancienne clé ne fonctionne plus.</p>}
        </div>
      )}
    </section>
  );
}
