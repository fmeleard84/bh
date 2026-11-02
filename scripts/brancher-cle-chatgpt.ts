import postgres from "postgres";
import { connecterCle } from "../src/server/mkt/connexions-regies";

/**
 * Branche sur la direction d'une société la clé ChatGPT Ads lue dans OPENAI_ADS_API_KEY (vérifiée
 * auprès d'OpenAI, gardée chiffrée), au nom du propriétaire de la direction. La clé n'est jamais affichée.
 * Usage : OPENAI_ADS_API_KEY=… npx tsx scripts/brancher-cle-chatgpt.ts <code société>
 */
const soc = process.argv[2];
const cle = process.env.OPENAI_ADS_API_KEY ?? "";
if (!soc || !cle) { console.error("usage : OPENAI_ADS_API_KEY=… npx tsx scripts/brancher-cle-chatgpt.ts <code société>"); process.exit(1); }
const sql = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
const [d] = await sql`select id, proprietaire_id from mkt.departements where societe_code = ${soc}`;
if (!d) { console.error(`aucune direction marketing pour ${soc}`); process.exit(1); }
await connecterCle({ id: d.proprietaire_id }, d.id, cle, sql);
const [c] = await sql`select libelle, statut from mkt.connexions where departement_id = ${d.id} and fournisseur = 'chatgpt_ads' and mode = 'live' and statut <> 'revoquee'`;
console.log(`ChatGPT Ads branché pour ${soc} : ${c.libelle} (${c.statut})`);
await sql.end();
