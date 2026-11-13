import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import type { Livrable } from "./controles";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { signaler } from "./evenements";
import { ErreurTransitoire } from "./orchestrateur";
import { clientUmami } from "./umami";

/**
 * Pôle éditorial. La Rédaction (salle de rédaction multi-médias, /opt/blog) est le moteur : veille,
 * dossier de recherche, article vérifié fait par fait, déclinaisons (couverture, post LinkedIn,
 * vidéo courte 9:16…), publication selon l'autonomie réglée par média, mesure.
 *
 * La direction marketing ne refait rien de cela. Elle :
 *   1. lit l'état éditorial du média (ligne, formats, ce qui est publié et lu, enseignements) ;
 *   2. fait bâtir par le Responsable éditorial un calendrier relié à la stratégie validée ;
 *   3. soumet ce calendrier au propriétaire, sujet par sujet ;
 *   4. envoie les sujets approuvés en commandes (idempotentes), puis suit production et publication.
 *
 * Sans jeton (REDACTION_API_TOKEN) ou en essai, un simulateur tient le rôle de la Rédaction : tout ce
 * qui en sort est marqué simulation.
 */
type Sql = postgres.Sql;

export interface FormatMedia { format: string; nom: string; autonomie?: string; type?: string; depuis?: string[] }
export interface EtatMedia {
  media: { slug: string; nom: string; domaine: string | null };
  formats_actifs: FormatMedia[];
  formats_disponibles: FormatMedia[];
  ligne: { voix: string[]; adresse: string | null; technicite: string | null; registre: string | null; mots_bannis: string[] };
  strategie: unknown;
  recents: { titre: string | null; statut: string; url: string | null; publie_le: string | null; vues_30j: number | null }[];
  audience_30j: { vues: number; pages: number; par_article?: boolean };
  enseignements: { periode: string; synthese: string; points: unknown } | null;
}
export interface CommandeRedaction { cle: string; titre: string; angle: string; pourquoi: string; consignes: string; formats: string[] }
export interface SuiviCommande {
  cle: string; statut: string; sujet_id?: string; titre?: string; url: string | null; publie_le: string | null;
  erreur: string | null; vues_30j: number | null; declinaisons: { format: string; statut: string; url: string | null }[];
}

export interface CommandeVisuel { cle: string; titre: string; texte: string; appel_action?: string; formats: string[] }
export interface SuiviVisuel { cle: string; statut: "en_production" | "pret" | "erreur" | "inconnue"; visuels: { format: string; statut: string; erreur?: string | null; images: { url: string; w: number | null; h: number | null }[]; texte?: string | null }[] }

export interface ClientRedaction {
  mode: "live" | "simulation";
  etat(slug: string): Promise<EtatMedia>;
  commander(slug: string, c: CommandeRedaction): Promise<{ sujet_id: string; cree: boolean }>;
  suivre(slug: string, cles: string[]): Promise<SuiviCommande[]>;
  /** Visuels d'une campagne à la charte du média (support interne, jamais publié). */
  commanderVisuels(slug: string, c: CommandeVisuel): Promise<{ support_id: string; cree: boolean }>;
  suivreVisuels(slug: string, cles: string[]): Promise<SuiviVisuel[]>;
}

// ─── Client HTTP (API v1 de la Rédaction) ─────────────────────────────────

