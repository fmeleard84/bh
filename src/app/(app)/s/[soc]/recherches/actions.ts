"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/server/auth";
import { sysSql } from "@/server/db";
import { peutPiloterSociete } from "@/server/societe";
import { appliquer, creerCible, type Proposition } from "@/server/cibles";
import { repondre } from "@/server/conseiller";

/** Les recherches s'écrivent par le serveur, après contrôle : responsable de la société ou administrateur. */
async function autorise(soc: string) {
  const user = await requireUser();
  if (!(await peutPiloterSociete(user, soc))) throw new Error("Réservé au responsable de la société.");
  return user;
}

export async function nouvelleRecherche(form: FormData) {
  const soc = String(form.get("soc"));
  const user = await autorise(soc);
  const titre = String(form.get("titre") ?? "").trim() || "Nouvelle recherche";
  const [r] = await sysSql()`insert into hub.recherches (societe_code, titre, cree_par) values (${soc}, ${titre}, ${user.id}) returning id`;
  redirect(`/s/${soc}/recherches/${r.id}`);
}

export async function envoyer(form: FormData) {
  const id = String(form.get("recherche"));
  const message = String(form.get("message") ?? "").trim().slice(0, 4000);
  const [r] = await sysSql()`select societe_code from hub.recherches where id = ${id}`;
  if (!r) throw new Error("Recherche introuvable.");
  await autorise(r.societe_code);
  if (message) await repondre(id, message);
  revalidatePath(`/s/${r.societe_code}/recherches/${id}`);
}

/** Crée la cible proposée, ou applique la proposition à la cible existante qu'elle vise. */
export async function appliquerProposition(form: FormData) {
  const [m] = await sysSql()`select m.id, m.proposition, m.appliquee_a, r.societe_code, r.id as recherche
                             from hub.recherche_messages m join hub.recherches r on r.id = m.recherche_id where m.id = ${String(form.get("message"))}`;
  if (!m?.proposition) throw new Error("Proposition introuvable.");
  const user = await autorise(m.societe_code);
  const p = m.proposition as Proposition;
  let code = p.cible_existante;
  if (code) {
    const [l] = await sysSql()`select 1 from hub.lignes where code = ${code} and societe_code = ${m.societe_code}`;
    if (!l) throw new Error("Cette cible n'appartient pas à la société.");
    await appliquer(code, p);
  } else {
    if (!p.nom) throw new Error("La proposition n'a pas de nom.");
    code = await creerCible(m.societe_code, p, user.id, user.superAdmin);
  }
  await sysSql()`update hub.recherche_messages set appliquee_a = ${code} where id = ${m.id}`;
  revalidatePath("/", "layout");
}
