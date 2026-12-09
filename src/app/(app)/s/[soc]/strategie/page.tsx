import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, Compass, Loader2, Megaphone, Scale, Target, TrendingUp, Wallet, XCircle } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import type { DonneesStrategie, Entonnoir } from "@/server/mkt/strategie";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EtatVide } from "@/components/ui/etat-vide";
import { ArbitrageFournisseur, PanneauDecision, Retoucher } from "@/components/mkt/arbitrage-strategie";
import { Tiroir, TiroirContenu, TiroirDeclencheur } from "@/components/ui/tiroir";
import { EtapesCompactes } from "@/components/mkt/parcours";
import { parcours } from "@/server/mkt/parcours";
import { pointsATrancher, type Point } from "@/server/mkt/arbitrages";
import { Rafraichir } from "@/components/mkt/rafraichir";
import { CanauxPayants, type MesureAffichee } from "@/components/mkt/canaux-payants";
import type { ValidationCanal } from "@/server/mkt/controles-mesures";

const NOM_MOYEN: Record<string, string> = { prospection_directe: "prospection BH", messages: "messages", redaction: "rédaction", linkedin_ads: "LinkedIn Ads", google_ads: "Google Ads", chatgpt_ads: "publicité ChatGPT", linkedin_organique: "LinkedIn organique",
  signaux_achat: "signaux d'achat", reseau_proprietaire: "votre réseau", telephone: "téléphone", salons_evenements: "salons", partenaires: "partenaires", mesure_audience: "mesure d'audience" };
/** Texte du modèle pour l'écran : sans adresses web entre parenthèses ni renvois « livrable:… ». */
const lisible = (t: string | undefined) => String(t ?? "").replace(/\s*\((?:https?:\/\/[^)]*|livrable:[^)]*)\)/g, "").replace(/https?:\/\/\S+/g, "").replace(/\s+([,.])/g, "$1").replace(/\s{2,}/g, " ").trim();
/** Les premières phrases d'un texte, jusqu'à environ max caractères. */
const debut = (t: string, max: number) => { if (t.length <= max) return t; const c = t.slice(0, max); const p = c.lastIndexOf(". "); return p > max * 0.4 ? c.slice(0, p + 1) : `${c.replace(/\s+\S*$/, "")}…`; };
/** Échéance lisible : « 2027-12-31 » → « 31 déc. 2027 ». */
const echeance = (t: string) => { const m = String(t).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))) : t; };

export const dynamic = "force-dynamic";