function clientHttp(base: string, jeton: string): ClientRedaction {
  const appel = async <T,>(chemin: string, init: RequestInit = {}): Promise<T> => {
    let r: Response;
    try {
      r = await fetch(`${base.replace(/\/$/, "")}${chemin}`, {
        ...init, signal: AbortSignal.timeout(60_000),
        headers: { authorization: `Bearer ${jeton}`, "content-type": "application/json", ...(init.headers ?? {}) },
      });
    } catch (e) {
      throw new ErreurTransitoire(`Rédaction injoignable : ${(e as Error).message}`);
    }
    const corps = await r.json().catch(() => ({})) as { erreur?: string };
    if (r.status >= 500 || r.status === 429) throw new ErreurTransitoire(`Rédaction ${r.status} : ${corps.erreur ?? ""}`);
    if (!r.ok) throw new ErreurMetier(`Rédaction ${r.status} : ${corps.erreur ?? "refus"}`);
    return corps as T;
  };
  return {
    mode: "live",
    etat: (slug) => appel<EtatMedia>(`/api/v1/media/${encodeURIComponent(slug)}/etat`),
    commander: (slug, c) => appel(`/api/v1/media/${encodeURIComponent(slug)}/commandes`, { method: "POST", body: JSON.stringify(c) }),
    suivre: async (slug, cles) => (await appel<{ commandes: SuiviCommande[] }>(`/api/v1/media/${encodeURIComponent(slug)}/commandes?cles=${cles.map(encodeURIComponent).join(",")}`)).commandes,
    commanderVisuels: (slug, c) => appel(`/api/v1/media/${encodeURIComponent(slug)}/visuels`, { method: "POST", body: JSON.stringify(c) }),
    suivreVisuels: async (slug, cles) => (await appel<{ visuels: SuiviVisuel[] }>(`/api/v1/media/${encodeURIComponent(slug)}/visuels?cles=${cles.map(encodeURIComponent).join(",")}`)).visuels,
  };
}

// ─── Simulateur (essais, et tant que la Rédaction n'est pas connectée) ────

const ETAPES = ["en_production", "en_production", "a_relire", "publiee"];
export function clientSimule(): ClientRedaction {
  const commandes = new Map<string, { suivis: number; c: CommandeRedaction }>();
  const visuels = new Map<string, { suivis: number; c: CommandeVisuel }>();
  return {
    mode: "simulation",
    async etat(slug) {
      return {
        media: { slug, nom: `${slug} (Rédaction simulée)`, domaine: null },
        formats_actifs: [{ format: "article", nom: "Article", autonomie: "review" }, { format: "cover-image", nom: "Couverture", autonomie: "review" }, { format: "linkedin-post", nom: "Post LinkedIn", autonomie: "review" }],
        formats_disponibles: [{ format: "linkedin-post", nom: "Post LinkedIn", type: "derivative", depuis: ["article"] }, { format: "short-video", nom: "Vidéo courte", type: "derivative", depuis: ["article"] }, { format: "newsletter", nom: "Newsletter", type: "derivative", depuis: ["article"] }],
        ligne: { voix: ["Clair : des phrases simples"], adresse: "vous", technicite: "initie", registre: null, mots_bannis: ["révolutionnaire", "incontournable"] },
        strategie: null, recents: [], audience_30j: { vues: 0, pages: 0, par_article: false }, enseignements: null,
      };
    },
    async commander(_slug, c) {
      const deja = commandes.has(c.cle);
      if (!deja) commandes.set(c.cle, { suivis: 0, c });
      return { sujet_id: `sim-${c.cle}`, cree: !deja };
    },
    async suivre(_slug, cles) {
      return cles.map((cle) => {
        const x = commandes.get(cle);
        if (!x) return { cle, statut: "inconnue", url: null, publie_le: null, erreur: null, vues_30j: null, declinaisons: [] };
        x.suivis++;
        const statut = ETAPES[Math.min(x.suivis - 1, ETAPES.length - 1)];
        return {
          cle, statut, sujet_id: `sim-${cle}`, titre: x.c.titre, url: statut === "publiee" ? `https://exemple.invalid/blog/${cle}` : null,
          publie_le: statut === "publiee" ? new Date().toISOString() : null, erreur: null, vues_30j: statut === "publiee" ? 0 : null,
          declinaisons: x.c.formats.map((f) => ({ format: f, statut: statut === "publiee" ? "a_relire" : "en_production", url: null })),
        };
      });
    },
    async commanderVisuels(_slug, c) {
      const deja = visuels.has(c.cle);
      if (!deja) visuels.set(c.cle, { suivis: 0, c });
      return { support_id: `sim-${c.cle}`, cree: !deja };
    },
    async suivreVisuels(_slug, cles) {
      return cles.map((cle) => {
        const x = visuels.get(cle);
        if (!x) return { cle, statut: "inconnue" as const, visuels: [] };
        x.suivis++;
        const pret = x.suivis >= 2;
        return { cle, statut: pret ? "pret" as const : "en_production" as const,
          visuels: x.c.formats.map((f) => ({ format: f, statut: pret ? "a_relire" : "en_production", images: pret ? [{ url: `https://exemple.invalid/visuels/${cle}-${f}.png`, w: 1080, h: 1350 }] : [], texte: pret ? x.c.texte : null })) };
      });
    },
  };
}

