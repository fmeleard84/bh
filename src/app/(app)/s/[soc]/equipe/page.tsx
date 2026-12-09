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
import { Bandeau, EnTete, Section, Tuiles } from "@/components/mkt/ecran";
import { parcours } from "@/server/mkt/parcours";

export const dynamic = "force-dynamic";

/** L'équipe de la direction : spécialistes recrutés, pour quoi, leurs missions ; la cible de prospection proposée. */
export default async function Equipe({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const [gerer, { agents, propositions, missions, etapes }] = await Promise.all([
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
      missions: await sql`select m.id, m.titre, m.statut, m.cree_le, m.contexte->>'agent_slug' as slug, m.contexte->>'agent_nom' as agent, m.contexte->'canaux' as canaux,
                            (select l.statut from mkt.livrables l where l.mission_id = m.id order by l.version desc limit 1) as livrable
                          from mkt.missions m where m.departement_id = ${d.id} and m.type = 'agent' order by m.cree_le`,
      etapes: await parcours(sql, d.id, soc),
    })),
  ]);
  type M = { id: string; titre: string; statut: string; slug: string; agent: string; canaux: string[] | null; livrable: string | null };
  const ms = missions as unknown as M[];
  const actifs = ms.filter((m) => ["queued", "running", "waiting"].includes(m.statut));
  const actif = actifs.length > 0;
  const livres = ms.filter((m) => m.statut === "succeeded" && m.livrable === "accepte").length;
  const reserves = ms.filter((m) => m.statut === "succeeded" && m.livrable === "renvoye").length;
  const arretes = ms.filter((m) => ["blocked", "failed"].includes(m.statut)).length;
  const aCreer = propositions.filter((p) => p.statut === "proposee");
  const AUDIT = ["business-analyst", "market-researcher", "competitor-analyst"];
  // Les missions rangées par maillon : découverte, stratégie, chaque canal de la mise en œuvre, pilotage. La plus récente par spécialiste et par canal.
  const groupes: { titre: string; description: string; liste: M[] }[] = [];
  const garder = (l: M[]) => { const vu = new Map<string, M>(); for (const m of l) vu.set(`${m.slug}|${m.titre}`, m); return [...vu.values()]; };
  groupes.push({ titre: "Découverte", description: "L'audit : offre, marché, concurrence.", liste: garder(ms.filter((m) => AUDIT.includes(m.slug))) });
  groupes.push({ titre: "Stratégie", description: "Le stratège et les mesures qu'il a demandées.", liste: garder(ms.filter((m) => m.slug === "marketing-strategist")) });
  const canaux = [...new Set(ms.flatMap((m) => m.canaux ?? []))];
  for (const c of canaux) groupes.push({ titre: `Canal « ${c} »`, description: "Mise en œuvre : plans des spécialistes de ce canal.", liste: garder(ms.filter((m) => (m.canaux ?? []).includes(c))) });
  const classees = new Set(groupes.flatMap((g) => g.liste.map((m) => m.id)));
  const autres = garder(ms.filter((m) => !classees.has(m.id) && !AUDIT.includes(m.slug) && m.slug !== "marketing-strategist" && !(m.canaux ?? []).length));
  if (autres.length) groupes.push({ titre: "Pilotage et demandes ponctuelles", description: "Analyses de performance, études demandées par le directeur.", liste: autres });
  const CIBLES = propositions.length > 0 && (
<Section n={aCreer.length ? 1 : undefined} titre="Cibles de prospection" description="Proposées par le spécialiste de la prospection directe, comptées dans le registre SIRENE.">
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

      </Section>
  );
  let n = aCreer.length ? 1 : 0;
  return (
    <div className="space-y-6">
      <Rafraichir actif={actif} intervalle={5000} />
      <EnTete titre="Équipe" phases={etapes.phases} sousTitre="Les spécialistes que le directeur a recrutés, rangés par maillon : découverte, stratégie, puis chaque canal. Leur travail est relu par le directeur avant de vous arriver." />
      {aCreer.length ? <Bandeau ton="a_vous" titre={`À vous : ${aCreer.length > 1 ? `${aCreer.length} cibles de prospection` : "une cible de prospection"} à créer`} texte="Le spécialiste de la prospection propose une cible comptée dans le registre des entreprises. La créer lance la recherche des comptes ; aucun envoi sans votre accord." />
        : actif ? <Bandeau ton="en_cours" titre={`${actifs.length} spécialiste${actifs.length > 1 ? "s" : ""} au travail`} texte={actifs.map((m) => `${m.agent} : ${m.titre}`).join(" · ")} />
        : arretes ? <Bandeau ton="danger" titre={`${arretes} travail${arretes > 1 ? "x" : ""} arrêté${arretes > 1 ? "s" : ""} avant la fin`} texte="Rien ne se relance seul : dites au directeur s'il faut le refaire." action={{ libelle: "En parler", lien: `/s/${soc}/direction` }} />
        : <Bandeau ton="succes" titre="Rien ne vous attend ici" texte="L'équipe a livré ses plans ; ce qu'ils produisent est à valider dans Contenus et Campagnes." />}
      <Tuiles items={[
        { titre: "Spécialistes", valeur: String(new Set(ms.map((m) => m.slug)).size), detail: `${ms.length} missions confiées` },
        { titre: "Au travail", valeur: String(actifs.length), detail: "deux à la fois au plus" },
        { titre: "Livrés", valeur: String(livres), ton: "succes", detail: "acceptés par le directeur" },
        { titre: "Avec réserves", valeur: String(reserves), ton: reserves ? "alerte" : undefined, detail: "incomplets, utilisés avec prudence" },
      ]} />

      {aCreer.length > 0 && CIBLES}

      {ms.length === 0 ? (
        <EtatVide icone={<Users />} titre="Pas encore d'équipe" texte="Le directeur recrute ses spécialistes pour l'audit, puis selon les canaux de la stratégie validée." />
      ) : groupes.filter((g) => g.liste.length).map((g) => (
        <Section key={g.titre} n={++n} titre={g.titre} description={g.description}>
          <ul className="divide-y divide-border">
            {g.liste.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 py-2">
                <Link href={`/s/${soc}/missions/${m.id}`} className="flex min-w-0 items-center gap-2.5 hover:text-primary">
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary-soft text-primary"><Bot size={14} /></span>
                  <span className="min-w-0"><span className="block truncate font-medium">{m.titre}</span><span className="block truncate text-xs text-muted-foreground">{m.agent}</span></span>
                </Link>
                {m.statut === "succeeded" && m.livrable === "accepte" ? <Badge variant="succes">Livré</Badge>
                  : m.statut === "succeeded" && m.livrable === "renvoye" ? <Badge variant="alerte" title="Jugé incomplet par le directeur après une révision : utilisé en tenant compte de ses manques.">Livré avec réserves</Badge>
                  : <StatutMission statut={m.statut} equipe />}
              </li>
            ))}
          </ul>
        </Section>
      ))}
      {!aCreer.length && CIBLES}
    </div>
  );
}
