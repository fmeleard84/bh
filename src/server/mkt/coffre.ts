import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Coffre des jetons des régies : AES-256-GCM, clé de 32 octets en base64 dans MKT_CLE_COFFRE
 * (jamais en base). Format : v1.<iv>.<étiquette>.<chiffré>, chaque partie en base64url.
 * Un jeton chiffré avec une autre clé ou modifié ne se déchiffre pas (l'étiquette le refuse).
 */
function cle(): Buffer {
  const k = process.env.MKT_CLE_COFFRE;
  if (!k) throw new Error("MKT_CLE_COFFRE absente : impossible de garder les jetons des régies");
  const b = Buffer.from(k, "base64");
  if (b.length !== 32) throw new Error("MKT_CLE_COFFRE doit faire 32 octets (base64)");
  return b;
}

export function chiffrer(clair: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", cle(), iv);
  const donnees = Buffer.concat([c.update(clair, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), donnees.toString("base64url")].join(".");
}

export function dechiffrer(enveloppe: string): string {
  const [v, iv, tag, donnees] = enveloppe.split(".");
  if (v !== "v1" || !iv || !tag || donnees === undefined) throw new Error("jeton chiffré illisible");
  const d = createDecipheriv("aes-256-gcm", cle(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(donnees, "base64url")), d.final()]).toString("utf8");
}

export const coffreDisponible = () => { try { cle(); return true; } catch { return false; } };
