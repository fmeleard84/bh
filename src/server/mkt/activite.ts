import type postgres from "postgres";

/**
 * Activité en direct d'une direction : ce que fait le directeur, s'il attend le propriétaire,
 * et pour chaque spécialiste son étape, sa dernière action concrète et une fin estimée
 * (durée moyenne observée des missions du même agent, 4 minutes par défaut).
 * Lit sous la RLS de l'utilisateur (transaction asUser).
 */
type Tx = postgres.TransactionSql;

export type Phase = "attente" | "cadrage" | "enquete" | "redaction" | "revue" | "terminee" | "bloquee";
export const PHASES: { cle: Phase; libelle: string }[] = [
  { cle: "cadrage", libelle: "Cadrage" }, { cle: "enquete", libelle: "Enquête" },
  { cle: "redaction", libelle: "Rédaction" }, { cle: "revue", libelle: "Revue du directeur" },
];

export interface MissionActive {
  id: string; titre: string; agent: string; statut: string; phase: Phase;
  action: string | null; action_le: Date | null; debut: Date; pages: number; fin_estimee: Date | null; livrable: string | null;
}
export interface Activite {
  directeur_travaille: boolean;
  attend_proprietaire: boolean;
  /** Ce que le directeur attend : une réponse, la validation du profil, la décision sur la stratégie. */
  attend: "reponse" | "profil" | "strategie" | "depense" | "calendrier" | null;
  questions: number;
  dernier_message: { contenu: string; cree_le: Date } | null;
  missions: MissionActive[];
  en_cours: number;
  fin_estimee: Date | null;
}

const hote = (u: string) => { try { const x = new URL(u); return `${x.hostname.replace(/^www\./, "")}${x.pathname.replace(/\/$/, "")}`; } catch { return u; } };

/** Ce que décrit une étape terminée, en clair. */
export function decrire(cle: string, nom: string, entree: Record<string, unknown> | null): string {
  if (cle === "cadrage") return "a cadré sa mission";
  if (cle === "validation-cadrage") return "cadrage validé par le directeur";
  if (cle.startsWith("verification:")) return `vérifie une source : ${hote(String(entree?.url ?? ""))}`;
  if (cle.startsWith("outil:")) {
    if (nom === "lire_site") return `a lu le site ${hote(String(entree?.url ?? ""))}`;
    if (nom === "lire_page") return `a lu ${hote(String(entree?.url ?? ""))}`;
    if (nom === "recherche_web") return `a cherché « ${String(entree?.requete ?? "").slice(0, 80)} »`;
    if (nom === "entreprise_registre") return `a consulté le registre : ${String(entree?.nom_ou_siren ?? "")}`;
    if (nom === "compter_entreprises") return "a compté les entreprises du marché (SIRENE)";
    if (nom === "volumes_recherche") return `a mesuré les recherches Google (${((entree?.zones as string[] | undefined) ?? []).join(", ") || "zones du brief"})`;
    return `a utilisé ${nom}`;
  }
  if (cle.startsWith("tour:")) return "réfléchit à la suite de son enquête";
  if (cle.startsWith("redaction:")) return cle.endsWith(":donnees") ? "a structuré ses données" : cle.endsWith(":analyse") ? "a rédigé son analyse" : "a rédigé ses constats";
  if (cle.startsWith("revue:")) return "le directeur a relu le livrable";
  return nom;
}

export function phaseDe(statut: string, derniere: string | null, livrables: number): Phase {
  if (statut === "succeeded") return "terminee";
  if (["failed", "blocked", "cancelled", "expired", "paused"].includes(statut)) return "bloquee";
  if (!derniere) return statut === "running" ? "cadrage" : "attente";
  if (derniere === "cadrage") return "cadrage";
  if (derniere.startsWith("revue:") || (derniere.startsWith("redaction:") && derniere.endsWith(":donnees") && livrables > 0)) return "revue";
  if (derniere.startsWith("redaction:") || derniere.startsWith("verification:")) return "redaction";
  return "enquete";
}

