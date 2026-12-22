import { sysSql } from "../db";
import { json, prompt } from "../ia";
import { controler, type Controle } from "./gabarit";
import { motsDe, motsSuspects } from "../francais";
import { deNom, prenomUsuel } from "../prenoms";
import { Run, evenement } from "./runs";
import { ETAPES_MODELE, modele as modeleSequence } from "../cibles";

/**
 * F6 — Séquencer. Pour chaque compte qualifié et joignable, dans la limite du
 * quota de la ligne :
 *  1. un seul interlocuteur par société, choisi par la richesse de son canal ;
 *  2. le canal suit ce que contient la fiche (cahier §8), pas une préférence ;
 *  3. le Rédacteur (LLM local de Trooper) écrit J0/J7/J14, la note LinkedIn et le script d'appel ;
 *  4. contrôle de gabarit par le code : le nom de domaine du prospect devient « votre site »,
 *     puis jusqu'à deux régénérations ; la version qui a le moins de défauts est gardée ;
 *  5. tout part en « à valider » : l'humain valide, il n'écrit jamais de zéro.
 */
const ESSAIS_REDACTION = Number(process.env.BH_F6_ESSAIS ?? 3);
type Gabarit = "nominatif" | "generique" | "linkedin" | "telephone";

interface Redaction {
  j0: { objet: string; corps: string };
  j7: { objet: string; corps: string };
  j14: { objet: string; corps: string };
  linkedin_note: string;
  script_appel: string;
}

/**
 * Aucun texte ne commence par une salutation : c'est le code qui l'écrit. La consigne ne suffisait pas
 * (Muse Glimmer, « Bonjour Jean » dans 5 notes LinkedIn sur 5, 2026-12-22) ; le moteur fait respecter
 * ce motif du schéma, et sansSalutation reste le filet.
 */
export const SANS_SALUTATION = "^(?!\\s*(?:[Bb]onjour|[Bb]onsoir|[Ss]alut|[Hh]ello|[Cc]her|[Cc]hère|[Mm]adame|[Mm]onsieur|[ÀàAa] l'attention)\\b)";
const MSG = { type: "object", additionalProperties: false, required: ["objet", "corps"],
  properties: { objet: { type: "string", maxLength: 80 }, corps: { type: "string", maxLength: 900, pattern: SANS_SALUTATION } } };
export const SCHEMA = {
  type: "object", additionalProperties: false, required: ["j0", "j7", "j14", "linkedin_note", "script_appel"],
  properties: { j0: MSG, j7: MSG, j14: MSG, linkedin_note: { type: "string", maxLength: 260, pattern: SANS_SALUTATION }, script_appel: { type: "string", maxLength: 900 } },
};

interface ContactLigne {
  id: string;
  prenom: string | null;
  nom: string;
  qualite: string | null;
  email: string | null;
  email_statut: string;
  linkedin_url: string | null;
  telephone_mobile: string | null;
  telephone_fixe: string | null;
}

export function salutation(gabarit: Gabarit, c: { prenom: string | null; nom: string }): string {
  const prenom = prenomUsuel(c.prenom);
  if (gabarit === "generique") return `Bonjour,\n\nÀ l'attention ${deNom([prenom, c.nom].filter(Boolean).join(" "))} :`;
  return prenom ? `Bonjour ${prenom},` : "Bonjour,";
}

/** Note LinkedIn : salutation écrite par le code (comme pour les emails), sur sa propre ligne. */
export function noteAvecSalutation(note: string, prenom: string | null): string {
  return `${prenom ? `Bonjour ${prenom},` : "Bonjour,"}\n${sansSalutation(note)}`;
}

/** Retire une salutation que le modèle aurait écrite malgré la consigne. */
export function sansSalutation(corps: string): string {
  const motifs = [/^\s*(bonjour|madame|monsieur|cher|ch[eè]re)\b[^\n,:]*[,:]?\s*/i, /^\s*(?:à\s+)?l'attention\s+(?:de\s+|d')[^\n:]*:\s*/i];
  let t = corps;
  for (let avant = ""; avant !== t; ) {
    avant = t;
    for (const m of motifs) t = t.replace(m, "");
  }
  return t.trim();
}

