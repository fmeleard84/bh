import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, echoue, type BaseTest } from "./db";
import { arretEffectif, arretGlobal, creerDepartement, ErreurDroit, ErreurMetier, reprendre, suspendre } from "../src/server/mkt/departements";

/**
 * Lot L1 — isolation des départements, prouvée sur une vraie base.
 * Lancer avec TEST_ADMIN_URL=postgres://bh:<mdp>@127.0.0.1:5490/postgres npm test
 */
describe.skipIf(!ADMIN_URL)("mkt : isolation des départements", () => {
  let b: BaseTest;
  const u = { admin: "", alice: "", bob: "" };
  const dep = { a: "", b: "", c: "" };

  beforeAll(async () => {
    b = await creerBaseTest();
    const sql = b.sql;
    for (const [k, sa] of [["admin", true], ["alice", false], ["bob", false]] as const) {
      const [r] = await sql`insert into hub.utilisateurs (email, nom, super_admin) values (${`${k}@test.local`}, ${k}, ${sa}) returning id`;
      u[k] = r.id;
    }
    // Alice est responsable d'une cible de Tonton Gégé, Bob d'une cible de Velosiq.
    for (const [code, soc, qui] of [["cible_a", "ttgg", u.alice], ["cible_b", "velosiq", u.bob]] as const) {
      await sql`insert into hub.lignes (code, marque, nom, societe_expeditrice, societe_code) values (${code}, ${soc}, ${code}, ${soc}, ${soc})`;
      await sql`insert into hub.acces_lignes (utilisateur_id, ligne_code, role) values (${qui}, ${code}, 'responsable')`;
    }
    dep.a = await creerDepartement({ id: u.alice }, { societe: { code: "ttgg" }, description: "Domaines viticoles" }, sql);
    dep.b = await creerDepartement({ id: u.bob }, { societe: { code: "velosiq" }, secteur: "Logiciel douane" }, sql);
    dep.c = await creerDepartement({ id: u.admin }, { societe: { nom: "Maison Alba", site: "alba.fr" }, accent: "#7c3aed" }, sql);
  }, 120_000);

  afterAll(async () => { await b?.fermer(); });

  it("la création pose directeur, propriétaire, profil v1 et trace d'audit", async () => {
    const [d] = await b.sql`select d.statut, dir.etat, p.version, m.role,
                              (select count(*)::int from mkt.audit where departement_id = d.id and action = 'departement.cree') as traces
                            from mkt.departements d join mkt.directeurs dir on dir.departement_id = d.id
                            join mkt.profils p on p.departement_id = d.id join mkt.membres m on m.departement_id = d.id
                            where d.id = ${dep.a}`;
    expect(d).toMatchObject({ statut: "discovery", etat: "actif", version: 1, role: "proprietaire", traces: 1 });
    const [s] = await b.sql`select s.code, s.nom from hub.societes s join mkt.departements d on d.societe_code = s.code where d.id = ${dep.c}`;
    expect(s).toEqual({ code: "maison_alba", nom: "Maison Alba" });
  });

  it("droits de création : pas de société étrangère, pas de nouvelle société sans être admin, pas de doublon", async () => {
    await expect(creerDepartement({ id: u.bob }, { societe: { code: "isoligne" } }, b.sql)).rejects.toBeInstanceOf(ErreurDroit);
    await expect(creerDepartement({ id: u.bob }, { societe: { nom: "Bob SAS" } }, b.sql)).rejects.toBeInstanceOf(ErreurDroit);
    await expect(creerDepartement({ id: u.alice }, { societe: { code: "ttgg" } }, b.sql)).rejects.toBeInstanceOf(ErreurMetier);
    await expect(creerDepartement({ id: u.admin }, { societe: { code: "isoligne" }, accent: "rouge" }, b.sql)).rejects.toBeInstanceOf(ErreurMetier);
  });

  const TABLES = ["departements", "membres", "directeurs", "profils", "audit"] as const;
  const col = (t: string) => (t === "departements" ? "id" : "departement_id");

  it("bh_app : chacun ne voit que ses départements, l'administrateur voit tout", async () => {
    for (const t of TABLES) {
      const voit = async (qui: string) =>
        new Set((await b.commeApp(qui, (tx) => tx`select ${tx(col(t))} as d from ${tx("mkt")}.${tx(t)}`)).map((r) => r.d));
      expect([...(await voit(u.alice))], t).toEqual([dep.a]);
      expect([...(await voit(u.bob))], t).toEqual([dep.b]);
      expect((await voit(u.admin)).size, t).toBe(3);
    }
  });

  it("bh_app : aucune écriture directe", async () => {
    await echoue(b.commeApp(u.alice, (tx) => tx`update mkt.departements set secteur = 'x' where id = ${dep.a}`), /permission denied/);
    await echoue(b.commeApp(u.alice, (tx) => tx`insert into mkt.membres (departement_id, utilisateur_id, role) values (${dep.b}, ${u.alice}, 'lecteur')`), /permission denied/);
    await echoue(b.commeApp(u.admin, (tx) => tx`insert into mkt.audit (departement_id, acteur_type, action) values (${dep.a}, 'systeme', 'x')`), /permission denied/);
  });

  it("bh_agent : ne voit que le département de sa transaction, même en visant un identifiant étranger", async () => {
    for (const t of TABLES) {
      const lignes = await b.commeAgent(dep.a, (tx) => tx`select ${tx(col(t))} as d from ${tx("mkt")}.${tx(t)}`);
      expect(new Set(lignes.map((r) => r.d)), t).toEqual(new Set([dep.a]));
      const cible = await b.commeAgent(dep.a, (tx) => tx`select 1 from ${tx("mkt")}.${tx(t)} where ${tx(col(t))} = ${dep.b}`);
      expect(cible.length, t).toBe(0);
    }
    const sansDep = await b.commeAgent(null, (tx) => tx`select id from mkt.departements`);
    expect(sansDep.length).toBe(0);
  });

  it("bh_agent : aucune écriture hors de son département", async () => {
    await echoue(b.commeAgent(dep.a, (tx) => tx`insert into mkt.profils (departement_id, version, cree_par_type) values (${dep.b}, 2, 'agent')`), /row-level security/);
    await echoue(b.commeAgent(dep.a, (tx) => tx`insert into mkt.audit (departement_id, acteur_type, action) values (${dep.b}, 'agent', 'x')`), /row-level security/);
    const maj = await b.commeAgent(dep.a, (tx) => tx`update mkt.directeurs set etat = 'en_pause' where departement_id = ${dep.b} returning 1`);
    expect(maj.length).toBe(0);
    // Dans son département, il écrit.
    const ok = await b.commeAgent(dep.a, (tx) => tx`insert into mkt.profils (departement_id, version, cree_par_type) values (${dep.a}, 2, 'agent') returning version`);
    expect(ok[0].version).toBe(2);
  });

  it("bh_agent : aucun accès aux tables de prospection ni aux départements en écriture", async () => {
    await echoue(b.commeAgent(dep.a, (tx) => tx`select 1 from hub.contacts limit 1`), /permission denied/);
    await echoue(b.commeAgent(dep.a, (tx) => tx`update mkt.departements set suspendu = false where id = ${dep.a}`), /permission denied/);
  });

  it("le journal d'audit est append-only, même pour le propriétaire du schéma", async () => {
    await echoue(b.sql`update mkt.audit set action = 'x'`, /append-only/);
    await echoue(b.sql`delete from mkt.audit`, /append-only/);
    await echoue(b.sql`truncate mkt.audit`, /append-only/);
  });

  it("un profil validé est figé", async () => {
    await b.sql`update mkt.profils set valide_le = now(), valide_par = ${u.bob} where departement_id = ${dep.b} and version = 1`;
    await echoue(b.sql`update mkt.profils set description = 'autre' where departement_id = ${dep.b} and version = 1`, /nouvelle version/);
  });

  it("suspension et arrêt d'urgence", async () => {
    await expect(suspendre({ id: u.bob }, dep.a, "test", b.sql)).rejects.toBeInstanceOf(ErreurDroit);
    expect(await arretEffectif(dep.a, b.sql)).toBe(false);
    await suspendre({ id: u.alice }, dep.a, "revue du budget", b.sql);
    expect(await arretEffectif(dep.a, b.sql)).toBe(true);
    expect(await arretEffectif(dep.b, b.sql)).toBe(false);
    await reprendre({ id: u.alice }, dep.a, b.sql);
    expect(await arretEffectif(dep.a, b.sql)).toBe(false);

    await expect(arretGlobal({ id: u.alice }, true, b.sql)).rejects.toBeInstanceOf(ErreurDroit);
    await arretGlobal({ id: u.admin }, true, b.sql);
    expect(await arretEffectif(dep.b, b.sql)).toBe(true);
    await arretGlobal({ id: u.admin }, false, b.sql);
    expect(await arretEffectif(dep.b, b.sql)).toBe(false);
    const traces = await b.sql`select action from mkt.audit where action like 'arret_global%' or action like 'departement.s%' or action = 'departement.repris' order by id`;
    expect(traces.map((t) => t.action)).toEqual(["departement.suspendu", "departement.repris", "arret_global.active", "arret_global.leve"]);
  });
});
