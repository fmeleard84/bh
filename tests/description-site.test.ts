import { describe, expect, it } from "vitest";
import { ipInterne, siteExterne } from "../src/server/mkt/description-site";

describe("analyse du site de la marque : seules les adresses publiques sont lues", () => {
  it("reconnaît les adresses internes", () => {
    expect(["10.0.0.1", "127.0.0.1", "172.18.0.1", "192.168.1.10", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1"].map(ipInterne)).toEqual(Array(9).fill(true));
    expect(["8.8.8.8", "151.101.1.1", "2a00:1450:4007::200e"].map(ipInterne)).toEqual([false, false, false]);
  });
  it("refuse IP en clair, services internes, protocoles et ports exotiques", async () => {
    for (const x of ["http://127.0.0.1", "http://172.18.0.1:17138/v1", "languagetool:8010", "db", "file:///etc/passwd", "https://exemple.fr:8443", "http://user:mdp@exemple.fr", "intranet.local"]) {
      await expect(siteExterne(x), x).rejects.toThrow();
    }
  });
});
