"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Circle, CircleDashed, Loader2, Stamp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tiroir, TiroirContenu, TiroirDeclencheur } from "@/components/ui/tiroir";
import { validerProfilAction } from "@/app/(app)/mkt-actions";

type Champ = { cle: string; libelle: string; valeur: string; etat: "connu" | "partiel" | "manquant"; essentiel: boolean };
type Etude = { id: string; titre: string; agent: string; etat: "en_cours" | "fiable" | "incomplet"; resume: string; prudence: string };

const ICONE = {
  connu: <CheckCircle2 size={15} className="text-success" />,
  partiel: <CircleDashed size={15} className="text-warning" />,
  manquant: <Circle size={15} className="text-muted-foreground" />,
};

/** Valeur d'un élément : une liste (« a · b · c ») en puces, repliée au-delà de quatre. */
function Valeur({ texte }: { texte: string }) {
  const [tout, setTout] = useState(false);
  if (!texte) return <div className="italic text-muted-foreground/70">inconnu</div>;
  const items = texte.split(" · ").map((x) => x.trim()).filter(Boolean);
  if (items.length < 2) return <div className="text-text-2">{texte}</div>;
  const vus = tout ? items : items.slice(0, 4);
  return (
    <ul className="mt-0.5 space-y-1 text-text-2">
      {vus.map((x, i) => <li key={i} className="flex gap-1.5"><span className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/60" /><span>{x}</span></li>)}
      {items.length > 4 && <li><button type="button" onClick={() => setTout(!tout)} className="text-xs text-primary hover:underline">{tout ? "Replier" : `+ ${items.length - 4} autres`}</button></li>}
    </ul>
  );
}

/** Anneau : part du profil connue (un élément partiel compte pour moitié). */
function Anneau({ part, taille = 44 }: { part: number; taille?: number }) {
  const r = taille / 2 - 4, c = 2 * Math.PI * r;
  return (
    <svg width={taille} height={taille} className="-rotate-90">
      <circle cx={taille / 2} cy={taille / 2} r={r} fill="none" strokeWidth={4} className="stroke-muted" />
      <circle cx={taille / 2} cy={taille / 2} r={r} fill="none" strokeWidth={4} strokeLinecap="round" className={part >= 1 ? "stroke-success" : "stroke-primary"}
        strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, part))} style={{ transition: "stroke-dashoffset 400ms" }} />
    </svg>
  );
}

/**
 * Le profil de l'entreprise, résumé en un anneau de progression dans l'en-tête de la découverte ;
 * un clic ouvre le détail à droite : éléments connus / partiels / inconnus, hypothèses, études, validation.
 */
