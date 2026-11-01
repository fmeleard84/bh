import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type postgres from "postgres";

/**
 * Applique les fichiers db/migrations/*.sql dans l'ordre, chacun une seule fois et dans sa
 * propre transaction. Partagé par scripts/migrate.ts et par les tests de base de données.
 */
export async function appliquerMigrations(sql: postgres.Sql, journal: (m: string) => void = () => {}): Promise<string[]> {
  const dir = path.join(process.cwd(), "db/migrations");
  await sql`create table if not exists public.bh_migrations (nom text primary key, applique_le timestamptz not null default now())`;
  const faites = new Set((await sql`select nom from public.bh_migrations`).map((r) => r.nom as string));
  const appliquees: string[] = [];
  for (const nom of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    if (faites.has(nom)) continue;
    const texte = await readFile(path.join(dir, nom), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(texte);
      await tx`insert into public.bh_migrations (nom) values (${nom})`;
    });
    appliquees.push(nom);
    journal(`appliquée : ${nom}`);
  }
  return appliquees;
}
