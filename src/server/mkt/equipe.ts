import { annoncerEquipe } from "./annonces";
import { defautsAllegations } from "../flux/allegations";
import { sansSalutation } from "../flux/f6-sequencer";
import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { choisirNaf, volume } from "../conseiller";
import { creerCible, modele, nettoyer, type CleEtape, type Etape, type Proposition } from "../cibles";
import { journaliser } from "./audit";
import { versionPubliee } from "./catalogue";
import type { Livrable } from "./controles";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { signaler } from "./evenements";
import { creerMission } from "./orchestrateur";
import type { DonneesStrategie } from "./strategie";
import { PLATEFORME_DU_SPECIALISTE, plateforme } from "./plateformes";
import { clientRedaction, connexionRedaction, texteEtat } from "./redaction";
import { specialistesDesMoyens } from "./moyens";
import { texteApprentissages } from "./analyse";
import { AUDIENCE_LARGE_TOLEREE, MEMBRES_PAR_COMPTE_MAX } from "./controles-mesures";

/**
 * Équipe (lot L7). Une fois la stratégie validée, le directeur recrute les spécialistes que ses
 * canaux demandent : Copywriter pour les messages, Lead Generation Expert pour la prospection
 * directe (relié à l'équipe prospection de BH), LinkedIn Ads Expert pour la publicité LinkedIn.
 * Les livrables deviennent des objets de travail : contenus à valider, cible de prospection à créer.
 */
type Sql = postgres.Sql;

/** Spécialistes demandés par un canal de la stratégie (règles explicites, pas laissées au modèle). */
export function specialistesPourCanal(canal: string): string[] {
  const c = canal.toLowerCase();
  const r = new Set<string>();
  if (/linkedin/.test(c) && /(ads|publicit|sponsor|annonce|payant|campagne)/.test(c)) r.add("linkedin-ads-expert");
  if (/(google|adwords|\bsea\b|recherche payante)/.test(c)) r.add("google-ads-expert");
  if (/(chatgpt|openai)/.test(c) && /(ads|publicit|annonce|sponsor|payant)/.test(c)) r.add("chatgpt-ads-expert");
  if (/(prospection|outbound|e-?mail|direct|abm|account|appel|phoning|t[ée]l[ée]phon|social selling|linkedin)/.test(c) && !r.has("linkedin-ads-expert")) r.add("lead-generation-expert");
  if (/(contenu|blog|seo|inbound|article|[ée]dito|barom[eè]tre|newsletter|vid[ée]o|short|organique|guide|livre blanc|content)/.test(c)) r.add("editorial-manager");
  r.add("copywriter");
  return [...r];
}

const TITRES: Record<string, string> = {
  "copywriter": "Messages et contenus de la stratégie",
  "lead-generation-expert": "Cible de prospection directe",
  "linkedin-ads-expert": "Plan de campagne LinkedIn Ads",
  "google-ads-expert": "Plan de campagne Google Ads",
  "chatgpt-ads-expert": "Plan de campagne publicitaire ChatGPT",
  "editorial-manager": "Calendrier éditorial commandé à la Rédaction",
};

/** Nombre d'essais d'un plan de l'équipe avant d'en informer le propriétaire. */
export const ESSAIS_EQUIPE = 2;
/** Mission de l'équipe terminée sans livrable accepté (ou en échec technique). */
export const nAPasAbouti = (x: { statut: string; resultat?: { accepte?: boolean } | null }) =>
  ["failed", "cancelled", "expired", "rejected"].includes(x.statut) || (x.statut === "succeeded" && x.resultat?.accepte === false);

