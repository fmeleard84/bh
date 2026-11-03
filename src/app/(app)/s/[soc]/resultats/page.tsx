import { redirect } from "next/navigation";
import { BarChart3, Lightbulb } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { departementParSociete } from "@/server/mkt/departements";
import type { DonneesStrategie } from "@/server/mkt/strategie";
import { mesureDuSite } from "@/server/mkt/umami";
import { entonnoirReel } from "@/server/mkt/leads";
import { peutGerer } from "@/server/mkt/departements";
import { DecisionReallocations, LancerAnalyse } from "@/components/mkt/analyse-actions";
import type { DonneesAnalyse } from "@/server/mkt/analyse";
import { sysSql } from "@/server/db";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Chiffre } from "@/components/ui/chiffre";
import { EtatVide } from "@/components/ui/etat-vide";

export const dynamic = "force-dynamic";

/**
 * Résultats : objectifs de la stratégie validée face au réalisé, en séparant toujours ce qui vient
 * du simulateur de ce qui est réel ; rapports hebdomadaires ; bilans et apprentissages.
 */
export default async function Resultats({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const r = await asUser(user.id, async (sql) => ({
    strategie: (await sql`select version, contenu, calculs from mkt.strategies where departement_id = ${d.id} and statut = 'validee' order by version desc limit 1`)[0],
    reel: (await sql`select coalesce(sum(depense_cents), 0)::int as dep, coalesce(sum(leads), 0)::int as leads from mkt.metriques where departement_id = ${d.id} and not simulation`)[0],
    simule: (await sql`select coalesce(sum(depense_cents), 0)::int as dep, coalesce(sum(leads), 0)::int as leads from mkt.metriques where departement_id = ${d.id} and simulation`)[0],
    qualifies: await sql`select simulation, count(*)::int as n from mkt.leads where departement_id = ${d.id} and qualification = 'qualifie' group by simulation`,
    budget: await sql`select canal, sum(case when type = 'allocation' then montant_cents else 0 end)::int as plafond,
                             sum(case when type = 'consommation' and mois = to_char(now(), 'YYYY-MM') then montant_cents else 0 end)::int as consomme,
                             bool_or(simulation) as simulation
                      from mkt.budget_mouvements where departement_id = ${d.id} group by canal order by canal`,
    rapports: await sql`select periode, chiffres, cree_le from mkt.rapports where departement_id = ${d.id} order by cree_le desc limit 6`,
    editorial: await sql`select titre, url, vues_30j, publie_le, statut, canal from mkt.commandes_editoriales where departement_id = ${d.id} and statut in ('publiee', 'a_relire', 'en_production', 'envoyee') order by publie_le desc nulls last, cree_le desc limit 12`,
    connexionRedaction: (await sql`select mode from mkt.connexions where departement_id = ${d.id} and fournisseur = 'redaction' limit 1`)[0],
    analyse: (await sql`select * from mkt.analyses where departement_id = ${d.id} order by cree_le desc limit 1`)[0],
    analyseEnCours: (await sql`select 1 from mkt.missions where departement_id = ${d.id} and contexte->>'agent_slug' = 'performance-analyst' and statut in ('planned', 'queued', 'running', 'waiting')`).length > 0,
    entonnoir: await entonnoirReel(sql, d.id),
    apprentissages: await sql`select a.*, c.nom from mkt.apprentissages a left join mkt.campagnes c on c.id = a.campagne_id where a.departement_id = ${d.id} order by a.cree_le desc`,
  }));
  const audience = await mesureDuSite(sysSql(), d.id);
  const gerer = await peutGerer(user.id, d.id);
  const reel = r.entonnoir.find((x) => !x.simulation);
  const calc = (r.strategie?.calculs ?? {}) as { demos_necessaires?: number; contacts_necessaires?: number };
  const an = r.analyse?.contenu as (DonneesAnalyse & { resume?: string }) | undefined;
  const VERDICT: Record<string, { l: string; v: "succes" | "alerte" | "danger" | "info" }> = { continuer: { l: "continuer", v: "succes" }, ajuster: { l: "ajuster", v: "alerte" }, arreter: { l: "arrêter", v: "danger" }, tester_davantage: { l: "tester davantage", v: "info" } };
  const s = r.strategie?.contenu as DonneesStrategie | undefined;
  const q = (sim: boolean) => r.qualifies.find((x) => x.simulation === sim)?.n ?? 0;
  const eur = (c: number) => `${(Math.round(c) / 100).toLocaleString("fr-FR")} €`;
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Résultats</h1>
        <p className="mt-1 text-text-2">Le réel et le simulé ne sont jamais additionnés. Aucun retour sur investissement n'est affiché sans chiffre d'affaires mesuré.</p>
      </header>
      {!s ? <EtatVide icone={<BarChart3 />} titre="Pas encore de stratégie validée" texte="Les objectifs viennent de la stratégie validée ; les résultats, des campagnes et de la prospection." /> : (
        <Card>
          <CardHeader><CardTitle>Objectifs de la stratégie v{r.strategie.version}</CardTitle><CardDescription>{s.entonnoir.objectif_clients} clients d'ici le {s.entonnoir.echeance}</CardDescription></CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm"><thead className="text-left text-xs text-muted-foreground"><tr><th className="py-2">Canal</th><th>Indicateur</th><th className="text-right">Objectif / mois</th><th className="text-right">Plafond</th><th className="text-right">Consommé ce mois</th></tr></thead>
              <tbody className="divide-y divide-border">{s.canaux_retenus.map((c) => {
                const b = r.budget.find((x) => x.canal === c.canal);
                return <tr key={c.canal}><td className="py-2 font-medium">{c.canal}</td><td>{c.indicateur}</td><td className="text-right tabular-nums">{c.objectif_mensuel}</td>
                  <td className="text-right tabular-nums">{b ? eur(b.plafond) : "—"}</td><td className="text-right tabular-nums">{b ? eur(b.consomme) : "—"} {b?.simulation && b.consomme > 0 && <Badge variant="simulation" className="ml-1">Simulation</Badge>}</td></tr>;
              })}</tbody></table>
          </CardContent>
        </Card>
      )}
      {s && (
        <Card>
          <CardHeader><CardTitle>Entonnoir : objectif et réel</CardTitle>
            <CardDescription>Ce que la stratégie prévoit pour atteindre l'objectif, face aux leads réels que vous faites avancer dans l'onglet Leads.</CardDescription></CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Chiffre libelle="Contacts nécessaires" valeur={calc.contacts_necessaires ?? null} precision={reel ? `${reel.contactes} contactés` : "aucun lead réel"} />
            <Chiffre libelle="Démos nécessaires" valeur={calc.demos_necessaires ?? null} precision={reel ? `${reel.demos} démos réalisées` : undefined} />
            <Chiffre libelle="Rendez-vous" valeur={reel?.rendez_vous ?? 0} />
            <Chiffre libelle="Clients" valeur={reel?.clients ?? 0} precision={`objectif ${s.entonnoir.objectif_clients}`} />
          </CardContent>
        </Card>
      )}
      {s && (
        <Card className={r.analyse?.statut === "proposee" ? "border-warning/50" : ""}>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><CardTitle>Analyse de performance</CardTitle>
                <CardDescription>Chaque mois, l'Analyste de performance confronte les objectifs au réalisé et propose des ajustements. Les chiffres viennent de la plateforme, jamais du modèle.</CardDescription></div>
              {gerer && <LancerAnalyse departementId={d.id} enCours={r.analyseEnCours} />}
            </div>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {!an ? <p className="text-muted-foreground">{r.analyseEnCours ? "L'analyse est en cours : elle arrive dans quelques minutes." : "Pas encore d'analyse : la première arrive un mois après la validation de la stratégie, ou maintenant si vous la lancez."}</p> : (<>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">Analyse du {new Date(r.analyse.cree_le).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}</div>
              {an.resume && <p className="text-text-2">{an.resume}</p>}
              <div className="space-y-2">{an.verdicts.map((v) => (
                <div key={v.canal} className="rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{v.canal}</span><Badge variant={VERDICT[v.verdict]?.v ?? "info"}>{VERDICT[v.verdict]?.l ?? v.verdict}</Badge></div>
                  <div className="mt-1 text-text-2">{v.realise}</div><div className="text-xs text-muted-foreground">{v.raison}</div>
                </div>
              ))}</div>
              {an.reallocations.length > 0 && (
                <div className="space-y-2 rounded-md border border-warning/50 bg-warning-soft/30 p-3">
                  <div className="font-medium">Réallocations proposées {r.analyse.statut === "appliquee" ? "(appliquées)" : r.analyse.statut === "refusee" ? "(refusées)" : "— à décider"}</div>
                  <ul className="space-y-1">{an.reallocations.map((x, i) => <li key={i}><span className="font-medium">{x.montant_mensuel_eur} €/mois</span> de « {x.de} » vers « {x.vers} » : <span className="text-text-2">{x.raison}</span></li>)}</ul>
                  {gerer && r.analyse.statut === "proposee" && <DecisionReallocations analyseId={r.analyse.id} />}
                  {r.analyse.statut === "proposee" && <p className="text-xs text-muted-foreground">Appliquer crée une nouvelle version de la stratégie (budgets seuls) ; les plafonds des canaux suivent.</p>}
                </div>
              )}
              <div className="grid gap-3 md:grid-cols-2">
                {an.tests.length > 0 && <div><div className="text-xs text-muted-foreground">Tests à lancer</div><ul className="list-disc pl-4 text-text-2">{an.tests.map((t, i) => <li key={i}>{t.test} <span className="text-muted-foreground">(succès si : {t.critere})</span></li>)}</ul></div>}
                {an.priorites.length > 0 && <div><div className="text-xs text-muted-foreground">Priorités du mois</div><ul className="list-disc pl-4 text-text-2">{an.priorites.map((t, i) => <li key={i}>{t}</li>)}</ul></div>}
              </div>
            </>)}
          </CardContent>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Card><CardHeader><CardTitle>Réel</CardTitle><CardDescription>Plateformes connectées en mode réel</CardDescription></CardHeader>
          <CardContent className="grid grid-cols-3 gap-3"><Chiffre libelle="Dépense" valeur={eur(r.reel.dep)} /><Chiffre libelle="Leads" valeur={r.reel.leads} /><Chiffre libelle="Qualifiés" valeur={q(false)} /></CardContent></Card>
        {(r.simule.dep > 0 || r.simule.leads > 0) ? (
        <Card className="border-dashed border-violet/50"><CardHeader><CardTitle className="flex items-center gap-2">Simulé <Badge variant="simulation">Simulation</Badge></CardTitle><CardDescription>Régies simulées (LinkedIn, Google, ChatGPT) : valident le fonctionnement, pas le marché</CardDescription></CardHeader>
          <CardContent className="grid grid-cols-3 gap-3"><Chiffre libelle="Dépense" valeur={eur(r.simule.dep)} /><Chiffre libelle="Leads" valeur={r.simule.leads} /><Chiffre libelle="Qualifiés" valeur={q(true)} /></CardContent></Card>
        ) : (
        <Card className="border-dashed"><CardHeader><CardTitle>Simulé</CardTitle><CardDescription>Aucune campagne simulée n'a encore tourné.</CardDescription></CardHeader></Card>
        )}
      </div>
      <Card>
        <CardHeader><CardTitle>Audience du site</CardTitle>
          <CardDescription>{audience ? `${audience.domaine}, ${audience.jours} derniers jours — mesure réelle sans cookies (Umami)` : "Mesure d'audience non connectée : aucun chiffre affiché."}</CardDescription></CardHeader>
        {audience && (
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Chiffre libelle="Pages vues" valeur={audience.pages_vues} /><Chiffre libelle="Visiteurs" valeur={audience.visiteurs} />
              <Chiffre libelle="Visites" valeur={audience.visites} /><Chiffre libelle="Rebond" valeur={audience.rebond_pct !== null ? `${audience.rebond_pct} %` : null} />
            </div>
            <div className="grid gap-4 text-sm md:grid-cols-2">
              <div><div className="mb-1 text-xs text-muted-foreground">Pages les plus vues</div>
                <ul className="space-y-1">{audience.pages.slice(0, 8).map((p) => <li key={p.url} className="flex justify-between gap-3"><span className="truncate">{p.url}</span><span className="tabular-nums text-text-2">{p.vues}</span></li>)}</ul></div>
              <div><div className="mb-1 text-xs text-muted-foreground">Sources</div>
                {audience.sources.length === 0 ? <p className="text-text-2">Accès direct uniquement : aucun site référent sur la période.</p>
                  : <ul className="space-y-1">{audience.sources.slice(0, 8).map((p) => <li key={p.source} className="flex justify-between gap-3"><span className="truncate">{p.source}</span><span className="tabular-nums text-text-2">{p.visites}</span></li>)}</ul>}</div>
            </div>
          </CardContent>
        )}
      </Card>
      {r.editorial.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2">Éditorial {r.connexionRedaction?.mode === "simulation" && <Badge variant="simulation">Rédaction simulée</Badge>}</CardTitle>
            <CardDescription>{r.editorial.filter((x) => x.statut === "publiee").length} sujet(s) commandé(s) publié(s). Les vues ne sont affichées que lorsqu'elles sont mesurées article par article.</CardDescription></CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm"><thead className="text-left text-xs text-muted-foreground"><tr><th className="py-2">Sujet</th><th>Canal</th><th>État</th><th className="text-right">Vues 30 j</th></tr></thead>
              <tbody className="divide-y divide-border">{r.editorial.map((x, i) => (
                <tr key={i}><td className="py-2">{x.url ? <a href={x.url} target="_blank" rel="noreferrer" className="text-primary underline">{x.titre}</a> : x.titre}</td><td className="text-text-2">{x.canal}</td>
                  <td>{x.statut === "publiee" ? `publié le ${new Date(x.publie_le).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}` : x.statut === "a_relire" ? "à relire" : "en production"}</td>
                  <td className="text-right tabular-nums">{x.statut === "publiee" ? (x.vues_30j ?? "non mesuré") : "—"}</td></tr>
              ))}</tbody></table>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Lightbulb size={16} className="text-primary" /> Bilans et apprentissages</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          {r.apprentissages.length === 0 && <p className="text-muted-foreground">Le directeur fait le bilan de chaque campagne terminée.</p>}
          {r.apprentissages.map((a) => {
            const b = a.bilan as Record<string, string[]>;
            const titre = a.nom ?? (b.source === ("analyse" as unknown as string[]) ? "Analyse de performance" : "Campagne");
            return (
              <div key={a.id} className="space-y-2 rounded-md border border-border p-4">
                <div className="flex items-center gap-2 font-medium">{titre} {a.issu_de_simulation && <Badge variant="simulation">Simulation</Badge>}</div>
                <div className="grid gap-3 md:grid-cols-2">
                  {[["Ce qui a fonctionné", "ce_qui_a_fonctionne"], ["Ce qui n'a pas fonctionné", "ce_qui_na_pas_fonctionne"], ["Incertain", "incertain"], ["Recommandations", "recommandations"]].map(([t, k]) => (
                    <div key={k}><div className="text-xs text-muted-foreground">{t}</div><ul className="list-disc pl-4 text-text-2">{(b[k] ?? []).map((x, i) => <li key={i}>{x}</li>)}</ul></div>
                  ))}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
      {r.rapports.length > 0 && (
        <Card><CardHeader><CardTitle>Rapports hebdomadaires</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">{r.rapports.map((x) => {
            const c = x.chiffres as Record<string, number>;
            return <div key={x.periode} className="flex flex-wrap gap-x-4 border-b border-border pb-2"><span className="font-medium">{new Date(x.cree_le).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}</span>
              <span>{c.missions_terminees} missions</span><span>{c.leads} leads ({c.leads_qualifies} qualifiés)</span><span>{c.depense_simulee_eur} € {c.leads_simules ? "simulés" : ""}</span></div>;
          })}</CardContent></Card>
      )}
    </div>
  );
}
