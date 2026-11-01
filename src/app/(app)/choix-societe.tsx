"use client";

import { usePathname, useRouter } from "next/navigation";

/**
 * Passer d'une société à l'autre en restant dans la même rubrique
 * (/s/ttgg/cibles/x → /s/velosiq/cibles) : le détail d'une cible n'existe pas ailleurs.
 */
export function ChoixSociete({ courante, societes }: { courante: string; societes: { code: string; nom: string }[] }) {
  const chemin = usePathname();
  const router = useRouter();
  const rubrique = chemin.split("/")[3];
  return (
    <label className="block">
      <span className="sr-only">Changer de société</span>
      <select className="input font-semibold" value={courante}
        onChange={(e) => router.push(`/s/${e.target.value}${rubrique ? `/${rubrique}` : ""}`)}>
        {societes.map((s) => <option key={s.code} value={s.code}>{s.nom}</option>)}
      </select>
    </label>
  );
}
