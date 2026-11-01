-- AI Marketing Department, lots L3 à L5 : catalogue d'agents, livrables, sources, conversation
-- avec le directeur, événements et décisions.
--
-- Le catalogue est global (aucune donnée d'entreprise) ; tout le reste est rattaché à un département.
-- Une version d'agent publiée est immuable : toute modification crée une nouvelle version.

-- ─── Catalogue ─────────────────────────────────────────────────────────────
create table mkt.agents (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  nom text not null,
  specialite text not null,
  categorie text not null,
  statut text not null default 'publie' check (statut in ('brouillon', 'publie', 'retire')),
  cree_le timestamptz not null default now()
);

create table mkt.agent_versions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references mkt.agents(id) on delete cascade,
  version text not null check (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  instructions text not null,
  empreinte text not null,
  competences text[] not null default '{}',
  outils text[] not null default '{}',
  schema_donnees jsonb not null default '{}',
  modele_politique jsonb not null default '{}',
  plafonds jsonb not null default '{}',
  statut text not null default 'publiee' check (statut in ('brouillon', 'publiee', 'retiree')),
  publiee_le timestamptz not null default now(),
  unique (agent_id, version)
);

create function mkt.version_figee() returns trigger language plpgsql as $$
begin
  if old.statut = 'publiee' and (new.instructions is distinct from old.instructions or new.empreinte is distinct from old.empreinte
     or new.outils is distinct from old.outils or new.schema_donnees is distinct from old.schema_donnees
     or new.plafonds is distinct from old.plafonds or new.modele_politique is distinct from old.modele_politique) then
    raise exception 'version % publiée : créer une nouvelle version', old.version;
  end if;
  return new;
end $$;
create trigger version_figee before update on mkt.agent_versions for each row execute function mkt.version_figee();

create table mkt.affectations (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  agent_version_id uuid not null references mkt.agent_versions(id),
  objet text not null,
  justification text,
  statut text not null default 'active' check (statut in ('active', 'terminee')),
  cree_le timestamptz not null default now()
);
create index on mkt.affectations (departement_id);
alter table mkt.missions add constraint missions_affectation_fk foreign key (affectation_id) references mkt.affectations(id);

-- ─── Sources et livrables ──────────────────────────────────────────────────
-- Une source est une page réellement lue par un outil, pour une mission. C'est la seule chose
-- qu'un livrable peut citer comme preuve.
create table mkt.sources (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  mission_id uuid references mkt.missions(id) on delete set null,
  url text not null,
  titre text,
  outil text not null,
  texte text not null,
  empreinte text not null,
  collecte_le timestamptz not null default now()
);
create index on mkt.sources (departement_id, collecte_le desc);
create index on mkt.sources (mission_id);

create table mkt.livrables (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  mission_id uuid not null references mkt.missions(id) on delete cascade,
  version int not null,
  contenu jsonb not null,
  controles jsonb not null default '[]',
  statut text not null default 'soumis' check (statut in ('soumis', 'accepte', 'renvoye')),
  revue jsonb,
  cree_le timestamptz not null default now(),
  unique (mission_id, version)
);

-- ─── Conversation, événements, décisions du directeur ─────────────────────
create table mkt.messages (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  auteur text not null check (auteur in ('proprietaire', 'directeur', 'systeme')),
  auteur_id text,
  contenu text not null,
  -- Question remontée par un agent via le directeur : la réponse débloque cette mission.
  mission_id uuid references mkt.missions(id) on delete set null,
  -- Jeton d'envoi : un formulaire renvoyé (double clic, rechargement) n'enregistre qu'un message.
  jeton text,
  cree_le timestamptz not null default now()
);
create index on mkt.messages (departement_id, cree_le);
create unique index messages_jeton on mkt.messages (departement_id, jeton) where jeton is not null;

create table mkt.evenements_directeur (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  type text not null,
  charge jsonb not null default '{}',
  traite_par uuid references mkt.missions(id) on delete set null,
  traite_le timestamptz,
  cree_le timestamptz not null default now()
);
create index on mkt.evenements_directeur (departement_id) where traite_le is null;

create table mkt.decisions (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  tour_id uuid references mkt.missions(id) on delete set null,
  type text not null,
  charge jsonb not null default '{}',
  justification text,
  resultat text not null check (resultat in ('appliquee', 'refusee_politique', 'erreur')),
  motif text,
  cree_le timestamptz not null default now()
);
create index on mkt.decisions (departement_id, cree_le desc);

-- ─── RLS ───────────────────────────────────────────────────────────────────
alter table mkt.agents enable row level security;
alter table mkt.agent_versions enable row level security;
create policy lecture on mkt.agents for select to bh_app, bh_agent using (true);
create policy lecture on mkt.agent_versions for select to bh_app, bh_agent using (true);

do $$
declare t text;
begin
  foreach t in array array['affectations', 'sources', 'livrables', 'messages', 'evenements_directeur', 'decisions'] loop
    execute format('alter table mkt.%I enable row level security', t);
    execute format('create policy app on mkt.%I for select to bh_app using (departement_id in (select mkt.departements_visibles()))', t);
    execute format('create policy agent on mkt.%I to bh_agent using (departement_id = mkt.departement_courant()) with check (departement_id = mkt.departement_courant())', t);
  end loop;
end $$;

grant select on mkt.agents, mkt.agent_versions, mkt.affectations, mkt.sources, mkt.livrables, mkt.messages,
                mkt.evenements_directeur, mkt.decisions to bh_app, bh_agent;
-- Les outils d'agent enregistrent eux-mêmes les pages lues, dans leur seul département (RLS).
grant insert on mkt.sources to bh_agent;

-- ─── Compléments ───────────────────────────────────────────────────────────
alter table mkt.profils add column objectifs jsonb not null default '{}', add column budget jsonb not null default '{}';

-- Au plus un tour du directeur en attente par département : les événements s'accumulent et
-- sont traités ensemble par ce tour (un tour en cours peut coexister avec un tour en attente).
create unique index missions_un_tour_en_attente on mkt.missions (departement_id)
  where type = 'tour_directeur' and statut in ('planned', 'queued');

-- Une reprise après attente (réponse du propriétaire, échéance) repart avec tous ses essais :
-- attendre n'est pas échouer.
create or replace function mkt.transition(p_mission uuid, p_vers text, p_acteur_type text, p_acteur_id text,
                                          p_motif text default null, p_de text default null)
returns boolean language plpgsql as $$
declare
  courant text;
  dep uuid;
begin
  select statut, departement_id into courant, dep from mkt.missions where id = p_mission for update;
  if courant is null then raise exception 'mission % introuvable', p_mission; end if;
  if p_de is not null and courant <> p_de then return false; end if;
  if not exists (select 1 from mkt.transitions_permises where de = courant and vers = p_vers) then
    raise exception 'transition interdite : % → % (mission %)', courant, p_vers, p_mission;
  end if;
  update mkt.missions set statut = p_vers, motif_statut = p_motif, maj_le = now(),
         lease_par = case when p_vers = 'running' then lease_par else null end,
         lease_jusqu_a = case when p_vers = 'running' then lease_jusqu_a else null end,
         attend = case when p_vers = 'waiting' then attend else null end,
         essais = case when courant = 'waiting' and p_vers = 'queued' then 0 else essais end
   where id = p_mission;
  insert into mkt.mission_transitions (mission_id, departement_id, de, vers, acteur_type, acteur_id, motif)
  values (p_mission, dep, courant, p_vers, p_acteur_type, p_acteur_id, p_motif);
  return true;
end $$;
revoke execute on function mkt.transition(uuid, text, text, text, text, text) from public, bh_app, bh_agent;