/**
 * « En parcourant cyllene-its.com, » → « En parcourant votre site, » : un domaine écrit en clair
 * devient un lien dans la messagerie (interdit au premier et au dernier message, et dans la note).
 * Le domaine du prospect est toujours remplacé ; avec tous = true, tout nom de domaine l'est
 * (Qwen cite aussi les autres sites du groupe : cyllene.fr pour groupe-cyllene.com).
 */
export function sansDomaine(corps: string, siteUrl: string | null | undefined, tous = false): string {
  const chemin = "(?:/[^\\s,;)]*[^\\s,;).:!?])?/?";
  if (tous) return corps.replace(new RegExp(`(?:https?://)?(?:www\\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9-]+)*\\.(?:com|fr|net|org|io|eu|vin|biz|info|co)\\b${chemin}`, "gi"), "votre site");
  if (!siteUrl) return corps;
  let hote: string;
  try { hote = new URL(siteUrl).host.replace(/^www\./, ""); } catch { return corps; }
  const echappe = hote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return corps.replace(new RegExp(`(?:https?://)?(?:www\\.)?${echappe}${chemin}`, "gi"), "votre site");
}

/** Canal retenu pour un contact, d'après sa fiche. */
/** « de Velosiq », « d'Isoligne » : élision devant une voyelle ou un h muet. */
export function deMarque(marque: string): string {
  return /^[aeiouyàâéèêëîïôöûüh]/i.test(marque.trim()) ? `d'${marque.trim()}` : `de ${marque.trim()}`;
}

export function choisirGabarit(c: { email_statut: string; linkedin_url: string | null; telephone: string | null }, canaux: string[]): Gabarit | null {
  if (canaux.includes("email") && c.email_statut === "valide") return "nominatif";
  if (canaux.includes("email") && c.email_statut === "generique") return "generique";
  if (canaux.includes("linkedin") && c.linkedin_url) return "linkedin";
  if (canaux.includes("telephone") && c.telephone) return "telephone";
  return null;
}

/** Rang d'un contact : email nominatif > LinkedIn > mobile > générique ; le dirigeant d'abord. */
function rang(c: { email_statut: string; linkedin_url: string | null; telephone_mobile: string | null; qualite: string | null }): number {
  return (c.email_statut === "valide" ? 8 : 0) + (c.linkedin_url ? 4 : 0) + (c.telephone_mobile ? 2 : 0) + (c.email_statut === "generique" ? 1 : 0)
    + (/g[ée]rant|pr[ée]sident|fondat|directeur g/i.test(c.qualite ?? "") ? 0.5 : 0);
}

