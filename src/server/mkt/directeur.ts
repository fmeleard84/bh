import { BLOQUANTS, manquantsBloquants, remplissage } from "./decouverte";
import { annoncer } from "./annonces";
import { appliquerVerdicts, estInconnu, questionsOuvertes } from "./a-faire";
import { readFileSync } from "node:fs";
import path from "node:path";
import type postgres from "postgres";
import { sysSql } from "../db";
import { arr, obj, versionPubliee } from "./catalogue";
import { llm, REGLE_SOURCES } from "./llm";
import { journaliser } from "./audit";
import { creerMission, enregistrerExecuteur, reveillerMission, transition, type Contexte, type Issue } from "./orchestrateur";
import { poster, type Brief } from "./runtime-agent";
import { assurerMissionStrategie } from "./strategie";
import { assurerEquipe } from "./equipe";
import { texteRapport, totaux } from "./campagnes";
import { chiffresEditoriaux, connexionRedaction, proximite } from "./redaction";
import { sansMarqueur } from "./controles";
import { lireAnnonce, sansFaisabiliteContraire } from "./annonces";
import { inventaireMoyens, texteMoyens } from "./moyens";
import { mesureDuSite, texteMesure } from "./umami";
import { entonnoirReel, texteEntonnoir } from "./leads";
import { texteApprentissages } from "./analyse";
import { PORTEES, reglerPlafond, textePlafonds, type PorteePlafond } from "./plafonds-pub";
import { defautsAllegations } from "../flux/allegations";

/** Phrases où le modèle raconte une action (« je lance », « je briefe la Rédaction ») : le code écrit ce qui a vraiment été fait. */
const ACTION_ANNONCEE = /\b(je (lance|relance|briefe|transmets|confie|mandate|commande|missionne)|je vais (lancer|briefer|transmettre|confier|commander|missionner)|je m'occupe (de|d') ?(lancer|briefer|transmettre|calibrer)|(est|sont) (en cours|lancée?s?)\b)/i;
export function sansActionAnnoncee(t: string): string {
  // Coupure après un point de fin de phrase, pas après un numéro (« 1. ») ; un numéro resté seul disparaît aussi.
  return t.split(/\n{2,}/).map((p) => p.split(/(?<=[^\d\s][.!?])\s+/).filter((x) => !ACTION_ANNONCEE.test(x)).join(" ").replace(/(^|\s)\d+\.(?=\s*$)/, "").trim())
    .filter(Boolean).join("\n\n");
}

/** Début d'un texte, coupé à la fin d'une phrase quand c'est possible. */
export function phrases(t: string, max: number): string {
  const x = String(t ?? "").replace(/\s+/g, " ").trim();
  if (x.length <= max) return x;
  const coupe = x.slice(0, max);
  const fin = Math.max(coupe.lastIndexOf(". "), coupe.lastIndexOf(" ; "));
  return fin > max / 3 ? coupe.slice(0, fin + 1) : `${coupe.replace(/\s+\S*$/, "")}…`;
}

/**
 * Tour du directeur (PROJECT_ARCHITECTURE.md §5). Déclenché par les événements ; le modèle
 * répond par un message et des décisions FERMÉES ; le serveur applique chaque décision après
 * contrôle de politique et la journalise (mkt.decisions), appliquée ou refusée avec son motif.
 */
type Sql = postgres.Sql;
let connexion: () => Sql = sysSql;
export function brancherConnexionDirecteur(f: () => Sql) { connexion = f; }

const S = { type: "string", maxLength: 500 };
export const SCHEMA_TOUR = obj({
  message_proprietaire: { type: "string", maxLength: 1500 },
  questions_au_proprietaire: arr(S, 4),
  profil_maj: obj({
    offre: arr(S), modele_economique: S, segments: arr(S), zones: arr(S), cycle_vente: S, valeur_client: S,
    capacite_commerciale: S, contraintes: arr(S), objectifs: S, budget: S, questions_ouvertes: arr(S),
    clients_actuels: S, reseau: S, marge: S, capacite_production: S, frein_achat: S, hypotheses: arr(S), a_retirer: arr(S),
  }),
  missions: arr(obj({
    cle: S, agent: S, titre: S, objectif: S, perimetre: S, questions_cles: arr(S), criteres: arr(S), depend_de: arr(S), justification: S,
  })),
  reponses_agents: arr(obj({ mission_id: S, reponse: S })),
  plafonds_pub: arr(obj({ regie: { type: "string", enum: ["toutes", "linkedin_ads", "google_ads", "chatgpt_ads"] }, montant_mensuel_eur: { type: "number" }, motif: S }), 4),
  sujets_editoriaux: arr(obj({ titre: S, angle: S, elements: { type: "string", maxLength: 1500 }, segment: S }), 2),
});

export interface Tour {
  message_proprietaire: string;
  questions_au_proprietaire: string[];
  profil_maj: { offre: string[]; modele_economique: string; segments: string[]; zones: string[]; cycle_vente: string; valeur_client: string;
    capacite_commerciale: string; contraintes: string[]; objectifs: string; budget: string; questions_ouvertes: string[];
    clients_actuels?: string; reseau?: string; marge?: string; capacite_production?: string; frein_achat?: string; hypotheses?: string[]; a_retirer?: string[] };
  missions: { cle: string; agent: string; titre: string; objectif: string; perimetre: string; questions_cles: string[]; criteres: string[]; depend_de: string[]; justification: string }[];
  reponses_agents: { mission_id: string; reponse: string }[];
  plafonds_pub?: { regie: PorteePlafond; montant_mensuel_eur: number; motif: string }[];
  /** Sujet commandé par le directeur (étude de cas…) : proposé au propriétaire, comme ceux du calendrier. */
  sujets_editoriaux?: { titre: string; angle: string; elements: string; segment: string }[];
}

/** Retire les phrases qui annoncent une stratégie prête alors qu'aucune n'attend le propriétaire. */
export function sansStrategieImaginaire(texte: string, proposee: boolean): string {
  if (proposee) return texte;
  const fausse = (p: string) => /strat[ée]gie\b[^.!?]{0,60}\b(est|a été)\s+(arriv[ée]e|prête|disponible|propos[ée]e|livr[ée]e)|onglet strat[ée]gie|(lisez|relisez|validez) la strat[ée]gie/i.test(p);
  return texte.split("\n").map((l) => l.split(/(?<=[.!?])\s+/).filter((p) => !fausse(p)).join(" ")).join("\n").trim();
}

/** Questions numérotées d'un message du directeur. */
const questionsDe = (contenu: string) => String(contenu).split("\n").filter((l) => /^\d+\.\s/.test(l)).map((l) => l.replace(/^\d+\.\s*/, ""));
/** Hors découverte, une question au plus par message : le propriétaire n'a pas à répondre à chaque tour. */
export const MAX_QUESTIONS_HORS_DECOUVERTE = 1;

const DIRECTEUR = () => readFileSync(path.join(process.cwd(), "prompts", "directeur.md"), "utf8").trim();
/** Valeurs de remplissage que le modèle recopie parfois (« à établir ») : jamais enregistrées. */
const VIDE = /^(à|a) établir$|^a etablir$|^inconnue?s?\.?$|^non (renseigné|connu|précisé|communiqué|défini)e?s?\.?$|^n\/a$|^[-—?.\s]*$|^aucune?$/i;
export const utile = (v: string) => !VIDE.test(v.trim()) && !remplissage(v);
const texte = (x: unknown) => (typeof x === "object" && x && "texte" in x ? String((x as { texte: string }).texte) : "");
const liste = (x: unknown) => (Array.isArray(x) ? (x as unknown[]).map(String) : []);

