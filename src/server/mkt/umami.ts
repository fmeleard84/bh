import type postgres from "postgres";

/**
 * Mesure d'audience des sites (Umami, /opt/umami, sans cookies). BH lit Umami en lecture seule
 * par les liens de partage de chaque site : un lien ne donne que les statistiques de son site,
 * et l'interface d'Umami n'écoute que sur le réseau interne du serveur (jamais sur Internet).
 *
 * Configuration : UMAMI_URL (http://umami:3000 depuis les conteneurs), UMAMI_PARTAGES
 * (« domaine=identifiant de partage », séparés par des virgules). Sans lien pour un domaine,
 * la mesure est « non connectée » : rien n'est inventé.
 */
type Sql = postgres.Sql;

export interface MesureSite {
  domaine: string; jours: number;
  pages_vues: number; visiteurs: number; visites: number; rebond_pct: number | null;
  pages: { url: string; vues: number }[]; sources: { source: string; visites: number }[];
}

export interface ClientUmami {
  mesurer(domaine: string, jours: number): Promise<MesureSite | null>;
  /** Vues par titre de page : sert à retrouver un article publié sous une adresse que la Rédaction ignore. */
  vuesParTitre(domaine: string, jours: number): Promise<{ titre: string; vues: number }[] | null>;
}

const partages = () => new Map((process.env.UMAMI_PARTAGES ?? "").split(",").map((x) => x.split("=").map((y) => y.trim()) as [string, string]).filter(([a, b]) => a && b));

function clientHttp(base: string): ClientUmami {
  const lire = async (chemin: string, h: Record<string, string> = {}) => {
    const r = await fetch(`${base.replace(/\/$/, "")}/api${chemin}`, { headers: h, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`Umami ${r.status} sur ${chemin.split("?")[0]}`);
    return r.json();
  };
  const acces = async (domaine: string) => {
    const id = partages().get(domaine);
    if (!id) return null;
    const p = await lire(`/share/${encodeURIComponent(id)}`) as { websiteId: string; token: string };
    return { site: p.websiteId, h: { "x-umami-share-token": p.token } };
  };
  return {
    async vuesParTitre(domaine, jours) {
      const a = await acces(domaine);
      if (!a) return null;
      const fin = Date.now();
      const r = await lire(`/websites/${a.site}/metrics?type=title&limit=500&startAt=${fin - jours * 86_400_000}&endAt=${fin}`, a.h) as { x: string; y: number }[];
      return r.map((x) => ({ titre: x.x, vues: x.y }));
    },
    async mesurer(domaine, jours) {
      const a = await acces(domaine);
      if (!a) return null;
      const p = { websiteId: a.site };
      const h = a.h;
      const fin = Date.now(); const debut = fin - jours * 86_400_000;
      const q = `startAt=${debut}&endAt=${fin}`;
      const [s, pages, sources] = await Promise.all([
        lire(`/websites/${p.websiteId}/stats?${q}`, h),
        lire(`/websites/${p.websiteId}/metrics?type=url&limit=10&${q}`, h),
        lire(`/websites/${p.websiteId}/metrics?type=referrer&limit=8&${q}`, h),
      ]) as [Record<string, { value: number } | number>, { x: string; y: number }[], { x: string; y: number }[]];
      const v = (k: string) => { const x = s[k]; return typeof x === "number" ? x : x?.value ?? 0; };
      const visites = v("visits");
      return {
        domaine, jours, pages_vues: v("pageviews"), visiteurs: v("visitors"), visites,
        rebond_pct: visites ? Math.round((v("bounces") / visites) * 100) : null,
        pages: pages.map((x) => ({ url: x.x, vues: x.y })),
        sources: sources.map((x) => ({ source: x.x || "accès direct", visites: x.y })),
      };
    },
  };
}

let force: ClientUmami | null = null;
/** Tests : un client imposé. */
export function brancherUmami(c: ClientUmami | null) { force = c; }
export function clientUmami(): ClientUmami { return force ?? clientHttp(process.env.UMAMI_URL ?? "http://umami:3000"); }

const cache = new Map<string, { a: number; m: MesureSite | null }>();
/** Mesure du site d'un département (domaine de la société), mise en cache 10 minutes ; null si non connectée ou injoignable. */
export async function mesureDuSite(sql: Sql, dep: string, jours = 30): Promise<MesureSite | null> {
  const [s] = await sql`select s.site from mkt.departements d join hub.societes s on s.code = d.societe_code where d.id = ${dep}`;
  const domaine = String(s?.site ?? "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  if (!domaine) return null;
  const cle = `${domaine}:${jours}`;
  const c = cache.get(cle);
  if (c && Date.now() - c.a < 600_000 && !force) return c.m;
  let m: MesureSite | null = null;
  try { m = await clientUmami().mesurer(domaine, jours); } catch (e) { console.error("umami", (e as Error).message); m = null; }
  cache.set(cle, { a: Date.now(), m });
  return m;
}

export function texteMesure(m: MesureSite | null, domaine = "le site"): string {
  if (!m) return `Audience de ${domaine} : non connectée (aucun chiffre disponible ; n'en invente pas).`;
  return [
    `Audience de ${m.domaine} sur ${m.jours} jours (Umami, mesure réelle sans cookies) : ${m.pages_vues} pages vues, ${m.visiteurs} visiteurs, ${m.visites} visites${m.rebond_pct !== null ? `, ${m.rebond_pct} % de rebond` : ""}.`,
    m.pages.length ? `Pages les plus vues : ${m.pages.slice(0, 6).map((p) => `${p.url} (${p.vues})`).join(", ")}.` : "",
    m.sources.length ? `Sources : ${m.sources.slice(0, 6).map((p) => `${p.source} (${p.visites})`).join(", ")}.` : "",
  ].filter(Boolean).join("\n");
}
