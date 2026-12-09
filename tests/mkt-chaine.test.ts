import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { creerBaseTest, type BaseTest } from "./db";
import { creerDepartement } from "../src/server/mkt/departements";
import { synchroniserCatalogue } from "../src/server/mkt/catalogue";
import { chaineDeValeur } from "../src/server/mkt/chaine";
import { indesirableProbable, trierLeads } from "../src/server/mkt/leads";

describe("demandes du site : tri", () => {
  it("indésirables probables", () => {
    expect(indesirableProbable({ note: "READ THE NEWS AND EARN $50,000,000 PER MONTH https://telegra.ph/x" })).toBe(true);
    expect(indesirableProbable({ note: "Free AI API here: https://x.com" })).toBe(true);
    expect(indesirableProbable({ note: "Bonjour, nous sommes une mutuelle de 40 personnes, pouvez-vous nous rappeler ?", entreprise: "Mutuelle du Sud" })).toBe(false);
  });
});

describe("chaîne de valeur et tri en base", () => {
  let b: BaseTest;
  let dep = "", user = "";
  beforeAll(async () => {
    b = await creerBaseTest();
    await synchroniserCatalogue(b.sql);
    [{ id: user }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep = await creerDepartement({ id: user }, { societe: { code: "isoligne" } }, b.sql);
  });
  afterAll(async () => { await b?.fermer(); });

  it("trier : seules les demandes à qualifier changent, rien n'est supprimé", async () => {
    const ids = (await b.sql`insert into mkt.leads (departement_id, source, entreprise, email, qualification, simulation, etape)
      values (${dep}, 'site : demande', 'spam.com', 'a@spam.com', 'a_qualifier', false, 'nouveau'), (${dep}, 'site : demande', 'Vraie', 'b@vraie.fr', 'a_qualifier', false, 'nouveau')
      returning id`).map((x) => x.id as string);
    expect(await trierLeads({ id: user }, dep, [ids[0]], "non_qualifie", b.sql)).toBe(1);
    expect(await trierLeads({ id: user }, dep, ids, "qualifie", b.sql)).toBe(1); // la première est déjà triée
    const r = await b.sql`select email, qualification from mkt.leads where departement_id = ${dep} order by email`;
    expect(r.map((x) => x.qualification)).toEqual(["non_qualifie", "qualifie"]);
  });

  it("chaîne : le maillon qui bloque est désigné, canal par canal", async () => {
    const [s] = await b.sql`insert into mkt.strategies (departement_id, version, statut, contenu, calculs)
      values (${dep}, 1, 'validee', ${b.sql.json({ canaux_retenus: [
        { canal: "Rédaction / Inbound", moyens: ["redaction"], budget_mensuel_eur: 0, indicateur: "demandes", objectif_mensuel: 1 },
        { canal: "LinkedIn Ads", moyens: ["linkedin_ads"], budget_mensuel_eur: 600, indicateur: "démos", objectif_mensuel: 1 },
      ] } as never)}, ${b.sql.json({} as never)}) returning id`;
    const [cx] = await b.sql`insert into mkt.connexions (departement_id, fournisseur, mode, compte_externe, libelle) values (${dep}, 'redaction', 'simulation', 'media', 'Rédaction') returning id`;
    await b.sql`insert into mkt.commandes_editoriales (departement_id, connexion_id, cle, semaine, titre, angle, pourquoi, canal, formats, statut)
      values (${dep}, ${cx.id}, 'k1', 1, 'Sujet', 'angle', 'pourquoi', 'Rédaction / Inbound', '{article}', 'proposee')`;
    await b.sql`insert into mkt.campagnes (departement_id, nom, objectif, ciblage, creations, regles_arret, budget_quotidien_cents, duree_jours, statut, plateforme, simulation)
      values (${dep}, 'C', 'leads', '{}', '[]', '{}', 2000, 30, 'refusee', 'linkedin_ads', true)`;
    const c = (await chaineDeValeur(b.sql, dep, "isoligne"))!;
    expect(c.version).toBe(1);
    const [red, li] = c.canaux;
    expect(red.cellules.validation).toMatchObject({ etat: "a_vous", valeur: "1", detail: "1 sujet éditorial" });
    expect(red.blocage).toMatchObject({ maillon: "validation", texte: "1 sujet éditorial attend votre validation : rien ne part avant." });
    expect(li.cellules.validation.etat).toBe("bloque");
    expect(li.blocage?.texte).toMatch(/refusée/);
    expect(s.id).toBeTruthy();
  });
});