/** Union de deux listes, sans doublon (ni reformulation proche), plafonnée à 12 éléments. */
export function fusionnerListes(avant: string[], apres: string[]): string[] {
  const r = [...avant];
  for (const x of apres) {
    const i = r.findIndex((y) => y.trim().toLowerCase() === x.trim().toLowerCase() || semblables(y, x));
    if (i >= 0) r[i] = x.length >= r[i].length ? x : r[i]; else r.push(x);
  }
  return r.slice(-12);
}

/** Deux questions sont semblables si elles partagent l'essentiel de leurs mots significatifs. */
export function semblables(a: string, b: string): boolean {
  const mots = (t: string) => new Set(t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter((m) => m.length > 3));
  const x = mots(a), y = mots(b);
  if (!x.size || !y.size) return false;
  const communs = [...x].filter((m) => y.has(m)).length;
  return communs / Math.min(x.size, y.size) >= 0.5;
}

/** Retire d'une liste les éléments désignés (même formulation, ou très proche). */
export function retirerDeListe(l: string[], retires: string[]): string[] {
  return l.filter((x) => !retires.some((r) => r.trim().toLowerCase() === x.trim().toLowerCase() || semblables(x, r)));
}

/** Ce qu'il faut savoir pour proposer une stratégie. Au-delà, l'entretien de découverte s'arrête. */
export const ESSENTIEL: [string, string][] = [
  ["offre", "l'offre et ses prix"], ["segments", "la cible"], ["marches", "la zone"],
  ["capacite_commerciale", "la capacité commerciale"], ["objectifs", "l'objectif chiffré"], ["budget", "le budget marketing"],
  ...BLOQUANTS,
];
export const MAX_QUESTIONS_DECOUVERTE = 9;
export function completude(p: Record<string, unknown> | undefined): { complet: boolean; manquants: string[] } {
  const manquants = ESSENTIEL.filter(([col]) => {
    const v = p?.[col];
    // « Non communiqué », « Inconnu… » ne sont pas des réponses : l'élément manque toujours.
    return Array.isArray(v) ? !v.length : estInconnu(texte(v));
  }).map(([, libelle]) => libelle);
  return { complet: manquants.length === 0, manquants };
}

/** Profil lisible, tel que le directeur le connaît. */
export function profilTexte(p: Record<string, unknown> | undefined, d: Record<string, unknown>): string {
  if (!p) return "Aucun profil.";
  return [
    `Entreprise : ${d.nom}${d.site ? ` (${d.site})` : ""}${d.secteur ? `, secteur ${d.secteur}` : ""}.`,
    `Description initiale : ${p.description || d.presentation || "—"}`,
    `Objectifs exprimés à la création : ${d.objectifs_initiaux || "—"}`,
    `Offre : ${liste(p.offre).join(" ; ") || "à établir"}`,
    `Modèle économique : ${texte(p.modele_economique) || "à établir"}`,
    `Segments : ${liste(p.segments).join(" ; ") || "à établir"}`,
    `Zones : ${liste(p.marches).join(" ; ") || "à établir"}`,
    `Cycle de vente : ${texte(p.cycle_vente) || "à établir"}`,
    `Clients actuels et comment ils ont été gagnés : ${texte(p.clients_actuels) || "à établir"}`,
    `Réseau du propriétaire : ${texte(p.reseau) || "à établir"}`,
    `Valeur d'un client : ${texte(p.valeur_client) || "à établir"}`,
    `Marge : ${texte(p.marge) || "à établir"}`,
    `Capacité de production : ${texte(p.capacite_production) || "à établir"}`,
    `Ce qui fait hésiter un client : ${texte(p.frein_achat) || "à établir"}`,
    `Capacité commerciale : ${texte(p.capacite_commerciale) || "à établir"}`,
    `Contraintes : ${liste(p.contraintes).join(" ; ") || "—"}`,
    `Objectifs : ${texte(p.objectifs) || "à établir"}`,
    `Budget marketing : ${texte(p.budget) || "à établir"}`,
    `Hypothèses à confirmer (ni dites par le propriétaire, ni prouvées : ne jamais les traiter comme des faits) : ${liste(p.hypotheses).join(" ; ") || "—"}`,
    `Questions ouvertes : ${liste(p.questions_ouvertes).join(" ; ") || "—"}`,
    `Profil v${p.version}${p.valide_le ? " validé par le propriétaire" : " non validé"}.`,
  ].join("\n");
}

async function contexteTour(sql: Sql, departementId: string) {
  const [d] = await sql`select d.*, s.nom, s.site, s.presentation from mkt.departements d join hub.societes s on s.code = d.societe_code where d.id = ${departementId}`;
  const [p] = await sql`select * from mkt.profils where departement_id = ${departementId} order by version desc limit 1`;
  const conversation = (await sql`select auteur, contenu, mission_id, cree_le from mkt.messages where departement_id = ${departementId} order by cree_le desc limit 24`).reverse();
  const missions = await sql`
    select m.id, m.cle, m.titre, m.statut, m.motif_statut, m.contexte->>'agent_slug' as agent,
           l.contenu as livrable, l.statut as livrable_statut
    from mkt.missions m
    left join lateral (select contenu, statut from mkt.livrables where mission_id = m.id order by version desc limit 1) l on true
    where m.departement_id = ${departementId} and m.type = 'agent' order by m.cree_le`;
  const evenements = await sql`select id, type, charge, cree_le from mkt.evenements_directeur where departement_id = ${departementId} and traite_le is null order by cree_le`;
  const catalogue = await sql`select a.slug, a.nom, a.specialite from mkt.agents a where a.statut = 'publie' order by a.nom`;
  const enAttente = await sql`
    select m.id, m.titre, m.contexte->>'agent_nom' as agent, mm.contenu->'questions' as questions
    from mkt.missions m join mkt.mission_messages mm on mm.mission_id = m.id and mm.type = 'escalade'
    where m.departement_id = ${departementId} and m.statut = 'waiting'
      and not exists (select 1 from mkt.mission_messages r where r.mission_id = m.id and r.type = 'reponse')`;
  // Questions déjà posées au propriétaire depuis son dernier message : elles attendent sa réponse.
  // (un message libre répond à tout ce qui précède ; le formulaire de réponses ne clôt que les questions qu'il cite).
  const sansReponse = (await questionsOuvertes(sql, departementId)).filter((q) => !q.mission_id).map((q) => q.texte);
  const historique = (await sql`select contenu from mkt.messages where departement_id = ${departementId} and auteur = 'directeur' and mission_id is null`)
    .map((x) => questionsDe(String(x.contenu)));
  const questionsPosees = historique.reduce((n, l) => n + l.length, 0);
  // Toutes les questions déjà posées : une question à laquelle le propriétaire a répondu ne se repose pas.
  const questionsHistorique = historique.flat();
  // Ce que le serveur a refusé aux derniers tours : le directeur ne le retente pas et ne l'annonce pas comme fait.
  const refusRecents = await sql`select distinct on (coalesce(charge->>'titre', charge->>'cle', type), motif) type, coalesce(charge->>'titre', charge->>'cle', '') as objet, motif
    from mkt.decisions where departement_id = ${departementId} and resultat <> 'appliquee' and type in ('creer_mission', 'proposer_sujet')
      and cree_le > now() - interval '3 days' order by coalesce(charge->>'titre', charge->>'cle', type), motif, cree_le desc limit 10`;
  const [strategie] = await sql`select version, statut, contenu, calculs, commentaire_proprietaire from mkt.strategies where departement_id = ${departementId} order by version desc limit 1`;
  const [profilValide] = await sql`select version from mkt.profils where departement_id = ${departementId} and valide_le is not null order by version desc limit 1`;
  const campagnes = await sql`select id, plateforme, nom, statut, motif_statut, jour_simule, duree_jours, simulation, regles_arret from mkt.campagnes where departement_id = ${departementId} order by cree_le`;
  type LigneCampagne = { id: string; plateforme: string; nom: string; statut: string; motif_statut: string | null; jour_simule: number; duree_jours: number; simulation: boolean };
  const totauxCampagnes = await Promise.all((campagnes as unknown as LigneCampagne[]).map(async (x) => ({ ...x, t: await totaux(sql, x.id) })));
  const moyens = await inventaireMoyens(sql, departementId);
  const audience = await mesureDuSite(sql, departementId);
  const entonnoir = await entonnoirReel(sql, departementId);
  const apprentissages = await texteApprentissages(sql, departementId);
  const [analyse] = await sql`select periode, statut, contenu from mkt.analyses where departement_id = ${departementId} order by cree_le desc limit 1`;
  const editorial = await chiffresEditoriaux(sql, departementId);
  const publications = await sql`select titre, url, vues_30j, publie_le from mkt.commandes_editoriales where departement_id = ${departementId} and statut = 'publiee' order by publie_le desc limit 5`;
  return { d, p, conversation, missions, evenements, catalogue, enAttente, sansReponse, questionsPosees, questionsHistorique, refusRecents, strategie, profilValide, campagnes: totauxCampagnes, editorial, publications, moyens, audience, entonnoir, apprentissages, analyse };
}

