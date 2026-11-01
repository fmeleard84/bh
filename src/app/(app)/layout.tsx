import { requireUser } from "@/server/auth";

/** Toute l'application exige une session ; la coque dépend de l'endroit (accueil ou société). */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireUser();
  return children;
}
