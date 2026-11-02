import { sysSql } from "./db";
import { versCode } from "./societe";
import { libelle } from "./naf";

/**
 * Cibles d'une société : création et mise à jour, depuis le formulaire ou depuis une
 * proposition du conseiller (« Mes recherches »). Une cible est une ligne de hub.lignes :
 * les flux F1 à F8 la traitent sans rien savoir de son origine.
 */
export type CleEtape = "j0" | "j7" | "j14" | "linkedin_note" | "script_appel";
export interface Etape { consigne: string; exemple: string }
export type ModeleSequence = Record<CleEtape, Etape>;

export const ETAPES_MODELE: [CleEtape, string, string][] = [
  ["j0", "Premier message", "J0 · email · 90 mots au plus, aucun lien, une question"],
  ["j7", "Relance", "J7 · email · 70 mots au plus"],
  ["j14", "Dernier message", "J14 · email · 50 mots au plus, aucun lien"],
  ["linkedin_note", "Invitation LinkedIn", "200 caractères au plus, envoyée à la main"],
  ["script_appel", "Ouverture d'appel", "3 à 5 phrases, pour un appel à la main"],
];

export const MODELE_DEFAUT: ModeleSequence = {
  j0: { consigne: "Dire qui écrit et pour quelle société, citer un constat précis, finir par une seule question simple.", exemple: "" },
  j7: { consigne: "Relance sous un autre angle : un autre constat ou l'offre d'entrée. Une question.", exemple: "" },
  j14: { consigne: "Dernier message, court et poli, qui laisse la porte ouverte.", exemple: "" },
  linkedin_note: { consigne: "Note d'invitation qui cite le constat, sans lien.", exemple: "" },
  script_appel: { consigne: "Qui appelle, pourquoi ce compte (le constat), une question ouverte.", exemple: "" },
};

/** Le modèle d'une cible, complété par défaut étape par étape. */
export function modele(m: unknown): ModeleSequence {
  const x = (m ?? {}) as Partial<ModeleSequence>;
  return Object.fromEntries(ETAPES_MODELE.map(([k]) => [k, { ...MODELE_DEFAUT[k], ...(x[k] ?? {}) }])) as ModeleSequence;
}

const GRILLE_DEFAUT = [
  { critere: "Activité qui correspond exactement à la cible", points: 30 },
  { critere: "Constat concret observé, lié à notre offre", points: 30 },
  { critere: "Dirigeant identifié et joignable", points: 20 },
  { critere: "Taille dans la cible", points: 20 },
];

/** Tranches d'effectif INSEE, dans l'ordre. */
/** Départements de France (métropole, Corse, outre-mer) : ce que veut dire une liste vide. */
export const DEPARTEMENTS_FRANCE: string[] = [
  ...Array.from({ length: 95 }, (_, i) => String(i + 1).padStart(2, "0")).filter((d) => d !== "20"), "2A", "2B", "971", "972", "973", "974", "976",
];

/** Tranches d'effectif INSEE comprises entre deux bornes (vide : pas de borne). */
export function tranchesEntre(min: string | null, max: string | null): string[] {
  const codes = TRANCHES.map(([c]) => c).filter((c) => c !== "NN");
  const i = min ? codes.indexOf(min) : -1;
  const j = max ? codes.indexOf(max) : -1;
  return i >= 0 || j >= 0 ? codes.slice(Math.max(0, i), j >= 0 ? j + 1 : undefined) : [];
}

export const TRANCHES: [string, string][] = [
  ["NN", "non renseigné"], ["00", "0 salarié"], ["01", "1-2"], ["02", "3-5"], ["03", "6-9"], ["11", "10-19"], ["12", "20-49"],
  ["21", "50-99"], ["22", "100-199"], ["31", "200-249"], ["32", "250-499"], ["41", "500-999"], ["42", "1 000-1 999"],
  ["51", "2 000-4 999"], ["52", "5 000-9 999"], ["53", "10 000 et plus"],
];

export interface Proposition {
  cible_existante: string;
  nom: string;
  description: string;
  naf: string[];
  departements: string[];
  effectif_min: string;
  effectif_max: string;
  classes: { code: string; definition: string }[];
  indices_metier: string[];
  constat_type: string;
  offre_entree: string;
  grille: { critere: string; points: number }[];
  sequence: Partial<Record<CleEtape, string>>;
  /** Ajoutés par BH après la réponse du conseiller. */
  volume?: number | null;
  ecartes?: string[];
}

const NAF = /^\d{2}\.\d{2}[A-Z]$/;
const DEP = /^(0[1-9]|[1-8]\d|9[0-5]|2A|2B|97[1-6])$/;

/** Ne garde de la proposition que ce qui est valide ; dit ce qui a été écarté. */
export function nettoyer(p: Proposition): Proposition {
  const ecartes: string[] = [];
  const garder = <T,>(xs: T[], ok: (x: T) => boolean, quoi: string) => xs.filter((x) => ok(x) || (ecartes.push(`${quoi} ${String(x)}`), false));
  const tranches = new Set(TRANCHES.map(([c]) => c));
  const naf = garder(p.naf.map((x) => x.trim().toUpperCase()), (x) => NAF.test(x) && libelle(x) !== null, "code NAF");
  const departements = garder(p.departements.map((x) => x.trim().toUpperCase().padStart(2, "0")), (x) => DEP.test(x), "département");
  return {
    ...p,
    nom: p.nom.trim().slice(0, 80),
    naf: [...new Set(naf)],
    departements: [...new Set(departements)],
    effectif_min: tranches.has(p.effectif_min) ? p.effectif_min : "",
    effectif_max: tranches.has(p.effectif_max) ? p.effectif_max : "",
    classes: p.classes.map((c) => ({ code: versCode(c.code), definition: c.definition.trim() })).filter((c) => c.definition),
    indices_metier: p.indices_metier.map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 3).slice(0, 30),
    grille: p.grille.filter((g) => g.critere.trim() && g.points > 0 && g.points <= 50).map((g) => ({ critere: g.critere.trim(), points: Math.round(g.points) })),
    ecartes,
  };
}

