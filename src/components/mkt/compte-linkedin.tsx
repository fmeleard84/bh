"use client";

import { useActionState } from "react";
import { AlertTriangle, CheckCircle2, Link2, Loader2, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { connexionLinkedinAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

export interface ConnexionVue {
  statut: string; libelle: string; devise: string | null; page_arrivee: string | null; renouvellement: string | null; erreur: string | null;
  comptes: { id: string; nom: string; devise: string; statut: string; organisation: string | null }[];
}

/**
 * Compte LinkedIn Ads réel de la direction. Tant qu'il n'est pas connecté, les campagnes LinkedIn
 * restent simulées ; une fois connecté, les prochaines campagnes proposées sont créées sur ce compte.
 */
export function CompteLinkedin({ soc, departement, configure, connexion, message }: { soc: string; departement: string; configure: boolean; connexion: ConnexionVue | null; message?: string }) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(connexionLinkedinAction, {});
  const connecter = `/api/mkt/linkedin/connecter?soc=${encodeURIComponent(soc)}`;
  const info = message === "ok" ? "Compte LinkedIn connecté." : message === "choisir" ? "Autorisation reçue : choisissez le compte publicitaire." : message;
  return (
    <section className="rounded-lg border border-border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Compte LinkedIn Ads</h2>
        {connexion?.statut === "active" && <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="size-4" /> réel, connecté</span>}
      </div>
      {info && <p className={`mt-2 ${message === "ok" || message === "choisir" ? "text-success" : "text-danger"}`}>{info}</p>}

      {!configure && !connexion && (
        <p className="mt-2 text-text-2">Les campagnes LinkedIn sont <b>simulées</b>. Le branchement réel attend la validation de l&apos;accès à l&apos;API publicitaire par LinkedIn ; ensuite, un bouton apparaîtra ici pour connecter votre compte.</p>
      )}
      {configure && !connexion && <>
        <p className="mt-2 text-text-2">Les campagnes LinkedIn sont <b>simulées</b> tant que votre compte publicitaire n&apos;est pas connecté. Une fois connecté, les campagnes proposées seront créées sur votre compte, en brouillon, et ne diffuseront qu&apos;après votre approbation de la dépense.</p>
        <Button asChild className="mt-3"><a href={connecter}><Link2 /> Connecter mon compte LinkedIn Ads</a></Button>
      </>}

      {connexion?.statut === "a_reconnecter" && <>
        <p className="mt-2 flex items-start gap-2 text-warning"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> LinkedIn ne reconnaît plus l&apos;autorisation{connexion.erreur ? ` (${connexion.erreur})` : ""}. Les statistiques ne sont plus lues : reconnectez le compte.</p>
        <Button asChild className="mt-3"><a href={connecter}><Link2 /> Reconnecter LinkedIn</a></Button>
      </>}

      {connexion?.statut === "a_choisir" && (
        <form action={action} className="mt-3 space-y-2">
          <input type="hidden" name="departement" value={departement} />
          <input type="hidden" name="action" value="choisir" />
          {connexion.erreur && <p className="text-warning">{connexion.erreur}</p>}
          {connexion.comptes.length === 0 && <p className="text-warning">Aucun compte publicitaire géré par ce profil LinkedIn. Créez-le dans Campaign Manager (avec un moyen de paiement), puis reconnectez.</p>}
          {connexion.comptes.map((c, i) => (
            <label key={c.id} className="flex items-center gap-2">
              <input type="radio" name="compte" value={c.id} defaultChecked={i === 0} />
              <span>{c.nom} <span className="text-muted-foreground">· compte {c.id} · {c.devise}{c.statut !== "ACTIVE" ? ` · ${c.statut}` : ""}{c.organisation ? "" : " · sans page entreprise"}</span></span>
            </label>
          ))}
          {connexion.comptes.length > 0 && <Button disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} Utiliser ce compte</Button>}
        </form>
      )}

      {connexion?.statut === "active" && <>
        <p className="mt-2 text-text-2">{connexion.libelle}. Les prochaines campagnes LinkedIn proposées seront créées sur ce compte. Facturation par LinkedIn, sur le moyen de paiement du compte ; chaque campagne est plafonnée chez LinkedIn au montant que vous approuvez.</p>
        <form action={action} className="mt-3 flex flex-wrap items-end gap-2">
          <input type="hidden" name="departement" value={departement} />
          <input type="hidden" name="action" value="page" />
          <label className="flex min-w-72 flex-1 flex-col gap-1">
            <span className="text-xs text-muted-foreground">Page où mènent les annonces (les paramètres de suivi sont ajoutés)</span>
            <Input name="page" defaultValue={connexion.page_arrivee ?? ""} placeholder="https://…" />
          </label>
          <Button variant="outline" disabled={enCours}>Enregistrer</Button>
        </form>
        <form action={action} className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <input type="hidden" name="departement" value={departement} />
          <input type="hidden" name="action" value="deconnecter" />
          {connexion.renouvellement && <span>Autorisation valable jusqu&apos;au {connexion.renouvellement} (LinkedIn demande de la renouveler une fois par an).</span>}
          <Button variant="ghost" size="sm" disabled={enCours}><Unplug /> Déconnecter</Button>
        </form>
      </>}
      {etat.erreur && <p className="mt-2 text-danger">{etat.erreur}</p>}
    </section>
  );
}
