import type postgres from "postgres";

/**
 * Annonces au propriétaire, écrites par le code (jamais par le modèle) dans la conversation :
 * chaque fois qu'une décision lui revient, il le lit là où il parle au directeur, avec le bouton
 * qui y mène. Format : texte, puis une ligne « [[lien:/s/soc/onglet|Libellé]] » lue par la page.
 */
type Sql = postgres.Sql | postgres.TransactionSql;

export const MARQUE_LIEN = /\n?\[\[lien:([^|\]]+)\|([^\]]+)\]\]\s*$/;

export async function annoncer(sql: Sql, dep: string, texte: string, onglet: string, libelle: string): Promise<void> {
  const [d] = await sql`select societe_code from mkt.departements where id = ${dep}`;
  if (!d) return;
  const lien = `/s/${d.societe_code}${onglet ? `/${onglet}` : ""}`;
  await sql`insert into mkt.messages (departement_id, auteur, contenu) values (${dep}, 'systeme', ${`${texte.trim()}\n[[lien:${lien}|${libelle}]]`})`;
}

/** Stratégie proposée : la faisabilité vient du calcul, dite par le code pour que le modèle ne puisse pas la contredire. */
export function texteStrategieProposee(version: number, calculs: { atteignable?: boolean; raisons?: string[] }, reserves: number): string {
  const faisabilite = calculs.atteignable
    ? "D'après le calcul, l'objectif est atteignable."
    : `Attention : d'après le calcul, l'objectif n'est pas atteignable tel quel${calculs.raisons?.length ? ` (${calculs.raisons.join(" ; ")})` : ""}.`;
  const avis = reserves ? ` J'ai ${pluriel(reserves, "réserve")} à vous signaler, détaillée${reserves > 1 ? "s" : ""} dans l'onglet Stratégie.` : "";
  return `La stratégie v${version} est prête. ${faisabilite}${avis} À vous : la valider pour lancer l'équipe, ou demander des modifications.`;
}

/** Retire d'un message du directeur toute phrase qui dit l'objectif atteignable quand le calcul dit le contraire. */
export function sansFaisabiliteContraire(texte: string, calculs: { atteignable?: boolean } | undefined): string {
  if (!calculs || calculs.atteignable !== false) return texte;
  const contraire = (p: string) => /\b(atteignables?|r[ée]alisables?|faisables?)\b/i.test(p) && !/\b(pas|non|jamais|plus)\b[^.!?]{0,30}(atteignable|r[ée]alisable|faisable)/i.test(p);
  return texte.split("\n").map((l) => l.split(/(?<=[.!?])\s+/).filter((p) => !contraire(p)).join(" ")).join("\n").trim();
}

/** Sépare le texte et le lien d'une annonce. */
export function lireAnnonce(contenu: string): { texte: string; lien: string | null; libelle: string | null } {
  const m = String(contenu).match(MARQUE_LIEN);
  return m ? { texte: String(contenu).replace(MARQUE_LIEN, "").trim(), lien: m[1], libelle: m[2] } : { texte: String(contenu), lien: null, libelle: null };
}