/** Recrute l'équipe de la stratégie validée (une fois par version de stratégie). Renvoie les missions créées. */
export async function assurerEquipe(sql: Sql, dep: string, profilTexte: string, acteur: { type: "directeur"; id: string }): Promise<string[]> {
  const [s] = await sql`select s.id, s.version, s.contenu, m.cle as mission_cle from mkt.strategies s left join mkt.missions m on m.id = s.mission_id
                        where s.departement_id = ${dep} and s.statut = 'validee' order by s.version desc limit 1`;
  if (!s) return [];
  const d = s.contenu as DonneesStrategie & { resume: string; ajustement_de?: unknown };
  // Un ajustement de budget (réallocation approuvée) ne change ni les canaux ni les moyens :
  // l'équipe en place continue, avec ses nouveaux plafonds.
  if (d.ajustement_de) return [];
  const voulus = new Map<string, string[]>();
  // Les spécialistes suivent les moyens choisis par le stratège pour chaque canal ; une stratégie
  // antérieure à ce choix explicite retombe sur la lecture du nom du canal.
  for (const c of d.canaux_retenus ?? []) {
    const equipe = c.moyens?.length ? specialistesDesMoyens(c.moyens) : specialistesPourCanal(c.canal);
    for (const a of equipe) voulus.set(a, [...(voulus.get(a) ?? []), c.canal]);
  }
  const audits = await sql`
    select m.cle from mkt.missions m where m.departement_id = ${dep} and m.type = 'agent' and m.statut = 'succeeded'
      and m.contexte->>'agent_slug' in ('business-analyst', 'market-researcher', 'competitor-analyst')`;
  const internes = [...(s.mission_cle ? [`livrable:${s.mission_cle}`] : []), ...audits.map((a) => `livrable:${a.cle}`)];
  const annexeStrategie = `<source url="livrable:${s.mission_cle ?? "strategie"}">\nStratégie v${s.version} validée : ${d.resume}\nPositionnement : ${d.positionnement}\nPropositions de valeur : ${(d.propositions_valeur ?? []).join(" ; ")}\nSegments : ${(d.segments_prioritaires ?? []).map((x) => x.segment).join(" ; ")}\nCanaux : ${(d.canaux_retenus ?? []).map((c) => `${c.canal} (${c.budget_mensuel_eur} €/mois, ${c.indicateur}, objectif ${c.objectif_mensuel}/mois)`).join(" ; ")}\n</source>`;
  const apprentissages = await texteApprentissages(sql, dep);
  const contenusValides = (await sql`select titre, texte, appel_action from mkt.contenus where departement_id = ${dep} and statut in ('valide', 'a_valider') order by cree_le limit 6`)
    .map((x) => `- ${x.titre} : ${x.texte} (${x.appel_action})`).join("\n");
  const crees: string[] = [];
  const noms: string[] = [];
  const li = voulus.has("linkedin-ads-expert") ? await mesuresLinkedinDuStratege(sql, dep, d.entonnoir?.taille_marche_cible ?? 0) : null;
  for (const [slug, canaux] of voulus) {
    // Un plan qui n'a pas abouti (aucune version ne passait contrôles et revue) est relancé une
    // fois, au tour suivant du directeur ; après deux essais, le propriétaire en est informé.
    const base = `equipe-${slug}-v${s.version}`;
    const essais = await sql`select statut, resultat from mkt.missions where departement_id = ${dep} and (cle = ${base} or cle like ${`${base}-essai%`})`;
    if (essais.some((x) => !nAPasAbouti(x as never))) continue; // en cours ou livré
    if (essais.length >= ESSAIS_EQUIPE) continue;
    const cle = essais.length ? `${base}-essai${essais.length + 1}` : base;
    const v = await versionPubliee(slug, sql);
    if (!v) continue; // spécialiste pas encore au catalogue (ex. LinkedIn Ads avant le lot L9)
    // Responsable éditorial : l'état de la Rédaction est lu maintenant et figé dans la mission
    // (le brief et les contrôles s'appuient sur la même photo).
    let redaction: { media: string; mode: string; etat: unknown; texte: string } | null = null;
    if (slug === "editorial-manager") {
      const cx = await connexionRedaction(sql, dep);
      const etat = await clientRedaction().etat(cx.media);
      redaction = { media: cx.media, mode: cx.mode, etat, texte: texteEtat(etat, cx.mode) };
    }
    const brief = {
      objectif: slug === "copywriter" ? `Rédiger les messages et contenus pour les canaux : ${canaux.join(", ")}.`
        : slug === "lead-generation-expert" ? "Proposer la cible de prospection directe, sourçable dans SIRENE, conforme à la stratégie."
        : slug === "editorial-manager" ? `Bâtir le calendrier éditorial des 4 prochaines semaines, commandé à la Rédaction, pour les canaux : ${canaux.join(", ")}.`
        : `Préparer le plan de campagne ${PLATEFORME_DU_SPECIALISTE[slug] ? plateforme(PLATEFORME_DU_SPECIALISTE[slug]).nom : ""} conforme à la stratégie et à son plafond budgétaire.`,
      perimetre: `Stratégie v${s.version} validée ; canaux concernés : ${canaux.join(", ")}.`,
      questions_cles: slug === "copywriter" ? ["Quel premier message pour chaque canal, et quelle variante à tester ?"]
        : slug === "editorial-manager" ? ["Quels sujets font avancer les segments prioritaires vers une demande de diagnostic ou un rendez-vous ?", "Quels formats pour quel canal ?"] : [],
      criteres: slug === "copywriter" ? ["un contenu par canal concerné, avec une variante pour les messages clés", "aucun chiffre absent des sources"]
        : slug === "lead-generation-expert" ? ["codes NAF réels et justifiés", "volume compté dans SIRENE", "2 comptes exemples vérifiés au registre"]
        : slug === "editorial-manager" ? ["4 à 8 sujets sur 4 semaines, reliés à un segment et à un canal de la stratégie", "aucun doublon d'un article déjà publié", "formats pris dans la liste de la Rédaction", "indicateur de résultat"]
        : ["budget dans le plafond du canal", "règles d'arrêt chiffrées"],
      contexte_entreprise: apprentissages ? `${profilTexte}\n\n${apprentissages}` : profilTexte,
      annexes: slug === "editorial-manager" ? `${annexeStrategie}\n\n<source url="redaction:${redaction!.media}">\n${redaction!.texte}\n</source>`
        : PLATEFORME_DU_SPECIALISTE[slug]
        ? `${annexeStrategie}\n\n${slug === "linkedin-ads-expert" && li ? `${li.texte}\n\n` : ""}Plafond mensuel du canal : ${(d.canaux_retenus ?? []).filter((c) => c.moyens?.includes(PLATEFORME_DU_SPECIALISTE[slug]) || canaux.includes(c.canal)).map((c) => `${c.canal} : ${c.budget_mensuel_eur} €`).join(", ") || "voir stratégie"}.\nRègles de la régie ${plateforme(PLATEFORME_DU_SPECIALISTE[slug]).nom} (SIMULÉE pour l'instant) :\n${plateforme(PLATEFORME_DU_SPECIALISTE[slug]).regles()}\n${contenusValides ? `Contenus validés du Copywriter :\n${contenusValides}` : ""}`
        : annexeStrategie,
    };
    const [aff] = await sql`insert into mkt.affectations (departement_id, agent_version_id, objet, justification)
                            values (${dep}, ${v.id}, ${TITRES[slug] ?? slug}, ${`stratégie v${s.version} : ${canaux.join(", ")}`}) returning id`;
    if (!essais.length) noms.push(v.nom); // une relance est annoncée par l'échec qui la précède
    crees.push(await creerMission({
      departementId: dep, type: "agent", titre: TITRES[slug] ?? slug, cle, affectationId: aff.id, brief, criteres: brief.criteres, outils: v.outils,
      contexte: { agent_version_id: v.id, agent_slug: v.slug, agent_nom: v.nom, agent_version: v.version, strategie_id: s.id, canaux,
                  ...(slug === "linkedin-ads-expert" && li ? { mesures_heritees: li.missions, taille_marche_cible: li.marche } : {}),
                  sources_internes: redaction ? [...internes, `redaction:${redaction.media}`] : internes,
                  ...(redaction ? { redaction: { media: redaction.media, mode: redaction.mode, etat: redaction.etat }, canaux_strategie: (d.canaux_retenus ?? []).map((c) => c.canal) } : {}) },
      plafonds: { pas: v.plafonds.pas, jetons: v.plafonds.jetons, duree_s: v.plafonds.duree_s }, enFile: true, acteur,
    }, sql));
  }
  await annoncerEquipe(sql, dep, noms).catch((e) => console.error("annonce", e));
  return crees;
}

