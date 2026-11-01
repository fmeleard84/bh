import { lire } from "/opt/bh/src/server/sources/web";
import { writeFileSync } from "node:fs";
const [start, out, maxS] = process.argv.slice(2); const max = Number(maxS ?? 12);
const a = await lire(start); if (!a) { console.log("echec"); process.exit(1); }
const host = new URL(a.url).host; const seen = new Set([a.url.replace(/\/$/, "")]); const pages = [a];
for (const l of a.liens) { const h = l.href.replace(/[#?].*$/, "").replace(/\/$/, ""); try { if (new URL(h).host !== host || seen.has(h) || /\.(pdf|png|jpg|svg)$/i.test(h)) continue; } catch { continue; } seen.add(h); if (pages.length >= max) break; const p = await lire(h); if (p && p.texte.length > 200) pages.push(p); }
writeFileSync(out, JSON.stringify(pages.map(p => ({ url: p.url, texte: p.texte.replace(/\s+/g, " ").slice(0, 7000) })), null, 1));
console.log(pages.map(p => `${p.url} ${p.texte.length}`).join("\n")); process.exit(0);
