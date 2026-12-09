import { redirect } from "next/navigation";
import { UserPlus } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { entonnoirReel, indesirableProbable, LIBELLE_ETAPE, type Etape } from "@/server/mkt/leads";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Chiffre } from "@/components/ui/chiffre";
import { EtatVide } from "@/components/ui/etat-vide";
import { AjouterLead, AvancerLead } from "@/components/mkt/lead-actions";
import { TrierLeads } from "@/components/mkt/trier-leads";
import { Bandeau, EnTete, Section, Tuiles } from "@/components/mkt/ecran";
import { parcours } from "@/server/mkt/parcours";

export const dynamic = "force-dynamic";

const dateLisible = (t: string) => { const m = String(t ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))) : t; };

const ORDRE: Etape[] = ["demo", "rendez_vous", "contacte", "nouveau", "client", "perdu"];
const VARIANTE: Record<Etape, "info" | "primaire" | "alerte" | "succes" | "neutre" | "danger"> = { nouveau: "info", contacte: "primaire", rendez_vous: "alerte", demo: "alerte", client: "succes", perdu: "neutre" };

/**
 * Leads : de la première prise de contact au client. Ils viennent des campagnes, de la prospection
 * (réponses « intéressé ») ou d'un ajout manuel ; vous les faites avancer d'un clic.
 */
