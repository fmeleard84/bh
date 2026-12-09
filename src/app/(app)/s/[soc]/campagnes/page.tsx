import { redirect } from "next/navigation";
import { Megaphone } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { enPreparation } from "@/server/mkt/parcours";
import { sansReferencesInternes } from "@/server/mkt/controles";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Chiffre } from "@/components/ui/chiffre";
import { EtatVide } from "@/components/ui/etat-vide";
import { DecisionCampagne } from "@/components/mkt/decision-campagne";
import { Rafraichir } from "@/components/mkt/rafraichir";
import { CompteRegie, type ConnexionVue } from "@/components/mkt/compte-regie";
import { PlafondsPub, type LignePlafond } from "@/components/mkt/plafonds-pub";
import { EntreeLeads, type EtatEntree } from "@/components/mkt/entree-leads";
import { headers } from "next/headers";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tiroir, TiroirContenu, TiroirDeclencheur } from "@/components/ui/tiroir";
import { Bandeau, EnTete, Tuiles } from "@/components/mkt/ecran";
import { parcours } from "@/server/mkt/parcours";
import { depenseMois, engageMois, NOM_PORTEE, plafonds, PORTEES } from "@/server/mkt/plafonds-pub";
import { connexionLive, regieConfiguree, type EtatConnexion } from "@/server/mkt/connexions-regies";

export const dynamic = "force-dynamic";

const STATUT: Record<string, { l: string; v: "alerte" | "succes" | "danger" | "info" | "neutre" | "primaire" }> = {
  proposee: { l: "dépense à approuver", v: "alerte" }, approuvee: { l: "approuvée, lancement en cours", v: "info" }, refusee: { l: "refusée", v: "danger" },
  brouillon: { l: "brouillon sur la régie", v: "info" }, active: { l: "active", v: "primaire" }, en_pause: { l: "arrêtée", v: "neutre" },
  terminee: { l: "terminée", v: "succes" }, erreur: { l: "erreur", v: "danger" },
};
type Jour = { jour: number; impressions: number; clics: number; depense: number; leads: number };
type Action = { capacite: string; statut: string };
const AUDIENCE: Record<string, string> = { linkedin_ads: "membres (audience estimée)", google_ads: "recherches par mois (estimation)", chatgpt_ads: "conversations par mois (estimation)" };
const REGIE: Record<string, string> = { linkedin_ads: "LinkedIn Ads", google_ads: "Google Ads", chatgpt_ads: "Publicité ChatGPT" };
const LIBELLE: Record<string, string> = { mots_cles: "mots-clés", mots_cles_negatifs: "mots-clés négatifs", sujets: "sujets de conversation", seniorites: "séniorités", cible_qualification: "lead qualifié si" };
/** Valeur de ciblage lisible, quelle que soit la régie. */
function lisible(v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === "object" && "texte" in x ? `${(x as { texte: string }).texte} [${(x as { correspondance?: string }).correspondance ?? ""}]` : String(x))).join(", ") || "—";
  if (v && typeof v === "object") return Object.entries(v).filter(([, x]) => Array.isArray(x) && x.length).map(([k, x]) => `${k} : ${(x as string[]).join(", ")}`).join(" · ") || "—";
  return String(v ?? "—");
}
const eur = (c: number) => `${(Math.round(c) / 100).toLocaleString("fr-FR")} €`;

