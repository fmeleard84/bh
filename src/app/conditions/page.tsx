import type { Metadata } from "next";
import Link from "next/link";
import { EDITEUR, PagePublique } from "@/components/page-publique";

export const metadata: Metadata = { title: "Conditions d'utilisation — BH", robots: { index: true, follow: true } };

export default function Conditions() {
  return (
    <PagePublique titre="Conditions d'utilisation" maj="3 novembre 2026">
      <h2>Le service</h2>
      <p>
        BH est un outil interne édité par {EDITEUR.nom} SAS ({EDITEUR.siege}). Il est réservé aux sociétés du groupe et aux personnes
        qu&apos;elles autorisent. Il n&apos;est pas vendu ni proposé au public.
      </p>
      <h2>Comptes</h2>
      <p>
        Chaque utilisateur a un compte personnel, ouvert par l&apos;éditeur. Il garde son mot de passe secret et signale sans attendre toute
        utilisation qu&apos;il n&apos;a pas faite.
      </p>
      <h2>Comptes publicitaires et dépenses</h2>
      <p>
        Le dirigeant d&apos;une société connecte lui-même ses comptes publicitaires et peut les déconnecter à tout moment. BH ne lance aucune
        campagne et n&apos;engage aucune dépense sans son approbation explicite, campagne par campagne, dans le plafond qu&apos;il fixe. Les
        dépenses publicitaires sont facturées par chaque régie (Google, LinkedIn, OpenAI) à la société, selon les conditions de la régie.
      </p>
      <h2>Contenus</h2>
      <p>
        Les textes, analyses et campagnes préparés par BH pour une société lui appartiennent. Le dirigeant les relit avant toute publication
        et en reste responsable.
      </p>
      <h2>Disponibilité et responsabilité</h2>
      <p>
        L&apos;éditeur fait de son mieux pour que BH fonctionne sans interruption et sans erreur, sans pouvoir le garantir. Les estimations
        (volumes de recherche, coûts, nombre de leads attendus) sont des prévisions, pas des engagements.
      </p>
      <h2>Données</h2>
      <p>Voir les <Link href="/confidentialite">règles de confidentialité</Link>.</p>
      <h2>Droit applicable</h2>
      <p>Droit français. Contact : <a href={`mailto:${EDITEUR.contact}`}>{EDITEUR.contact}</a>.</p>
    </PagePublique>
  );
}
