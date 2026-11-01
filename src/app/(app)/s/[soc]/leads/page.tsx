import { redirect } from "next/navigation";
import { UserPlus } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementParSociete } from "@/server/mkt/departements";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EtatVide } from "@/components/ui/etat-vide";

export const dynamic = "force-dynamic";

/** Leads des campagnes : provenance, qualification expliquée ; les leads simulés sont marqués. */
export default async function Leads({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const leads = await asUser(user.id, (sql) => sql`select l.*, c.nom as campagne from mkt.leads l left join mkt.campagnes c on c.id = l.campagne_id
                                                  where l.departement_id = ${d.id} order by l.cree_le desc limit 300`);
  const q = leads.filter((l) => l.qualification === "qualifie").length;
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Leads</h1>
        <p className="mt-1 text-text-2">{leads.length} lead{leads.length > 1 ? "s" : ""}, dont {q} qualifié{q > 1 ? "s" : ""} : un formulaire rempli ne suffit pas, la qualification vérifie secteur, taille et fonction contre la cible.</p>
      </header>
      {leads.length === 0 ? <EtatVide icone={<UserPlus />} titre="Pas encore de lead" texte="Les leads des campagnes arrivent ici, avec leur provenance et leur qualification." /> : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground"><tr><th className="px-4 py-2">Entreprise</th><th>Secteur</th><th>Taille</th><th>Fonction</th><th>Qualification</th><th className="pr-4">Provenance</th></tr></thead>
            <tbody className="divide-y divide-border">{leads.map((l) => (
              <tr key={l.id}><td className="px-4 py-2 font-medium">{l.entreprise}</td><td>{l.secteur}</td><td>{l.taille}</td><td>{l.fonction}{l.seniorite ? ` · ${l.seniorite}` : ""}</td>
                <td><Badge variant={l.qualification === "qualifie" ? "succes" : "neutre"} title={l.motif ?? ""}>{l.qualification === "qualifie" ? "qualifié" : "hors cible"}</Badge></td>
                <td className="pr-4 text-xs text-muted-foreground">{l.campagne ?? l.source} {l.simulation && <Badge variant="simulation" className="ml-1">Simulation</Badge>}</td></tr>
            ))}</tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