/** Campagnes : propositions à approuver (dépense à périmètre), puis suivi jour par jour. */
export default async function Campagnes({ params, searchParams }: { params: Promise<{ soc: string }>; searchParams: Promise<{ regie?: string }> }) {
  const { soc } = await params;
  const { regie: messageRegie } = await searchParams;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const prepa = await asUser(user.id, (sql) => enPreparation(sql, d.id, ["linkedin-ads-expert", "google-ads-expert", "chatgpt-ads-expert"]));
  const [gerer, campagnes] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, async (sql) => {
      const cs = await sql`select c.*, a.perimetre, a.statut as approbation, cx.libelle as compte, cx.compte_externe from mkt.campagnes c
                           left join mkt.approbations a on a.id = c.approbation_id left join mkt.connexions cx on cx.id = c.connexion_id
                           where c.departement_id = ${d.id}
                           order by case c.statut when 'proposee' then 0 when 'active' then 1 when 'approuvee' then 1 when 'brouillon' then 1 else 2 end, c.cree_le desc`;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return Promise.all(cs.map(async (c: any) => ({
        ...c,
        jours: (await sql`select jour, impressions, clics, depense_cents::int as depense, leads from mkt.metriques where campagne_id = ${c.id} order by jour`) as unknown as { jour: number; impressions: number; clics: number; depense: number; leads: number }[],
        actions: (await sql`select capacite, statut, cree_le from mkt.actions_externes where campagne_id = ${c.id} order by cree_le`) as unknown as { capacite: string; statut: string }[],
        site: (await sql`select (select count(*)::int from mkt.leads where campagne_id = ${c.id} and origine is not null and not simulation) as leads,
                                (select count(*)::int from mkt.leads where campagne_id = ${c.id} and origine is not null and not simulation and etape in ('rendez_vous', 'demo', 'client')) as rdv,
                                (select count(*)::int from mkt.leads_evenements where campagne_id = ${c.id} and type = 'interet' and not essai) as interets`)[0] as { leads: number; rdv: number; interets: number },
        qualifies: (await sql`select count(*)::int as n from mkt.leads where campagne_id = ${c.id} and qualification = 'qualifie'`)[0].n,
      })));
    }),
  ]);
  const [cxLi, cxGo, cxGpt] = await asUser(user.id, (sql) => Promise.all([connexionLive(sql, d.id, "linkedin_ads"), connexionLive(sql, d.id, "google_ads"), connexionLive(sql, d.id, "chatgpt_ads")]));
  const vue = (cx: EtatConnexion | null): ConnexionVue | null => cx ? {
    statut: cx.statut, libelle: cx.libelle, devise: cx.devise, page_arrivee: cx.page_arrivee, erreur: cx.derniere_erreur,
    renouvellement: cx.renouvellement_expire_le ? new Date(cx.renouvellement_expire_le).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }) : null,
    comptes: cx.comptes_disponibles.map((x) => ({ id: x.id, nom: x.nom, devise: x.devise, statut: x.statut, organisation: x.organisation, page: x.page ?? null })),
    essai: cx.dernier_essai ?? null,
  } : null;
  const lignesPlafonds: LignePlafond[] = await asUser(user.id, async (sql) => {
    const ps = new Map((await plafonds(sql, d.id)).map((p) => [p.regie, p]));
    return Promise.all(PORTEES.map(async (r) => {
      const p = ps.get(r);
      return { regie: r, nom: r === "toutes" ? "Toute la société" : NOM_PORTEE[r], maximum: p ? p.maximum_cents / 100 : null, courant: p ? p.courant_cents / 100 : null,
        depense: (await depenseMois(sql, d.id, r)) / 100, engage: (await engageMois(sql, d.id, r)) / 100,
        regle_par: p ? ({ utilisateur: "vous", directeur: "le directeur", agent: "l'expert de campagne" } as Record<string, string>)[p.regle_par_type] : null,
        motif: p?.motif ?? null, chez_regie: Boolean(p?.applique_regie) };
    }));
  });
  const h = await headers();
  const base = `${(h.get("x-forwarded-proto") ?? "https").split(",")[0].trim()}://${(h.get("x-forwarded-host") ?? h.get("host") ?? "bh.vaya.rip").split(",")[0].trim()}`;
  const etatEntree: EtatEntree = await asUser(user.id, async (sql) => {
    const [e] = await sql`select receptions, derniere_reception_le from mkt.entrees_leads where departement_id = ${d.id}`;
    const [n] = await sql`select count(*)::int as n from mkt.leads where departement_id = ${d.id} and not simulation and source like 'site%'`;
    return { configuree: Boolean(e), receptions: e?.receptions ?? 0, derniere: e?.derniere_reception_le ? new Date(e.derniere_reception_le).toLocaleString("fr-FR", { timeZone: "Europe/Paris" }) : null,
      leads_site: n.n, adresse: `${base}/api/mkt/entree/${soc}`, script: `${base}/origine.js` };
  });
  const reelPret: Record<string, boolean> = { linkedin_ads: cxLi?.statut === "active", google_ads: cxGo?.statut === "active", chatgpt_ads: cxGpt?.statut === "active" };
  // Le message de retour (connexion) concerne la régie dont la connexion vient de changer : la plus récente.
  const dernier = [cxLi, cxGo, cxGpt].filter(Boolean).sort((a, b) => new Date(b!.maj_le).getTime() - new Date(a!.maj_le).getTime())[0]?.fournisseur ?? "linkedin_ads";
  const actif = prepa.length > 0 || campagnes.some((c) => ["approuvee", "brouillon", "active"].includes(c.statut));
  const etapes = await asUser(user.id, (sql) => parcours(sql, d.id, soc));
  const aApprouver = campagnes.filter((c) => c.statut === "proposee");
  const actives = campagnes.filter((c) => ["approuvee", "brouillon", "active"].includes(c.statut));
  const toutes = lignesPlafonds.find((l) => l.regie === "toutes");
  const leadsCampagnes = campagnes.reduce((a, c) => a + (c.site as { leads: number }).leads + (c.jours as Jour[]).reduce((x, j) => x + j.leads, 0), 0);
  const comptes = [["LinkedIn Ads", cxLi], ["Google Ads", cxGo], ["ChatGPT Ads", cxGpt]] as const;
  const reglages = gerer && (
    <Tiroir>
      <TiroirDeclencheur asChild>
        <Button variant="outline"><Settings2 /> Comptes et plafonds</Button>
      </TiroirDeclencheur>
      <TiroirContenu titre="Comptes publicitaires et plafonds" description="Les comptes où les campagnes sont créées, les plafonds de dépense du mois, et le branchement du site pour recevoir les leads." className="max-w-3xl">
        <div className="space-y-6">
          <div className="grid gap-4">
            <CompteRegie fournisseur="linkedin_ads" soc={soc} departement={d.id} configure={regieConfiguree("linkedin_ads")} connexion={vue(cxLi)} message={dernier === "linkedin_ads" ? messageRegie : undefined} />
            <CompteRegie fournisseur="google_ads" soc={soc} departement={d.id} configure={regieConfiguree("google_ads")} connexion={vue(cxGo)} message={dernier === "google_ads" ? messageRegie : undefined} />
            <CompteRegie fournisseur="chatgpt_ads" soc={soc} departement={d.id} configure connexion={vue(cxGpt)} />
          </div>
          <PlafondsPub departement={d.id} lignes={lignesPlafonds} />
          <EntreeLeads departement={d.id} etat={etatEntree} />
        </div>
      </TiroirContenu>
    </Tiroir>
  );
  return (
    <div className="space-y-6">
      <Rafraichir actif={actif} intervalle={5000} />
      <EnTete titre="Campagnes" phases={etapes.phases} droite={reglages || undefined}
        sousTitre="Les campagnes publicitaires proposées par les experts des régies, selon la stratégie. Aucune dépense sans votre approbation, campagne par campagne ; les règles d'arrêt s'appliquent seules." />
      {aApprouver.length ? <Bandeau ton="a_vous" titre={`À vous : ${aApprouver.length > 1 ? `${aApprouver.length} campagnes` : "une campagne"} à approuver`} texte={`Dépense maximale : ${aApprouver.map((c) => `${eur(Number(c.budget_quotidien_cents) * c.duree_jours)} (${REGIE[c.plateforme] ?? c.plateforme})`).join(", ")}. Lisez la proposition ci-dessous, puis approuvez ou refusez.`} />
        : prepa.length ? <Bandeau ton="en_cours" titre="Campagne en préparation" texte={`${prepa.map((x) => `${x.nom} (${x.etat})`).join(", ")} : elle apparaîtra ici avec son ciblage, ses textes et son budget.`} />
        : actives.length ? <Bandeau ton="en_cours" titre={`${actives.length} campagne${actives.length > 1 ? "s" : ""} en cours`} texte="Les règles d'arrêt (coût par lead, dépense, taux de clic) s'appliquent seules ; vous pouvez arrêter à tout moment." />
        : campagnes.length ? <Bandeau ton="neutre" titre="Aucune campagne en cours" texte={campagnes.some((c) => c.statut === "refusee") ? "La dernière proposition a été refusée. Demandez au directeur une nouvelle proposition si le canal reste dans la stratégie." : "Les campagnes passées sont listées ci-dessous."} action={campagnes.some((c) => c.statut === "refusee") ? { libelle: "En parler au directeur", lien: `/s/${soc}/direction` } : undefined} />
        : <Bandeau ton="neutre" titre="Pas de campagne" texte="La stratégie validée ne retient pas de régie publicitaire pour l'instant : rien à faire ici." />}
      <Tuiles items={[
        { titre: "À approuver", valeur: String(aApprouver.length), ton: aApprouver.length ? "alerte" : undefined, detail: "campagnes proposées" },
        { titre: "En cours", valeur: String(actives.length), detail: "approuvées, en brouillon ou actives" },
        { titre: "Dépensé ce mois", valeur: `${(toutes?.depense ?? 0).toLocaleString("fr-FR")} €`, detail: toutes?.maximum != null ? `plafond ${toutes.maximum.toLocaleString("fr-FR")} € pour la société` : "aucun plafond fixé" },
        { titre: "Leads des campagnes", valeur: String(leadsCampagnes), detail: "réels et simulés séparés plus bas" },
      ]} />
      {gerer && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Comptes :</span>
          {comptes.map(([nom, cx]) => <span key={nom} className={`rounded-full border px-2 py-0.5 ${cx?.statut === "active" ? "border-success/40 text-success" : "border-border"}`}>{nom} · {cx?.statut === "active" ? "connecté" : cx ? cx.statut : "non connecté"}</span>)}
        </div>
      )}
      {campagnes.length === 0 && (prepa.length
        ? <EtatVide icone={<Megaphone />} titre="Campagne en préparation" texte={`${prepa.map((x) => `${x.nom} (${x.etat})`).join(", ")} prépare sa proposition. Elle apparaîtra ici avec son ciblage, ses textes et son budget : vous n'aurez qu'à approuver ou refuser la dépense. Rien ne sera dépensé sans votre accord.`} />
        : <EtatVide icone={<Megaphone />} titre="Pas de campagne" texte="La stratégie validée ne retient pas de régie publicitaire pour l'instant : rien à faire ici." />)}
      {campagnes.map((c) => {
        const st = STATUT[c.statut] ?? { l: c.statut, v: "neutre" as const };
        const jours = c.jours as Jour[];
        const site = c.site as { leads: number; rdv: number; interets: number };
        const t0 = jours.reduce((a, j) => ({ imp: a.imp + j.impressions, cl: a.cl + j.clics, dep: a.dep + j.depense, le: a.le + j.leads }), { imp: 0, cl: 0, dep: 0, le: 0 });
        const t = { ...t0, le: t0.le + site.leads };
        const cab = c.cablage as { ok: boolean; detail: string } | null;
        const total = Number(c.budget_quotidien_cents) * c.duree_jours;
        const cib = c.ciblage as Record<string, unknown>;
        const regles = c.regles_arret as { cout_par_lead_max_eur: number; depense_max_eur: number; ctr_min_pct: number };
        return (
          <Card key={c.id} className={c.statut === "proposee" ? "border-warning/50 shadow-[0_0_30px_var(--c-warning-soft)]" : ""}>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>{c.nom}</CardTitle><Badge variant="info">{REGIE[c.plateforme] ?? c.plateforme}</Badge><Badge variant={st.v}>{st.l}</Badge>
                {c.simulation ? <Badge variant="simulation">Simulation</Badge> : <Badge variant="succes">Réel</Badge>}
              </div>
              <CardDescription>
                {sansReferencesInternes(String(c.objectif ?? ""))} · {eur(Number(c.budget_quotidien_cents))}/jour × {c.duree_jours} jours = {eur(total)} · {c.audience_estimee?.toLocaleString("fr-FR")} {AUDIENCE[c.plateforme] ?? "membres (audience estimée)"} · {c.compte}
                {c.motif_statut ? ` · ${c.motif_statut}` : ""}
                {c.estimation && (
                  <span className="mt-1 block text-xs">
                    Estimation mesurée : {c.estimation.recherches_mois != null ? `${Number(c.estimation.recherches_mois).toLocaleString("fr-FR")} recherches/mois` : c.estimation.audience ? `${Number(c.estimation.audience).toLocaleString("fr-FR")} membres` : ""}
                    {(c.estimation.cpc_moyen_eur ?? c.estimation.cpc_eur) ? ` · clic ≈ ${Number(c.estimation.cpc_moyen_eur ?? c.estimation.cpc_eur).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €` : ""}
                    {c.estimation.clics_mois != null ? ` · ${c.estimation.clics_mois} clics et ${c.estimation.leads_mois} leads attendus par mois` : ""}
                  </span>
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {gerer && ["proposee", "active"].includes(c.statut) && <DecisionCampagne campagneId={c.id} statut={c.statut} total={eur(total)} reel={!c.simulation}
                regie={c.plateforme} basculable={c.simulation && Boolean(reelPret[c.plateforme])} />}
              <details className="group rounded-md border border-border px-3 py-2">
              <summary className="cursor-pointer list-none text-xs text-muted-foreground hover:text-foreground">Ciblage, textes, visuels, règles d'arrêt et détail technique · voir</summary>
              <div className="mt-3 space-y-4">
              {!c.simulation && c.id_externe && c.compte_externe && (
                <p className="text-xs text-muted-foreground">{c.plateforme === "chatgpt_ads"
                  ? <>Sur ChatGPT Ads : campagne {c.id_externe} (Ads Manager)</>
                  : c.plateforme === "google_ads"
                  ? <>Sur Google Ads : <a className="underline" target="_blank" rel="noreferrer" href={`https://ads.google.com/aw/campaigns?campaignId=${String(c.id_externe).split("/").pop()}&__c=${c.compte_externe}`}>campagne {String(c.id_externe).split("/").pop()}</a></>
                  : <>Sur LinkedIn : <a className="underline" target="_blank" rel="noreferrer" href={`https://www.linkedin.com/campaignmanager/accounts/${c.compte_externe}/campaigns/${c.id_externe}/details`}>campagne {c.id_externe} dans Campaign Manager</a></>}
                  {c.debut_le ? ` · du ${new Date(c.debut_le).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })} au ${new Date(c.fin_le).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}` : ""}
                  {c.derniere_lecture_le ? ` · chiffres lus le ${new Date(c.derniere_lecture_le).toLocaleString("fr-FR", { timeZone: "Europe/Paris" })}` : ""}</p>
              )}
              {!c.simulation && cab && <p className={`text-xs ${cab.ok ? "text-muted-foreground" : "text-danger"}`}>Page d&apos;arrivée : {cab.detail}</p>}
              {!c.simulation && c.ciblage_regie && (
                <p className="text-xs text-muted-foreground">Ciblage traduit chez {REGIE[c.plateforme] ?? "la régie"} : {Object.entries((c.ciblage_regie as { libelles: Record<string, string[]> }).libelles).map(([k, v]) => `${LIBELLE[k] ?? k} : ${v.join(", ")}`).join(" · ")}</p>
              )}
              <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                {Object.entries(cib).map(([k, v]) => <div key={k}><span className="text-xs text-muted-foreground">{LIBELLE[k] ?? k} : </span>{lisible(v)}</div>)}
                <div className="sm:col-span-2"><span className="text-xs text-muted-foreground">Règles d'arrêt : </span>coût par lead ≤ {regles.cout_par_lead_max_eur} €, dépense ≤ {regles.depense_max_eur} €, taux de clic ≥ {regles.ctr_min_pct} %</div>
              </div>
              {c.plateforme === "linkedin_ads" && (
                <div className="space-y-2">
                  <div className="text-xs text-muted-foreground">Visuels à la charte (Rédaction) : {c.visuels_statut === "prets" ? "prêts" : c.visuels_statut === "erreur" ? "non produits" : c.visuels_statut === "commandes" ? "en préparation…" : "commandés à la proposition"}</div>
                  {c.visuels_statut === "prets" && (
                    <div className="flex flex-wrap gap-3">
                      {(c.visuels as { format: string; images: { url: string }[] }[]).flatMap((v) => v.images.slice(0, 3).map((im, i) => (
                        <a key={`${v.format}-${i}`} href={im.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-md border border-border">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={im.url} alt={`Visuel ${v.format} ${i + 1}`} className="h-40 w-auto object-cover" loading="lazy" />
                        </a>
                      )))}
                    </div>
                  )}
                </div>
              )}
              <details><summary className="cursor-pointer text-muted-foreground">Créations ({(c.creations as unknown[]).length})</summary>
                <div className="mt-2 grid gap-2 md:grid-cols-2">{(c.creations as { titre?: string; texte?: string; appel_action?: string; titres?: string[]; descriptions?: string[]; url_finale?: string }[]).map((x, i) => (
                  <div key={i} className="rounded-md border border-border p-3"><div className="font-medium">{x.titre ?? x.titres?.join(" | ")}</div><p className="text-text-2">{x.texte ?? x.descriptions?.join(" / ")}</p>
                    <div className="mt-1 text-xs text-primary">{x.appel_action}{x.url_finale ? ` → ${x.url_finale}` : ""}</div></div>
                ))}</div>
              </details>
              {(c.actions as Action[]).length > 0 && <p className="text-xs text-muted-foreground">Actions sur la régie : {(c.actions as Action[]).map((a) => `${a.capacite} (${a.statut})`).join(" → ")}</p>}
              </div>
              </details>
              {jours.length > 0 && <>
                <div className="grid gap-3 sm:grid-cols-5">
                  <Chiffre libelle="Jour" valeur={`${c.jour_simule}/${c.duree_jours}`} />
                  <Chiffre libelle="Dépense" valeur={eur(t.dep)} />
                  <Chiffre libelle="Clics" valeur={t.cl} precision={t.imp ? `${Math.round((t.cl / t.imp) * 10000) / 100} % de clic` : undefined} />
                  <Chiffre libelle="Leads" valeur={t.le} precision={`${c.qualifies} qualifiés`} />
                  <Chiffre libelle="Coût par lead" valeur={t.le ? eur(t.dep / t.le) : null} />
                </div>
                {!c.simulation && <div className="grid gap-3 sm:grid-cols-5">
                  <Chiffre libelle="Leads du site" valeur={site.leads} precision="e-mail laissé (contact, rapport)" />
                  <Chiffre libelle="Rendez-vous" valeur={site.rdv} />
                  <Chiffre libelle="Coût par rendez-vous" valeur={site.rdv ? eur(t.dep / site.rdv) : null} />
                  <Chiffre libelle="Signaux d'intérêt" valeur={site.interets} precision="tests anonymes" />
                </div>}
                <div className="overflow-x-auto"><table className="w-full text-xs tabular-nums">
                  <thead className="text-left text-muted-foreground"><tr><th className="py-1">Jour</th><th className="text-right">Impressions</th><th className="text-right">Clics</th><th className="text-right">Dépense</th><th className="text-right">Leads</th></tr></thead>
                  <tbody className="divide-y divide-border">{jours.map((j) => <tr key={j.jour}><td className="py-1">J{j.jour}</td><td className="text-right">{j.impressions}</td><td className="text-right">{j.clics}</td><td className="text-right">{eur(j.depense)}</td><td className="text-right">{j.leads}</td></tr>)}</tbody>
                </table></div>
              </>}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
