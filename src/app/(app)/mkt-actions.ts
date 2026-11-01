"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import { sysSql } from "@/server/db";
import { creerDepartement, ErreurDroit, ErreurMetier, reprendre, suspendre } from "@/server/mkt/departements";

/** Actions de la direction marketing. Les droits sont vérifiés dans src/server/mkt, pas ici. */
export interface EtatFormulaire { erreur?: string }

const texte = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function creerDepartementAction(_: EtatFormulaire, f: FormData): Promise<EtatFormulaire> {
  const user = await requireUser();
  const choix = texte(f, "societe");
  let code: string;
  try {
    const id = await creerDepartement(user, {
      societe: choix && choix !== "__nouvelle" ? { code: choix } : { nom: texte(f, "nom"), site: texte(f, "site"), presentation: texte(f, "presentation") },
      secteur: texte(f, "secteur"), objectifs: texte(f, "objectifs"), description: texte(f, "description") || texte(f, "presentation"),
      accent: texte(f, "accent") || undefined,
    });
    [{ societe_code: code }] = await sysSql()`select societe_code from mkt.departements where id = ${id}`;
  } catch (e) {
    if (e instanceof ErreurDroit || e instanceof ErreurMetier) return { erreur: e.message };
    throw e;
  }
  revalidatePath("/", "layout");
  redirect(`/s/${code}`);
}

export async function suspendreAction(f: FormData) {
  const user = await requireUser();
  await suspendre(user, texte(f, "departement"), texte(f, "motif") || "suspendu depuis l'interface");
  revalidatePath("/", "layout");
}

export async function reprendreAction(f: FormData) {
  const user = await requireUser();
  await reprendre(user, texte(f, "departement"));
  revalidatePath("/", "layout");
}
