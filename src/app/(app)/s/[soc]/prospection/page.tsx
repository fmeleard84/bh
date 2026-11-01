import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/server/auth";
import { asUser } from "@/server/db";
import { cartesLignes } from "@/server/cartes";
import { societe } from "@/server/societe";
import { suivi } from "@/server/suivi";
import { ecarter, regenerer, reponseTraitee, tacheFaite, valider } from "../../../actions";
import { CarteLigne } from "../../../carte-ligne";
import { Suivi } from "../suivi";

export const dynamic = "force-dynamic";

const ETAPE: Record<number, string> = { 0: "J0", 2: "J2", 3: "J3", 7: "J7", 14: "J14" };
const TACHE: Record<string, string> = {
  linkedin_invitation: "Invitation LinkedIn", linkedin_message: "Message LinkedIn", appel: "Appel", courrier: "Courrier", repondre: "Répondre",
};

/**
 * Tableau de bord d'une société. En tête, une carte par cible (ce qui attend un humain,
 * ce que BH fait seul, l'évolution) ; puis les décisions préparées, dans l'ordre où elles
 * rapportent : réponses, tâches du jour, séquences à valider ; enfin le suivi de toutes
 * les prises de contact. Une section vide n'est pas affichée.
 */
export default async function TableauDeBord({ params, searchParams }: {
  params: Promise<{ soc: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ soc }, sp] = await Promise.all([params, searchParams]);
  const user = await requireUser();
  const s = await societe(user.id, soc);
  if (!s) notFound();
  const codes = s.cibles.map((c) => c.code);
  const f = { cible: sp.cible || undefined, etat: sp.etat || undefined, q: sp.q?.trim() || undefined };
  const { cartes, reponses, taches, brouillons, contacts } = await asUser(user.id, async (sql) => ({
    cartes: await cartesLignes(sql, soc),
    reponses: await sql`select * from hub.v_a_traiter where ligne_code = any(${codes}) limit 50`,
    taches: await sql`
      select t.*, e.nom as entreprise, ct.prenom, ct.nom, ct.linkedin_url,
             coalesce(ct.telephone_mobile, ct.telephone_fixe, e.telephone) as telephone
      from hub.taches t join hub.entreprises e on e.siren = t.siren left join hub.contacts ct on ct.id = t.contact_id
      where t.fait_le is null and t.echeance < now() + interval '1 day' and t.ligne_code = any(${codes})
      order by t.echeance limit 50`,
    brouillons: await sql`select * from hub.v_brouillons where ligne_code = any(${codes}) limit 50`,
    contacts: await suivi(sql, codes, f),
  }));

  return (
    <div className="space-y-8">
      <header>
        <div className="muted text-sm">{s.nom}</div>
        <h1 className="text-2xl font-bold">Tableau de bord</h1>
        <p className="muted text-sm">BH travaille seul ; ici, ce qui attend une décision, puis l'avancement de chaque prise de contact.</p>
      </header>

      {cartes.length === 0 ? (
        <p className="card p-5 text-sm">Aucune cible pour l'instant. <Link className="underline" href={`/s/${soc}/recherches`}>Expliquez votre besoin au conseiller</Link> : il propose les cibles, vous validez.</p>
      ) : cartes.length === 1 ? <CarteLigne c={cartes[0]} large /> : (
        <section className="grid gap-4 xl:grid-cols-2 items-start">{cartes.map((c) => <CarteLigne key={c.code} c={c} />)}</section>
      )}

      {/* ─── Réponses ─────────────────────────────────────────────── */}
      {reponses.length > 0 && <section id="reponses" className="space-y-3 scroll-mt-4">
        <h2 className="font-semibold">Réponses</h2>
        {reponses.map((r) => (
          <article key={r.id} className="card p-5 text-sm space-y-2">
            <div className="flex flex-wrap gap-2 items-center">
              <span className="pill">{r.classe_reponse}</span>
              <Link href={`/s/${soc}/comptes/${r.siren}`} className="font-semibold hover:underline">{r.entreprise}</Link>
              <span className="muted">{r.prenom} {r.nom}</span>
            </div>
            <p className="text-2">{r.resume}</p>
            {r.brouillon_reponse && (
              <details>
                <summary className="cursor-pointer muted">Réponse préparée</summary>
                <pre className="whitespace-pre-wrap mt-2 p-3 rounded-lg" style={{ background: "var(--surface-2)" }}>{r.brouillon_reponse}</pre>
              </details>
            )}
            <form action={reponseTraitee} className="flex gap-2">
              <input type="hidden" name="echange" value={r.id} />
              <button name="issue" value="opportunite" className="btn">Opportunité</button>
              <button name="issue" value="traite" className="pill">Traitée</button>
            </form>
          </article>
        ))}
      </section>}

      {/* ─── Tâches ───────────────────────────────────────────────── */}
      {taches.length > 0 && <section id="taches" className="space-y-3 scroll-mt-4">
        <h2 className="font-semibold">Tâches du jour</h2>
        {taches.map((t) => (
          <article key={t.id} className="card p-5 text-sm space-y-2">
            <div className="flex flex-wrap gap-2 items-center">
              <span className="pill">{TACHE[t.type] ?? t.type}</span>
              <Link href={`/s/${soc}/comptes/${t.siren}`} className="font-semibold hover:underline">{t.entreprise}</Link>
              <span className="muted">{t.prenom} {t.nom}</span>
              {t.type.startsWith("linkedin") && t.linkedin_url && <a className="underline" href={t.linkedin_url} target="_blank" rel="noreferrer">profil</a>}
              {t.type === "appel" && t.telephone && <a className="underline" href={`tel:${t.telephone.replace(/\s/g, "")}`}>{t.telephone}</a>}
            </div>
            <pre className="whitespace-pre-wrap p-3 rounded-lg" style={{ background: "var(--surface-2)" }}>{t.contenu}</pre>
            <form action={tacheFaite} className="flex flex-wrap gap-2">
              <input type="hidden" name="tache" value={t.id} />
              <button name="resultat" value="fait" className="btn">Fait</button>
              <button name="resultat" value="sans suite" className="pill">Sans suite</button>
            </form>
          </article>
        ))}
      </section>}

      {/* ─── Séquences à valider : une ligne chacune, dépliée pour relire ─── */}
      {brouillons.length > 0 && <section id="brouillons" className="space-y-3 scroll-mt-4">
        <div>
          <h2 className="font-semibold">Séquences à valider ({brouillons.length})</h2>
          <p className="muted text-sm">Dépliez, relisez, retouchez si besoin, validez : BH planifie l'envoi dans la fenêtre 8 h - 18 h et crée les tâches LinkedIn et appel.</p>
        </div>
        <div className="card divide-y" style={{ borderColor: "var(--border)" }}>
          {brouillons.map((b) => {
            const msgs = b.messages as { id: string; etape: number; objet: string | null; corps: string; controle: { ok?: boolean; defauts?: string[] } }[];
            const defauts = msgs.filter((m) => m.controle?.ok === false).length;
            return (
              <details key={b.sequence_id} className="text-sm" style={{ borderColor: "var(--border)" }}>
                <summary className="flex flex-wrap gap-2 items-center px-4 py-3 cursor-pointer hover:bg-[var(--surface-2)]">
                  <span className="font-semibold">{b.entreprise}</span>
                  <span className="muted">{b.prenom} {b.nom}{b.email ? ` · ${b.email}` : ""}</span>
                  <span className="pill">{b.gabarit}</span>
                  {b.score_total != null && <span className="pill pill-ok">{b.score_total}</span>}
                  {defauts > 0 && <span className="pill pill-off">{defauts} message{defauts > 1 ? "s" : ""} hors gabarit</span>}
                  <span className="muted ml-auto text-xs">{msgs[0]?.objet ?? ""}</span>
                </summary>
                <form action={valider} className="space-y-3 px-4 pb-4 pt-1">
                  <input type="hidden" name="sequence" value={b.sequence_id} />
                  <Link href={`/s/${soc}/comptes/${b.siren}`} className="underline muted text-xs">Fiche du compte et constats</Link>
                  {msgs.map((m) => (
                    <div key={m.id} className="space-y-1">
                      <div className="flex gap-2 items-center">
                        <strong>{ETAPE[m.etape] ?? `J${m.etape}`}</strong>
                        {m.controle?.ok === false && <span className="pill pill-off">{m.controle.defauts?.join(" · ")}</span>}
                      </div>
                      {m.objet !== null && <input className="input" name={`objet:${m.id}`} defaultValue={m.objet} />}
                      <textarea className="input" name={`corps:${m.id}`} defaultValue={m.corps} rows={Math.min(10, Math.ceil(m.corps.length / 90) + 1)} />
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <button className="btn" type="submit">Valider la séquence</button>
                    <button formAction={regenerer} className="pill" type="submit">Régénérer</button>
                    <button formAction={ecarter} className="pill" type="submit">Écarter ce compte</button>
                  </div>
                </form>
              </details>
            );
          })}
        </div>
      </section>}

      <Suivi soc={soc} lignes={contacts} cibles={s.cibles} f={f} />
    </div>
  );
}
