import { sysSql } from "./db";
import { normaliser } from "./texte";
import { departementsDeLaZone } from "./departements";
import { json, prompt } from "./ia";
import { chercher } from "./sources/recherche-entreprises";
import { lire } from "./sources/web";
import { ETAPES_MODELE, TRANCHES, nettoyer, tranchesEntre, type Proposition } from "./cibles";
import { candidats, libelle, normaliserCode } from "./naf";

/**
 * Conseiller de « Mes recherches » : le dirigeant explique son besoin, le conseiller
 * (LLM local) répond et propose une cible structurée. BH vérifie ensuite ce qui se
 * vérifie : codes NAF réels choisis sur leur libellé officiel, départements valides, et nombre d'entreprises actives qui
 * correspondent dans SIRENE (une requête, sans crédit). Rien n'est appliqué sans clic.
 */
const S = { type: "string" };
const LISTE = { type: "array", items: S };
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["reponse", "propose", "cible"],
  properties: {
    reponse: { type: "string", maxLength: 1200 },
    propose: { type: "boolean" },
    cible: {
      type: "object", additionalProperties: false,
      required: ["cible_existante", "nom", "description", "naf", "departements", "effectif_min", "effectif_max", "classes",
                 "indices_metier", "constat_type", "offre_entree", "grille", "sequence"],
      properties: {
        cible_existante: S, nom: S, description: S,
        naf: { type: "array", items: { type: "object", additionalProperties: false, required: ["code", "activite"], properties: { code: S, activite: S } } },
        departements: LISTE, effectif_min: S, effectif_max: S,
        classes: { type: "array", items: { type: "object", additionalProperties: false, required: ["code", "definition"], properties: { code: S, definition: S } } },
        indices_metier: LISTE, constat_type: S, offre_entree: S,
        grille: { type: "array", items: { type: "object", additionalProperties: false, required: ["critere", "points"], properties: { critere: S, points: { type: "integer" } } } },
        sequence: { type: "object", additionalProperties: false, required: ETAPES_MODELE.map(([k]) => k), properties: Object.fromEntries(ETAPES_MODELE.map(([k]) => [k, S])) },
      },
    },
  },
};

interface Sortie { reponse: string; propose: boolean; cible: Omit<Proposition, "naf"> & { naf: { code: string; activite: string }[] } }

/**
 * Codes NAF : le modèle local se trompe de code (« 46.37Z », café et thé, pour du vin) et
 * parfois d'activité. Règle prudente, qui ne peut rien aggraver :
 *  - code réel dont le libellé officiel partage un mot avec l'activité décrite : gardé ;
 *  - code réel sans rapport : retiré, le code au libellé le plus proche est suggéré, pas appliqué ;
 *  - code inexistant : remplacé par le code au libellé le plus proche.
 * Les libellés officiels sont affichés avec chaque proposition : l'humain tranche.
 */
const GENERIQUES = new Set(["commerce", "gros", "interentreprises", "detail", "fabrication", "activite", "activites", "autre", "autres",
  "culture", "production", "service", "services", "magasin", "specialise", "travaux", "location", "conseil", "edition", "non", "ailleurs", "classees"]);
const racines = (t: string) => new Set(normaliser(t).split(" ").filter((m) => m.length >= 4 && !GENERIQUES.has(m)).map((m) => m.slice(0, 4)));
const concorde = (a: string, b: string) => { const r = racines(a); return [...racines(b)].some((x) => r.has(x)); };

export function choisirNaf(demandes: { code: string; activite: string }[]): { codes: string[]; notes: string[] } {
  const codes: string[] = [];
  const notes: string[] = [];
  for (const d of demandes) {
    const propre = normaliserCode(d.code);
    const officiel = libelle(propre);
    if (officiel && (!d.activite.trim() || concorde(officiel, d.activite))) { codes.push(propre); continue; }
    const proche = candidats(d.activite, 5).find((c) => concorde(c.libelle, d.activite));
    if (!officiel && proche) {
      codes.push(proche.code);
      notes.push(`${propre} n'existe pas : remplacé par ${proche.code} ${proche.libelle}`);
    } else if (officiel) {
      notes.push(`${propre} retiré : son libellé officiel (« ${officiel} ») ne correspond pas à « ${d.activite} »${proche ? ` ; à vérifier : ${proche.code} ${proche.libelle}` : ""}`);
    } else notes.push(`${propre} retiré : code inexistant`);
  }
  return { codes: [...new Set(codes)], notes };
}

