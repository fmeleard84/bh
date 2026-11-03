import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type postgres from "postgres";
import { sysSql } from "../db";
import { codeCampagne } from "./connexions-regies";
import { signaler } from "./evenements";

/**
 * Entrée des leads du site d'une société. Le site (formulaires, rendez-vous, souscriptions) envoie
 * chaque demande à BH, avec la campagne d'origine portée par les liens des annonces (utm). Règle de
 * comptage :
 *  - « interet » : un test ou une action anonyme. Ce n'est pas un lead : compté par campagne ;
 *  - « lead » : une personne identifiable (e-mail) qui demande quelque chose ;
 *  - « rendez_vous », « client » : la même personne avance ; elle n'est jamais comptée deux fois.
 * Un lead est rattaché à la campagne de sa première demande identifiée qui en porte une.
 * Chaque demande a une référence : la renvoyer ne compte rien de plus (le site peut réessayer).
 */
type Sql = postgres.Sql;

export const TYPES = ["interet", "lead", "rendez_vous", "client"] as const;
export type TypeEvenement = (typeof TYPES)[number];
export interface Origine { source?: string | null; medium?: string | null; campagne?: string | null }
export interface EvenementSite {
  type: TypeEvenement; ref: string; email?: string | null; prenom?: string | null; nom?: string | null; entreprise?: string | null;
  domaine?: string | null; message?: string | null; valeur_mensuelle_eur?: number | null; origine?: Origine | null; essai?: boolean;
}
export interface Reception { statut: "enregistre" | "deja_recu"; lead_id: string | null; campagne_id: string | null; etape: string | null }

const ETAPE_DE: Record<Exclude<TypeEvenement, "interet">, string> = { lead: "nouveau", rendez_vous: "rendez_vous", client: "client" };
const RANG: Record<string, number> = { perdu: -1, nouveau: 0, contacte: 1, rendez_vous: 2, demo: 3, client: 4 };
const SOURCE: Record<Exclude<TypeEvenement, "interet">, string> = { lead: "site : demande", rendez_vous: "site : rendez-vous", client: "site : souscription" };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const empreinte = (cle: string) => createHash("sha256").update(cle).digest("hex");

/** Nouvelle clé d'entrée (remplace la précédente). Seule son empreinte est gardée : la clé n'est montrée qu'une fois. */
export async function creerCleEntree(sql: Sql, dep: string): Promise<string> {
  const cle = `bhl_${randomBytes(32).toString("base64url")}`;
  await sql`insert into mkt.entrees_leads (departement_id, cle_empreinte) values (${dep}, ${empreinte(cle)})
            on conflict (departement_id) do update set cle_empreinte = excluded.cle_empreinte, cree_le = now()`;
  return cle;
}

/** Direction de la société dont la clé est valide, sinon null. */
export async function departementParCle(sql: Sql, societe: string, cle: string): Promise<string | null> {
  if (!cle || cle.length > 200) return null;
  const [r] = await sql`select e.departement_id, e.cle_empreinte from mkt.entrees_leads e join mkt.departements d on d.id = e.departement_id where d.societe_code = ${societe}`;
  if (!r) return null;
  const a = Buffer.from(empreinte(cle)), b = Buffer.from(r.cle_empreinte as string);
  return a.length === b.length && timingSafeEqual(a, b) ? (r.departement_id as string) : null;
}

const texte = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const code = (v: unknown) => { const t = texte(v, 100); return t && /^[\w.\-]+$/.test(t) ? t.toLowerCase() : null; };

/** Contrôle d'une demande reçue : la demande normalisée, ou le motif du refus. */
export function validerEvenement(x: unknown): EvenementSite | string {
  if (!x || typeof x !== "object") return "corps JSON attendu";
  const o = x as Record<string, unknown>;
  if (!TYPES.includes(o.type as TypeEvenement)) return `type attendu : ${TYPES.join(", ")}`;
  const ref = texte(o.ref, 200);
  if (!ref) return "référence (ref) manquante";
  const email = texte(o.email, 200)?.toLowerCase() ?? null;
  if (o.type !== "interet" && (!email || !EMAIL.test(email))) return "adresse e-mail manquante ou invalide (obligatoire sauf pour un signal d'intérêt)";
  const or = (o.origine && typeof o.origine === "object" ? o.origine : {}) as Record<string, unknown>;
  const origine = { source: code(or.source), medium: code(or.medium), campagne: code(or.campagne) };
  const v = Number(o.valeur_mensuelle_eur);
  return {
    type: o.type as TypeEvenement, ref, email, prenom: texte(o.prenom, 80), nom: texte(o.nom, 80), entreprise: texte(o.entreprise, 160),
    domaine: texte(o.domaine, 200), message: texte(o.message, 2000), valeur_mensuelle_eur: Number.isFinite(v) && v > 0 ? v : null,
    origine: origine.source || origine.campagne ? origine : null, essai: o.essai === true,
  };
}