let clientForce: ClientRedaction | null = null;
let simuleDefaut: ClientRedaction | null = null;
/** Tests : un client imposé (null pour revenir au client réel ou simulé selon la configuration). */
export function brancherRedaction(c: ClientRedaction | null) { clientForce = c; }
export function clientRedaction(): ClientRedaction {
  if (clientForce) return clientForce;
  const jeton = process.env.REDACTION_API_TOKEN ?? "";
  if (jeton.length >= 24) return clientHttp(process.env.REDACTION_URL ?? "https://api.lefrero.com", jeton);
  simuleDefaut ??= clientSimule();
  return simuleDefaut;
}

/** Média de la Rédaction d'une société : même code par défaut, table REDACTION_MEDIAS="ttgg=tontongg,…". */
export function mediaDe(societe: string): string {
  const table = new Map((process.env.REDACTION_MEDIAS ?? "ttgg=tontongg").split(",").map((x) => x.split("=").map((y) => y.trim()) as [string, string]).filter(([a, b]) => a && b));
  return table.get(societe) ?? societe;
}

/** Connexion du département à son média (créée une fois). */
export async function connexionRedaction(sql: Sql, dep: string): Promise<{ id: string; media: string; mode: "live" | "simulation" }> {
  const [d] = await sql`select societe_code from mkt.departements where id = ${dep}`;
  const media = mediaDe(d.societe_code);
  const mode = clientRedaction().mode;
  const [cx] = await sql`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle)
                         values (${dep}, 'redaction', ${mode}, ${media}, ${mode === "live" ? `Rédaction : média ${media}` : `Rédaction simulée (${media})`})
                         on conflict (departement_id, fournisseur, compte_externe) do update set mode = excluded.mode, libelle = excluded.libelle, statut = 'active'
                         returning id`;
  return { id: cx.id, media, mode };
}

/** Résumé de l'état éditorial pour un brief (Responsable éditorial) ou le contexte du directeur. */
export function texteEtat(e: EtatMedia, mode: string): string {
  const pub = e.recents.filter((r) => r.statut === "publiee");
  return [
    `Média « ${e.media.nom} » (${e.media.slug})${mode === "simulation" ? " — RÉDACTION SIMULÉE" : ""}.`,
    `Formats actifs (orthographe exacte) : ${e.formats_actifs.map((f) => `${f.format} [${f.autonomie === "auto" ? "publication automatique" : "relecture humaine"}]`).join(", ")}.`,
    `Déclinaisons possibles depuis un article : ${e.formats_disponibles.filter((f) => f.type === "derivative" && (f.depuis ?? []).includes("article")).map((f) => `${f.format} (${f.nom})`).join(", ")}.`,
    `Ligne éditoriale : ${e.ligne.voix.join(" ; ")}. Adresse : ${e.ligne.adresse ?? "?"}. Mots bannis : ${e.ligne.mots_bannis.join(", ") || "aucun"}.`,
    `Déjà publié (ne pas refaire) :\n${pub.slice(0, 25).map((r) => `- ${r.titre}${r.vues_30j != null ? ` (${r.vues_30j} vues sur 30 jours)` : ""}`).join("\n") || "- rien"}`,
    `Audience du blog sur 30 jours : ${e.audience_30j.vues} vues${e.audience_30j.par_article === false ? " (pas de mesure par article : le site affiche les articles sous ses propres adresses)" : ""}.`,
    e.enseignements ? `Derniers enseignements de la Rédaction (${e.enseignements.periode}) : ${e.enseignements.synthese}` : "",
  ].filter(Boolean).join("\n");
}

