import { lienSuivi } from "./connexions-regies";

/**
 * Câblage d'une page d'arrivée : pour qu'un lead du site soit rattaché à sa campagne, la page doit
 * charger le script d'origine (origine.js). Il recopie la campagne d'origine des liens d'annonce
 * (utm) dans les liens et formulaires du site, sans cookie ni stockage dans le navigateur ; les
 * formulaires transmettent alors la demande à BH avec sa campagne (entrée des leads).
 * MKT_CABLAGE=ignorer coupe la vérification (essais automatiques sans réseau).
 */
export interface Cablage { ok: boolean; detail: string; verifie_le: string; pages: string[] }

export const cablageIgnore = () => process.env.MKT_CABLAGE === "ignorer";

export async function verifierCablage(pages: string[]): Promise<Cablage> {
  const uniques = [...new Set(pages.filter(Boolean))].slice(0, 5);
  const fin = (ok: boolean, detail: string): Cablage => ({ ok, detail, verifie_le: new Date().toISOString(), pages: uniques });
  if (!uniques.length) return fin(false, "aucune page d'arrivée");
  for (const p of uniques) {
    let html = "";
    try {
      const r = await fetch(lienSuivi(p, "verification-bh"), { redirect: "follow", headers: { "user-agent": "BH-verification-cablage/1.0" }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) return fin(false, `${p} répond ${r.status}`);
      html = await r.text();
    } catch (e) {
      return fin(false, `${p} injoignable (${(e as Error).message.slice(0, 120)})`);
    }
    if (!/origine\.js/.test(html)) return fin(false, `${p} ne charge pas le script d'origine (origine.js) : ses leads ne seraient pas rattachés à la campagne`);
  }
  return fin(true, `${uniques.length === 1 ? "page câblée" : `${uniques.length} pages câblées`} : les leads du site seront rattachés à la campagne`);
}
