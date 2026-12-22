import { createHash } from "node:crypto";
import type postgres from "postgres";
import { sysSql, withDepartement } from "../db";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CATALOGUE, SCHEMA_CADRAGE, obj, arr, schemaAnalyse, schemaConstats, schemaDonnees, type VersionAgent } from "./catalogue";
import { annoncerEchecEquipe, annoncerLivrable } from "./annonces";
import { controler, normaliserUrl, rectifier, sansReferencesInternes, surSonSite, type Livrable, type ResultatControle } from "./controles";
import { llm, REGLE_SOURCES, type Message } from "./llm";
import { definitions, outil } from "./outils";
import { ErreurBloquante, ErreurDefinitive, enregistrerExecuteur, type Contexte, type Issue } from "./orchestrateur";
import { signaler } from "./evenements";
import { alignerCiblagesLinkedin, alignerValidationLinkedin, controlerPlanGoogle, controlerPlanLinkedin, controlerValidationCanaux, type MesureEnregistree } from "./controles-mesures";
import { controlerStrategie, montantMensuel, proposerStrategie, rectifierFaisabilite, reprendreManquants, reperesEntonnoir, sansDoublons, tauxSansRelevement, type DonneesStrategie, type Entonnoir } from "./strategie";
import { ESSAIS_EQUIPE, controlerCible, controlerContenus, enregistrerContenus, enregistrerPropositionCible } from "./equipe";
import { controlerPlan, plafondCanal, proposerCampagnes } from "./campagnes";
import { PLATEFORME_DU_SPECIALISTE } from "./plateformes";
import { controlerCalendrier, proposerCalendrier, type EtatMedia } from "./redaction";
import { controlerMoyens, type Moyen } from "./moyens";
import { controlerAnalyse, enregistrerAnalyse, type FaitsPerformance } from "./analyse";
import { questionsDesContradictions, releverContradictions, type Contradiction } from "./contradictions";

/**
 * Runtime d'un spécialiste : le protocole de brief (PROJECT_ARCHITECTURE.md §6.3).
 *
 *   brief → cadrage (l'agent reformule, planifie, pose ses questions)
 *         → validation du cadrage par le directeur (consignes, réponses, ou question remontée au propriétaire)
 *         → exécution avec outils réels (chaque appel vérifié et enregistré)
 *         → livrable → contrôles programmatiques → révision si besoin
 *         → revue du directeur (accepte / renvoie) → révision éventuelle → événement pour le directeur
 *
 * Chaque appel de modèle ou d'outil est une étape de l'orchestrateur : une reprise après panne
 * repart de la dernière étape réussie, sans rien rejouer.
 */
type Sql = postgres.Sql;
/** Agents dont la rédaction utilise le mode réflexion borné de Qwen (liste réglable). */
const AGENTS_REFLEXION = (process.env.BH_AGENTS_REFLEXION ?? "marketing-strategist").split(",").map((x) => x.trim()).filter(Boolean);

// Écritures des outils (pages lues) sous le rôle bh_agent : la RLS limite au département.
type AccesAgent = <T>(departementId: string, fn: (sql: postgres.TransactionSql) => Promise<T>) => Promise<T>;
let accesAgent: AccesAgent = withDepartement;
let connexion: () => Sql = sysSql;
/** Tests : connexions de la base jetable. */
export function brancherConnexions(o: { proprietaire: () => Sql; agent: AccesAgent }) { connexion = o.proprietaire; accesAgent = o.agent; }

const DIRECTEUR = () => readFileSync(path.join(process.cwd(), "prompts", "directeur.md"), "utf8").trim();
const S = { type: "string", maxLength: 800 };

export interface Brief { objectif: string; perimetre: string; questions_cles: string[]; criteres: string[]; contexte_entreprise: string; annexes?: string }

const DECIDE_PAR_LE_PROPRIETAIRE = new Set(["performance-analyst", "marketing-strategist", "copywriter", "linkedin-ads-expert", "google-ads-expert", "chatgpt-ads-expert", "lead-generation-expert", "editorial-manager"]);

function texteBrief(b: Brief): string {
  return [
    `Date du jour : ${new Date().toISOString().slice(0, 10)} (toute échéance est postérieure à cette date).`,
    `Objectif : ${b.objectif}`, `Périmètre : ${b.perimetre}`,
    b.questions_cles.length ? `Questions auxquelles répondre :\n${b.questions_cles.map((q) => `- ${q}`).join("\n")}` : "",
    b.criteres.length ? `Critères d'acceptation :\n${b.criteres.map((q) => `- ${q}`).join("\n")}` : "",
    `Ce que le directeur sait de l'entreprise :\n${b.contexte_entreprise}`,
    b.annexes ? `Sources internes fournies par le directeur (citables comme sources, par leur adresse « livrable:… ») :\n${b.annexes}` : "",
  ].filter(Boolean).join("\n\n");
}

/** Message du fil de mission, idempotent par clé (une reprise ne le répète pas). */
export async function poster(sql: Sql, m: { id: string; departement_id: string }, auteur: string, type: string, cle: string, contenu: Record<string, unknown>) {
  await sql.begin(async (tx) => {
    const [deja] = await tx`select 1 from mkt.mission_messages where mission_id = ${m.id} and contenu->>'cle' = ${cle}`;
    if (deja) return;
    const [{ rang }] = await tx`select coalesce(max(rang), 0)::int + 1 as rang from mkt.mission_messages where mission_id = ${m.id}`;
    await tx`insert into mkt.mission_messages (mission_id, departement_id, rang, auteur, type, contenu)
             values (${m.id}, ${m.departement_id}, ${rang}, ${auteur}, ${type}, ${tx.json({ cle, ...contenu } as never)})`;
  });
}

