import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// MKT_CABLAGE=ignorer : les essais n'ouvrent pas les vraies pages d'arrivée (tests/mkt-entree-leads.test.ts la vérifie contre une fausse page).
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: ["tests/**/*.test.ts"], env: { MKT_CABLAGE: "ignorer" } },
});