// ─── Contrôles du calendrier ──────────────────────────────────────────────

export interface SujetCalendrier { semaine: number; titre: string; angle: string; pourquoi: string; canal: string; segment: string; formats: string[]; indicateur: string }

const mots = (t: string) => new Set(String(t).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 3).map((w) => w.replace(/(s|x)$/, "")));
/** Proximité de deux titres (Jaccard sur les mots significatifs). */
export function proximite(a: string, b: string): number {
  const x = mots(a); const y = mots(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / (x.size + y.size - n);
}

export function controlerCalendrier(l: Livrable, e: EtatMedia, canaux: string[]): string[] {
  const p: string[] = [];
  // L'article est toujours produit : le citer dans les formats n'est pas une faute, on l'ignore.
  const sujets = ((l.donnees?.calendrier as SujetCalendrier[] | undefined) ?? []).map((s) => ({ ...s, formats: (s.formats ?? []).filter((f) => f !== "article") }));
  if (sujets.length < 3) p.push(`Calendrier de ${sujets.length} sujet(s) : il en faut au moins 3, répartis sur 4 semaines.`);
  const declinables = new Set(e.formats_disponibles.filter((f) => f.type === "derivative" && (f.depuis ?? []).includes("article")).map((f) => f.format));
  for (const f of e.formats_actifs) if (f.format !== "article") declinables.add(f.format);
  const deja = e.recents.map((r) => r.titre ?? "").filter(Boolean);
  const bannis = e.ligne.mots_bannis.map((m) => m.toLowerCase());
  for (const [i, s] of sujets.entries()) {
    const n = `Sujet ${i + 1} (« ${s.titre} »)`;
    if (!(s.semaine >= 1 && s.semaine <= 4)) p.push(`${n} : semaine ${s.semaine} hors de 1 à 4.`);
    const inconnus = (s.formats ?? []).filter((f) => !declinables.has(f));
    if (inconnus.length) p.push(`${n} : format(s) inconnu(s) de la Rédaction : ${inconnus.join(", ")}. Formats possibles : ${[...declinables].join(", ")}.`);
    if (!canaux.some((c) => proximite(c, s.canal) > 0 || c.toLowerCase().includes(s.canal.toLowerCase()) || s.canal.toLowerCase().includes(c.toLowerCase()))) {
      p.push(`${n} : canal « ${s.canal} » absent de la stratégie validée (${canaux.join(" ; ")}).`);
    }
    const proche = deja.find((t) => proximite(t, s.titre) >= 0.5);
    if (proche) p.push(`${n} : trop proche d'un article déjà produit (« ${proche} »). Trouve un autre angle.`);
    const autres = sujets.slice(0, i).find((x) => proximite(x.titre, s.titre) >= 0.5);
    if (autres) p.push(`${n} : doublon de « ${autres.titre} » dans ton calendrier.`);
    const b = bannis.find((m) => `${s.titre} ${s.angle}`.toLowerCase().includes(m));
    if (b) p.push(`${n} : contient un mot banni par la ligne éditoriale (« ${b} »).`);
    if (/clic|impression|vue|like|abonn|follower|port[ée]e/i.test(s.indicateur) && !/rendez|d[ée]mo|lead|contact|diagnostic|inscription|t[ée]l[ée]chargement|demande/i.test(s.indicateur)) {
      p.push(`${n} : indicateur de vanité (${s.indicateur}) ; relie le sujet à un résultat (demande de diagnostic, rendez-vous, lead).`);
    }
  }
  return p;
}

// ─── Livrable accepté → sujets proposés au propriétaire ───────────────────

export async function proposerCalendrier(sql: Sql, m: { id: string; departement_id: string }, l: Livrable): Promise<number> {
  const [deja] = await sql`select 1 from mkt.commandes_editoriales where mission_id = ${m.id} limit 1`;
  if (deja) return 0;
  const cx = await connexionRedaction(sql, m.departement_id);
  const sujets = ((l.donnees?.calendrier as SujetCalendrier[] | undefined) ?? []).map((s) => ({ ...s, formats: (s.formats ?? []).filter((f) => f !== "article") }));
  await sql.begin(async (tx) => {
    // Un nouveau calendrier remplace les sujets restés sans décision du précédent.
    await tx`update mkt.commandes_editoriales set statut = 'refusee', erreur = 'remplacé par un nouveau calendrier', maj_le = now()
             where departement_id = ${m.departement_id} and statut = 'proposee' and mission_id is not null`;
    for (const [i, s] of sujets.entries()) {
      await tx`insert into mkt.commandes_editoriales (departement_id, connexion_id, mission_id, cle, semaine, titre, angle, pourquoi, canal, segment, formats, indicateur)
               values (${m.departement_id}, ${cx.id}, ${m.id}, ${`bh-${m.id.slice(0, 8)}-${i + 1}`}, ${s.semaine}, ${s.titre}, ${s.angle}, ${s.pourquoi},
                       ${s.canal}, ${s.segment || null}, ${s.formats ?? []}, ${s.indicateur || null})`;
    }
    await journaliser(tx, { departementId: m.departement_id, acteurType: "directeur", acteurId: m.id, action: "calendrier.propose", cibleType: "mission", cibleId: m.id, metadonnees: { sujets: sujets.length } });
  });
  await signaler(m.departement_id, "calendrier_propose", { mission_id: m.id, sujets: sujets.length }, sql);
  return sujets.length;
}

// ─── Décisions du propriétaire ────────────────────────────────────────────

/** Approuver ou refuser des sujets du calendrier. Les approuvés partent à la Rédaction par l'agenda. */
export async function deciderSujets(user: Pick<SessionUser, "id">, ids: string[], decision: "approuvee" | "refusee", sql: Sql = sysSql()): Promise<number> {
  if (!ids.length) return 0;
  const rows = await sql`select id, departement_id from mkt.commandes_editoriales where id = any(${ids}::uuid[]) and statut = 'proposee'`;
  if (!rows.length) throw new ErreurMetier("sujets déjà traités");
  const deps = [...new Set(rows.map((r) => r.departement_id as string))];
  for (const d of deps) if (!(await peutGerer(user.id, d, sql))) throw new ErreurDroit("droit insuffisant");
  await sql`update mkt.commandes_editoriales set statut = ${decision}, decidee_par = ${user.id}, maj_le = now() where id = any(${rows.map((r) => r.id)}::uuid[]) and statut = 'proposee'`;
  for (const d of deps) {
    await journaliser(sql, { departementId: d, acteurType: "utilisateur", acteurId: user.id, action: `calendrier.${decision === "approuvee" ? "approuve" : "refuse"}`, metadonnees: { sujets: rows.filter((r) => r.departement_id === d).length } });
  }
  return rows.length;
}

// ─── Agenda : envoi des commandes approuvées, suivi ───────────────────────

const SUIVI_MIN = () => Number(process.env.MKT_REDACTION_SUIVI_MINUTES ?? 10);

export async function synchroniserRedaction(sql: Sql = sysSql()): Promise<{ envoyees: number; suivies: number; publiees: number }> {
  const client = clientRedaction();
  let envoyees = 0; let suivies = 0; let publiees = 0;
  // 1. Envoi (idempotent par clé : un envoi rejoué après une coupure ne crée pas de doublon).
  const aEnvoyer = await sql`select c.*, cx.compte_externe as media from mkt.commandes_editoriales c join mkt.connexions cx on cx.id = c.connexion_id
                             join mkt.departements d on d.id = c.departement_id
                             where c.statut = 'approuvee' and not d.suspendu order by c.semaine, c.cree_le limit 20`;
  for (const c of aEnvoyer) {
    try {
      const r = await client.commander(c.media, {
        cle: c.cle, titre: c.titre, angle: c.angle, pourquoi: c.pourquoi, formats: c.formats,
        consignes: [`Commande de la direction marketing (stratégie validée), semaine ${c.semaine}.`, `Canal : ${c.canal}.`, c.segment ? `Lecteur visé : ${c.segment}.` : "", c.indicateur ? `Résultat attendu : ${c.indicateur}.` : ""].filter(Boolean).join("\n"),
      });
      await sql`update mkt.commandes_editoriales set statut = 'envoyee', sujet_externe = ${r.sujet_id}, erreur = null, maj_le = now() where id = ${c.id}`;
      await journaliser(sql, { departementId: c.departement_id, acteurType: "systeme", action: "commande.envoyee", cibleType: "commande", cibleId: c.id, metadonnees: { cle: c.cle, media: c.media, mode: client.mode } });
      envoyees++;
    } catch (e) {
      const definitif = e instanceof ErreurMetier;
      await sql`update mkt.commandes_editoriales set essais = essais + 1, erreur = ${(e as Error).message.slice(0, 300)},
                statut = ${definitif ? "erreur" : "approuvee"}, maj_le = now() where id = ${c.id}`;
      if (definitif) await signaler(c.departement_id, "commande_erreur", { commande_id: c.id, erreur: (e as Error).message }, sql);
    }
  }
  // 2. Suivi par média, au plus toutes les MKT_REDACTION_SUIVI_MINUTES.
  const aSuivre = await sql`select c.id, c.cle, c.statut, c.departement_id, c.titre, cx.compte_externe as media from mkt.commandes_editoriales c
                            join mkt.connexions cx on cx.id = c.connexion_id
                            where (c.statut in ('envoyee', 'en_production', 'a_relire') or (c.statut = 'publiee' and c.publie_le > now() - interval '45 days'))
                              and (c.suivi_le is null or c.suivi_le < now() - make_interval(secs => ${SUIVI_MIN() * 60}))
                            order by c.suivi_le nulls first limit 100`;
  const parMedia = new Map<string, typeof aSuivre>();
  for (const c of aSuivre) parMedia.set(c.media, [...(parMedia.get(c.media) ?? []), c] as typeof aSuivre);
  for (const [media, liste] of parMedia) {
    let suivis: SuiviCommande[];
    try { suivis = await client.suivre(media, liste.map((c) => c.cle)); } catch { continue; }
    for (const s of suivis) {
      const c = liste.find((x) => x.cle === s.cle);
      if (!c) continue;
      const statut = s.statut === "publiee" ? "publiee" : s.statut === "a_relire" || s.statut === "approuvee" ? "a_relire"
        : s.statut === "erreur" || s.statut === "refusee" ? "erreur" : s.statut === "inconnue" ? c.statut : "en_production";
      await sql`update mkt.commandes_editoriales set statut = ${statut}, url = ${s.url}, publie_le = coalesce(publie_le, ${s.publie_le}),
                vues_30j = ${s.vues_30j}, declinaisons = ${sql.json(s.declinaisons as never)}, erreur = ${s.erreur}, suivi_le = now(), maj_le = now() where id = ${c.id}`;
      suivies++;
      if (statut === "publiee" && c.statut !== "publiee") {
        publiees++;
        await signaler(c.departement_id, "contenu_publie", { commande_id: c.id, titre: c.titre, url: s.url }, sql);
      }
    }
  }
  // 3. Vues par article quand la Rédaction ne les mesure pas (site qui affiche les articles sous ses
  //    propres adresses) : la mesure du site (Umami) les retrouve par le titre de la page.
  const sansVues = await sql`select c.id, c.titre, s.site from mkt.commandes_editoriales c join mkt.departements d on d.id = c.departement_id
                             join hub.societes s on s.code = d.societe_code
                             where c.statut = 'publiee' and c.vues_30j is null and c.publie_le > now() - interval '45 days'`;
  const parSite = new Map<string, { titre: string; vues: number }[] | null>();
  for (const c of sansVues) {
    const domaine = String(c.site ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    if (!domaine) continue;
    if (!parSite.has(domaine)) parSite.set(domaine, await clientUmami().vuesParTitre(domaine, 30).catch(() => null));
    const pages = parSite.get(domaine);
    if (!pages) continue;
    const t = pages.filter((p) => proximite(p.titre, c.titre) >= 0.6).reduce((a, p) => a + p.vues, 0);
    if (t > 0) await sql`update mkt.commandes_editoriales set vues_30j = ${t}, maj_le = now() where id = ${c.id}`;
  }
  await synchroniserVisuels(sql, client).catch((e) => console.error("visuels", e));
  return { envoyees, suivies, publiees };
}

// ─── Visuels des campagnes LinkedIn, commandés à la Rédaction ─────────────

/**
 * Chaque campagne LinkedIn proposée reçoit ses visuels à la charte du média : un post LinkedIn
 * (visuel ou carrousel), et un chiffre clé quand le message contient un chiffre. Les campagnes
 * Google et ChatGPT sont des annonces texte : pas de visuel.
 */
export async function synchroniserVisuels(sql: Sql, client: ClientRedaction = clientRedaction()): Promise<number> {
  // Un échec (visuel rendu sans image) est recommandé une fois, sous une nouvelle clé.
  const aCommander = await sql`select c.id, c.departement_id, c.creations, c.visuels_cle from mkt.campagnes c
                               where c.plateforme = 'linkedin_ads' and c.statut in ('proposee', 'approuvee', 'brouillon', 'active')
                                 and (c.visuels_cle is null or (c.visuels_statut = 'erreur' and c.visuels_cle not like '%-r2')) limit 10`;
  for (const c of aCommander) {
    const cr = ((c.creations as { titre?: string; texte?: string; appel_action?: string }[]) ?? [])[0];
    if (!cr?.titre || !cr?.texte) continue;
    const cx = await connexionRedaction(sql, c.departement_id);
    const cle = c.visuels_cle ? `bh-visuel-${c.id}-r2` : `bh-visuel-${c.id}`;
    try {
      await client.commanderVisuels(cx.media, { cle, titre: cr.titre, texte: cr.texte, appel_action: cr.appel_action, formats: /\d/.test(`${cr.titre} ${cr.texte}`) ? ["linkedin-post", "key-figure"] : ["linkedin-post"] });
      await sql`update mkt.campagnes set visuels_cle = ${cle}, visuels_statut = 'commandes', maj_le = now() where id = ${c.id}`;
    } catch (e) { console.error("visuels : commande", (e as Error).message); }
  }
  const enCours = await sql`select c.id, c.departement_id, c.visuels_cle, x.compte_externe as media from mkt.campagnes c
                            join mkt.connexions x on x.departement_id = c.departement_id and x.fournisseur = 'redaction'
                            where c.visuels_statut = 'commandes'`;
  for (const c of enCours) {
    const [s] = await client.suivreVisuels(c.media, [c.visuels_cle]).catch(() => [null]);
    if (!s || s.statut === "en_production" || s.statut === "inconnue") continue;
    await sql`update mkt.campagnes set visuels = ${sql.json(s.visuels as never)}, visuels_statut = ${s.statut === "pret" ? "prets" : "erreur"}, maj_le = now() where id = ${c.id}`;
  }
  return aCommander.length;
}

/** Chiffres éditoriaux d'un département (contexte du directeur, page Résultats). */
export async function chiffresEditoriaux(sql: Sql, dep: string) {
  const [r] = await sql`select count(*) filter (where statut = 'proposee')::int as proposees,
                               count(*) filter (where statut in ('approuvee', 'envoyee', 'en_production'))::int as en_cours,
                               count(*) filter (where statut = 'a_relire')::int as a_relire,
                               count(*) filter (where statut = 'publiee')::int as publiees,
                               count(*) filter (where statut = 'erreur')::int as erreurs,
                               sum(vues_30j) filter (where statut = 'publiee')::int as vues
                        from mkt.commandes_editoriales where departement_id = ${dep}`;
  return r as { proposees: number; en_cours: number; a_relire: number; publiees: number; erreurs: number; vues: number | null };
}