/**
 * Ciblages LinkedIn que le stratège a mesurés et qui restent dans la cible (au plus 20 membres par
 * entreprise visée) : donnés au LinkedIn Ads Expert comme point de départ, et comptés comme mesures
 * de sa mission (il n'a pas à les refaire s'il les reprend tels quels).
 */
export async function mesuresLinkedinDuStratege(sql: Sql, dep: string, marche: number): Promise<{ texte: string; missions: string[]; marche: number }> {
  const plafond = marche > 0 ? Math.max(marche * MEMBRES_PAR_COMPTE_MAX, AUDIENCE_LARGE_TOLEREE) : Infinity;
  const ms = await sql`select me.mission_id, me.entree, (me.resultat->>'total')::int as total, me.cree_le from mkt.mesures me join mkt.missions mi on mi.id = me.mission_id
                       where me.departement_id = ${dep} and me.type = 'audience_linkedin' and me.statut = 'mesure' and mi.contexte->>'agent_slug' = 'marketing-strategist'
                         and me.cree_le > now() - interval '60 days' order by me.cree_le desc`;
  const dansLaCible = ms.filter((m) => m.total >= 300 && m.total <= plafond);
  const plafondTexte = marche > 0 ? `Marché visé : ${marche} entreprises, soit ${plafond} membres LinkedIn au plus (20 décideurs par entreprise) ; au-delà, la campagne paie surtout des gens hors cible.` : "";
  if (!dansLaCible.length) return { texte: plafondTexte, missions: [], marche };
  const vus = new Set<string>();
  const lignes = dansLaCible.filter((m) => { const k = JSON.stringify(m.entree.ciblage); if (vus.has(k)) return false; vus.add(k); return true; }).slice(0, 5)
    .map((m) => `- ${m.total} membres : ${JSON.stringify(m.entree.ciblage)}`);
  return {
    texte: `${plafondTexte}\nCiblages LinkedIn déjà mesurés par le stratège, dans la cible (du plus récent au plus ancien) ; pars de l'un d'eux et recopie-le À L'IDENTIQUE dans ta campagne (zones, fonctions, séniorités, secteurs, tailles), ou mesure toute variante avec audience_linkedin :\n${lignes.join("\n")}`.trim(),
    missions: [...new Set(dansLaCible.map((m) => String(m.mission_id)))], marche,
  };
}

