import type postgres from "postgres";
import { sysSql } from "../db";
import type { SessionUser } from "../auth";
import { journaliser } from "./audit";
import { versionPubliee } from "./catalogue";
import type { Livrable } from "./controles";
import { ErreurDroit, ErreurMetier, peutGerer } from "./departements";
import { signaler } from "./evenements";
import { creerMission } from "./orchestrateur";
import { validerStrategie, type DonneesStrategie } from "./strategie";
import { chiffres } from "./equipe";
import { totaux } from "./campagnes";
import { chiffresEditoriaux } from "./redaction";
import { entonnoirReel, texteEntonnoir, type EntonnoirReel } from "./leads";
import { mesureDuSite, texteMesure, type MesureSite } from "./umami";

/**
 * Analyste de performance. Chaque mois (ou à la demande du propriétaire), il confronte les objectifs
 * de la stratégie validée au réalisé — campagnes, éditorial, prospection, entonnoir des leads,
 * audience du site — et rend un verdict par canal, des réallocations de budget, des tests à lancer
 * et des apprentissages. Les chiffres sont calculés ici, par le code ; son livrable ne peut citer
 * que ceux-là. Une réallocation n'est appliquée qu'après approbation du propriétaire : elle devient
 * une nouvelle version de la stratégie (budgets seuls), et les plafonds suivent.
 */
type Sql = postgres.Sql;

export interface FaitsPerformance {
  periode: string;
  strategie: { id: string; version: number; objectif_clients: number | null; echeance: string | null; canaux: { canal: string; moyens: string[]; budget_mensuel_eur: number; indicateur: string; objectif_mensuel: number }[] };
  budget: { canal: string; plafond_eur: number; consomme_mois_eur: number; simulation: boolean }[];
  campagnes: { plateforme: string; nom: string; statut: string; jours: number; depense_eur: number; leads: number; leads_qualifies: number; cout_par_lead_eur: number | null; ctr_pct: number | null; simulation: boolean }[];
  editorial: { proposees: number; en_cours: number; a_relire: number; publiees: number; erreurs: number; vues: number | null };
  publications: { titre: string; vues_30j: number | null }[];
  entonnoir: EntonnoirReel[];
  prospection: { comptes_qualifies: number; emails_envoyes_30j: number; reponses_30j: number; interesses_30j: number };
  audience: MesureSite | null;
}

export async function faitsPerformance(sql: Sql, dep: string): Promise<FaitsPerformance | null> {
  const [s] = await sql`select id, version, contenu from mkt.strategies where departement_id = ${dep} and statut = 'validee' order by version desc limit 1`;
  if (!s) return null;
  const d = s.contenu as DonneesStrategie;
  const budget = await sql`select canal, sum(case when type = 'allocation' then montant_cents else 0 end)::int as plafond,
                                  sum(case when type = 'consommation' and mois = to_char(now(), 'YYYY-MM') then montant_cents else 0 end)::int as consomme,
                                  bool_or(simulation and type = 'consommation') as simulation
                           from mkt.budget_mouvements where departement_id = ${dep} group by canal order by canal`;
  const cs = await sql`select id, plateforme, nom, statut, simulation from mkt.campagnes where departement_id = ${dep} and statut not in ('proposee', 'refusee') order by cree_le`;
  const campagnes = await Promise.all(cs.map(async (c) => { const t = await totaux(sql, c.id); return { plateforme: c.plateforme, nom: c.nom, statut: c.statut, simulation: c.simulation, jours: t.jours, depense_eur: t.depense_eur, leads: t.leads, leads_qualifies: t.leads_qualifies, cout_par_lead_eur: t.cout_par_lead_eur, ctr_pct: t.ctr_pct }; }));
  const [p] = await sql`select
      (select count(*)::int from hub.ciblages c join hub.lignes l on l.code = c.ligne_code join mkt.departements d on d.societe_code = l.societe_code where d.id = ${dep} and c.statut = 'qualifie') as comptes_qualifies,
      (select count(*)::int from hub.echanges e join hub.lignes l on l.code = e.ligne_code join mkt.departements d on d.societe_code = l.societe_code where d.id = ${dep} and e.sens = 'sortant' and e.statut_envoi = 'envoye' and e.envoye_le > now() - interval '30 days') as emails_envoyes_30j,
      (select count(*)::int from hub.echanges e join hub.lignes l on l.code = e.ligne_code join mkt.departements d on d.societe_code = l.societe_code where d.id = ${dep} and e.sens = 'entrant' and e.classe_reponse <> 'absent' and e.repondu_le > now() - interval '30 days') as reponses_30j,
      (select count(*)::int from hub.echanges e join hub.lignes l on l.code = e.ligne_code join mkt.departements d on d.societe_code = l.societe_code where d.id = ${dep} and e.sens = 'entrant' and e.classe_reponse = 'interesse' and e.repondu_le > now() - interval '30 days') as interesses_30j`;
  return {
    periode: new Date().toISOString().slice(0, 10),
    strategie: { id: s.id, version: s.version, objectif_clients: d.entonnoir?.objectif_clients ?? null, echeance: d.entonnoir?.echeance ?? null,
      canaux: (d.canaux_retenus ?? []).map((c) => ({ canal: c.canal, moyens: c.moyens ?? [], budget_mensuel_eur: c.budget_mensuel_eur, indicateur: c.indicateur, objectif_mensuel: c.objectif_mensuel })) },
    budget: budget.map((b) => ({ canal: b.canal, plafond_eur: b.plafond / 100, consomme_mois_eur: b.consomme / 100, simulation: Boolean(b.simulation) })),
    campagnes,
    editorial: await chiffresEditoriaux(sql, dep),
    publications: (await sql`select titre, vues_30j from mkt.commandes_editoriales where departement_id = ${dep} and statut = 'publiee' order by publie_le desc limit 10`) as unknown as { titre: string; vues_30j: number | null }[],
    entonnoir: await entonnoirReel(sql, dep),
    prospection: p as FaitsPerformance["prospection"],
    audience: await mesureDuSite(sql, dep),
  };
}

