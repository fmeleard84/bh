import Link from "next/link";
import { ArrowRight, Check, Hand, Loader2, TriangleAlert } from "lucide-react";
import { MAILLONS, VERDICT, type CanalChaine, type Cellule, type EtatMaillon } from "@/server/mkt/chaine";

const STYLE: Record<EtatMaillon, { cadre: string; icone: React.ReactNode | null }> = {
  fait: { cadre: "border-success/40 bg-success-soft/15", icone: <Check size={12} className="text-success" /> },
  a_vous: { cadre: "border-warning/60 bg-warning-soft/25", icone: <Hand size={12} className="text-warning" /> },
  en_cours: { cadre: "border-primary/40 bg-primary-soft/20", icone: <Loader2 size={12} className="animate-spin text-primary" /> },
  bloque: { cadre: "border-danger/50 bg-danger-soft/20", icone: <TriangleAlert size={12} className="text-danger" /> },
  vide: { cadre: "border-dashed border-border", icone: null },
};

function Case({ c }: { c: Cellule }) {
  const s = STYLE[c.etat];
  const corps = (
    <div className={`flex h-full flex-col rounded-lg border px-2.5 py-2 transition-colors ${s.cadre} ${c.lien ? "hover:border-primary/60" : ""}`}>
      <div className="flex items-center justify-between gap-1"><span className={`text-base font-semibold tabular-nums ${c.etat === "vide" ? "text-muted-foreground" : ""}`}>{c.valeur}</span>{s.icone}</div>
      <div className="line-clamp-2 text-[11px] leading-snug text-text-2">{c.detail}</div>
    </div>
  );
  return c.lien ? <Link href={c.lien} className="block h-full">{corps}</Link> : corps;
}

/**
 * Chaîne de valeur de la stratégie : une ligne par canal, une case par maillon (plan de l'équipe,
 * validation, diffusion, leads, résultat). Le maillon qui bloque est expliqué sous la ligne.
 */
export function ChaineValeur({ canaux, version }: { canaux: CanalChaine[]; version: number }) {
  return (
    <div className="space-y-3">
      <div className="hidden grid-cols-[minmax(150px,1.2fr)_repeat(5,minmax(0,1fr))] gap-2 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground md:grid">
        <span>Canal · stratégie v{version}</span>{MAILLONS.map((m, i) => <span key={m.cle} className="flex items-center gap-1">{i > 0 && <ArrowRight size={10} />}{m.titre}</span>)}
      </div>
      {canaux.map((c) => (
        <div key={c.canal} className="rounded-xl border border-border bg-card p-2">
          <div className="grid gap-2 md:grid-cols-[minmax(150px,1.2fr)_repeat(5,minmax(0,1fr))]">
            <div className="px-1.5 py-1">
              <div className="font-medium leading-snug">{c.canal}</div>
              <div className="text-[11px] text-muted-foreground">{c.budget_mensuel_eur ? `${c.budget_mensuel_eur.toLocaleString("fr-FR")} € / mois` : "sans budget"} · objectif {c.objectif_mensuel} / mois</div>
              <div className="line-clamp-1 text-[11px] text-muted-foreground" title={c.indicateur}>{c.indicateur}</div>
            </div>
            {MAILLONS.map((m) => (
              <div key={m.cle}>
                <div className="mb-0.5 text-[10px] text-muted-foreground md:hidden">{m.titre}</div>
                <Case c={c.cellules[m.cle]} />
              </div>
            ))}
          </div>
          {c.blocage && (
            <div className={`mt-2 flex flex-wrap items-center gap-2 rounded-lg px-3 py-1.5 text-xs ${c.blocage.maillon === "validation" && c.cellules.validation.etat === "a_vous" ? "bg-warning-soft/30" : "bg-danger-soft/20"}`}>
              <span className="font-medium">{({ plan: "Plan", validation: c.cellules.validation.etat === "a_vous" ? "À vous" : "Bloqué", diffusion: "Bloqué", leads: "Leads", resultat: "Dernière analyse" } as const)[c.blocage.maillon]} :</span>
              <span className="text-text-2">{c.blocage.texte}</span>
              {c.blocage.lien && <Link href={c.blocage.lien} className="ml-auto text-primary hover:underline">Y aller →</Link>}
            </div>
          )}
        </div>
      ))}
      <p className="px-1 text-[11px] text-muted-foreground">Chaque case mène à l'écran concerné. Verdicts de la dernière analyse : {Object.values(VERDICT).join(", ")}.</p>
    </div>
  );
}
