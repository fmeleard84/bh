import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Bot, FileText, History, ListChecks, Loader2, MessageCircle, Pause, Play, ShieldAlert, Target, Users } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { societe } from "@/server/societe";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EtatVide } from "@/components/ui/etat-vide";
import { EtatDirecteur, StatutDepartement } from "@/components/mkt/statuts";
import { FormulaireDepartement } from "@/components/mkt/formulaire-departement";
import { ListeMissions, type LigneMission } from "@/components/mkt/missions";
import { Rafraichir } from "@/components/mkt/rafraichir";
import { ActiviteEnDirect } from "@/components/mkt/activite";
import { Reinitialiser } from "@/components/mkt/reinitialiser";
import { activite } from "@/server/mkt/activite";
import { parcours } from "@/server/mkt/parcours";
import { LIBELLE_ETAPE, type Etape } from "@/server/mkt/leads";
import { ListeAVous, Phases } from "@/components/mkt/parcours";
import { champsProfil } from "@/server/mkt/a-faire";
import { reprendreAction, suspendreAction } from "../../mkt-actions";

export const dynamic = "force-dynamic";

const ACTIONS: Record<string, (m: Record<string, unknown>) => string> = {
  "departement.cree": () => "Direction marketing créée, directeur recruté",
  "departement.suspendu": (m) => `Direction suspendue${m.motif ? ` : ${m.motif}` : ""}`,
  "departement.repris": () => "Direction reprise",
  "mission.creee": (m) => m.type === "tour_directeur" ? "Tour du directeur" : `Mission confiée : ${m.titre ?? m.type ?? ""}`,
  "profil.valide": (m) => `Profil v${m.version} validé`,
  "departement.audit_lance": () => "Audit lancé par le directeur",
  "departement.reinitialise": (m) => `Direction réinitialisée (${m.missions ?? 0} missions, ${m.messages ?? 0} messages effacés)`,
  "strategie.proposee": (m) => `Stratégie v${m.version ?? ""} proposée`,
  "strategie.validee": (m) => `Stratégie v${m.version ?? ""} validée`,
  "strategie.modifications_demandees": () => "Modifications de la stratégie demandées",
  "strategie.refusee": () => "Stratégie refusée",
  "campagnes.proposees": (m) => `${m.nombre ?? ""} campagne(s) proposée(s)${m.plateforme ? ` (${({ linkedin_ads: "LinkedIn Ads", google_ads: "Google Ads", chatgpt_ads: "publicité ChatGPT" } as Record<string, string>)[String(m.plateforme)] ?? m.plateforme})` : ""}`,
  "depense.approuvee": () => "Dépense d'une campagne approuvée",
  "depense.refusee": () => "Dépense d'une campagne refusée",
  "campagne.activee": () => "Campagne lancée sur la régie",
  "campagne.en_pause": (m) => `Campagne arrêtée${m.motif ? ` : ${m.motif}` : ""}`,
  "campagne.bilan": () => "Bilan de campagne enregistré",
  "contenu.valide": () => "Message validé",
  "contenu.refuse": () => "Message refusé",
  "cible.creee": () => "Cible de prospection créée",
  "calendrier.propose": (m) => `Calendrier éditorial proposé (${m.sujets ?? ""} sujets)`,
  "calendrier.approuve": (m) => `${m.sujets ?? ""} sujet(s) commandé(s) à la Rédaction`,
  "calendrier.refuse": (m) => `${m.sujets ?? ""} sujet(s) refusé(s)`,
  "commande.envoyee": () => "Sujet envoyé à la Rédaction",
  "lead.ajoute": () => "Lead ajouté",
  "lead.etape": (m) => `Lead passé de « ${LIBELLE_ETAPE[m.de as Etape] ?? m.de ?? ""} » à « ${LIBELLE_ETAPE[m.vers as Etape] ?? m.vers ?? ""} »`,
  "analyse.enregistree": () => "Analyse de performance livrée",
  "analyse.reallocations_appliquees": () => "Réallocation de budget appliquée",
  "analyse.reallocations_refusees": () => "Réallocation de budget refusée",
  "budget.reserve": () => "Budget réservé pour une campagne",
};
const ACTEURS: Record<string, string> = { systeme: "système", directeur: "directeur", agent: "agent" };

/**
 * Vue d'ensemble de la direction marketing d'une entreprise : état du directeur, profil de
 * l'entreprise tel qu'il le connaît, ce qui reste à établir, journal. Sans direction : on la crée.
 */
