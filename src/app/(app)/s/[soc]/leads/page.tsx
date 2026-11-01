import { redirect } from "next/navigation";
import { UserPlus } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { entonnoirReel, LIBELLE_ETAPE, type Etape } from "@/server/mkt/leads";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Chiffre } from "@/components/ui/chiffre";
import { EtatVide } from "@/components/ui/etat-vide";
import { AjouterLead, AvancerLead } from "@/components/mkt/lead-actions";

export const dynamic = "force-dynamic";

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
  const [gerer, leads, entonnoir] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, (sql) => sql`select l.*, c.nom as campagne, c.plateforme from mkt.leads l left join mkt.campagnes c on c.id = l.campagne_id
                                 where l.departement_id = ${d.id} order by l.etape_le desc limit 400`),
    asUser(user.id, (sql) => entonnoirReel(sql, d.id)),
  ]);
  const qualifies = leads.filter((l) => l.qualification === "qualifie");
  const horsCible = leads.length - qualifies.length;
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Leads</h1>
          <p className="mt-1 max-w-3xl text-text-2">De la première prise de contact au client. Les leads arrivent des campagnes, de la prospection (un prospect qui répond « intéressé ») ou d'un ajout de votre part. Les rendez-vous et les démos ont lieu hors de la plateforme : indiquez-les ici, c'est ce qui mesure l'objectif.</p>
        </div>
        {gerer && <AjouterLead departementId={d.id} />}
      </header>

      {entonnoir.map((e) => (
        <Card key={String(e.simulation)} className={e.simulation ? "border-dashed border-violet/50" : ""}>
          <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base">Entonnoir {e.simulation ? <Badge variant="simulation">Simulation</Badge> : <Badge variant="succes">Réel</Badge>}</CardTitle>
            <CardDescription>{e.simulation ? "Leads produits par les régies simulées : ils valident le fonctionnement, pas le marché." : "Leads réels qualifiés, par étape atteinte."}</CardDescription></CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Chiffre libelle="Leads qualifiés" valeur={e.leads} /><Chiffre libelle="Contactés" valeur={e.contactes} /><Chiffre libelle="Rendez-vous" valeur={e.rendez_vous} />
            <Chiffre libelle="Démos" valeur={e.demos} /><Chiffre libelle="Clients" valeur={e.clients} precision={e.valeur_mensuelle_eur ? `${e.valeur_mensuelle_eur.toLocaleString("fr-FR")} €/mois` : undefined} />
          </CardContent>
        </Card>
      ))}

      {leads.length === 0 ? (
        <EtatVide icone={<UserPlus />} titre="Pas encore de lead" texte="Ils arriveront des campagnes, des réponses à la prospection, ou de vos ajouts." />
      ) : (
        <div className="space-y-6">
          {ORDRE.map((et) => {
            const liste = qualifies.filter((l) => l.etape === et);
            if (!liste.length) return null;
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
          {horsCible > 0 && <p className="text-xs text-muted-foreground">{horsCible} lead{horsCible > 1 ? "s" : ""} hors cible (secteur, taille ou fonction) écarté{horsCible > 1 ? "s" : ""} par la qualification.</p>}
        </div>
      )}
    </div>
  );
}