const STATUT: Record<string, { libelle: string; variant: "alerte" | "succes" | "danger" | "info" | "neutre" }> = {
  proposee: { libelle: "à valider", variant: "alerte" }, validee: { libelle: "validée", variant: "succes" },
  refusee: { libelle: "refusée", variant: "danger" }, modifications_demandees: { libelle: "modifications demandées", variant: "info" },
  remplacee: { libelle: "remplacée", variant: "neutre" }, a_reexaminer: { libelle: "refaite par le directeur", variant: "info" },
  non_aboutie: { libelle: "non aboutie", variant: "danger" },
};
const eur = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} €`;
const pct = (n: number) => `${Math.round(n * 1000) / 10} %`;

type Ton = "succes" | "danger" | undefined;
function Tuile({ titre, valeur, detail, icone, ton, lien }: { titre: string; valeur: string; detail: string; icone: React.ReactNode; ton?: Ton; lien?: string }) {
  return (
    <div className={`h-full rounded-lg border p-3 ${ton === "danger" ? "border-danger/40 bg-danger-soft/20" : ton === "succes" ? "border-success/40 bg-success-soft/20" : "border-border"} ${lien ? "transition-colors hover:border-primary/50" : ""}`}>
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">{icone}{titre}</div>
      <div className={`mt-0.5 text-lg font-semibold ${ton === "danger" ? "text-danger" : ton === "succes" ? "text-success" : ""}`}>{valeur}</div>
      <div className="line-clamp-2 text-[11px] text-text-2">{detail}</div>
      {lien && <div className="mt-1 text-[11px] text-primary">{lien} →</div>}
    </div>
  );
}

/** Section numérotée de la stratégie, retouchable. */
function Section({ n, titre, retouche, actif, children }: { n: number; titre: string; retouche?: { section: string; aide: string }; actif: boolean; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><span className="grid size-6 place-items-center rounded-full bg-surface-2 text-xs text-text-2">{n}</span>{titre}</h2>
        {retouche && <Retoucher section={retouche.section} aide={retouche.aide} actif={actif} />}
      </div>
      <div className="space-y-3 text-sm">{children}</div>
    </section>
  );
}

/** Bandeau d'état : où en est cette version, et ce qu'on attend de vous. */
function Verdict({ statut, points, quand, actif }: { statut: string; points: Point[]; quand: string; actif: boolean }) {
  const bloquants = points.filter((p) => p.gravite === "bloquant").length;
  if (statut === "non_aboutie") return (
    <div className="flex items-start gap-3 rounded-xl border border-danger/50 bg-danger-soft/20 px-4 py-3">
      <XCircle size={18} className="mt-0.5 shrink-0 text-danger" />
      <div className="text-sm"><div className="font-medium">Pas encore validable{bloquants ? ` : ${bloquants} point${bloquants > 1 ? "s" : ""} bloque${bloquants > 1 ? "nt" : ""}` : ""}</div>
        <div className="text-text-2">Elle ne passe pas les contrôles, elle n'engage donc aucune dépense. {actif ? "Répondez aux points « À trancher par vous » : le stratège refera la stratégie avec vos réponses." : ""}</div></div>
    </div>
  );
  if (statut === "proposee") return (
    <div className="flex items-start gap-3 rounded-xl border border-warning/50 bg-warning-soft/20 px-4 py-3 shadow-[0_0_24px_var(--c-warning-soft)]">
      <Scale size={18} className="mt-0.5 shrink-0 text-warning" />
      <div className="text-sm"><div className="font-medium">À vous de décider</div>
        <div className="text-text-2">Lisez l'essentiel ci-dessous{points.length ? `, tranchez les ${points.length} point${points.length > 1 ? "s" : ""} « À trancher par vous »` : ""}, retouchez ce qui ne va pas, puis validez ou envoyez vos changements.</div></div>
    </div>
  );
  if (statut === "validee") return (
    <div className="flex items-start gap-3 rounded-xl border border-success/40 bg-success-soft/20 px-4 py-3">
      <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" />
      <div className="text-sm"><div className="font-medium">En vigueur{quand ? ` depuis le ${quand}` : ""}</div><div className="text-text-2">L'équipe la met en œuvre. Vous pouvez demander une nouvelle version à tout moment : retouchez une section.</div></div>
    </div>
  );
  return null;
}

function CalculEntonnoir({ c, k }: { c: DonneesStrategie; k: Entonnoir }) {
  const etapes = [["Contacts", k.contacts_necessaires], ["Démos", k.demos_necessaires], ["Clients", k.clients]] as const;
  const max = Math.max(...etapes.map((e) => e[1]), 1);
  return (
    <div className="space-y-5 text-sm">
      <div className={`flex items-start gap-2 rounded-md px-3 py-2 ${k.atteignable ? "bg-success-soft text-success" : "bg-danger-soft text-danger"}`}>
        {k.atteignable ? <CheckCircle2 size={16} className="mt-0.5" /> : <AlertTriangle size={16} className="mt-0.5" />}
        <span>{k.atteignable ? "Objectif atteignable avec ces moyens" : "Objectif non atteignable en l'état"}</span>
      </div>
      {!k.atteignable && <ul className="list-disc space-y-0.5 pl-5 text-text-2">{k.raisons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      <div className="space-y-2">
        <div className="text-xs font-medium text-muted-foreground">Ce qu'il faut pour {k.clients} clients d'ici le {echeance(c.entonnoir.echeance)}</div>
        {etapes.map(([nom, n], i) => (
          <div key={nom}>
            <div className="flex justify-between text-xs"><span>{nom}</span><span className="font-semibold tabular-nums">{n.toLocaleString("fr-FR")}</span></div>
            <div className="mt-1 h-2 rounded-full bg-muted"><div className="h-2 rounded-full bg-primary" style={{ width: `${Math.max(2, (n / max) * 100)}%` }} /></div>
            {i < 2 && <div className="mt-1 text-[11px] text-muted-foreground">↓ {pct(i === 0 ? c.entonnoir.taux_contact_demo : c.entonnoir.taux_demo_client)} passent à l'étape suivante</div>}
          </div>
        ))}
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
        {[["Échéance", `${echeance(c.entonnoir.echeance)} (${Math.round(k.semaines)} sem.)`], ["Capacité de démos", String(k.capacite_demos)],
          ["Taille du marché visé", c.entonnoir.taille_marche_cible ? c.entonnoir.taille_marche_cible.toLocaleString("fr-FR") : "—"],
          ["Dont par la publicité", k.contacts_payants === undefined ? "—" : String(k.contacts_payants)], ["À la main, par semaine", k.contacts_main_par_semaine === undefined ? "—" : `${k.contacts_main_par_semaine} contacts`],
          ["Budget publicitaire nécessaire", eur(k.budget_necessaire_eur)], ["Budget disponible", eur(k.budget_disponible_eur)]].map(([a, b]) => (
          <div key={a} className="contents"><dt className="text-muted-foreground">{a}</dt><dd className="text-right font-medium tabular-nums">{b}</dd></div>
        ))}
      </dl>
      {c.entonnoir.bases?.length > 0 && <div><div className="mb-1 text-xs font-medium text-muted-foreground">D'où viennent les taux</div><ul className="list-disc space-y-0.5 pl-4 text-xs text-text-2">{c.entonnoir.bases.map((b, i) => <li key={i}>{lisible(b)}</li>)}</ul></div>}
      {c.faisabilite?.explication && <p className="text-xs text-text-2"><span className="text-muted-foreground">Le stratège : </span>{lisible(c.faisabilite.explication)}</p>}
    </div>
  );
}

/**
 * Stratégie de la direction : la version la plus récente (à valider, validée…), son entonnoir
 * recalculé par le code, et les décisions du propriétaire. Les versions précédentes restent lisibles.
 */
export default async function StrategiePage({ params, searchParams }: { params: Promise<{ soc: string }>; searchParams: Promise<{ v?: string }> }) {
  const [{ soc }, sp] = await Promise.all([params, searchParams]);
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const [gerer, { versions, enCours, tourEnCours, mesures, profil, etapes }] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, async (sql) => ({
      versions: await sql`select s.*, u.nom as decideur from mkt.strategies s left join hub.utilisateurs u on u.id = s.decidee_par
                          where s.departement_id = ${d.id} order by s.version desc`,
      enCours: (await sql`select id, titre, statut from mkt.missions where departement_id = ${d.id} and contexte->>'agent_slug' = 'marketing-strategist'
                          and statut in ('queued', 'running', 'waiting') order by cree_le desc limit 1`)[0],
      profil: (await sql`select * from mkt.profils where departement_id = ${d.id} and valide_le is not null order by version desc limit 1`)[0],
      etapes: await parcours(sql, d.id, soc),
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
          texte="Le directeur la fait rédiger par le Stratège marketing dès que le profil de l'entreprise est validé et que l'audit est terminé." />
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
          <div><div className="font-medium">Le Stratège marketing rédige la stratégie</div><div className="text-sm text-muted-foreground">Elle vous sera soumise ici, avec son entonnoir chiffré. Suivre la mission →</div></div>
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
  const points = pointsATrancher(c, k, profil, versions.filter((x) => x.version < s.version || x.id === s.id).map((x) => String(x.commentaire_proprietaire ?? "")));
  const decidable = gerer && s.id === derniere?.id && !revisionDemandee && !enCours && ["proposee", "non_aboutie", "validee"].includes(s.statut);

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
      <EtapesCompactes phases={etapes.phases} />

      {c.ajustement_de && (
        <div className="rounded-lg border border-primary/40 bg-primary-soft/30 px-4 py-3 text-sm">
          <div className="font-medium">Ajustement des budgets de la v{c.ajustement_de.version}</div>
          <div className="text-text-2">Version créée en appliquant la réallocation proposée par l'analyse de performance : {c.ajustement_de.reallocations.map((x) => `${x.montant_mensuel_eur} €/mois de « ${x.de} » vers « ${x.vers} »`).join(" ; ")}. Canaux, moyens et équipe inchangés.</div>
        </div>
      )}
      {enCours && (
        <Link href={`/s/${soc}/missions/${enCours.id}`} className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary-soft/40 px-4 py-3 text-sm">
          <Loader2 size={15} className="animate-spin text-primary" /> Le Stratège marketing rédige une nouvelle version{s.statut === "modifications_demandees" ? " suite à votre demande" : s.statut === "validee" ? " à votre demande ; la version validée reste en vigueur d'ici là" : s.statut === "a_reexaminer" ? " : le directeur la refait avec les mesures de la demande" : ""}. Comptez quelques minutes, jusqu'à une dizaine s'il doit la reprendre. Vous n'avez rien à faire, cette page se met à jour seule. <span className="text-primary">Voir le détail</span>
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
            ? "Nouvelle version demandée. Avant de la faire rédiger, le directeur a besoin de vos réponses : répondez-lui dans « Découverte »."
            : "Rien ne tourne pour l'instant : votre demande n'a pas relancé la rédaction. Voyez « Découverte »."}
        </Link>
      )}

      <ArbitrageFournisseur>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-5">
            <Verdict statut={s.statut} points={points} quand={s.decidee_le ? quand(s.decidee_le) : ""} actif={decidable} />

            {/* ── En bref ── */}
            <section className="rounded-xl border border-border bg-card p-5">
              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">En bref</div>
              {(() => { const r = lisible(c.resume), court = debut(r, 420); return (<>
                <p className="text-[15px] leading-relaxed">{court}</p>
                {court !== r && <details className="group mt-1"><summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ChevronDown size={12} className="transition-transform group-open:rotate-180" /> Lire le résumé complet</summary><p className="mt-2 text-sm leading-relaxed text-text-2">{r}</p></details>}
              </>); })()}
              <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
                <Tuile titre="Objectif" valeur={`${k.clients} clients`} detail={`d'ici le ${echeance(c.entonnoir.echeance)}`} icone={<Target size={14} />} />
                <Tiroir>
                  <TiroirDeclencheur asChild>
                    <button type="button" className="text-left">
                      <Tuile titre="Faisable ?" valeur={k.atteignable ? "Oui" : "Pas en l'état"} ton={k.atteignable ? "succes" : "danger"}
                        detail={`${k.demos_necessaires} démos nécessaires, ${k.demos_prevues != null && k.demos_prevues < k.capacite_demos ? `${k.demos_prevues} prévues` : `capacité ${k.capacite_demos}`}`} lien="Voir le calcul" icone={<TrendingUp size={14} />} />
                    </button>
                  </TiroirDeclencheur>
                  <TiroirContenu titre="Le calcul de l'entonnoir" description="Recalculé par la plateforme à partir des taux du stratège, pas affirmé par le modèle.">
                    <CalculEntonnoir c={c} k={k} />
                  </TiroirContenu>
                </Tiroir>
                <Tuile titre="Budget" valeur={c.budget_mensuel_total_eur ? eur(c.budget_mensuel_total_eur) : "Aucun"} detail={c.budget_mensuel_total_eur ? "par mois, au plus ; rien sans votre accord" : "aucune dépense : du temps, pas d'argent"} icone={<Wallet size={14} />} />
                <Tuile titre="Canaux" valeur={`${c.canaux_retenus?.length ?? 0} retenus`} detail={(c.canaux_retenus ?? []).map((x) => x.canal).join(", ") || "aucun"} icone={<Megaphone size={14} />} />
              </div>
            </section>

            {c.diagnostic_achat && (
              <Section n={1} titre="Comment vos clients achètent" retouche={{ section: "Diagnostic d'achat", aide: "Ce qui est faux ou incomplet dans la façon dont vos clients achètent…" }} actif={decidable}>
                <p className="leading-relaxed">{lisible(c.diagnostic_achat.comment_ils_achetent)}</p>
                {c.diagnostic_achat.familles_de_canaux && <p className="rounded-lg bg-background/60 px-3 py-2 text-text-2"><span className="font-medium text-foreground">Donc : </span>{lisible(c.diagnostic_achat.familles_de_canaux)}</p>}
                {c.economie && (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    {[["Un client rapporte", `${eur(c.economie.valeur_client_annuelle_eur)} / an`], ["Marge", `${c.economie.marge_pct} %`], ["Dépense max. pour le gagner", eur(c.economie.cout_max_par_client_eur)]].map(([a, b]) => (
                      <div key={a} className="rounded-lg border border-border px-2 py-2"><div className="text-[11px] text-muted-foreground">{a}</div><div className="font-semibold tabular-nums">{b}</div></div>
                    ))}
                    <p className="col-span-3 text-left text-xs text-muted-foreground">{lisible(c.economie.base)}</p>
                  </div>
                )}
              </Section>
            )}

            <Section n={2} titre="Positionnement et cibles" retouche={{ section: "Positionnement et cibles", aide: "Une cible à ajouter, retirer ou remonter ; un positionnement à corriger…" }} actif={decidable}>
              <p className="text-base leading-relaxed">{lisible(c.positionnement)}</p>
              <div className="grid gap-2 sm:grid-cols-2">{c.segments_prioritaires?.map((x, i) => (
                <div key={i} className="rounded-lg border border-border p-3"><div className="flex items-center gap-2 font-medium"><span className="grid size-5 place-items-center rounded-full bg-primary-soft text-[11px] text-primary">{i + 1}</span>{x.segment}</div><div className="mt-1 text-xs text-text-2">{lisible(x.pourquoi)}</div></div>
              ))}</div>
              {c.propositions_valeur?.length > 0 && <div><div className="mb-1 text-xs font-medium text-muted-foreground">Ce qu'on leur dira</div><ul className="space-y-1 text-text-2">{c.propositions_valeur.map((x, i) => <li key={i} className="flex gap-2"><Check size={14} className="mt-0.5 shrink-0 text-primary" />{x}</li>)}</ul></div>}
            </Section>

            <Section n={3} titre={`Canaux retenus · ${c.budget_mensuel_total_eur ? `${eur(c.budget_mensuel_total_eur)} par mois` : "sans budget publicitaire"}`} retouche={{ section: "Canaux retenus", aide: "Un canal à ajouter ou retirer, un budget à déplacer…" }} actif={decidable}>
              <div className="grid gap-2">{c.canaux_retenus?.map((x, i) => (
                <div key={i} className="rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium">{x.canal}</span>
                    <span className="text-sm tabular-nums">{x.budget_mensuel_eur ? `${eur(x.budget_mensuel_eur)} / mois` : <span className="text-muted-foreground">sans budget, du temps</span>}</span>
                  </div>
                  <p className="mt-1 text-xs text-text-2">{lisible(x.pourquoi)}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="rounded-md bg-background/60 px-2 py-0.5">Objectif : <b className="tabular-nums">{x.objectif_mensuel}</b> {x.indicateur} / mois</span>
                    {[...new Set(x.moyens ?? [])].map((m) => <Badge key={m} variant="neutre" className="font-normal">{NOM_MOYEN[m] ?? m}</Badge>)}
                  </div>
                </div>
              ))}</div>
              {!!c.canaux_ecartes?.length && (
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ChevronDown size={12} className="transition-transform group-open:rotate-180" /> {c.canaux_ecartes.length} canaux écartés, et pourquoi</summary>
                  <ul className="mt-2 space-y-1.5">{c.canaux_ecartes.map((x, i) => <li key={i} className="flex gap-2 text-xs"><XCircle size={13} className="mt-0.5 shrink-0 text-muted-foreground" /><span><span className="font-medium">{x.canal}</span> <span className="text-text-2">· {lisible(x.pourquoi)}</span></span></li>)}</ul>
                </details>
              )}
            </Section>

            <CanauxPayants validations={c.validation_canaux_payants ?? []} mesures={mesures.filter((m) => m.mission_id === s.mission_id) as unknown as MesureAffichee[]} />

            <Section n={4} titre="Plan d'action" retouche={{ section: "Plan d'action", aide: "Un délai, une priorité, un test à changer…" }} actif={decidable}>
              <ol className="relative space-y-4 border-l border-border pl-5">{c.planning?.map((x, i) => (
                <li key={i}><span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full bg-primary" /><div className="font-medium">{x.periode}</div><ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-text-2">{x.actions.map((a, j) => <li key={j}>{a}</li>)}</ul></li>
              ))}</ol>
              {!!c.plan_tests?.length && (
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ChevronDown size={12} className="transition-transform group-open:rotate-180" /> {c.plan_tests.length} tests prévus pour vérifier les hypothèses</summary>
                  <ul className="mt-2 space-y-2">{c.plan_tests.map((x, i) => <li key={i} className="text-xs"><div className="font-medium">{x.hypothese}</div><div className="text-text-2">{x.test} · réussi si {x.critere_succes} · {x.duree_semaines} sem.</div></li>)}</ul>
                </details>
              )}
            </Section>

            {!!c.risques?.length && (
              <Section n={5} titre="Risques" actif={false}>
                <ul className="space-y-1.5 text-text-2">{c.risques.map((x, i) => <li key={i} className="flex gap-2"><AlertTriangle size={13} className="mt-0.5 shrink-0 text-warning" />{x}</li>)}</ul>
              </Section>
            )}
          </div>

          <aside className="space-y-4 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:self-start lg:overflow-y-auto">
            <PanneauDecision strategieId={s.id} statut={s.statut} budget={eur(c.budget_mensuel_total_eur)} points={points} gerer={gerer} estDerniere={s.id === derniere?.id && !revisionDemandee && !enCours} />
            {s.commentaire_proprietaire && <p className="rounded-lg border border-border bg-card px-3 py-2.5 text-xs"><span className="text-muted-foreground">{s.statut === "validee" ? "Nouvelle version demandée : " : "Votre demande sur cette version : "}</span><span className="whitespace-pre-wrap">{s.commentaire_proprietaire}</span></p>}
          </aside>
        </div>
      </ArbitrageFournisseur>
    </div>
  );
}
