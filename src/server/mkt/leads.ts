import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { signaler } from "./evenements";

/**
 * Suivi des leads jusqu'au client. Un lead vient d'une campagne (formulaire), de la prospection
 * (un prospect a répondu « intéressé »), ou est ajouté à la main (appel, salon, contact du site).
 * Il avance : nouveau → contacté → rendez-vous → démo → client (ou perdu). Les rendez-vous et les
 * démos ont lieu hors de la plateforme : c'est le propriétaire qui fait avancer l'étape, en un clic.
 * L'entonnoir réel qui en sort est comparé, par le code, à celui de la stratégie.
 */
type Sql = postgres.Sql;

export const ETAPES = ["nouveau", "contacte", "rendez_vous", "demo", "client", "perdu"] as const;
export type Etape = (typeof ETAPES)[number];
export const LIBELLE_ETAPE: Record<Etape, string> = { nouveau: "Nouveau", contacte: "Contacté", rendez_vous: "Rendez-vous", demo: "Démo", client: "Client", perdu: "Perdu" };
const RANG: Record<Etape, number> = { nouveau: 0, contacte: 1, rendez_vous: 2, demo: 3, client: 4, perdu: -1 };

export async function deplacerLead(user: Pick<SessionUser, "id">, leadId: string, etape: Etape, o: { note?: string; valeur_mensuelle_eur?: number | null } = {}, sql: Sql = sysSql()): Promise<void> {
  if (!ETAPES.includes(etape)) throw new ErreurMetier("étape inconnue");
  await sql.begin(async (tx) => {
    const [l] = await tx`select id, departement_id, etape, entreprise from mkt.leads where id = ${leadId} for update`;
    if (!l) throw new ErreurMetier("lead introuvable");
    if (!(await peutGerer(user.id, l.departement_id, tx))) throw new ErreurDroit("droit insuffisant");
    if (l.etape === etape && !o.note && o.valeur_mensuelle_eur === undefined) return;
    await tx`update mkt.leads set etape = ${etape}, etape_le = now(),
             note = coalesce(${o.note?.trim() || null}, note),
             valeur_mensuelle_eur = ${o.valeur_mensuelle_eur === undefined ? tx`valeur_mensuelle_eur` : o.valeur_mensuelle_eur}
             where id = ${leadId}`;
    if (l.etape !== etape) {
      await tx`insert into mkt.leads_etapes (departement_id, lead_id, de, vers, par) values (${l.departement_id}, ${leadId}, ${l.etape}, ${etape}, ${user.id})`;
      await journaliser(tx, { departementId: l.departement_id, acteurType: "utilisateur", acteurId: user.id, action: "lead.etape", cibleType: "lead", cibleId: leadId, metadonnees: { de: l.etape, vers: etape } });
    }
  });
  if (etape === "client" || etape === "rendez_vous" || etape === "demo") {
    const [l] = await sql`select departement_id, entreprise from mkt.leads where id = ${leadId}`;
    await signaler(l.departement_id, "lead_avance", { lead_id: leadId, entreprise: l.entreprise, etape }, sql);
  }
}

export interface NouveauLead { entreprise: string; contact?: string; email?: string; source?: string; note?: string; secteur?: string; taille?: string; fonction?: string }
export async function ajouterLead(user: Pick<SessionUser, "id">, dep: string, n: NouveauLead, sql: Sql = sysSql()): Promise<string> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  if (!n.entreprise?.trim()) throw new ErreurMetier("Indiquez au moins l'entreprise.");
  const [l] = await sql`insert into mkt.leads (departement_id, source, entreprise, contact, email, secteur, taille, fonction, qualification, motif, note, simulation)
                        values (${dep}, ${n.source?.trim() || "ajout manuel"}, ${n.entreprise.trim()}, ${n.contact?.trim() || null}, ${n.email?.trim() || null},
                                ${n.secteur || null}, ${n.taille || null}, ${n.fonction || null}, 'qualifie', 'ajouté par le propriétaire', ${n.note?.trim() || null}, false)
                        returning id`;
  await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "lead.ajoute", cibleType: "lead", cibleId: l.id });
  return l.id;
}

/**
 * Prospection → leads : un prospect qui a répondu « intéressé » devient un lead « contacté »
 * (un seul lead par contact, rejouable). Appelée par l'agenda.
 */
