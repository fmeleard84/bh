import { sysSql } from "../db";
import { json, prompt } from "../ia";
import { normaliser } from "../texte";
import { evenement } from "./runs";

/**
 * F5 — Scorer. Deux notes, transparentes :
 *  - score_fit (règles, sans IA) : la société est-elle dans la cible et joignable ?
 *  - score_signal (Qualificateur) : somme des points des critères de la grille
 *    que les faits prouvés établissent.
 * score_total = 25 % fit + 75 % signal. Le statut « qualifie » exige en plus une
 * fiche complète (cahier §2) : sinon le compte reste « enrichi », avec sa note.
 *
 * Garde-fous côté code : un critère ou un constat qui cite un fait inexistant
 * est retiré ; la classe décide de l'écart et du re-routage, pas le modèle.
 *
 * Confiance de la classe : le service decide de Trooper (probabilités du modèle) relit les
 * mêmes faits. S'il est en désaccord, ou sûr à moins de 0,7, le compte n'est pas écarté
 * automatiquement : il reste « enrichi », la classe est marquée « à vérifier ».
 */
export const SEUIL_CONFIANCE_CLASSE = 0.7;

/** Classe et confiance données par /v1/decide ; null si le service ne répond pas. */
export async function confianceClasse(contexte: string, definitions: Record<string, string>, classes: string[]): Promise<{ classe: string; confiance: number } | null> {
  const base = (process.env.TROOPER_LLM_URL ?? "http://172.18.0.1:17138/v1").replace(/\/v1$/, "");
  try {
    const res = await fetch(`${base}/v1/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        context: contexte.slice(0, 12000),
        system: ["Tu classes une société d'après ce qu'elle FAIT réellement, selon les faits relevés sur son site. Classes :",
          ...Object.entries(definitions).map(([k, v]) => `${k} : ${v}`),
          "autre : aucune de ces classes, ou faits insuffisants pour trancher."].join("\n"),
        questions: [{ id: "classe", kind: "choice", question: "Classe d'activité de la société ?", choices: classes }],
        priority: 5,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) return null;
    const a = ((await res.json()) as { answers: { classe: { value: string; confidence?: number } } }).answers.classe;
    return { classe: a.value, confiance: a.confidence ?? 0 };
  } catch {
    return null;
  }
}
/** Mots-indices de la ligne (« oeno* » : toute fin de mot) → expression ; liste vide : aucune exigence. */
export function indices(mots: string[]): RegExp | null {
  const motifs = mots.map((m) => normaliser(m.replace(/\*$/, "")) + (m.endsWith("*") ? "\\w*" : "")).filter((m) => m && m !== "\\w*");
  return motifs.length ? new RegExp(`\\b(${motifs.join("|")})\\b`) : null;
}

/**
 * Majorité de trois lectures : classe la plus citée (la première en cas d'égalité), chaque critère vrai
 * s'il l'est au moins deux fois (faits réunis des lectures qui le disent vrai) ; constats et raisons
 * de la première lecture qui a la classe retenue.
 */
export function majorite(ls: Sortie[]): Sortie {
  const n = new Map<string, number>();
  for (const l of ls) n.set(l.classe_activite, (n.get(l.classe_activite) ?? 0) + 1);
  const classe = [...n].sort((a, b) => b[1] - a[1])[0][0];
  const base = ls.find((l) => l.classe_activite === classe)!;
  const criteres = base.criteres.map((_, i) => {
    const vrais = ls.filter((l) => l.criteres[i]?.vrai);
    return { vrai: vrais.length * 2 > ls.length, faits: vrais.length * 2 > ls.length ? [...new Set(vrais.flatMap((l) => l.criteres[i].faits))] : [] };
  });
  return { ...base, classe_activite: classe, criteres };
}

/** « … clientèle professionnelle [2, 3]. » → « … clientèle professionnelle. » */
const sansRenvois = (t: string) => t.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").trim();

interface Sortie {
  classe_activite: string;
  criteres: { vrai: boolean; faits: number[] }[];
  constats: { texte: string; fait: number }[];
  raisons: string[];
}

export async function scorer(siren: string, ligneCode: string) {
  const sql = sysSql();
  const [l] = await sql`select * from hub.lignes where code = ${ligneCode}`;
  const [e] = await sql`select * from hub.entreprises where siren = ${siren}`;
  const signaux = await sql`select id, type, valeur, valeur_num, preuve_url, extrait from hub.signaux where siren = ${siren} order by id`;
  const contacts = await sql`select * from hub.contacts where siren = ${siren} and role_cible and not opt_out`;
  const grille = l.grille_signal as { critere: string; points: number }[];
  // Classes : celles de toutes les lignes (définitions dans les fiches), pour pouvoir re-router.
  const definitions: Record<string, string> = {};
  for (const x of await sql`select classes from hub.lignes`) Object.assign(definitions, x.classes);
  const classes = [...Object.keys(definitions), "autre"];

  // ─── Fit : règles fixes, lisibles par un humain ─────────────────────────
  const fit = { cible: 0, nom: 0, site: 0, dirigeant: 0, joignable: 0 };
  if ((l.naf as string[]).includes(e.naf) && (!(l.departements as string[]).length || (l.departements as string[]).includes(e.departement))) fit.cible = 40; // aucun département : toute la France
  const metier = indices(l.indices_metier);
  if (metier?.test(normaliser(`${e.nom} ${e.enseignes.join(" ")}`))) fit.nom = 10;
  if (e.site_verifie) fit.site = 20;
  if (contacts.length) fit.dirigeant = 15;
  if (contacts.some((c) => c.email_statut === "valide" || c.telephone_mobile) || e.telephone) fit.joignable = 15;
  const scoreFit = Object.values(fit).reduce((a, b) => a + b, 0);

  // ─── Signal : le Qualificateur, seulement s'il a des faits à lire ───────
  let sortie: Sortie = { classe_activite: "autre", criteres: [], constats: [], raisons: ["aucun fait relevé sur un site prouvé"] };
  let moteur = "regles";
  let controleClasse: { decide: string; confiance: number; sure: boolean } | null = null;
  let constats: { texte: string; preuve_url: string; signal_id: number }[] = [];
  if (signaux.length) {
    const numero = new Map(signaux.map((s, i) => [i + 1, s]));
    const lignesFaits = [...numero].map(([n, s]) => `[${n}] ${s.type} : ${s.valeur}${s.valeur_num != null ? ` (${s.valeur_num})` : ""} — « ${s.extrait} »`);
    const verif = confianceClasse([`Société : ${e.nom}, ${e.commune}.`, "Faits :", ...lignesFaits].join("\n"), definitions, classes);
    const systeme = await prompt("qualificateur");
    const lire = () => json<Sortie>({
      systeme,
      utilisateur: [
        `Ligne : ${l.nom}. Classes retenues par cette ligne : ${l.classes_retenues.join(", ")}.`,
        "Classes possibles :",
        ...Object.entries(definitions).map(([k, v]) => `- ${k} : ${v}`),
        "- autre : aucune de ces classes, ou faits insuffisants pour trancher.",
        `Société : ${e.nom}, ${e.commune}.`,
        "", "Faits :",
        ...lignesFaits,
        "", "Grille (dans l'ordre) :",
        ...grille.map((g, i) => `${i + 1}. ${g.critere}`),
      ].join("\n"),
      schema: {
        type: "object", additionalProperties: false, required: ["classe_activite", "criteres", "constats", "raisons"],
        properties: {
          classe_activite: { type: "string", enum: classes },
          criteres: { type: "array", minItems: grille.length, maxItems: grille.length, items: {
            type: "object", additionalProperties: false, required: ["vrai", "faits"],
            properties: { vrai: { type: "boolean" }, faits: { type: "array", maxItems: 6, items: { type: "integer" } } } } },
          constats: { type: "array", maxItems: 3, items: {
            type: "object", additionalProperties: false, required: ["texte", "fait"],
            properties: { texte: { type: "string", maxLength: 300 }, fait: { type: "integer" } } } },
          raisons: { type: "array", maxItems: 3, items: { type: "string", maxLength: 300 } },
        },
      },
      maxTokens: 2500,
    });
    // Deux lectures ; si elles divergent (classe ou un critère), une troisième tranche à la majorité, critère par critère.
    // À faits identiques et température nulle, TTOM obtenait 75 ou 68 selon que « multi-sites » était coché (banc du 2026-12-08).
    const lectures = [await lire(), await lire()];
    const cle = (x: Sortie) => `${x.classe_activite}|${x.criteres.map((c) => (c.vrai ? 1 : 0)).join("")}`;
    if (cle(lectures[0].data) !== cle(lectures[1].data)) lectures.push(await lire());
    const r = lectures[0];
    sortie = lectures.length === 2 ? r.data : majorite(lectures.map((x) => x.data));
    sortie.raisons = sortie.raisons.map(sansRenvois);
    const v = await verif;
    controleClasse = v ? { decide: v.classe, confiance: Math.round(v.confiance * 100) / 100,
                          sure: v.classe === sortie.classe_activite && v.confiance >= SEUIL_CONFIANCE_CLASSE } : null;
    moteur = `llm:${r.modele}`;
    // Un critère sans fait existant n'est pas établi ; un constat sans fait existant est retiré.
    sortie.criteres = sortie.criteres.map((c) => ({ vrai: c.vrai && c.faits.some((n) => numero.has(n)), faits: c.faits.filter((n) => numero.has(n)) }));
    constats = sortie.constats.filter((c) => numero.has(c.fait))
      .map((c) => ({ texte: sansRenvois(c.texte), preuve_url: numero.get(c.fait)!.preuve_url as string, signal_id: Number(numero.get(c.fait)!.id) }));
  }

  const scoreSignal = Math.min(100, grille.reduce((s, g, i) => s + (sortie.criteres[i]?.vrai ? g.points : 0), 0));
  const retenue = (l.classes_retenues as string[]).includes(sortie.classe_activite);
  const scoreTotal = retenue ? Math.round(0.25 * scoreFit + 0.75 * scoreSignal) : 0;
  const raisons = { fit, classe: sortie.raisons, criteres: grille.map((g, i) => ({ ...g, vrai: !!sortie.criteres[i]?.vrai })),
                    ...(controleClasse ? { confiance_classe: controleClasse } : {}) };

  await sql`insert into hub.scores (siren, ligne_code, version_grille, score_fit, score_signal, score_total, classe_activite, raisons, constats, moteur)
            values (${siren}, ${ligneCode}, ${l.grille_version}, ${scoreFit}, ${scoreSignal}, ${scoreTotal}, ${sortie.classe_activite},
                    ${sql.json(raisons as never)}, ${sql.json(constats as never)}, ${moteur})
            on conflict (siren, ligne_code, version_grille) do update set score_fit = excluded.score_fit, score_signal = excluded.score_signal,
              score_total = excluded.score_total, classe_activite = excluded.classe_activite, raisons = excluded.raisons,
              constats = excluded.constats, moteur = excluded.moteur, calcule_le = now()`;

  // ─── Statut ─────────────────────────────────────────────────────────────
  let statut = "enrichi";
  let motif: string | null = null;
  let rerouter: string | null = null;
  // Sans site, un profil LinkedIn trop pauvre donne « autre » faute d'information : ce n'est pas un motif d'écart.
  const ecartable = e.site_verifie || sortie.classe_activite !== "autre";
  // Un écart repose sur la classe : sans accord sûr des deux lectures, l'humain tranche.
  const classeSure = controleClasse?.sure ?? true;
  if (signaux.length && !retenue && ecartable && !classeSure) {
    motif = `classe ${sortie.classe_activite} à vérifier (decide : ${controleClasse!.decide}, confiance ${controleClasse!.confiance})`;
  } else if (signaux.length && !retenue && ecartable) {
    statut = "ecarte";
    motif = `classe ${sortie.classe_activite}`;
    const [autre] = await sql`select code from hub.lignes where ${sortie.classe_activite} = any(classes_retenues) and code <> ${ligneCode} limit 1`;
    rerouter = autre?.code ?? null;
  } else if (e.site_verifie) {
    const contactVerifie = contacts.some((c) => c.email_statut === "valide" || c.telephone_mobile || c.linkedin_url);
    const complete = contactVerifie && constats.length >= 3;
    // Classe retenue mais decide la place hors de la ligne, ou doute : pas de prospection sans regard humain.
    const douteRetenue = retenue && controleClasse !== null && !controleClasse.sure && !(l.classes_retenues as string[]).includes(controleClasse.decide);
    if (complete && scoreTotal >= l.seuil_score && !douteRetenue) statut = "qualifie";
    if (douteRetenue) motif = `classe ${sortie.classe_activite} à vérifier (decide : ${controleClasse!.decide}, confiance ${controleClasse!.confiance})`;
  } else if (retenue && constats.length >= 1 && contacts.some((c) => c.linkedin_url) && (l.canaux_autorises as string[]).includes("linkedin")
             && (metier?.test(normaliser(`${e.nom} ${e.enseignes.join(" ")} ${signaux.map((x) => `${x.valeur} ${x.extrait}`).join(" ")}`)) ?? true)) {
    // La voie LinkedIn exige un indice du métier de la ligne (nom, enseigne ou profil) : « agent commercial » seul ne dit pas de quoi.
    // Voie LinkedIn : sans site, la grille ne peut pas être notée ; un agent confirmé par son profil
    // est qualifié pour le seul canal LinkedIn (humain), quel que soit le seuil.
    statut = "qualifie";
    (raisons as Record<string, unknown>).voie = "linkedin";
  }
  if ((raisons as Record<string, unknown>).voie) {
    await sql`update hub.scores set raisons = ${sql.json(raisons as never)} where siren = ${siren} and ligne_code = ${ligneCode} and version_grille = ${l.grille_version}`;
  }
  await sql`update hub.ciblages set statut = ${statut}, motif_ecart = ${motif}, rerouter_vers = ${rerouter}, score_total = ${scoreTotal}, maj_le = now()
            where siren = ${siren} and ligne_code = ${ligneCode} and statut in ('source', 'enrichi', 'qualifie', 'ecarte')`;
  if (rerouter) {
    await sql`insert into hub.ciblages (siren, ligne_code) values (${siren}, ${rerouter}) on conflict do nothing`;
  }
  await evenement({ siren, ligne: ligneCode, type: "score", donnees: { scoreFit, scoreSignal, scoreTotal, classe: sortie.classe_activite, statut, rerouter }, acteur: "F5" });
  return { siren, classe: sortie.classe_activite, scoreFit, scoreSignal, scoreTotal, statut, constats: constats.length };
}
