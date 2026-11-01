-- AI Marketing Department, lot L1 : socle des départements (docs/marketing-department/).
--
-- Un département marketing = une société de hub.societes. Il a un directeur, des membres,
-- un profil versionné et un journal d'audit append-only.
--
-- Deux rôles applicatifs, deux règles d'isolation :
--  - bh_app  (pages web) : voit les départements dont l'utilisateur est membre (ou tout, s'il
--    est super-admin). Lecture seule : les écritures passent par le serveur après contrôle.
--  - bh_agent (directeur et agents, dans le worker) : ne voit QUE le département posé dans
--    app.departement_id pour la transaction. Un agent ne peut rien lire d'un autre département,
--    même avec un identifiant étranger dans ses arguments.
-- Le propriétaire du schéma (orchestrateur, scripts) n'est jamais exposé aux outils.

create schema if not exists mkt;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'bh_agent') then
    create role bh_agent login;
  end if;
end $$;

grant usage on schema mkt to bh_app, bh_agent;
-- Le rôle agent n'a aucun droit sur le schéma hub : ses accès à la prospection passeront par des outils.

-- ─── Réglages globaux (arrêt d'urgence…) ───────────────────────────────────
create table mkt.reglages (
  cle text primary key,
  valeur jsonb not null,
  maj_le timestamptz not null default now()
);
insert into mkt.reglages (cle, valeur) values ('arret_global', 'false');

-- ─── Départements ──────────────────────────────────────────────────────────
create table mkt.departements (
  id uuid primary key default gen_random_uuid(),
  societe_code text not null unique references hub.societes(code),
  proprietaire_id uuid not null references hub.utilisateurs(id),
  secteur text,
  perimetre_marche jsonb not null default '{}',
  objectifs_initiaux text,
  accent text check (accent ~ '^#[0-9a-fA-F]{6}$'),
  statut text not null default 'discovery'
    check (statut in ('discovery', 'audit', 'strategie_proposee', 'actif', 'en_pause', 'archive')),
  suspendu boolean not null default false,
  suspendu_motif text,
  suspendu_le timestamptz,
  cree_le timestamptz not null default now(),
  maj_le timestamptz not null default now()
);

create table mkt.membres (
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  utilisateur_id uuid not null references hub.utilisateurs(id) on delete cascade,
  role text not null check (role in ('proprietaire', 'approbateur', 'lecteur')),
  ajoute_le timestamptz not null default now(),
  primary key (departement_id, utilisateur_id)
);
create index on mkt.membres (utilisateur_id);

create table mkt.directeurs (
  departement_id uuid primary key references mkt.departements(id) on delete cascade,
  politique jsonb not null default '{}',
  autonomie jsonb not null default '{}',
  modele_politique jsonb not null default '{}',
  etat text not null default 'actif' check (etat in ('actif', 'en_pause', 'suspendu')),
  profil_reference_id uuid,
  strategie_reference_id uuid,
  dernier_tour_le timestamptz,
  dernier_battement_le timestamptz,
  cree_le timestamptz not null default now()
);

-- ─── Profil d'entreprise, versionné ────────────────────────────────────────
-- Une version validée est figée : toute correction crée la version suivante.
create table mkt.profils (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  version int not null check (version > 0),
  description text,
  offre jsonb not null default '[]',
  modele_economique jsonb not null default '{}',
  marches jsonb not null default '[]',
  segments jsonb not null default '[]',
  cycle_vente jsonb not null default '{}',
  valeur_client jsonb not null default '{}',
  capacite_commerciale jsonb not null default '{}',
  contraintes jsonb not null default '[]',
  questions_ouvertes jsonb not null default '[]',
  valide_par uuid references hub.utilisateurs(id),
  valide_le timestamptz,
  cree_par_type text not null check (cree_par_type in ('proprietaire', 'directeur', 'agent', 'systeme')),
  cree_par_id text,
  cree_le timestamptz not null default now(),
  unique (departement_id, version)
);

create function mkt.profil_fige() returns trigger language plpgsql as $$
begin
  if old.valide_le is not null then
    raise exception 'profil % v% validé : créer une nouvelle version', old.departement_id, old.version;
  end if;
  return new;
end $$;
create trigger profil_fige before update on mkt.profils for each row execute function mkt.profil_fige();

alter table mkt.directeurs add foreign key (profil_reference_id) references mkt.profils(id);

-- ─── Journal d'audit append-only ───────────────────────────────────────────
create table mkt.audit (
  id bigint generated always as identity primary key,
  departement_id uuid references mkt.departements(id),
  acteur_type text not null check (acteur_type in ('utilisateur', 'directeur', 'agent', 'systeme')),
  acteur_id text,
  action text not null,
  cible_type text,
  cible_id text,
  autorisation_ref uuid,
  resultat text,
  metadonnees jsonb not null default '{}',
  cree_le timestamptz not null default now()
);
create index on mkt.audit (departement_id, cree_le desc);

create function mkt.audit_immuable() returns trigger language plpgsql as $$
begin
  raise exception 'mkt.audit est append-only';
end $$;
create trigger audit_immuable before update or delete on mkt.audit for each row execute function mkt.audit_immuable();
create trigger audit_sans_truncate before truncate on mkt.audit execute function mkt.audit_immuable();

-- ─── Fonctions d'isolation ─────────────────────────────────────────────────
create function mkt.departement_courant() returns uuid language sql stable as $$
  select nullif(current_setting('app.departement_id', true), '')::uuid
$$;

create function mkt.departements_visibles() returns setof uuid
language sql stable security definer set search_path = mkt, hub as $$
  select d.id from mkt.departements d
  where exists (select 1 from hub.utilisateurs u where u.id = hub.utilisateur_courant() and u.super_admin and u.actif)
     or exists (select 1 from mkt.membres m where m.departement_id = d.id and m.utilisateur_id = hub.utilisateur_courant())
$$;

-- Arrêt d'urgence global ou suspension du département : vérifié avant toute action.
create function mkt.arret_effectif(p_departement uuid) returns boolean
language sql stable security definer set search_path = mkt as $$
  select coalesce((select valeur = 'true'::jsonb from mkt.reglages where cle = 'arret_global'), false)
      or coalesce((select suspendu from mkt.departements where id = p_departement), true)
$$;

-- ─── RLS ───────────────────────────────────────────────────────────────────
alter table mkt.reglages enable row level security;
create policy lecture on mkt.reglages for select to bh_app, bh_agent using (true);

alter table mkt.departements enable row level security;
create policy app on mkt.departements for select to bh_app using (id in (select mkt.departements_visibles()));
create policy agent on mkt.departements for select to bh_agent using (id = mkt.departement_courant());

alter table mkt.membres enable row level security;
create policy app on mkt.membres for select to bh_app using (departement_id in (select mkt.departements_visibles()));
create policy agent on mkt.membres for select to bh_agent using (departement_id = mkt.departement_courant());

alter table mkt.directeurs enable row level security;
create policy app on mkt.directeurs for select to bh_app using (departement_id in (select mkt.departements_visibles()));
create policy agent on mkt.directeurs to bh_agent
  using (departement_id = mkt.departement_courant()) with check (departement_id = mkt.departement_courant());

alter table mkt.profils enable row level security;
create policy app on mkt.profils for select to bh_app using (departement_id in (select mkt.departements_visibles()));
create policy agent on mkt.profils to bh_agent
  using (departement_id = mkt.departement_courant()) with check (departement_id = mkt.departement_courant());

alter table mkt.audit enable row level security;
create policy app on mkt.audit for select to bh_app using (departement_id in (select mkt.departements_visibles()));
create policy agent_lecture on mkt.audit for select to bh_agent using (departement_id = mkt.departement_courant());
create policy agent_ajout on mkt.audit for insert to bh_agent with check (departement_id = mkt.departement_courant());

-- ─── Droits ────────────────────────────────────────────────────────────────
grant select on all tables in schema mkt to bh_app;
grant select on mkt.reglages, mkt.departements, mkt.membres to bh_agent;
grant select, insert, update on mkt.directeurs, mkt.profils to bh_agent;
grant select, insert on mkt.audit to bh_agent;
grant usage on all sequences in schema mkt to bh_agent;
grant execute on all functions in schema mkt to bh_app, bh_agent;
