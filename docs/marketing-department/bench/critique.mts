import { readFileSync } from "node:fs";
const B = new URL(".", import.meta.url).pathname;
const strat = JSON.stringify(JSON.parse(readFileSync(B + "out/t4b2b-1.json", "utf8")).contenu, null, 1);
const src = readFileSync(B + "bench.mts", "utf8"); const dossier = src.match(/const DOSSIER_B2B = `([\s\S]*?)`;/)![1];
const sys = `Tu es directeur marketing. Tu relis la stratégie d'un stratège avant de la présenter au propriétaire. Grille de relecture (générique) :
1. Chaque chiffre de l'entonnoir est-il compatible avec la taille du marché, la capacité de l'équipe, le budget et les délais ?
2. Chaque canal a-t-il un indicateur de résultat business (pas de vanité) et une règle d'arrêt ?
3. Les hypothèses non vérifiées sont-elles signalées, et un test est-il prévu pour chacune ?
4. Les contradictions entre livrables, profil et stratégie sont-elles relevées ?
5. Qu'est-ce qui manque pour décider ?
Réponds en JSON : {"verdict":"presentable|a_reprendre","problemes":[{"probleme":"","gravite":"bloquant|majeur|mineur","correction":""}]}`;
for (let k = 0; k < 3; k++) {
  const r = await fetch("http://127.0.0.1:17138/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "gemma-26b", temperature: 0.3, max_tokens: 2500, response_format: { type: "json_object" }, messages: [{ role: "system", content: sys }, { role: "user", content: `Dossier :\n${dossier}\n\nStratégie proposée :\n${strat}` }] }) });
  const d: any = await r.json(); const c = JSON.parse(d.choices[0].message.content);
  console.log("=== passe", k + 1, c.verdict); for (const p of c.problemes) console.log(" -", p.gravite, "|", p.probleme.slice(0, 170));
}
process.exit(0);
