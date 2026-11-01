import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { brancherUmami, clientUmami, texteMesure } from "../src/server/mkt/umami";

// Faux Umami : mêmes routes que l'API de partage (lien → jeton, puis statistiques avec le jeton).
let srv: Server;
const vus: string[] = [];
beforeAll(async () => {
  srv = createServer((req, res) => {
    vus.push(`${req.url?.split("?")[0]} ${req.headers["x-umami-share-token"] ?? ""}`);
    const j = (o: unknown, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/api/share/partage-iso") return j({ websiteId: "w1", token: "jeton-lecture" });
    if (req.headers["x-umami-share-token"] !== "jeton-lecture") return j({ error: "Unauthorized" }, 401);
    if (req.url?.startsWith("/api/websites/w1/stats")) return j({ pageviews: { value: 120 }, visitors: { value: 40 }, visits: { value: 50 }, bounces: { value: 20 } });
    if (req.url?.includes("type=url")) return j([{ x: "/", y: 70 }, { x: "/blog/2026-09-19-barometre-vins", y: 30 }]);
    if (req.url?.includes("type=referrer")) return j([{ x: "", y: 30 }, { x: "linkedin.com", y: 12 }]);
    j({}, 404);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const a = srv.address() as { port: number };
  process.env.UMAMI_URL = `http://127.0.0.1:${a.port}`;
  process.env.UMAMI_PARTAGES = "isoligne.com=partage-iso";
  brancherUmami(null);
});
afterAll(() => srv?.close());

describe("mesure d'audience (Umami, lecture par lien de partage)", () => {
  it("lit statistiques, pages et sources avec le jeton du lien, et rien d'autre", async () => {
    const m = await clientUmami().mesurer("isoligne.com", 30);
    expect(m).toMatchObject({ domaine: "isoligne.com", pages_vues: 120, visiteurs: 40, visites: 50, rebond_pct: 40 });
    expect(m!.pages[1]).toEqual({ url: "/blog/2026-09-19-barometre-vins", vues: 30 });
    expect(m!.sources[0]).toEqual({ source: "accès direct", visites: 30 });
    expect(vus.filter((v) => v.startsWith("/api/websites")).every((v) => v.endsWith("jeton-lecture"))).toBe(true);
    expect(texteMesure(m)).toMatch(/120 pages vues, 40 visiteurs, 50 visites, 40 % de rebond/);
  });
  it("sans lien pour le domaine : non connectée, aucun chiffre inventé", async () => {
    expect(await clientUmami().mesurer("velosiq.com", 30)).toBeNull();
    expect(texteMesure(null, "velosiq.com")).toMatch(/non connectée.*n'en invente pas/);
  });
});