export function ProfilTiroir({ departementId, version, versionValidee, valide, aRelire, champs, hypotheses, confirmees, etudes, peutValider, ouvertes, soc }: {
  departementId: string; version: number | null; versionValidee: number | null; valide: boolean; aRelire: boolean; champs: Champ[]; hypotheses: string[]; confirmees: string[]; etudes: Etude[];
  peutValider: boolean; ouvertes: number; soc: string;
}) {
  const [onglet, setOnglet] = useState<"profil" | "etudes">("profil");
  const [ouvert, setOuvert] = useState(false);
  // Les liens « …/direction#profil », « #valider » ou « #etudes » (vue d'ensemble, À vous) ouvrent ce panneau.
  useEffect(() => {
    const lire = () => {
      const h = window.location.hash;
      if (["#profil", "#valider", "#etudes"].includes(h)) { setOnglet(h === "#etudes" ? "etudes" : "profil"); setOuvert(true); }
    };
    lire();
    window.addEventListener("hashchange", lire);
    return () => window.removeEventListener("hashchange", lire);
  }, []);
  const changer = (o: boolean) => { setOuvert(o); if (!o && window.location.hash) history.replaceState(null, "", window.location.pathname + window.location.search); };
  const connus = champs.filter((c) => c.etat === "connu").length, partiels = champs.filter((c) => c.etat === "partiel").length;
  const part = champs.length ? (connus + partiels / 2) / champs.length : 0;
  const inconnusEssentiels = champs.filter((c) => c.essentiel && c.etat === "manquant").map((c) => c.libelle.toLowerCase());
  const etudesFinies = etudes.filter((e) => e.etat !== "en_cours").length;
  return (
    <Tiroir open={ouvert} onOpenChange={changer}>
      <TiroirDeclencheur asChild>
        <button type="button" className="group flex items-center gap-3 rounded-xl border border-border bg-card py-1.5 pl-1.5 pr-4 text-left transition-colors hover:border-primary/50">
          <span className="relative grid place-items-center">
            <Anneau part={part} />
            <span className="absolute text-[11px] font-semibold tabular-nums">{Math.round(part * 100)}%</span>
          </span>
          <span>
            <span className="block text-sm font-medium">Profil {valide ? "validé" : "de l'entreprise"}{aRelire && <span className="ml-1.5 rounded-full bg-primary-soft px-1.5 py-0.5 text-[10px] text-primary">v{version} à relire</span>}</span>
            <span className="block text-xs text-muted-foreground">{connus}/{champs.length} connus{hypotheses.length ? ` · ${hypotheses.length} hypothèse${hypotheses.length > 1 ? "s" : ""}` : ""} · <span className="text-primary group-hover:underline">détail</span></span>
          </span>
        </button>
      </TiroirDeclencheur>
      <TiroirContenu titre={`Profil de l'entreprise${version ? ` · v${version}` : ""}`} description="Ce que le directeur sait de l'entreprise, et d'où il le tient." pied={<>
          {aRelire && peutValider ? (
            <form action={validerProfilAction} className="space-y-2">
              <input type="hidden" name="departement" value={departementId} />
              <p className="text-xs text-muted-foreground">Facultatif : vous avez validé la v{versionValidee}. Depuis, le directeur a enrichi le profil (v{version}). Si cette version vous convient, validez-la ; sinon, rien ne change.</p>
              <Button className="w-full" variant="outline"><Stamp /> Valider la v{version}</Button>
            </form>
          ) : valide ? (
            <div className="flex items-center justify-between gap-2 text-sm"><span className="flex items-center gap-1.5 text-success"><CheckCircle2 size={15} /> Profil validé</span>
              <Button asChild size="sm"><Link href={`/s/${soc}/strategie`}>Voir la stratégie <ArrowRight /></Link></Button></div>
          ) : peutValider ? (
            <form action={validerProfilAction} className="space-y-2">
              <input type="hidden" name="departement" value={departementId} />
              <p className="text-xs text-muted-foreground">{ouvertes ? `${ouvertes} question${ouvertes > 1 ? "s" : ""} encore sans réponse : mieux vaut y répondre d'abord. ` : ""}Une fois validé, le stratège prépare la stratégie (une dizaine de minutes).</p>
              <Button className="w-full" variant={ouvertes ? "outline" : "default"}><Stamp /> {ouvertes ? "Valider tel quel" : "Valider le profil"}</Button>
            </form>
          ) : <p className="text-xs text-muted-foreground">La validation sera possible quand la première étude sera terminée.</p>}
        </>}>
        <div className="mb-4 flex gap-1 rounded-lg bg-muted p-1 text-sm">
          {(["profil", "etudes"] as const).map((o) => (
            <button key={o} type="button" onClick={() => setOnglet(o)} className={`flex-1 rounded-md px-3 py-1.5 ${onglet === o ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
              {o === "profil" ? `Profil · ${connus}/${champs.length}` : `Études · ${etudesFinies}/${etudes.length}`}
            </button>
          ))}
        </div>

        {onglet === "profil" && (
          <div className="space-y-5">
            <div className="flex items-center gap-4 rounded-lg border border-border p-3">
              <Anneau part={part} taille={56} />
              <div className="text-sm">
                <div><b>{connus}</b> connus · <b>{partiels}</b> partiels · <b>{champs.length - connus - partiels}</b> inconnus</div>
                <div className="text-xs text-muted-foreground">{inconnusEssentiels.length ? `Essentiel encore inconnu : ${inconnusEssentiels.join(", ")}.` : "L'essentiel est connu."}</div>
              </div>
            </div>
            <ul className="space-y-3">
              {champs.map((c) => (
                <li key={c.cle} className="flex gap-2.5 text-sm">
                  <span className="mt-0.5 shrink-0">{ICONE[c.etat]}</span>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-muted-foreground">{c.libelle}{c.essentiel && c.etat !== "connu" ? <span className="ml-1 text-warning">· essentiel</span> : null}</div>
                    <Valeur texte={c.valeur} />
                  </div>
                </li>
              ))}
            </ul>
            {(hypotheses.length > 0 || confirmees.length > 0) && (
              <div className="space-y-2 border-t border-border pt-4">
                {hypotheses.length > 0 && <><div className="text-xs font-medium text-muted-foreground">Hypothèses du directeur, à confirmer</div><ul className="list-disc space-y-1 pl-4 text-sm text-text-2">{hypotheses.map((h) => <li key={h}>{h}</li>)}</ul></>}
                {confirmees.length > 0 && <><div className="text-xs font-medium text-muted-foreground">Confirmé par vous</div><ul className="space-y-1 text-sm text-text-2">{confirmees.map((h) => <li key={h} className="flex gap-1.5"><CheckCircle2 size={14} className="mt-0.5 shrink-0 text-success" />{h}</li>)}</ul></>}
              </div>
            )}
          </div>
        )}

        {onglet === "etudes" && (
          <ul className="space-y-3">
            {etudes.map((e) => (
              <li key={e.id} className="rounded-lg border border-border p-3 text-sm">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">{e.agent}</span>
                  {e.etat === "en_cours" ? <Badge variant="info"><Loader2 className="animate-spin" /> en cours</Badge> : e.etat === "fiable" ? <Badge variant="succes">fiable</Badge> : <Badge variant="alerte">à lire avec prudence</Badge>}
                </div>
                <div className="font-medium leading-snug">{e.titre}</div>
                {e.resume && <p className="mt-1 text-xs leading-relaxed text-text-2">{e.resume}</p>}
                {e.prudence && <p className="mt-1.5 rounded bg-warning-soft/40 px-2 py-1 text-[11px] text-text-2">{e.prudence}</p>}
                <Link href={`/s/${soc}/missions/${e.id}`} className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline">Lire l'étude <ArrowRight size={12} /></Link>
              </li>
            ))}
            {!etudes.length && <li className="text-sm text-muted-foreground">Les études de l'audit apparaîtront ici.</li>}
          </ul>
        )}

      </TiroirContenu>
    </Tiroir>
  );
}
