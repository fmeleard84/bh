"use client";

import { useActionState } from "react";
import { AlertTriangle, CheckCircle2, FlaskConical, Link2, Loader2, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { connexionRegieAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

export interface ConnexionVue {
  statut: string; libelle: string; devise: string | null; page_arrivee: string | null; renouvellement: string | null; erreur: string | null;
  comptes: { id: string; nom: string; devise: string; statut: string; organisation: string | null; page?: string | null }[];
  essai?: { ok: boolean; le: string; nettoye: boolean; etapes: { etape: string; ok: boolean; detail: string }[] } | null;
}

const REGIES = {
  linkedin_ads: { nom: "LinkedIn Ads", chemin: "linkedin", attente: "la validation de l'accès à l'API publicitaire par LinkedIn", facture: "LinkedIn", plafond: "chaque campagne est plafonnée chez LinkedIn au montant que vous approuvez" },
  google_ads: { nom: "Google Ads", chemin: "google", attente: "la configuration de l'accès à l'API Google Ads sur le serveur", facture: "Google", plafond: "BH met chaque campagne en pause dès que le montant approuvé est atteint" },
  chatgpt_ads: { nom: "ChatGPT Ads", chemin: "", attente: "", facture: "OpenAI", plafond: "chaque campagne est plafonnée chez OpenAI au montant que vous approuvez" },
} as const;

/**
 * Compte publicitaire réel de la direction sur une régie. Tant qu'il n'est pas connecté, les
 * campagnes de cette régie restent simulées ; une fois connecté, les prochaines campagnes
 * proposées sont créées sur ce compte.
 */
export function CompteRegie({ fournisseur, soc, departement, configure, connexion, message }: { fournisseur: keyof typeof REGIES; soc: string; departement: string; configure: boolean; connexion: ConnexionVue | null; message?: string }) {
  const R = REGIES[fournisseur];
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(connexionRegieAction, {});
  const connecter = `/api/mkt/${R.chemin}/connecter?soc=${encodeURIComponent(soc)}`;
  /** Un compte LinkedIn sans page entreprise ne peut rien publier : il n'est pas proposé au choix. */
  const inutilisable = (c: ConnexionVue["comptes"][number]) => c.statut === "NON_ACTIVE" || (fournisseur === "linkedin_ads" && !c.organisation);
  const info = message === "ok" ? `Compte ${R.nom} connecté.` : message === "choisir" ? "Autorisation reçue : choisissez le compte publicitaire." : message;
  return (
    <section className="rounded-lg border border-border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Compte {R.nom}</h2>
        {connexion?.statut === "active" && <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="size-4" /> réel, connecté</span>}
      </div>
      {info && <p className={`mt-2 ${message === "ok" || message === "choisir" ? "text-success" : "text-danger"}`}>{info}</p>}

      {fournisseur === "chatgpt_ads" && (!connexion || connexion.statut === "a_reconnecter") && (
        <form action={action} className="mt-2 space-y-2">
          <input type="hidden" name="departement" value={departement} /><input type="hidden" name="fournisseur" value={fournisseur} />
          <input type="hidden" name="action" value="cle" />
          <p className="text-text-2">{connexion ? <>OpenAI refuse la clé enregistrée{connexion.erreur ? ` (${connexion.erreur})` : ""} : collez-en une nouvelle.</>
            : <>Les campagnes ChatGPT Ads sont <b>simulées</b> tant que le compte publicitaire de la marque n&apos;est pas branché. Collez sa clé API (Ads Manager &gt; Paramètres) : BH la vérifie auprès d&apos;OpenAI, la garde chiffrée et ne l&apos;affiche plus jamais. Une marque = un compte publicitaire = une clé.</>}</p>
          <div className="flex flex-wrap gap-2">
            <Input name="cle" type="password" autoComplete="off" placeholder="Clé API du compte publicitaire" className="min-w-72 flex-1" />
            <Button disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <Link2 />} Brancher</Button>
          </div>
        </form>
      )}
      {fournisseur !== "chatgpt_ads" && !configure && !connexion && (
        <p className="mt-2 text-text-2">Les campagnes {R.nom} sont <b>simulées</b>. Le branchement réel attend {R.attente} ; ensuite, un bouton apparaîtra ici pour connecter votre compte.</p>
      )}
      {fournisseur !== "chatgpt_ads" && configure && !connexion && <>
        <p className="mt-2 text-text-2">Les campagnes {R.nom} sont <b>simulées</b> tant que votre compte publicitaire n&apos;est pas connecté. Une fois connecté, les campagnes proposées seront créées sur votre compte, en brouillon, et ne diffuseront qu&apos;après votre approbation de la dépense.</p>
        <Button asChild className="mt-3"><a href={connecter}><Link2 /> Connecter mon compte {R.nom}</a></Button>
      </>}

      {fournisseur !== "chatgpt_ads" && connexion?.statut === "a_reconnecter" && <>
        <p className="mt-2 flex items-start gap-2 text-warning"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {R.nom} ne reconnaît plus l&apos;autorisation{connexion.erreur ? ` (${connexion.erreur})` : ""}. Les statistiques ne sont plus lues : reconnectez le compte.</p>
        <Button asChild className="mt-3"><a href={connecter}><Link2 /> Reconnecter {R.nom}</a></Button>
      </>}

      {connexion?.statut === "a_choisir" && (
        <form action={action} className="mt-3 space-y-2">
          <input type="hidden" name="departement" value={departement} /><input type="hidden" name="fournisseur" value={fournisseur} />
          <input type="hidden" name="action" value="choisir" />
          {connexion.erreur && <p className="text-warning">{connexion.erreur}</p>}
          {connexion.comptes.length === 0 && <p className="text-warning">Aucun compte publicitaire accessible avec ce profil. Créez-le chez {R.nom}{fournisseur === "google_ads" ? " depuis le compte administrateur (Comptes > + > Créer un compte) et terminez sa facturation : Google ne montre un compte qu'une fois activé" : ""}, puis cliquez « Rechercher à nouveau » ci-dessous.</p>}
          {connexion.comptes.map((c) => (
            <label key={c.id} className={`flex items-center gap-2 ${inutilisable(c) ? "opacity-60" : ""}`}>
              <input type="radio" name="compte" value={c.id} disabled={inutilisable(c)} defaultChecked={c.id === connexion.comptes.find((x) => !inutilisable(x))?.id} />
              <span>{c.nom} <span className="text-muted-foreground">· compte {c.id}{c.devise ? ` · ${c.devise}` : ""}{c.statut !== "ACTIVE" && c.statut !== "NON_ACTIVE" ? ` · ${c.statut}` : ""}</span>
                {c.statut === "NON_ACTIVE" && <span className="text-warning"> · pas encore activé chez {R.nom} : terminez sa facturation</span>}
                {fournisseur === "linkedin_ads" && <PageLinkedin c={c} />}</span>
            </label>
          ))}
          {connexion.comptes.length > 0 && connexion.comptes.every(inutilisable) && <p className="text-warning">Aucun de ces comptes n&apos;est utilisable pour l&apos;instant (voir le motif à côté de chacun). Une fois corrigé chez {R.nom}, cliquez « Rechercher à nouveau ».</p>}
          {connexion.comptes.some((c) => !inutilisable(c)) && <Button disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} Utiliser ce compte</Button>}
        </form>
      )}
      {connexion && connexion.statut === "a_choisir" && fournisseur !== "chatgpt_ads" && (
        <form action={action} className="mt-3 flex flex-wrap items-center gap-2">
          <input type="hidden" name="departement" value={departement} /><input type="hidden" name="fournisseur" value={fournisseur} />
          <input type="hidden" name="action" value="actualiser" />
          <span className="text-xs text-muted-foreground">{connexion.comptes.length ? "Le compte attendu n'est pas dans la liste ?" : "Compte créé entre-temps ?"}</span>
          <Button variant={connexion.comptes.length ? "outline" : "default"} disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <RefreshCw />} Rechercher à nouveau</Button>
          <Button asChild variant="ghost"><a href={connecter}><Link2 /> Reconnecter {R.nom}</a></Button>
        </form>
      )}

      {connexion?.statut === "active" && <>
        <p className="mt-2 text-text-2">{connexion.libelle}. Les prochaines campagnes {R.nom} proposées seront créées sur ce compte. Facturation par {R.facture}, sur le moyen de paiement du compte ; {R.plafond}.</p>
        <form action={action} className="mt-3 flex flex-wrap items-end gap-2">
          <input type="hidden" name="departement" value={departement} /><input type="hidden" name="fournisseur" value={fournisseur} />
          <input type="hidden" name="action" value="page" />
          <label className="flex min-w-72 flex-1 flex-col gap-1">
            <span className="text-xs text-muted-foreground">Page où mènent les annonces (les paramètres de suivi sont ajoutés)</span>
            <Input name="page" defaultValue={connexion.page_arrivee ?? ""} placeholder="https://…" />
          </label>
          <Button variant="outline" disabled={enCours}>Enregistrer</Button>
        </form>
        <Essai connexion={connexion} R={R} action={action} enCours={enCours} departement={departement} fournisseur={fournisseur} />
        <form action={action} className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <input type="hidden" name="departement" value={departement} /><input type="hidden" name="fournisseur" value={fournisseur} />
          <input type="hidden" name="action" value="deconnecter" />
          {connexion.renouvellement && <span>Autorisation valable jusqu&apos;au {connexion.renouvellement} ({R.facture} peut demander de la renouveler).</span>}
          <Button variant="ghost" size="sm" disabled={enCours}><Unplug /> Déconnecter</Button>
        </form>
      </>}
      {etat.erreur && <p className="mt-2 text-danger">{etat.erreur}</p>}
    </section>
  );
}

