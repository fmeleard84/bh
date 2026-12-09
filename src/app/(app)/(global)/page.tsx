import Link from "next/link";
import { ArrowRight, CheckCircle2, CircleHelp, FileText, Inbox, MessageSquareReply, PenLine, PhoneCall, Plus, Target, UserCheck } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementsVisibles } from "@/server/mkt/departements";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { EtatVide } from "@/components/ui/etat-vide";
import { EtatDirecteur, StatutDepartement } from "@/components/mkt/statuts";
import { FormulaireDepartement } from "@/components/mkt/formulaire-departement";

export const dynamic = "force-dynamic";

/**
 * Vue Direction : d'abord ce qui attend une décision, toutes entreprises confondues ;
 * ensuite une carte par entreprise et sa direction marketing. Rien n'est inventé : un
 * département sans données le dit.
 */
export default async function Direction() {
  const user = await requireUser();
  const [liste, departements] = await Promise.all([
    asUser(user.id, (sql) => sql`
      select s.code, s.nom, s.site, d.accent,
        (select count(*)::int from hub.lignes x where x.societe_code = s.code) as cibles,
        (select count(*)::int from hub.v_a_traiter v join hub.lignes x on x.code = v.ligne_code where x.societe_code = s.code) as reponses,
        (select count(*)::int from hub.v_brouillons v join hub.lignes x on x.code = v.ligne_code where x.societe_code = s.code) as brouillons,
        (select count(*)::int from hub.taches t join hub.lignes x on x.code = t.ligne_code
           where x.societe_code = s.code and t.fait_le is null and t.echeance < now() + interval '1 day') as taches,
        (select count(*)::int from hub.sequences q join hub.lignes x on x.code = q.ligne_code where x.societe_code = s.code and q.statut = 'en_cours') as en_cours,
        (select count(*)::int from hub.echanges e join hub.lignes x on x.code = e.ligne_code
           where x.societe_code = s.code and e.statut_envoi = 'envoye' and e.envoye_le > now() - interval '30 days') as envoyes,
        (select count(*)::int from hub.ciblages c join hub.lignes x on x.code = c.ligne_code where x.societe_code = s.code and c.statut = 'qualifie') as qualifies,
        -- Le directeur attend-il le propriétaire ? (dernier message de lui, aucun tour en cours)
        coalesce((select m.auteur = 'directeur' from mkt.messages m where m.departement_id = d.id order by m.cree_le desc limit 1), false)
          and not exists (select 1 from mkt.missions t where t.departement_id = d.id and t.type = 'tour_directeur' and t.statut in ('queued', 'running')) as directeur_attend,
        (select count(*)::int from mkt.missions t where t.departement_id = d.id and t.type = 'agent' and t.statut in ('queued', 'running', 'waiting')) as missions_en_cours,
        exists (select 1 from mkt.strategies x where x.departement_id = d.id and x.statut = 'proposee'
                and x.version = (select max(version) from mkt.strategies y where y.departement_id = d.id)) as strategie_a_valider,
        exists (select 1 from mkt.decisions x where x.departement_id = d.id and x.type = 'demander_validation_profil')
          and not exists (select 1 from mkt.profils x where x.departement_id = d.id and x.valide_le is not null) as profil_a_valider,
        (select count(*)::int from mkt.contenus x where x.departement_id = d.id and x.statut = 'a_valider') as contenus_a_valider,
        (select count(*)::int from mkt.propositions_cibles x where x.departement_id = d.id and x.statut = 'proposee') as cibles_a_creer,
        (select count(*)::int from mkt.campagnes x where x.departement_id = d.id and x.statut = 'proposee') as campagnes_a_approuver,
        (select count(*)::int from mkt.commandes_editoriales x where x.departement_id = d.id and x.statut = 'proposee') as sujets_a_approuver,
        (select count(*)::int from mkt.analyses x where x.departement_id = d.id and x.statut = 'proposee') as reallocations
      from hub.societes s left join mkt.departements d on d.societe_code = s.code
      order by s.nom`),
    departementsVisibles(user.id),
  ]);
  const parSociete = new Map(departements.map((d) => [d.societe_code, d]));
  const sansDepartement = liste.filter((s) => !parSociete.has(s.code)).map((s) => ({ code: s.code as string, nom: s.nom as string, site: (s.site as string | null) ?? null }));

  const decisions = liste.flatMap((s) => [
    s.strategie_a_valider && { societe: s, n: 1, icone: <Target />, quoi: "stratégie d'acquisition à valider", lien: `/s/${s.code}/strategie` },
    s.profil_a_valider && !s.strategie_a_valider && { societe: s, n: 1, icone: <UserCheck />, quoi: "profil de l'entreprise à valider (le directeur a ce qu'il lui faut)", lien: `/s/${s.code}/direction` },
    s.reallocations && { societe: s, n: s.reallocations, icone: <Target />, quoi: "réallocation de budget proposée par l'analyse", lien: `/s/${s.code}/resultats` },
    s.sujets_a_approuver && { societe: s, n: s.sujets_a_approuver, icone: <FileText />, quoi: s.sujets_a_approuver > 1 ? "sujets du calendrier éditorial à approuver" : "sujet du calendrier éditorial à approuver", lien: `/s/${s.code}/contenus` },
    s.campagnes_a_approuver && { societe: s, n: s.campagnes_a_approuver, icone: <Target />, quoi: s.campagnes_a_approuver > 1 ? "campagnes publicitaires : dépense à approuver" : "campagne publicitaire : dépense à approuver", lien: `/s/${s.code}/campagnes` },
    s.contenus_a_valider && { societe: s, n: s.contenus_a_valider, icone: <PenLine />, quoi: s.contenus_a_valider > 1 ? "contenus rédigés par le Rédacteur à valider" : "contenu rédigé par le Rédacteur à valider", lien: `/s/${s.code}/contenus` },
    s.cibles_a_creer && { societe: s, n: s.cibles_a_creer, icone: <Target />, quoi: "cible de prospection proposée, à créer", lien: `/s/${s.code}/equipe` },
    s.directeur_attend && !s.profil_a_valider && !s.strategie_a_valider && { societe: s, n: 1, icone: <CircleHelp />, quoi: "message du directeur marketing en attente de votre réponse", lien: `/s/${s.code}/direction` },
    s.reponses && { societe: s, n: s.reponses, icone: <MessageSquareReply />, quoi: s.reponses > 1 ? "réponses de prospects à traiter" : "réponse de prospect à traiter" },
    s.brouillons && { societe: s, n: s.brouillons, icone: <PenLine />, quoi: s.brouillons > 1 ? "séquences rédigées à valider" : "séquence rédigée à valider" },
    s.taches && { societe: s, n: s.taches, icone: <PhoneCall />, quoi: s.taches > 1 ? "tâches du jour (appels, LinkedIn)" : "tâche du jour (appel, LinkedIn)" },
  ].filter(Boolean)) as { societe: (typeof liste)[number]; n: number; icone: React.ReactNode; quoi: string; lien?: string }[];
  const total = decisions.reduce((a, d) => a + d.n, 0);
  const prenom = user.nom.split(/\s+/)[0];
  const date = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(new Date());
  const peutCreer = user.superAdmin || sansDepartement.length > 0;

  return (
    <div className="space-y-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm capitalize text-muted-foreground">{date}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">Bonjour {prenom}</h1>
          <p className="mt-1 text-text-2">
            {total ? <><span className="font-semibold text-primary">{total}</span> {total > 1 ? "décisions vous attendent" : "décision vous attend"}.</> : "Rien n'attend de décision de votre part."}
          </p>
        </div>
        {peutCreer && (
          <Dialog>
            <DialogTrigger asChild><Button><Plus /> Nouvelle direction marketing</Button></DialogTrigger>
            <DialogContent>
              <DialogTitle>Recruter un directeur marketing</DialogTitle>
              <DialogDescription>Il prendra en charge l'entreprise : entretien de découverte, audit, stratégie, puis pilotage de son équipe.</DialogDescription>
              <div className="mt-5"><FormulaireDepartement societes={sansDepartement} peutCreerSociete={user.superAdmin} /></div>
            </DialogContent>
          </Dialog>
        )}
      </header>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground"><Inbox size={15} /> À décider</h2>
        {decisions.length ? (
          <Card className="divide-y divide-border">
            {decisions.map((d, i) => (
              <Link key={i} href={d.lien ?? `/s/${d.societe.code}/prospection`} className="group flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-muted/50">
                <span className="grid size-9 place-items-center rounded-md bg-primary-soft text-primary [&_svg]:size-4">{d.icone}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm"><span className="font-semibold tabular-nums">{d.n}</span> {d.quoi}</span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="size-1.5 rounded-full" style={{ background: d.societe.accent ?? "var(--c-primary)" }} />{d.societe.nom} · {d.lien ? "direction marketing" : "prospection"}
                  </span>
                </span>
                <ArrowRight size={16} className="text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
              </Link>
            ))}
          </Card>
        ) : (
          <EtatVide icone={<CheckCircle2 />} titre="Tout est à jour" texte="Les validations de stratégie, de budget et de campagne des directeurs apparaîtront ici, avec les réponses et brouillons de la prospection." />
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Entreprises</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {liste.map((s) => {
            const d = parSociete.get(s.code);
            const couleur = (s.accent as string | null) ?? "var(--c-primary)";
            return (
              <Link key={s.code} href={`/s/${s.code}`} className="group relative flex flex-col overflow-hidden rounded-lg border border-border bg-card transition-all hover:-translate-y-0.5 hover:border-[color:var(--c-border)] hover:shadow-xl">
                <span className="absolute inset-x-0 top-0 h-0.5" style={{ background: couleur, boxShadow: `0 0 16px ${couleur}` }} />
                <div className="flex items-start justify-between gap-3 p-5 pb-4">
                  <div className="min-w-0">
                    <div className="truncate text-lg font-semibold">{s.nom}</div>
                    <div className="truncate text-xs text-muted-foreground">{s.site ?? "site à renseigner"}</div>
                  </div>
                  {d ? <StatutDepartement statut={d.statut} suspendu={d.suspendu} /> : <span className="text-xs text-muted-foreground">Sans direction</span>}
                </div>
                <div className="px-5 pb-4">
                  {d ? (s.missions_en_cours > 0
                    ? <span className="inline-flex items-center gap-1.5 text-xs text-primary"><span className="size-1.5 animate-pulse rounded-full bg-primary" />{s.missions_en_cours} spécialiste{s.missions_en_cours > 1 ? "s" : ""} au travail</span>
                    : <EtatDirecteur etat={d.directeur_etat} />) : <span className="text-xs text-text-2">Recruter un directeur marketing pour cette entreprise</span>}
                </div>
                <dl className="mt-auto grid grid-cols-3 border-t border-border text-center">
                  {[["qualifiés", s.qualifies], ["séquences", s.en_cours], ["mails 30 j", s.envoyes]].map(([k, v]) => (
                    <div key={k as string} className="px-2 py-3">
                      <dd className="text-base font-semibold tabular-nums">{v}</dd>
                      <dt className="text-[11px] text-muted-foreground">{k}</dt>
                    </div>
                  ))}
                </dl>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
