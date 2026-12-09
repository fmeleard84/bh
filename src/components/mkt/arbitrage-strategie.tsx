"use client";

import { createContext, useActionState, useContext, useEffect, useState } from "react";
import { Check, CircleAlert, Loader2, PencilLine, Scale, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { deciderStrategieAction, type EtatFormulaire } from "@/app/(app)/mkt-actions";
import type { Point } from "@/server/mkt/arbitrages";

/**
 * Arbitrage d'une stratégie : les points à trancher (choix, montants, accords) et les retouches
 * demandées section par section se rassemblent en une seule demande au stratège. Sans rien à
 * changer, le propriétaire valide. Le texte envoyé est montré avant l'envoi.
 */
type Reponse = { choix?: number; montant?: string; accord?: boolean; precision?: string };
type Etat = {
  reponses: Record<string, Reponse>; setReponse: (id: string, r: Reponse | null) => void;
  retouches: Record<string, string>; setRetouche: (section: string, t: string | null) => void;
};
const Ctx = createContext<Etat | null>(null);
const useArbitrage = () => useContext(Ctx)!;

export function ArbitrageFournisseur({ children }: { children: React.ReactNode }) {
  const [reponses, setR] = useState<Record<string, Reponse>>({});
  const [retouches, setT] = useState<Record<string, string>>({});
  const setReponse = (id: string, r: Reponse | null) => setR((x) => { const y = { ...x }; if (r) y[id] = r; else delete y[id]; return y; });
  const setRetouche = (s: string, t: string | null) => setT((x) => { const y = { ...x }; if (t === null) delete y[s]; else y[s] = t; return y; });
  return <Ctx.Provider value={{ reponses, setReponse, retouches, setRetouche }}>{children}</Ctx.Provider>;
}

const zone = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:border-primary focus:outline-none";

/** Bouton « Retoucher » d'une section : ouvre une zone de texte, la retouche rejoint la demande. */
export function Retoucher({ section, aide, actif }: { section: string; aide: string; actif: boolean }) {
  const { retouches, setRetouche } = useArbitrage();
  const t = retouches[section];
  if (!actif) return null;
  if (t === undefined) return <button type="button" onClick={() => setRetouche(section, "")} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"><PencilLine size={12} /> Retoucher</button>;
  return (
    <div className="mt-3 w-full space-y-1.5 rounded-lg border border-primary/40 bg-primary-soft/20 p-3">
      <div className="text-xs font-medium text-primary">Votre retouche : {section.toLowerCase()}</div>
      <textarea autoFocus rows={2} className={zone} value={t} onChange={(e) => setRetouche(section, e.target.value)} placeholder={aide} />
      <div className="flex justify-between text-[11px] text-muted-foreground"><span>Elle rejoint votre demande (« Votre décision »).</span><button type="button" onClick={() => setRetouche(section, null)} className="hover:text-foreground">Retirer</button></div>
    </div>
  );
}

/** Texte d'une réponse, tel qu'il partira au stratège (null : pas de demande de changement). */
function consigne(p: Point, r: Reponse | undefined): string | null {
  if (!r) return null;
  const s = p.saisie;
  let t: string | null = null;
  if (s.type === "montant" && r.montant?.trim()) t = s.consigne.replace("{v}", Number(r.montant.replace(/\s/g, "").replace(",", ".")).toLocaleString("fr-FR"));
  if (s.type === "choix" && r.choix !== undefined) t = s.options[r.choix]?.consigne ?? null;
  if (s.type === "accord" && r.accord === false) t = `${s.consigne_desaccord}${r.precision?.trim() ?? ""}`.trim();
  if (t && s.type !== "accord" && r.precision?.trim()) t += ` ${r.precision.trim()}`;
  return t;
}

function CartePoint({ p, n, actif }: { p: Point; n: number; actif: boolean }) {
  const { reponses, setReponse } = useArbitrage();
  const r = reponses[p.id] ?? {};
  const fait = consigne(p, reponses[p.id]) !== null || r.accord === true;
  const maj = (x: Partial<Reponse>) => setReponse(p.id, { ...r, ...x });
  const bloquant = p.gravite === "bloquant";
  return (
    <li className={`rounded-lg border p-3 ${fait ? "border-success/40" : bloquant ? "border-danger/50 bg-danger-soft/10" : "border-warning/40"}`}>
      <div className="flex items-start gap-2">
        <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${fait ? "bg-success text-white" : bloquant ? "bg-danger text-white" : "bg-warning-soft text-warning"}`}>{fait ? <Check size={12} /> : n}</span>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="text-sm font-medium leading-snug">{p.titre}{bloquant && !fait && <span className="ml-1.5 text-[11px] font-normal text-danger">bloque la stratégie</span>}</div>
          {/* Point traité : l'explication se replie, la colonne reste courte. */}
          {!fait && <p className="text-xs leading-relaxed text-text-2">{p.explication}</p>}
          {!fait && p.actuel && <p className="text-[11px] text-muted-foreground">Aujourd'hui, {p.actuel}.</p>}
          {actif && p.saisie.type === "montant" && (
            <label className="flex items-center gap-2 pt-1">
              <span className="sr-only">{p.saisie.libelle}</span>
              <input inputMode="decimal" className={`${zone} max-w-40 tabular-nums`} placeholder={p.saisie.libelle.split(" ")[0] === "Plafond" ? "ex. 500" : "ex. 3 000"}
                value={r.montant ?? ""} onChange={(e) => maj({ montant: e.target.value.replace(/[^\d\s,.]/g, "") })} />
              <span className="text-xs text-muted-foreground">{p.saisie.unite}</span>
            </label>
          )}
          {actif && p.saisie.type === "choix" && (
            <div className="flex flex-col gap-1.5 pt-1">{p.saisie.options.map((o, i) => (
              <button key={i} type="button" onClick={() => maj({ choix: r.choix === i ? undefined : i })}
                className={`rounded-md border px-3 py-1.5 text-left text-xs transition-colors ${r.choix === i ? "border-primary bg-primary-soft font-medium text-primary" : "border-border text-text-2 hover:border-primary/50"}`}>{o.libelle}</button>
            ))}</div>
          )}
          {actif && p.saisie.type === "accord" && (
            <div className="flex gap-1.5 pt-1">
              <button type="button" onClick={() => maj({ accord: r.accord === true ? undefined : true })} className={`rounded-md border px-3 py-1 text-xs ${r.accord === true ? "border-success bg-success-soft text-success" : "border-border text-text-2 hover:border-success/50"}`}>D'accord, on avance</button>
              <button type="button" onClick={() => maj({ accord: r.accord === false ? undefined : false })} className={`rounded-md border px-3 py-1 text-xs ${r.accord === false ? "border-warning bg-warning-soft text-warning" : "border-border text-text-2 hover:border-warning/50"}`}>À revoir</button>
            </div>
          )}
          {actif && (r.choix !== undefined || r.accord === false || (p.saisie.type === "montant" && r.montant)) && (
            <input className={zone} placeholder={r.accord === false ? "Ce qu'il faut revoir…" : "Précision (facultatif)"} value={r.precision ?? ""} onChange={(e) => maj({ precision: e.target.value })} />
          )}
        </div>
      </div>
    </li>
  );
}

/** Colonne de décision : points à trancher, puis le bouton qui convient (valider, ou envoyer les changements). */
export function PanneauDecision({ strategieId, statut, budget, points, gerer, estDerniere }: {
  strategieId: string; statut: string; budget: string; points: Point[]; gerer: boolean; estDerniere: boolean;
}) {
  const { reponses, retouches, setReponse, setRetouche } = useArbitrage();
  const [etat, action, enCours] = useActionState<EtatFormulaire, FormData>(deciderStrategieAction, {});
  const [autre, setAutre] = useState("");
  const [refus, setRefus] = useState(false);
  const decidable = gerer && estDerniere && ["proposee", "non_aboutie", "validee"].includes(statut);
  useEffect(() => { if (etat.envoye) { for (const p of points) setReponse(p.id, null); for (const s of Object.keys(retouches)) setRetouche(s, null); setAutre(""); } }, [etat.envoye]); // eslint-disable-line react-hooks/exhaustive-deps

  const lignes = [
    ...points.map((p) => consigne(p, reponses[p.id])).filter((x): x is string => !!x),
    ...Object.entries(retouches).filter(([, t]) => t.trim()).map(([s, t]) => `${s} : ${t.trim()}`),
    ...(autre.trim() ? [autre.trim()] : []),
  ];
  const commentaire = lignes.map((l) => `- ${l}`).join("\n");
  const bloquants = points.filter((p) => p.gravite === "bloquant" && consigne(p, reponses[p.id]) === null).length;
  const restants = points.filter((p) => consigne(p, reponses[p.id]) === null && reponses[p.id]?.accord !== true).length;

  return (
    <div className="space-y-4">
      {points.length > 0 && (
        <section className="space-y-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><Scale size={15} className="text-warning" /> À trancher par vous{restants ? <span className="rounded-full bg-warning-soft px-2 text-xs text-warning">{restants}</span> : <Check size={14} className="text-success" />}</h2>
          <ol className="space-y-2">{points.map((p, i) => <CartePoint key={p.id} p={p} n={i + 1} actif={decidable} />)}</ol>
        </section>
      )}

      {decidable && (
        <form action={action} className="sticky bottom-0 space-y-3 rounded-xl border border-border bg-card p-4 shadow-[0_-16px_24px_var(--c-bg)]">
          <input type="hidden" name="strategie" value={strategieId} />
          <input type="hidden" name="commentaire" value={refus ? autre : commentaire} />
          <div className="text-sm font-semibold">Votre décision</div>
          <textarea rows={2} className={zone} value={autre} onChange={(e) => setAutre(e.target.value)}
            placeholder={refus ? "Pourquoi (facultatif)" : "Autre chose à dire au stratège (facultatif)"} />
          {!refus && lignes.length > 0 && (
            <div className="rounded-md bg-background/60 p-2.5 text-xs">
              <div className="mb-1 font-medium text-text-2">Ce qui partira au stratège ({lignes.length}) :</div>
              <ul className="list-disc space-y-0.5 pl-4 text-text-2">{lignes.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </div>
          )}
          {refus ? (
            <div className="flex flex-wrap gap-2">
              <Button name="decision" value="refuser" variant="danger" disabled={enCours}><X /> Confirmer le refus</Button>
              <Button type="button" variant="ghost" onClick={() => setRefus(false)}>Annuler</Button>
            </div>
          ) : lignes.length > 0 ? (
            <Button name="decision" value={statut === "validee" ? "revoir" : "modifier"} disabled={enCours} className="w-full">
              {enCours ? <Loader2 className="animate-spin" /> : <Send />} {statut === "validee" ? "Demander une nouvelle version" : `Envoyer ${lignes.length > 1 ? `ces ${lignes.length} changements` : "ce changement"} au stratège`}
            </Button>
          ) : statut === "proposee" ? (
            <Button name="decision" value="valider" disabled={enCours} className="w-full">{enCours ? <Loader2 className="animate-spin" /> : <Check />} Valider la stratégie ({budget}/mois)</Button>
          ) : (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><CircleAlert size={13} className="mt-0.5 shrink-0" />
              {statut === "validee" ? "Pour une nouvelle version : retouchez une section ou écrivez ce qui a changé." : bloquants ? "Répondez au point qui bloque (ou écrivez ce qu'il faut changer) : le stratège refera la stratégie avec." : "Écrivez ce qu'il faut changer : le stratège refera la stratégie avec."}</p>
          )}
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {statut === "proposee" && !lignes.length && "Valider fixe les plafonds mensuels par canal. Aucune dépense n'est engagée sans votre accord, campagne par campagne. "}
            {lignes.length > 0 && statut !== "validee" && "Le stratège rédige une nouvelle version avec vos changements : une dizaine de minutes. "}
            {statut === "validee" && "Cette version reste en vigueur jusqu'à ce que vous validiez la suivante. "}
            {statut === "proposee" && !refus && <button type="button" onClick={() => setRefus(true)} className="underline hover:text-foreground">Refuser la stratégie</button>}
          </p>
          {etat.erreur && <p className="text-sm text-danger">{etat.erreur}</p>}
        </form>
      )}
    </div>
  );
}
