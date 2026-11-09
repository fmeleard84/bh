"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Rafraîchit la page tant qu'un travail est en cours (tour du directeur, mission), et à chaque retour sur l'onglet. */
export function Rafraichir({ actif, intervalle = 3000 }: { actif: boolean; intervalle?: number }) {
  const router = useRouter();
  // Retour sur l'onglet (laissé en arrière-plan, le navigateur suspend les rafraîchissements) : la page se remet à jour.
  useEffect(() => {
    const revenir = () => { if (document.visibilityState === "visible") router.refresh(); };
    document.addEventListener("visibilitychange", revenir);
    window.addEventListener("focus", revenir);
    return () => { document.removeEventListener("visibilitychange", revenir); window.removeEventListener("focus", revenir); };
  }, [router]);
  useEffect(() => {
    if (!actif) return;
    const t = setInterval(() => router.refresh(), intervalle);
    return () => clearInterval(t);
  }, [actif, intervalle, router]);
  return null;
}
