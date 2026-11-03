import type { Metadata } from "next";
import { EDITEUR, PagePublique } from "@/components/page-publique";

export const metadata: Metadata = { title: "Règles de confidentialité — BH", robots: { index: true, follow: true } };

export default function Confidentialite() {
  return (
    <PagePublique titre="Règles de confidentialité" maj="3 novembre 2026">
      <h2>Qui est responsable</h2>
      <p>
        {EDITEUR.nom}, {EDITEUR.forme}, {EDITEUR.siege}, SIREN {EDITEUR.siren}, {EDITEUR.rcs}. Contact : <a href={`mailto:${EDITEUR.contact}`}>{EDITEUR.contact}</a>.
        BH est un outil interne : il sert uniquement les sociétés du groupe et leurs dirigeants.
      </p>

      <h2>Les données que BH utilise</h2>
      <ul>
        <li><strong>Comptes des utilisateurs de BH</strong> : nom, adresse électronique, mot de passe (gardé sous forme d&apos;empreinte, jamais en clair).</li>
        <li><strong>Accès aux comptes publicitaires</strong> (Google Ads, LinkedIn Ads, ChatGPT Ads) : les jetons d&apos;accès donnés par le dirigeant quand il connecte un compte. Ils sont chiffrés et ne sont jamais affichés ni transmis.</li>
        <li><strong>Données des comptes publicitaires</strong> : liste des comptes, campagnes, annonces, mots-clés, statistiques (affichages, clics, dépense, conversions) et volumes de recherche du planificateur de mots clés.</li>
        <li><strong>Demandes reçues par les sites des sociétés</strong> (contact, rendez-vous, souscription) : adresse électronique, nom, société, message et campagne d&apos;origine, pour compter les leads de chaque campagne.</li>
      </ul>

      <h2>Données reçues de Google</h2>
      <p>
        BH accède à Google Ads avec l&apos;autorisation « Google Ads » (adwords) donnée par le dirigeant. Ces données servent uniquement à
        créer et gérer les campagnes de sa société, à en lire les résultats, et à estimer la demande avant une campagne. Elles ne sont
        ni vendues, ni transmises à des tiers, ni utilisées pour de la publicité ciblée, ni pour entraîner des modèles d&apos;intelligence
        artificielle. Un employé n&apos;y accède que pour faire fonctionner le service ou à la demande du dirigeant.
      </p>
      <p>
        L&apos;utilisation et le transfert à toute autre application des informations reçues des API Google respectent les{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener">Règles relatives aux données utilisateur des services API Google</a>,
        y compris les exigences d&apos;utilisation limitée (Limited Use).
      </p>

      <h2>Intelligence artificielle</h2>
      <p>
        Les spécialistes de BH sont des agents d&apos;intelligence artificielle. Pour analyser des résultats ou préparer une campagne, ils lisent
        les données de la société concernée, et seulement celles-là. Ces données ne servent pas à entraîner de modèle.
      </p>

      <h2>Hébergement et sécurité</h2>
      <p>
        BH est hébergé chez {EDITEUR.hebergeur}. Les connexions sont chiffrées (HTTPS), les jetons d&apos;accès chiffrés en base, et chaque
        société ne voit que ses propres données.
      </p>

      <h2>Conservation et suppression</h2>
      <ul>
        <li>Les jetons d&apos;accès sont supprimés dès que le dirigeant déconnecte le compte publicitaire dans BH. Il peut aussi retirer l&apos;accès à tout moment depuis son compte Google : <a href="https://myaccount.google.com/permissions" rel="noopener">myaccount.google.com/permissions</a>.</li>
        <li>Les statistiques des campagnes sont gardées tant que la société utilise BH, pour comparer les résultats dans le temps.</li>
        <li>Les demandes reçues des sites sont gardées tant que la société utilise BH pour suivre ses prospects, et supprimées sur demande de la personne concernée.</li>
      </ul>

      <h2>Vos droits</h2>
      <p>
        Vous pouvez demander l&apos;accès à vos données, leur correction ou leur suppression, et vous opposer à leur utilisation, en écrivant
        à <a href={`mailto:${EDITEUR.contact}`}>{EDITEUR.contact}</a>. Nous répondons sous un mois. Vous pouvez aussi saisir la CNIL (cnil.fr).
      </p>
    </PagePublique>
  );
}