async function versionDeLaMission(sql: Sql, ctx: Contexte): Promise<VersionAgent> {
  const id = ctx.mission.contexte.agent_version_id as string | undefined;
  if (!id) throw new ErreurDefinitive("mission sans version d'agent");
  const [v] = await sql`select v.id, a.slug, a.nom, v.version, v.instructions, v.outils, v.schema_donnees, v.plafonds, v.modele_politique
                        from mkt.agent_versions v join mkt.agents a on a.id = v.agent_id where v.id = ${id}`;
  if (!v) throw new ErreurDefinitive("version d'agent introuvable");
  return v as unknown as VersionAgent;
}

const SCHEMA_VALIDATION = obj({
  decision: { type: "string", enum: ["valider", "corriger"] }, consignes: S,
  reponses: arr(obj({ question: S, reponse: S })), questions_pour_le_proprietaire: arr(S),
});
const SCHEMA_REVUE = obj({ decision: { type: "string", enum: ["accepter", "renvoyer"] }, points_forts: arr(S), a_corriger: arr(S), synthese: S });

async function executerAgent(ctx: Contexte): Promise<Issue> {
  const sql = connexion();
  const m = ctx.mission;
  const v = await versionDeLaMission(sql, ctx);
  const brief = m.brief as unknown as Brief;
  const plafonds = v.plafonds;
  const systeme = `${v.instructions}\n\n${REGLE_SOURCES}`;
  const accordes = v.outils.filter((o) => m.outils_accordes.includes(o));
  const modele = (r: { jetons: number; modele: string }) => ({ jetons: r.jetons, modele: r.modele });

  // ── 1. Cadrage ──────────────────────────────────────────────────────────
  const cadrage = await ctx.etape("cadrage", { type: "modele", nom: "cadrage", entree: { brief } }, async () => {
    const r = await llm().json<{ comprehension: string; plan: string[]; hypotheses: string[]; questions: { question: string; bloquante: boolean }[] }>({
      systeme, schema: SCHEMA_CADRAGE, maxTokens: 2000,
      messages: [{ role: "user", content: `${texteBrief(brief)}\n\nAvant de travailler, rends ton cadrage : ce que tu as compris de la mission, ton plan (étapes et outils : ${accordes.join(", ")}), tes hypothèses de départ, et tes questions (bloquante = tu ne peux pas bien faire la mission sans la réponse).` }],
    });
    return { sortie: r.data, ...modele(r) };
  });
  await poster(sql, m, "agent", "cadrage", "cadrage", cadrage);

  // ── 2. Validation du cadrage par le directeur ───────────────────────────
  const [profil] = await sql`select * from mkt.profils where departement_id = ${m.departement_id} order by version desc limit 1`;
  const echanges = (await sql`select auteur, contenu from mkt.messages where departement_id = ${m.departement_id} order by cree_le desc limit 12`).reverse()
    .map((x) => `${x.auteur === "proprietaire" ? "Propriétaire" : "Directeur"} : ${x.contenu}`).join("\n");
  const validation = await ctx.etape("validation-cadrage", { type: "modele", nom: "validation du cadrage" }, async () => {
    const r = await llm().json<{ decision: string; consignes: string; reponses: { question: string; reponse: string }[]; questions_pour_le_proprietaire: string[] }>({
      systeme: `${DIRECTEUR()}\n\nTu relis le cadrage d'un spécialiste avant qu'il travaille. Valide-le ou corrige-le (consignes précises). Réponds à ses questions avec ce que tu sais (profil, conversation, brief).\nquestions_pour_le_proprietaire : RAREMENT, au plus deux, et seulement si la mission est impossible sans la réponse ET que ni le profil ni la conversation ne la donnent. Les objectifs, le budget, la stratégie, la zone ou le modèle économique ne sont jamais bloquants pour un audit : le spécialiste les établit lui-même ou pose une hypothèse explicite. Dans le doute, ne remonte pas la question : demande une hypothèse.`,
      schema: SCHEMA_VALIDATION, maxTokens: 1500,
      messages: [{ role: "user", content: `Brief :\n${texteBrief(brief)}\n\nProfil de l'entreprise :\n${JSON.stringify(profil ?? {}, null, 1).slice(0, 6000)}\n\nConversation récente avec le propriétaire :\n${echanges || "aucune"}\n\nCadrage de ${v.nom} :\n${JSON.stringify(cadrage, null, 1)}` }],
    });
    return { sortie: r.data, ...modele(r) };
  });
  await poster(sql, m, "directeur", "validation_cadrage", "validation-cadrage", validation);

  validation.questions_pour_le_proprietaire = validation.questions_pour_le_proprietaire.filter((q) => q.trim()).slice(0, 2);
  // Politique de la version : sans droit d'escalade, la question devient une hypothèse explicite à signaler.
  let sansReponse: string[] = [];
  if (!v.modele_politique?.escalade_proprietaire && validation.questions_pour_le_proprietaire.length) {
    sansReponse = validation.questions_pour_le_proprietaire;
    validation.questions_pour_le_proprietaire = [];
  }
  if (validation.questions_pour_le_proprietaire.length) {
    const reponses = await sql`select contenu from mkt.mission_messages where mission_id = ${m.id} and type = 'reponse' order by rang`;
    if (!reponses.length) {
      await sql.begin(async (tx) => {
        const [deja] = await tx`select 1 from mkt.messages where mission_id = ${m.id} and auteur = 'directeur'`;
        if (!deja) {
          await tx`insert into mkt.messages (departement_id, auteur, contenu, mission_id) values (${m.departement_id}, 'directeur',
                   ${`Avant de lancer « ${m.titre} », ${v.nom} a besoin de votre réponse :\n${validation.questions_pour_le_proprietaire.map((q) => `- ${q}`).join("\n")}`}, ${m.id})`;
        }
      });
      await poster(sql, m, "directeur", "escalade", "escalade", { questions: validation.questions_pour_le_proprietaire });
      return { statut: "waiting", attend: { type: "evenement", nom: `reponse:${m.id}` }, motif: "question posée au propriétaire" };
    }
  }
  const reponsesProprietaire = (await sql`select contenu from mkt.mission_messages where mission_id = ${m.id} and type = 'reponse' order by rang`)
    .map((r) => String((r.contenu as { reponse: string }).reponse));

  // ── 3. Exécution avec outils ────────────────────────────────────────────
  const consigneTravail = [
    texteBrief(brief),
    `Ton cadrage :\n${JSON.stringify(cadrage)}`,
    `Le directeur ${validation.decision === "valider" ? "valide ton cadrage" : "corrige ton cadrage"}. Consignes : ${validation.consignes || "aucune"}`,
    validation.reponses.length ? `Réponses du directeur :\n${validation.reponses.map((x) => `- ${x.question} → ${x.reponse}`).join("\n")}` : "",
    reponsesProprietaire.length ? `Réponses du propriétaire :\n${reponsesProprietaire.map((x) => `- ${x}`).join("\n")}` : "",
    sansReponse.length ? `Questions sans réponse pour l'instant (n'attends pas) : pour chacune, établis-la toi-même si tes outils le permettent, sinon pose une hypothèse explicite et reporte la question dans questions_ouvertes :\n${sansReponse.map((x) => `- ${x}`).join("\n")}` : "",
    `Travaille maintenant avec tes outils (${accordes.join(", ")}), au plus ${plafonds.tours_outils} tours. Quand tu as assez lu pour répondre au brief, arrête d'appeler des outils et dis-le en une phrase.`,
  ].filter(Boolean).join("\n\n");
  const messages: Message[] = [{ role: "user", content: consigneTravail }];
  const defs = definitions(accordes);
  // Exécute un outil sous une clé d'étape ; les pages lues deviennent des sources (rôle bh_agent).
  const executerOutil = (cle: string, nom: string, args: Record<string, unknown>, systeme = false) =>
    ctx.etape(cle, { type: "outil", nom, entree: args }, async () => {
      // Contrôle à chaque appel : l'outil doit être accordé par la version ET par la mission
      // (sauf vérification faite par le runtime lui-même).
      if ((!systeme && !accordes.includes(nom)) || !outil(nom)) return { sortie: `Erreur : outil « ${nom} » non autorisé pour cette mission.` };
      try {
        const r = await outil(nom)!.executer(args, { departementId: m.departement_id, missionId: m.id });
        if (r.sources?.length || r.mesure) {
          await accesAgent(m.departement_id, async (tx) => {
            if (r.mesure) {
              await tx`insert into mkt.mesures (departement_id, mission_id, type, statut, entree, resultat)
                       values (${m.departement_id}, ${m.id}, ${r.mesure.type}, ${r.mesure.statut}, ${tx.json(r.mesure.entree as never)}, ${tx.json(r.mesure.resultat as never)})`;
            }
            for (const s of r.sources ?? []) {
              await tx`insert into mkt.sources (departement_id, mission_id, url, titre, outil, texte, empreinte)
                       values (${m.departement_id}, ${m.id}, ${s.url}, ${s.titre ?? null}, ${nom}, ${s.texte.slice(0, 20000)},
                               ${createHash("sha256").update(s.texte).digest("hex")})`;
            }
          });
        }
        return { sortie: r.texte };
      } catch (e) {
        return { sortie: `Erreur de l'outil ${nom} : ${(e as Error).message}` };
      }
    });
  const pagesLues = async () => Number((await sql`select count(distinct url)::int as n from mkt.sources
                                                  where mission_id = ${m.id} and outil in ('lire_page', 'lire_site')`)[0].n);
  const minLectures = plafonds.min_lectures ?? 0;
  let relances = 0;
  for (let tour = 0; tour < plafonds.tours_outils; tour++) {
    const rep = await ctx.etape(`tour:${tour}`, { type: "modele", nom: `tour ${tour + 1}` }, async () => {
      const r = await llm().outils({ systeme, messages, outils: defs, maxTokens: 1500 });
      return { sortie: r.message, jetons: r.jetons, modele: r.modele };
    });
    messages.push(rep);
    if (!rep.tool_calls?.length) {
      // Protocole de recherche imposé : pas de conclusion sans avoir lu assez de pages.
      const lu = await pagesLues();
      if (lu < minLectures && relances < 2 && tour < plafonds.tours_outils - 1) {
        relances++;
        messages.push({ role: "user", content: `Tu n'as lu que ${lu} page(s). Un résultat de recherche n'est pas une source : lis maintenant au moins ${minLectures - lu} page(s) supplémentaires avec lire_page (les plus sérieuses parmi tes résultats : sites officiels, études, pages d'offre), puis conclus.` });
        continue;
      }
      break;
    }
    for (const [j, appel] of rep.tool_calls.entries()) {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(appel.function.arguments || "{}"); } catch { /* arguments illisibles : signalés à l'agent */ }
      const texte = await executerOutil(`outil:${tour}:${j}`, appel.function.name, args);
      messages.push({ role: "tool", tool_call_id: appel.id, content: texte });
    }
  }

  // ── 4. Rédaction, contrôles, révision ──────────────────────────────────
  // Sources internes (livrables d'audit fournis au brief) : citables comme des pages lues.
  const internes = ((m.contexte.sources_internes as string[] | undefined) ?? []);
  const sourcesLues = async () => [...internes, ...(await sql`select distinct url from mkt.sources where mission_id = ${m.id}`).map((r) => r.url as string)];
  let lues = await sourcesLues();
  // Mesures de marché faites par les outils pendant la mission : preuves vérifiées par les contrôles.
  // Un spécialiste publicitaire reprend aussi les mesures du stratège (ciblages déjà mesurés), avant les siennes.
  const heritees = ((m.contexte as { mesures_heritees?: string[] }).mesures_heritees ?? []);
  const lireMesures = async () => (await sql`select type, statut, entree, resultat from mkt.mesures where mission_id = any(${[m.id, ...heritees]})
                                             order by (mission_id = ${m.id}), cree_le`) as unknown as MesureEnregistree[];
  const marche = Number((m.contexte as { taille_marche_cible?: number }).taille_marche_cible) || 0;
  let mesures = await lireMesures();
  // Contrôles communs, plus ceux propres à l'agent (stratégie : entonnoir recalculé par le code).
  const budgetAnnonce = montantMensuel((profil?.budget as { texte?: string } | undefined)?.texte);
  // Corpus des sources (pages lues, sources internes, profil) : un chiffre d'un contenu doit s'y trouver.
  let corpus = "";
  const majCorpus = async () => {
    const textes = (await sql`select texte from mkt.sources where mission_id = ${m.id}`).map((r) => String(r.texte));
    corpus = [brief.contexte_entreprise, brief.annexes ?? "", ...textes].join("\n");
  };
  await majCorpus();
  const regie = PLATEFORME_DU_SPECIALISTE[v.slug];
  const plafond = regie ? await plafondCanal(sql, m.departement_id, regie) : null;
  const controlerTout = (l: Livrable, ls: string[]): ResultatControle => {
    const c = controler(l, ls);
    if (regie) {
      const plans = (l.donnees?.campagnes as never[] | undefined) ?? [];
      const mesurees = regie === "google_ads" ? controlerPlanGoogle(plans, mesures) : regie === "linkedin_ads" ? controlerPlanLinkedin(plans, mesures, marche) : [];
      const problemes = [...c.problemes, ...controlerPlan(l, plafond?.plafond ?? null, regie), ...mesurees];
      return { ...c, ok: problemes.length === 0, problemes };
    }
    if (v.slug === "performance-analyst") {
      const f = (m.contexte as { faits?: FaitsPerformance }).faits;
      const problemes = f ? [...c.problemes, ...controlerAnalyse(l, f)] : c.problemes;
      return { ...c, ok: problemes.length === 0, problemes };
    }
    if (v.slug === "editorial-manager") {
      const r = (m.contexte as { redaction?: { etat: EtatMedia }; canaux_strategie?: string[] });
      const problemes = r.redaction ? [...c.problemes, ...controlerCalendrier(l, r.redaction.etat, r.canaux_strategie ?? [])] : c.problemes;
      return { ...c, ok: problemes.length === 0, problemes };
    }
    if (v.slug === "copywriter") {
      const problemes = [...c.problemes, ...controlerContenus(l, corpus)];
      return { ...c, ok: problemes.length === 0, problemes };
    }
    if (v.slug !== "marketing-strategist") return c;
    const st = controlerStrategie(l, budgetAnnonce);
    const moyens = (m.contexte as { moyens?: Moyen[] }).moyens;
    const problemes = [...c.problemes, ...st.problemes, ...(moyens ? controlerMoyens((l.donnees as unknown as DonneesStrategie).canaux_retenus ?? [], moyens) : []),
      ...controlerValidationCanaux(l.donnees as never, mesures)];
    return { ...c, ok: problemes.length === 0, problemes, calculs: st.calculs };
  };
  const annexes: string[] = [];
  // Préfixe commun aux trois morceaux (réutilisé par le cache de préfixe de vLLM), recalculé
  // après une vérification de citations.
  const prefixe = () => [
    texteBrief(brief),
    `Notes de ton travail (ce que tes outils ont renvoyé) :\n${compacter(messages)}`,
    annexes.length ? `Pages que tu avais citées sans les lire, lues depuis pour vérification :\n${annexes.join("\n\n")}` : "",
    `Pages réellement lues, seules citables comme sources de faits :\n${lues.map((u) => `- ${u}`).join("\n") || "(aucune)"}`,
  ].filter(Boolean).join("\n\n");
  /** Lit les pages citées sans avoir été lues : leur texte est mis sous les yeux de l'agent pour la révision. */
  const verifierCitations = async (n: number, l: Livrable) => {
    const connues = new Set(lues.map(normaliserUrl));
    const citees = [...l.affirmations.filter((a) => a.statut === "fait").flatMap((a) => a.sources ?? []),
      ...((l.donnees?.concurrents as { sources?: string[] }[] | undefined) ?? []).flatMap((c) => c.sources ?? [])];
    const aLire = [...new Set(citees.filter((u) => /^https?:\/\//i.test(u) && !connues.has(normaliserUrl(u))))].slice(0, 8);
    for (const [i, url] of aLire.entries()) {
      const texte = await executerOutil(`verification:${n}:${i}`, "lire_page", { url }, true);
      annexes.push(texte.slice(0, 4000));
    }
    // Concurrents dont le site n'a pas été lu : le runtime lit leur site (accueil, tarifs, offre).
    const sites = ((l.donnees?.concurrents as { nom: string; site?: string }[] | undefined) ?? [])
      .filter((c) => c.site && !lues.some((u) => surSonSite(c.site!, u))).slice(0, 5);
    for (const [i, c] of sites.entries()) {
      const texte = await executerOutil(`verification:${n}:site:${i}`, "lire_site", { url: c.site }, true);
      annexes.push(`Site de ${c.nom} :\n${texte.slice(0, 5000)}`);
    }
    lues = await sourcesLues();
    await majCorpus();
    return aLire.length + sites.length;
  };
  const morceau = <T,>(n: number, nom: string, schema: object, maxTokens: number, consigne: string) =>
    ctx.etape(`redaction:${n}:${nom}`, { type: "modele", nom: `${n === 1 ? "rédaction" : `révision ${n - 1}`} · ${nom}` }, async () => {
      // Stratège : mode réflexion borné (1 000 jetons) — mesuré le 2026-12-06, verdicts d'atteignabilité plus honnêtes.
      const r = await llm().json<T>({ systeme, schema, maxTokens, reflexion: AGENTS_REFLEXION.includes(v.slug), relecture: "lot", messages: [{ role: "user", content: `${prefixe()}\n\n${consigne}` }] });
      return { sortie: r.data, ...modele(r) };
    });
  const redigerSansEcarts = async (n: number, corrections: string[]): Promise<Livrable> => {
    const aCorriger = corrections.length ? `À corriger impérativement dans cette version :\n${corrections.map((c) => `- ${c}`).join("\n")}\n\n` : "";
    const constats = await morceau<Pick<Livrable, "resume" | "affirmations">>(n, "constats", schemaConstats(), 3500,
      `${aCorriger}Rédige le résumé de ton livrable et ses affirmations : chaque fait cite au moins une page de la liste ci-dessus ; le reste est hypothèse (dis pourquoi) ou inconnue.`);
    const analyse = await morceau<Pick<Livrable, "sections" | "limites" | "questions_ouvertes" | "recommandations">>(n, "analyse", schemaAnalyse(), 3500,
      `${aCorriger}Tes constats :\n${JSON.stringify(constats)}\n\nRédige maintenant l'analyse (sections courtes), les limites de ton travail, les questions ouvertes et tes recommandations au directeur.`);
    // Stratège : le diagnostic d'achat et l'économie partent du profil (ce que le propriétaire a dit), pas des
    // pages lues ; « uniquement ce que tu as lu » le laissait vide à chaque version (TTGG, 2026-12-09).
    const sourcesStrategie = v.slug === "marketing-strategist"
      ? " Le profil de l'entreprise (réponses du propriétaire) compte comme source : « diagnostic_achat » (en commençant par « comment_ils_achetent », à partir des clients actuels, du cycle de vente et des freins) et « economie » se remplissent toujours, en hypothèse dite si besoin." : "";
    const reperes = v.slug === "marketing-strategist" ? `\n\n${reperesEntonnoir(mesures)}` : "";
    const donnees = await morceau<{ donnees: Record<string, unknown> }>(n, "donnees", schemaDonnees(v.schema_donnees), 3500,
      `${aCorriger}Tes constats :\n${JSON.stringify(constats)}\n\nRemplis les données structurées de ton livrable, uniquement avec ce que tu as lu (« non affiché » ou liste vide sinon).${sourcesStrategie}${reperes}`);
    // Filet : diagnostic encore vide, un appel court ne rédige que lui.
    const diag = (donnees.donnees as { diagnostic_achat?: { comment_ils_achetent?: string } }).diagnostic_achat;
    const schemaDiag = (v.schema_donnees as { properties?: Record<string, object> }).properties?.diagnostic_achat;
    if (v.slug === "marketing-strategist" && schemaDiag && !diag?.comment_ils_achetent?.trim()) {
      // Le filet ne doit jamais faire échouer la mission : s'il échoue, le contrôle redemandera le diagnostic.
      const r = await morceau<{ diagnostic_achat: Record<string, unknown> }>(n, "diagnostic", { type: "object", additionalProperties: false, required: ["diagnostic_achat"], properties: { diagnostic_achat: schemaDiag } }, 1500,
        `Tes constats :\n${JSON.stringify(constats)}\n\nRédige seulement le diagnostic d'achat : comment les clients achètent (en partant des clients actuels et de la façon dont ils ont été gagnés, d'après le profil), s'ils cherchent activement ce service, leurs déclencheurs, s'ils se nomment un par un, combien de comptes, leurs freins, et les familles de canaux qui en découlent.`).catch(() => null);
      if (r?.diagnostic_achat) (donnees.donnees as Record<string, unknown>).diagnostic_achat = r.diagnostic_achat;
    }
    return { ...constats, ...analyse, donnees: donnees.donnees };
  };
  // Stratège : canaux répétés retirés, taux relevés sans chiffre réel repris de la version précédente (rectifications jointes).
  const nettoyer = (l: Livrable, precedent?: Livrable): { livrable: Livrable; rectifications: string[] } => {
    if (v.slug !== "marketing-strategist") return { livrable: l, rectifications: [] };
    const a = sansDoublons(l), b = tauxSansRelevement(a.livrable, precedent);
    return { livrable: b.livrable, rectifications: [a.rectification, b.rectification].filter((x): x is string => !!x) };
  };
  const avecRectifications = (c: ResultatControle, r: string[]): ResultatControle => r.length ? { ...c, rectifications: [...r, ...(c.rectifications ?? [])] } : c;
  // Dernière version conforme aux contrôles : si une révision ultérieure régresse, c'est elle qui est soumise.
  let conforme: { n: number; l: Livrable; c: ResultatControle } | null = null;
  const enregistrer = async (n: number, l: Livrable, c: ResultatControle) => {
    if (c.ok) conforme = { n, l, c };
    await sql`insert into mkt.livrables (departement_id, mission_id, version, contenu, controles)
              values (${m.departement_id}, ${m.id}, ${n}, ${sql.json(l as never)}, ${sql.json(c as never)})
              on conflict (mission_id, version) do nothing`;
    await poster(sql, m, "agent", "livrable_soumis", `livrable:${n}`, { version: n, controles: c });
  };

  // Lead Generation : codes NAF vérifiés et volume compté dans SIRENE (étape mise en cache : pas de recomptage à la reprise).
  let cible: Awaited<ReturnType<typeof controlerCible>> | null = null;
  const avecCible = async (k: number, l: Livrable, c: ResultatControle): Promise<ResultatControle> => {
    if (v.slug !== "lead-generation-expert") return c;
    cible = await ctx.etape(`cible:${k}`, { type: "calcul", nom: "vérification de la cible (NAF, SIRENE)" }, async () => ({ sortie: await controlerCible(l) }));
    const problemes = [...c.problemes, ...cible!.problemes];
    return { ...c, ok: problemes.length === 0, problemes };
  };
  // Un contrôle qui demande une mesure ne se satisfait qu'en mesurant : avant de réécrire, l'agent
  // retrouve ses outils de mesure (eux seuls), quelques tours, puis mesures, sources et corpus sont relus.
  const outilsMesure = accordes.filter((o) => OUTILS_MESURE.includes(o));
  const remesurer = async (k: number, problemes: string[]) => {
    const demandes = problemes.filter(demandeUneMesure);
    if (!demandes.length || !outilsMesure.length) return;
    messages.push({ role: "user", content: `Avant de réécrire, les contrôles demandent de nouvelles mesures :\n${demandes.map((p) => `- ${p}`).join("\n")}\n\nFais-les maintenant avec ${outilsMesure.join(", ")} (au plus ${TOURS_REMESURE} tours), avec des paramètres différents de ceux déjà mesurés (ciblage resserré sur le segment, mots courts du métier…). Puis dis en une phrase ce que les nouvelles mesures changent.` });
    const defsMesure = definitions(outilsMesure);
    for (let tour = 0; tour < TOURS_REMESURE; tour++) {
      const rep = await ctx.etape(`remesure:${k}:${tour}`, { type: "modele", nom: `nouvelles mesures ${tour + 1}` }, async () => {
        const r = await llm().outils({ systeme, messages, outils: defsMesure, maxTokens: 1500 });
        return { sortie: r.message, jetons: r.jetons, modele: r.modele };
      });
      messages.push(rep);
      if (!rep.tool_calls?.length) break;
      for (const [j, appel] of rep.tool_calls.entries()) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(appel.function.arguments || "{}"); } catch { /* arguments illisibles : signalés à l'agent */ }
        const texte = outilsMesure.includes(appel.function.name)
          ? await executerOutil(`remesure:${k}:${tour}:${j}`, appel.function.name, args)
          : `Erreur : ici, seuls les outils de mesure sont permis (${outilsMesure.join(", ")}).`;
        messages.push({ role: "tool", tool_call_id: appel.id, content: texte });
      }
    }
    mesures = await lireMesures();
    lues = await sourcesLues();
    await majCorpus();
  };
  // Repérage des contradictions (agents qui ont cette compétence) : étape dédiée, écarts vérifiés par le code,
  // ajoutés aux questions ouvertes de chaque version du livrable.
  let ecarts: Contradiction[] = [];
  if (CATALOGUE.find((d) => d.slug === v.slug)?.competences.includes("repérage des contradictions")) {
    ecarts = await ctx.etape("contradictions", { type: "modele", nom: "repérage des contradictions" }, async () => {
      const sources = (await sql`select distinct on (url) url, texte from mkt.sources where mission_id = ${m.id} order by url, collecte_le`)
        .map((r) => ({ url: String(r.url), texte: String(r.texte ?? "") }));
      // Étape d'appoint : un échec (modèle indisponible, sortie illisible) ne bloque jamais la mission.
      try {
        const r = await releverContradictions(brief.contexte_entreprise, sources);
        return { sortie: r.contradictions, jetons: r.jetons, modele: r.modele };
      } catch (e) {
        console.warn(`contradictions non relevées (mission ${m.id}) : ${(e as Error).message}`);
        return { sortie: [] as Contradiction[] };
      }
    });
  }
  const rediger = async (k: number, corrections: string[]): Promise<Livrable> => {
    const l = await redigerSansEcarts(k, corrections);
    const ajout = questionsDesContradictions(ecarts).filter((q) => !(l.questions_ouvertes ?? []).includes(q));
    return ajout.length ? { ...l, questions_ouvertes: [...ajout, ...(l.questions_ouvertes ?? [])] } : l;
  };
  let n = 1;
  const premier = nettoyer(await rediger(n, []));
  let livrable = premier.livrable;
  let controle = await avecCible(n, livrable, avecRectifications(controlerTout(livrable, lues), premier.rectifications));
  await enregistrer(n, livrable, controle);
  if (!controle.ok) {
    const verifiees = await verifierCitations(n, livrable);
    await remesurer(n, controle.problemes);
    n++;
    const avantRevision = livrable;
    const r1 = nettoyer(await rediger(n, [...controle.problemes,
      ...(verifiees ? ["Les pages que tu avais citées sans les lire, et les sites des concurrents, ont été lus pour toi (texte ci-dessus) : garde un fait seulement si la page le soutient, sinon classe-le en hypothèse ; reprends l'offre et les prix des concurrents depuis leur propre site, et cite-le."] : [])]), avantRevision);
    ({ livrable, controle } = rectifierSiBesoin(r1.livrable, lues, controlerTout, v.slug === "marketing-strategist" ? { precedent: avantRevision, mesures } : undefined, regie === "linkedin_ads" ? { mesures, marche } : undefined));
    controle = avecRectifications(controle, r1.rectifications);
    controle = await avecCible(n, livrable, controle);
    await enregistrer(n, livrable, controle);
  }

  // ── 5. Revue du directeur, une révision au plus ────────────────────────
  const revoir = async (k: number) => ctx.etape(`revue:${k}`, { type: "modele", nom: "revue du directeur" }, async () => {
    const r = await llm().json<{ decision: "accepter" | "renvoyer"; points_forts: string[]; a_corriger: string[]; synthese: string }>({
      systeme: `${DIRECTEUR()}\n\nTu relis le livrable d'un spécialiste contre SON brief et SES critères d'acceptation, et rien d'autre : n'exige pas ce que le brief ne demandait pas. Les contrôles automatiques sont fiables : un livrable qui ne les passe pas doit être renvoyé. Renvoie aussi s'il ne répond pas aux questions du brief ou manque un critère d'acceptation. Une limite honnêtement signalée (prix non publié, donnée introuvable) n'est pas une faute. Sois précis dans a_corriger.`,
      schema: SCHEMA_REVUE, maxTokens: 1500, relecture: "lot",
      messages: [{ role: "user", content: `Brief :\n${texteBrief(brief)}\n\nContrôles automatiques : ${controle.ok ? "passés" : `ÉCHEC\n${controle.problemes.join("\n")}`}\n\nLivrable :\n${JSON.stringify(livrable).slice(0, 24000)}` }],
    });
    const decision = controle.ok ? r.data.decision : "renvoyer";
    return { sortie: { ...r.data, decision }, ...modele(r) };
  });
  let revue: Awaited<ReturnType<typeof revoir>> & { reserves?: string[] } = await revoir(1);
  const revueAvantRevision = revue;
  await poster(sql, m, "directeur", "revue", "revue:1", revue);
  if (revue.decision === "renvoyer") {
    await remesurer(n, controle.problemes);
    n++;
    const avantRevision = livrable;
    const r2 = nettoyer(await rediger(n, [...revue.a_corriger, ...controle.problemes]), avantRevision);
    ({ livrable, controle } = rectifierSiBesoin(r2.livrable, lues, controlerTout, v.slug === "marketing-strategist" ? { precedent: avantRevision, mesures } : undefined, regie === "linkedin_ads" ? { mesures, marche } : undefined));
    controle = avecRectifications(controle, r2.rectifications);
    controle = await avecCible(n, livrable, controle);
    await enregistrer(n, livrable, controle);
    revue = await revoir(2);
    await poster(sql, m, "directeur", "revue", "revue:2", revue);
  }
  // Ce que le propriétaire valide lui-même (stratégie, contenus, campagnes, cible) lui est soumis
  // dès que les contrôles automatiques passent, même si le directeur garde des réserves après la
  // révision : elles sont jointes à la proposition. Sinon, l'échange tournerait en rond sans décision.
  const repli = conforme as { n: number; l: Livrable; c: ResultatControle } | null;
  if (!controle.ok && repli && repli.n !== n && DECIDE_PAR_LE_PROPRIETAIRE.has(v.slug) && v.slug !== "lead-generation-expert") {
    await sql`update mkt.livrables set statut = 'renvoye' where mission_id = ${m.id} and version = ${n}`;
    // Les remarques de la dernière revue portent sur la révision ratée : on garde celles faites sur la version soumise.
    const surSoumise = repli.n === n - 1 ? revueAvantRevision.a_corriger : [];
    revue = { ...revue, decision: "renvoyer", a_corriger: [`La dernière révision ne passait plus les contrôles ; la version ${repli.n}, conforme, est soumise.`, ...surSoumise] };
    n = repli.n; livrable = repli.l; controle = repli.c;
  }
  const avecReserves = revue.decision === "renvoyer" && controle.ok && DECIDE_PAR_LE_PROPRIETAIRE.has(v.slug);
  if (avecReserves) revue = { ...revue, decision: "accepter", reserves: revue.a_corriger };
  const accepte = revue.decision === "accepter" && controle.ok;
  // Ce qui part vers le propriétaire (stratégie, contenus, campagnes, calendrier, analyse) est débarrassé des références internes.
  const publie = sansReferencesInternes(livrable);
  const [l] = await sql`update mkt.livrables set statut = ${accepte ? "accepte" : "renvoye"}, revue = ${sql.json(revue as never)}
                        where mission_id = ${m.id} and version = ${n} returning id`;
  // Une stratégie acceptée devient une proposition soumise au propriétaire (avant d'en informer le directeur).
  if (accepte && v.slug === "marketing-strategist" && controle.calculs) await proposerStrategie(sql, m, l.id, publie, controle.calculs as Entonnoir, revue.reserves ?? []);
  // Livrables de l'équipe : contenus à valider, cible de prospection à créer.
  if (accepte && v.slug === "copywriter") await enregistrerContenus(sql, m, publie);
  // Plan LinkedIn accepté : campagnes proposées, chacune avec sa demande de dépense au propriétaire.
  if (accepte && regie) await proposerCampagnes(sql, m, publie, regie);
  if (accepte && v.slug === "editorial-manager") await proposerCalendrier(sql, m, publie);
  if (accepte && v.slug === "performance-analyst") await enregistrerAnalyse(sql, m, publie);
  const c = cible as Awaited<ReturnType<typeof controlerCible>> | null;
  if (accepte && v.slug === "lead-generation-expert" && c?.proposition) await enregistrerPropositionCible(sql, m, c.proposition, c.volume, c.notes);
  // Ce qui revient au propriétaire lui est annoncé dans la conversation, par le code.
  if (accepte) await annoncerLivrable(sql, m.departement_id, v.slug, m.id).catch((e) => console.error("annonce", e));
  // Plan de l'équipe sans livrable accepté : le propriétaire le sait (relance au tour suivant, ou fin).
  const cleMission = String((m as { cle?: string | null }).cle ?? "");
  if (!accepte && cleMission.startsWith("equipe-")) {
    const essai = Number(/-essai(\d+)$/.exec(cleMission)?.[1] ?? 1);
    await annoncerEchecEquipe(sql, m.departement_id, m.titre, essai, ESSAIS_EQUIPE, controle.problemes[0] ?? revue.a_corriger[0] ?? "").catch((e) => console.error("annonce", e));
  }
  await signaler(m.departement_id, "mission_terminee", { mission_id: m.id, titre: m.titre, agent: v.slug, accepte, livrable_id: l.id }, sql);
  return { statut: "succeeded", resultat: { livrable_id: l.id, version: n, accepte, controles: controle.stats } };
}

