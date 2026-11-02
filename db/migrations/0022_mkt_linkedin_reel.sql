-- AI Marketing Department : connecteur LinkedIn Ads réel.
--
-- Une connexion « live » porte les jetons OAuth de LinkedIn, chiffrés (AES-256-GCM, clé hors base :
-- MKT_CLE_COFFRE). Ni l'application ni les agents ne peuvent lire la colonne des jetons : seuls le
-- worker et les routes serveur (connexion propriétaire) y accèdent.

alter table mkt.connexions add column jetons_chiffres text;
alter table mkt.connexions add column jeton_expire_le timestamptz;
alter table mkt.connexions add column renouvellement_expire_le timestamptz;
alter table mkt.connexions add column devise text;
alter table mkt.connexions add column organisation text;          -- urn:li:organization:… (page qui signe les annonces)
alter table mkt.connexions add column comptes_disponibles jsonb not null default '[]'; -- choix du compte publicitaire
alter table mkt.connexions add column connecte_par uuid references hub.utilisateurs(id);
alter table mkt.connexions add column maj_le timestamptz not null default now();
alter table mkt.connexions add column derniere_erreur text;
alter table mkt.connexions add column page_arrivee text;        -- page du site où mènent les annonces (UTM ajoutés)
alter table mkt.connexions drop constraint connexions_statut_check;
alter table mkt.connexions add constraint connexions_statut_check check (statut in ('active', 'a_choisir', 'a_reconnecter', 'revoquee'));

-- Une seule connexion réelle par direction et par régie.
create unique index connexions_live_unique on mkt.connexions (departement_id, fournisseur) where mode = 'live' and statut <> 'revoquee';

-- Les jetons ne sont lisibles ni par l'application ni par les agents.
revoke select on mkt.connexions from bh_app, bh_agent;
grant select (id, departement_id, fournisseur, mode, compte_externe, libelle, statut, cree_le, jeton_expire_le, renouvellement_expire_le,
              devise, organisation, comptes_disponibles, connecte_par, maj_le, derniere_erreur, page_arrivee) on mkt.connexions to bh_app, bh_agent;

-- Demandes d'autorisation en cours (protection CSRF du retour OAuth), valables 15 minutes.
create table mkt.oauth_etats (
  etat text primary key,
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  fournisseur text not null,
  utilisateur_id uuid not null references hub.utilisateurs(id) on delete cascade,
  cree_le timestamptz not null default now()
);
revoke all on mkt.oauth_etats from bh_app, bh_agent;

-- Campagne réelle : objets créés sur la régie, calendrier, consentement « pas de publicité politique ».
alter table mkt.campagnes add column groupe_externe text;
alter table mkt.campagnes add column creations_externes jsonb not null default '[]';
alter table mkt.campagnes add column objectif_regie text;          -- LEAD_GENERATION, WEBSITE_VISIT…
alter table mkt.campagnes add column debut_le timestamptz;
alter table mkt.campagnes add column fin_le timestamptz;
alter table mkt.campagnes add column derniere_lecture_le timestamptz;
alter table mkt.campagnes add column non_politique_confirme boolean;
alter table mkt.campagnes add column ciblage_regie jsonb;           -- ciblage traduit (URN et libellés LinkedIn)
