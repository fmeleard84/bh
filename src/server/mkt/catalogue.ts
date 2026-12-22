import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type postgres from "postgres";
import { sysSql } from "../db";

/**
 * Catalogue des spécialistes (Agent Registry). Un agent est une définition versionnée :
 * instructions (prompts/agents/<slug>.md, précédées du protocole commun), outils réels,
 * schéma de ses données, plafonds. Il ne contient aucune donnée d'entreprise : tout arrive
 * par le brief de mission. Synchronisé en base au démarrage du worker ; une version publiée
 * ne change jamais (modifier les instructions impose d'incrémenter la version).
 */
// Sorties bornées dans le schéma (longueur des textes, nombre d'éléments) : une génération qui
// boucle est forcée de s'arrêter (MODEL_BENCHMARK.md, dégénérescence observée sur les longs JSON).
const S = { type: "string", maxLength: 400 };
const T = (max: number) => ({ type: "string", maxLength: max });
export const arr = (items: object, max = 8) => ({ type: "array", items, maxItems: max });
const N = { type: "number" };
export const obj = (props: Record<string, object>) => ({ type: "object", additionalProperties: false, required: Object.keys(props), properties: props });

export interface DefinitionAgent {
  slug: string; version: string; nom: string; specialite: string; categorie: string;
  competences: string[]; outils: string[]; donnees: object;
  plafonds: { pas: number; jetons: number; duree_s: number; tours_outils: number; min_lectures?: number };
  /** Politique : un spécialiste d'audit ne bloque jamais sa mission sur une question au propriétaire. */
  politique: { escalade_proprietaire: boolean };
}

