"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { Send } from "lucide-react";

/** Zone de saisie : Entrée envoie, Maj+Entrée va à la ligne ; pendant la réponse, le message reste visible. */
export function Saisie({ action, recherche, premier }: { action: (f: FormData) => Promise<void>; recherche: string; premier: boolean }) {
  const form = useRef<HTMLFormElement>(null);
  const [texte, setTexte] = useState("");
  useEffect(() => { window.scrollTo({ top: document.body.scrollHeight }); }, []);
  return (
    <form ref={form} action={async (f) => { await action(f); setTexte(""); window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }); }}
      className="sticky bottom-0 pt-3 pb-4" style={{ background: "var(--bg)" }}>
      <input type="hidden" name="recherche" value={recherche} />
      <Contenu texte={texte} setTexte={setTexte} premier={premier} soumettre={() => form.current?.requestSubmit()} />
    </form>
  );
}

function Contenu({ texte, setTexte, premier, soumettre }: { texte: string; setTexte: (t: string) => void; premier: boolean; soumettre: () => void }) {
  const { pending, data } = useFormStatus();
  return (
    <div className="space-y-2">
      {pending && (
        <div className="space-y-2">
          <div className="ml-auto max-w-[80%] rounded-xl px-4 py-3 text-sm whitespace-pre-wrap w-fit" style={{ background: "var(--accent-soft)" }}>{String(data?.get("message") ?? "")}</div>
          <div className="muted text-sm flex items-center gap-2"><span className="inline-block w-2 h-2 rounded-full animate-pulse" style={{ background: "var(--accent)" }} /> Le conseiller réfléchit et vérifie les chiffres…</div>
        </div>
      )}
      <div className="card flex items-end gap-2 p-2">
        <textarea name="message" value={texte} onChange={(e) => setTexte(e.target.value)} rows={premier ? 4 : 2} required disabled={pending}
          aria-label="Votre message au conseiller"
          placeholder={premier ? "Ex. : nous vendons un logiciel de déclaration en douane. Nous visons les commissionnaires de transport de 10 à 100 salariés autour des ports du Havre et de Marseille…" : "Répondez, précisez, demandez un ajustement…"}
          className="flex-1 bg-transparent resize-none outline-none px-2 py-1 text-sm"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (texte.trim()) soumettre(); } }} />
        <button className="btn" type="submit" disabled={pending || !texte.trim()} aria-label="Envoyer"><Send size={16} /></button>
      </div>
    </div>
  );
}
