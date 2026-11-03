/**
 * Volumes de recherche Google, en lecture seule (rien n'est créé ni dépensé, aucun secret affiché).
 *   npx tsx scripts/volumes-recherche.ts <budget €/mois> <zone[,zone…]> "<mot>" "<mot>"…
 *   ex. : npx tsx scripts/volumes-recherche.ts 500 France,Guadeloupe "déclarant en douane" "sous traitance douane"
 */
import { sysSql } from "../src/server/db";
import { mesurerVolumes, texteMesure } from "../src/server/mkt/volumes-recherche";

const [budget, zones, ...mots] = process.argv.slice(2);
if (!budget || !zones || !mots.length) {
  console.error('usage : npx tsx scripts/volumes-recherche.ts <budget €/mois> <zone[,zone…]> "<mot>"…');
  process.exit(2);
}
const m = await mesurerVolumes({ mots, zones: zones.split(","), budget_mensuel_eur: Number(budget) });
console.log(texteMesure(m));
await sysSql().end();
process.exit(m.statut === "mesure" ? 0 : 1);