export async function sequencer(ligneCode: string, opts: { max?: number; siren?: string } = {}) {
  const sql = sysSql();
  // Le produit vendu, tel que la société le décrit : sans lui, le modèle déduisait l'offre de la seule
  // « offre d'entrée » et présentait Velosiq comme un service de sécurité des données (banc du 2026-12-08).
  const [l] = await sql`select l.*, s.presentation as produit from hub.lignes l left join hub.societes s on s.code = l.societe_code where l.code = ${ligneCode}`;
  const quota = opts.max ?? Number((l.quotas as Record<string, number>).nouvelles_sequences_jour ?? 20);
  const run = await Run.debut("F6", ligneCode, { quota });

  // Comptes qualifiés sans séquence active, du meilleur score au moins bon.
  const comptes = await sql`
    select c.siren, c.score_total, e.nom as entreprise, e.telephone as tel_societe, e.site_url, s.constats
    from hub.ciblages c
    join hub.entreprises e on e.siren = c.siren
    join hub.scores s on s.siren = c.siren and s.ligne_code = c.ligne_code and s.version_grille = ${l.grille_version}
    where c.ligne_code = ${ligneCode} and c.statut = 'qualifie' and (c.score_total >= ${l.seuil_score} or s.raisons->>'voie' = 'linkedin')
      ${opts.siren ? sql`and c.siren = ${opts.siren}` : sql``}
      and not exists (select 1 from hub.sequences q join hub.contacts x on x.id = q.contact_id
                      where x.siren = c.siren and q.statut in ('planifiee', 'en_cours'))
    order by c.score_total desc
    limit ${quota}`;

  try {
    for (const compte of comptes) {
      run.lus++;
      const contacts = await sql`
        select * from hub.contacts where siren = ${compte.siren} and role_cible and not opt_out
          and not hub.est_supprime(email, siren, ${ligneCode})`;
      const preuves = new Set((await sql`select preuve_url from hub.signaux where siren = ${compte.siren}`).map((x) => x.preuve_url as string));
      const surSite = (await sql`select site_verifie from hub.entreprises where siren = ${compte.siren}`)[0].site_verifie as boolean;
      compte.source_constats = surSite ? "site" : "profil LinkedIn";
      // Sans site prouvé, les constats ne viennent que d'un profil LinkedIn : on n'écrit que par LinkedIn,
      // jamais un e-mail ou un appel fondé sur si peu (6 transitaires des DOM sans site, banc du 2026-12-08).
      const canaux = surSite ? (l.canaux_autorises as string[]) : (l.canaux_autorises as string[]).filter((c) => c === "linkedin");
      const tries = (contacts as unknown as ContactLigne[])
        .map((c) => ({ ...c, telephone: c.telephone_mobile ?? c.telephone_fixe ?? (compte.tel_societe as string | null) }))
        .filter((c) => choisirGabarit(c, canaux))
        // Le contact dont le profil est la preuve des constats passe devant (sinon : constats d'Aurore, message à Jacques).
        .sort((a, b) => rang(b) + (preuves.has(b.linkedin_url ?? "") ? 3 : 0) - rang(a) - (preuves.has(a.linkedin_url ?? "") ? 3 : 0));
      const contact = tries[0];
      if (!contact) {
        await sql`update hub.ciblages set statut = 'ecarte', motif_ecart = 'injoignable', prochaine_action_le = now() + interval '90 days', maj_le = now()
                  where siren = ${compte.siren} and ligne_code = ${ligneCode}`;
        continue;
      }
      const gabarit = choisirGabarit(contact, canaux)!;
      await preparer(l, compte, contact, gabarit);
      run.ecrits++;
      await run.point();
    }
    await run.fin("ok");
  } catch (e) {
    run.erreurs++;
    await run.fin("erreur", (e as Error).message);
    throw e;
  }
  return { ligne: ligneCode, comptes: comptes.length, sequences: run.ecrits };
}