export function texteFaits(f: FaitsPerformance): string {
  const reg: Record<string, string> = { linkedin_ads: "LinkedIn Ads", google_ads: "Google Ads", chatgpt_ads: "publicité ChatGPT" };
  return [
    `FAITS CALCULÉS PAR LA PLATEFORME au ${f.periode} (seuls chiffres citables)`,
    `Stratégie v${f.strategie.version} : objectif ${f.strategie.objectif_clients ?? "?"} clients, échéance ${f.strategie.echeance ?? "?"}.`,
    `Canaux de la stratégie :\n${f.strategie.canaux.map((c) => `- ${c.canal} [moyens : ${c.moyens.join(", ") || "—"}] : budget ${c.budget_mensuel_eur} €/mois, indicateur « ${c.indicateur} », objectif ${c.objectif_mensuel}/mois`).join("\n")}`,
    `Budget du mois :\n${f.budget.map((b) => `- ${b.canal} : plafond ${b.plafond_eur} €, consommé ${b.consomme_mois_eur} €${b.simulation ? " (SIMULATION)" : ""}`).join("\n") || "- aucun"}`,
    `Campagnes :\n${f.campagnes.map((c) => `- [${reg[c.plateforme] ?? c.plateforme}${c.simulation ? ", SIMULATION" : ""}] « ${c.nom} » ${c.statut}, ${c.jours} jours, dépense ${c.depense_eur} €, ${c.leads} leads dont ${c.leads_qualifies} qualifiés, coût par lead ${c.cout_par_lead_eur ?? "—"} €, taux de clic ${c.ctr_pct ?? "—"} %`).join("\n") || "- aucune"}`,
    `Éditorial : ${f.editorial.publiees} sujets publiés, ${f.editorial.en_cours} en production, ${f.editorial.a_relire} à relire, ${f.editorial.erreurs} en erreur.${f.publications.length ? `\nPublications : ${f.publications.map((x) => `« ${x.titre} » (${x.vues_30j ?? "vues non mesurées"}${x.vues_30j != null ? " vues" : ""})`).join(" ; ")}` : ""}`,
    texteEntonnoir(f.entonnoir),
    `Prospection : ${f.prospection.comptes_qualifies} comptes qualifiés, ${f.prospection.emails_envoyes_30j} emails envoyés, ${f.prospection.reponses_30j} réponses dont ${f.prospection.interesses_30j} intéressées (30 jours).`,
    texteMesure(f.audience),
  ].join("\n\n");
}

// ─── Contrôles du livrable ─────────────────────────────────────────────────

export interface DonneesAnalyse {
  verdicts: { canal: string; realise: string; verdict: "continuer" | "ajuster" | "arreter" | "tester_davantage"; raison: string }[];
  reallocations: { de: string; vers: string; montant_mensuel_eur: number; raison: string }[];
  tests: { hypothese: string; test: string; critere: string }[];
  apprentissages: string[];
  priorites: string[];
}

