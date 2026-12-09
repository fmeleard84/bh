import Link from "next/link";
import { ArrowRight, Check, CircleHelp, Loader2, Megaphone, MessageCircle, Target, UserCheck } from "lucide-react";
import type { Activite, Phase } from "@/server/mkt/activite";
import { PHASES } from "@/server/mkt/activite";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const heure = (d: Date) => new Intl.DateTimeFormat("fr-FR", { timeStyle: "short", timeZone: "Europe/Paris" }).format(d);
function ilYa(d: Date | null): string {
  if (!d) return "";
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  return s < 60 ? `il y a ${s} s` : `il y a ${Math.round(s / 60)} min`;
}
const rang = (p: Phase) => (p === "terminee" ? 99 : p === "attente" ? -1 : PHASES.findIndex((x) => x.cle === p));

/** Étapes d'une mission : faites, en cours, à venir. */
function Etapes({ phase }: { phase: Phase }) {
  const r = rang(phase);
  return (
    <ol className="flex items-center gap-1.5">
      {PHASES.map((p, i) => (
        <li key={p.cle} className="flex items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${i < r ? "bg-success-soft text-success" : i === r ? "bg-primary-soft text-primary" : "bg-muted text-muted-foreground"}`}>
            {i < r ? <Check size={11} /> : i === r ? <Loader2 size={11} className="animate-spin" /> : null}{p.libelle}
          </span>
          {i < PHASES.length - 1 && <span className="h-px w-2 bg-border" />}
        </li>
      ))}
    </ol>
  );
}

/**
 * Activité en direct d'une direction : d'abord ce qui attend le propriétaire, puis ce que font
 * le directeur et ses spécialistes, avec une fin estimée. Rafraîchi par la page tant que ça travaille.
 */
