import { redirect } from "next/navigation";
import { CalendarDays, Check, FileText, X } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { enPreparation } from "@/server/mkt/parcours";
import { departementParSociete, peutGerer } from "@/server/mkt/departements";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CalendrierEditorial, type Sujet } from "@/components/mkt/calendrier-editorial";
import { EtatVide } from "@/components/ui/etat-vide";
import { ValiderMessages } from "@/components/mkt/valider-messages";
import { Bandeau, EnTete, Section, Tuiles } from "@/components/mkt/ecran";
import { parcours } from "@/server/mkt/parcours";

export const dynamic = "force-dynamic";

/** Contenus rédigés par l'équipe, à valider avant toute utilisation. Rien n'est publié depuis cette page. */
export default async function Contenus({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const [gerer, contenus, sujets, connexion, prepa, etapes] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, (sql) => sql`select c.*, coalesce(m.contexte->'canaux'->>0, c.canal) as pour from mkt.contenus c left join mkt.missions m on m.id = c.mission_id
                                 where c.departement_id = ${d.id} order by c.statut = 'a_valider' desc, c.canal, c.cree_le`),
    asUser(user.id, (sql) => sql`select * from mkt.commandes_editoriales where departement_id = ${d.id} and statut <> 'refusee' order by semaine, cree_le`),
    asUser(user.id, async (sql) => (await sql`select x.mode, x.compte_externe, x.libelle,
        (select l.contenu->'donnees'->'formats_a_activer' from mkt.livrables l join mkt.missions m on m.id = l.mission_id
          where m.departement_id = ${d.id} and m.contexte->>'agent_slug' = 'editorial-manager' and l.statut = 'accepte' order by l.cree_le desc limit 1) as a_activer,
        (select m.contexte->'redaction'->'etat'->'formats_actifs' from mkt.missions m where m.departement_id = ${d.id} and m.contexte->>'agent_slug' = 'editorial-manager' order by m.cree_le desc limit 1) as formats
      from mkt.connexions x where x.departement_id = ${d.id} and x.fournisseur = 'redaction' limit 1`)[0]),
    asUser(user.id, (sql) => enPreparation(sql, d.id, ["copywriter", "editorial-manager"])),
    asUser(user.id, (sql) => parcours(sql, d.id, soc)),
  ]);
  const formatsActifs = (connexion?.formats as { format: string; autonomie?: string }[] | null) ?? [];
  const autoPublication = formatsActifs.some((f) => f.format === "article" && f.autonomie === "auto");
  const aActiver = (connexion?.a_activer as { format: string; raison: string }[] | null) ?? [];
  const messagesAValider = contenus.filter((c) => c.statut === "a_valider");
  const decides = contenus.filter((c) => c.statut !== "a_valider");
  const sujetsProposes = sujets.filter((x) => x.statut === "proposee").length;
  const enRedaction = sujets.filter((x) => ["approuvee", "envoyee", "en_production", "a_relire"].includes(x.statut)).length;
  const publies = sujets.filter((x) => x.statut === "publiee");
  const vues = publies.reduce((a, x) => a + (x.vues_30j ?? 0), 0);
  const aVous = [sujetsProposes && `${sujetsProposes} sujet${sujetsProposes > 1 ? "s" : ""} à choisir`, messagesAValider.length && `${messagesAValider.length} message${messagesAValider.length > 1 ? "s" : ""} à valider`].filter(Boolean) as string[];
  let n = 0;
  return (
    <div className="space-y-6">
      <EnTete titre="Contenus" phases={etapes.phases} sousTitre="Ce que l'équipe écrit pour vos canaux : les sujets d'articles commandés à la Rédaction, et les messages (emails, posts, annonces). Rien n'est publié ni envoyé sans votre accord." />
      {aVous.length ? <Bandeau ton="a_vous" titre={`À vous : ${aVous.join(" et ")}`} texte="Cochez ce qui vous convient, puis validez en une fois. Le reste attend." />
        : prepa.length ? <Bandeau ton="en_cours" titre="L'équipe prépare les contenus" texte={prepa.map((x) => `${x.nom ?? x.slug} : ${x.etat}`).join(" · ")} />
        : <Bandeau ton="succes" titre="Rien n'attend votre décision" texte={enRedaction ? `${enRedaction} article${enRedaction > 1 ? "s" : ""} en cours de rédaction.` : undefined} />}
      <Tuiles items={[
        { titre: "Sujets à choisir", valeur: String(sujetsProposes), ton: sujetsProposes ? "alerte" : undefined, detail: "proposés par le Responsable éditorial" },
        { titre: "En rédaction", valeur: String(enRedaction), detail: "commandés à la Rédaction" },
        { titre: "Articles publiés", valeur: String(publies.length), detail: vues ? `${vues.toLocaleString("fr-FR")} vues sur 30 jours` : "vues mesurées après publication" },
        { titre: "Messages", valeur: `${messagesAValider.length} à valider`, ton: messagesAValider.length ? "alerte" : undefined, detail: `${contenus.filter((c) => c.statut === "valide").length} validés · ${contenus.filter((c) => c.statut === "refuse").length} refusés` },
      ]} />
      {(sujets.length > 0 || connexion) && (
        <Section n={++n} titre="Sujets d'articles" action={connexion?.mode === "simulation" ? <Badge variant="simulation">Rédaction simulée</Badge> : undefined}
          description={`Calendrier des 4 semaines, bâti par le Responsable éditorial. Les sujets cochés sont commandés à la Rédaction${connexion ? ` (${connexion.libelle})` : ""}, qui écrit, vérifie et publie.`}>
            {aActiver.length > 0 && (
              <details className="rounded-md border border-violet/40 bg-violet/5 px-3 py-2 text-sm">
                <summary className="cursor-pointer list-none font-medium">Conseil : {aActiver.length} format{aActiver.length > 1 ? "s" : ""} à activer dans la Rédaction ({aActiver.map((x) => x.format).join(", ")}) · détail</summary>
                <ul className="mt-1 list-disc pl-5 text-text-2">{aActiver.map((x) => <li key={x.format}><span className="font-medium">{x.format}</span> : {x.raison}</li>)}</ul>
              </details>
            )}
            {sujets.length === 0 ? <p className="text-sm text-muted-foreground">{(() => { const r = prepa.find((x) => x.slug === "editorial-manager"); return r ? `Le Responsable éditorial prépare le calendrier (${r.etat}). Il apparaîtra ici : vous cocherez les sujets à commander à la Rédaction.` : "Pas de calendrier éditorial pour l'instant."; })()}</p>
              : <CalendrierEditorial sujets={sujets as unknown as Sujet[]} gerer={gerer} autoPublication={autoPublication} />}
        </Section>
      )}
      <Section n={++n} titre="Messages" description="Emails de prospection, posts et annonces rédigés par le Rédacteur, groupés par canal de la stratégie. Chaque chiffre vient d'une source.">
        {contenus.length === 0 ? (
          <EtatVide icone={<FileText />} titre={prepa.some((x) => x.slug === "copywriter") ? "Messages en préparation" : "Pas de message"} texte={(() => { const c = prepa.find((x) => x.slug === "copywriter"); return c ? `Le rédacteur rédige les messages de la stratégie (${c.etat}). Ils apparaîtront ici.` : "Aucun message pour l'instant."; })()} />
        ) : <>
          {messagesAValider.length > 0 && (gerer
            ? <ValiderMessages messages={messagesAValider.map((c) => ({ id: c.id, canal: c.canal, format: c.format, titre: c.titre, texte: c.texte, appel_action: c.appel_action, cible: c.cible, variante: c.variante, pour: c.pour }))} />
            : <p className="text-muted-foreground">{messagesAValider.length} message(s) attendent la décision du propriétaire.</p>)}
          {decides.length > 0 && (
            <details className="group">
              <summary className="cursor-pointer list-none text-xs text-muted-foreground hover:text-foreground">{decides.length} message{decides.length > 1 ? "s" : ""} déjà décidé{decides.length > 1 ? "s" : ""} · voir</summary>
              <ul className="mt-2 space-y-2">{decides.map((c) => (
                <li key={c.id} className="rounded-lg border border-border p-3 text-xs">
                  <div className="mb-1 flex flex-wrap gap-1.5"><Badge variant="info">{c.canal}</Badge><Badge>{c.format}</Badge><Badge variant={c.statut === "valide" ? "succes" : "danger"} className="ml-auto">{c.statut === "valide" ? "validé" : "refusé"}</Badge></div>
                  {c.titre && <div className="font-medium">{c.titre}</div>}
                  <p className="line-clamp-3 whitespace-pre-wrap text-text-2">{c.texte}</p>
                  {c.commentaire && <p className="mt-1 text-muted-foreground">Votre commentaire : {c.commentaire}</p>}
                </li>
              ))}</ul>
            </details>
          )}
        </>}
      </Section>
    </div>
  );
}