export function controlerAnalyse(l: Livrable, f: FaitsPerformance): string[] {
  const d = l.donnees as unknown as DonneesAnalyse;
  const p: string[] = [];
  const canaux = f.strategie.canaux.map((c) => c.canal);
  const budgetDe = new Map(f.strategie.canaux.map((c) => [c.canal, c.budget_mensuel_eur]));
  for (const c of canaux) if (!(d.verdicts ?? []).some((v) => v.canal === c)) p.push(`Aucun verdict pour le canal « ${c} » : donne un verdict pour chaque canal de la stratégie (nom exact).`);
  for (const v of d.verdicts ?? []) if (!canaux.includes(v.canal)) p.push(`Verdict sur « ${v.canal} », qui n'est pas un canal de la stratégie (canaux : ${canaux.join(" ; ")}).`);
  // Un chiffre ne vient que des faits calculés.
  // (les faits sont écrits « 156.08 », le livrable « 156,08 » : les deux écritures sont reconnues ;
  // seuls les verdicts sont vérifiés : « relancer sous 48 h » n'est pas un résultat)
  const faits = texteFaits(f);
  const connus = new Set([...chiffres(faits), ...chiffres(faits.replace(/(\d)\.(\d)/g, "$1,$2"))]);
  const texte = (d.verdicts ?? []).flatMap((v) => [v.realise, v.raison]).join(" ");
  const inconnus = [...new Set(chiffres(texte).filter((x) => !connus.has(x)))];
  if (inconnus.length) p.push(`Chiffre(s) absent(s) des faits calculés : ${inconnus.join(", ")}. N'utilise que les chiffres fournis.`);
  // Résultats simulés : dits comme tels.
  const regies = new Set(f.campagnes.filter((c) => c.simulation).map((c) => c.plateforme));
  for (const v of d.verdicts ?? []) {
    const c = f.strategie.canaux.find((x) => x.canal === v.canal);
    if (c && c.moyens.some((m) => regies.has(m)) && !/simul/i.test(`${v.realise} ${v.raison}`)) p.push(`Verdict « ${v.canal} » : ses résultats viennent du simulateur ; dis-le (ce n'est pas une preuve de marché).`);
  }
  for (const r of d.reallocations ?? []) {
    if (!budgetDe.has(r.de) || !budgetDe.has(r.vers)) p.push(`Réallocation ${r.de} → ${r.vers} : canaux inconnus (noms exacts : ${canaux.join(" ; ")}).`);
    else if (r.de === r.vers) p.push(`Réallocation de « ${r.de} » vers lui-même.`);
    else if (!(r.montant_mensuel_eur > 0) || r.montant_mensuel_eur > (budgetDe.get(r.de) ?? 0)) p.push(`Réallocation de ${r.montant_mensuel_eur} € depuis « ${r.de} », qui n'a que ${budgetDe.get(r.de)} € par mois.`);
  }
  if (!(d.apprentissages ?? []).length) p.push("Aucun apprentissage : dis ce que l'équipe doit retenir pour la suite.");
  return p;
}

// ─── Missions ──────────────────────────────────────────────────────────────

/** Lance une analyse si la dernière date de plus de MKT_ANALYSE_JOURS (30), ou tout de suite si `force`. */
export async function assurerAnalyse(sql: Sql, dep: string, acteur: { type: "directeur" | "utilisateur" | "systeme"; id?: string }, force = false): Promise<string | null> {
  const f = await faitsPerformance(sql, dep);
  if (!f) return null;
  const [actif] = await sql`select 1 from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'performance-analyst' and statut in ('planned', 'queued', 'running', 'waiting')`;
  if (actif) return null;
  if (!force) {
    const jours = Number(process.env.MKT_ANALYSE_JOURS ?? 30);
    const [r] = await sql`select (select max(cree_le) from mkt.analyses where departement_id = ${dep}) as derniere,
                                 (select decidee_le from mkt.strategies where id = ${f.strategie.id}) as validee`;
    const depuis = r.derniere ?? r.validee;
    if (depuis && Date.now() - new Date(depuis).getTime() < jours * 86_400_000) return null;
  }
  const v = await versionPubliee("performance-analyst", sql);
  if (!v) return null;
  const [n] = await sql`select count(*)::int + 1 as n from mkt.missions where departement_id = ${dep} and contexte->>'agent_slug' = 'performance-analyst'`;
  const brief = {
    objectif: "Confronter les objectifs de la stratégie validée au réalisé, rendre un verdict par canal et proposer les ajustements.",
    perimetre: `Stratégie v${f.strategie.version} ; période arrêtée au ${f.periode}.`,
    questions_cles: ["Quels canaux tiennent leur objectif, lesquels non, et pourquoi ?", "Faut-il déplacer du budget, et de combien ?", "Que tester ensuite, et que retenir ?"],
    criteres: ["un verdict par canal de la stratégie", "seuls les chiffres des faits calculés", "résultats simulés signalés", "réallocations dans les budgets existants"],
    contexte_entreprise: "",
    annexes: `<source url="faits:performance-${f.periode}">\n${texteFaits(f)}\n</source>`,
  };
  const [aff] = await sql`insert into mkt.affectations (departement_id, agent_version_id, objet, justification)
                          values (${dep}, ${v.id}, 'Analyse de performance', ${force ? "demandée par le propriétaire" : "analyse mensuelle"}) returning id`;
  return creerMission({
    departementId: dep, type: "agent", titre: `Analyse de performance (${f.periode})`, cle: `analyse-${f.periode}-${n.n}`, affectationId: aff.id,
    brief, criteres: brief.criteres, outils: v.outils,
    contexte: { agent_version_id: v.id, agent_slug: v.slug, agent_nom: v.nom, agent_version: v.version, sources_internes: [`faits:performance-${f.periode}`], faits: f },
    plafonds: { pas: v.plafonds.pas, jetons: v.plafonds.jetons, duree_s: v.plafonds.duree_s }, enFile: true, acteur,
  }, sql);
}

