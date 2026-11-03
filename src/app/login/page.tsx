import Link from "next/link";
import { redirect } from "next/navigation";
import { login } from "@/server/auth";
import { Button } from "@/components/ui/button";
import { Champ, Input } from "@/components/ui/field";

async function connexion(form: FormData) {
  "use server";
  const ok = await login(String(form.get("email") ?? ""), String(form.get("password") ?? ""));
  redirect(ok ? "/" : "/login?erreur=1");
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ erreur?: string }> }) {
  const { erreur } = await searchParams;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-mesh px-4">
      <form action={connexion} className="glass w-full max-w-sm space-y-5 rounded-xl p-7 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-lg bg-gradient-to-br from-primary to-violet font-black text-primary-foreground glow-primary">BH</div>
          <div>
            <div className="text-lg font-semibold">BH</div>
            <div className="text-sm text-muted-foreground">Directions marketing · Yaoki Lab</div>
          </div>
        </div>
        {erreur && <div className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">Email ou mot de passe incorrect</div>}
        <Champ label="Email"><Input name="email" type="email" required autoComplete="username" /></Champ>
        <Champ label="Mot de passe"><Input name="password" type="password" required autoComplete="current-password" /></Champ>
        <Button className="w-full" type="submit">Se connecter</Button>
      </form>
      <nav className="mt-6 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <Link href="/presentation" className="hover:text-foreground hover:underline">Présentation</Link>
        <Link href="/confidentialite" className="hover:text-foreground hover:underline">Règles de confidentialité</Link>
        <Link href="/conditions" className="hover:text-foreground hover:underline">Conditions d&apos;utilisation</Link>
      </nav>
    </main>
  );
}