const enumerer = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} et ${xs.at(-1)}` : xs.join(""));
const pluriel = (n: number, s: string, p = `${s}s`) => `${n} ${n > 1 ? p : s}`;

/** Annonce de ce qu'un livrable accepté demande au propriétaire. */
export async function annoncerLivrable(sql: Sql, dep: string, slug: string, missionId: string): Promise<void> {
  if (slug === "copywriter") {
    const [n] = await sql`select count(*)::int as n from mkt.contenus where mission_id = ${missionId} and statut = 'a_valider'`;
    if (n?.n) await annoncer(sql, dep, `Le Copywriter a rédigé ${pluriel(n.n, "message")}. À vous : valider ou refuser chacun (valider ne publie ni n'envoie rien).`, "contenus", "Valider les messages");
  } else if (/-ads-expert$/.test(slug)) {
    const cs = await sql`select plateforme, nom, budget_quotidien_cents::int as b, duree_jours from mkt.campagnes where mission_id = ${missionId} and statut = 'proposee' order by cree_le, nom`;
    const nom: Record<string, string> = { linkedin_ads: "LinkedIn Ads", google_ads: "Google Ads", chatgpt_ads: "publicité ChatGPT" };
    // Une seule annonce par régie, qui nomme chaque campagne proposée.
    for (const p of [...new Set(cs.map((c) => String(c.plateforme)))]) {
      const lot = cs.filter((c) => c.plateforme === p);
      const regie = nom[p] ?? p;
      const max = (c: (typeof lot)[number]) => Math.round((c.b * c.duree_jours) / 100);
      const rythme = (c: (typeof lot)[number]) => `${Math.round(c.b / 100)} € par jour pendant ${c.duree_jours} jours`;
      const texte = lot.length === 1
        ? `Une campagne ${regie} est proposée : ${rythme(lot[0])}, soit ${max(lot[0])} € au plus. À vous : approuver ou refuser la dépense. Rien n'est dépensé sans votre accord.`
        : `${lot.length} campagnes ${regie} sont proposées : ${enumerer(lot.map((c) => `« ${c.nom} » (${rythme(c)}, ${max(c)} € au plus)`))}, soit ${lot.reduce((t, c) => t + max(c), 0)} € au plus en tout. À vous : approuver ou refuser chacune. Rien n'est dépensé sans votre accord.`;
      await annoncer(sql, dep, texte, "campagnes", lot.length === 1 ? "Examiner la campagne" : "Examiner les campagnes");
    }
  } else if (slug === "editorial-manager") {
    const [n] = await sql`select count(*)::int as n from mkt.commandes_editoriales where mission_id = ${missionId} and statut = 'proposee'`;
    if (n?.n) await annoncer(sql, dep, `Le calendrier éditorial est prêt : ${pluriel(n.n, "sujet")} proposé${n.n > 1 ? "s" : ""}. À vous : cocher ceux à commander à la Rédaction, qui les écrit et les publie selon le réglage du média.`, "contenus", "Choisir les sujets");
  } else if (slug === "lead-generation-expert") {
    const [p] = await sql`select proposition->>'nom' as nom, volume from mkt.propositions_cibles where mission_id = ${missionId} and statut = 'proposee'`;
    if (p) await annoncer(sql, dep, `Une cible de prospection est proposée : ${p.nom}${p.volume ? ` (${Number(p.volume).toLocaleString("fr-FR")} entreprises dans SIRENE)` : ""}. À vous : la créer pour que l'équipe prospection trouve les comptes. Aucun message ne part sans votre accord.`, "equipe", "Voir la cible");
  } else if (slug === "performance-analyst") {
    const [a] = await sql`select statut from mkt.analyses where mission_id = ${missionId} order by cree_le desc limit 1`;
    if (a) await annoncer(sql, dep, a.statut === "proposee" ? "L'analyse de performance est disponible. Elle propose de déplacer du budget entre canaux. À vous : appliquer ou refuser." : "L'analyse de performance est disponible : verdict par canal et prochains tests. Rien à décider.", "resultats", "Lire l'analyse");
  }
}

/** Plan de l'équipe sans livrable accepté : dit au propriétaire, avec la raison et la suite. */
export async function annoncerEchecEquipe(sql: Sql, dep: string, titre: string, essai: number, essaisMax: number, raison: string): Promise<void> {
  const pourquoi = raison ? ` Raison principale : ${raison.replace(/\s+/g, " ").slice(0, 300)}` : "";
  await annoncer(sql, dep, essai < essaisMax
    ? `« ${titre} » n'a pas abouti : aucune version ne passait les contrôles.${pourquoi} Je le relance une fois ; rien à faire de votre côté.`
    : `« ${titre} » n'a pas abouti après ${essai} essais : rien n'est proposé ni dépensé pour ce canal.${pourquoi} Dites-moi ici si vous voulez le relancer autrement ou renoncer à ce canal.`,
    "equipe", "Voir l'équipe");
}

/**
 * Annonce du lancement de l'équipe, après validation d'une stratégie. Les relances d'un plan qui
 * n'a pas abouti ne passent pas ici : l'échec qui les précède les annonce déjà (annoncerEchecEquipe).
 */
export async function annoncerEquipe(sql: Sql, dep: string, noms: string[]): Promise<void> {
  if (!noms.length) return;
  await annoncer(sql, dep, `Stratégie validée : j'ai confié leurs plans à ${noms.join(", ")}. Ils travaillent deux à la fois ; comptez 10 à 20 minutes. Vous n'avez rien à faire d'ici là : chaque proposition qui vous revient sera annoncée ici.`, "equipe", "Suivre l'équipe");
}