export const CATALOGUE: DefinitionAgent[] = [
  {
    slug: "business-analyst", version: "1.2.0", nom: "Analyste de l'offre", categorie: "Audit",
    specialite: "Offre, prix, modèle économique, canaux et preuves de l'entreprise",
    competences: ["lecture de site", "registre des entreprises", "modèle économique", "repérage des contradictions"],
    outils: ["lire_site", "lire_page", "entreprise_registre", "recherche_web"],
    donnees: obj({
      offre: arr(obj({ nom: S, description: S, prix: T(120) })),
      cibles: arr(obj({ segment: T(120), description: S })),
      modele_economique: T(800), canaux_existants: arr(S), preuves: arr(S),
    }),
    plafonds: { pas: 50, jetons: 300_000, duree_s: 1800, tours_outils: 8, min_lectures: 2 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "market-researcher", version: "1.4.0", nom: "Chargé d'études de marché", categorie: "Audit",
    specialite: "Taille et structure du marché, segments, tendances, facteurs d'achat",
    competences: ["dimensionnement SIRENE", "demande Google mesurée", "veille sectorielle sourcée", "segmentation"],
    outils: ["compter_entreprises", "volumes_recherche", "audience_linkedin", "recherche_web", "lire_page"],
    donnees: obj({
      segments: arr(obj({ nom: T(120), description: S, taille: T(120), base_taille: S }), 6),
      tendances: arr(S), facteurs_achat: arr(S),
    }),
    plafonds: { pas: 60, jetons: 350_000, duree_s: 2400, tours_outils: 10, min_lectures: 3 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "competitor-analyst", version: "1.3.0", nom: "Analyste de la concurrence", categorie: "Audit",
    specialite: "Concurrents, alternatives, offres, prix publics, positionnements, écarts",
    competences: ["recherche de concurrents", "lecture d'offres", "comparaison de positionnement"],
    outils: ["recherche_web", "lire_page", "lire_site"],
    donnees: obj({
      concurrents: arr(obj({ nom: T(120), site: T(200), offre: S, cible: S, prix_public: T(200), positionnement: S, sources: arr(T(300), 4) })),
      ecarts: arr(S),
    }),
    plafonds: { pas: 70, jetons: 400_000, duree_s: 2700, tours_outils: 12, min_lectures: 4 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "marketing-strategist", version: "1.12.0", nom: "Stratège marketing", categorie: "Stratégie",
    specialite: "Stratégie d'acquisition chiffrée : canaux retenus et écartés, budget, entonnoir, plan de tests",
    competences: ["arbitrage de canaux", "entonnoir chiffré", "budget", "plan de tests"],
    outils: ["compter_entreprises", "volumes_recherche", "audience_linkedin", "recherche_web", "lire_page"],
    donnees: obj({
      // D'abord comment les clients achètent et ce qu'un client peut coûter : le reste en découle.
      diagnostic_achat: obj({
        comment_ils_achetent: T(600), recherche_active: { type: "boolean" }, declencheurs: arr(S, 5),
        acheteurs_nommables: { type: "boolean" }, nombre_comptes: N, freins: arr(S, 4), familles_de_canaux: T(400),
      }),
      economie: obj({ valeur_client_annuelle_eur: N, marge_pct: N, cout_max_par_client_eur: N, base: T(700) }),
      segments_prioritaires: arr(obj({ segment: T(160), pourquoi: S }), 4),
      positionnement: T(600),
      propositions_valeur: arr(S, 4),
      canaux_retenus: arr(obj({ canal: T(140), pourquoi: S, moyens: arr({ type: "string", enum: ["prospection_directe", "signaux_achat", "messages", "redaction", "linkedin_ads", "google_ads", "chatgpt_ads", "linkedin_organique", "reseau_proprietaire", "telephone", "salons_evenements", "partenaires"] }, 4), budget_mensuel_eur: N, indicateur: T(120), objectif_mensuel: N }), 4),
      canaux_ecartes: arr(obj({ canal: T(140), pourquoi: S }), 6),
      entonnoir: obj({
        objectif_clients: N, echeance: { type: "string", pattern: "^20[0-9]{2}-[01][0-9]-[0-3][0-9]$" }, taux_contact_demo: N, taux_demo_client: N, cout_par_contact_eur: N,
        demos_par_semaine_max: N, taille_marche_cible: N, clients_actuels: N, bases: arr(S, 6),
      }),
      budget_mensuel_total_eur: N,
      // Chaque régie payante envisagée (retenue ou écartée) : mesurée, puis jugée.
      validation_canaux_payants: arr(obj({
        moyen: { type: "string", enum: ["google_ads", "linkedin_ads", "chatgpt_ads"] },
        mesure: T(400), demande_mesuree: N, pertinent: { type: "boolean" }, suffit_objectif: { type: "boolean" },
        resultats_attendus_mois: obj({ leads: N, rendez_vous: N, cout_par_lead_eur: N }), verdict: T(600),
      }), 3),
      faisabilite: obj({ atteignable: { type: "boolean" }, explication: T(600) }),
      plan_tests: arr(obj({ hypothese: S, test: S, critere_succes: S, duree_semaines: N }), 4),
      planning: arr(obj({ periode: T(60), actions: arr(S, 4) }), 4),
      risques: arr(S, 5),
    }),
    // 600 000 jetons : une stratégie et une révision complètes en consomment environ 360 000 (TTGG, 2026-12-09).
    plafonds: { pas: 50, jetons: 600_000, duree_s: 3000, tours_outils: 7, min_lectures: 0 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "copywriter", version: "1.0.0", nom: "Rédacteur", categorie: "Contenu",
    specialite: "Messages de prospection, annonces, posts et pages, fidèles à la stratégie et sans chiffre inventé",
    competences: ["rédaction B2B", "variantes à tester", "adaptation par canal"],
    outils: ["lire_site"],
    donnees: obj({
      contenus: arr(obj({ canal: T(80), format: T(40), cible: T(160), variante: T(20), titre: T(160), texte: T(2000), appel_action: T(160) }), 8),
    }),
    plafonds: { pas: 30, jetons: 250_000, duree_s: 1500, tours_outils: 3, min_lectures: 1 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "lead-generation-expert", version: "1.3.0", nom: "Expert en génération de prospects", categorie: "Prospection",
    specialite: "Cible de prospection directe sourçable dans SIRENE, reliée à l'équipe prospection de BH",
    competences: ["ciblage NAF et effectifs", "dimensionnement SIRENE", "vérification au registre"],
    outils: ["compter_entreprises", "entreprise_registre", "recherche_web", "lire_page"],
    donnees: obj({
      cible: obj({
        nom: T(80), description: T(400), naf: arr(obj({ code: T(10), activite: T(120) }), 8), departements: arr(T(4), 20),
        effectif_min: T(4), effectif_max: T(4), indices_metier: arr(T(40), 12), constat_type: T(300), offre_entree: T(200),
      }),
      comptes_exemples: arr(obj({ nom: T(120), siren: T(12), pourquoi: S }), 4),
      volume_estime: N,
    }),
    plafonds: { pas: 40, jetons: 300_000, duree_s: 1800, tours_outils: 8, min_lectures: 0 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "linkedin-ads-expert", version: "1.2.0", nom: "Expert des publicités LinkedIn", categorie: "Publicité",
    specialite: "Campagnes LinkedIn Ads : ciblage par facettes, créations, budget dans le plafond du canal, règles d'arrêt",
    competences: ["ciblage B2B", "génération de leads", "règles d'arrêt", "tests de créations"],
    outils: ["audience_linkedin", "lire_page"],
    donnees: obj({
      campagnes: arr(obj({
        nom: T(80), objectif: T(60),
        ciblage: obj({ fonctions: arr(T(40), 6), seniorites: arr(T(30), 5), secteurs: arr(T(60), 6), tailles: arr(T(12), 6), zones: arr(T(40), 4) }),
        budget_quotidien_eur: N, duree_jours: N,
        creations: arr(obj({ titre: T(120), texte: T(500), appel_action: T(60) }), 3),
        regles_arret: obj({ cout_par_lead_max_eur: N, depense_max_eur: N, ctr_min_pct: N }),
        estimation: obj({ audience: N, cpc_eur: N, clics_mois: N, leads_mois: N }),
      }), 2),
      hypotheses: arr(S, 5),
      plafond_compte_mensuel_eur: N,
    }),
    plafonds: { pas: 40, jetons: 300_000, duree_s: 1800, tours_outils: 6, min_lectures: 0 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "google-ads-expert", version: "1.3.0", nom: "Expert des publicités Google", categorie: "Publicité",
    specialite: "Campagnes Google Ads sur le réseau de recherche : intention, mots-clés et négatifs, annonces responsives, plafond du canal, règles d'arrêt",
    competences: ["mots-clés d'intention", "annonces responsives", "qualification des leads", "règles d'arrêt"],
    outils: ["volumes_recherche", "lire_page", "lire_site"],
    donnees: obj({
      campagnes: arr(obj({
        nom: T(80), objectif: T(60),
        ciblage: obj({ mots_cles: arr(obj({ texte: T(80), correspondance: { type: "string", enum: ["exacte", "expression", "large"] } }), 25), mots_cles_negatifs: arr(T(40), 15), zones: arr(T(40), 4), langues: arr(T(20), 2) }),
        budget_quotidien_eur: N, duree_jours: N,
        creations: arr(obj({ titres: arr(T(30), 15), descriptions: arr(T(90), 4), url_finale: T(200) }), 2),
        cible_qualification: obj({ secteurs: arr(T(60), 6), tailles: arr(T(12), 6), fonctions: arr(T(40), 6) }),
        regles_arret: obj({ cout_par_lead_max_eur: N, depense_max_eur: N, ctr_min_pct: N }),
        estimation: obj({ recherches_mois: N, cpc_moyen_eur: N, clics_mois: N, leads_mois: N }),
      }), 2),
      hypotheses: arr(S, 5),
      plafond_compte_mensuel_eur: N,
    }),
    plafonds: { pas: 40, jetons: 300_000, duree_s: 1800, tours_outils: 6, min_lectures: 0 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "chatgpt-ads-expert", version: "1.2.0", nom: "Expert des publicités ChatGPT", categorie: "Publicité",
    specialite: "Annonces contextuelles dans ChatGPT : sujets de conversation, annonces utiles, cible de qualification, test court et mesuré",
    competences: ["sujets de conversation", "annonces contextuelles", "qualification des leads", "règles d'arrêt"],
    outils: ["lire_page", "lire_site"],
    donnees: obj({
      campagnes: arr(obj({
        nom: T(80), objectif: T(60),
        ciblage: obj({ sujets: arr(T(60), 10), zones: arr(T(40), 4), langues: arr(T(20), 2) }),
        budget_quotidien_eur: N, duree_jours: N,
        creations: arr(obj({ titre: T(50), texte: T(100), appel_action: T(60), url_finale: T(200) }), 3),
        cible_qualification: obj({ secteurs: arr(T(60), 6), tailles: arr(T(12), 6), fonctions: arr(T(40), 6) }),
        regles_arret: obj({ cout_par_lead_max_eur: N, depense_max_eur: N, ctr_min_pct: N }),
      }), 2),
      hypotheses: arr(S, 5),
      plafond_compte_mensuel_eur: N,
    }),
    plafonds: { pas: 30, jetons: 250_000, duree_s: 1500, tours_outils: 3, min_lectures: 0 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "performance-analyst", version: "1.0.0", nom: "Analyste de performance", categorie: "Pilotage",
    specialite: "Objectifs de la stratégie face au réalisé : verdict par canal, réallocations de budget, tests, apprentissages",
    competences: ["lecture des résultats", "entonnoir", "allocation budgétaire", "plans de test"],
    outils: [],
    donnees: obj({
      verdicts: arr(obj({ canal: T(80), realise: T(300), verdict: { type: "string", enum: ["continuer", "ajuster", "arreter", "tester_davantage"] }, raison: T(400) }), 6),
      reallocations: arr(obj({ de: T(80), vers: T(80), montant_mensuel_eur: N, raison: T(300) }), 3),
      tests: arr(obj({ hypothese: T(200), test: T(300), critere: T(200) }), 3),
      apprentissages: arr(T(300), 6),
      priorites: arr(T(200), 3),
    }),
    plafonds: { pas: 20, jetons: 200_000, duree_s: 1200, tours_outils: 0, min_lectures: 0 },
    politique: { escalade_proprietaire: false },
  },
  {
    slug: "editorial-manager", version: "1.0.0", nom: "Responsable éditorial", categorie: "Contenu",
    specialite: "Calendrier éditorial relié à la stratégie, commandé à la Rédaction (articles, déclinaisons, vidéos courtes)",
    competences: ["ligne éditoriale", "calendrier", "angles", "choix des formats", "lecture de l'audience"],
    outils: ["lire_page", "recherche_web"],
    donnees: obj({
      calendrier: arr(obj({
        semaine: N, titre: T(110), angle: T(300), pourquoi: T(300), canal: T(120), segment: T(120),
        formats: arr(T(30), 4), indicateur: T(120),
      }), 8),
      formats_a_activer: arr(obj({ format: T(30), raison: T(300) }), 3),
    }),
    plafonds: { pas: 30, jetons: 250_000, duree_s: 1500, tours_outils: 4, min_lectures: 0 },
    politique: { escalade_proprietaire: false },
  },
];

/**
 * Enveloppe commune à tout livrable : faits sourcés, hypothèses, inconnues, limites. Rédigée en
 * trois morceaux courts (constats, analyse, données) : une longue sortie JSON dégénère plus souvent.
 */
export const schemaConstats = () => obj({
  resume: T(1800),
  affirmations: arr(obj({ enonce: S, statut: { type: "string", enum: ["fait", "hypothese", "inconnu"] }, sources: arr(T(300), 3), confiance: { type: "number" } }), 14),
});
export const schemaAnalyse = () => obj({
  sections: arr(obj({ titre: T(120), contenu: T(1500) }), 5),
  limites: arr(S, 6), questions_ouvertes: arr(S, 6), recommandations: arr(S, 6),
});
export const schemaDonnees = (donnees: object) => obj({ donnees });
export function schemaLivrable(donnees: object) {
  const c = schemaConstats(), a = schemaAnalyse();
  return obj({ ...c.properties, ...a.properties, donnees } as Record<string, object>);
}

export const SCHEMA_CADRAGE = obj({
  comprehension: T(800), plan: arr(S, 8), hypotheses: arr(S, 6),
  questions: arr(obj({ question: S, bloquante: { type: "boolean" } }), 4),
});

const lirePrompt = (nom: string) => readFileSync(path.join(process.cwd(), "prompts", nom), "utf8").trim();
export function instructions(d: DefinitionAgent): string {
  return `${lirePrompt("agents/_protocole.md")}\n\n${lirePrompt(`agents/${d.slug}.md`)}`;
}
export function empreinte(d: DefinitionAgent): string {
  return createHash("sha256").update(JSON.stringify([instructions(d), d.outils, d.donnees, d.plafonds, d.politique])).digest("hex");
}

/** Publie les versions du catalogue absentes de la base ; refuse une version modifiée sans changement de numéro. */
export async function synchroniserCatalogue(sql: postgres.Sql = sysSql()): Promise<string[]> {
  const publiees: string[] = [];
  for (const d of CATALOGUE) {
    const texte = instructions(d);
    const emp = empreinte(d);
    await sql.begin(async (tx) => {
      const [a] = await tx`insert into mkt.agents (slug, nom, specialite, categorie) values (${d.slug}, ${d.nom}, ${d.specialite}, ${d.categorie})
                           on conflict (slug) do update set nom = excluded.nom, specialite = excluded.specialite, categorie = excluded.categorie
                           returning id`;
      const [v] = await tx`select empreinte from mkt.agent_versions where agent_id = ${a.id} and version = ${d.version}`;
      if (v && v.empreinte !== emp) throw new Error(`${d.slug} ${d.version} a changé : incrémenter la version`);
      if (!v) {
        await tx`insert into mkt.agent_versions (agent_id, version, instructions, empreinte, competences, outils, schema_donnees, plafonds, modele_politique)
                 values (${a.id}, ${d.version}, ${texte}, ${emp}, ${d.competences}, ${d.outils}, ${tx.json(d.donnees as never)}, ${tx.json(d.plafonds as never)},
                         ${tx.json(d.politique as never)})`;
        publiees.push(`${d.slug}@${d.version}`);
      }
    });
  }
  return publiees;
}

export interface VersionAgent { id: string; slug: string; nom: string; version: string; instructions: string; outils: string[]; schema_donnees: object; plafonds: DefinitionAgent["plafonds"]; modele_politique: Partial<DefinitionAgent["politique"]> }

/** Dernière version publiée d'un agent. */
export async function versionPubliee(slug: string, sql: postgres.Sql | postgres.TransactionSql = sysSql()): Promise<VersionAgent | null> {
  const [v] = await sql`select v.id, a.slug, a.nom, v.version, v.instructions, v.outils, v.schema_donnees, v.plafonds, v.modele_politique
                        from mkt.agent_versions v join mkt.agents a on a.id = v.agent_id
                        where a.slug = ${slug} and a.statut = 'publie' and v.statut = 'publiee'
                        order by string_to_array(v.version, '.')::int[] desc limit 1`;
  return (v as unknown as VersionAgent) ?? null;
}
