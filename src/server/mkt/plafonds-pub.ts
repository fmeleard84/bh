import type postgres from "postgres";
import { journaliser } from "./audit";
import { annoncer } from "./annonces";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";

/**
 * Plafonds publicitaires mensuels d'une société : toutes régies confondues et par régie, sur les
 * dépenses RÉELLES du mois (engagé = réservé non consommé + consommé). Le propriétaire fixe le
 * maximum ; le directeur et les experts de campagne peuvent « jouer » avec le plafond courant
 * (baisser, redistribuer, remonter) sans jamais dépasser ce maximum. Chaque changement de leur
 * part est journalisé et annoncé au propriétaire.
 */
type Sql = postgres.Sql | postgres.TransactionSql;
export type PorteePlafond = "toutes" | "linkedin_ads" | "google_ads" | "chatgpt_ads";
export const PORTEES: PorteePlafond[] = ["toutes", "linkedin_ads", "google_ads", "chatgpt_ads"];
export const NOM_PORTEE: Record<PorteePlafond, string> = { toutes: "toutes régies", linkedin_ads: "LinkedIn Ads", google_ads: "Google Ads", chatgpt_ads: "ChatGPT Ads" };
const eur = (c: number) => `${(Math.round(c) / 100).toLocaleString("fr-FR")} €`;
const mois = () => new Date().toISOString().slice(0, 7);

export interface Plafond { regie: PorteePlafond; maximum_cents: number; courant_cents: number; regle_par_type: string; motif: string | null; applique_regie: string | null; maj_le: Date }

export async function plafonds(sql: Sql, dep: string): Promise<Plafond[]> {
  return (await sql`select regie, maximum_cents::bigint::float8 as maximum_cents, courant_cents::bigint::float8 as courant_cents, regle_par_type, motif, applique_regie, maj_le
                    from mkt.plafonds_pub where departement_id = ${dep}`) as unknown as Plafond[];
}

/** Engagé du mois sur les campagnes réelles d'une portée : réservé non consommé + consommé. */
export async function engageMois(sql: Sql, dep: string, regie: PorteePlafond): Promise<number> {
  const [r] = await sql`select coalesce(sum(case when b.type in ('reservation', 'consommation') then b.montant_cents when b.type = 'liberation' then -b.montant_cents else 0 end), 0)::float8 as n
                        from mkt.budget_mouvements b join mkt.campagnes c on c.id::text = split_part(b.reference, ':', 2)
                        where b.departement_id = ${dep} and not b.simulation and b.mois = ${mois()} and b.reference like 'campagne:%'
                          and (${regie} = 'toutes' or c.plateforme = ${regie})`;
  return r.n;
}
/** Dépensé (consommé) du mois sur les campagnes réelles d'une portée. */
export async function depenseMois(sql: Sql, dep: string, regie: PorteePlafond): Promise<number> {
  const [r] = await sql`select coalesce(sum(b.montant_cents), 0)::float8 as n from mkt.budget_mouvements b join mkt.campagnes c on c.id::text = split_part(b.reference, ':', 2)
                        where b.departement_id = ${dep} and not b.simulation and b.mois = ${mois()} and b.type = 'consommation' and b.reference like 'campagne:%'
                          and (${regie} = 'toutes' or c.plateforme = ${regie})`;
  return r.n;
}

/**
 * Une dépense réelle de `montant` sur cette régie tient-elle dans les plafonds (régie et société) ?
 * Renvoie le motif du refus, ou null.
 */
export async function horsPlafond(sql: Sql, dep: string, regie: PorteePlafond, montant: number): Promise<string | null> {
  for (const p of (await plafonds(sql, dep)).filter((x) => x.regie === regie || x.regie === "toutes")) {
    const engage = await engageMois(sql, dep, p.regie);
    if (engage + montant > p.courant_cents) {
      return `plafond publicitaire ${NOM_PORTEE[p.regie]} du mois : ${eur(engage)} déjà engagés + ${eur(montant)} > ${eur(p.courant_cents)}`
        + (p.courant_cents < p.maximum_cents ? ` (maximum fixé par le propriétaire : ${eur(p.maximum_cents)})` : "");
    }
  }
  return null;
}

export type Acteur = { type: "utilisateur" | "directeur" | "agent"; id: string };

/**
 * Règle un plafond. Le propriétaire fixe le maximum (et le courant, par défaut égal au maximum) ;
 * un montant nul supprime le plafond. Le directeur ou un expert ne règle que le courant, sous le
 * maximum existant ; sinon refus motivé.
 */
