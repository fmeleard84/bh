import type postgres from "postgres";
import type { DonneesStrategie } from "./strategie";
import { nAPasAbouti } from "./equipe";

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Chaîne de valeur de la stratégie validée : pour chaque canal retenu, ce qui a été fait à chaque
 * maillon, de la stratégie au résultat. Plan de l'équipe → à valider par le propriétaire → en
 * diffusion → leads → résultat face à l'objectif. Le maillon qui bloque est désigné, avec ce
 * qu'il faut faire et où.
 *
 * Rattachement au canal : contenus par la mission qui les a produits (ses canaux) ; sujets
 * éditoriaux par leur canal ou leur mission ; campagnes par leur régie (moyen du canal) ; leads
 * par leur campagne, ou « prospection » pour un canal qui utilise la prospection directe.
 */
export type Maillon = "plan" | "validation" | "diffusion" | "leads" | "resultat";
export const MAILLONS: { cle: Maillon; titre: string }[] = [
  { cle: "plan", titre: "Plan de l'équipe" },
  { cle: "validation", titre: "À valider" },
  { cle: "diffusion", titre: "En diffusion" },
  { cle: "leads", titre: "Leads" },
  { cle: "resultat", titre: "Résultat" },
];
export type EtatMaillon = "fait" | "a_vous" | "en_cours" | "bloque" | "vide";

export interface Cellule { etat: EtatMaillon; valeur: string; detail: string; lien?: string }
export interface CanalChaine {
  canal: string; moyens: string[]; budget_mensuel_eur: number; indicateur: string; objectif_mensuel: number;
  cellules: Record<Maillon, Cellule>;
  /** Le premier maillon qui n'avance pas, et ce qu'il faut faire. */
  blocage: { maillon: Maillon; texte: string; lien?: string } | null;
  verdict: string | null;
}

const REGIE: Record<string, string> = { linkedin_ads: "linkedin_ads", google_ads: "google_ads", chatgpt_ads: "chatgpt_ads" };
const pluriel = (n: number, s: string, p = `${s}s`) => `${n} ${n > 1 ? p : s}`;

