/**
 * Adresse publique d'une requête. Derrière le proxy (Traefik), `req.url` porte l'adresse interne
 * du conteneur (http://0.0.0.0:3300) : les redirections se construisent sur l'hôte demandé par le
 * navigateur (en-têtes X-Forwarded-Host / Host et X-Forwarded-Proto).
 */
export function urlPublique(chemin: string, req: Request): URL {
  const h = req.headers;
  const interne = new URL(req.url);
  const hote = (h.get("x-forwarded-host") ?? h.get("host") ?? interne.host).split(",")[0].trim();
  const proto = (h.get("x-forwarded-proto") ?? interne.protocol.replace(":", "")).split(",")[0].trim();
  return new URL(chemin, `${proto}://${hote}`);
}
