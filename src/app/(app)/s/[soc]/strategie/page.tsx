import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AlertTriangle, CheckCircle2, Compass, Loader2, Target, TrendingUp, XCircle } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import type { DonneesStrategie, Entonnoir } from "@/server/mkt/strategie";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EtatVide } from "@/components/ui/etat-vide";
import { DecisionStrategie, RevoirStrategie } from "@/components/mkt/decision-strategie";
import { Rafraichir } from "@/components/mkt/rafraichir";
import { CanauxPayants, type MesureAffichee } from "@/components/mkt/canaux-payants";
import type { ValidationCanal } from "@/server/mkt/controles-mesures";

const NOM_MOYEN: Record<string, string> = { prospection_directe: "prospection BH", messages: "messages", redaction: "Rédaction", linkedin_ads: "LinkedIn Ads", google_ads: "Google Ads", chatgpt_ads: "Publicité ChatGPT", linkedin_organique: "LinkedIn organique" };

export const dynamic = "force-dynamic";

const STATUT: Record<string, { libelle: string; variant: "alerte" | "succes" | "danger" | "info" | "neutre" }> = {
  proposee: { libelle: "à valider", variant: "alerte" }, validee: { libelle: "validée", variant: "succes" },
  refusee: { libelle: "refusée", variant: "danger" }, modifications_demandees: { libelle: "modifications demandées", variant: "info" },
  remplacee: { libelle: "remplacée", variant: "neutre" }, a_reexaminer: { libelle: "refaite par le directeur", variant: "info" },
  non_aboutie: { libelle: "non aboutie", variant: "danger" },
};
const eur = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} €`;
const pct = (n: number) => `${Math.round(n * 1000) / 10} %`;

/**
 * Stratégie de la direction : la version la plus récente (à valider, validée…), son entonnoir
 * recalculé par le code, et les décisions du propriétaire. Les versions précédentes restent lisibles.
 */
export default async function StrategiePage({ params, searchParams }: { params: Promise<{ soc: string }>; searchParams: Promise<{ v?: string }> }) {
  const [{ soc }, sp] = await Promise.all([params, searchParams]);
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const [gerer, { versions, enCours, tourEnCours, mesures }] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, async (sql) => ({
      versions: await sql`select s.*, u.nom as decideur from mkt.strategies s left join hub.utilisateurs u on u.id = s.decidee_par
                          where s.departement_id = ${d.id} order by s.version desc`,
      enCours: (await sql`select id, titre, statut from mkt.missions where departement_id = ${d.id} and contexte->>'agent_slug' = 'marketing-strategist'
                          and statut in ('queued', 'running', 'waiting') order by cree_le desc limit 1`)[0],
      tourEnCours: (await sql`select count(*)::int as n from mkt.missions where departement_id = ${d.id} and type = 'tour_directeur' and statut in ('queued', 'running')`)[0].n > 0,
      mesures: await sql`select m.mission_id, m.type, m.statut, m.resultat, m.cree_le from mkt.mesures m join mkt.strategies s on s.mission_id = m.mission_id
                         where s.departement_id = ${d.id} and m.type <> 'comptage_entreprises' order by m.cree_le`,
    })),
  ]);
  const s = versions.find((x) => String(x.version) === sp.v) ?? versions[0];
  if (!s && !enCours) {
    return (
      <div className="space-y-6">
        <h1 className="text-3xl font-semibold tracking-tight">Stratégie</h1>
        <EtatVide icone={<Compass />} titre="Pas encore de stratégie"
          texte="Le directeur la fait rédiger par le Marketing Strategist dès que le profil de l'entreprise est validé et que l'audit est terminé." />
      </div>
    );
  }
  if (!s) {
    return (
      <div className="space-y-6">
        <Rafraichir actif intervalle={5000} />
        <h1 className="text-3xl font-semibold tracking-tight">Stratégie</h1>
        <Link href={`/s/${soc}/missions/${enCours.id}`} className="flex items-center gap-3 rounded-xl border border-primary/40 bg-card p-6 shadow-[0_0_30px_var(--c-primary-soft)]">
          <Loader2 className="animate-spin text-primary" />
          <div><div className="font-medium">Le Marketing Strategist rédige la stratégie</div><div className="text-sm text-muted-foreground">Elle vous sera soumise ici, avec son entonnoir chiffré. Suivre la mission →</div></div>
        </Link>
      </div>
    );
  }
  const c = s.contenu as DonneesStrategie & { resume: string; reserves_directeur?: string[]; echecs?: string[]; validation_canaux_payants?: ValidationCanal[]; ajustement_de?: { version: number; reallocations: { de: string; vers: string; montant_mensuel_eur: number }[] } };
  const k = s.calculs as Entonnoir;
  const st = STATUT[s.statut] ?? { libelle: s.statut, variant: "neutre" as const };
  const quand = (x: Date) => new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" }).format(x);

  // Entre la demande et le lancement du stratège, le directeur travaille : l'écran le dit, et dit aussi si rien n'a démarré.
  const derniere = versions[0];
  // Nouvelle version demandée sur la stratégie validée : le commentaire du propriétaire n'est posé que par cette demande.
  const revisionDemandee = derniere?.statut === "validee" && !!derniere.commentaire_proprietaire;
  const demandeNonLancee = !enCours && (derniere?.statut === "modifications_demandees" || revisionDemandee);
  const demandeRecente = demandeNonLancee && !!derniere.decidee_le && Date.now() - new Date(derniere.decidee_le).getTime() < 2 * 60_000;
  // Seulement s'il existe une demande non encore traitée : un tour de routine du directeur n'en est pas une.
  const relanceEnCours = demandeNonLancee && (tourEnCours || demandeRecente);
  const relanceBloquee = demandeNonLancee && !relanceEnCours;

  return (
    <div className="space-y-6">
      <Rafraichir actif={!!enCours || relanceEnCours} intervalle={3000} />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-3xl font-semibold tracking-tight">Stratégie v{s.version}</h1>
            <Badge variant={st.variant}>{st.libelle}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Proposée le {quand(s.cree_le)}{s.decidee_le ? ` · décidée le ${quand(s.decidee_le)}${s.decideur ? ` par ${s.decideur}` : ""}` : ""}
            {s.mission_id && <> · <Link className="text-primary hover:underline" href={`/s/${soc}/missions/${s.mission_id}`}>livrable du stratège</Link></>}
          </p>
        </div>
        {versions.length > 1 && (
          <div className="flex flex-wrap gap-1">{versions.map((x) => (
            <Link key={x.id} href={`/s/${soc}/strategie?v=${x.version}`} className={`rounded-md px-2 py-1 text-xs ${x.id === s.id ? "bg-primary-soft text-primary" : "text-muted-foreground hover:bg-muted"}`}>v{x.version} · {STATUT[x.statut]?.libelle ?? x.statut}</Link>
          ))}</div>
        )}
      </header>

      {c.ajustement_de && (
        <div className="rounded-lg border border-primary/40 bg-primary-soft/30 px-4 py-3 text-sm">
          <div className="font-medium">Ajustement des budgets de la v{c.ajustement_de.version}</div>
          <div className="text-text-2">Version créée en appliquant la réallocation proposée par l'analyse de performance : {c.ajustement_de.reallocations.map((x) => `${x.montant_mensuel_eur} €/mois de « ${x.de} » vers « ${x.vers} »`).join(" ; ")}. Canaux, moyens et équipe inchangés.</div>
        </div>
      )}
      {enCours && (
        <Link href={`/s/${soc}/missions/${enCours.id}`} className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary-soft/40 px-4 py-3 text-sm">
          <Loader2 size={15} className="animate-spin text-primary" /> Le Marketing Strategist rédige une nouvelle version{s.statut === "modifications_demandees" ? " suite à votre demande" : s.statut === "validee" ? " à votre demande ; la version validée reste en vigueur d'ici là" : s.statut === "a_reexaminer" ? " : le directeur la refait avec les mesures de la demande" : ""}. Comptez quelques minutes, jusqu'à une dizaine s'il doit la reprendre. Vous n'avez rien à faire, cette page se met à jour seule. <span className="text-primary">Voir le détail</span>
        </Link>
      )}
      {!enCours && relanceEnCours && (
        <div className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary-soft/40 px-4 py-3 text-sm">
          <Loader2 size={15} className="animate-spin text-primary" /> Demande reçue : le directeur la lit et relance la rédaction.
        </div>
      )}
      {relanceBloquee && (
        <Link href={`/s/${soc}/direction`} className="flex items-center gap-2 rounded-lg border border-warning/50 px-4 py-3 text-sm">
          <AlertTriangle size={15} className="text-warning" /> {revisionDemandee
            ? "Nouvelle version demandée. Avant de la faire rédiger, le directeur a besoin de vos réponses : répondez-lui dans la conversation."
            : "Rien ne tourne pour l'instant : votre demande n'a pas relancé la rédaction. Voyez la conversation avec le directeur."}
        </Link>
      )}

      {s.statut === "proposee" && gerer && (
        <Card className="border-warning/50 shadow-[0_0_30px_var(--c-warning-soft)]">
          <CardHeader><CardTitle>Votre décision</CardTitle><CardDescription>{c.resume}</CardDescription></CardHeader>
          <CardContent><DecisionStrategie strategieId={s.id} budget={eur(c.budget_mensuel_total_eur)} /></CardContent>
        </Card>
      )}
      {s.statut === "validee" && s.id === derniere?.id && gerer && !revisionDemandee && (
        <Card>
          <CardHeader><CardTitle>Refaire la stratégie</CardTitle><CardDescription>Objectif, échéance ou situation ont changé ? Demandez une nouvelle version : celle-ci reste en vigueur jusqu'à ce que vous validiez la suivante.</CardDescription></CardHeader>
          <CardContent><RevoirStrategie strategieId={s.id} /></CardContent>
        </Card>
      )}
      {s.statut === "non_aboutie" && (
        <Card className="border-danger/50">
          <CardHeader><CardTitle>Je n'ai pas réussi à établir une stratégie fiable</CardTitle><CardDescription>Cette version ne passe pas les contrôles : elle n'est pas proposée à la validation et n'engage aucune dépense. Elle reste affichée pour comprendre ce qui bloque.</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <ul className="list-disc space-y-1 pl-5 text-sm text-text-2">{c.echecs?.map((x, i) => <li key={i}>{x}</li>)}</ul>
            {gerer && <DecisionStrategie strategieId={s.id} budget={eur(c.budget_mensuel_total_eur)} modificationsSeules />}
          </CardContent>
        </Card>
      )}
      {c.diagnostic_achat && (
        <Card>
          <CardHeader><CardTitle>Comment vos clients achètent</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>{c.diagnostic_achat.comment_ils_achetent}</p>
            <p className="text-text-2">{c.diagnostic_achat.familles_de_canaux}</p>
            {c.economie && <p className="text-text-2">Un client : {eur(c.economie.valeur_client_annuelle_eur)} par an, marge {c.economie.marge_pct} %, coût maximal {eur(c.economie.cout_max_par_client_eur)}. {c.economie.base}</p>}
          </CardContent>
        </Card>
      )}
      {s.commentaire_proprietaire && <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm"><span className="text-muted-foreground">{s.statut === "validee" ? "Nouvelle version demandée : " : "Votre commentaire : "}</span>{s.commentaire_proprietaire}</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle className="flex items-center gap-2"><Target size={16} className="text-primary" /> Positionnement et cibles</CardTitle></CardHeader>
          <CardContent className="space-y-4 text-sm">
            <p className="text-base">{c.positionnement}</p>
            <div className="grid gap-2 sm:grid-cols-2">{c.segments_prioritaires?.map((x, i) => (
              <div key={i} className="rounded-md border border-border p-3"><div className="font-medium">{x.segment}</div><div className="text-text-2">{x.pourquoi}</div></div>
            ))}</div>
            {c.propositions_valeur?.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-text-2">{c.propositions_valeur.map((x, i) => <li key={i}>{x}</li>)}</ul>}
          </CardContent>
        </Card>

        <Card className={k.atteignable ? "border-success/40" : "border-danger/40"}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><TrendingUp size={16} className="text-primary" /> Entonnoir (calculé)</CardTitle>
            <CardDescription>Recalculé par la plateforme à partir des taux du stratège, pas affirmé par le modèle.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className={`flex items-start gap-2 rounded-md px-3 py-2 ${k.atteignable ? "bg-success-soft text-success" : "bg-danger-soft text-danger"}`}>
              {k.atteignable ? <CheckCircle2 size={16} className="mt-0.5" /> : <AlertTriangle size={16} className="mt-0.5" />}
              <span>{k.atteignable ? "Objectif atteignable avec ces moyens" : "Objectif non atteignable en l'état"}</span>
            </div>
            {!k.atteignable && <ul className="list-disc space-y-0.5 pl-5 text-text-2">{k.raisons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
              {[["Objectif", `${k.clients} clients`], ["Échéance", `${c.entonnoir.echeance} (${k.semaines} sem.)`],
                ["Démos nécessaires", String(k.demos_necessaires)], ["Capacité de démos", String(k.capacite_demos)],
                ["Contacts nécessaires", String(k.contacts_necessaires)], ["Taille du marché visé", c.entonnoir.taille_marche_cible ? String(c.entonnoir.taille_marche_cible) : "—"],
                ["Dont par la publicité", k.contacts_payants === undefined ? "—" : String(k.contacts_payants)], ["À la main, par semaine", k.contacts_main_par_semaine === undefined ? "—" : `${k.contacts_main_par_semaine} contacts`],
                ["Budget publicitaire nécessaire", eur(k.budget_necessaire_eur)], ["Budget disponible", eur(k.budget_disponible_eur)],
                ["Contact → démo", pct(c.entonnoir.taux_contact_demo)], ["Démo → client", pct(c.entonnoir.taux_demo_client)]].map(([a, b]) => (
                <div key={a} className="contents"><dt className="text-muted-foreground">{a}</dt><dd className="text-right font-medium tabular-nums">{b}</dd></div>
              ))}
            </dl>
            {c.entonnoir.bases?.length > 0 && <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Bases des taux</summary><ul className="mt-1 list-disc pl-4">{c.entonnoir.bases.map((b, i) => <li key={i}>{b}</li>)}</ul></details>}
            <p className="text-xs text-text-2"><span className="text-muted-foreground">Le stratège : </span>{c.faisabilite?.explication}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Canaux retenus · {eur(c.budget_mensuel_total_eur)} par mois</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground"><tr><th className="py-2 pr-3">Canal</th><th className="pr-3">Pourquoi</th><th className="pr-3 text-right">Budget / mois</th><th className="pr-3">Indicateur</th><th className="text-right">Objectif / mois</th></tr></thead>
            <tbody className="divide-y divide-border">{c.canaux_retenus?.map((x, i) => (
              <tr key={i} className="align-top"><td className="py-2.5 pr-3 font-medium">{x.canal}{!!x.moyens?.length && <div className="mt-1 flex flex-wrap gap-1">{x.moyens.map((m) => <Badge key={m} variant="neutre" className="font-normal">{NOM_MOYEN[m] ?? m}</Badge>)}</div>}</td><td className="pr-3 text-text-2">{x.pourquoi}</td>
                <td className="pr-3 text-right tabular-nums">{eur(x.budget_mensuel_eur)}</td><td className="pr-3">{x.indicateur}</td><td className="text-right tabular-nums">{x.objectif_mensuel}</td></tr>
            ))}</tbody>
          </table>
        </CardContent>
      </Card>

      <CanauxPayants validations={c.validation_canaux_payants ?? []} mesures={mesures.filter((m) => m.mission_id === s.mission_id) as unknown as MesureAffichee[]} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><XCircle size={16} className="text-muted-foreground" /> Canaux écartés</CardTitle></CardHeader>
          <CardContent><ul className="space-y-2 text-sm">{c.canaux_ecartes?.map((x, i) => <li key={i}><span className="font-medium">{x.canal}</span> <span className="text-text-2">· {x.pourquoi}</span></li>)}</ul></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Plan de tests</CardTitle></CardHeader>
          <CardContent><ul className="space-y-3 text-sm">{c.plan_tests?.map((x, i) => (
            <li key={i}><div className="font-medium">{x.hypothese}</div><div className="text-text-2">{x.test} · succès si {x.critere_succes} · {x.duree_semaines} sem.</div></li>
          ))}</ul></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Planning</CardTitle></CardHeader>
          <CardContent><ol className="space-y-3 text-sm">{c.planning?.map((x, i) => (
            <li key={i}><div className="font-medium">{x.periode}</div><ul className="list-disc pl-5 text-text-2">{x.actions.map((a, j) => <li key={j}>{a}</li>)}</ul></li>
          ))}</ol></CardContent>
        </Card>
        {!!c.reserves_directeur?.length && (
          <Card className="border-warning/50">
            <CardHeader><CardTitle>Réserves du directeur</CardTitle></CardHeader>
            <CardContent><p className="mb-2 text-sm text-muted-foreground">Le directeur vous soumet cette version avec ces réserves ; à vous de trancher ou de demander des modifications.</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-text-2">{c.reserves_directeur.map((x, i) => <li key={i}>{x}</li>)}</ul></CardContent>
          </Card>
        )}
        <Card>
          <CardHeader><CardTitle>Risques</CardTitle></CardHeader>
          <CardContent><ul className="list-disc space-y-1 pl-5 text-sm text-text-2">{c.risques?.map((x, i) => <li key={i}>{x}</li>)}</ul></CardContent>
        </Card>
      </div>
    </div>
  );
}
