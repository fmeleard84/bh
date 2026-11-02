import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, echoue, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { brancherReveil } from "../src/server/mkt/orchestrateur";
import { appliquerPlafonds, approuverCampagne, brancherConnexionCampagnes, proposerCampagnes } from "../src/server/mkt/campagnes";
import { depenseMois, engageMois, horsPlafond, plafonds, reglerPlafond } from "../src/server/mkt/plafonds-pub";
import "../src/server/mkt/executeurs";

describe.skipIf(!ADMIN_URL)("mkt : plafonds publicitaires de la société", () => {
  let b: BaseTest;
  let admin = "", autre = "", dep = "";
  const mois = new Date().toISOString().slice(0, 7);
  const plan = (nom: string, quotidien: number) => ({
    nom, objectif: "test", ciblage: { sujets: ["visibilité dans ChatGPT"], zones: ["France"] }, budget_quotidien_eur: quotidien, duree_jours: 5,
    creations: [{ titre: "Ce que ChatGPT dit de vous", texte: "Vérifiez-le.", url_finale: "https://isoligne.com/audit" }],
    cible_qualification: { secteurs: ["Logiciels et SaaS"], tailles: [], fonctions: [] }, regles_arret: { cout_par_lead_max_eur: 100, depense_max_eur: 900, ctr_min_pct: 0 },
  });
  const proposer = async (nom: string, quotidien: number, plafond = 0) => {
    const [m] = await b.sql`insert into mkt.missions (departement_id, type, titre, cree_par_type) values (${dep}, 'agent', 'plan', 'systeme') returning id, departement_id`;
    await proposerCampagnes(b.sql, m as never, { resume: "", affirmations: [], sections: [], limites: [], questions_ouvertes: [], recommandations: [],
      donnees: { campagnes: [plan(nom, quotidien)], plafond_compte_mensuel_eur: plafond } } as never, "chatgpt_ads");
    return (await b.sql`select id, simulation from mkt.campagnes where nom = ${nom}`)[0];
  };

  beforeAll(async () => {
    brancherReveil(async () => {});
    b = await creerBaseTest();
    brancherConnexionCampagnes(() => b.sql);
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    [{ id: autre }] = await b.sql`insert into hub.utilisateurs (email, nom) values ('autre@test.local', 'autre') returning id`;
    dep = await creerDepartement({ id: admin }, { societe: { code: "isoligne" } }, b.sql);
    await b.sql`update mkt.departements set statut = 'actif' where id = ${dep}`;
    await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, budget_mensuel_cents)
                values (${dep}, 1, 'validee', ${b.sql.json({ resume: "r", canaux_retenus: [{ canal: "ChatGPT Ads", moyens: ["chatgpt_ads"], budget_mensuel_eur: 1000 }] } as never)}, 100000)`;
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois) values (${dep}, 'ChatGPT Ads', 'allocation', 100000, '*******')`;
    // Compte réel branché (sans clé : aucun appel à la régie dans ces essais).
    await b.sql`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle, statut) values (${dep}, 'chatgpt_ads', 'live', 'adacct_1', 'Isoligne (ChatGPT Ads)', 'active')`;
  }, 120_000);
  afterAll(async () => { await b?.fermer(); });

  it("le propriétaire fixe maximum et courant ; un autre utilisateur ne peut pas", async () => {
    expect(await reglerPlafond(b.sql, dep, "toutes", { maximumEur: 500, courantEur: null }, { type: "utilisateur", id: admin })).toMatch(/500 € par mois/);
    await reglerPlafond(b.sql, dep, "chatgpt_ads", { maximumEur: 300, courantEur: 150 }, { type: "utilisateur", id: admin });
    await echoue(reglerPlafond(b.sql, dep, "google_ads", { maximumEur: 100, courantEur: null }, { type: "utilisateur", id: autre }), /droit insuffisant/);
    const p = Object.fromEntries((await plafonds(b.sql, dep)).map((x) => [x.regie, [x.maximum_cents, x.courant_cents]]));
    expect(p).toEqual({ toutes: [50000, 50000], chatgpt_ads: [30000, 15000] });
    // Courant demandé au-dessus du maximum : ramené au maximum.
    await reglerPlafond(b.sql, dep, "google_ads", { maximumEur: 100, courantEur: 400 }, { type: "utilisateur", id: admin });
    expect((await plafonds(b.sql, dep)).find((x) => x.regie === "google_ads")!.courant_cents).toBe(10000);
    await reglerPlafond(b.sql, dep, "google_ads", { maximumEur: 0, courantEur: null }, { type: "utilisateur", id: admin }); // 0 : supprimé
    expect((await plafonds(b.sql, dep)).some((x) => x.regie === "google_ads")).toBe(false);
  });

  it("le directeur ajuste sous le maximum, jamais au-delà ; il ne crée pas de plafond ; le propriétaire est prévenu", async () => {
    await reglerPlafond(b.sql, dep, "chatgpt_ads", { courantEur: 250, motif: "la régie convertit bien" }, { type: "directeur", id: "tour-1" });
    expect((await plafonds(b.sql, dep)).find((x) => x.regie === "chatgpt_ads")).toMatchObject({ courant_cents: 25000, regle_par_type: "directeur", motif: "la régie convertit bien" });
    await echoue(reglerPlafond(b.sql, dep, "chatgpt_ads", { courantEur: 350 }, { type: "directeur", id: "tour-2" }), /dépasse le maximum fixé par le propriétaire \(300 €\)/);
    await echoue(reglerPlafond(b.sql, dep, "linkedin_ads", { courantEur: 50 }, { type: "directeur", id: "tour-3" }), /seul lui peut en créer un/);
    const [msg] = await b.sql`select contenu from mkt.messages where departement_id = ${dep} and auteur = 'systeme' order by cree_le desc limit 1`;
    expect(msg.contenu).toMatch(/J'ai réglé le plafond publicitaire ChatGPT Ads à 250 € par mois \(il était de 150 € ; votre maximum reste 300 €\)/);
  });

  it("l'expert de campagne règle le plafond de sa régie avec son plan (sous le maximum)", async () => {
    const c = await proposer("Plan expert", 10, 120);
    expect(c.simulation).toBe(false);
    expect((await plafonds(b.sql, dep)).find((x) => x.regie === "chatgpt_ads")).toMatchObject({ courant_cents: 12000, regle_par_type: "agent" });
  });

  it("approbation refusée au-delà du plafond ; pause des campagnes réelles quand la dépense du mois l'atteint", async () => {
    // Une campagne réelle déjà active : 100 € réservés, 110 € consommés ce mois-ci.
    const [act] = await b.sql`insert into mkt.campagnes (departement_id, plateforme, nom, objectif, ciblage, creations, regles_arret, budget_quotidien_cents, duree_jours, simulation, statut)
                              values (${dep}, 'chatgpt_ads', 'Active', 'o', '{}', '[]', '{}', 2000, 5, false, 'active') returning id`;
    for (const [type, ref, m] of [["reservation", `campagne:${act.id}`, 10000], ["consommation", `campagne:${act.id}:j1:1`, 11000], ["liberation", `campagne:${act.id}:j1:1`, 11000]] as const) {
      await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois, simulation, reference) values (${dep}, 'ChatGPT Ads', ${type}, ${m}, ${mois}, false, ${ref})`;
    }
    expect(await depenseMois(b.sql, dep, "chatgpt_ads")).toBe(11000);
    expect(await engageMois(b.sql, dep, "chatgpt_ads")).toBe(10000);
    expect(await horsPlafond(b.sql, dep, "chatgpt_ads", 1000)).toBeNull();
    const c = (await b.sql`select id from mkt.campagnes where nom = 'Plan expert'`)[0];
    await echoue(approuverCampagne({ id: admin }, c.id, b.sql, { nonPolitique: true }), /plafond publicitaire ChatGPT Ads du mois : 100 € déjà engagés \+ 50 € > 120 €/);
    expect((await b.sql`select statut from mkt.campagnes where id = ${c.id}`)[0].statut).toBe("proposee");

    await appliquerPlafonds(b.sql);
    expect((await b.sql`select statut from mkt.campagnes where id = ${act.id}`)[0].statut).toBe("active"); // 110 € < 120 €
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois, simulation, reference) values (${dep}, 'ChatGPT Ads', 'consommation', 1500, ${mois}, false, ${`campagne:${act.id}:j2:1`})`;
    await appliquerPlafonds(b.sql);
    const [x] = await b.sql`select statut, motif_statut from mkt.campagnes where id = ${act.id}`;
    expect(x.statut).toBe("en_pause");
    expect(x.motif_statut).toMatch(/plafond publicitaire ChatGPT Ads du mois atteint \(125 € dépensés, plafond 120 €\)/);
  });

  it("la simulation ne compte jamais dans les plafonds", async () => {
    await b.sql`insert into mkt.budget_mouvements (departement_id, canal, type, montant_cents, mois, simulation, reference) values (${dep}, 'ChatGPT Ads', 'consommation', 99999, ${mois}, true, 'campagne:00000000-0000-0000-0000-000000000000:j1')`;
    expect(await depenseMois(b.sql, dep, "toutes")).toBe(12500);
  });
});
