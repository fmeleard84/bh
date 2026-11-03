import { remplacerOutil } from "../src/server/mkt/outils";
import type { Message, DefOutil, Reponse } from "../src/server/mkt/llm";
import { HYPOTHESES, projeter } from "../src/server/mkt/volumes-recherche";
import { projeterLinkedin } from "../src/server/mkt/audiences-linkedin";

/**
 * Outils de mesure factices (aucun réseau) : chaque mot-clé demandé a `recherches` recherches par
 * mois au prix `cpc` ; le ciblage LinkedIn demandé a `audience` membres. Les mesures sont rendues
 * comme le feraient les vrais outils, donc enregistrées et contrôlées de la même façon.
 */
export function brancherMesuresFactices(o: { recherches?: number; cpc?: number; audience?: number } = {}) {
  const cpc = o.cpc ?? 2;
  remplacerOutil("volumes_recherche", async (a) => {
    const mots = ((a.mots as string[]) ?? []).map((m) => m.toLowerCase()), zones = (a.zones as string[]) ?? ["France"];
    const budget = Number(a.budget_mensuel_eur) || 0;
    const zs = zones.map((zone) => {
      const demandes = mots.map((mot) => ({ mot, recherches_mois: o.recherches ?? 1000, concurrence: "LOW", cpc_bas_eur: cpc * 0.5, cpc_haut_eur: cpc * 1.5, variantes: [] }));
      return { zone, demandes, idees: [], projection: projeter(demandes, budget / zones.length) };
    });
    const resultat = { statut: "mesure", le: "2026-11-03", introuvables: [], hypotheses: HYPOTHESES, budget_mensuel_eur: budget, zones: zs };
    return { texte: `Mesure factice : ${mots.length} mots, ${o.recherches ?? 1000} recherches chacun.`, mesure: { type: "volumes_google", statut: "mesure", entree: a, resultat } };
  });
  remplacerOutil("audience_linkedin", async (a) => {
    const l = (k: string) => ((a[k] as string[] | undefined) ?? []);
    const total = o.audience ?? 50_000, budget = Number(a.budget_mensuel_eur) || 0;
    const resultat = {
      statut: "mesure", le: "2026-11-03", ciblage: { zones: l("zones"), fonctions: l("fonctions"), seniorites: l("seniorites"), secteurs: l("secteurs"), tailles: l("tailles") },
      libelles: {}, introuvables: [], total, actifs: 0, cpc: { suggere: 5, min: 4, max: 7, plancher: 2, devise: "EUR" }, cpm: null,
      objectif: String(a.objectif ?? "WEBSITE_VISIT"), budget_mensuel_eur: budget,
      projection: projeterLinkedin({ audience: total, cpm: null, cpc: 5, budgetMensuelEur: budget, formulaire: false }),
    };
    return { texte: `Audience factice : ${total} membres.`, mesure: { type: "audience_linkedin", statut: "mesure", entree: a, resultat } };
  });
}

/**
 * Tours d'outils d'un faux modèle : au premier tour, appelle chaque outil de mesure accordé avec
 * les arguments donnés (null : ne pas l'appeler), puis s'arrête.
 */
export function outilsMesurant(args: (nom: string) => Record<string, unknown> | null) {
  return async (o: { messages: Message[]; outils: DefOutil[] }): Promise<Reponse> => {
    const fini: Reponse = { message: { role: "assistant", content: "Fini." }, jetons: 1, modele: "faux" };
    if (o.messages.some((m) => m.role === "tool")) return fini;
    const appels = o.outils.map((d) => d.function.name).filter((n) => n === "volumes_recherche" || n === "audience_linkedin")
      .map((n) => ({ n, a: args(n) })).filter((x) => x.a);
    if (!appels.length) return fini;
    return { message: { role: "assistant", content: null, tool_calls: appels.map((x, i) => ({ id: `mesure-${i}`, type: "function", function: { name: x.n, arguments: JSON.stringify(x.a) } })) }, jetons: 1, modele: "faux" };
  };
}
