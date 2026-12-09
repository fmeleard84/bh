import type { DonneesStrategie, Entonnoir } from "./strategie";
import { champsProfil, estInconnu } from "./a-faire";

/**
 * Points sur lesquels le propriétaire doit trancher, déduits d'une stratégie : contrôles qui la
 * bloquent, chiffres supposés faute de réponse (valeur d'un client, budget), objectif hors de
 * portée, réserves du directeur. Chacun propose une réponse simple (choix ou montant) ; les réponses
 * composent la demande envoyée au stratège.
 */
export type Saisie =
  | { type: "choix"; options: { libelle: string; consigne: string }[] }
  | { type: "montant"; libelle: string; unite: string; consigne: string }
  | { type: "accord"; consigne_desaccord: string };

export interface Point {
  id: string;
  gravite: "bloquant" | "a_trancher";
  titre: string;
  explication: string;
  /** Ce que la stratégie suppose aujourd'hui, s'il y a lieu. */
  actuel?: string;
  saisie: Saisie;
}

type Contenu = Partial<DonneesStrategie> & { echecs?: string[]; reserves_directeur?: string[] };
const eur = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} €`;
const phrase = (t: string) => { const x = t.trim().replace(/[.;\s]+$/, ""); return x ? `${x[0].toUpperCase()}${x.slice(1)}.` : ""; };
/** « 2027-12-31 » → « 31 déc. 2027 ». */
const date = (t: string) => { const m = String(t).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))) : t; };
/** Un texte de profil chiffré : au moins un nombre (« 3 000 € », « 25 % »). « Plusieurs milliers d'euros » ne l'est pas. */
const chiffre = (v: unknown) => /\d/.test(String(v ?? ""));

/**
 * `demandes` : ce que le propriétaire a déjà demandé sur les versions précédentes. Un chiffre déjà
 * donné là (« Budget marketing : 800 € ») n'est pas redemandé, même si le profil ne l'a pas repris.
 */
export function pointsATrancher(c: Contenu, k: Partial<Entonnoir> | null, profil: Record<string, unknown> | null | undefined, demandes: string[] = []): Point[] {
  const dit = (re: RegExp) => demandes.some((d) => re.test(d));
  const points: Point[] = [];
  const echecs = c.echecs ?? [];
  const ec = c.economie;
  const champ = (cle: string) => (profil ? champsProfil(profil).find((x) => x.cle === cle)?.valeur ?? "" : "");
  const valeurProfil = champ("valeur_client");
  const echecEconomie = echecs.find((e) => /coût maximal par client|rapporte en un an|marge/i.test(e));

  // 1. Valeur d'un client : sans chiffre, le stratège en suppose un, et le plafond de coût par client en dépend.
  if (echecEconomie || (ec && !chiffre(valeurProfil) && !dit(/Valeur d'un client : \d/))) {
    points.push({
      id: "valeur_client", gravite: echecEconomie ? "bloquant" : "a_trancher",
      titre: "Combien vous rapporte un client sur un an ?",
      explication: echecEconomie
        ? `C'est ce qui bloque : ${echecEconomie.replace(/\.$/, "")}. Sans ce chiffre, le stratège ne peut pas fixer combien dépenser au plus pour gagner un client.`
        : "Le stratège a dû le supposer. Ce chiffre fixe combien on peut dépenser au plus pour gagner un client.",
      actuel: ec ? `supposé : ${eur(ec.valeur_client_annuelle_eur)} par an, marge ${ec.marge_pct} %, soit ${eur(ec.valeur_client_annuelle_eur * ec.marge_pct / 100)} de marge` : valeurProfil || undefined,
      saisie: { type: "montant", libelle: "Chiffre d'affaires moyen par client et par an", unite: "€ / an", consigne: "Valeur d'un client : {v} € de chiffre d'affaires par an (avant marge). Recalcule l'économie et le coût maximal par client avec ce chiffre." },
    });
  }

  // 2. Budget : inconnu dans le profil, la stratégie en a fixé un toute seule.
  if (profil && estInconnu(champ("budget")) && !dit(/Budget marketing : \d/)) {
    points.push({
      id: "budget", gravite: "a_trancher",
      titre: "Quel budget marketing par mois ?",
      explication: "Vous ne l'avez pas indiqué : le stratège a fixé le montant lui-même. Donnez votre plafond, même approximatif ; aucune dépense n'est engagée sans votre accord, campagne par campagne.",
      actuel: c.budget_mensuel_total_eur != null ? (c.budget_mensuel_total_eur ? `proposé : ${eur(c.budget_mensuel_total_eur)} par mois` : "aucune dépense prévue, seulement du temps") : undefined,
      saisie: { type: "montant", libelle: "Plafond mensuel", unite: "€ / mois", consigne: "Budget marketing : {v} € par mois au maximum." },
    });
  }

  // 3. Objectif hors de portée : trois façons d'en sortir, à choisir.
  if (k && k.atteignable === false && c.entonnoir) {
    const e = c.entonnoir;
    const demos = Math.min(k.capacite_demos ?? Infinity, k.demos_prevues ?? Infinity);
    const realiste = Number.isFinite(demos) ? Math.max(1, Math.floor(demos * e.taux_demo_client)) : null;
    points.push({
      id: "objectif", gravite: "a_trancher",
      titre: `L'objectif de ${e.objectif_clients} clients d'ici le ${date(e.echeance)} n'est pas atteignable en l'état`,
      explication: (k.raisons ?? []).map(phrase).join(" ") || "Le calcul de l'entonnoir ne suit pas.",
      actuel: k.demos_necessaires == null ? undefined
        : k.demos_prevues != null && k.demos_prevues < (k.capacite_demos ?? Infinity) ? `il faut ${k.demos_necessaires} démos, les canaux prévus en produisent ${k.demos_prevues}`
        : `il faut ${k.demos_necessaires} démos, la capacité est de ${k.capacite_demos}`,
      saisie: { type: "choix", options: [
        ...(realiste && realiste < e.objectif_clients ? [{ libelle: `Viser ${realiste} clients (ce que les moyens permettent)`, consigne: `Objectif ramené à ${realiste} clients d'ici le ${date(e.echeance)}.` }] : []),
        { libelle: "Repousser l'échéance", consigne: `Garder ${e.objectif_clients} clients mais repousser l'échéance : propose la date réaliste.` },
        { libelle: "Garder l'objectif, ajouter des moyens", consigne: `Garder ${e.objectif_clients} clients d'ici le ${date(e.echeance)} : chiffre les moyens à ajouter (temps commercial, budget, aide extérieure).` },
      ] },
    });
  }

  // 4. Autres contrôles qui bloquent : à corriger par le stratège, le propriétaire peut préciser.
  for (const [i, x] of echecs.entries()) {
    if (x === echecEconomie) continue;
    points.push({ id: `echec_${i}`, gravite: "bloquant", titre: "Un contrôle bloque", explication: x,
      saisie: { type: "accord", consigne_desaccord: `Sur « ${x} » : ` } });
  }

  // 5. Réserves du directeur : d'accord pour avancer avec, ou à revoir.
  for (const [i, x] of (c.reserves_directeur ?? []).entries()) {
    points.push({ id: `reserve_${i}`, gravite: "a_trancher", titre: "Réserve du directeur", explication: x,
      saisie: { type: "accord", consigne_desaccord: `Réserve « ${x} » : à revoir. ` } });
  }
  return points;
}
