import Link from "next/link";
import { ETATS, type LigneSuivi } from "@/server/suivi";
import { arreterSequence, retoucherMessage } from "../../actions";

const CLASSE: Record<string, string> = {
  interesse: "intéressé", pas_maintenant: "pas maintenant", mauvaise_personne: "mauvaise personne", objection: "objection", stop: "stop", a_lire: "à lire",
};
const ETAPE: Record<string, string> = { email: "Email", linkedin: "LinkedIn", telephone: "Appel" };
const STATUT: Record<string, string> = { a_valider: "à valider", valide: "validé", planifie: "planifié", envoye: "envoyé", echec: "échec" };
const date = (d: Date | string | null) => (d ? new Date(d).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", timeZone: "Europe/Paris" }) : "—");

/**
 * Suivi des prises de contact : une ligne par prospect, son état et son avancement ;
 * en dépliant, les messages de la séquence, retouchables tant qu'ils ne sont pas partis.
 */
export function Suivi({ soc, lignes, cibles, f }: {
  soc: string; lignes: LigneSuivi[]; cibles: { code: string; nom: string }[]; f: { cible?: string; etat?: string; q?: string };
}) {
  const parEtat = Object.fromEntries(ETATS.map(([e]) => [e, lignes.filter((l) => l.etat === e).length]));
  return (
    <section id="suivi" className="space-y-3 scroll-mt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-semibold">Prises de contact</h2>
          <p className="muted text-sm">{lignes.length} prospect{lignes.length > 1 ? "s" : ""} · cliquez une ligne pour voir et retoucher ses messages.</p>
        </div>
        <form className="flex flex-wrap gap-2 text-sm" action={`/s/${soc}#suivi`}>
          {cibles.length > 1 && (
            <select name="cible" defaultValue={f.cible ?? ""} className="input" style={{ width: "auto" }}>
              <option value="">Toutes les cibles</option>
              {cibles.map((c) => <option key={c.code} value={c.code}>{c.nom}</option>)}
            </select>
          )}
          <select name="etat" defaultValue={f.etat ?? ""} className="input" style={{ width: "auto" }}>
            <option value="">Tous les états</option>
            {ETATS.map(([e, l]) => <option key={e} value={e}>{l}</option>)}
          </select>
          <input name="q" defaultValue={f.q ?? ""} placeholder="Société, nom, email" className="input" style={{ width: "13rem" }} />
          <button className="pill" type="submit">Filtrer</button>
        </form>
      </div>

      {!f.etat && lignes.length > 0 && (
        <p className="flex flex-wrap gap-2 text-xs">
          {ETATS.filter(([e]) => parEtat[e]).map(([e, l]) => <span key={e} className="pill">{l} : {parEtat[e]}</span>)}
        </p>
      )}

      {lignes.length === 0 ? <p className="muted text-sm card p-5">Aucune prise de contact{f.etat || f.q || f.cible ? " pour ces filtres" : " pour l'instant"}.</p> : (
        <div className="card overflow-x-auto">
          <div className="min-w-[860px] text-sm">
            <div className="grid grid-cols-[2fr_1.4fr_1.2fr_0.8fr_0.8fr_0.8fr_1.2fr] gap-3 px-4 py-2 muted text-xs">
              <span>Prospect</span><span>Cible</span><span>État</span><span>Étape</span><span>Dernier envoi</span><span>Prochain</span><span>Réponse</span>
            </div>
            {lignes.map((l) => (
              <details key={l.id} className="border-t group" style={{ borderColor: "var(--border)" }}>
                <summary className="grid grid-cols-[2fr_1.4fr_1.2fr_0.8fr_0.8fr_0.8fr_1.2fr] gap-3 px-4 py-3 cursor-pointer items-center hover:bg-[var(--surface-2)] list-none">
                  <span className="min-w-0">
                    <span className="font-medium block truncate">{l.entreprise}</span>
                    <span className="muted text-xs block truncate">{l.contact}{l.email ? ` · ${l.email}` : ""}</span>
                  </span>
                  <span className="text-2 truncate" title={l.cible}>{l.cible}</span>
                  <span><Pastille etat={l.etat} /></span>
                  <span className="tabular-nums">
                    <Progression n={l.envoyes} total={l.total} /> <span className="muted text-xs">{ETAPE[l.canal] ?? l.canal}</span>
                  </span>
                  <span className="tabular-nums text-2">{date(l.dernier)}</span>
                  <span className="tabular-nums text-2">{date(l.prochain)}</span>
                  <span className="text-2">{l.reponse ? `${CLASSE[l.reponse] ?? l.reponse} · ${date(l.repondu_le)}` : l.stop_motif ? <span className="muted">{l.stop_motif}</span> : "—"}</span>
                </summary>
                <div className="px-4 pb-4 space-y-3" style={{ background: "var(--surface-2)" }}>
                  <div className="flex flex-wrap gap-3 pt-3 text-xs">
                    <Link href={`/s/${soc}/comptes/${l.siren}`} className="underline">Fiche du compte</Link>
                    {(l.etat === "en_cours" || l.etat === "planifiee") && (
                      <form action={arreterSequence}><input type="hidden" name="sequence" value={l.id} /><button className="underline" style={{ color: "var(--danger)" }} type="submit">Arrêter la séquence</button></form>
                    )}
                  </div>
                  {l.messages.map((m) => {
                    const modifiable = ["a_valider", "valide", "planifie"].includes(m.statut);
                    return (
                      <div key={m.id} className="card p-3 space-y-2">
                        <div className="flex flex-wrap gap-2 items-center text-xs">
                          <strong>{ETAPE[m.canal] ?? m.canal} J{m.etape}</strong>
                          <span className={`pill ${m.statut === "envoye" ? "pill-ok" : m.statut === "echec" ? "pill-off" : ""}`}>{STATUT[m.statut] ?? m.statut}{m.quand ? ` · ${date(m.quand)}` : ""}</span>
                        </div>
                        {modifiable ? (
                          <form action={retoucherMessage} className="space-y-2">
                            <input type="hidden" name="message" value={m.id} />
                            {m.objet !== null && <input className="input" name="objet" defaultValue={m.objet} aria-label="Objet" />}
                            <textarea className="input" name="corps" defaultValue={m.corps} rows={Math.min(10, Math.ceil(m.corps.length / 90) + 2)} aria-label="Message" />
                            <button className="pill" type="submit">Enregistrer la retouche</button>
                          </form>
                        ) : (
                          <>
                            {m.objet && <div className="font-medium">{m.objet}</div>}
                            <pre className="whitespace-pre-wrap text-2 font-sans">{m.corps}</pre>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </details>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function Pastille({ etat }: { etat: LigneSuivi["etat"] }) {
  const libelle = ETATS.find(([e]) => e === etat)?.[1] ?? etat;
  const style = etat === "repondu" ? "pill-ok" : etat === "arretee" ? "pill-off" : "";
  return <span className={`pill ${style}`} style={etat === "a_valider" ? { background: "var(--accent-soft)", color: "var(--accent)", borderColor: "transparent" } : undefined}>{libelle}</span>;
}

/** « 1/3 » et une barre de trois segments : l'étape atteinte se lit sans compter. */
function Progression({ n, total }: { n: number; total: number }) {
  if (!total) return <span className="muted">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5" title={`${n} message${n > 1 ? "s" : ""} envoyé${n > 1 ? "s" : ""} sur ${total}`}>
      <span className="inline-flex gap-0.5" aria-hidden>
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className="w-3 h-1.5 rounded-full" style={{ background: i < n ? "var(--accent)" : "var(--border)" }} />
        ))}
      </span>
      {n}/{total}
    </span>
  );
}
