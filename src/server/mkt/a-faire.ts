import type postgres from "postgres";

/**
 * Ce que le propriétaire a à faire, calculé depuis l'état réel, en quatre verbes :
 * répondre (questions du directeur et des spécialistes), valider (décisions), compléter ou
 * corriger (profil, hypothèses), lire (livrables, facultatif). Partagé par la conversation, la vue
 * d'ensemble, le bandeau des onglets et le directeur lui-même (questions encore sans réponse).
 */
type Sql = postgres.Sql | postgres.TransactionSql;

export type Verbe = "repondre" | "valider" | "completer" | "lire";
export const VERBES: Record<Verbe, { libelle: string; aide: string }> = {
  repondre: { libelle: "Répondre", aide: "le directeur attend votre réponse pour avancer" },
  valider: { libelle: "Valider", aide: "rien ne démarre sans votre accord" },
  completer: { libelle: "Compléter ou corriger", aide: "facultatif, mais chaque précision rend le travail plus juste" },
  lire: { libelle: "Lire", aide: "pour information, rien à faire" },
};

/** En-tête d'un message de réponses structurées (formulaire « Vos réponses »). */
export const ENTETE_REPONSES = "Mes réponses :";
export interface Question { id: string; texte: string; de: string; mission_id: string | null; posee_le: Date }