// ─── Contrôles propres ─────────────────────────────────────────────────────

/** Chiffres significatifs d'un texte (prix, pourcentages, volumes), normalisés. */
export function chiffres(t: string): string[] {
  return [...String(t).matchAll(/\d[\d\s .,]*\d|\d/g)].map((m) => m[0].replace(/[\s .]/g, "").replace(",", ".")).filter((x) => x.length >= 2 || Number(x) >= 10);
}

/** Copywriter : tout chiffre d'un texte doit se retrouver dans le corpus des sources. */
export function controlerContenus(l: Livrable, corpus: string): string[] {
  const connus = new Set(chiffres(corpus));
  const problemes: string[] = [];
  const contenus = (l.donnees?.contenus as { canal: string; format?: string; titre: string; texte: string }[] | undefined) ?? [];
  if (!contenus.length) problemes.push("Aucun contenu rédigé.");
  for (const c of contenus) {
    // Un message complet : une sortie coupée (« Bonjour, ») ne doit jamais arriver au propriétaire.
    const t = String(c.texte ?? "").trim();
    const annonce = /annonce|ad\b|ads|titre|accroche|banni/i.test(`${c.format ?? ""} ${c.canal}`);
    const mots = t.split(/\s+/).filter(Boolean).length;
    if (mots < (annonce ? 6 : 25)) problemes.push(`Contenu « ${c.titre || c.canal} » : texte incomplet (${mots} mots). Écris le message en entier, en une seule chaîne, sans retours à la ligne répétés.`);
    const inconnus = chiffres(`${c.titre} ${c.texte}`).filter((x) => !connus.has(x));
    if (inconnus.length) problemes.push(`Contenu « ${c.titre || c.canal} » : chiffre(s) absent(s) des sources (${[...new Set(inconnus)].join(", ")}). Retire-les ou cite un chiffre des sources.`);
    for (const d of defautsAllegations(`${c.titre ?? ""}\n${c.texte ?? ""}`)) problemes.push(`Contenu « ${c.titre || c.canal} » : ${d}.`);
  }
  return problemes;
}

export interface CibleProposee { nom: string; description: string; naf: { code: string; activite: string }[]; departements: string[]; effectif_min: string; effectif_max: string; indices_metier: string[]; constat_type: string; offre_entree: string }

