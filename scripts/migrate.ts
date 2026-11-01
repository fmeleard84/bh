import postgres from "postgres";
import { appliquerMigrations } from "../db/appliquer";

/**
 * Applique les migrations (db/appliquer.ts), puis pose les mots de passe des rôles
 * applicatifs : bh_app (pages web, RLS par utilisateur) et bh_agent (directeur et agents,
 * RLS par département).
 */
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
await appliquerMigrations(sql, console.log);

const motDePasse = (v: string) => `'${v.replace(/'/g, "''")}'`;
if (process.env.APP_DB_PASSWORD) await sql.unsafe(`alter role bh_app password ${motDePasse(process.env.APP_DB_PASSWORD)}`);
if (process.env.AGENT_DB_PASSWORD) await sql.unsafe(`alter role bh_agent password ${motDePasse(process.env.AGENT_DB_PASSWORD)}`);
await sql.end();
console.log("migrations à jour");
