import type { Metadata } from "next";
import Link from "next/link";
import { EDITEUR, PagePublique } from "@/components/page-publique";

export const metadata: Metadata = { title: "BH — Directions marketing", description: "BH, l'outil interne qui pilote le marketing des sociétés du groupe LUNA.", robots: { index: true, follow: true } };

export default function Presentation() {
  return (
    <PagePublique titre="BH : la direction marketing des sociétés du groupe">
      <p>
        BH est l&apos;outil interne de {EDITEUR.nom} SAS. Il donne à chacune de nos sociétés (Isoligne, DeltaPro…) une direction marketing :
        un directeur et des spécialistes qui étudient le marché, proposent une stratégie, préparent les contenus et les campagnes publicitaires,
        puis en suivent les résultats. Le dirigeant de la société garde la main : rien n&apos;est publié et aucune dépense n&apos;est engagée
        sans son accord explicite.
      </p>
      <h2>Ce que BH fait avec les comptes publicitaires</h2>
      <p>
        Quand le dirigeant connecte un compte publicitaire (Google Ads, LinkedIn Ads, ChatGPT Ads), BH s&apos;en sert uniquement pour les
        campagnes de cette société :
      </p>
      <ul>
        <li>créer les campagnes que le dirigeant a approuvées, en pause, puis les activer dans le plafond approuvé ;</li>
        <li>lire leurs statistiques (affichages, clics, dépense, conversions) pour suivre les résultats et arrêter ce qui ne marche pas ;</li>
        <li>consulter le planificateur de mots clés de Google (volumes de recherche, prix du clic) pour décider si une campagne vaut la peine avant d&apos;y mettre de l&apos;argent.</li>
      </ul>
      <p>
        BH n&apos;est pas proposé au public et n&apos;agit pour aucun tiers : seuls les dirigeants des sociétés du groupe y ont un compte.
      </p>
      <p>
        Ce que nous faisons des données : <Link href="/confidentialite">règles de confidentialité</Link>. Contact : <a href={`mailto:${EDITEUR.contact}`}>{EDITEUR.contact}</a>.
      </p>
    </PagePublique>
  );
}
