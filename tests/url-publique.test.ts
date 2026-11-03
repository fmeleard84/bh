import { describe, expect, it } from "vitest";
import { urlPublique } from "../src/server/url-publique";

describe("adresse publique derrière le proxy", () => {
  it("redirige vers l'hôte du navigateur, jamais vers l'adresse interne du conteneur", () => {
    const req = new Request("http://0.0.0.0:3300/api/mkt/linkedin/retour?code=x", { headers: { host: "bh.vaya.rip", "x-forwarded-proto": "https", "x-forwarded-host": "bh.vaya.rip" } });
    expect(urlPublique("/s/isoligne/campagnes?regie=choisir", req).href).toBe("https://bh.vaya.rip/s/isoligne/campagnes?regie=choisir");
    expect(urlPublique("/login", new Request("http://0.0.0.0:3300/x", { headers: { host: "bh.vaya.rip" } })).href).toBe("http://bh.vaya.rip/login");
    expect(urlPublique("/", new Request("http://localhost:3301/x")).href).toBe("http://localhost:3301/");
  });
});
