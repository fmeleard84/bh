import { Bot, Wrench } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const dynamic = "force-dynamic";

const OUTILS: Record<string, string> = {
  lire_site: "Lecture de site", lire_page: "Lecture de page", recherche_web: "Recherche web",
  entreprise_registre: "Registre des entreprises", compter_entreprises: "Comptage SIRENE",
};

/**
 * Catalogue des spécialistes, partagé par toutes les directions : chaque fiche dit ce que
 * l'agent sait faire, avec quels outils réels, sa version, et son travail par entreprise.
 */
export default async function Specialistes() {
  const user = await requireUser();
  const agents = await asUser(user.id, (sql) => sql`
    select a.slug, a.nom, a.specialite, a.categorie, v.version, v.competences, v.outils, v.plafonds, v.publiee_le,
      (select count(*)::int from mkt.missions m where m.contexte->>'agent_slug' = a.slug) as missions,
      (select count(*)::int from mkt.missions m where m.contexte->>'agent_slug' = a.slug and m.statut in ('queued', 'running', 'waiting')) as en_cours,
      (select count(*)::int from mkt.livrables l join mkt.missions m on m.id = l.mission_id where m.contexte->>'agent_slug' = a.slug and l.statut = 'accepte') as acceptes
    from mkt.agents a
    join lateral (select * from mkt.agent_versions where agent_id = a.id and statut = 'publiee' order by string_to_array(version, '.')::int[] desc limit 1) v on true
    where a.statut = 'publie' order by a.categorie, a.nom`);
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Spécialistes</h1>
        <p className="mt-1 text-text-2">Le catalogue commun : chaque directeur y recrute les spécialistes dont il a besoin. Un spécialiste ne garde aucune donnée d'une entreprise à l'autre.</p>
      </header>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {agents.map((a) => (
          <Card key={a.slug} className="flex flex-col">
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="grid size-9 place-items-center rounded-lg bg-primary-soft text-primary"><Bot size={18} /></span>
                  <div><CardTitle>{a.nom}</CardTitle><div className="text-xs text-muted-foreground">{a.categorie} · v{a.version}</div></div>
                </div>
                {a.en_cours > 0 && <Badge variant="primaire">{a.en_cours} en cours</Badge>}
              </div>
              <CardDescription>{a.specialite}</CardDescription>
            </CardHeader>
            <CardContent className="mt-auto space-y-3 text-sm">
              <div className="flex flex-wrap gap-1">{(a.competences as string[]).map((c) => <Badge key={c}>{c}</Badge>)}</div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><Wrench size={12} />{(a.outils as string[]).map((o) => OUTILS[o] ?? o).join(" · ")}</div>
              <div className="grid grid-cols-2 gap-2 border-t border-border pt-3 text-center">
                <div><div className="font-semibold tabular-nums">{a.missions}</div><div className="text-[11px] text-muted-foreground">missions</div></div>
                <div><div className="font-semibold tabular-nums">{a.acceptes}</div><div className="text-[11px] text-muted-foreground">livrables acceptés</div></div>
              </div>
            </CardContent>
          </Card>
        ))}
        {!agents.length && <p className="text-sm text-muted-foreground">Le catalogue se publie au démarrage du worker.</p>}
      </div>
    </div>
  );
}
