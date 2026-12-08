import nspell from "nspell";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Contrôle du français des textes libres (ligne directrice Qwen du 2026-12-07, point 3.A) : Qwen glisse parfois un mot
 * anglais (« interesting », « ONLY »), déformé (« laaise ») ou collé (« vientExactly ») dans un texte
 * français, même à température 0. Une phrase suspecte est relue par le modèle, puis filtrée mot à mot
 * (voir ia.ts, relireJson).
 *
 * Un mot est suspect s'il n'est ni dans le dictionnaire français (Hunspell, via nspell), ni dans le
 * vocabulaire du métier, ni dans la demande elle-même (nom du prospect, de l'offre, d'un outil) :
 *  - en minuscules : anglais ou déformé ;
 *  - en capitale initiale : seulement en début de phrase et s'il est anglais (sinon nom propre) ;
 *  - tout en capitales : seulement s'il est anglais (sinon sigle).
 * Le dictionnaire français pèse environ 470 Mo et se charge en 4 s : une seule fois par processus.
 */
let dicos: { F: ReturnType<typeof nspell>; E: ReturnType<typeof nspell> } | null = null;
// Les fichiers sont lus par leur chemin, au premier contrôle : importer « dictionary-fr » les lisait dès
// l'import avec une URL que le serveur de pages (Next) ne sait pas lire, et toutes les pages des sociétés
// tombaient en erreur (« The "path" argument must be of type string… », depuis le 2026-12-07).
const dico = (nom: string) => {
  const d = path.join(process.cwd(), "node_modules", nom);
  return { aff: readFileSync(path.join(d, "index.aff")), dic: readFileSync(path.join(d, "index.dic")) };
};
function charger() {
  dicos ??= { F: nspell(dico("dictionary-fr") as never), E: nspell(dico("dictionary-en") as never) };
  return dicos;
}
/** Charge les dictionnaires tout de suite (démarrage du worker) plutôt qu'au premier appel. */
export function prechargerDictionnaires() { charger(); }

/** Anglicismes d'usage courant dans la prospection et le marketing B2B : acceptés. */
const METIER = new Set(`lead leads email emails mail mails mailing e-mailing freelance freelances brief briefs closing break-even
visio ads seo sea sem cac roi kpi kpis geo sourcing post posts mix web export import focus newsletter newsletters webinar webinars
podcast podcasts feedback benchmark design marketing business manager managers pitch reporting dashboard template templates
follow-up startup startups start-up start-ups growth storytelling persona personas funnel pipeline churn saas onboarding
retargeting cookie cookies influenceur influenceurs display call calls deal deals digital digitale digitaux digitales
digitalisation planning slot inmail inmails linkedin google chatgpt crm erp api apis b2b b2c faq pdf url urls site-web
landing inbound outbound outreach checklist scraping tracking scalable scalabilité devops cloud ctr cpl cpc cpm ltv siren siret swot
deb eori différenciant différenciante différenciants différenciantes`.split(/\s+/));

/**
 * Remplacements imposés, ajoutés à la consigne de relecture quand la phrase contient le mot :
 * anglicismes que Qwen garde sinon (« inbox », « playbook », « cold »), mesurés sur les textes de BH.
 */
const REMPLACEMENTS: [RegExp, string, string][] = [
  [/\binbox(es)?\b/i, "inbox", "boîte de réception"],
  [/\bfooter\b/i, "footer", "pied de page"],
  [/\bheader\b/i, "header", "en-tête"],
  [/\bplaybooks?\b/i, "playbook", "guide"],
  [/\bmarketplaces?\b/i, "marketplace", "place de marché"],
  [/\bcold[- ]calling\b/i, "cold calling", "prospection téléphonique"],
  [/\bcold\b/i, "cold (email, call)", "de prospection (e-mail, appel)"],
  [/\binsights?\b/i, "insight", "enseignement"],
  [/\buse cases?\b/i, "use case", "cas d'usage"],
  [/\bpain points?\b/i, "pain point", "difficulté"],
  [/\bbest practices?\b/i, "best practices", "bonnes pratiques"],
  [/\bquick wins?\b/i, "quick win", "gain rapide"],
  [/\bworkflows?\b/i, "workflow", "processus"],
  [/\btouchpoints?\b/i, "touchpoint", "point de contact"],
  [/\bdeadlines?\b/i, "deadline", "échéance"],
  [/\bcustomers?\b/i, "customer", "client"],
  [/\bopt-?in\b/i, "opt-in", "consentement"],
  [/\bopt-?out\b/i, "opt-out", "lien de désinscription"],
  [/\bpricing\b/i, "pricing", "tarification"],
  [/\bwhite[- ]label\b/i, "white label", "marque blanche"],
  [/\bupsell\b/i, "upsell", "vente additionnelle"],
  [/\bfreight forward(ing|er)s?\b/i, "freight forwarding", "commission de transport international"],
  [/\bmarket researcher\b/i, "market researcher", "chargé d'études de marché"],
  // Relevés au banc Velosiq du 2026-12-08 (livrables des agents).
  [/\bmessaging\b/i, "messaging", "messages clés"],
  [/\bpaid( media| social| search)?\b/i, "paid (media, social, search)", "publicité payante"],
  [/\bintent\b/i, "intent", "intention d'achat"],
  [/\bbackup\b/i, "backup", "solution de secours"],
  [/\breviews?\b/i, "reviews", "avis clients"],
  [/\bcopywriters?\b/i, "copywriter", "rédacteur"],
  [/\bmaking[- ]of\b/i, "making-of", "coulisses"],
  [/\bsocial[- ]first\b/i, "social-first", "centré sur les réseaux sociaux"],
  [/\blifetime( value)?\b/i, "lifetime value", "valeur vie client"],
  [/\bscal(ing|er)\b/i, "scaling, scaler", "montée en charge, monter en charge"],
  [/\bsupply chain\b/i, "supply chain", "chaîne logistique"],
  [/\bset ?up\b/i, "setup", "mise en place"],
  [/\bplug[- ]and[- ]play\b/i, "plug-and-play", "prêt à l'emploi"],
  [/\btesting\b/i, "testing", "tests"],
  [/\bfreelanc(e|ing|ers?)\b/i, "freelance", "indépendant"],
  [/\bnetworking\b/i, "networking", "réseautage"],
  [/\blook-?alike(s)?\b/i, "lookalike", "audience similaire"],
  [/\bdiscovery call(s)?\b/i, "discovery call", "appel de découverte"],
  [/\bmarketing[- ]strategist\b/i, "marketing-strategist", "stratège marketing"],
  [/\bcompetitor[- ]analyst\b/i, "competitor-analyst", "analyste de la concurrence"],
  [/\bbusiness[- ]analyst\b/i, "business-analyst", "analyste de l'offre"],
];
export function remplacementsPour(phrase: string): [string, string][] {
  return REMPLACEMENTS.filter(([re]) => re.test(phrase)).map(([, a, b]) => [a, b]);
}

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿ｦ-ﾟ]/;