/** Page entreprise du compte LinkedIn : son nom quand LinkedIn le donne, sinon un lien pour la voir. */
function PageLinkedin({ c }: { c: ConnexionVue["comptes"][number] }) {
  if (!c.organisation) return <span className="text-warning"> · sans page entreprise (inutilisable)</span>;
  const id = c.organisation.split(":").pop();
  return <span className="text-muted-foreground"> · page{" "}
    <a href={`https://www.linkedin.com/company/${id}/`} target="_blank" rel="noreferrer" className="font-medium text-foreground underline underline-offset-2">
      {c.page ? `« ${c.page} »` : `n° ${id} (voir laquelle)`}</a></span>;
}

/**
 * Essai à blanc sur le vrai compte : une campagne complète est créée en brouillon ou en pause,
 * relue chez la régie, jamais activée, puis supprimée. Le rapport reste affiché.
 */
function Essai({ connexion, R, action, enCours, departement, fournisseur }: { connexion: ConnexionVue; R: { nom: string }; action: (f: FormData) => void; enCours: boolean; departement: string; fournisseur: string }) {
  const e = connexion.essai;
  return (
    <div className="mt-4 rounded-md border border-border p-3">
      <form action={action} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="departement" value={departement} /><input type="hidden" name="fournisseur" value={fournisseur} />
        <input type="hidden" name="action" value="essai" />
        <Button variant="outline" size="sm" disabled={enCours}>{enCours ? <Loader2 className="animate-spin" /> : <FlaskConical />} Tester de bout en bout, sans dépense</Button>
        <span className="text-xs text-muted-foreground">Crée une vraie campagne {R.nom} en brouillon (ciblage, visuel, textes), la relit, ne l&apos;active jamais, puis la supprime.</span>
      </form>
      {e && (
        <div className="mt-3 text-xs">
          <p className={e.ok ? "font-medium text-success" : "font-medium text-warning"}>
            {e.ok ? <CheckCircle2 className="mr-1 inline size-4" /> : <AlertTriangle className="mr-1 inline size-4" />}
            Essai du {new Date(e.le).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" })} : {e.ok ? "tout fonctionne, la campagne d'essai a été supprimée." : e.nettoye ? "un problème à corriger (rien n'est resté chez la régie)." : "un problème à corriger."}
          </p>
          <ul className="mt-2 space-y-1">
            {e.etapes.map((x, i) => (
              <li key={i} className="flex gap-2"><span className={x.ok ? "text-success" : "text-danger"}>{x.ok ? "✓" : "✗"}</span><span><b>{x.etape}</b> : {x.detail}</span></li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
