import { revalidatePath } from "next/cache";
import { peutPiloter, requireUser } from "@/server/auth";
import { sysSql } from "@/server/db";
import { ETAPES_MODELE, modele, type ModeleSequence } from "@/server/cibles";

/**
 * Modèle de séquence d'une cible : pour chaque message, l'angle à prendre (consigne) et,
 * si l'on veut, un exemple dont le Rédacteur reprend la structure et le ton. Chaque prospect
 * reçoit ensuite un message écrit pour lui, à partir des constats observés sur son site.
 */
async function enregistrer(form: FormData) {
  "use server";
  const user = await requireUser();
  const code = String(form.get("code"));
  if (!(await peutPiloter(user, code))) throw new Error("Réservé au responsable de la cible.");
  // Un exemple venu des messages validés (direction marketing) le reste tant qu'on ne le modifie pas.
  const [avant] = await sysSql()`select sequence_modele from hub.lignes where code = ${code}`;
  const ancien = modele(avant?.sequence_modele) as Record<string, { exemple: string; origine?: string }>;
  const m = Object.fromEntries(ETAPES_MODELE.map(([k]) => {
    const exemple = String(form.get(`exemple:${k}`) ?? "").trim();
    return [k, {
      consigne: String(form.get(`consigne:${k}`) ?? "").trim(), exemple,
      ...(ancien[k]?.origine && ancien[k].exemple.trim() === exemple ? { origine: ancien[k].origine } : {}),
    }];
  })) as ModeleSequence;
  await sysSql()`update hub.lignes set sequence_modele = ${sysSql().json(m as never)}, maj_le = now() where code = ${code}`;
  revalidatePath("/", "layout");
}

export function ModeleSequenceForm({ l, apercu, pilote }: {
  l: Record<string, any>; pilote: boolean;
  apercu: { objet: string | null; corps: string; etape: number; canal: string; entreprise: string }[];
}) {
  const m = modele(l.sequence_modele);
  const exemple = (k: string) => apercu.find((a) => (k === "linkedin_note" ? a.canal === "linkedin" : k === "script_appel" ? a.canal === "telephone" : a.canal === "email" && `j${a.etape}` === k));
  return (
    <form action={enregistrer} className="card p-5 space-y-5 text-sm">
      <div>
        <h2 className="font-semibold">Modèle de séquence</h2>
        <p className="muted">Les messages ne sont jamais envoyés tels quels : pour chaque prospect, BH écrit d'après ces consignes et les constats observés sur son site, puis vous validez. Les règles fixes (longueur, une seule question, aucun chiffre inventé) s'appliquent toujours.</p>
      </div>
      <input type="hidden" name="code" value={l.code} />
      <ol className="space-y-4">
        {ETAPES_MODELE.map(([k, titre, regle], i) => {
          const a = exemple(k);
          return (
            <li key={k} className="grid gap-3 lg:grid-cols-2 pt-4 border-t first:border-t-0 first:pt-0" style={{ borderColor: "var(--border)" }}>
              <div className="space-y-2">
                <div><strong>{i + 1}. {titre}</strong> <span className="muted text-xs">{regle}</span></div>
                <label className="block space-y-1"><span className="muted text-xs">Consigne : l'angle de ce message</span>
                  <textarea className="input" name={`consigne:${k}`} rows={2} defaultValue={m[k].consigne} disabled={!pilote} /></label>
                <label className="block space-y-1"><span className="muted text-xs">Exemple à imiter (facultatif : structure et ton, pas les faits){(m[k] as { origine?: string }).origine === "copywriter" ? " · repris du message que vous avez validé dans Contenus" : ""}</span>
                  <textarea className="input" name={`exemple:${k}`} rows={3} defaultValue={m[k].exemple} disabled={!pilote} /></label>
              </div>
              <div className="space-y-1">
                <span className="muted text-xs">Dernier message écrit par BH pour cette étape</span>
                {a ? (
                  <div className="rounded-lg p-3 space-y-1" style={{ background: "var(--surface-2)" }}>
                    <div className="muted text-xs">{a.entreprise}</div>
                    {a.objet && <div className="font-medium">{a.objet}</div>}
                    <pre className="whitespace-pre-wrap font-sans text-2">{a.corps}</pre>
                  </div>
                ) : <p className="muted rounded-lg p-3" style={{ background: "var(--surface-2)" }}>Aucun encore.</p>}
              </div>
            </li>
          );
        })}
      </ol>
      {pilote && <button className="btn" type="submit">Enregistrer le modèle</button>}
      <p className="muted text-xs">Le modèle s'applique aux prochaines séquences. Pour une séquence déjà préparée, « Régénérer » dans le tableau de bord la réécrit avec le nouveau modèle.</p>
    </form>
  );
}