async function rediger(l: Record<string, any>, compte: Record<string, any>, contact: Record<string, any>, gabarit: Gabarit, retour?: string) {
  const constats = (compte.constats as { texte: string }[]).map((c) => c.texte);
  const g = l.gabarit as Record<string, string>;
  const systeme = await prompt("redacteur");
  const utilisateur = [
      `Marque : ${l.marque} (société ${l.societe_expeditrice}). Signataire : ${g.signature ?? "l'équipe"}.`,
      // Sans cette consigne, l'expéditeur se présentait de trois façons pour une même ligne, dont un « hub commercial Isoligne » inventé.
      `Pour te présenter, n'emploie que le signataire, la marque et la société ci-dessus (« ${g.signature ?? "l'équipe"}, ${deMarque(l.marque)} ») : n'invente ni titre, ni service, ni équipe.`,
      l.produit ? `Ce que vend ${l.marque} : ${l.produit} Présente toujours l'offre ainsi, jamais autrement.` : "",
      `Voix : ${g.voix ?? "directe, chaleureuse, vouvoiement"}.`,
      `Offre d'entrée : ${l.offre_entree ?? "un échange de 20 minutes"}.`,
      `Destinataire : ${prenomUsuel(contact.prenom) ?? ""} ${contact.nom}, ${contact.qualite ?? "dirigeant"} de ${compte.entreprise}.`,
      gabarit === "generique"
        ? "L'adresse est générique (boîte d'accueil) : n'appelle pas le destinataire par son prénom dans le texte."
        : `Tu peux t'adresser à ${prenomUsuel(contact.prenom) ?? "lui"} par son prénom, avec parcimonie.`,
      "N'écris AUCUNE salutation (ni « Bonjour », ni « À l'attention de »), ni dans les emails ni dans la note LinkedIn : l'outil l'ajoute. Commence directement par la phrase qui dit qui écrit.",
      compte.source_constats === "site"
        ? "Les constats ont été observés sur le site de sa société."
        : "Les constats viennent de son profil LinkedIn (sa société n'a pas de site connu) : ne parle JAMAIS de « votre site » ; tu peux dire « votre profil ».",
      "Consignes de la cible, message par message (l'exemple donne la structure et le ton, jamais les faits) :",
      ...ETAPES_MODELE.map(([k]) => {
        const e = modeleSequence(l.sequence_modele)[k];
        return `- ${k} : ${e.consigne}${e.exemple.trim() ? `\n  Exemple : « ${e.exemple.trim()} »` : ""}`;
      }),
      "Constats :",
      ...constats.map((c, i) => `${i + 1}. ${c}`),
      retour ? `\nTa version précédente ne respectait pas : ${retour}. Corrige ces points.` : "",
    ].filter(Boolean).join("\n");
  // Les mots de la demande (nom de la société, offre, constats) ne sont jamais suspects.
  const permis = motsDe(systeme, utilisateur, compte.entreprise, l.marque, l.offre_entree);
  const finaliser = (data: Redaction) => {
    // La salutation est écrite par le code, jamais par le modèle (le gabarit générique la massacrait).
    for (const k of ["j0", "j7", "j14"] as const) {
      const tous = k !== "j7"; // seul j7 peut porter un lien fourni
      data[k].corps = `${salutation(gabarit, contact as { prenom: string | null; nom: string })}\n\n${sansSalutation(sansDomaine(data[k].corps, compte.site_url, tous))}`;
      data[k].objet = sansDomaine(data[k].objet, compte.site_url, true);
    }
    data.linkedin_note = noteAvecSalutation(sansDomaine(data.linkedin_note, compte.site_url, true), gabarit === "generique" ? null : prenomUsuel(contact.prenom));
    const ctx = { prenom: gabarit === "generique" ? null : prenomUsuel(contact.prenom), constats, autres: `${l.offre_entree ?? ""} ${JSON.stringify(l.gabarit)} ${compte.entreprise ?? ""} ${l.marque ?? ""}`, // le nom de la société (« L4 LOGISTICS ») n'est pas un chiffre inventé
                  sansSite: compte.source_constats !== "site" };
    const controles: Record<string, Controle> = {
      j0: controler("j0", data.j0, ctx),
      j7: controler("j7", data.j7, ctx),
      j14: controler("j14", data.j14, ctx),
      linkedin_note: controler("linkedin_note", { corps: data.linkedin_note }, ctx),
    };
    // Mot encore suspect après relecture : un défaut comme les autres (il entre dans la consigne de réécriture).
    const textes: Record<string, string> = { j0: `${data.j0.objet ?? ""}\n${data.j0.corps}`, j7: `${data.j7.objet ?? ""}\n${data.j7.corps}`, j14: `${data.j14.objet ?? ""}\n${data.j14.corps}`, linkedin_note: data.linkedin_note };
    for (const [k, t] of Object.entries(textes)) {
      const sus = [...new Set(motsSuspects(t, permis))];
      if (sus.length) { controles[k].defauts.push(`mot non français : ${sus.join(", ")}`); controles[k].ok = false; }
    }
    return controles;
  };
  const { data, modele } = await json<Redaction>({
    systeme,
    utilisateur,
    schema: SCHEMA,
    maxTokens: 2500,
    // Relecture des phrases suspectes, filtrée mot à mot (mots anglais, déformés, collés, sans accents).
    relecture: "lot",
    // Qwen écrit plus long que la consigne : on vise sous le maximum (contrôlé ensuite par le code).
    rappel: "Longueurs : j0 entre 55 et 75 mots (90 au grand maximum), objet de 3 à 7 mots, aucun lien ; j7 entre 40 et 55 mots (70 au maximum) ; j14 entre 25 et 40 mots (50 au maximum) ; note LinkedIn 180 caractères au plus (l'outil y ajoute la salutation) ; script d'appel 3 à 5 phrases. Aucune salutation. Compte les mots avant de répondre.",
  });
  const controles = finaliser(data);
  return { data, modele, controles };
}

