import postgres from "postgres";
import { essaiRegie } from "../src/server/mkt/essai-regies";

/**
 * Essai à blanc des régies connectées d'une société (le même que le bouton « Tester de bout en
 * bout » de la page Campagnes) : campagne créée en brouillon ou en pause, relue, jamais activée,
 * puis supprimée. Au nom du propriétaire de la direction.
 * Usage : npx tsx scripts/essai-regies.ts <code société> [linkedin_ads|google_ads|chatgpt_ads …]
 */
const [soc, ...demandees] = process.argv.slice(2);
if (!soc) { console.error("usage : npx tsx scripts/essai-regies.ts <code société> [régies…]"); process.exit(1); }
const sql = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
const [d] = await sql`select id, proprietaire_id from mkt.departements where societe_code = ${soc}`;
if (!d) { console.error(`aucune direction marketing pour ${soc}`); process.exit(1); }
const actives = (await sql`select fournisseur from mkt.connexions where departement_id = ${d.id} and mode = 'live' and statut = 'active' and fournisseur like '%_ads'`).map((x) => x.fournisseur as "linkedin_ads");
let ok = true;
for (const f of demandees.length ? actives.filter((x) => demandees.includes(x)) : actives) {
  const r = await essaiRegie({ id: d.proprietaire_id }, d.id, f, sql);
  ok &&= r.ok;
  console.log(`\n${f} : ${r.ok ? "OK" : "PROBLÈME"}${r.nettoye ? "" : " — NETTOYAGE INCOMPLET"}`);
  for (const e of r.etapes) console.log(`  ${e.ok ? "✓" : "✗"} ${e.etape} : ${e.detail}`);
}
await sql.end();
process.exit(ok ? 0 : 2);