/** Mot connu du dictionnaire français (ou du métier) ? */
export function connu(w: string): boolean {
  const { F } = charger();
  return F.correct(w) || F.correct(w.toLowerCase()) || METIER.has(w.toLowerCase());
}

/** Mots (en minuscules) d'un texte : sert à autoriser ce que la demande contient déjà. */
export function motsDe(...textes: (string | null | undefined)[]): Set<string> {
  const s = new Set<string>();
  for (const t of textes) for (const m of (t ?? "").matchAll(/[\p{L}][\p{L}-]*/gu)) s.add(m[0].toLowerCase());
  return s;
}

/** Textes libres d'une valeur JSON : les chaînes qui contiennent au moins un espace (pas les codes ni les énumérations). */
export function textesLibres(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") { if (/\s/.test(v.trim())) out.push(v); }
  else if (Array.isArray(v)) v.forEach((x) => textesLibres(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => textesLibres(x, out));
  return out;
}

/** Mots suspects d'un texte (anglais, déformés, ou caractères chinois, japonais, coréens). */
export function motsSuspects(texte: string, permis: Set<string> = new Set()): string[] {
  const { F, E } = charger();
  const sus: string[] = [];
  if (CJK.test(texte)) sus.push("(caractères chinois, japonais ou coréens)");
  const propre = texte
    .replace(/<[^>]+>/g, " ")                       // balises HTML
    .replace(/`[^`]*`/g, " ")                        // identifiants entre accents graves
    .replace(/https?:\/\/\S+|\S+@\S+|\b[\w.-]+\.(fr|com|io|net|org|eu|re|gp|mq|vin|biz|info|co)\b\S*/gi, " ")
    .replace(/\S*[\d_/:=#@]\S*/g, " ");             // codes, références, montants collés
  const ok = (w: string) => { const l = w.toLowerCase(); return F.correct(w) || F.correct(l) || METIER.has(l) || permis.has(l); };
  for (const m of propre.matchAll(/[\p{L}][\p{L}’'-]*/gu)) {
    const avant = propre.slice(Math.max(0, m.index! - 3), m.index);
    const debut = m.index === 0 || /(^|[.!?:;\n«"(–—-]\s*)$/.test(avant);
    const entier = m[0].replace(/’/g, "'").replace(/-+$/, "");
    if (ok(entier)) continue; // « aujourd'hui », « presqu'île »
    for (const brut of m[0].split(/[’']/)) {
      const w = brut.replace(/-+$/, "");
      if (w.length < 3 || ok(w) || w.split("-").every((p) => p.length < 3 || ok(p))) continue;
      const anglais = E.correct(w.toLowerCase()) || E.correct(w);
      const toutMaj = w === w.toUpperCase();
      const capitale = !toutMaj && /^\p{Lu}/u.test(w);
      // Deux mots collés (« vientExactly ») : minuscule initiale puis une capitale dans le mot.
      if (/^\p{Ll}+\p{Lu}/u.test(w)) { sus.push(w); continue; }
      if (toutMaj && !anglais) continue;               // sigle
      if (capitale && (!debut || !anglais)) continue;  // nom propre
      sus.push(w);
    }
  }
  return sus;
}

/** Mots suspects de tous les textes libres d'une valeur JSON. */
export function suspectsJson(v: unknown, permis?: Set<string>): string[] {
  return textesLibres(v).flatMap((t) => motsSuspects(t, permis));
}
