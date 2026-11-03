import Link from "next/link";

/** Éditeur de BH, affiché sur les pages publiques (présentation, confidentialité, conditions). */
export const EDITEUR = {
  nom: "LUNA", forme: "société par actions simplifiée (SAS)", siege: "60 rue François Ier, 75008 Paris, France",
  siren: "944 958 156", rcs: "RCS Paris", contact: "fmeleard@gmail.com",
  hebergeur: "Hetzner Online GmbH, Industriestr. 25, 91710 Gunzenhausen, Allemagne (Union européenne)",
};

/** Cadre des pages publiques : lisibles sans compte, liées entre elles (exigence de Google pour l'écran de consentement). */
export function PagePublique({ titre, maj, children }: { titre: string; maj?: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-4">
          <Link href="/presentation" className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-md bg-gradient-to-br from-primary to-violet text-sm font-black text-primary-foreground">BH</span>
            <span className="font-semibold">BH</span>
          </Link>
          <Link href="/login" className="text-sm text-muted-foreground hover:text-foreground hover:underline">Se connecter</Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">{titre}</h1>
        {maj && <p className="mt-1 text-sm text-muted-foreground">Mise à jour : {maj}</p>}
        <div className="texte-public mt-6 space-y-4 text-[15px] leading-relaxed text-text-2 [&_h2]:mt-8 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-foreground [&_li]:ml-5 [&_li]:list-disc [&_a]:text-primary [&_a]:underline">
          {children}
        </div>
      </main>
      <footer className="border-t border-border">
        <nav className="mx-auto flex max-w-3xl flex-wrap gap-x-5 gap-y-2 px-4 py-6 text-sm text-muted-foreground">
          <Link href="/presentation" className="hover:text-foreground hover:underline">Présentation</Link>
          <Link href="/confidentialite" className="hover:text-foreground hover:underline">Règles de confidentialité</Link>
          <Link href="/conditions" className="hover:text-foreground hover:underline">Conditions d&apos;utilisation</Link>
          <span>© {EDITEUR.nom} SAS</span>
        </nav>
      </footer>
    </div>
  );
}
