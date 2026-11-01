import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["bullmq", "ioredis", "postgres"],
  // Mode « à chaud » (docker-compose.chaud.yml) : next dev servi sous le vrai domaine. Sans cette
  // autorisation, Next bloque les ressources de développement et la page ne s'hydrate pas.
  allowedDevOrigins: ["bh.vaya.rip", "localhost", "127.0.0.1"],
  // Pas d'indicateur de développement : en mode à chaud, il clignoterait à chaque rafraîchissement.
  devIndicators: false,
};

export default config;