export async function activite(sql: Tx, departementId: string): Promise<Activite> {
  const [dir] = await sql`select count(*)::int as n from mkt.missions where departement_id = ${departementId} and type = 'tour_directeur' and statut in ('queued', 'running')`;
  const [dernier] = await sql`select auteur, contenu, cree_le from mkt.messages where departement_id = ${departementId} order by cree_le desc limit 1`;
  const [dernierDirecteur] = await sql`select contenu, cree_le from mkt.messages where departement_id = ${departementId} and auteur = 'directeur' order by cree_le desc limit 1`;
  const attend = !!dernier && dernier.auteur === "directeur";
  const questions = attend ? (String(dernier.contenu).match(/^\d+\.\s/gm) ?? []).length + (String(dernier.contenu).match(/^- /gm) ?? []).length : 0;

  const lignes = await sql`
    select m.id, m.titre, m.statut, m.cree_le, m.contexte->>'agent_nom' as agent, m.contexte->>'agent_slug' as slug,
      (select min(r.debut_le) from mkt.runs r where r.mission_id = m.id) as debut,
      (select count(distinct s.url)::int from mkt.sources s where s.mission_id = m.id and s.outil in ('lire_page', 'lire_site')) as pages,
      (select count(*)::int from mkt.livrables l where l.mission_id = m.id) as livrables,
      (select l.statut from mkt.livrables l where l.mission_id = m.id order by l.version desc limit 1) as livrable,
      e.cle as derniere, e.nom as derniere_nom, e.entree as derniere_entree, e.cree_le as derniere_le,
      (select avg(extract(epoch from (x.maj_le - coalesce((select min(r.debut_le) from mkt.runs r where r.mission_id = x.id), x.cree_le))))
         from mkt.missions x where x.statut = 'succeeded' and x.contexte->>'agent_slug' = m.contexte->>'agent_slug') as duree_moyenne
    from mkt.missions m
    left join lateral (select cle, nom, entree, cree_le from mkt.run_etapes where mission_id = m.id and statut = 'terminee' order by cree_le desc limit 1) e on true
    where m.departement_id = ${departementId} and m.type = 'agent'
      and (m.statut in ('queued', 'running', 'waiting') or m.maj_le > now() - interval '20 minutes')
    order by m.cree_le`;

  const missions: MissionActive[] = lignes.map((l) => {
    const phase = phaseDe(l.statut, l.derniere, l.livrables);
    const debut = (l.debut ?? l.cree_le) as Date;
    const duree = Number(l.duree_moyenne ?? 240);
    const enCours = ["queued", "running", "waiting"].includes(l.statut);
    return {
      id: l.id, titre: l.titre, agent: l.agent ?? "Spécialiste", statut: l.statut, phase,
      action: l.derniere ? decrire(l.derniere, l.derniere_nom, l.derniere_entree)
        : l.statut === "queued" && !l.debut ? "en file d'attente : démarre dès qu'un spécialiste se libère"
        : enCours ? "prend connaissance du brief" : null,
      action_le: l.derniere_le ?? null, debut, pages: l.pages, livrable: l.livrable ?? null,
      fin_estimee: enCours ? new Date(Math.max(debut.getTime() + duree * 1000, Date.now() + 30_000)) : null,
    };
  });
  const actives = missions.filter((m) => m.fin_estimee);
  const [strat] = await sql`select statut from mkt.strategies where departement_id = ${departementId} order by version desc limit 1`;
  const [demande] = await sql`select 1 from mkt.decisions where departement_id = ${departementId} and type = 'demander_validation_profil'`;
  const [valide] = await sql`select 1 from mkt.profils where departement_id = ${departementId} and valide_le is not null`;
  const [camp] = await sql`select 1 from mkt.campagnes where departement_id = ${departementId} and statut = 'proposee' limit 1`;
  const [cal] = await sql`select 1 from mkt.commandes_editoriales where departement_id = ${departementId} and statut = 'proposee' limit 1`;
  const quoi: Activite["attend"] = strat?.statut === "proposee" ? "strategie" : camp ? "depense" : cal ? "calendrier" : demande && !valide ? "profil" : attend && dir.n === 0 ? "reponse" : null;
  return {
    directeur_travaille: dir.n > 0,
    attend_proprietaire: !!quoi && dir.n === 0,
    attend: dir.n === 0 ? quoi : null,
    questions,
    dernier_message: dernierDirecteur ? { contenu: dernierDirecteur.contenu, cree_le: dernierDirecteur.cree_le } : null,
    missions,
    en_cours: actives.length,
    fin_estimee: actives.length ? new Date(Math.max(...actives.map((m) => m.fin_estimee!.getTime()))) : null,
  };
}
