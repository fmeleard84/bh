import type postgres from "postgres";
import { chiffrer, dechiffrer } from "./coffre";
import { ErreurRegie, type Jetons } from "./regie-commun";
import { renouveler as renouvelerLinkedin } from "./regie-linkedin";
import { renouvelerGoogle } from "./regie-google";

export { ErreurRegie, type Jetons, type JourStat } from "./regie-commun";
type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Jetons des régies : gardés chiffrés sur la connexion, renouvelés avant expiration. LinkedIn
 * (jeton de 60 jours) est renouvelé 7 jours avant ; Google (jeton d'une heure) 5 minutes avant.
 */
const REGIES: Record<string, { renouveler: (r: string) => Promise<Jetons>; marge: number }> = {
  linkedin_ads: { renouveler: renouvelerLinkedin, marge: 7 * 86400_000 },
  google_ads: { renouveler: renouvelerGoogle, marge: 5 * 60_000 },
  // Clé API d'un compte publicitaire : pas d'expiration ni de renouvellement ; si OpenAI la refuse, on en colle une nouvelle.
  chatgpt_ads: { renouveler: async () => { throw new ErreurRegie(401, "clé API refusée : collez une nouvelle clé"); }, marge: 0 },
};

export async function garderJetons(sql: Sql, connexionId: string, j: Jetons, anciens?: { refresh_token?: string; renouvellement_expire_le?: Date | null }) {
  const refresh = j.refresh_token ?? anciens?.refresh_token;
  const finRenouvellement = j.refresh_token_expires_in ? new Date(Date.now() + j.refresh_token_expires_in * 1000) : anciens?.renouvellement_expire_le ?? null;
  await sql`update mkt.connexions set jetons_chiffres = ${chiffrer(JSON.stringify({ access_token: j.access_token, refresh_token: refresh }))},
              jeton_expire_le = ${new Date(Date.now() + j.expires_in * 1000)}, renouvellement_expire_le = ${finRenouvellement},
              derniere_erreur = null, maj_le = now() where id = ${connexionId}`;
}

export async function marquerAReconnecter(sql: Sql, connexionId: string, motif: string) {
  await sql`update mkt.connexions set statut = 'a_reconnecter', derniere_erreur = ${motif}, maj_le = now() where id = ${connexionId} and statut <> 'revoquee'`;
}

/**
 * Jeton d'accès valable d'une connexion, renouvelé si besoin. Si la régie refuse le renouvellement,
 * la connexion passe « à reconnecter » (signalé sur la page Campagnes) et l'erreur remonte.
 */
export async function jetonValide(sql: Sql, connexionId: string): Promise<string> {
  const [c] = await sql`select fournisseur, jetons_chiffres, jeton_expire_le, renouvellement_expire_le, statut from mkt.connexions where id = ${connexionId}`;
  if (!c?.jetons_chiffres) throw new ErreurRegie(401, "compte publicitaire non connecté");
  if (c.statut === "a_reconnecter" || c.statut === "revoquee") throw new ErreurRegie(401, "compte publicitaire à reconnecter");
  const R = REGIES[c.fournisseur];
  const j = JSON.parse(dechiffrer(c.jetons_chiffres)) as { access_token: string; refresh_token?: string };
  const restant = new Date(c.jeton_expire_le).getTime() - Date.now();
  if (restant > R.marge) return j.access_token;
  if (!j.refresh_token) {
    if (restant > 0) return j.access_token;
    await marquerAReconnecter(sql, connexionId, "jeton expiré, sans renouvellement possible");
    throw new ErreurRegie(401, "jeton expiré");
  }
  try {
    const n = await R.renouveler(j.refresh_token);
    await garderJetons(sql, connexionId, n, { refresh_token: j.refresh_token, renouvellement_expire_le: c.renouvellement_expire_le });
    return n.access_token;
  } catch (e) {
    if (e instanceof ErreurRegie && (e.statut === 400 || e.jetonInvalide)) await marquerAReconnecter(sql, connexionId, e.message);
    throw e;
  }
}