/**
 * Dernier recours, transparent : un fait cité sur une page non lue devient une hypothèse, un
 * concurrent sans page lue est marqué non vérifié. Les rectifications sont jointes aux contrôles.
 */
function rectifierSiBesoin(l: Livrable, lues: string[], controlerTout: (l: Livrable, ls: string[]) => ResultatControle, strategie?: { precedent: Livrable; mesures: MesureEnregistree[] },
  planLinkedin?: { mesures: MesureEnregistree[]; marche: number }): { livrable: Livrable; controle: ResultatControle } {
  let controle = controlerTout(l, lues);
  if (controle.ok) return { livrable: l, controle };
  const r = rectifier(l, lues);
  let livrable = r.livrable;
  const rectifications = [...r.rectifications];
  // Stratégie dite atteignable contre le calcul, même après correction demandée : le code écrit la faisabilité.
  if (strategie) {
    // Ce que la révision a perdu (diagnostic, économie, validation d'une régie) est repris de la version précédente.
    const m = reprendreManquants(livrable, strategie.precedent);
    livrable = m.livrable; rectifications.push(...m.rectifications);
    const a = alignerValidationLinkedin(livrable.donnees as never, strategie.mesures);
    if (a.rectifications.length) { livrable = { ...livrable, donnees: a.donnees }; rectifications.push(...a.rectifications); }
    const f = rectifierFaisabilite(livrable);
    if (f.rectification) { livrable = f.livrable; rectifications.push(f.rectification); }
  }
  // Plan LinkedIn : une campagne au ciblage non mesuré reprend le ciblage mesuré dans la cible.
  if (planLinkedin) {
    const a = alignerCiblagesLinkedin(livrable.donnees as never, planLinkedin.mesures, planLinkedin.marche);
    if (a.rectifications.length) { livrable = { ...livrable, donnees: a.donnees }; rectifications.push(...a.rectifications); }
  }
  if (!rectifications.length) return { livrable: l, controle };
  controle = { ...controlerTout(livrable, lues), rectifications };
  return { livrable, controle };
}

