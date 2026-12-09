"use client";

import { useActionState, useEffect, useState } from "react";
import { Check, ChevronDown, CircleHelp, Loader2, PencilLine, SendHorizontal, Scale, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { repondreAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";

type Q = { id: string; texte: string; de: string; choix?: string[]; multiple?: boolean };
type C = { cle: string; libelle: string; valeur: string; etat: "partiel" | "manquant" };

const zone = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/60 focus:shadow-[0_0_0_3px_var(--c-primary-soft)]";

/**
 * Tout ce que le directeur attend de vous, dans un seul formulaire : ses questions (répondre),
 * ses hypothèses (confirmer ou corriger) et les trous du profil (compléter). Rien n'est obligatoire :
 * une question laissée vide reste ouverte, « Je ne sais pas » est une réponse. Un seul envoi, un seul tour du directeur.
 */
export function VosReponses({ departementId, questions, hypotheses, champs, jetonInitial, desactive }: {
  departementId: string; questions: Q[]; hypotheses: string[]; champs: C[]; jetonInitial: string; desactive?: boolean;
}) {
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(repondreAction, {});
  const [jeton, setJeton] = useState(jetonInitial);
  const [rep, setRep] = useState<Record<string, string>>({});
  // Réponses rapides choisies (Oui / Non, ou options de la question) ; la zone de texte précise.
  const [sel, setSel] = useState<Record<string, string[]>>({});
  const reponseDe = (id: string) => [(sel[id] ?? []).join(", "), (rep[id] ?? "").trim()].filter(Boolean).join(". ");
  const basculer = (q: Q, c: string) => {
    const avant = sel[q.id] ?? [];
    setSel({ ...sel, [q.id]: avant.includes(c) ? avant.filter((x) => x !== c) : q.multiple ? [...avant, c] : [c] });
  };
  const [verdicts, setVerdicts] = useState<Record<number, "juste" | "faux" | undefined>>({});
  const [corr, setCorr] = useState<Record<number, string>>({});
  const [comp, setComp] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!etat.envoye) return;
    setJeton(crypto.randomUUID());
    if (!etat.erreur) { setRep({}); setSel({}); setVerdicts({}); setCorr({}); setComp({}); }
  }, [etat]);

  const nReponses = questions.filter((q) => reponseDe(q.id)).length;
  const nVerdicts = Object.values(verdicts).filter(Boolean).length;
  const nComp = Object.values(comp).filter((x) => x.trim()).length;
  const total = nReponses + nVerdicts + nComp;

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="departement" value={departementId} />
      <input type="hidden" name="jeton" value={jeton} />

      {questions.length > 0 && (
        <section className="space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><CircleHelp size={15} className="text-warning" /> Répondre · {questions.length} question{questions.length > 1 ? "s" : ""}
            <span className="font-normal text-muted-foreground">— une estimation suffit ; laissez vide ce que vous préférez garder pour plus tard</span></h3>
          <ol className="space-y-3">
            {questions.map((q, i) => (
              <li key={q.id} className="rounded-lg border border-border bg-background/40 p-3">
                <input type="hidden" name="q_texte" value={q.texte} />
                <div className="mb-2 flex gap-2 text-sm">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-warning-soft text-[11px] font-semibold text-warning">{i + 1}</span>
                  <div className="min-w-0">
                    <div className="leading-snug">{q.texte}</div>
                    {q.de !== "Directeur" && <div className="mt-0.5 text-[11px] text-muted-foreground">Question de : {q.de} (son travail attend votre réponse)</div>}
                  </div>
                </div>
                <input type="hidden" name="q_reponse" value={reponseDe(q.id)} />
                {!!q.choix?.length && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {q.choix.map((c) => {
                      const actif = (sel[q.id] ?? []).includes(c);
                      return <button key={c} type="button" onClick={() => basculer(q, c)} disabled={desactive}
                        className={`rounded-full border px-3 py-1 text-xs transition-colors ${actif ? "border-primary bg-primary-soft font-medium text-primary" : "border-border text-text-2 hover:border-primary/50 hover:text-foreground"}`}>{actif && <Check size={11} className="mr-1 inline" />}{c}</button>;
                    })}
                    {q.multiple && <span className="self-center text-[11px] text-muted-foreground">plusieurs choix possibles</span>}
                  </div>
                )}
                <textarea rows={q.choix?.length ? 1 : 2} className={zone} value={rep[q.id] ?? ""} disabled={desactive}
                  onChange={(e) => setRep({ ...rep, [q.id]: e.target.value })} placeholder={q.choix?.length ? "Précisez si besoin…" : "Votre réponse…"} />
                <div className="mt-1.5 flex gap-3">
                  <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => { setSel({ ...sel, [q.id]: [] }); setRep({ ...rep, [q.id]: "Je ne sais pas." }); }}>Je ne sais pas</button>
                  {reponseDe(q.id) && <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => { setSel({ ...sel, [q.id]: [] }); setRep({ ...rep, [q.id]: "" }); }}>Effacer</button>}
                  {reponseDe(q.id) && <span className="ml-auto text-[11px] text-success">prête</span>}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {hypotheses.length > 0 && (
        <details className="group rounded-lg border border-border" open={!questions.length}>
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-sm font-semibold">
            <Scale size={15} className="text-violet" /> Confirmer ou corriger · {hypotheses.length} hypothèse{hypotheses.length > 1 ? "s" : ""} du directeur
            <span className="font-normal text-muted-foreground">— ce qu'il suppose sans preuve ; dites-lui si c'est faux</span>
            <ChevronDown size={14} className="ml-auto transition-transform group-open:rotate-180" />
          </summary>
          <ul className="space-y-2 border-t border-border p-3">
            {hypotheses.map((h, i) => (
              <li key={i} className="rounded-md bg-background/40 p-2.5 text-sm">
                <input type="hidden" name="h_texte" value={h} />
                <input type="hidden" name="h_verdict" value={verdicts[i] ?? ""} />
                <p className="leading-snug text-text-2">{h}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" variant={verdicts[i] === "juste" ? "secondary" : "outline"} onClick={() => setVerdicts({ ...verdicts, [i]: verdicts[i] === "juste" ? undefined : "juste" })}><Check /> C'est juste</Button>
                  <Button type="button" size="sm" variant={verdicts[i] === "faux" ? "danger" : "outline"} onClick={() => setVerdicts({ ...verdicts, [i]: verdicts[i] === "faux" ? undefined : "faux" })}><X /> C'est faux</Button>
                </div>
                <input type="hidden" name="h_correction" value={verdicts[i] === "faux" ? corr[i] ?? "" : ""} />
                {verdicts[i] === "faux" && <input className={`${zone} mt-2`} placeholder="Ce qui est vrai (facultatif)…" value={corr[i] ?? ""} onChange={(e) => setCorr({ ...corr, [i]: e.target.value })} />}
              </li>
            ))}
          </ul>
        </details>
      )}

      {champs.length > 0 && (
        <details className="group rounded-lg border border-border" open={!questions.length && !hypotheses.length}>
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-sm font-semibold">
            <PencilLine size={15} className="text-primary" /> Compléter le profil · {champs.length} élément{champs.length > 1 ? "s" : ""} inconnu{champs.length > 1 ? "s" : ""}
            <span className="font-normal text-muted-foreground">— facultatif</span>
            <ChevronDown size={14} className="ml-auto transition-transform group-open:rotate-180" />
          </summary>
          <ul className="space-y-3 border-t border-border p-3">
            {champs.map((c) => (
              <li key={c.cle} className="text-sm">
                <input type="hidden" name="c_champ" value={c.libelle} />
                <div className="mb-1 flex items-baseline justify-between gap-2"><span className="font-medium">{c.libelle}</span><span className={`text-[11px] ${c.etat === "manquant" ? "text-warning" : "text-muted-foreground"}`}>{c.etat === "manquant" ? "inconnu" : "partiel"}</span></div>
                {c.valeur && <p className="mb-1 text-xs text-muted-foreground">Aujourd'hui : {c.valeur}</p>}
                <input name="c_texte" className={zone} value={comp[c.cle] ?? ""} onChange={(e) => setComp({ ...comp, [c.cle]: e.target.value })} placeholder="Ce que vous pouvez en dire…" />
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="sticky bottom-3 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-elevated/95 px-3 py-2.5 shadow-lg backdrop-blur">
        <span className="min-w-0 flex-1 text-sm text-text-2">
          {etat.erreur ? <span className="text-danger">{etat.erreur}</span>
            : total ? `${total} élément${total > 1 ? "s" : ""} prêt${total > 1 ? "s" : ""} : le directeur les lira ensemble et mettra le profil à jour.`
            : "Répondez à ce que vous pouvez, puis envoyez : rien n'est obligatoire."}
        </span>
        <Button type="submit" disabled={enCours || desactive || !total}>{enCours ? <Loader2 className="animate-spin" /> : <SendHorizontal />} Envoyer au directeur</Button>
      </div>
    </form>
  );
}
