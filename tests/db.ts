import postgres from "postgres";
import { appliquerMigrations } from "../db/appliquer";

/**
 * Base de test jetable : créée à partir de TEST_ADMIN_URL (connexion propriétaire, base
 * « postgres »), toutes les migrations appliquées, supprimée à la fin. Les rôles applicatifs
 * sont pris par SET LOCAL ROLE : aucun mot de passe de rôle n'est touché (les rôles sont
 * communs à tout le serveur Postgres, production comprise).
 */
export const ADMIN_URL = process.env.TEST_ADMIN_URL;

export interface BaseTest {
  sql: postgres.Sql;
  commeApp<T>(userId: string, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T>;
  commeAgent<T>(departementId: string | null, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T>;
  fermer(): Promise<void>;
}

export async function creerBaseTest(): Promise<BaseTest> {
  const admin = postgres(ADMIN_URL!, { max: 1, onnotice: () => {} });
  const nom = `bh_test_${process.pid}_${Date.now()}`;
  await admin.unsafe(`create database ${nom}`);
  const url = new URL(ADMIN_URL!);
  url.pathname = `/${nom}`;
  const sql = postgres(url.toString(), { max: 4, onnotice: () => {} });
  await sql`create extension if not exists pgcrypto`;
  await appliquerMigrations(sql);

  return {
    sql,
    commeApp: (userId, fn) => sql.begin(async (tx) => {
      await tx`set local role bh_app`;
      await tx`select set_config('app.user_id', ${userId}, true)`;
      return fn(tx);
    }) as never,
    commeAgent: (departementId, fn) => sql.begin(async (tx) => {
      await tx`set local role bh_agent`;
      if (departementId) await tx`select set_config('app.departement_id', ${departementId}, true)`;
      return fn(tx);
    }) as never,
    fermer: async () => {
      await sql.end();
      await admin.unsafe(`drop database if exists ${nom} with (force)`);
      await admin.end();
    },
  };
}

/** Attend une erreur SQL dont le message contient `motif`. */
export async function echoue(p: Promise<unknown>, motif: RegExp): Promise<void> {
  try {
    await p;
  } catch (e) {
    if (motif.test((e as Error).message)) return;
    throw new Error(`erreur inattendue : ${(e as Error).message}`);
  }
  throw new Error(`aucune erreur, ${motif} attendu`);
}
