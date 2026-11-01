-- AI Marketing Department, lots L8 à L11 : connexions aux régies (simulateur d'abord), campagnes,
-- actions externes idempotentes, métriques, leads, rapports, apprentissages.
--
-- Tout ce qui sort d'un simulateur porte simulation = true et ne se mélange jamais avec du réel :
-- les apprentissages tirés d'une simulation sont marqués comme tels.

create table mkt.connexions (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  fournisseur text not null check (fournisseur in ('linkedin_ads')),
  mode text not null check (mode in ('simulation', 'sandbox', 'live')),
  compte_externe text not null,
  libelle text not null,
  statut text not null default 'active' check (statut in ('active', 'a_reconnecter', 'revoquee')),
  cree_le timestamptz not null default now(),
  unique (departement_id, fournisseur, compte_externe)
);

create table mkt.campagnes (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  connexion_id uuid references mkt.connexions(id),
  mission_id uuid references mkt.missions(id) on delete set null,
  approbation_id uuid references mkt.approbations(id) on delete set null,
  id_externe text,
  nom text not null,
  objectif text not null,
  ciblage jsonb not null,
  creations jsonb not null,
  regles_arret jsonb not null,
  budget_quotidien_cents bigint not null,
  duree_jours int not null check (duree_jours between 1 and 90),
  audience_estimee int,
  statut text not null default 'proposee'
    check (statut in ('proposee', 'approuvee', 'refusee', 'brouillon', 'active', 'en_pause', 'terminee', 'erreur')),
  motif_statut text,
  jour_simule int not null default 0,
  prochain_jour_le timestamptz,
  simulation boolean not null default true,
  cree_le timestamptz not null default now(),
  maj_le timestamptz not null default now()
);
create index on mkt.campagnes (departement_id, statut);
create index on mkt.campagnes (statut, prochain_jour_le) where statut = 'active';

create table mkt.actions_externes (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  campagne_id uuid references mkt.campagnes(id) on delete cascade,
  approbation_id uuid references mkt.approbations(id) on delete set null,
  capacite text not null,
  mode text not null,
  cle_idempotence text not null unique,
  requete jsonb,
  reponse jsonb,
  statut text not null check (statut in ('envoyee', 'confirmee', 'echec')),
  erreur text,
  cree_le timestamptz not null default now()
);

create table mkt.metriques (
  id bigint generated always as identity primary key,
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  campagne_id uuid not null references mkt.campagnes(id) on delete cascade,
  jour int not null,
  impressions int not null default 0,
  clics int not null default 0,
  depense_cents bigint not null default 0,
  leads int not null default 0,
  simulation boolean not null,
  collecte_le timestamptz not null default now(),
  unique (campagne_id, jour)
);

create table mkt.leads (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  campagne_id uuid references mkt.campagnes(id) on delete set null,
  source text not null,
  entreprise text not null,
  secteur text,
  taille text,
  fonction text,
  seniorite text,
  qualification text not null default 'a_qualifier' check (qualification in ('a_qualifier', 'qualifie', 'non_qualifie')),
  motif text,
  simulation boolean not null,
  cree_le timestamptz not null default now()
);
create index on mkt.leads (departement_id, cree_le desc);

create table mkt.rapports (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  periode text not null,
  chiffres jsonb not null,
  cree_le timestamptz not null default now(),
  unique (departement_id, periode)
);

create table mkt.apprentissages (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  campagne_id uuid references mkt.campagnes(id) on delete set null,
  bilan jsonb not null,
  issu_de_simulation boolean not null,
  cree_le timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['connexions', 'campagnes', 'actions_externes', 'metriques', 'leads', 'rapports', 'apprentissages'] loop
    execute format('alter table mkt.%I enable row level security', t);
    execute format('create policy app on mkt.%I for select to bh_app using (departement_id in (select mkt.departements_visibles()))', t);
    execute format('create policy agent on mkt.%I for select to bh_agent using (departement_id = mkt.departement_courant())', t);
  end loop;
end $$;
grant select on mkt.connexions, mkt.campagnes, mkt.actions_externes, mkt.metriques, mkt.leads, mkt.rapports, mkt.apprentissages to bh_app, bh_agent;
