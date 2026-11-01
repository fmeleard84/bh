import { redirect } from "next/navigation";
import { Check, FileText, X } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EtatVide } from "@/components/ui/etat-vide";
import { deciderContenuAction } from "../../../mkt-actions";

export const dynamic = "force-dynamic";

/** Contenus rédigés par l'équipe, à valider avant toute utilisation. Rien n'est publié depuis cette page. */
export default async function Contenus({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const [gerer, contenus] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, (sql) => sql`select * from mkt.contenus where departement_id = ${d.id} order by statut = 'a_valider' desc, canal, cree_le`),
  ]);
  const aValider = contenus.filter((c) => c.statut === "a_valider").length;
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Contenus</h1>
        <p className="mt-1 text-text-2">{aValider ? `${aValider} contenu${aValider > 1 ? "s" : ""} à valider. ` : ""}Rédigés par le Copywriter à partir de la stratégie ; chaque chiffre vient d'une source. Valider un contenu ne le publie pas.</p>
      </header>
      {contenus.length === 0 ? (
        <EtatVide icone={<FileText />} titre="Pas encore de contenu" texte="Le Copywriter rédige les messages et contenus dès que la stratégie est validée." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {contenus.map((c) => (
            <Card key={c.id} className={c.statut === "a_valider" ? "border-warning/40" : ""}>
              <CardContent className="space-y-3 pt-5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="info">{c.canal}</Badge><Badge>{c.format}</Badge>{c.variante && <Badge variant="violet">variante {c.variante}</Badge>}
                  <Badge variant={c.statut === "valide" ? "succes" : c.statut === "refuse" ? "danger" : "alerte"} className="ml-auto">{c.statut === "a_valider" ? "à valider" : c.statut === "valide" ? "validé" : c.statut === "refuse" ? "refusé" : c.statut}</Badge>
                </div>
                {c.cible && <div className="text-xs text-muted-foreground">Pour : {c.cible}</div>}
                {c.titre && <div className="font-semibold">{c.titre}</div>}
                <p className="whitespace-pre-wrap leading-relaxed text-text-2">{c.texte}</p>
                {c.appel_action && <div className="text-xs"><span className="text-muted-foreground">Appel à l'action : </span>{c.appel_action}</div>}
                {c.statut === "a_valider" && gerer && (
                  <form action={deciderContenuAction} className="flex flex-wrap gap-2 pt-1">
                    <input type="hidden" name="contenu" value={c.id} />
                    <Button size="sm" name="decision" value="valide"><Check /> Valider</Button>
                    <Button size="sm" variant="ghost" name="decision" value="refuse"><X /> Refuser</Button>
                  </form>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