/** Champs de hub.lignes posés par une proposition ; un champ vide ne remplace rien. */
function champs(p: Partial<Proposition>, avant?: Record<string, any>) {
  const x: Record<string, unknown> = {};
  if (p.nom) x.nom = p.nom;
  if (p.description) x.description = p.description;
  if (p.naf?.length) x.naf = p.naf;
  if (p.departements?.length) x.departements = p.departements;
  if (p.effectif_min) x.effectif_min = p.effectif_min;
  if (p.effectif_max) x.effectif_max = p.effectif_max;
  if (p.classes?.length) {
    x.classes = Object.fromEntries(p.classes.map((c) => [c.code, c.definition]));
    x.classes_retenues = p.classes.map((c) => c.code);
  }
  if (p.indices_metier?.length) x.indices_metier = p.indices_metier;
  if (p.constat_type) x.constat_type = p.constat_type;
  if (p.offre_entree) x.offre_entree = p.offre_entree;
  if (p.grille?.length && JSON.stringify(p.grille) !== JSON.stringify(avant?.grille_signal)) {
    x.grille_signal = p.grille;
    if (avant) x.grille_version = avant.grille_version + 1;
  }
  const consignes = Object.entries(p.sequence ?? {}).filter(([, v]) => v?.trim());
  if (consignes.length) {
    const m = modele(avant?.sequence_modele);
    for (const [k, v] of consignes) if (k in m) m[k as CleEtape].consigne = v!.trim();
    x.sequence_modele = m;
  }
  return x;
}

/**
 * Nouvelle cible dans une société. Les réglages d'envoi (voix, signataire, domaines,
 * quotas) viennent d'une cible sœur s'il y en a une ; l'envoi et l'enrichissement
 * restent fermés jusqu'à décision humaine.
 */
export async function creerCible(societeCode: string, p: Partial<Proposition> & { nom: string }, userId: string, superAdmin: boolean): Promise<string> {
  const sql = sysSql();
  const [s] = await sql`select * from hub.societes where code = ${societeCode}`;
  if (!s) throw new Error("Société inconnue.");
  // Ce qui tient à la société et à son offre se reprend de sa cible la plus récente : voix, envoi, et ce
  // que le moteur relève sur les sites (faits propres à l'offre, scan technique).
  const [soeur] = await sql`select gabarit, domaines_envoi, quotas, canaux_autorises, faits, scan_technique from hub.lignes where societe_code = ${societeCode} order by (faits is not null and faits::text <> '{}') desc, maj_le desc limit 1`;
  const base = `${societeCode}_${versCode(p.nom)}`.slice(0, 40);
  const pris = new Set((await sql`select code from hub.lignes where code like ${base + "%"}`).map((r) => r.code as string));
  let code = base;
  for (let i = 2; pris.has(code); i++) code = `${base}_${i}`;

  const x = champs(p);
  await sql.begin(async (tx) => {
    await tx`insert into hub.lignes ${tx({
      code, societe_code: societeCode, marque: s.nom, societe_expeditrice: s.raison_sociale ?? s.nom,
      nom: p.nom, grille_signal: tx.json(GRILLE_DEFAUT as never), sequence_modele: tx.json(MODELE_DEFAUT as never),
      gabarit: tx.json((soeur?.gabarit ?? { voix: "directe, chaleureuse, vouvoiement", signature: "" }) as never),
      domaines_envoi: soeur?.domaines_envoi ?? [], canaux_autorises: soeur?.canaux_autorises ?? ["email"],
      quotas: tx.json((soeur?.quotas ?? { nouvelles_sequences_jour: 10, emails_jour: 0, invitations_linkedin_jour_par_compte: 15 }) as never),
      proprietaire_id: userId,
      ...(soeur?.faits && Object.keys(soeur.faits).length ? { faits: tx.json(soeur.faits as never), scan_technique: soeur.scan_technique ?? false } : {}),
    } as never)}`;
    if (Object.keys(x).length) await tx`update hub.lignes set ${tx(json(tx, x) as never)} where code = ${code}`;
    if (!superAdmin) await tx`insert into hub.acces_lignes (utilisateur_id, ligne_code, role) values (${userId}, ${code}, 'responsable')`;
  });
  return code;
}

/** Applique une proposition à une cible existante (la grille changée crée une nouvelle version). */
export async function appliquer(code: string, p: Partial<Proposition>) {
  const sql = sysSql();
  const [avant] = await sql`select * from hub.lignes where code = ${code}`;
  if (!avant) throw new Error("Cible inconnue.");
  const x = champs(p, avant);
  if (Object.keys(x).length) await sql`update hub.lignes set ${sql({ ...json(sql, x), maj_le: new Date() } as never)} where code = ${code}`;
}

/** Les colonnes jsonb passent par sql.json ; les tableaux restent des tableaux Postgres. */
function json(sql: { json: (v: never) => unknown }, x: Record<string, unknown>) {
  const JSONB = new Set(["classes", "grille_signal", "sequence_modele"]);
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, JSONB.has(k) ? sql.json(v as never) : v]));
}
