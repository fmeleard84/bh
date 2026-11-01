-- AI Marketing Department : pôle éditorial, et régies publicitaires multiples. La Rédaction (salle de rédaction multi-médias) produit,
-- vérifie, décline et publie ; la direction marketing commande les sujets reliés à la stratégie,
-- après approbation du propriétaire, puis suit production, publication et audience.

alter table mkt.connexions drop constraint connexions_fournisseur_check;
alter table mkt.connexions add constraint connexions_fournisseur_check check (fournisseur in ('linkedin_ads', 'google_ads', 'chatgpt_ads', 'redaction'));

-- Une campagne appartient à une régie ; le moteur (approbation, budget, règles d'arrêt) est commun.
alter table mkt.campagnes add column plateforme text not null default 'linkedin_ads' check (plateforme in ('linkedin_ads', 'google_ads', 'chatgpt_ads'));

create table mkt.commandes_editoriales (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  connexion_id uuid not null references mkt.connexions(id),
  mission_id uuid references mkt.missions(id) on delete set null,
  cle text not null unique,                       -- clé d'idempotence côté Rédaction
  semaine int not null check (semaine between 1 and 8),
  titre text not null,
  angle text not null,
  pourquoi text not null,
  canal text not null,
  segment text,
  formats text[] not null default '{}',
  indicateur text,
  statut text not null default 'proposee'
    check (statut in ('proposee', 'approuvee', 'refusee', 'envoyee', 'en_production', 'a_relire', 'publiee', 'erreur')),
  sujet_externe text,
  url text,
  publie_le timestamptz,
  vues_30j int,
  declinaisons jsonb not null default '[]',
  erreur text,
  essais int not null default 0,
  decidee_par uuid references hub.utilisateurs(id),
  suivi_le timestamptz,
  cree_le timestamptz not null default now(),
  maj_le timestamptz not null default now()
);
create index on mkt.commandes_editoriales (departement_id, statut);

alter table mkt.commandes_editoriales enable row level security;
create policy app on mkt.commandes_editoriales for select to bh_app using (departement_id in (select mkt.departements_visibles()));
create policy agent on mkt.commandes_editoriales for select to bh_agent using (departement_id = mkt.departement_courant());
grant select on mkt.commandes_editoriales to bh_app, bh_agent;
