"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Rafraîchit la page tant qu'un travail est en cours (tour du directeur, mission). */
export function Rafraichir({ actif, intervalle = 3000 }: { actif: boolean; intervalle?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!actif) return;
    const t = setInterval(() => router.refresh(), intervalle);
    return () => clearInterval(t);
  }, [actif, intervalle, router]);
  return null;
}
