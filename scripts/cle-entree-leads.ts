/**
 * Crée (ou remplace) la clé d'entrée des leads d'une société et la range dans le fichier
 * d'environnement du site qui envoie ses demandes : BH_ENTREE_URL et BH_ENTREE_CLE. La clé n'est
 * jamais affichée ; seule son empreinte reste dans BH.
 *   npx tsx scripts/cle-entree-leads.ts <société> <fichier .env du site> <adresse publique de BH>
 */
import { readFileSync, writeFileSync, chmodSync } from "node:fs";
import postgres from "postgres";
import { creerCleEntree } from "../src/server/mkt/entree-leads";

(async () => {
  const [soc, fichier, bh] = process.argv.slice(2);
  if (!soc || !fichier || !bh) { console.error("usage : cle-entree-leads.ts <société> <fichier .env> <https://bh…>"); process.exit(1); }
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const [d] = await sql`select id from mkt.departements where societe_code = ${soc}`;
  if (!d) { console.error(`pas de direction marketing pour « ${soc} »`); process.exit(1); }
  const cle = await creerCleEntree(sql, d.id);
  const lignes = readFileSync(fichier, "utf8").split("\n").filter((l) => !/^BH_ENTREE_(URL|CLE)=/.test(l));
  while (lignes.length && lignes[lignes.length - 1] === "") lignes.pop();
  lignes.push(`BH_ENTREE_URL=${bh.replace(/\/$/, "")}/api/mkt/entree/${soc}`, `BH_ENTREE_CLE=${cle}`, "");
  writeFileSync(fichier, lignes.join("\n"));
  chmodSync(fichier, 0o600);
  console.log(`clé d'entrée de « ${soc} » créée et rangée dans ${fichier} (non affichée)`);
  await sql.end();
})();