/** Livrable accepté : analyse enregistrée, apprentissages retenus, directeur prévenu. */
export async function enregistrerAnalyse(sql: Sql, m: { id: string; departement_id: string; contexte: Record<string, unknown> }, l: Livrable): Promise<void> {
  const f = m.contexte.faits as FaitsPerformance;
  const d = l.donnees as unknown as DonneesAnalyse;
  const [deja] = await sql`select 1 from mkt.analyses where mission_id = ${m.id}`;
  if (deja) return;
  const simulee = f.campagnes.some((c) => c.simulation);
  const [a] = await sql`insert into mkt.analyses (departement_id, mission_id, periode, faits, contenu, statut, strategie_id)
                        values (${m.departement_id}, ${m.id}, ${f.periode}, ${sql.json(f as never)}, ${sql.json({ resume: l.resume, ...d } as never)},
                                ${(d.reallocations ?? []).length ? "proposee" : "sans_reallocation"}, ${f.strategie.id}) returning id`;
  await sql`insert into mkt.apprentissages (departement_id, bilan, issu_de_simulation)
            values (${m.departement_id}, ${sql.json({ source: "analyse", analyse_id: a.id, ce_qui_a_fonctionne: (d.verdicts ?? []).filter((v) => v.verdict === "continuer").map((v) => `${v.canal} : ${v.raison}`),
              ce_qui_na_pas_fonctionne: (d.verdicts ?? []).filter((v) => v.verdict === "arreter").map((v) => `${v.canal} : ${v.raison}`), incertain: (d.verdicts ?? []).filter((v) => v.verdict === "tester_davantage").map((v) => `${v.canal} : ${v.raison}`),
              recommandations: [...(d.apprentissages ?? []), ...(d.priorites ?? [])] } as never)}, ${simulee})`;
  await journaliser(sql, { departementId: m.departement_id, acteurType: "directeur", acteurId: m.id, action: "analyse.enregistree", cibleType: "analyse", cibleId: a.id });
  await signaler(m.departement_id, "analyse_disponible", { analyse_id: a.id, reallocations: (d.reallocations ?? []).length }, sql);
}