/** Lead Generation : codes NAF vérifiés sur leur libellé officiel, volume compté par le code. */
export async function controlerCible(l: Livrable): Promise<{ problemes: string[]; proposition: Proposition | null; volume: number | null; notes: string[] }> {
  const c = l.donnees?.cible as CibleProposee | undefined;
  if (!c?.nom) return { problemes: ["Aucune cible proposée."], proposition: null, volume: null, notes: [] };
  const naf = choisirNaf(c.naf ?? []);
  // Une longue liste de départements est presque toujours « toute la France » tronquée (01 à 2A,
  // sans Paris ni Lyon) : on la remplace par toute la France, ce que dit une liste vide.
  const depts = (c.departements ?? []).filter(Boolean);
  const touteLaFrance = depts.length >= 15;
  // Indices métier : des mots qu'on lit dans un nom ou sur un site (« logiciel* », « transport* »), pas des phrases.
  const indices = (c.indices_metier ?? []).map((x) => String(x).trim()).filter((x) => x.length >= 3 && x.split(/\s+/).length <= 3 && x.length <= 30 && !/[\/]$/.test(x));
  const indicesEcartes = (c.indices_metier ?? []).length - indices.length;
  const p = nettoyer({ cible_existante: "", nom: c.nom, description: c.description, naf: naf.codes, departements: touteLaFrance ? [] : depts,
    effectif_min: c.effectif_min ?? "", effectif_max: c.effectif_max ?? "", classes: [], indices_metier: indices,
    constat_type: c.constat_type ?? "", offre_entree: c.offre_entree ?? "", grille: [], sequence: {} });
  const notes = [...naf.notes, ...(p.ecartes ?? []), ...(touteLaFrance ? [`${depts.length} départements listés : cible étendue à toute la France`] : []),
    ...(indicesEcartes ? [`${indicesEcartes} indice(s) métier écarté(s) : des mots, pas des phrases`] : [])];
  const problemes: string[] = [];
  const rang = (t: string) => ["00", "01", "02", "03", "11", "12", "21", "22", "31", "32", "41", "42", "51", "52", "53"].indexOf(String(t ?? "").trim());
  if (rang(p.effectif_min) >= 0 && rang(p.effectif_max) >= 0 && rang(p.effectif_min) <= 2 && rang(p.effectif_max) >= 12) {
    problemes.push(`Tranches d'effectif ${p.effectif_min} à ${p.effectif_max} : de la très petite entreprise au grand groupe, ce n'est pas une cible. Choisis les tranches qui correspondent aux segments de la stratégie.`);
  }
  if (!p.naf.length) problemes.push(`Aucun code NAF valide pour cette cible (${notes.join(" ; ") || "codes absents"}). Donne des codes réels avec l'activité en clair.`);
  const n = p.naf.length ? await volume(p) : null;
  if (n === 0) problemes.push("La cible ne compte aucune entreprise active dans SIRENE : élargis zones, tailles ou activités.");
  return { problemes, proposition: { ...p, volume: n, ecartes: notes }, volume: n, notes };
}

// ─── Livrables acceptés → objets de travail ────────────────────────────────

export async function enregistrerContenus(sql: Sql, m: { id: string; departement_id: string }, l: Livrable): Promise<number> {
  const contenus = (l.donnees?.contenus as { canal: string; format: string; titre: string; texte: string; appel_action: string; cible: string; variante: string }[] | undefined) ?? [];
  const [deja] = await sql`select 1 from mkt.contenus where mission_id = ${m.id} limit 1`;
  if (deja) return 0;
  for (const c of contenus) {
    await sql`insert into mkt.contenus (departement_id, mission_id, canal, format, titre, texte, appel_action, cible, variante)
              values (${m.departement_id}, ${m.id}, ${c.canal}, ${c.format}, ${c.titre ?? ""}, ${c.texte}, ${c.appel_action ?? ""}, ${c.cible ?? ""}, ${c.variante ?? ""})`;
  }
  return contenus.length;
}

export async function enregistrerPropositionCible(sql: Sql, m: { id: string; departement_id: string }, p: Proposition, volumeN: number | null, notes: string[]): Promise<void> {
  const [deja] = await sql`select 1 from mkt.propositions_cibles where mission_id = ${m.id}`;
  if (deja) return;
  await sql`insert into mkt.propositions_cibles (departement_id, mission_id, proposition, volume, notes)
            values (${m.departement_id}, ${m.id}, ${sql.json(p as never)}, ${volumeN}, ${notes})`;
}

// ─── Décisions du propriétaire ─────────────────────────────────────────────

export async function deciderContenu(user: Pick<SessionUser, "id">, id: string, decision: "valide" | "refuse", commentaire = "", sql: Sql = sysSql()): Promise<void> {
  const [c] = await sql`select departement_id, statut from mkt.contenus where id = ${id}`;
  if (!c) throw new ErreurMetier("contenu introuvable");
  if (!(await peutGerer(user.id, c.departement_id, sql))) throw new ErreurDroit("droit insuffisant");
  await sql`update mkt.contenus set statut = ${decision}, commentaire = ${commentaire.trim() || null}, decide_par = ${user.id}, decide_le = now() where id = ${id}`;
  await journaliser(sql, { departementId: c.departement_id, acteurType: "utilisateur", acteurId: user.id, action: `contenu.${decision}`, cibleType: "contenu", cibleId: id });
  await relierMessagesAuxSequences(sql, c.departement_id);
}

