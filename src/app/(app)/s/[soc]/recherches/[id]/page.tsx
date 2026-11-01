import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { peutPiloterSociete, societe } from "@/server/societe";
import { ETAPES_MODELE, TRANCHES, type Proposition } from "@/server/cibles";
import { libelle } from "@/server/naf";
import { appliquerProposition, envoyer } from "../actions";
import { Saisie } from "./saisie";

export const dynamic = "force-dynamic";

const tranche = (c: string) => TRANCHES.find(([x]) => x === c)?.[1] ?? c;

/** Une recherche : la conversation avec le conseiller et ses propositions de cible. */
export default async function Recherche({ params }: { params: Promise<{ soc: string; id: string }> }) {
  const { soc, id } = await params;
  const user = await requireUser();
  const s = await societe(user.id, soc);
  if (!s) notFound();
  const data = await asUser(user.id, async (sql) => {
    const [r] = await sql`select * from hub.recherches where id = ${id} and societe_code = ${soc}`;
    if (!r) return null;
    return { r, messages: await sql`select * from hub.recherche_messages where recherche_id = ${id} order by cree_le` };
  });
  if (!data) notFound();
  const { r, messages } = data;
  const pilote = await peutPiloterSociete(user, soc);
  const nomCible = (code: string) => s.cibles.find((c) => c.code === code)?.nom ?? code;

  return (
    <div className="max-w-4xl space-y-4">
      <header>
        <Link href={`/s/${soc}/recherches`} className="muted text-sm hover:underline">{s.nom} · Mes recherches</Link>
        <h1 className="text-xl font-bold">{r.titre}</h1>
      </header>

      <div className="space-y-4">
        <Bulle role="assistant">
          {messages.length === 0
            ? `Bonjour. Pour ${s.nom}, dites-moi ce que vous vendez, à quel type d'entreprise, où, et de quelle taille. Si vous avez déjà des clients, décrivez celui qui vous ressemble le plus : je m'en sers pour proposer une cible précise.`
            : `Conversation pour ${s.nom}. ${s.cibles.length} cible${s.cibles.length > 1 ? "s" : ""} existante${s.cibles.length > 1 ? "s" : ""}.`}
        </Bulle>
        {messages.map((m) => (
          <div key={m.id} className="space-y-3">
            <Bulle role={m.role}>{m.contenu}</Bulle>
            {m.role === "assistant" && (
              <p className="muted text-xs -mt-2">
                {(m.sources as string[]).length
                  ? <>Pages lues : {(m.sources as string[]).map((u, i) => <span key={u}>{i ? " · " : ""}<a className="underline" href={u} target="_blank" rel="noreferrer">{u.replace(/^https?:\/\/(www\.)?/, "")}</a></span>)}</>
                  : "Aucune page lue pour cette réponse."}
              </p>
            )}
            {m.proposition && <PropositionCarte id={m.id} p={m.proposition as Proposition} appliquee={m.appliquee_a} soc={soc} pilote={pilote} nomCible={nomCible} />}
          </div>
        ))}
      </div>

      {pilote ? <Saisie action={envoyer} recherche={id} premier={messages.length === 0} />
        : <p className="muted text-sm">Lecture seule : seul le responsable de la société converse avec le conseiller.</p>}
    </div>
  );
}

function Bulle({ role, children }: { role: string; children: React.ReactNode }) {
  const moi = role === "utilisateur";
  return (
    <div className={`max-w-[80%] rounded-xl px-4 py-3 text-sm whitespace-pre-wrap w-fit ${moi ? "ml-auto" : ""}`}
      style={{ background: moi ? "var(--accent-soft)" : "var(--surface)", border: moi ? "none" : "1px solid var(--border)" }}>
      {children}
    </div>
  );
}

function PropositionCarte({ id, p, appliquee, soc, pilote, nomCible }: {
  id: string; p: Proposition; appliquee: string | null; soc: string; pilote: boolean; nomCible: (c: string) => string;
}) {
  const ligne = (k: string, v: React.ReactNode) => v ? <div className="grid grid-cols-[9rem_1fr] gap-3"><dt className="muted">{k}</dt><dd className="text-2">{v}</dd></div> : null;
  const consignes = ETAPES_MODELE.filter(([k]) => p.sequence?.[k]?.trim());
  return (
    <article className="card p-5 text-sm space-y-4 border-l-4" style={{ borderLeftColor: "var(--accent)" }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="muted text-xs">{p.cible_existante ? `Modification de « ${nomCible(p.cible_existante)} »` : "Nouvelle cible proposée"}</div>
          <div className="font-semibold text-base">{p.nom || nomCible(p.cible_existante)}</div>
        </div>
        {p.volume != null && (
          <div className="text-right">
            <div className="text-xl font-bold tabular-nums">{p.volume.toLocaleString("fr-FR")}</div>
            <div className="muted text-xs">entreprises actives correspondent (SIRENE)</div>
          </div>
        )}
      </div>
      {p.description && <p className="text-2">{p.description}</p>}
      <dl className="space-y-1.5">
        {ligne("Codes NAF", p.naf.map((c) => `${c} ${libelle(c) ?? ""}`).join(" · "))}
        {ligne("Départements", p.departements.join(", "))}
        {ligne("Effectif", p.effectif_min || p.effectif_max ? `${p.effectif_min ? tranche(p.effectif_min) : "…"} à ${p.effectif_max ? tranche(p.effectif_max) : "…"} salariés` : "")}
        {ligne("Reconnaître", p.classes.map((c) => c.definition).join(" · "))}
        {ligne("Indices métier", p.indices_metier.join(", "))}
        {ligne("Constat cherché", p.constat_type)}
        {ligne("Offre d'entrée", p.offre_entree)}
        {ligne("Notation", p.grille.length ? p.grille.map((g) => `${g.critere} (+${g.points})`).join(" · ") : "")}
      </dl>
      {consignes.length > 0 && (
        <details>
          <summary className="cursor-pointer muted">Consignes de séquence ({consignes.length})</summary>
          <ul className="mt-2 space-y-1 text-2">{consignes.map(([k, titre]) => <li key={k}><strong>{titre}</strong> : {p.sequence[k]}</li>)}</ul>
        </details>
      )}
      {!!p.ecartes?.length && <p className="text-xs" style={{ color: "var(--danger)" }}>Corrigé par BH : {p.ecartes.join(" ; ")}.</p>}
      {p.volume === 0 && <p className="text-xs" style={{ color: "var(--danger)" }}>Aucune entreprise ne correspond : élargissez les codes, la zone ou la taille.</p>}
      {appliquee ? (
        <p className="flex items-center gap-2" style={{ color: "var(--ok)" }}>
          <CheckCircle2 size={16} /> Appliquée à <Link className="underline" href={`/s/${soc}/cibles/${appliquee}`}>{nomCible(appliquee)}</Link>
        </p>
      ) : pilote && (
        <form action={appliquerProposition} className="flex flex-wrap gap-2 items-center">
          <input type="hidden" name="message" value={id} />
          <button className="btn" type="submit">{p.cible_existante ? `Appliquer à « ${nomCible(p.cible_existante)} »` : "Créer cette cible"}</button>
          <span className="muted text-xs">Envoi et enrichissement restent fermés : vous les ouvrez dans la cible.</span>
        </form>
      )}
    </article>
  );
}