/** Le propriétaire applique les réallocations : nouvelle version de la stratégie (budgets seuls), validée par ce geste. */
export async function appliquerReallocations(user: Pick<SessionUser, "id">, analyseId: string, sql: Sql = sysSql()): Promise<string> {
  const [a] = await sql`select * from mkt.analyses where id = ${analyseId}`;
  if (!a) throw new ErreurMetier("analyse introuvable");
  if (!(await peutGerer(user.id, a.departement_id, sql))) throw new ErreurDroit("droit insuffisant");
  if (a.statut !== "proposee") throw new ErreurMetier("réallocation déjà traitée");
  const [s] = await sql`select * from mkt.strategies where departement_id = ${a.departement_id} and statut = 'validee' order by version desc limit 1`;
  if (!s || s.id !== a.strategie_id) throw new ErreurMetier("la stratégie a changé depuis l'analyse : relancez une analyse");
  const d = s.contenu as DonneesStrategie & Record<string, unknown>;
  const budgets = new Map(d.canaux_retenus.map((c) => [c.canal, c.budget_mensuel_eur]));
  for (const r of (a.contenu as DonneesAnalyse).reallocations) {
    const de = budgets.get(r.de) ?? 0;
    if (r.montant_mensuel_eur > de) throw new ErreurMetier(`« ${r.de} » n'a plus ${r.montant_mensuel_eur} € à céder`);
    budgets.set(r.de, de - r.montant_mensuel_eur);
    budgets.set(r.vers, (budgets.get(r.vers) ?? 0) + r.montant_mensuel_eur);
  }
  const contenu = { ...d, canaux_retenus: d.canaux_retenus.map((c) => ({ ...c, budget_mensuel_eur: budgets.get(c.canal) ?? c.budget_mensuel_eur })),
    ajustement_de: { analyse_id: analyseId, version: s.version, reallocations: (a.contenu as DonneesAnalyse).reallocations } };
  let nouvelle = "";
  await sql.begin(async (tx) => {
    const [{ v }] = await tx`select coalesce(max(version), 0)::int + 1 as v from mkt.strategies where departement_id = ${a.departement_id}`;
    const [n] = await tx`insert into mkt.strategies (departement_id, version, contenu, calculs, budget_mensuel_cents)
                         values (${a.departement_id}, ${v}, ${tx.json(contenu as never)}, ${tx.json(s.calculs as never)}, ${s.budget_mensuel_cents}) returning id`;
    await tx`insert into mkt.approbations (departement_id, type, objet_type, objet_id, objet_version, titre, perimetre, montant_cents, demandee_par_type, justification)
             values (${a.departement_id}, 'strategie', 'strategie', ${n.id}, ${v}, ${`Ajustement des budgets (stratégie v${v})`},
                     ${tx.json({ reallocations: (a.contenu as DonneesAnalyse).reallocations } as never)}, ${s.budget_mensuel_cents}, 'directeur', 'réallocation proposée par l''analyse de performance')`;
    nouvelle = n.id;
  });
  await validerStrategie(user, nouvelle, sql);
  await sql`update mkt.analyses set statut = 'appliquee', decidee_par = ${user.id}, decidee_le = now() where id = ${analyseId}`;
  await journaliser(sql, { departementId: a.departement_id, acteurType: "utilisateur", acteurId: user.id, action: "analyse.reallocations_appliquees", cibleType: "analyse", cibleId: analyseId });
  return nouvelle;
}

export async function refuserReallocations(user: Pick<SessionUser, "id">, analyseId: string, sql: Sql = sysSql()): Promise<void> {
  const [a] = await sql`select departement_id, statut from mkt.analyses where id = ${analyseId}`;
  if (!a) throw new ErreurMetier("analyse introuvable");
  if (!(await peutGerer(user.id, a.departement_id, sql))) throw new ErreurDroit("droit insuffisant");
  if (a.statut !== "proposee") throw new ErreurMetier("réallocation déjà traitée");
  await sql`update mkt.analyses set statut = 'refusee', decidee_par = ${user.id}, decidee_le = now() where id = ${analyseId}`;
  await journaliser(sql, { departementId: a.departement_id, acteurType: "utilisateur", acteurId: user.id, action: "analyse.reallocations_refusees", cibleType: "analyse", cibleId: analyseId });
}

export async function demanderAnalyse(user: Pick<SessionUser, "id">, dep: string, sql: Sql = sysSql()): Promise<string | null> {
  if (!(await peutGerer(user.id, dep, sql))) throw new ErreurDroit("droit insuffisant");
  const id = await assurerAnalyse(sql, dep, { type: "utilisateur", id: user.id }, true);
  if (!id) throw new ErreurMetier("Une analyse est déjà en cours, ou aucune stratégie n'est validée.");
  return id;
}

/** Apprentissages retenus (bilans de campagne, analyses), à réinjecter dans les briefs. */
export async function texteApprentissages(sql: Sql, dep: string): Promise<string> {
  const rows = await sql`select bilan, issu_de_simulation, cree_le from mkt.apprentissages where departement_id = ${dep} order by cree_le desc limit 6`;
  if (!rows.length) return "";
  const lignes = rows.flatMap((r) => {
    const b = r.bilan as Record<string, string[]>;
    const tag = r.issu_de_simulation ? " (simulation)" : "";
    return [...(b.recommandations ?? []).slice(0, 3).map((x) => `- À retenir${tag} : ${x}`), ...(b.ce_qui_na_pas_fonctionne ?? []).slice(0, 2).map((x) => `- N'a pas fonctionné${tag} : ${x}`)];
  });
  return `APPRENTISSAGES DE L'ÉQUIPE (bilans et analyses précédents ; « simulation » = issu du simulateur, pas du marché)\n${lignes.slice(0, 14).join("\n")}`;
}