export async function chaineDeValeur(sql: Sql, dep: string, soc: string): Promise<{ version: number; canaux: CanalChaine[] } | null> {
  const [s] = await sql`select id, version, contenu from mkt.strategies where departement_id = ${dep} and statut = 'validee' order by version desc limit 1`;
  if (!s) return null;
  const d = s.contenu as DonneesStrategie;
  const b = `/s/${soc}`;
  const [missions, contenus, sujets, campagnes, leads, analyse, prospection, cibles] = await Promise.all([
    sql`select id, statut, resultat, contexte->'canaux' as canaux, contexte->>'agent_nom' as agent from mkt.missions
        where departement_id = ${dep} and type = 'agent' and contexte->>'strategie_id' = ${s.id} order by cree_le`,
    sql`select c.statut, m.contexte->'canaux' as canaux from mkt.contenus c left join mkt.missions m on m.id = c.mission_id where c.departement_id = ${dep}`,
    sql`select k.statut, k.canal, m.contexte->'canaux' as canaux from mkt.commandes_editoriales k left join mkt.missions m on m.id = k.mission_id where k.departement_id = ${dep}`,
    sql`select plateforme, statut, simulation from mkt.campagnes where departement_id = ${dep}`,
    sql`select l.source, l.etape, l.qualification, c.plateforme from mkt.leads l left join mkt.campagnes c on c.id = l.campagne_id
        where l.departement_id = ${dep} and not l.simulation`,
    sql`select contenu->'verdicts' as verdicts from mkt.analyses where departement_id = ${dep} order by cree_le desc limit 1`,
    sql`select
          (select count(*)::int from hub.ciblages c join hub.lignes l on l.code = c.ligne_code join mkt.departements d on d.societe_code = l.societe_code where d.id = ${dep} and c.statut = 'qualifie') as comptes,
          (select count(*)::int from hub.echanges e join hub.lignes l on l.code = e.ligne_code join mkt.departements d on d.societe_code = l.societe_code where d.id = ${dep} and e.sens = 'sortant' and e.statut_envoi = 'envoye') as envoyes,
          (select count(*)::int from hub.echanges e join hub.lignes l on l.code = e.ligne_code join mkt.departements d on d.societe_code = l.societe_code where d.id = ${dep} and e.sens = 'sortant' and e.statut_envoi in ('a_valider', 'brouillon')) as a_valider`,
    sql`select count(*)::int as n from mkt.propositions_cibles where departement_id = ${dep} and statut = 'proposee'`,
  ]);
  const ciblesACreer = cibles[0].n as number;
  const verdicts = ((analyse[0]?.verdicts ?? []) as { canal: string; verdict: string; realise: string }[]);
  const du = (canaux: unknown, canal: string) => Array.isArray(canaux) && (canaux as string[]).includes(canal);
  const p = prospection[0] as { comptes: number; envoyes: number; a_valider: number };

  const canaux = (d.canaux_retenus ?? []).map((c): CanalChaine => {
    const moyens = c.moyens ?? [];
    const regies = moyens.filter((m) => REGIE[m]);
    const prospecte = moyens.includes("prospection_directe");
    const redige = moyens.includes("redaction");

    // 1. Plan de l'équipe
    const ms = missions.filter((m) => du(m.canaux, c.canal));
    const enCours = ms.filter((m) => ["planned", "queued", "running", "waiting"].includes(m.statut)).length;
    const rates = ms.filter((m) => nAPasAbouti(m as never)).length;
    const livres = ms.filter((m) => m.statut === "succeeded" && !nAPasAbouti(m as never)).length;
    const humain = moyens.length > 0 && moyens.every((m) => ["reseau_proprietaire", "telephone", "salons_evenements", "partenaires"].includes(m));
    const plan: Cellule = !ms.length ? { etat: "vide", valeur: "—", detail: humain ? "tenu par vous (réseau, appels, salons)" : "aucun spécialiste" }
      : enCours ? { etat: "en_cours", valeur: `${livres}/${ms.length}`, detail: "plans en préparation", lien: `${b}/equipe` }
      : rates && !livres ? { etat: "bloque", valeur: "0", detail: "plan non abouti", lien: `${b}/equipe` }
      : { etat: "fait", valeur: `${livres}/${ms.length}`, detail: pluriel(livres, "plan livré", "plans livrés"), lien: `${b}/equipe` };

    // 2. À valider par vous
    const cs = contenus.filter((x) => du(x.canaux, c.canal));
    const ss = sujets.filter((x) => x.canal === c.canal || du(x.canaux, c.canal));
    const ks = campagnes.filter((x) => regies.includes(x.plateforme));
    const parts = [
      { n: cs.filter((x) => x.statut === "a_valider").length, quoi: ["message", "messages"], lien: `${b}/contenus` },
      { n: ss.filter((x) => x.statut === "proposee").length, quoi: ["sujet éditorial", "sujets éditoriaux"], lien: `${b}/contenus` },
      { n: ks.filter((x) => x.statut === "proposee").length, quoi: ["campagne", "campagnes"], lien: `${b}/campagnes` },
      { n: prospecte ? ciblesACreer : 0, quoi: ["cible de prospection à créer", "cibles de prospection à créer"], lien: `${b}/equipe` },
      { n: prospecte ? p.a_valider : 0, quoi: ["email de prospection", "emails de prospection"], lien: `/s/${soc}/prospection` },
    ].filter((x) => x.n);
    const aValider = parts.reduce((a, x) => a + x.n, 0);
    const valides = cs.filter((x) => x.statut === "valide").length + ss.filter((x) => !["proposee", "refusee"].includes(x.statut)).length
      + ks.filter((x) => !["proposee", "refusee"].includes(x.statut)).length;
    const refusees = ks.filter((x) => x.statut === "refusee").length;
    const principal = [...parts].sort((x, y) => y.n - x.n)[0];
    const validation: Cellule = aValider ? { etat: "a_vous", valeur: String(aValider), detail: parts.map((x) => pluriel(x.n, x.quoi[0], x.quoi[1])).join(", "), lien: principal.lien }
      : valides ? { etat: "fait", valeur: String(valides), detail: "validés", lien: regies.length ? `${b}/campagnes` : `${b}/contenus` }
      : refusees ? { etat: "bloque", valeur: "0", detail: refusees > 1 ? "campagnes refusées" : "campagne refusée", lien: `${b}/campagnes` }
      : plan.etat === "fait" ? { etat: "vide", valeur: "0", detail: "rien de proposé" }
      : { etat: "vide", valeur: "—", detail: humain ? "rien à valider" : "après le plan" };

    // 3. En diffusion
    const actives = ks.filter((x) => x.statut === "active").length;
    const publies = ss.filter((x) => x.statut === "publiee").length;
    const enProd = ss.filter((x) => ["approuvee", "envoyee", "en_production", "a_relire"].includes(x.statut)).length;
    const envoyes = prospecte ? p.envoyes : 0;
    const morceaux = [actives && pluriel(actives, "campagne active", "campagnes actives"), publies && pluriel(publies, "article publié", "articles publiés"),
      enProd && `${enProd} en rédaction`, envoyes && pluriel(envoyes, "email envoyé", "emails envoyés")].filter(Boolean) as string[];
    const diffusion: Cellule = morceaux.length ? { etat: actives || publies || envoyes ? "fait" : "en_cours", valeur: String(actives + publies + envoyes || enProd), detail: morceaux.join(", "), lien: regies.length ? `${b}/campagnes` : redige ? `${b}/contenus` : `/s/${soc}/prospection` }
      : prospecte && p.comptes ? { etat: "bloque", valeur: "0", detail: `${pluriel(p.comptes, "compte qualifié", "comptes qualifiés")}, aucun envoi`, lien: `/s/${soc}/prospection` }
      : { etat: valides ? "bloque" : "vide", valeur: "0", detail: valides ? "rien n'est encore diffusé" : "—" };

    // 4. Leads
    const ls = leads.filter((l) => (l.plateforme && regies.includes(l.plateforme)) || (prospecte && /prospection/i.test(String(l.source))));
    const qualifies = ls.filter((l) => l.qualification === "qualifie");
    const avances = qualifies.filter((l) => ["rendez_vous", "demo", "client"].includes(l.etape)).length;
    const leadsC: Cellule = ls.length ? { etat: "fait", valeur: String(qualifies.length), detail: `${pluriel(qualifies.length, "qualifié", "qualifiés")}${avances ? `, ${avances} en rendez-vous ou plus` : ""}`, lien: `${b}/leads` }
      : { etat: "vide", valeur: "0", detail: diffusion.etat === "fait" ? "aucun lead encore" : "—" };

    // 5. Résultat face à l'objectif
    const v = verdicts.find((x) => x.canal === c.canal);
    const resultat: Cellule = v ? { etat: v.verdict === "continuer" ? "fait" : "bloque", valeur: VERDICT[v.verdict] ?? v.verdict, detail: v.realise, lien: `${b}/resultats` }
      : { etat: "vide", valeur: "—", detail: `objectif ${c.objectif_mensuel} / mois` };

    const cellules = { plan, validation, diffusion, leads: leadsC, resultat };
    const ordre: Maillon[] = ["plan", "validation", "diffusion", "leads", "resultat"];
    const m = ordre.find((k) => cellules[k].etat === "bloque" || cellules[k].etat === "a_vous");
    const blocage = !m ? null : {
      maillon: m, lien: cellules[m].lien,
      texte: m === "plan" ? "Le plan de l'équipe n'a pas abouti : dites au directeur s'il faut le refaire."
        : m === "validation" ? (aValider ? `${cellules.validation.detail[0].toUpperCase()}${cellules.validation.detail.slice(1)} ${aValider > 1 ? "attendent" : "attend"} votre validation : rien ne part avant.` : "La campagne proposée a été refusée : rien ne tourne sur ce canal. Demandez au directeur une nouvelle proposition, ou retirez le canal de la stratégie.")
        : m === "diffusion" ? (prospecte && p.comptes && !envoyes ? `${pluriel(p.comptes, "compte qualifié", "comptes qualifiés")}, mais aucun email envoyé.` : "Validé, mais rien n'est encore diffusé.")
        : m === "resultat" ? `Analyse : ${v?.realise ?? ""}`
        : "",
    };
    return { canal: c.canal, moyens, budget_mensuel_eur: c.budget_mensuel_eur, indicateur: c.indicateur, objectif_mensuel: c.objectif_mensuel, cellules, blocage, verdict: v?.verdict ?? null };
  });
  return { version: s.version, canaux };
}

export const VERDICT: Record<string, string> = { continuer: "à continuer", ajuster: "à ajuster", tester_davantage: "à tester davantage", arreter: "à arrêter" };
