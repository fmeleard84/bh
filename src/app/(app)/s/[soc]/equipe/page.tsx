import Link from "next/link";
import { redirect } from "next/navigation";
import { Bot, Crosshair, Users } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EtatVide } from "@/components/ui/etat-vide";
import { StatutMission } from "@/components/mkt/missions";
import { Rafraichir } from "@/components/mkt/rafraichir";
import { creerCibleAction } from "../../../mkt-actions";
import { AVous } from "@/components/mkt/parcours";
import { parcours } from "@/server/mkt/parcours";

export const dynamic = "force-dynamic";

/** L'équipe de la direction : spécialistes recrutés, pour quoi, leurs missions ; la cible de prospection proposée. */
export default async function Equipe({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const [gerer, { agents, propositions, etapes, travailleurs }] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, async (sql) => ({
      agents: await sql`
        select a.slug, a.nom, a.specialite, v.version,
          json_agg(json_build_object('id', m.id, 'titre', m.titre, 'statut', m.statut, 'objet', f.objet, 'justification', f.justification,
                   'livrable', (select l.statut from mkt.livrables l where l.mission_id = m.id order by l.version desc limit 1)) order by m.cree_le) as missions
        from mkt.affectations f join mkt.agent_versions v on v.id = f.agent_version_id join mkt.agents a on a.id = v.agent_id
        left join mkt.missions m on m.affectation_id = f.id
        where f.departement_id = ${d.id} group by a.slug, a.nom, a.specialite, v.version order by min(f.cree_le)`,
      propositions: await sql`select * from mkt.propositions_cibles where departement_id = ${d.id} order by cree_le desc`,
      etapes: await parcours(sql, d.id, soc),
      travailleurs: (await sql`select distinct contexte->>'agent_nom' as nom from mkt.missions where departement_id = ${d.id} and type = 'agent' and statut in ('queued', 'running', 'waiting') and contexte->>'agent_nom' is not null`).map((x) => String(x.nom)),
    })),
  ]);
  const actif = agents.some((a) => (a.missions as { statut: string }[]).some((m) => ["queued", "running", "waiting"].includes(m.statut)));
  return (
    <div className="space-y-6">
      <Rafraichir actif={actif} intervalle={5000} />
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Équipe</h1>
        <p className="mt-1 text-text-2">Les spécialistes que le directeur a recrutés dans le catalogue, et ce qu'il leur a confié.</p>
      </header>

      <AVous etapes={etapes.etapes} actions={etapes.actions} travailleurs={travailleurs} />

      <p className="text-xs text-muted-foreground">
        Les spécialistes travaillent deux à la fois : <b>En attente de son tour</b> démarre dès qu&apos;un autre a fini, <b>Au travail</b> est en cours.
        Un travail <b>Livré</b> a été accepté par le directeur ; <b>Livré avec réserves</b> : le directeur l&apos;a jugé incomplet après une révision, et s&apos;en sert en tenant compte de ses manques (le détail est dans la mission).
        Rien de tout cela ne vous demande d&apos;action : ce qui vous revient s&apos;affiche dans le bandeau ci-dessus.
      </p>

      {propositions.map((p) => {
        const c = p.proposition as { nom: string; description: string; naf: string[]; departements: string[]; effectif_min: string; effectif_max: string; constat_type: string; offre_entree: string };
        return (
          <Card key={p.id} className={p.statut === "proposee" ? "border-warning/50" : ""}>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2"><Crosshair size={16} className="text-primary" /> Cible de prospection proposée : {c.nom}</CardTitle>
                <Badge variant={p.statut === "creee" ? "succes" : p.statut === "proposee" ? "alerte" : "neutre"}>{p.statut === "creee" ? "créée" : p.statut === "proposee" ? "à créer" : "écartée"}</Badge>
              </div>
              <CardDescription>{c.description}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                <div><dt className="text-xs text-muted-foreground">Activités (NAF vérifiés)</dt><dd>{c.naf.join(", ") || "—"}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Zones</dt><dd>{c.departements.join(", ") || "toute la France"}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Effectif</dt><dd>{c.effectif_min || "?"} à {c.effectif_max || "?"} (tranches INSEE)</dd></div>
                <div><dt className="text-xs text-muted-foreground">Entreprises actives (SIRENE, compté par la plateforme)</dt><dd className="font-semibold">{p.volume ?? "—"}</dd></div>
                <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Constat à citer · offre d'entrée</dt><dd>{c.constat_type} · {c.offre_entree}</dd></div>
              </dl>
              {(p.notes as string[]).length > 0 && <p className="text-xs text-muted-foreground">Vérifications : {(p.notes as string[]).join(" ; ")}</p>}
              {p.statut === "proposee" && gerer && (
                <form action={creerCibleAction} className="flex flex-wrap items-center gap-3">
                  <input type="hidden" name="proposition" value={p.id} /><input type="hidden" name="societe" value={soc} />
                  <Button><Crosshair /> Créer cette cible dans la prospection</Button>
                  <span className="text-xs text-muted-foreground">L'équipe prospection la sourcera ; l'envoi reste fermé jusqu'à votre décision.</span>
                </form>
              )}
              {p.ligne_code && <Link className="text-primary hover:underline" href={`/s/${soc}/cibles/${p.ligne_code}`}>Ouvrir la cible dans la prospection →</Link>}
            </CardContent>
          </Card>
        );
      })}

      {agents.length === 0 ? (
        <EtatVide icone={<Users />} titre="Pas encore d'équipe" texte="Le directeur recrute ses spécialistes pour l'audit, puis selon les canaux de la stratégie validée." />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {agents.map((a) => (
            <Card key={a.slug}>
              <CardHeader>
                <div className="flex items-center gap-2.5">
                  <span className="grid size-9 place-items-center rounded-lg bg-primary-soft text-primary"><Bot size={18} /></span>
                  <div><CardTitle>{a.nom}</CardTitle><div className="text-xs text-muted-foreground">v{a.version} · {a.specialite}</div></div>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="divide-y divide-border text-sm">
                  {(a.missions as { id: string; titre: string; statut: string; justification: string | null; livrable: string | null }[]).filter((m) => m.id).map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-2 py-2">
                      <Link href={`/s/${soc}/missions/${m.id}`} className="min-w-0 hover:text-primary">
                        <div className="truncate font-medium">{m.titre}</div>
                        {m.justification && <div className="truncate text-xs text-muted-foreground">{m.justification}</div>}
                      </Link>
                      {m.statut === "succeeded" && m.livrable === "accepte" ? <Badge variant="succes">Livré</Badge>
                        : m.statut === "succeeded" && m.livrable === "renvoye" ? <Badge variant="alerte" title="Jugé incomplet par le directeur après une révision : utilisé en tenant compte de ses manques.">Livré avec réserves</Badge>
                        : <StatutMission statut={m.statut} equipe />}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