const INUTILES = /connexion|login|compte|panier|mentions|cgv|cgu|donnees|données|cookies|confidentialit/i;
const UTILES = /tarif|prix|offre|barom|etude|étude|blog|client|secteur|solution|produit|service|propos|qui-sommes|cas|reference|référence/i;
const PAR_PAGE = 3000;

/**
 * Lit le site cité dans le message (ou celui de la société, au premier message) :
 * l'accueil, puis jusqu'à 6 pages internes utiles (tarifs, études, secteurs…).
 * Le conseiller ne voit que ce texte et la liste des pages, rien d'autre.
 */
export async function lireSite(url: string): Promise<{ url: string; texte: string }[]> {
  const accueil = await lire(url.startsWith("http") ? url : `https://${url}`);
  if (!accueil) return [];
  const hote = new URL(accueil.url).host;
  const vus = new Set([accueil.url.replace(/[#?].*$/, "").replace(/\/$/, "")]);
  const suite = accueil.liens
    .map((l) => ({ ...l, href: l.href.replace(/[#?].*$/, "").replace(/\/$/, "") }))
    .filter((l) => { try { return new URL(l.href).host === hote && UTILES.test(`${l.href} ${l.texte}`) && !INUTILES.test(l.href) && !vus.has(l.href) && (vus.add(l.href), true); } catch { return false; } })
    .slice(0, 6);
  const pages = [accueil, ...(await Promise.all(suite.map((l) => lire(l.href)))).filter((p) => p !== null)];
  return pages.map((p) => ({ url: p!.url, texte: p!.texte.replace(/\s+/g, " ").slice(0, PAR_PAGE) }));
}

/** Nombre d'entreprises actives qui correspondent, d'après l'API Recherche d'entreprises. */
export async function volume(p: Pick<Proposition, "naf" | "departements" | "effectif_min" | "effectif_max">): Promise<number | null> {
  if (!p.naf.length) return null;
  const tranches = tranchesEntre(p.effectif_min, p.effectif_max);
  try {
    const r = await chercher({
      activite_principale: p.naf.join(","), etat_administratif: "A", per_page: 1,
      ...(p.departements.length ? { departement: p.departements.join(",") } : {}),
      ...(tranches.length ? { tranche_effectif_salarie: tranches.join(",") } : {}),
    }, 2);
    return r.total_results;
  } catch {
    return null;
  }
}

export async function repondre(rechercheId: string, message: string) {
  const sql = sysSql();
  const [r] = await sql`select r.*, s.nom, s.raison_sociale, s.site, s.presentation from hub.recherches r
                        join hub.societes s on s.code = r.societe_code where r.id = ${rechercheId}`;
  const cibles = await sql`select code, nom, description, naf, departements, effectif_min, effectif_max, classes, indices_metier,
                                  constat_type, offre_entree, grille_signal
                           from hub.lignes where societe_code = ${r.societe_code} order by nom`;
  const historique = (await sql`select role, contenu, proposition from hub.recherche_messages where recherche_id = ${rechercheId}
                                order by cree_le desc limit 16`).reverse();
  await sql`insert into hub.recherche_messages (recherche_id, role, contenu) values (${rechercheId}, 'utilisateur', ${message})`;

  // Un site cité dans le message est lu ; au premier message, celui de la société aussi.
  const cites = [...message.matchAll(/\bhttps?:\/\/[^\s)>,]+|\b(?:www\.)?[a-z0-9-]+\.(?:com|fr|io|net|org|eu|vin)\b/gi)].map((m) => m[0]);
  // Les sites cités plus tôt dans la conversation sont relus : le conseiller ne garde pas les pages d'un message à l'autre.
  const avant = historique.filter((m) => m.role === "utilisateur").flatMap((m) => [...String(m.contenu).matchAll(/\bhttps?:\/\/[^\s)>,]+/gi)].map((x) => x[0]));
  const aLire = [...new Set([...cites, ...avant, ...(r.site ? [r.site] : [])].map((u) => u.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].toLowerCase()))].slice(0, 2);
  const pages = (await Promise.all(aLire.map(lireSite))).flat();

  // Comptages au registre pour la zone dont parle le dirigeant (ou les zones des cibles s'il demande « combien ») :
  // sans eux, le conseiller répondait « je n'ai pas de base SIRENE sous les yeux » (banc Velosiq du 2026-12-08).
  // Les activités comptées sont celles de la DERNIÈRE cible proposée dans la conversation, sinon celles des cibles
  // existantes : à la question « combien en Bretagne ? » après une cible « cabinets de conseil », compter avec les codes
  // de la cible existante (logiciels, logistique) donnait 10 000 entreprises hors sujet (essai Isoligne du 2026-12-08).
  const zoneDemandee = departementsDeLaZone(normaliser(message));
  const derniere = [...historique].reverse().find((m) => (m.proposition as Proposition | null)?.naf?.length)?.proposition as Proposition | undefined;
  const aCompter = derniere
    ? [{ libelle: `la cible proposée « ${derniere.nom} »`, naf: derniere.naf, departements: derniere.departements, effectif_min: derniere.effectif_min, effectif_max: derniere.effectif_max }]
    : cibles.filter((c) => c.naf?.length).slice(0, 3).map((c) => ({ libelle: `la cible existante ${c.code} (${(c.naf as string[]).map((n) => libelle(n) ?? n).join(", ")})`, naf: c.naf as string[], departements: c.departements as string[], effectif_min: c.effectif_min ?? "", effectif_max: c.effectif_max ?? "" }));
  const comptages = zoneDemandee || /\bcombien\b|nombre d.entreprises|taille du march/i.test(message)
    ? (await Promise.all(aCompter.map(async (c) => {
        const deps = zoneDemandee ? [...zoneDemandee].sort() : c.departements;
        const n = await volume({ naf: c.naf, departements: deps, effectif_min: c.effectif_min ?? "", effectif_max: c.effectif_max ?? "" });
        const tous = await volume({ naf: c.naf, departements: deps, effectif_min: "", effectif_max: "" });
        // La zone d'abord, avec les mots du dirigeant : sinon le modèle attribuait le comptage « Bretagne » aux
        // « Hauts-de-France » du nom de la cible proposée (essai Isoligne du 2026-12-08).
        const zone = zoneDemandee ? `Zone de SA DERNIÈRE QUESTION (« ${message.slice(0, 100)} »), départements ${deps.join(", ")}, et non la zone de la cible` : `Départements ${deps.join(", ") || "de toute la France"}`;
        return n === null ? null : `- ${zone} : ${n} entreprise${n > 1 ? "s" : ""} active${n > 1 ? "s" : ""} des activités de ${c.libelle} (NAF ${c.naf.join(", ")}) dans sa tranche d'effectif, ${tous ?? "?"} toutes tailles confondues.`;
      }))).filter(Boolean)
    : [];

  const contexte = [
    `Société : ${r.nom}${r.raison_sociale && r.raison_sociale !== r.nom ? ` (${r.raison_sociale})` : ""}${r.site ? `, ${r.site}` : ""}.`,
    `Ce qu'elle vend : ${r.presentation || "à demander au dirigeant"}.`,
    cibles.length ? "Cibles existantes :" : "Aucune cible définie pour l'instant.",
    ...cibles.map((c) => `- ${c.code} « ${c.nom} » : ${c.description ?? ""} NAF ${c.naf.join(", ") || "?"} ; départements ${c.departements.join(", ") || "?"} ; effectif ${c.effectif_min ?? "?"} à ${c.effectif_max ?? "?"} ; constat « ${c.constat_type ?? ""} » ; offre « ${c.offre_entree ?? ""} ».`),
    comptages.length ? `Comptages au registre SIRENE (entreprises actives, aujourd'hui), pour les activités indiquées et elles seules :\n${comptages.join("\n")}\n${derniere ? "Cite-les quand on te demande un nombre." : "Si le dirigeant parle d'autres activités que celles-ci, ne cite pas ces chiffres : dis que le nombre sera compté dès que tu proposes la cible, et propose-la."}` : "",
    r.titre.startsWith("Ajuster") ? `Objet de la conversation : ${r.titre}.` : "",
    pages.length
      ? `Pages lues pour cette réponse (tu n'as lu QUE celles-ci) :\n${pages.map((x) => `### ${x.url}\n${x.texte}`).join("\n\n")}\n`
      : "Aucune page n'a été lue pour cette réponse : tu ne connais du site que la présentation ci-dessus.\n",
    "Conversation :",
    ...historique.map((m) => `${m.role === "utilisateur" ? "Dirigeant" : "Conseiller"} : ${m.contenu}${m.proposition ? ` [proposition : ${(m.proposition as Proposition).nom}]` : ""}`),
    `Dirigeant : ${message}`,
  ].join("\n");

  const { data } = await json<Sortie>({ systeme: await prompt("conseiller"), utilisateur: contexte, schema: SCHEMA, maxTokens: 3000, direct: true,
    rappel: "« reponse » : texte simple, 120 mots au plus. « departements » : uniquement ceux de la zone dont parle le dirigeant, aucun autre.",
    // Le dirigeant attend : seules les phrases suspectes au dictionnaire sont relues (ligne directrice Qwen du 2026-12-07).
    relecture: "direct" });
  let proposition: Proposition | null = null;
  if (data.propose) {
    const naf = choisirNaf(data.cible.naf);
    proposition = nettoyer({ ...data.cible, naf: naf.codes });
    proposition.ecartes = [...naf.notes, ...(proposition.ecartes ?? [])];
    // Contrôle par le code : quand le dirigeant nomme une région, aucun département hors de cette zone.
    const zone = departementsDeLaZone(normaliser(message));
    if (zone) {
      const hors = proposition.departements.filter((d) => !zone.has(d.toUpperCase()));
      if (hors.length) {
        proposition.departements = proposition.departements.filter((d) => zone.has(d.toUpperCase()));
        proposition.ecartes.push(`Département${hors.length > 1 ? "s" : ""} ${hors.join(", ")} retiré${hors.length > 1 ? "s" : ""} : hors de la zone demandée.`);
      }
    }
    if (proposition.cible_existante && !cibles.some((c) => c.code === proposition!.cible_existante)) proposition.cible_existante = "";
    const avant = cibles.find((c) => c.code === proposition!.cible_existante);
    proposition.volume = await volume({
      naf: proposition.naf.length ? proposition.naf : avant?.naf ?? [],
      departements: proposition.departements.length ? proposition.departements : avant?.departements ?? [],
      effectif_min: proposition.effectif_min || avant?.effectif_min || "",
      effectif_max: proposition.effectif_max || avant?.effectif_max || "",
    });
  }
  await sql.begin(async (tx) => {
    await tx`insert into hub.recherche_messages (recherche_id, role, contenu, proposition, sources)
             values (${rechercheId}, 'assistant', ${data.reponse.trim()}, ${proposition ? tx.json(proposition as never) : null}, ${pages.map((x) => x.url)})`;
    // Le premier message donne son titre à la recherche.
    await tx`update hub.recherches set maj_le = now(),
             titre = case when titre = 'Nouvelle recherche' then ${message.replace(/\s+/g, " ").slice(0, 70)} else titre end
             where id = ${rechercheId}`;
  });
}
