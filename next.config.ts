import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["bullmq", "ioredis", "postgres"],
  // Mode « à chaud » (docker-compose.chaud.yml) : next dev servi sous le vrai domaine. Sans cette
  // autorisation, Next bloque les ressources de développement et la page ne s'hydrate pas.
  allowedDevOrigins: ["bh.vaya.rip", "localhost", "127.0.0.1"],
};

export default config;