export async function synchroniserProspection(sql: Sql = sysSql()): Promise<number> {
  const r = await sql`
    insert into mkt.leads (departement_id, source, entreprise, contact, email, qualification, motif, note, simulation, etape, ref_externe)
    select distinct on (d.id, ct.id) d.id, 'prospection (réponse intéressée)', coalesce(en.nom, ct.siren), nullif(trim(coalesce(ct.prenom, '') || ' ' || coalesce(ct.nom, '')), ''),
           ct.email, 'qualifie', 'a répondu « intéressé » à la prospection', e.resume, false, 'contacte', 'contact:' || ct.id
    from hub.echanges e
    join hub.lignes l on l.code = e.ligne_code
    join mkt.departements d on d.societe_code = l.societe_code
    join hub.contacts ct on ct.id = e.contact_id
    left join hub.entreprises en on en.siren = ct.siren
    where e.sens = 'entrant' and e.classe_reponse = 'interesse'
    order by d.id, ct.id, e.repondu_le desc nulls last
    on conflict (departement_id, ref_externe) where ref_externe is not null do nothing
    returning departement_id, entreprise`;
  for (const x of r) await signaler(x.departement_id, "lead_avance", { entreprise: x.entreprise, etape: "contacte", source: "prospection" }, sql);
  return r.length;
}

/** Entonnoir réel : combien de leads ont atteint chaque étape (réel et simulé séparés). */
export interface EntonnoirReel { simulation: boolean; leads: number; contactes: number; rendez_vous: number; demos: number; clients: number; perdus: number; valeur_mensuelle_eur: number }
export async function entonnoirReel(sql: Sql | postgres.TransactionSql, dep: string): Promise<EntonnoirReel[]> {
  const rows = await sql`select simulation, etape, count(*)::int as n, coalesce(sum(valeur_mensuelle_eur) filter (where etape = 'client'), 0)::float as v
                         from mkt.leads where departement_id = ${dep} and qualification = 'qualifie' group by simulation, etape`;
  const out: EntonnoirReel[] = [];
  for (const sim of [false, true]) {
    const r = rows.filter((x) => x.simulation === sim);
    if (!r.length) continue;
    const auMoins = (k: number) => r.filter((x) => RANG[x.etape as Etape] >= k).reduce((a, x) => a + x.n, 0);
    out.push({ simulation: sim, leads: r.reduce((a, x) => a + x.n, 0), contactes: auMoins(1), rendez_vous: auMoins(2), demos: auMoins(3), clients: auMoins(4),
      perdus: r.filter((x) => x.etape === "perdu").reduce((a, x) => a + x.n, 0), valeur_mensuelle_eur: r.reduce((a, x) => a + x.v, 0) });
  }
  return out;
}

export function texteEntonnoir(e: EntonnoirReel[]): string {
  if (!e.length) return "Entonnoir réel : aucun lead pour l'instant.";
  return e.map((x) => `Entonnoir ${x.simulation ? "SIMULÉ (leads du simulateur)" : "RÉEL"} : ${x.leads} leads qualifiés, ${x.contactes} contactés, ${x.rendez_vous} rendez-vous, ${x.demos} démos, ${x.clients} clients${x.valeur_mensuelle_eur ? ` (${x.valeur_mensuelle_eur} €/mois)` : ""}, ${x.perdus} perdus.`).join("\n");
}

/**
 * Demande du site (formulaire) probablement indésirable : lien dans le message, promesse d'argent,
 * offre d'outil ou de référencement. Simple présélection : c'est le propriétaire qui trie.
 */
export function indesirableProbable(l: { note?: string | null; entreprise?: string | null; email?: string | null }): boolean {
  const t = `${l.note ?? ""} ${l.entreprise ?? ""}`;
  return /https?:\/\/|www\.|telegra\.ph|\$\s?\d|\d\s?\$|earn|money|crypto|bitcoin|casino|backlink|\bseo\b|free (ai|api)|viagra|loan|investment|whatsapp/i.test(t);
}

/** Tri des demandes « à qualifier » : gardées (lead qualifié, au suivi) ou indésirables (écartées, conservées). */
export async function trierLeads(user: Pick<SessionUser, "id">, dep: string, ids: string[], verdict: "qualifie" | "non_qualifie", sql: Sql = sysSql()): Promise<number> {
  if (!["qualifie", "non_qualifie"].includes(verdict)) throw new ErreurMetier("tri inconnu");
  if (!ids.length) throw new ErreurMetier("Cochez au moins une demande.");
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  return sql.begin(async (tx) => {
    const r = await tx`update mkt.leads set qualification = ${verdict}, motif = ${verdict === "qualifie" ? "gardé par le propriétaire" : "indésirable (trié par le propriétaire)"}
                       where departement_id = ${dep} and id = any(${ids}::uuid[]) and qualification = 'a_qualifier' returning id`;
    await journaliser(tx, { departementId: dep, acteurType: "utilisateur", acteurId: user.id, action: "leads.tries", cibleType: "departement", cibleId: dep, metadonnees: { verdict, nombre: r.length } });
    return r.length;
  });
}