/** Campagne réelle de la direction désignée par utm_campaign (identifiant court, sinon nom exact). */
export async function campagneDe(sql: Sql | postgres.TransactionSql, dep: string, utm: string | null | undefined): Promise<string | null> {
  if (!utm) return null;
  const court = utm.match(/-([0-9a-f]{8})$/)?.[1];
  if (court) {
    const [c] = await sql`select id from mkt.campagnes where departement_id = ${dep} and not simulation and replace(id::text, '-', '') like ${`${court}%`}`;
    if (c) return c.id;
  }
  const toutes = await sql`select id, nom from mkt.campagnes where departement_id = ${dep} and not simulation order by cree_le desc`;
  return toutes.find((c) => codeCampagne(c.nom) === utm)?.id ?? null;
}

/** Enregistre une demande du site : signal d'intérêt, ou lead créé / avancé. Rejouable. */
export async function recevoirEvenement(dep: string, e0: EvenementSite, sql: Sql = sysSql()): Promise<Reception> {
  const e = { ...e0, email: e0.email?.trim().toLowerCase() || null };
  let signal: Record<string, unknown> | null = null;
  const r = await sql.begin(async (tx): Promise<Reception> => {
    const [deja] = await tx`select lead_id, campagne_id from mkt.leads_evenements where departement_id = ${dep} and ref_externe = ${e.ref}`;
    if (deja) return { statut: "deja_recu", lead_id: deja.lead_id, campagne_id: deja.campagne_id, etape: null };
    const campagne = await campagneDe(tx, dep, e.origine?.campagne);
    const origine = e.origine ? tx.json(e.origine as never) : null;
    let leadId: string | null = null, etape: string | null = null;

    if (e.type !== "interet") {
      const cible = ETAPE_DE[e.type];
      const contact = [e.prenom, e.nom].filter(Boolean).join(" ") || null;
      const [l] = await tx`select id, etape, campagne_id from mkt.leads where departement_id = ${dep} and not simulation and lower(email) = ${e.email!} order by cree_le limit 1 for update`;
      if (!l) {
        const entreprise = e.entreprise ?? e.domaine ?? e.email!.split("@")[1];
        const [n] = await tx`insert into mkt.leads (departement_id, campagne_id, source, entreprise, contact, email, qualification, note, simulation, etape, ref_externe, origine, valeur_mensuelle_eur)
                             values (${dep}, ${campagne}, ${SOURCE[e.type]}, ${entreprise}, ${contact}, ${e.email!}, 'a_qualifier', ${e.message ?? null}, false, ${cible},
                                     ${`site:${e.ref}`}, ${origine}, ${e.type === "client" ? e.valeur_mensuelle_eur ?? null : null}) returning id`;
        leadId = n.id; etape = cible;
        await tx`insert into mkt.leads_etapes (departement_id, lead_id, de, vers) values (${dep}, ${leadId}, null, ${cible})`;
        if (!e.essai) signal = { lead_id: leadId, entreprise, etape: cible, source: SOURCE[e.type], campagne_id: campagne };
      } else {
        leadId = l.id; etape = l.etape;
        if (RANG[cible] > RANG[l.etape]) {
          etape = cible;
          await tx`update mkt.leads set etape = ${cible}, etape_le = now(),
                   valeur_mensuelle_eur = ${e.type === "client" && e.valeur_mensuelle_eur ? e.valeur_mensuelle_eur : tx`valeur_mensuelle_eur`}
                   where id = ${l.id}`;
          await tx`insert into mkt.leads_etapes (departement_id, lead_id, de, vers) values (${dep}, ${l.id}, ${l.etape}, ${cible})`;
          if (!e.essai) signal = { lead_id: l.id, etape: cible, source: SOURCE[e.type] };
        }
        // Lead d'abord venu sans campagne : rattaché à la première qui se présente.
        if (!l.campagne_id && campagne) await tx`update mkt.leads set campagne_id = ${campagne}, origine = ${origine} where id = ${l.id}`;
      }
    }
    await tx`insert into mkt.leads_evenements (departement_id, ref_externe, type, lead_id, campagne_id, origine, essai)
             values (${dep}, ${e.ref}, ${e.type}, ${leadId}, ${campagne}, ${origine}, ${!!e.essai})`;
    if (!e.essai) await tx`update mkt.entrees_leads set receptions = receptions + 1, derniere_reception_le = now() where departement_id = ${dep}`;
    return { statut: "enregistre", lead_id: leadId, campagne_id: campagne, etape };
  });
  if (signal) await signaler(dep, "lead_avance", signal, sql);
  return r;
}

/** Retire une demande d'essai et le lead qu'elle a créé (essai à blanc). */
export async function retirerEssai(sql: Sql, dep: string, ref: string): Promise<void> {
  const [ev] = await sql`delete from mkt.leads_evenements where departement_id = ${dep} and ref_externe = ${ref} and essai returning lead_id`;
  if (ev?.lead_id) await sql`delete from mkt.leads where id = ${ev.lead_id} and ref_externe = ${`site:${ref}`}`;
}
