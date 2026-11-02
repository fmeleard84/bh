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
import { deciderContenuAction } from "../../../mkt-actions";

export const dynamic = "force-dynamic";

/** Contenus rédigés par l'équipe, à valider avant toute utilisation. Rien n'est publié depuis cette page. */
export default async function Contenus({ params }: { params: Promise<{ soc: string }> }) {
  const { soc } = await params;
  const user = await requireUser();
  const d = await departementParSociete(user.id, soc);
  if (!d) redirect(`/s/${soc}`);
  const [gerer, contenus, sujets, connexion, prepa] = await Promise.all([
    peutGerer(user.id, d.id),
    asUser(user.id, (sql) => sql`select * from mkt.contenus where departement_id = ${d.id} order by statut = 'a_valider' desc, canal, cree_le`),
    asUser(user.id, (sql) => sql`select * from mkt.commandes_editoriales where departement_id = ${d.id} and statut <> 'refusee' order by semaine, cree_le`),
    asUser(user.id, async (sql) => (await sql`select x.mode, x.compte_externe, x.libelle,
        (select l.contenu->'donnees'->'formats_a_activer' from mkt.livrables l join mkt.missions m on m.id = l.mission_id
          where m.departement_id = ${d.id} and m.contexte->>'agent_slug' = 'editorial-manager' and l.statut = 'accepte' order by l.cree_le desc limit 1) as a_activer,
        (select m.contexte->'redaction'->'etat'->'formats_actifs' from mkt.missions m where m.departement_id = ${d.id} and m.contexte->>'agent_slug' = 'editorial-manager' order by m.cree_le desc limit 1) as formats
      from mkt.connexions x where x.departement_id = ${d.id} and x.fournisseur = 'redaction' limit 1`)[0]),
    asUser(user.id, (sql) => enPreparation(sql, d.id, ["copywriter", "editorial-manager"])),
  ]);
  const formatsActifs = (connexion?.formats as { format: string; autonomie?: string }[] | null) ?? [];
  const autoPublication = formatsActifs.some((f) => f.format === "article" && f.autonomie === "auto");
  const aActiver = (connexion?.a_activer as { format: string; raison: string }[] | null) ?? [];
  const aValider = contenus.filter((c) => c.statut === "a_valider").length;
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Contenus</h1>
        <p className="mt-1 text-text-2">{aValider ? `${aValider} contenu${aValider > 1 ? "s" : ""} à valider. ` : ""}Rédigés par le Copywriter à partir de la stratégie ; chaque chiffre vient d'une source. Valider un contenu ne le publie pas.</p>
      </header>
      {(sujets.length > 0 || connexion) && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2"><CalendarDays size={18} className="text-primary" /> Calendrier éditorial
              {connexion?.mode === "simulation" && <Badge variant="simulation">Rédaction simulée</Badge>}</CardTitle>
            <CardDescription>
              Bâti par le Responsable éditorial à partir de la stratégie. Les sujets approuvés sont commandés à la Rédaction{connexion ? ` (${connexion.libelle})` : ""}, qui écrit, vérifie, décline et publie.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {aActiver.length > 0 && (
              <div className="rounded-md border border-violet/40 bg-violet/5 p-3 text-sm">
                <div className="font-medium">Formats que le Responsable éditorial recommande d'activer dans la Rédaction</div>
                <ul className="mt-1 list-disc pl-5 text-text-2">{aActiver.map((x) => <li key={x.format}><span className="font-medium">{x.format}</span> : {x.raison}</li>)}</ul>
              </div>
            )}
            {sujets.length === 0 ? <p className="text-sm text-muted-foreground">{(() => { const r = prepa.find((x) => x.nom === "Responsable éditorial"); return r ? `Le Responsable éditorial prépare le calendrier (${r.etat}). Il apparaîtra ici : vous cocherez les sujets à commander à la Rédaction.` : "Pas de calendrier éditorial pour l'instant."; })()}</p>
              : <CalendrierEditorial sujets={sujets as unknown as Sujet[]} gerer={gerer} autoPublication={autoPublication} />}
          </CardContent>
        </Card>
      )}
      {contenus.length === 0 ? (
        <EtatVide icone={<FileText />} titre={prepa.some((x) => x.nom === "Copywriter") ? "Messages en préparation" : "Pas de message à valider"} texte={(() => { const c = prepa.find((x) => x.nom === "Copywriter"); return c ? `Le Copywriter rédige les messages de la stratégie (${c.etat}). Ils apparaîtront ici : vous les validerez ou les refuserez un par un. Valider ne publie rien.` : "Aucun message n'attend votre validation."; })()} />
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