async function preparer(l: Record<string, any>, compte: Record<string, any>, contact: Record<string, any>, gabarit: Gabarit) {
  const liste = (x: Awaited<ReturnType<typeof rediger>>) => Object.entries(x.controles).flatMap(([k, c]) => c.defauts.map((d) => `${k} : ${d}`));
  // Jusqu'à deux régénérations, chacune avec les défauts précis de la précédente ; la meilleure version est gardée.
  let r = await rediger(l, compte, contact, gabarit);
  for (let essai = 1, derniere = r; essai < ESSAIS_REDACTION && liste(derniere).length; essai++) {
    derniere = await rediger(l, compte, contact, gabarit, liste(derniere).join(" ; "));
    if (liste(derniere).length < liste(r).length) r = derniere;
  }
  const defauts = () => liste(r);

  const sql = sysSql();
  const canal = gabarit === "nominatif" || gabarit === "generique" ? "email" : gabarit;
  await sql.begin(async (tx) => {
    const [seq] = await tx`insert into hub.sequences (contact_id, ligne_code, canal, outil, gabarit, statut)
                           values (${contact.id}, ${l.code}, ${canal}, 'bh', ${gabarit}, 'planifiee') returning id`;
    const etapes: [number, "j0" | "j7" | "j14"][] = gabarit === "generique" ? [[0, "j0"], [7, "j7"]] : [[0, "j0"], [7, "j7"], [14, "j14"]];
    if (canal === "email") {
      for (const [jour, k] of etapes) {
        await tx`insert into hub.echanges (contact_id, sequence_id, ligne_code, canal, sens, objet, corps, statut_envoi, etape, controle, modele)
                 values (${contact.id}, ${seq.id}, ${l.code}, 'email', 'sortant', ${r.data[k].objet}, ${r.data[k].corps}, 'a_valider', ${jour},
                         ${tx.json(r.controles[k] as never)}, ${r.modele})`;
      }
    }
    // Compléments humains, validés avec la séquence : note LinkedIn, script d'appel.
    if (contact.linkedin_url && l.canaux_autorises.includes("linkedin")) {
      await tx`insert into hub.echanges (contact_id, sequence_id, ligne_code, canal, sens, corps, statut_envoi, etape, controle, modele)
               values (${contact.id}, ${seq.id}, ${l.code}, 'linkedin', 'sortant', ${r.data.linkedin_note}, 'a_valider', ${canal === "linkedin" ? 0 : 3},
                       ${tx.json(r.controles.linkedin_note as never)}, ${r.modele})`;
    }
    // Canal LinkedIn seul : deuxième touche, un message une semaine après l'invitation (cahier §8).
    if (canal === "linkedin") {
      await tx`insert into hub.echanges (contact_id, sequence_id, ligne_code, canal, sens, corps, statut_envoi, etape, controle, modele)
               values (${contact.id}, ${seq.id}, ${l.code}, 'linkedin', 'sortant', ${r.data.j7.corps}, 'a_valider', 7,
                       ${tx.json(r.controles.j7 as never)}, ${r.modele})`;
    }
    if (contact.telephone && l.canaux_autorises.includes("telephone")) {
      await tx`insert into hub.echanges (contact_id, sequence_id, ligne_code, canal, sens, corps, statut_envoi, etape, controle, modele)
               values (${contact.id}, ${seq.id}, ${l.code}, 'telephone', 'sortant', ${r.data.script_appel}, 'a_valider', ${canal === "telephone" ? 0 : 2},
                       '{}', ${r.modele})`;
    }
  });
  await evenement({ siren: compte.siren, contactId: contact.id, ligne: l.code, type: "sequence_preparee", donnees: { gabarit, defauts: defauts() }, acteur: "F6" });
}