export default async function Leads({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const [gerer, leads, entonnoir, etapes, objectif] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, (sql) => sql`select l.*, c.nom as campagne, c.plateforme from mkt.leads l left join mkt.campagnes c on c.id = l.campagne_id
                                 where l.departement_id = ${d.id} order by l.etape_le desc limit 400`),
    asUser(user.id, (sql) => entonnoirReel(sql, d.id)),
    asUser(user.id, (sql) => parcours(sql, d.id, soc)),
    asUser(user.id, async (sql) => (await sql`select (contenu->'entonnoir'->>'objectif_clients')::int as clients, contenu->'entonnoir'->>'echeance' as echeance
                                              from mkt.strategies where departement_id = ${d.id} and statut = 'validee' order by version desc limit 1`)[0]),
  ]);
  const qualifies = leads.filter((l) => l.qualification === "qualifie");
  const aTrier = leads.filter((l) => l.qualification === "a_qualifier");
  const ecartes = leads.filter((l) => l.qualification === "non_qualifie");
  const ouverts = qualifies.filter((l) => ["nouveau", "contacte", "rendez_vous", "demo"].includes(l.etape) && !l.simulation);
  const reel = entonnoir.find((e) => !e.simulation);
  const simule = entonnoir.find((e) => e.simulation);
  const quand = (x: Date) => new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeZone: "Europe/Paris" }).format(x);
  let n = 0;
  return (
    <div className="space-y-6">
      <EnTete titre="Leads" phases={etapes.phases} droite={gerer ? <AjouterLead departementId={d.id} /> : undefined}
        sousTitre="Des premiers contacts aux clients : c'est ce qui mesure l'objectif. Les rendez-vous et démos ont lieu hors de la plateforme : vous les indiquez ici." />

      {aTrier.length > 0 ? <Bandeau ton="a_vous" titre={`${aTrier.length} demande${aTrier.length > 1 ? "s" : ""} du site à trier`} texte="Arrivées par le formulaire du site : gardez les vraies, écartez les indésirables. Elles ne comptent pas tant qu'elles ne sont pas triées." />
        : ouverts.length > 0 ? <Bandeau ton="a_vous" titre={`${ouverts.length} lead${ouverts.length > 1 ? "s" : ""} à faire avancer`} texte="Indiquez les rendez-vous, démos et clients : c'est ce que l'analyse compare à l'objectif." />
        : <Bandeau ton="neutre" titre="Pas encore de lead à suivre" texte="Ils arriveront des campagnes, des réponses « intéressé » à la prospection, du formulaire du site ou de vos ajouts." />}

      <Tuiles items={[
        { titre: "Leads suivis", valeur: String(reel?.leads ?? 0), detail: aTrier.length ? `+ ${aTrier.length} à trier` : "qualifiés" },
        { titre: "Rendez-vous", valeur: String(reel?.rendez_vous ?? 0), detail: "atteints ou dépassés" },
        { titre: "Démos", valeur: String(reel?.demos ?? 0), detail: "atteintes ou dépassées" },
        { titre: "Clients", valeur: `${reel?.clients ?? 0}${objectif?.clients ? ` / ${objectif.clients}` : ""}`, ton: objectif?.clients && (reel?.clients ?? 0) >= objectif.clients ? "succes" : undefined,
          detail: objectif?.clients ? `objectif d'ici le ${dateLisible(objectif.echeance)}${reel?.valeur_mensuelle_eur ? ` · ${reel.valeur_mensuelle_eur.toLocaleString("fr-FR")} €/mois` : ""}` : "aucun objectif validé" },
      ]} />

      {aTrier.length > 0 && gerer && (
        <Section n={++n} titre="À trier : demandes du site" description="Les indésirables probables (liens, promesses d'argent, offres d'outils) sont cochées d'avance.">
          <TrierLeads departementId={d.id} demandes={aTrier.map((l) => ({ id: l.id, entreprise: l.entreprise, email: l.email, contact: l.contact, note: l.note, quand: quand(l.cree_le), suspect: indesirableProbable(l) }))} />
        </Section>
      )}

      <Section n={++n} titre="Suivi des leads" description="Du plus avancé au plus récent. Changez l'étape et enregistrez.">
        {qualifies.length === 0 ? (
          <EtatVide icone={<UserPlus />} titre="Pas encore de lead suivi" texte="Ils arriveront des campagnes, des réponses à la prospection, des demandes du site gardées, ou de vos ajouts." />
        ) : (
        <div className="space-y-6">
          {ORDRE.map((et) => {
            const liste = qualifies.filter((l) => l.etape === et);            if (!liste.length) return null;
            return (
              <section key={et} className="space-y-2">
                <h2 className="flex items-center gap-2 text-sm font-medium text-text-2"><Badge variant={VARIANTE[et]}>{LIBELLE_ETAPE[et]}</Badge> {liste.length}</h2>
                <div className="space-y-2">
                  {liste.map((l) => (
                    <Card key={l.id}>
                      <CardContent className="space-y-2 py-3 text-sm">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="font-medium">{l.entreprise}</span>
                          {l.contact && <span className="text-text-2">{l.contact}</span>}
                          {l.email && <a className="text-primary hover:underline" href={`mailto:${l.email}`}>{l.email}</a>}
                          <span className="text-xs text-muted-foreground">{[l.secteur, l.taille, l.fonction].filter(Boolean).join(" · ")}</span>
                          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">{l.campagne ? `campagne « ${l.campagne} »` : l.source}{l.simulation && <Badge variant="simulation">Simulation</Badge>}</span>
                        </div>
                        {l.note && <p className="text-xs text-text-2">{l.note}</p>}
                        {gerer && <AvancerLead leadId={l.id} etape={l.etape} valeur={l.valeur_mensuelle_eur ? Number(l.valeur_mensuelle_eur) : null} />}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
        )}
      </Section>

      {ecartes.length > 0 && (
        <details className="group rounded-xl border border-border bg-card px-5 py-3 text-sm">
          <summary className="cursor-pointer list-none text-muted-foreground hover:text-foreground">{ecartes.length} demande{ecartes.length > 1 ? "s" : ""} écartée{ecartes.length > 1 ? "s" : ""} (indésirables ou hors cible) · voir</summary>
          <ul className="mt-2 space-y-1 text-xs text-text-2">{ecartes.slice(0, 100).map((l) => <li key={l.id}>{l.entreprise} · {l.email ?? "—"} · {l.motif ?? ""}</li>)}</ul>
        </details>
      )}
      {simule && (
        <details className="rounded-xl border border-dashed border-violet/50 px-5 py-3 text-sm">
          <summary className="cursor-pointer list-none text-muted-foreground hover:text-foreground">Entonnoir simulé (régies en simulation) : {simule.leads} leads, {simule.clients} clients · ne compte pas</summary>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Chiffre libelle="Leads qualifiés" valeur={simule.leads} /><Chiffre libelle="Contactés" valeur={simule.contactes} /><Chiffre libelle="Rendez-vous" valeur={simule.rendez_vous} />
            <Chiffre libelle="Démos" valeur={simule.demos} /><Chiffre libelle="Clients" valeur={simule.clients} />
          </div>
        </details>
      )}
    </div>
  );
}