function resumeLivrable(l: Record<string, unknown> | null): string {
  if (!l) return "";
  const affirmations = (l.affirmations as { enonce: string; statut: string; sources: string[] }[] | undefined) ?? [];
  return [
    `Résumé : ${l.resume}`,
    ...affirmations.slice(0, 12).map((a) => `- [${a.statut}] ${a.enonce}${a.sources?.length ? ` (${a.sources[0]})` : ""}`),
    liste(l.questions_ouvertes).length ? `Questions ouvertes : ${liste(l.questions_ouvertes).join(" ; ")}` : "",
  ].filter(Boolean).join("\n");
}

async function executerTour(ctx: Contexte): Promise<Issue> {
  const sql = connexion();
  const dep = ctx.mission.departement_id;
  // Étapes déterministes d'abord : elles ne dépendent pas du modèle (un tour en échec ne bloque rien).
  await ctx.etape("assurances", { type: "calcul", nom: "stratégie et équipe" }, async () => {
    const [d] = await sql`select d.*, s.nom, s.site, s.presentation from mkt.departements d join hub.societes s on s.code = d.societe_code where d.id = ${dep}`;
    const [p] = await sql`select * from mkt.profils where departement_id = ${dep} order by version desc limit 1`;
    const texteProfil = profilTexte(p as Record<string, unknown>, d);
    const acteur = { type: "directeur" as const, id: ctx.mission.id };
    const strategie = await assurerMissionStrategie(sql, dep, texteProfil, acteur);
    const equipe = await assurerEquipe(sql, dep, texteProfil, acteur);
    return { sortie: { strategie, equipe } };
  });
  const c = await contexteTour(sql, dep);
  const evenementsIds = c.evenements.map((e) => e.id as string);

  const tour = await ctx.etape("decision", { type: "modele", nom: "tour de décision", entree: { evenements: c.evenements.map((e) => e.type) } }, async () => {
    const prompt = [
      `PROFIL\n${profilTexte(c.p, c.d)}`,
      `STATUT DE LA DIRECTION : ${c.d.statut}`,
      (() => {
        const k = completude(c.p);
        const bloquants = manquantsBloquants(c.p);
        if (bloquants.length && c.strategie) return `NOUVELLE STRATÉGIE BLOQUÉE : il manque ${bloquants.join(", ")}. La plateforme pose elle-même cette question sous ton message : ne la pose pas, ne pose pas d'autre question de découverte. Si le propriétaire vient d'y répondre, range sa réponse dans le profil (même « je ne sais pas »).`;
        if (bloquants.length) return `ENTRETIEN DE DÉCOUVERTE : pas de stratégie tant qu'il manque ${bloquants.join(", ")}. Pose ces questions au propriétaire, 3 au plus à la fois, les plus utiles d'abord, y compris si le profil est déjà validé. S'il ne sait pas, range sa réponse telle quelle dans le profil.`;
        const fin = k.complet || c.questionsPosees >= MAX_QUESTIONS_DECOUVERTE;
        return `ENTRETIEN DE DÉCOUVERTE : ${k.complet ? "le profil contient l'essentiel" : `il manque ${k.manquants.join(", ")}`} ; ${c.questionsPosees} question(s) déjà posée(s) sur ${MAX_QUESTIONS_DECOUVERTE}. ${
          c.profilValide ? `Profil v${c.profilValide.version} validé par le propriétaire.` : fin ? "La découverte est TERMINÉE : ne pose plus de question, demande au propriétaire de valider le profil (bouton « Valider le profil »)" + (k.complet ? "." : `, en disant les hypothèses que tu poses pour : ${k.manquants.join(", ")}.`) : "Pose seulement les questions qui comblent l'essentiel manquant."}`;
      })(),
      c.strategie?.statut === "non_aboutie" ? "STRATÉGIE NON ABOUTIE : le travail est ARRÊTÉ, personne ne la refait tant que le propriétaire ne l'a pas demandé. Ne dis jamais que le stratège y travaille. Dis une seule fois ce qui a bloqué et ce qu'il te faudrait, puis tais-toi." : "",
      c.strategie ? `STRATÉGIE v${c.strategie.version} : ${c.strategie.statut}${c.strategie.commentaire_proprietaire ? ` (commentaire du propriétaire : ${c.strategie.commentaire_proprietaire})` : ""}. Entonnoir calculé : ${(c.strategie.calculs as { atteignable?: boolean; raisons?: string[] }).atteignable ? "atteignable" : `non atteignable (${((c.strategie.calculs as { raisons?: string[] }).raisons ?? []).join(" ; ")})`}. La stratégie est rédigée par le Marketing Strategist et se relance automatiquement : ne crée pas toi-même de mission de stratégie.${c.strategie.statut === "validee" && c.strategie.commentaire_proprietaire ? " NOUVELLE VERSION DEMANDÉE par le propriétaire (son commentaire ci-dessus) : elle se lance seule dès que la découverte est complète ; d'ici là la version validée reste en vigueur. Ne dis pas que l'équipe est prête à lancer : dis ce qui manque pour la refaire." : ""}${c.strategie.statut === "validee" ? " Stratégie validée : l'équipe est recrutée automatiquement selon les moyens choisis pour chaque canal (Rédacteur, Expert en génération de prospects, Responsable éditorial, experts des publicités LinkedIn, Google Ads, publicité ChatGPT) ; tu suis leurs livrables et en rends compte." : ""}` : c.profilValide ? "STRATÉGIE : la mission du Marketing Strategist se lance automatiquement à la fin de l'audit." : "",
      `CATALOGUE DES SPÉCIALISTES\n${c.catalogue.map((a) => `- ${a.slug} : ${a.nom}, ${a.specialite}`).join("\n")}`,
      `MISSIONS\n${c.missions.map((m) => `- clé « ${m.cle} » (id ${m.id}) · ${m.agent} · ${m.titre} · statut ${m.statut}${m.motif_statut ? ` (${m.motif_statut})` : ""}${m.livrable ? `\n  Livrable ${m.livrable_statut} :\n  <source url="livrable:${m.cle}">\n${resumeLivrable(m.livrable as Record<string, unknown>)}\n  </source>` : ""}`).join("\n") || "Aucune."}`,
      `CONVERSATION (la plus récente en dernier)\n${c.conversation.map((x) => `${x.auteur === "proprietaire" ? "Propriétaire" : x.auteur === "directeur" ? "Vous" : "Plateforme (annonce déjà faite au propriétaire, avec le lien : inutile de la répéter)"}${x.mission_id ? ` [question pour la mission ${x.mission_id}]` : ""} : ${lireAnnonce(String(x.contenu)).texte}`).join("\n") || "Aucun échange pour l'instant."}`,
      `QUESTIONS DES SPÉCIALISTES EN ATTENTE DE RÉPONSE\n${c.enAttente.map((q) => `- mission_id ${q.id} · ${q.agent} · « ${q.titre} » :\n${(q.questions as string[]).map((x) => `    · ${x}`).join("\n")}`).join("\n") || "Aucune."}\nPour chacune : si le profil ou la conversation contiennent la réponse (même partielle), transmets-la dans reponses_agents avec le mission_id exact ; sinon, pose la question au propriétaire (questions_au_proprietaire). Une mission en attente reste bloquée tant que tu ne lui réponds pas.`,
      c.sansReponse.length ? `QUESTIONS DÉJÀ POSÉES AU PROPRIÉTAIRE, SANS RÉPONSE POUR L'INSTANT\n${c.sansReponse.map((q) => `- ${q}`).join("\n")}\nNe les repose pas : il les a sous les yeux. Ne pose une question que si elle est nouvelle et utile.` : "",
      c.refusRecents.length ? `DÉCISIONS REFUSÉES PAR LA PLATEFORME À TES DERNIERS TOURS (ne les retente pas telles quelles ; ne dis jamais qu'elles sont faites)\n${c.refusRecents.map((r) => `- ${r.type === "proposer_sujet" ? "sujet" : "mission"} « ${r.objet} » : ${r.motif}`).join("\n")}` : "",
      c.strategie && c.questionsHistorique.length ? `QUESTIONS DÉJÀ POSÉES AU PROPRIÉTAIRE (toutes, réponse reçue ou non : ne les repose pas, même reformulées ; sa réponse est dans la conversation)\n${c.questionsHistorique.slice(-15).map((q) => `- ${q}`).join("\n")}` : "",
      c.campagnes.length ? `CAMPAGNES (${c.campagnes.some((x) => x.simulation) ? "SIMULATION : ces chiffres viennent du simulateur, pas de la plateforme réelle ; dis-le" : "réelles"})\n${c.campagnes.map((x) => `- [${x.plateforme}] « ${x.nom} » : ${x.statut}${x.motif_statut ? ` (${x.motif_statut})` : ""}, jour ${x.jour_simule}/${x.duree_jours}, dépense ${x.t.depense_eur} €, ${x.t.leads} leads dont ${x.t.leads_qualifies} qualifiés, coût par lead ${x.t.cout_par_lead_eur ?? "—"} €, taux de clic ${x.t.ctr_pct ?? "—"} %`).join("\n")}\nLes campagnes proposées attendent l'approbation de dépense du propriétaire (onglet Campagnes). Les règles d'arrêt s'appliquent seules.` : "",
      (c.editorial.proposees + c.editorial.en_cours + c.editorial.a_relire + c.editorial.publiees + c.editorial.erreurs) ? `ÉDITORIAL (la Rédaction produit et publie ; tu commandes les sujets du calendrier approuvé)\n- sujets à approuver par le propriétaire : ${c.editorial.proposees} (onglet Contenus)\n- en production : ${c.editorial.en_cours} ; à relire dans la Rédaction : ${c.editorial.a_relire} ; publiés : ${c.editorial.publiees} ; en erreur : ${c.editorial.erreurs}${c.publications.length ? `\nDernières publications :\n${c.publications.map((x) => `- « ${x.titre} »${x.url ? ` ${x.url}` : ""}${x.vues_30j != null ? `, ${x.vues_30j} vues sur 30 jours` : ", audience non mesurée par article"}`).join("\n")}` : ""}` : "",
      `AUDIENCE DU SITE\n${texteMesure(c.audience)}`,
      `LEADS\n${texteEntonnoir(c.entonnoir)}\nLes rendez-vous, démos et clients sont mis à jour par le propriétaire dans l'onglet Leads.`,
      c.analyse ? `DERNIÈRE ANALYSE DE PERFORMANCE (${c.analyse.periode}, ${c.analyse.statut === "proposee" ? "réallocations à approuver par le propriétaire dans Résultats" : c.analyse.statut}) : ${(c.analyse.contenu as { resume?: string }).resume ?? ""}` : "",
      c.apprentissages,
      `PLAFONDS PUBLICITAIRES DU MOIS (dépense réelle)\n${await textePlafonds(sql, dep)}\nplafonds_pub : seulement si un changement est utile (freiner une régie qui dérape, redistribuer vers celle qui convertit), avec le motif ; sinon liste vide.`,
      `MOYENS DE TON ÉQUIPE (ta boîte à outils : tu choisis, avec le stratège, ceux que la cible et la stratégie justifient ; un moyen non connecté se recommande au propriétaire, il ne s'utilise pas)\n${texteMoyens(c.moyens)}`,
      `ÉVÉNEMENTS NOUVEAUX\n${c.evenements.map((e) => `- ${e.type} ${JSON.stringify(e.charge)}`).join("\n") || "Aucun."}`,
      c.strategie ? `QUESTIONS (découverte faite) : ${MAX_QUESTIONS_HORS_DECOUVERTE} au plus, et seulement si sans sa réponse tu ne peux pas décider. Sinon aucune : ton message se termine sans question. Si le propriétaire te laisse le choix (« je te laisse définir », « je m'adapterai »), décide toi-même et dis ce que tu as décidé.` : "",
      "CE QUI EST FAIT : la plateforme écrit elle-même, sous ton message, les missions lancées, les sujets proposés et ce qu'elle a refusé, avec la raison. N'écris donc jamais « je lance », « je briefe », « je transmets » ni « c'est en cours » : dis ce que tu décides et pourquoi.",
      `SUJETS ÉDITORIAUX (étude de cas, article demandé par le propriétaire) : sujets_editoriaux, 2 au plus. Ils sont proposés au propriétaire dans l'onglet Contenus puis, approuvés, partent à la Rédaction qui les écrit. Dans elements, recopie les faits exacts à utiliser (chiffres, dates, source, conditions de publication comme l'anonymat d'un client) : la Rédaction ne lit pas cette conversation. La Rédaction ne se missionne pas comme un spécialiste.`,
      "Si le propriétaire n'a rien écrit depuis ton dernier message, ton message est un court point d'étape (ce qui a changé), sans répéter ce que tu as déjà dit. Décide maintenant. Champs sans objet : chaînes vides et listes vides. profil_maj : uniquement ce que le propriétaire ou un livrable t'a appris (jamais « à établir »). Tes questions au propriétaire vont dans questions_au_proprietaire, pas dans le profil.",
    ].join("\n\n");
    const r = await llm().json<Tour>({ systeme: `${DIRECTEUR()}\n\n${REGLE_SOURCES}`, schema: SCHEMA_TOUR, maxTokens: 4000, prioritaire: true, relecture: "direct", messages: [{ role: "user", content: prompt }] });
    return { sortie: r.data, jetons: r.jetons, modele: r.modele };
  });

  // Bilan des campagnes terminées : hypothèses du plan confrontées aux résultats (marqués simulation le cas échéant).
  // Une campagne arrêtée par une règle est finie aussi (son reliquat est libéré) : elle a son bilan.
  for (const e of c.evenements.filter((x) => x.type === "campagne_terminee" || x.type === "campagne_alerte")) {
    const cid = (e.charge as { campagne_id: string }).campagne_id;
    const [deja] = await sql`select 1 from mkt.apprentissages where campagne_id = ${cid}`;
    if (deja) continue;
    const [camp] = await sql`select c.*, (select l.contenu->'donnees'->'hypotheses' from mkt.livrables l where l.mission_id = c.mission_id order by l.version desc limit 1) as hypotheses
                             from mkt.campagnes c where c.id = ${cid}`;
    const t = await totaux(sql, cid);
    const bilan = await ctx.etape(`bilan:${cid}`, { type: "modele", nom: "bilan de campagne" }, async () => {
      const r = await llm().json<{ ce_qui_a_fonctionne: string[]; ce_qui_na_pas_fonctionne: string[]; incertain: string[]; recommandations: string[] }>({
        systeme: `${DIRECTEUR()}\n\nTu fais le bilan d'une campagne terminée : compare les hypothèses du plan aux résultats chiffrés, sans inventer de chiffre. ${camp.simulation ? "Les résultats viennent du SIMULATEUR : dis-le, ce n'est pas une preuve de marché." : ""}`,
        schema: obj({ ce_qui_a_fonctionne: arr(S, 5), ce_qui_na_pas_fonctionne: arr(S, 5), incertain: arr(S, 5), recommandations: arr(S, 5) }), maxTokens: 1500, prioritaire: true, relecture: "direct",
        messages: [{ role: "user", content: `Campagne « ${camp.nom} » (${camp.objectif}), ${camp.duree_jours} jours prévus, ${Number(camp.budget_quotidien_cents) / 100} €/jour.\nFin : ${camp.statut === "terminee" ? "durée atteinte" : `arrêtée au jour ${camp.jour_simule} — ${camp.motif_statut}`} (cause exacte, ne la devine pas).\nCiblage : ${JSON.stringify(camp.ciblage)}\nHypothèses du plan : ${JSON.stringify(camp.hypotheses ?? [])}\nRésultats : ${JSON.stringify(t)}` }],
      });
      return { sortie: r.data, jetons: r.jetons, modele: r.modele };
    });
    await sql`insert into mkt.apprentissages (departement_id, campagne_id, bilan, issu_de_simulation) values (${dep}, ${cid}, ${sql.json({ ...bilan, totaux: t } as never)}, ${camp.simulation})`;
    await journaliser(sql, { departementId: dep, acteurType: "directeur", acteurId: ctx.mission.id, action: "campagne.bilan", cibleType: "campagne", cibleId: cid });
  }

  await appliquer(sql, ctx.mission.id, dep, tour, c, evenementsIds);
  return { statut: "succeeded", resultat: { missions: tour.missions.length, message: !!tour.message_proprietaire.trim() } };
}