const numerotees = (c: string) => c.split("\n").filter((l) => /^\d+\.\s/.test(l)).map((l) => l.replace(/^\d+\.\s*/, "").trim());
const puces = (c: string) => c.split("\n").filter((l) => /^-\s/.test(l)).map((l) => l.replace(/^-\s*/, "").trim());
const norm = (s: string) => s.replace(/\[(?:faits?|hypoth[eè]ses?|inconnues?|source|citation)\]/gi, "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Questions citées dans un message de réponses structurées (« Question » → réponse), quelle que soit la réponse. */
export function questionsRepondues(contenu: string): string[] {
  if (!contenu.startsWith(ENTETE_REPONSES)) return [];
  return [...contenu.matchAll(/«\s*([^»]+?)\s*»\s*→/g)].map((m) => m[1]);
}

/**
 * Questions encore sans réponse, dans l'ordre où elles ont été posées. Un message libre du
 * propriétaire répond à tout ce qui précède (comme avant) ; un message de réponses structurées ne
 * clôt que les questions qu'il cite : celles laissées vides restent ouvertes. Les questions d'un
 * spécialiste restent ouvertes tant que sa mission attend.
 */
export async function questionsOuvertes(sql: Sql, dep: string): Promise<Question[]> {
  const messages = await sql`select m.id, m.auteur, m.contenu, m.mission_id, m.cree_le, x.statut as mission_statut, x.contexte->>'agent_nom' as agent
                             from mkt.messages m left join mkt.missions x on x.id = m.mission_id
                             where m.departement_id = ${dep} and m.auteur <> 'systeme' order by m.cree_le`;
  let ouvertes: Question[] = [];
  for (const m of messages) {
    const c = String(m.contenu);
    if (m.auteur === "directeur" && !m.mission_id) {
      numerotees(c).forEach((t, i) => ouvertes.push({ id: `${m.id}:${i}`, texte: t, de: "Directeur", mission_id: null, posee_le: m.cree_le }));
    } else if (m.auteur === "directeur" && m.mission_id && m.mission_statut === "waiting") {
      puces(c).forEach((t, i) => ouvertes.push({ id: `${m.id}:${i}`, texte: t, de: String(m.agent ?? "Spécialiste"), mission_id: String(m.mission_id), posee_le: m.cree_le }));
    } else if (m.auteur === "proprietaire") {
      const citees = questionsRepondues(c).map(norm);
      ouvertes = c.startsWith(ENTETE_REPONSES) ? ouvertes.filter((q) => !citees.includes(norm(q.texte))) : ouvertes.filter((q) => q.mission_id);
    }
  }
  return ouvertes;
}

/** Message envoyé au directeur depuis le formulaire « Vos réponses » : une ligne par réponse, lisible par lui comme par vous. */
export function composerReponses(r: { questions: { texte: string; reponse: string }[]; complements: { champ: string; texte: string }[]; hypotheses: { texte: string; verdict: "juste" | "faux"; correction: string }[] }): string {
  const lignes: string[] = [];
  for (const q of r.questions) if (q.reponse.trim()) lignes.push(`- « ${q.texte} » → ${q.reponse.trim()}`);
  for (const c of r.complements) if (c.texte.trim()) lignes.push(`- Profil, ${c.champ} : ${c.texte.trim()}`);
  for (const h of r.hypotheses) lignes.push(h.verdict === "juste" ? `- Hypothèse confirmée : ${h.texte}` : `- Hypothèse fausse : ${h.texte}${h.correction.trim() ? ` Correction : ${h.correction.trim()}` : ""}`);
  return lignes.length ? `${ENTETE_REPONSES}\n${lignes.join("\n")}` : "";
}

// ─── Profil : ce qui est connu, partiel, à compléter ───────────────────────

export type EtatChamp = "connu" | "partiel" | "manquant";
export interface ChampProfil { cle: string; libelle: string; valeur: string; etat: EtatChamp; essentiel: boolean }
const texte = (x: unknown) => (x && typeof x === "object" && "texte" in x ? String((x as { texte: string }).texte) : "");
const liste = (x: unknown) => (Array.isArray(x) ? (x as unknown[]).map(String) : []);
const INCONNU = /^(inconnue?s?|non (communiqu|renseign|précis|connu|défini|fix)|pas (communiqu|défini|connu)|à (établir|confirmer|définir|préciser)|aucune? (information|donnée))/i;
/** Valeur qui ne dit rien (« Non communiqué. », « Inconnu. Aucun lead… ») : l'élément reste à obtenir. */
export const estInconnu = (v: string) => !v.trim() || INCONNU.test(v.trim());

/** Mention ajoutée à une hypothèse que le propriétaire a confirmée : elle devient un fait (dit par lui). */
export const CONFIRMEE = " (confirmé par le propriétaire)";
export const estConfirmee = (h: string) => h.endsWith(CONFIRMEE);
/**
 * Verdicts du formulaire appliqués par le code, pas laissés au modèle : une hypothèse confirmée est
 * marquée comme telle, une hypothèse déclarée fausse sort du profil (la correction est lue par le directeur).
 */
export function appliquerVerdicts(hypotheses: string[], messages: string[]): string[] {
  const juste = new Set<string>(), faux = new Set<string>();
  for (const m of messages) {
    if (!m.startsWith(ENTETE_REPONSES)) continue;
    for (const l of m.split("\n")) {
      const j = l.match(/^- Hypothèse confirmée : (.+)$/); if (j) juste.add(norm(j[1]));
      const f = l.match(/^- Hypothèse fausse : (.+?)(?: Correction : .*)?$/); if (f) faux.add(norm(f[1]));
    }
  }
  return hypotheses.filter((h) => !faux.has(norm(h))).map((h) => (!estConfirmee(h) && juste.has(norm(h)) ? `${h}${CONFIRMEE}` : h));
}
const LACUNE = /\binconnue?s?\b|non (publi|communiqu|renseign)|pas d'objectif chiffré|à établir|à confirmer/i;

export const CHAMPS_PROFIL: { cle: string; libelle: string; liste?: boolean; essentiel?: boolean }[] = [
  { cle: "offre", libelle: "Offre et prix", liste: true, essentiel: true },
  { cle: "modele_economique", libelle: "Modèle économique" },
  { cle: "segments", libelle: "Clients visés", liste: true, essentiel: true },
  { cle: "marches", libelle: "Zones", liste: true, essentiel: true },
  { cle: "clients_actuels", libelle: "Clients actuels", essentiel: true },
  { cle: "reseau", libelle: "Votre réseau" },
  { cle: "cycle_vente", libelle: "Cycle de vente" },
  { cle: "valeur_client", libelle: "Valeur d'un client", essentiel: true },
  { cle: "marge", libelle: "Marge", essentiel: true },
  { cle: "capacite_production", libelle: "Capacité de production" },
  { cle: "frein_achat", libelle: "Ce qui fait hésiter vos clients" },
  { cle: "capacite_commerciale", libelle: "Capacité commerciale", essentiel: true },
  { cle: "objectifs", libelle: "Objectif chiffré", essentiel: true },
  { cle: "budget", libelle: "Budget marketing", essentiel: true },
  { cle: "contraintes", libelle: "Contraintes", liste: true },
];

export function champsProfil(p: Record<string, unknown> | undefined, nettoyer: (s: string) => string = (s) => s): ChampProfil[] {
  return CHAMPS_PROFIL.map((c) => {
    const valeur = nettoyer(c.liste ? liste(p?.[c.cle]).join(" · ") : texte(p?.[c.cle])).trim();
    // Une liste (offre, segments…) est connue dès qu'elle a un élément ; un texte peut n'être que partiel (« cycle de vente inconnu »).
    const etat: EtatChamp = estInconnu(valeur) ? "manquant" : !c.liste && LACUNE.test(valeur) ? "partiel" : "connu";
    return { cle: c.cle, libelle: c.libelle, valeur, etat, essentiel: !!c.essentiel };
  });
}

// ─── Les quatre grandes étapes ────────────────────────────────────────────

export type CleEtape = "decouverte" | "strategie" | "mise_en_oeuvre" | "pilotage";
export const ETAPES: { cle: CleEtape; titre: string; but: string; sortie: string }[] = [
  { cle: "decouverte", titre: "Découverte", but: "Le directeur apprend votre entreprise : vos réponses et trois études (offre, marché, concurrence).", sortie: "Se termine quand vous validez le profil." },
  { cle: "strategie", titre: "Stratégie", but: "Le stratège propose canaux, budget et objectifs chiffrés.", sortie: "Se termine quand vous validez la stratégie." },
  { cle: "mise_en_oeuvre", titre: "Mise en œuvre", but: "L'équipe prépare messages, contenus, campagnes et cibles de prospection.", sortie: "Vous approuvez chaque dépense et chaque message avant envoi." },
  { cle: "pilotage", titre: "Pilotage", but: "Leads suivis jusqu'au client, résultats mesurés, budget réajusté.", sortie: "Analyse chaque mois ; vous décidez des réallocations." },
];

// ─── Questions fermées ou à choix : boutons de réponse rapide ─────────────

const OUI_NON = /^(existe-t-il|y a-t-il|avez-vous|êtes-vous|etes-vous|est-ce que|est-ce qu'|faites-vous|pouvez-vous|souhaitez-vous|vendez-vous|travaillez-vous|disposez-vous|proposez-vous|utilisez-vous|acceptez-vous|comptez-vous|voulez-vous|confirmez-vous|s'agit-il)\b/i;

/**
 * Réponses rapides proposées pour une question : les options qu'elle énumère entre parenthèses
 * (« (bouche-à-oreille, réseau, salons, autre) ») ou après deux-points, sinon Oui / Non pour une
 * question fermée. Rien pour une question ouverte : on y répond en texte libre.
 */
export function choixDe(question: string): { choix: string[]; multiple: boolean } {
  const q = question.trim();
  const liste = (t: string) => t.split(/,|\bou\b/).map((x) => x.trim().replace(/^(par |le |la |les |l'|un |une |des |du )/i, "").replace(/[?.…]+$/, "").trim()).filter(Boolean);
  // Question fermée d'abord : « Existe-t-il un abonnement (Studio IA, Espace Pro…) ? » se répond par oui ou non.
  if (OUI_NON.test(q)) return { choix: ["Oui", "Non"], multiple: false };
  const entre = [...q.matchAll(/\(([^)]{3,160})\)/g)].map((m) => liste(m[1])).find((l) => l.length >= 2 && l.length <= 6 && l.every((x) => x.length <= 40));
  const apres = q.match(/:\s*([^:?]{3,200})\?\s*$/);
  const deuxPoints = apres ? liste(apres[1]) : [];
  const options = entre ?? (deuxPoints.length >= 3 && deuxPoints.length <= 6 && deuxPoints.every((x) => x.length <= 50) ? deuxPoints : null);
  if (options) return { choix: [...options.map((x) => x[0].toUpperCase() + x.slice(1))], multiple: true };
  return { choix: [], multiple: false };
}