export function ActiviteEnDirect({ a: brut, soc, compact, sansAttente }: { a: Activite; soc: string; compact?: boolean; sansAttente?: boolean }) {
  // Sur la vue d'ensemble, le parcours affiche déjà ce qui attend le propriétaire : ici, seulement le travail de l'équipe.
  const a: Activite = sansAttente ? { ...brut, attend: null, attend_proprietaire: false } : brut;
  const travaille = a.directeur_travaille || a.en_cours > 0;
  if (!travaille && !a.attend_proprietaire && !a.missions.length) return null;
  return (
    <section className={`overflow-hidden rounded-xl border bg-card ${travaille ? "border-primary/40 shadow-[0_0_30px_var(--c-primary-soft)]" : "border-border"}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
        <div className="flex items-center gap-2.5">
          <span className="relative flex size-2.5">
            {travaille && <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60" />}
            <span className={`relative inline-flex size-2.5 rounded-full ${travaille ? "bg-primary" : a.attend_proprietaire ? "bg-warning" : "bg-muted-foreground"}`} />
          </span>
          <h2 className="font-semibold">{travaille ? "Votre direction marketing travaille" : a.attend === "strategie" ? "Une stratégie attend votre décision" : a.attend === "depense" ? "Une campagne attend votre approbation de dépense" : a.attend === "calendrier" ? "Le calendrier éditorial attend votre approbation" : a.attend === "profil" ? "Le profil attend votre validation" : a.attend_proprietaire ? "Votre directeur attend vos réponses" : "Travaux de l'équipe"}</h2>
        </div>
        {a.fin_estimee && <span className="text-sm text-muted-foreground">fin estimée vers <span className="font-medium text-foreground">{heure(a.fin_estimee)}</span></span>}
      </header>

      {a.attend === "strategie" && (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-warning-soft/40 px-5 py-4">
          <Target size={18} className="shrink-0 text-warning" />
          <div className="min-w-0 flex-1 text-sm"><div className="font-medium">Le directeur vous soumet sa stratégie</div><div className="text-text-2">Canaux, budget mensuel, entonnoir chiffré : validez, demandez des modifications ou refusez.</div></div>
          <Button asChild size="sm"><Link href={`/s/${soc}/strategie`}><Target /> Voir la stratégie</Link></Button>
        </div>
      )}
      {a.attend === "calendrier" && (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-warning-soft/40 px-5 py-4">
          <MessageCircle size={18} className="shrink-0 text-warning" />
          <div className="min-w-0 flex-1 text-sm"><div className="font-medium">Le Responsable éditorial propose un calendrier</div><div className="text-text-2">Sujets, angles et formats reliés à la stratégie : cochez ceux à commander à la Rédaction.</div></div>
          <Button asChild size="sm"><Link href={`/s/${soc}/contenus`}><ArrowRight /> Voir le calendrier</Link></Button>
        </div>
      )}
      {a.attend === "depense" && (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-warning-soft/40 px-5 py-4">
          <Megaphone size={18} className="shrink-0 text-warning" />
          <div className="min-w-0 flex-1 text-sm"><div className="font-medium">Une campagne publicitaire est proposée</div><div className="text-text-2">Ciblage, créations, budget et règles d'arrêt : rien n'est dépensé sans votre approbation.</div></div>
          <Button asChild size="sm"><Link href={`/s/${soc}/campagnes`}><Megaphone /> Voir la campagne</Link></Button>
        </div>
      )}
      {a.attend === "profil" && (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-warning-soft/40 px-5 py-4">
          <UserCheck size={18} className="shrink-0 text-warning" />
          <div className="min-w-0 flex-1 text-sm"><div className="font-medium">Le directeur a ce qu'il lui faut</div><div className="text-text-2">Relisez le profil de l'entreprise et validez-le : il lancera alors la stratégie.</div></div>
          <Button asChild size="sm"><Link href={`/s/${soc}/direction`}><UserCheck /> Valider le profil</Link></Button>
        </div>
      )}
      {a.attend === "reponse" && a.dernier_message && (
        <div className="flex flex-wrap items-start gap-3 border-b border-border bg-warning-soft/40 px-5 py-4">
          <CircleHelp size={18} className="mt-0.5 shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{a.questions > 0 ? `Le directeur vous a posé ${a.questions} question${a.questions > 1 ? "s" : ""}` : "Le directeur vous a écrit"}</div>
            {!compact && <p className="mt-1 line-clamp-2 text-sm text-text-2">{a.dernier_message.contenu}</p>}
          </div>
          <Button asChild size="sm"><Link href={`/s/${soc}/direction`}><MessageCircle /> Répondre</Link></Button>
        </div>
      )}

      {a.directeur_travaille && (
        <div className="flex items-center gap-2 border-b border-border px-5 py-3 text-sm">
          <Loader2 size={14} className="animate-spin text-primary" /> <span className="font-medium">Directeur</span>
          <span className="text-muted-foreground">fait le point et prépare sa réponse</span>
        </div>
      )}

      <ul className="divide-y divide-border">
        {a.missions.map((m) => (
          <li key={m.id}>
            <Link href={`/s/${soc}/missions/${m.id}`} className="group block px-5 py-3.5 transition-colors hover:bg-muted/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-sm font-medium">{m.agent}</span>
                  <span className="text-sm text-muted-foreground"> · {m.titre}</span>
                </div>
                {m.phase === "terminee"
                  ? <Badge variant={m.livrable === "accepte" ? "succes" : "alerte"}>{m.livrable === "accepte" ? "fiable" : "incomplet · à lire avec prudence"}</Badge>
                  : m.phase === "bloquee" ? <Badge variant="danger">bloquée</Badge>
                  : m.fin_estimee && <span className="text-xs text-muted-foreground">vers {heure(m.fin_estimee)}</span>}
              </div>
              {!compact && m.phase !== "terminee" && m.phase !== "bloquee" && <div className="mt-2 overflow-x-auto"><Etapes phase={m.phase} /></div>}
              {m.phase !== "terminee" && m.action && (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <ArrowRight size={11} className="text-primary" /> {m.action}{m.action_le ? ` · ${ilYa(m.action_le)}` : ""}{m.pages ? ` · ${m.pages} page${m.pages > 1 ? "s" : ""} lue${m.pages > 1 ? "s" : ""}` : ""}
                </div>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