/** Outils de mesure de marché, rouverts avant une révision quand un contrôle demande une mesure. */
const OUTILS_MESURE = ["compter_entreprises", "volumes_recherche", "audience_linkedin"];
const TOURS_REMESURE = 3;
/** Un problème de contrôle qui ne se règle qu'avec une nouvelle mesure. */
export const demandeUneMesure = (p: string) => /compter_entreprises|volumes_recherche|audience_linkedin|(^|[.:;!?] )Mesure /.test(p);

/** Notes de travail compactes pour la rédaction : réponses des outils, tronquées si besoin. */
function compacter(messages: Message[]): string {
  const morceaux = messages.slice(1).map((x) => x.role === "tool" ? x.content ?? "" : x.content ? `(note) ${x.content}` : "").filter(Boolean);
  let total = morceaux.reduce((a, t) => a + t.length, 0);
  for (let i = 0; total > 45_000 && i < morceaux.length; i++) {
    const avant = morceaux[i].length;
    morceaux[i] = morceaux[i].slice(0, 1500);
    total -= avant - morceaux[i].length;
  }
  return morceaux.join("\n\n");
}

/** Erreur à lever quand une mission demande un agent absent du catalogue. */
export const agentInconnu = (slug: string) => new ErreurBloquante(`agent « ${slug} » absent du catalogue`, "catalogue");

enregistrerExecuteur("agent", executerAgent);