/**
 * Les messages de prospection validés par le propriétaire deviennent le modèle des séquences des
 * cibles créées depuis la direction : emails dans l'ordre (premier message, relance, dernier
 * message), message LinkedIn pour l'invitation. Le moteur de prospection en garde la structure et
 * le ton, et y met les constats propres à chaque entreprise. Un exemple saisi à la main dans la
 * cible n'est jamais écrasé ; un exemple venu d'ici est mis à jour (ou retiré) avec les décisions.
 */
export async function relierMessagesAuxSequences(sql: Sql, dep: string): Promise<number> {
  const lignes = await sql`select l.code, l.sequence_modele from mkt.propositions_cibles pc join hub.lignes l on l.code = pc.ligne_code
                           where pc.departement_id = ${dep} and pc.statut = 'creee'`;
  if (!lignes.length) return 0;
  const valides = await sql`select canal, format, texte from mkt.contenus where departement_id = ${dep} and statut = 'valide' order by cree_le`;
  const propre = (t: string) => {
    const x = sansSalutation(String(t).replace(/\[(pr[ée]nom|nom|entreprise|soci[ée]t[ée])\]/gi, "").replace(/[ \t]{2,}/g, " "));
    return x.charAt(0).toUpperCase() + x.slice(1); // « Bonjour, lorsqu'un… » → « Lorsqu'un… »
  };
  const emails = valides.filter((c) => /e-?mail/i.test(`${c.canal} ${c.format}`) && !/linkedin/i.test(`${c.canal} ${c.format}`)).map((c) => propre(c.texte));
  // Canal et format varient selon le Copywriter (« LinkedIn / InMail », « Prospection directe / LinkedIn ») ; les annonces sont exclues.
  const linkedin = valides.filter((c) => /linkedin/i.test(`${c.canal} ${c.format}`) && !/annonce|ads|sponsor|publicit/i.test(`${c.canal} ${c.format}`)).map((c) => propre(c.texte));
  const exemples: Partial<Record<CleEtape, string>> = { j0: emails[0], j7: emails[1], j14: emails[2], linkedin_note: linkedin[0] };
  let n = 0;
  for (const l of lignes) {
    const m = modele(l.sequence_modele) as Record<CleEtape, Etape & { origine?: string }>;
    let change = false;
    for (const k of ["j0", "j7", "j14", "linkedin_note"] as const) {
      const e = m[k];
      const manuel = e.exemple.trim() && e.origine !== "copywriter";
      if (manuel) continue;
      const nouveau = exemples[k] ?? "";
      if (nouveau === e.exemple && (nouveau ? e.origine === "copywriter" : !e.origine)) continue;
      m[k] = nouveau ? { ...e, exemple: nouveau, origine: "copywriter" } : { consigne: e.consigne, exemple: "" };
      change = true;
    }
    if (change) {
      await sql`update hub.lignes set sequence_modele = ${sql.json(m as never)}, maj_le = now() where code = ${l.code}`;
      n++;
    }
  }
  return n;
}

/** Crée la cible proposée dans la prospection BH (envoi et enrichissement fermés jusqu'à décision humaine). */
export async function creerCibleProposee(user: SessionUser, id: string, sql: Sql = sysSql()): Promise<string> {
  const [pc] = await sql`select pc.*, d.societe_code from mkt.propositions_cibles pc join mkt.departements d on d.id = pc.departement_id where pc.id = ${id}`;
  if (!pc) throw new ErreurMetier("proposition introuvable");
  if (!(await peutGerer(user.id, pc.departement_id, sql))) throw new ErreurDroit("droit insuffisant");
  if (pc.statut !== "proposee") throw new ErreurMetier("proposition déjà traitée");
  const code = await creerCible(pc.societe_code, pc.proposition as Proposition, user.id, user.superAdmin);
  await sql`update mkt.propositions_cibles set statut = 'creee', ligne_code = ${code}, decide_par = ${user.id}, decide_le = now() where id = ${id}`;
  await journaliser(sql, { departementId: pc.departement_id, acteurType: "utilisateur", acteurId: user.id, action: "cible.creee", cibleType: "ligne", cibleId: code });
  await signaler(pc.departement_id, "cible_creee", { ligne: code }, sql);
  await relierMessagesAuxSequences(sql, pc.departement_id);
  return code;
}