/** Applique les décisions d'un tour, chacune contrôlée et journalisée. Exportée pour les tests. */
export async function appliquer(sql: Sql, tourId: string, dep: string, tour: Tour, c: Awaited<ReturnType<typeof contexteTour>>, evenementsIds: string[]) {
  const directeur = { type: "directeur" as const, id: tourId };
  const decision = (tx: postgres.TransactionSql | Sql, type: string, charge: unknown, resultat: string, motif?: string, justification?: string) =>
    tx`insert into mkt.decisions (departement_id, tour_id, type, charge, justification, resultat, motif)
       values (${dep}, ${tourId}, ${type}, ${tx.json(charge as never)}, ${justification ?? null}, ${resultat}, ${motif ?? null})`;

  // Idempotence : un tour rejoué après panne n'applique pas deux fois ses décisions.
  const [deja] = await sql`select 1 from mkt.decisions where tour_id = ${tourId} limit 1`;
  if (deja) return;
  // Le message part en dernier : ce qui a été fait ou refusé y est écrit par le code, pas raconté par le modèle.
  let message: { annonce: string; rapport: string; questions: string[]; validation: string } | null = null;
  const fait: string[] = [], nonFait: string[] = [];
  const nomAgent = (slug: string) => (c.catalogue.find((a) => a.slug === slug)?.nom as string | undefined) ?? slug;

  await sql.begin(async (tx) => {
    // ── Profil ──
    const pm = tour.profil_maj;
    const champs: Record<string, unknown> = {};
    const garder = (l: string[]) => l.map((x) => sansMarqueur(x)).filter(utile);
    // Les listes s'enrichissent : ce qui était acquis (offre et prix établis par un audit…) n'est
    // pas perdu quand le directeur ajoute un élément. Les questions ouvertes, elles, sont remplacées.
    const actuel = (c.p ?? {}) as Record<string, unknown>;
    // Ce qui s'est révélé faux sort du profil : une liste qui ne fait que s'enrichir garderait l'erreur.
    const retires = garder(pm.a_retirer ?? []);
    if (retires.length) for (const col of ["offre", "segments", "marches", "contraintes", "hypotheses"] as const) {
      const avant = liste(actuel[col]), apres = retirerDeListe(avant, retires);
      if (apres.length !== avant.length) { champs[col] = apres; actuel[col] = apres; }
    }
    for (const [k, col] of [["offre", "offre"], ["segments", "segments"], ["zones", "marches"], ["contraintes", "contraintes"], ["hypotheses", "hypotheses"], ["questions_ouvertes", "questions_ouvertes"]] as const) {
      const l = garder(pm[k] ?? []);
      if (!l.length) continue;
      champs[col] = col === "questions_ouvertes" ? l : fusionnerListes(liste(actuel[col]), l);
    }
    for (const k of ["modele_economique", "cycle_vente", "valeur_client", "capacite_commerciale", "objectifs", "budget", "clients_actuels", "reseau", "marge", "capacite_production", "frein_achat"] as const) {
      const v = pm[k] ?? "";
      if (utile(v)) champs[k] = { texte: sansMarqueur(v) };
    }
    // Verdicts du propriétaire sur les hypothèses (formulaire « Vos réponses ») : appliqués par le code.
    const reponsesRecentes = (await tx`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'proprietaire'
      and cree_le > coalesce((select max(cree_le) from mkt.messages where departement_id = ${dep} and auteur = 'directeur'), '-infinity')`).map((x) => String(x.contenu));
    const hypAvant = liste((champs.hypotheses ?? actuel.hypotheses) as unknown);
    const hypApres = appliquerVerdicts(hypAvant, reponsesRecentes);
    if (JSON.stringify(hypApres) !== JSON.stringify(hypAvant)) champs.hypotheses = hypApres;
    // Pas de nouvelle version pour une différence de ponctuation ou une valeur identique.
    const pareil = (a: unknown, b: unknown) => JSON.stringify(a ?? null).replace(/[\s.,;:!]+/g, "").toLowerCase() === JSON.stringify(b ?? null).replace(/[\s.,;:!]+/g, "").toLowerCase();
    for (const k of Object.keys(champs)) if (pareil(champs[k], actuel[k])) delete champs[k];
    if (Object.keys(champs).length) {
      const p = c.p as Record<string, unknown> | undefined;
      const fusion = { ...(p ?? {}), ...champs } as Record<string, unknown>;
      const cols = ["description", "offre", "modele_economique", "marches", "segments", "cycle_vente", "valeur_client", "capacite_commerciale", "contraintes", "questions_ouvertes", "objectifs", "budget", "clients_actuels", "reseau", "marge", "capacite_production", "frein_achat", "hypotheses"];
      if (p && !p.valide_le && p.cree_par_type === "directeur") {
        for (const col of cols.filter((x) => x in champs)) {
          await tx`update mkt.profils set ${tx(col)} = ${tx.json(fusion[col] as never)} where id = ${p.id as string}`;
        }
      } else {
        const v = ((p?.version as number) ?? 0) + 1;
        const valeurs = Object.fromEntries(cols.map((col) => [col, col === "description" ? (fusion.description ?? null) : tx.json((fusion[col] ?? (["offre", "marches", "segments", "contraintes", "questions_ouvertes", "hypotheses"].includes(col) ? [] : {})) as never)]));
        await tx`insert into mkt.profils ${tx({ departement_id: dep, version: v, cree_par_type: "directeur", cree_par_id: tourId, ...valeurs } as never)}`;
      }
      await decision(tx, "mettre_a_jour_profil", champs, "appliquee");
    }

    // ── Message au propriétaire : le texte, puis les questions numérotées (posées dans le message, pas seulement notées) ──
    // Fin de la découverte : profil essentiel connu, ou plafond de questions atteint, ou profil validé.
    const apres = { ...((c.p ?? {}) as Record<string, unknown>), ...champs };
    const k = completude(apres);
    const bloquants = manquantsBloquants(apres);
    const decouverteFinie = !bloquants.length && (k.complet || c.questionsPosees >= MAX_QUESTIONS_DECOUVERTE || !!c.profilValide);
    // Hors découverte (stratégie établie) : une question au plus, jamais une question déjà posée, même répondue.
    // Stratégie à refaire et réponses obligatoires manquantes : c'est le code qui les demande (le modèle
    // a montré qu'il préfère poser d'autres questions et laisser la stratégie bloquée sans le dire).
    const questionBloquante = c.strategie && bloquants.length
      ? `Pour refaire la stratégie, il me manque encore ${bloquants.join(" et ")}. Pouvez-vous me répondre ? Une estimation suffit.` : "";
    const exigee = questionBloquante && !c.sansReponse.some((x) => x === questionBloquante) ? [questionBloquante] : [];
    const plafondQuestions = c.strategie ? MAX_QUESTIONS_HORS_DECOUVERTE : bloquants.length ? 3 : Math.max(0, Math.min(3, MAX_QUESTIONS_DECOUVERTE - c.questionsPosees));
    const questions = decouverteFinie && !c.strategie ? [] : [...exigee, ...tour.questions_au_proprietaire.map((q) => q.trim().replace(/^\d+\s*[.)-]\s*/, "")).filter(utile)
      .filter((q) => !c.sansReponse.some((x) => semblables(x, q)))
      .filter((q) => (!c.strategie && !!bloquants.length) || !c.questionsHistorique.some((x) => semblables(x, q)))
      .filter((q) => !exigee.some((x) => semblables(x, q)))
      .slice(0, plafondQuestions)];
    if (decouverteFinie && !c.strategie && tour.questions_au_proprietaire.length) {
      await decision(tx, "poser_questions", { retirees: tour.questions_au_proprietaire.length }, "refusee_politique", "découverte terminée : validation du profil attendue");
    } else if (questions.length - exigee.length < tour.questions_au_proprietaire.length) {
      await decision(tx, "poser_questions", { retirees: tour.questions_au_proprietaire.length - (questions.length - exigee.length) }, "refusee_politique", "questions déjà posées (avec ou sans réponse) ou au-delà du plafond");
    }
    if (exigee.length) await decision(tx, "poser_questions", { question: exigee[0] }, "appliquee", "réponses obligatoires manquantes pour refaire la stratégie");
    // Demande de validation du profil, une seule fois, quand la découverte est finie.
    const [demandee] = await tx`select 1 from mkt.decisions where departement_id = ${dep} and type = 'demander_validation_profil'`;
    let validation = "";
    // Plafond de questions atteint alors qu'il manque un élément essentiel (le budget, souvent) : le code le
    // demande, une fois, avant de proposer la validation. Sinon le directeur dirait « j'ai ce qu'il me faut » à tort.
    const finale = `Dernière question avant la stratégie : ${k.manquants.join(", ")} ? Une estimation suffit ; si vous ne savez pas, dites-le et je poserai une hypothèse écrite.`;
    const finaleDejaPosee = c.questionsHistorique.some((q) => q.startsWith("Dernière question avant la stratégie"));
    if (decouverteFinie && !c.profilValide && !demandee && !k.complet && !finaleDejaPosee && !questions.length) {
      questions.push(finale);
      await decision(tx, "poser_questions", { question: finale }, "appliquee", "éléments essentiels manquants à la fin de la découverte");
    } else if (decouverteFinie && !c.profilValide && !demandee) {
      validation = k.complet
        ? "J'ai ce qu'il me faut pour préparer la stratégie. Relisez le profil et cliquez sur « Valider le profil » (dans « À vous ») : je lancerai alors la stratégie."
        : `Je n'ai pas encore ${k.manquants.join(", ")} : je poserai des hypothèses explicites. Relisez le profil et cliquez sur « Valider le profil » (dans « À vous ») pour que je lance la stratégie.`;
      await decision(tx, "demander_validation_profil", { manquants: k.manquants }, "appliquee");
    }
    // Rapport hebdomadaire : les chiffres sont écrits par le code, jamais par le modèle.
    const evRapport = c.evenements.find((e) => e.type === "rapport_hebdo");
    let rapport = "";
    if (evRapport) {
      const [r] = await tx`select chiffres from mkt.rapports where id = ${(evRapport.charge as { rapport_id: string }).rapport_id}`;
      if (r) rapport = texteRapport(r.chiffres as Record<string, unknown>);
    }
    // Deux tours rapprochés (ex. validation du profil et fin d'audit à quelques secondes) voient le même
    // état : le second ne répète pas au propriétaire ce que le premier vient de lui dire.
    let annonce = sansStrategieImaginaire(sansActionAnnoncee(sansFaisabiliteContraire(tour.message_proprietaire.trim(), c.strategie?.calculs as { atteignable?: boolean } | undefined)),
      (await tx`select 1 from mkt.strategies where departement_id = ${dep} and statut = 'proposee'`).length > 0);
    if (annonce.split(/\s+/).length >= 8) { // un accusé de réception court peut légitimement se répéter
      const [dernier] = await tx`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'directeur' and cree_le > now() - interval '15 minutes' order by cree_le desc limit 1`;
      if (dernier && proximite(annonce, String(dernier.contenu)) >= 0.6) annonce = "";
    }
    // Questions encore ouvertes et rien de nouveau à demander : le directeur renvoie à « À vous », sans les reposer.
    // Une seule fois par réponse du propriétaire (pas à chaque fin d'étude), et seulement pendant la découverte.
    if (!questions.length && c.sansReponse.length && !c.profilValide && !c.strategie && annonce && c.evenements.some((e) => e.type === "message_proprietaire")) {
      validation = [`Il reste ${c.sansReponse.length} question${c.sansReponse.length > 1 ? "s" : ""} sans réponse dans « À vous » : répondez-y si vous le pouvez, ou validez le profil tel quel (je poserai des hypothèses écrites).`, validation].filter(Boolean).join("\n\n");
    }
    message = { annonce, rapport, questions, validation };
  });

  // ── Missions ──
  const existantes = new Map(c.missions.map((m) => [m.cle as string, m.id as string]));
  const profil = profilTexte(((await sql`select * from mkt.profils where departement_id = ${dep} order by version desc limit 1`)[0]) as Record<string, unknown>, c.d);
  const aCreer = tour.missions.filter((m) => m.cle.trim());
  // Ordre : d'abord celles sans dépendance nouvelle, pour que les dépendances par clé se résolvent.
  aCreer.sort((a, b) => a.depend_de.length - b.depend_de.length);
  for (const m of aCreer) {
    const cle = m.cle.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 60);
    if (existantes.has(cle)) {
      const ex = c.missions.find((x) => x.cle === cle);
      nonFait.push(`« ${m.titre} » : déjà demandée${ex?.statut === "succeeded" ? " et terminée" : ex ? " et en cours" : " à ce tour"}, pas relancée`);
      await decision(sql, "creer_mission", m, "refusee_politique", `mission « ${cle} » déjà lancée`, m.justification); continue;
    }
    // Même travail demandé sous une autre clé (le modèle oublie qu'il l'a déjà fait faire) : pas relancé.
    const pareille = c.missions.find((x) => x.agent === m.agent && !["failed", "cancelled"].includes(String(x.statut)) && proximite(String(x.titre), m.titre) >= 0.4);
    if (pareille) {
      nonFait.push(`« ${m.titre} » : déjà ${pareille.statut === "succeeded" ? "faite" : "en cours"} (« ${pareille.titre} »), pas relancée`);
      await decision(sql, "creer_mission", m, "refusee_politique", `mission semblable déjà lancée : « ${pareille.titre} » (${pareille.statut})`, m.justification); continue;
    }
    if (m.agent === "marketing-strategist") { await decision(sql, "creer_mission", m, "refusee_politique", "la stratégie se lance automatiquement après validation du profil et fin de l'audit", m.justification); continue; }
    // Les experts d'exécution (régies, éditorial, analyse) ne se recrutent que par la stratégie validée
    // (moyens choisis par canal) ou par le pilotage : jamais hors stratégie.
    if (["linkedin-ads-expert", "google-ads-expert", "chatgpt-ads-expert", "editorial-manager", "performance-analyst", "copywriter", "lead-generation-expert"].includes(m.agent)) {
      nonFait.push(`« ${m.titre} » : le ${nomAgent(m.agent)} ne travaille que sur les canaux de la stratégie validée, pas sur demande ponctuelle`);
      await decision(sql, "creer_mission", m, "refusee_politique", "ce spécialiste est recruté automatiquement selon les moyens retenus par la stratégie validée ; pour un nouveau moyen, proposez au propriétaire de modifier la stratégie", m.justification); continue;
    }
    const v = await versionPubliee(m.agent, sql);
    if (!v) {
      nonFait.push(`« ${m.titre} » : aucun spécialiste « ${m.agent} » dans l'équipe`);
      await decision(sql, "creer_mission", m, "refusee_politique", `agent « ${m.agent} » absent du catalogue${m.agent.includes("redaction") ? " ; pour la Rédaction, propose un sujet (sujets_editoriaux)" : ""}`, m.justification); continue;
    }
    const inconnues = m.depend_de.filter((x) => !existantes.has(x.trim().toLowerCase()));
    if (inconnues.length) {
      nonFait.push(`« ${m.titre} » : dépend d'un travail qui n'existe pas`);
      await decision(sql, "creer_mission", m, "refusee_politique", `dépendance inconnue : ${inconnues.join(", ")}`, m.justification); continue;
    }
    const brief: Brief = { objectif: m.objectif, perimetre: m.perimetre, questions_cles: m.questions_cles, criteres: m.criteres, contexte_entreprise: profil };
    const [aff] = await sql`insert into mkt.affectations (departement_id, agent_version_id, objet, justification)
                            values (${dep}, ${v.id}, ${m.titre}, ${m.justification || null}) returning id`;
    const id = await creerMission({
      departementId: dep, type: "agent", titre: m.titre, cle, affectationId: aff.id,
      brief: brief as unknown as Record<string, unknown>, criteres: m.criteres, outils: v.outils,
      contexte: { agent_version_id: v.id, agent_slug: v.slug, agent_nom: v.nom, agent_version: v.version },
      plafonds: { pas: v.plafonds.pas, jetons: v.plafonds.jetons, duree_s: v.plafonds.duree_s },
      dependDe: m.depend_de.map((x) => existantes.get(x.trim().toLowerCase())!), enFile: true, acteur: directeur,
    }, sql);
    existantes.set(cle, id);
    await poster(sql, { id, departement_id: dep }, "directeur", "brief", "brief", { ...brief, justification: m.justification });
    await decision(sql, "creer_mission", { ...m, cle, mission_id: id }, "appliquee", undefined, m.justification);
    fait.push(`Travail confié au ${v.nom} : « ${m.titre} »`);
  }

  // ── Réponses aux questions des agents ──
  for (const r of tour.reponses_agents) {
    const [mission] = await sql`select id, departement_id, statut from mkt.missions where id::text = ${r.mission_id} and departement_id = ${dep}`;
    if (!mission || mission.statut !== "waiting" || !r.reponse.trim()) {
      await decision(sql, "transmettre_reponse", r, "refusee_politique", "mission introuvable ou pas en attente");
      continue;
    }
    await poster(sql, { id: mission.id, departement_id: dep }, "directeur", "reponse", `reponse:${tourId}`, { reponse: r.reponse.trim() });
    await transition(sql, mission.id, "queued", directeur, "réponse transmise par le directeur", "waiting");
    await reveillerMission(mission.id);
    await decision(sql, "transmettre_reponse", r, "appliquee");
  }

  // ── Plafonds publicitaires : ajustés sous le maximum du propriétaire ──
  for (const p of tour.plafonds_pub ?? []) {
    if (!PORTEES.includes(p.regie)) continue;
    try {
      const r = await reglerPlafond(sql, dep, p.regie, { courantEur: p.montant_mensuel_eur, motif: p.motif }, directeur);
      await decision(sql, "regler_plafond_pub", p, "appliquee", r, p.motif);
    } catch (e) {
      nonFait.push(`plafond ${p.regie === "toutes" ? "publicitaire" : p.regie.replace("_", " ")} non modifié : ${(e as Error).message}`);
      await decision(sql, "regler_plafond_pub", p, "refusee_politique", (e as Error).message, p.motif);
    }
  }

  // ── Sujets commandés par le directeur : proposés au propriétaire (onglet Contenus), comme le calendrier ──
  for (const [i, s] of (tour.sujets_editoriaux ?? []).entries()) {
    const titre = sansMarqueur(s.titre ?? "").trim(), elements = (s.elements ?? "").trim();
    if (!titre) continue;
    const refuser = async (motif: string, pourLui: string) => { nonFait.push(`sujet « ${titre} » : ${pourLui}`); await decision(sql, "proposer_sujet", { ...s, titre }, "refusee_politique", motif); };
    const [validee] = await sql`select 1 from mkt.strategies where departement_id = ${dep} and statut = 'validee' limit 1`;
    if (!validee) { await refuser("aucune stratégie validée", "pas de commande à la Rédaction avant une stratégie validée"); continue; }
    if (!elements) { await refuser("elements vide : la Rédaction ne lit pas la conversation", "il manque les faits à donner à la Rédaction"); continue; }
    const defauts = defautsAllegations(`${titre}\n${s.angle}\n${elements}`);
    if (defauts.length) { await refuser(defauts.join(" ; "), defauts.join(" ; ")); continue; }
    const existants = await sql`select titre from mkt.commandes_editoriales where departement_id = ${dep} and statut <> 'refusee'`;
    const proche = existants.find((x) => proximite(String(x.titre), titre) >= 0.5);
    if (proche) { await refuser(`trop proche de « ${proche.titre} »`, `déjà proposé ou commandé (« ${proche.titre} »)`); continue; }
    const cx = await connexionRedaction(sql, dep);
    await sql`insert into mkt.commandes_editoriales (departement_id, connexion_id, cle, semaine, titre, angle, pourquoi, canal, segment, formats, indicateur)
              values (${dep}, ${cx.id}, ${`bh-dir-${tourId.slice(0, 8)}-${i + 1}`}, 1, ${titre}, ${s.angle || titre}, ${elements},
                      ${"Rédaction (demande du directeur)"}, ${s.segment || null}, ${[]}, ${"demandes de diagnostic"})`;
    await decision(sql, "proposer_sujet", { ...s, titre }, "appliquee");
    fait.push(`Sujet proposé à la Rédaction, à approuver dans l'onglet Contenus : « ${titre} »`);
  }

  // ── Travaux terminés depuis le dernier tour : dits par le code (les livrables de recherche ne sont pas annoncés ailleurs) ──
  const termines: string[] = [];
  for (const e of c.evenements.filter((x) => x.type === "mission_terminee")) {
    const ch = e.charge as { mission_id: string; titre: string; agent: string; accepte: boolean };
    // Stratégie relue et renvoyée : c'est le code qui le dit (le modèle l'annonçait « arrivée dans l'onglet »).
    if (ch.agent === "marketing-strategist" && !ch.accepte) { termines.push("La stratégie rédigée n'a pas passé la relecture : elle n'est pas encore dans l'onglet Stratégie. Je la fais reprendre, ou je vous soumets la meilleure version avec ses réserves."); continue; }
    if (!["market-researcher", "business-analyst", "competitor-analyst"].includes(ch.agent)) continue;
    const [l] = await sql`select contenu->>'resume' as resume, revue from mkt.livrables where mission_id = ${ch.mission_id} order by version desc limit 1`;
    const revue = (l?.revue ?? {}) as { synthese?: string; a_corriger?: string[] };
    const essentiel = phrases(revue.synthese || l?.resume || "", 320);
    termines.push(ch.accepte
      ? `« ${ch.titre} » (${nomAgent(ch.agent)}) : terminé et validé.${essentiel ? ` ${essentiel}` : ""}`
      : `« ${ch.titre} » (${nomAgent(ch.agent)}) : terminé, mais la relecture ne l'a pas validé${revue.a_corriger?.[0] ? ` (${phrases(revue.a_corriger[0], 200)})` : ""} : à prendre avec prudence.${essentiel ? ` Ce qui en ressort : ${essentiel}` : ""}`);
  }

  // ── Spécialistes arrêtés avant la fin (limite de travail, accès…) : dit au propriétaire par le code ──
  for (const e of c.evenements.filter((x) => x.type === "mission_bloquee")) {
    const ch = e.charge as { titre: string; agent: string | null; motif: string };
    const motif = /plafond|durée maximale/.test(ch.motif) ? "il a atteint sa limite de travail avant d'avoir fini"
      : /^LLM/.test(ch.motif) ? "le modèle a rendu plusieurs fois une réponse inutilisable" : ch.motif;
    if (ch.agent === "marketing-strategist") {
      const [n] = await sql`select count(*)::int as n from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'marketing-strategist' and statut in ('blocked', 'failed')
                             and cree_le > coalesce((select max(cree_le) from mkt.strategies where departement_id = ${dep}), '-infinity')`;
      await annoncer(sql, dep, n.n < 2
        ? `Le Stratège marketing s'est arrêté (${motif}). Je relance la stratégie une fois, automatiquement : vous n'avez rien à faire, elle arrivera dans l'onglet Stratégie.`
        : `Le Stratège marketing s'est arrêté une deuxième fois (${motif}). Je ne relance plus de moi-même : écrivez-moi dans la conversation (par exemple « réessaie ») et je la relancerai.`, "strategie", "Stratégie");
    } else {
      await annoncer(sql, dep, `${nomAgent(ch.agent ?? "")} s'est arrêté sur « ${ch.titre} » (${motif}). Je ne le relance pas de moi-même : dites-moi dans la conversation s'il faut le refaire.`, "direction", "En parler");
    }
  }

  // ── Message au propriétaire ──
  if (message) {
    const m = message as { annonce: string; rapport: string; questions: string[]; validation: string };
    const bloc = (titre: string, l: string[]) => (l.length ? `${titre}\n${l.map((x) => `- ${x}`).join("\n")}` : "");
    // La Rédaction « missionnée » à tort alors que le sujet lui est bien proposé : rien à signaler au propriétaire.
    if (fait.some((x) => x.startsWith("Sujet proposé"))) nonFait.splice(0, nonFait.length, ...nonFait.filter((x) => !/aucun spécialiste « [^»]*r[ée]dac/i.test(x)));
    const corps = [m.annonce, m.rapport, bloc("Terminé :", termines), bloc("Fait :", fait), bloc("Pas fait :", nonFait),
      m.questions.length ? m.questions.map((q, i) => `${i + 1}. ${q}`).join("\n") : "", m.validation].filter(Boolean).join("\n\n");
    if (corps) await sql`insert into mkt.messages (departement_id, auteur, auteur_id, contenu) values (${dep}, 'directeur', ${tourId}, ${corps})`;
  }

  // ── Statut de la direction ──
  if (aCreer.length && c.d.statut === "discovery") {
    await sql`update mkt.departements set statut = 'audit', maj_le = now() where id = ${dep}`;
    await journaliser(sql, { departementId: dep, acteurType: "directeur", acteurId: tourId, action: "departement.audit_lance" });
  }

  // ── Stratégie : lancée (ou relancée sur demande de modifications) dès que les conditions sont réunies ──
  const sid = await assurerMissionStrategie(sql, dep, profil, directeur);
  if (sid) await decision(sql, "creer_mission", { agent: "marketing-strategist", mission_id: sid }, "appliquee", undefined, "profil validé et audit terminé");
  // ── Équipe : recrutée selon les canaux de la stratégie validée (une fois par version) ──
  for (const id of await assurerEquipe(sql, dep, profil, directeur)) {
    await decision(sql, "recruter", { mission_id: id }, "appliquee", undefined, "canaux de la stratégie validée");
  }

  if (evenementsIds.length) await sql`update mkt.evenements_directeur set traite_le = now(), traite_par = ${tourId} where id = any(${evenementsIds})`;
}

enregistrerExecuteur("tour_directeur", executerTour);