export async function reglerPlafond(sql: postgres.Sql, dep: string, regie: PorteePlafond, o: { maximumEur?: number | null; courantEur: number | null; motif?: string }, acteur: Acteur): Promise<string> {
  if (!PORTEES.includes(regie)) throw new ErreurMetier("régie inconnue");
  const cents = (x: number) => Math.round(x * 100);
  const motif = o.motif?.trim().slice(0, 300) || null;
  if (acteur.type === "utilisateur") {
    if (!(await peutGerer(acteur.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
    const max = o.maximumEur ?? o.courantEur;
    if (max === null || max === undefined || !(max > 0)) {
      await sql`delete from mkt.plafonds_pub where departement_id = ${dep} and regie = ${regie}`;
      await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: acteur.id, action: "plafond_pub.supprime", metadonnees: { regie } });
      return `Plafond ${NOM_PORTEE[regie]} supprimé.`;
    }
    const courant = Math.min(o.courantEur ?? max, max);
    if (!(courant >= 0)) throw new ErreurMetier("montant invalide");
    await sql`insert into mkt.plafonds_pub (departement_id, regie, maximum_cents, courant_cents, regle_par_type, regle_par, motif)
              values (${dep}, ${regie}, ${cents(max)}, ${cents(courant)}, 'utilisateur', ${acteur.id}, ${motif})
              on conflict (departement_id, regie) do update set maximum_cents = excluded.maximum_cents, courant_cents = excluded.courant_cents,
                regle_par_type = 'utilisateur', regle_par = excluded.regle_par, motif = excluded.motif, maj_le = now()`;
    await journaliser(sql, { departementId: dep, acteurType: "utilisateur", acteurId: acteur.id, action: "plafond_pub.regle", metadonnees: { regie, maximum_eur: max, courant_eur: courant } });
    return `Plafond ${NOM_PORTEE[regie]} : ${eur(cents(courant))} par mois (maximum ${eur(cents(max))}).`;
  }
  // Directeur ou expert : seulement le courant, sous le maximum du propriétaire.
  const [p] = await sql`select maximum_cents::float8 as maximum_cents, courant_cents::float8 as courant_cents from mkt.plafonds_pub where departement_id = ${dep} and regie = ${regie}`;
  if (!p) throw new ErreurMetier(`aucun plafond ${NOM_PORTEE[regie]} fixé par le propriétaire : seul lui peut en créer un`);
  const voulu = o.courantEur;
  if (voulu === null || voulu === undefined || !(voulu >= 0)) throw new ErreurMetier("montant invalide");
  if (cents(voulu) > p.maximum_cents) throw new ErreurMetier(`${eur(cents(voulu))} dépasse le maximum fixé par le propriétaire (${eur(p.maximum_cents)})`);
  if (cents(voulu) === p.courant_cents) return `Plafond ${NOM_PORTEE[regie]} inchangé.`;
  await sql`update mkt.plafonds_pub set courant_cents = ${cents(voulu)}, regle_par_type = ${acteur.type}, regle_par = ${acteur.id}, motif = ${motif}, maj_le = now()
            where departement_id = ${dep} and regie = ${regie}`;
  await journaliser(sql, { departementId: dep, acteurType: acteur.type, acteurId: acteur.id, action: "plafond_pub.ajuste", metadonnees: { regie, avant_eur: p.courant_cents / 100, apres_eur: voulu, motif } });
  const qui = acteur.type === "directeur" ? "J'ai" : "L'expert de campagne a";
  await annoncer(sql, dep, `${qui} réglé le plafond publicitaire ${NOM_PORTEE[regie]} à ${eur(cents(voulu))} par mois (il était de ${eur(p.courant_cents)} ; votre maximum reste ${eur(p.maximum_cents)})${motif ? ` : ${motif}` : ""}.`, "campagnes", "Voir les plafonds");
  return `Plafond ${NOM_PORTEE[regie]} : ${eur(cents(voulu))} par mois.`;
}

/** Texte des plafonds pour le directeur : où en est chaque portée ce mois-ci. */
export async function textePlafonds(sql: Sql, dep: string): Promise<string> {
  const ps = await plafonds(sql, dep);
  if (!ps.length) return "Aucun plafond publicitaire fixé par le propriétaire (seuls les budgets des canaux de la stratégie s'appliquent).";
  const l: string[] = [];
  for (const p of ps) l.push(`- ${p.regie} (${NOM_PORTEE[p.regie]}) : plafond courant ${eur(p.courant_cents)}/mois, maximum du propriétaire ${eur(p.maximum_cents)}, dépensé ce mois ${eur(await depenseMois(sql, dep, p.regie))}, engagé ${eur(await engageMois(sql, dep, p.regie))}`);
  return `${l.join("\n")}\nTu peux régler le plafond courant (plafonds_pub) entre 0 et le maximum, pour freiner ou redistribuer entre régies ; jamais au-delà du maximum. Le propriétaire est prévenu de chaque changement.`;
}

/**
 * ChatGPT Ads : le plafond courant est aussi posé chez OpenAI (limite du compte sur le mois), quand
 * OpenAI le permet (comptes payés sur facture, clé avec droit de facturation). Sinon BH l'applique
 * seul. Le résultat est noté (applique_regie = « openai:AAAA-MM »).
 */
export async function poserChezOpenai(sql: Sql, dep: string): Promise<boolean> {
  const [p] = await sql`select courant_cents::float8 as c from mkt.plafonds_pub where departement_id = ${dep} and regie = 'chatgpt_ads'`;
  const [cx] = await sql`select id from mkt.connexions where departement_id = ${dep} and fournisseur = 'chatgpt_ads' and mode = 'live' and statut = 'active'`;
  if (!p || !cx) return false;
  try {
    const { jetonValide } = await import("./jetons-regies");
    const { plafondMoisChatgpt } = await import("./regie-chatgpt");
    await plafondMoisChatgpt(await jetonValide(sql, cx.id), mois(), p.c);
    await sql`update mkt.plafonds_pub set applique_regie = ${`openai:${mois()}`} where departement_id = ${dep} and regie = 'chatgpt_ads'`;
    return true;
  } catch {
    await sql`update mkt.plafonds_pub set applique_regie = null where departement_id = ${dep} and regie = 'chatgpt_ads'`;
    return false;
  }
}
