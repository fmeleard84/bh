import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ADMIN_URL, creerBaseTest, echoue, type BaseTest } from "./db";
import { arretGlobal, creerDepartement, reprendre, suspendre } from "../src/server/mkt/departements";
import {
  contexte, creerMission, enregistrerExecuteur, ErreurBloquante, ErreurDefinitive, ErreurTransitoire, executer,
  brancherReveil, ouvrirRun, prendre, reconcilier, traiter, transition, type Contexte,
} from "../src/server/mkt/orchestrateur";

/**
 * Lot L2 — moteur de missions : durabilité prouvée sur une vraie base.
 * Lancer avec npm run test:db.
 */
describe.skipIf(!ADMIN_URL)("mkt : moteur de missions durable", () => {
  let b: BaseTest;
  let admin = "";
  const dep = { a: "", b: "" };
  const sys = { type: "systeme" as const, id: "test" };

  // Exécuteur de test : trois étapes comptées, pour vérifier qu'aucune n'est rejouée.
  const appels: Record<string, number> = {};
  const compter = (k: string) => { appels[k] = (appels[k] ?? 0) + 1; };
  const troisEtapes = async (ctx: Contexte) => {
    const a = await ctx.etape("e1", { type: "calcul", nom: "un" }, async () => { compter(`${ctx.mission.id}:e1`); return { sortie: 1 }; });
    const c = await ctx.etape("e2", { type: "outil", nom: "deux" }, async () => { compter(`${ctx.mission.id}:e2`); return { sortie: a + 1, jetons: 100 }; });
    const d = await ctx.etape("e3", { type: "modele", nom: "trois" }, async () => { compter(`${ctx.mission.id}:e3`); return { sortie: c + 1, jetons: 100 }; });
    return { statut: "succeeded" as const, resultat: { total: d } };
  };

  beforeAll(async () => {
    brancherReveil(async () => {});
    b = await creerBaseTest();
    [{ id: admin }] = await b.sql`insert into hub.utilisateurs (email, nom, super_admin) values ('admin@test.local', 'admin', true) returning id`;
    dep.a = await creerDepartement({ id: admin }, { societe: { code: "ttgg" } }, b.sql);
    dep.b = await creerDepartement({ id: admin }, { societe: { code: "velosiq" } }, b.sql);
    enregistrerExecuteur("trois_etapes", troisEtapes);
  }, 120_000);
  afterAll(async () => { await b?.fermer(); });
  beforeEach(async () => {
    // Chaque test part d'une file vide.
    await b.sql`update mkt.missions set statut = 'cancelled' where statut not in ('succeeded', 'failed', 'cancelled', 'expired', 'rejected')`;
  });

  const nouvelle = (o: Partial<Parameters<typeof creerMission>[0]> = {}) =>
    creerMission({ departementId: dep.a, type: "trois_etapes", titre: "test", enFile: true, acteur: sys, ...o }, b.sql);
  const statut = async (id: string) => (await b.sql`select statut from mkt.missions where id = ${id}`)[0].statut as string;

  it("refuse les transitions illégales et historise les autres", async () => {
    const id = await nouvelle({ enFile: false });
    await echoue(transition(b.sql, id, "succeeded", sys), /transition interdite : planned → succeeded/);
    await transition(b.sql, id, "queued", sys, "ok");
    const t = await b.sql`select de, vers from mkt.mission_transitions where mission_id = ${id} order by id`;
    expect(t.map((x) => `${x.de}>${x.vers}`)).toEqual(["draft>planned", "planned>queued"]);
  });

  it("création idempotente par clé", async () => {
    const x = await nouvelle({ cle: "audit-initial" });
    const y = await nouvelle({ cle: "audit-initial" });
    expect(y).toBe(x);
  });

  it("exécute une mission de bout en bout et enregistre chaque étape", async () => {
    const id = await nouvelle();
    expect(await traiter("w1", b.sql)).toBe("succeeded");
    const [m] = await b.sql`select statut, resultat, consommation, essais from mkt.missions where id = ${id}`;
    expect(m).toMatchObject({ statut: "succeeded", resultat: { total: 3 }, consommation: { pas: 3, jetons: 200 }, essais: 1 });
    const e = await b.sql`select cle, statut from mkt.run_etapes where mission_id = ${id} order by rang`;
    expect(e.map((x) => x.cle)).toEqual(["e1", "e2", "e3"]);
  });

  it("worker tué en cours de mission : reprise par un autre sans rejouer les étapes faites", async () => {
    const id = await nouvelle();
    // Le worker « mort » prend la mission, fait deux étapes, puis disparaît sans rien conclure.
    const m = (await prendre("mort", b.sql))!;
    const ctx = contexte(m, await ouvrirRun(m, "mort", b.sql), "mort", b.sql);
    await ctx.etape("e1", { type: "calcul", nom: "un" }, async () => { compter(`${id}:e1`); return { sortie: 1 }; });
    await ctx.etape("e2", { type: "outil", nom: "deux" }, async () => { compter(`${id}:e2`); return { sortie: 2 }; });
    // Tant que le bail court, personne d'autre ne la prend.
    expect(await prendre("vivant", b.sql)).toBeNull();
    // Le bail expire ; le réconciliateur la rend à la file.
    await b.sql`update mkt.missions set lease_jusqu_a = now() - interval '1 second' where id = ${id}`;
    expect((await reconcilier(b.sql)).baux_expires).toBe(1);
    expect(await statut(id)).toBe("queued");
    expect(await traiter("vivant", b.sql)).toBe("succeeded");
    expect([appels[`${id}:e1`], appels[`${id}:e2`], appels[`${id}:e3`]]).toEqual([1, 1, 1]);
    const runs = await b.sql`select worker, statut, erreur_code from mkt.runs where mission_id = ${id} order by debut_le`;
    expect(runs.map((r) => `${r.worker}:${r.statut}`)).toEqual(["mort:interrompu", "vivant:termine"]);
    // Le worker mort, s'il revient, ne peut plus rien écrire.
    await echoue(ctx.etape("e9", { type: "calcul", nom: "tardif" }, async () => ({ sortie: 0 })), /bail/);
  });

  it("file perdue (Redis vidé) : la base suffit, le réconciliateur réémet les réveils", async () => {
    const id = await nouvelle();
    const bilan = await reconcilier(b.sql);
    expect(bilan.a_reveiller).toBeGreaterThanOrEqual(1);
    expect(await traiter("w", b.sql, id)).toBe("succeeded");
  });

  it("deux workers ne prennent jamais la même mission", async () => {
    await nouvelle();
    const [x, y] = await Promise.all([prendre("w1", b.sql), prendre("w2", b.sql)]);
    expect([x, y].filter(Boolean).length).toBe(1);
  });

  it("dépendances : la suite attend la réussite de ce dont elle dépend ; un échec bloque la suite", async () => {
    const a = await nouvelle({ titre: "marché" });
    const s = await nouvelle({ titre: "stratégie", dependDe: [a] });
    const premiere = (await prendre("w", b.sql))!;
    expect(premiere.id).toBe(a);
    expect(await prendre("w", b.sql)).toBeNull();
    await executer(premiere, "w", b.sql);
    expect(await traiter("w", b.sql)).toBe("succeeded");
    expect(await statut(s)).toBe("succeeded");

    enregistrerExecuteur("casse", async () => { throw new ErreurDefinitive("schéma de sortie invalide"); });
    const c = await nouvelle({ type: "casse", titre: "audit cassé" });
    const d = await nouvelle({ titre: "suite", dependDe: [c] });
    expect(await traiter("w", b.sql)).toBe("failed");
    await reconcilier(b.sql);
    const [m] = await b.sql`select statut, motif_statut from mkt.missions where id = ${d}`;
    expect(m.statut).toBe("blocked");
    expect(m.motif_statut).toMatch(/audit cassé/);
  });

  it("erreur transitoire : nouvel essai différé, puis échec quand les essais sont épuisés", async () => {
    enregistrerExecuteur("instable", async () => { throw new ErreurTransitoire("429 trop de requêtes"); });
    const id = await nouvelle({ type: "instable", essaisMax: 2 });
    expect(await traiter("w", b.sql)).toBe("queued");
    const [m] = await b.sql`select essais, prochain_essai_le > now() as differe from mkt.missions where id = ${id}`;
    expect(m).toMatchObject({ essais: 1, differe: true });
    expect(await prendre("w", b.sql)).toBeNull();
    await b.sql`update mkt.missions set prochain_essai_le = now() where id = ${id}`;
    expect(await traiter("w", b.sql)).toBe("failed");
    expect(await statut(id)).toBe("failed");
  });

  it("plafond dépassé ou prérequis absent : mission bloquée avec son motif", async () => {
    const id = await nouvelle({ plafonds: { jetons: 150 } });
    expect(await traiter("w", b.sql)).toBe("blocked");
    expect((await b.sql`select motif_statut from mkt.missions where id = ${id}`)[0].motif_statut).toMatch(/150 jetons/);
    enregistrerExecuteur("sans_acces", async () => { throw new ErreurBloquante("requires_platform_access : aucune connexion LinkedIn", "acces"); });
    const x = await nouvelle({ type: "sans_acces" });
    expect(await traiter("w", b.sql)).toBe("blocked");
    expect((await b.sql`select erreur_code from mkt.runs where mission_id = ${x}`)[0].erreur_code).toBe("acces");
  });

  it("suspension et arrêt d'urgence : rien n'est pris, une mission en cours se met en pause, puis reprend", async () => {
    const id = await nouvelle();
    await suspendre({ id: admin }, dep.a, "test", b.sql);
    expect(await prendre("w", b.sql)).toBeNull();
    await reprendre({ id: admin }, dep.a, b.sql);
    const m = (await prendre("w", b.sql))!;
    await arretGlobal({ id: admin }, true, b.sql);
    expect(await executer(m, "w", b.sql)).toBe("paused");
    expect(await statut(id)).toBe("paused");
    await reconcilier(b.sql);
    expect(await statut(id)).toBe("paused");
    await arretGlobal({ id: admin }, false, b.sql);
    await reconcilier(b.sql);
    expect(await statut(id)).toBe("queued");
    expect(await traiter("w", b.sql)).toBe("succeeded");
  });

  it("attente d'une échéance : réveillée par le réconciliateur une fois passée", async () => {
    let tour = 0;
    enregistrerExecuteur("relance", async () => (tour++ === 0
      ? { statut: "waiting", attend: { type: "echeance", le: new Date(Date.now() - 1000).toISOString() }, motif: "contrôle demain" }
      : { statut: "succeeded" }));
    const id = await nouvelle({ type: "relance" });
    expect(await traiter("w", b.sql)).toBe("waiting");
    expect((await reconcilier(b.sql)).reveillees).toBe(1);
    expect(await traiter("w", b.sql, id)).toBe("succeeded");
  });

  it("concurrence respectée même quand plusieurs workers prennent en même temps", async () => {
    await b.sql`update mkt.reglages set valeur = '1' where cle = 'concurrence_departement'`;
    // La course est courte : on la rejoue souvent, avec des connexions séparées.
    const postgres = (await import("postgres")).default;
    const url = (b.sql as unknown as { options: { host: string[]; port: number[]; user: string; pass: string; database: string } }).options;
    const conns = [1, 2, 3, 4, 5, 6].map(() => postgres({ host: url.host[0], port: url.port[0], user: url.user, pass: url.pass, database: url.database, max: 1, onnotice: () => {} }));
    try {
      for (let tour = 0; tour < 25; tour++) {
        await b.sql`update mkt.missions set statut = 'cancelled' where statut in ('queued', 'running')`;
        for (let i = 0; i < 6; i++) await nouvelle();
        const pris = (await Promise.all(conns.map((c, i) => prendre(`w${i}`, c)))).filter(Boolean);
        expect(pris.length, `tour ${tour}`).toBe(1);
      }
    } finally {
      await Promise.all(conns.map((c) => c.end()));
      await b.sql`update mkt.reglages set valeur = '2' where cle = 'concurrence_departement'`;
    }
  });

  it("concurrence par département bornée", async () => {
    await b.sql`update mkt.reglages set valeur = '1' where cle = 'concurrence_departement'`;
    await nouvelle(); await nouvelle();
    const x = await nouvelle({ departementId: dep.b });
    expect(await prendre("w1", b.sql)).not.toBeNull();
    const y = await prendre("w2", b.sql);
    expect(y?.id).toBe(x);
    expect(await prendre("w3", b.sql)).toBeNull();
    await b.sql`update mkt.reglages set valeur = '2' where cle = 'concurrence_departement'`;
  });

  it("isolation : un agent ne voit que les missions de son département et ne peut pas changer leur statut", async () => {
    const x = await nouvelle({ departementId: dep.b, titre: "secret B" });
    const vues = await b.commeAgent(dep.a, (tx) => tx`select id from mkt.missions where id = ${x}`);
    expect(vues.length).toBe(0);
    await echoue(b.commeAgent(dep.b, (tx) => tx`select mkt.transition(${x}, 'cancelled', 'agent', null)`), /permission denied/);
    await echoue(b.commeAgent(dep.b, (tx) => tx`update mkt.missions set statut = 'succeeded' where id = ${x}`), /permission denied/);
  });
});