export default async function DirectionMarketing({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const s = await societe(user.id, soc);
  if (!s) notFound();
  const d = await departementParSociete(user.id, soc);

  if (!d) {
    return (
      <div className="mx-auto max-w-2xl space-y-6 py-6">
        <div className="space-y-2 text-center">
          <div className="mx-auto grid size-12 place-items-center rounded-xl bg-primary-soft text-primary glow-primary"><Bot size={22} /></div>
          <h1 className="text-2xl font-semibold">{s.nom} n'a pas encore de direction marketing</h1>
          <p className="text-text-2">Un directeur marketing IA prend l'entreprise en charge : il vous interroge, audite le marché et la concurrence, propose une stratégie à valider, puis constitue et pilote son équipe dans les limites que vous fixez.</p>
        </div>
        <Card><CardContent className="pt-5"><FormulaireDepartement societes={[]} societeFixe={{ code: s.code, site: s.site }} peutCreerSociete={false} /></CardContent></Card>
        <p className="text-center text-sm text-muted-foreground">La prospection de {s.nom} reste accessible : <Link className="text-primary hover:underline" href={`/s/${s.code}/prospection`}>tableau de bord</Link>.</p>
      </div>
    );
  }

  const [gerer, { profil, journal, missions, travaille, act, etapes }] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, async (sql) => ({
      profil: (await sql`select p.*, d.secteur, d.objectifs_initiaux, d.suspendu_motif,
                           exists (select 1 from mkt.profils x where x.departement_id = p.departement_id and x.valide_le is not null) as deja_valide
                         from mkt.profils p join mkt.departements d on d.id = p.departement_id
                         where p.departement_id = ${d.id} order by p.version desc limit 1`)[0],
      journal: await sql`select a.action, a.acteur_type, a.cree_le, a.metadonnees, u.nom as qui
                         from mkt.audit a left join hub.utilisateurs u on a.acteur_type = 'utilisateur' and u.id::text = a.acteur_id
                         where a.departement_id = ${d.id} and not (a.action = 'mission.creee' and a.metadonnees->>'type' = 'tour_directeur')
                         order by a.id desc limit 12`,
      missions: (await sql`select id, titre, type, statut, motif_statut, essais, maj_le, contexte->>'agent_nom' as agent from mkt.missions
                           where departement_id = ${d.id} and type = 'agent' order by cree_le limit 30`) as unknown as LigneMission[],
      travaille: (await sql`select count(*)::int as n from mkt.missions where departement_id = ${d.id} and statut in ('queued', 'running')`)[0].n > 0,
      act: await activite(sql, d.id),
      etapes: await parcours(sql, d.id, soc),
    })),
  ]);
  const quand = (x: Date) => new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" }).format(x);

  return (
    <div className="space-y-8">
      <Rafraichir actif={travaille} intervalle={3000} />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="size-3 rounded-full" style={{ background: "var(--marque)", boxShadow: "0 0 12px var(--marque)" }} />
            <h1 className="text-3xl font-semibold tracking-tight">{s.nom}</h1>
            <StatutDepartement statut={d.statut} suspendu={d.suspendu} />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {travaille ? <span className="inline-flex items-center gap-1.5 text-xs text-primary"><Loader2 size={12} className="animate-spin" /> Au travail</span> : <EtatDirecteur etat={d.directeur_etat} />}
            {s.site && <a className="hover:text-foreground" href={`https://${s.site.replace(/^https?:\/\//, "")}`} target="_blank" rel="noreferrer">{s.site}</a>}
            {d.secteur && <span>{d.secteur}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
        <Button asChild><Link href={`/s/${s.code}/direction`}><MessageCircle /> Parler au directeur</Link></Button>
        {gerer && <Reinitialiser departementId={d.id} societe={s.code} />}
        {gerer && (
          d.suspendu ? (
            <form action={reprendreAction}><input type="hidden" name="departement" value={d.id} /><Button variant="secondary"><Play /> Reprendre</Button></form>
          ) : (
            <form action={suspendreAction}><input type="hidden" name="departement" value={d.id} /><Button variant="outline"><Pause /> Suspendre</Button></form>
          )
        )}
        </div>
      </header>

      {d.suspendu && (
        <div className="flex items-start gap-3 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
          <ShieldAlert size={18} className="mt-0.5 text-danger" />
          <div><div className="font-medium text-danger">Direction suspendue</div><div className="text-text-2">Le directeur et ses agents n'engagent aucune action tant qu'elle n'est pas reprise. Motif : {profil?.suspendu_motif ?? "—"}</div></div>
        </div>
      )}

      <Phases phases={etapes.phases} />

      <section className="space-y-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">À vous</h2>
        <ListeAVous actions={etapes.actions} />
      </section>

      <ActiviteEnDirect a={act} soc={s.code} sansAttente />

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2"><FileText size={16} className="text-primary" /> Profil de l'entreprise</CardTitle>
              {profil && <Badge variant={profil.valide_le ? "succes" : "alerte"}>v{profil.version} · {profil.valide_le ? "validé" : profil.deja_valide ? "nouvelle version à relire" : "à compléter et valider"}</Badge>}
            </div>
            <CardDescription>Ce que le directeur sait de l'entreprise. Il le complète pendant l'entretien de découverte, en séparant les faits sourcés des hypothèses.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <div><div className="text-xs font-medium text-muted-foreground">Description</div><p className="mt-1 whitespace-pre-wrap text-text-2">{profil?.description || s.presentation || "Non renseignée."}</p></div>
            <div><div className="text-xs font-medium text-muted-foreground">Objectifs exprimés</div><p className="mt-1 whitespace-pre-wrap text-text-2">{profil?.objectifs_initiaux || "Non renseignés."}</p></div>
            <div className="grid gap-3 sm:grid-cols-3">
              {(() => { const c = champsProfil(profil); return [["Connus", c.filter((x) => x.etat === "connu").length], ["Partiels", c.filter((x) => x.etat === "partiel").length], ["Inconnus", c.filter((x) => x.etat === "manquant").length]] as [string, number][]; })().map(([k, n]) => (
                <a key={k} href={`/s/${s.code}/direction#profil`} className="rounded-md border border-border px-3 py-2 hover:bg-surface-2">
                  <div className="text-xs text-muted-foreground">{k}</div>
                  <div className="font-medium">{n} élément{n > 1 ? "s" : ""} sur 15</div>
                </a>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><History size={16} className="text-primary" /> Journal</CardTitle>
            <CardDescription>Toutes les décisions et actions, horodatées. Rien ne s'efface.</CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="relative space-y-4 border-l border-border pl-4">
              {journal.map((j, i) => (
                <li key={i} className="relative">
                  <span className="absolute -left-[21px] top-1.5 size-2 rounded-full bg-primary" />
                  <div className="text-sm">{ACTIONS[j.action]?.(j.metadonnees ?? {}) ?? j.action.replace(/[._]/g, " ")}</div>
                  <div className="text-xs text-muted-foreground">{j.qui ?? ACTEURS[j.acteur_type] ?? j.acteur_type} · {quand(j.cree_le)}</div>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </div>

      {missions.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><ListChecks size={16} className="text-primary" /> Missions</CardTitle>
            <CardDescription>Ce que le directeur et ses spécialistes ont en cours, avec ce qui bloque ou ce qui est attendu.</CardDescription>
          </CardHeader>
          <ListeMissions missions={missions} soc={s.code} />
        </Card>
      )}

      {missions.length === 0 && <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Prochaines étapes du directeur</h2>
        <div className="grid gap-4 md:grid-cols-3">
          <EtatVide icone={<Bot />} titre="Entretien de découverte" texte="Le directeur vous interroge sur l'offre, les clients, les marges, la capacité commerciale et les objectifs, sans reposer ce qu'il sait déjà." />
          <EtatVide icone={<Users />} titre="Audit par ses spécialistes" texte="Analyse du site, du marché et des concurrents, livrables sourcés, hypothèses séparées des faits." />
          <EtatVide icone={<Target />} titre="Stratégie à valider" texte="Canaux retenus et écartés, budget, objectifs mesurables, plan de tests. Rien n'est engagé sans votre validation." />
        </div>
      </section>}

      <Link href={`/s/${s.code}/prospection`} className="group flex items-center justify-between rounded-lg border border-border bg-card px-5 py-4 transition-colors hover:border-primary/40">
        <div>
          <div className="font-medium">Équipe prospection</div>
          <div className="text-sm text-muted-foreground">{s.cibles.length} cible{s.cibles.length > 1 ? "s" : ""} · sourcing, qualification, séquences validées, réponses</div>
        </div>
        <ArrowRight size={18} className="text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
      </Link>
    </div>
  );
}
