-- AI Marketing Department, lot L2 : moteur de missions durable.
--
-- Une mission vit en base ; Redis (BullMQ) ne porte que des réveils jetables. Un worker prend
-- une mission par un bail (lease) qu'il renouvelle ; un bail expiré rend la mission à la file.
-- Chaque appel de modèle ou d'outil est une étape enregistrée : une reprise relit les étapes
-- terminées au lieu de les rejouer (clé d'idempotence par mission).
-- Toute transition passe par mkt.transition(), qui refuse les transitions illégales et les historise.

insert into mkt.reglages (cle, valeur) values ('concurrence_departement', '2') on conflict do nothing;

create table mkt.missions (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  parent_id uuid references mkt.missions(id) on delete set null,
  affectation_id uuid,
  type text not null,
  cle text,
  titre text not null,
  brief jsonb not null default '{}',
  criteres_acceptation jsonb not null default '[]',
  outils_accordes text[] not null default '{}',
  contexte jsonb not null default '{}',
  resultat jsonb,
  priorite int not null default 50,
  statut text not null default 'planned' check (statut in
    ('draft', 'planned', 'awaiting_approval', 'approved', 'queued', 'running', 'waiting',
     'succeeded', 'rejected', 'cancelled', 'paused', 'failed', 'blocked', 'expired')),
  motif_statut text,
  attend jsonb,
  essais int not null default 0,
  essais_max int not null default 3 check (essais_max between 1 and 10),
  prochain_essai_le timestamptz,
  lease_par text,
  lease_jusqu_a timestamptz,
  plafonds jsonb not null default '{}',
  consommation jsonb not null default '{"pas": 0, "jetons": 0, "cout_cents": 0}',
  planifiee_le timestamptz,
  echeance timestamptz,
  cree_par_type text not null check (cree_par_type in ('utilisateur', 'directeur', 'agent', 'systeme')),
  cree_par_id text,
  cree_le timestamptz not null default now(),
  maj_le timestamptz not null default now()
);
create index on mkt.missions (statut, prochain_essai_le);
create index on mkt.missions (departement_id, statut);
create index on mkt.missions (lease_jusqu_a) where statut = 'running';
-- Création idempotente : une même clé ne crée qu'une mission par département.
create unique index missions_cle on mkt.missions (departement_id, cle) where cle is not null;

create table mkt.mission_dependances (
  mission_id uuid not null references mkt.missions(id) on delete cascade,
  depend_de uuid not null references mkt.missions(id) on delete cascade,
  primary key (mission_id, depend_de),
  check (mission_id <> depend_de)
);
create index on mkt.mission_dependances (depend_de);

create table mkt.mission_transitions (
  id bigint generated always as identity primary key,
  mission_id uuid not null references mkt.missions(id) on delete cascade,
  departement_id uuid not null,
  de text not null,
  vers text not null,
  acteur_type text not null,
  acteur_id text,
  motif text,
  cree_le timestamptz not null default now()
);
create index on mkt.mission_transitions (mission_id, id);

-- Fil du protocole de brief (lot L3) : brief, cadrage, questions, livrables, revues.
create table mkt.mission_messages (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null references mkt.missions(id) on delete cascade,
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  rang int not null,
  auteur text not null check (auteur in ('directeur', 'agent', 'proprietaire', 'systeme')),
  type text not null check (type in ('brief', 'cadrage', 'validation_cadrage', 'clarification_requise', 'reponse',
                                     'livrable_soumis', 'revue', 'escalade', 'note')),
  contenu jsonb not null,
  cree_le timestamptz not null default now(),
  unique (mission_id, rang)
);

create table mkt.runs (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  mission_id uuid not null references mkt.missions(id) on delete cascade,
  agent_version_id uuid,
  essai int not null,
  worker text not null,
  statut text not null default 'en_cours' check (statut in ('en_cours', 'termine', 'attente', 'echec', 'interrompu')),
  debut_le timestamptz not null default now(),
  fin_le timestamptz,
  jetons int not null default 0,
  cout_cents numeric not null default 0,
  erreur_code text,
  erreur text
);
create index on mkt.runs (mission_id, debut_le desc);

create table mkt.run_etapes (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references mkt.runs(id) on delete cascade,
  mission_id uuid not null references mkt.missions(id) on delete cascade,
  departement_id uuid not null,
  rang int not null,
  cle text not null,
  type text not null check (type in ('modele', 'outil', 'controle', 'calcul')),
  nom text not null,
  entree jsonb,
  sortie jsonb,
  modele text,
  jetons int not null default 0,
  cout_cents numeric not null default 0,
  duree_ms int,
  statut text not null check (statut in ('terminee', 'echec')),
  erreur text,
  cree_le timestamptz not null default now(),
  unique (run_id, rang)
);
-- Une étape réussie ne se rejoue jamais pour la même mission, même après reprise.
create unique index run_etapes_idempotence on mkt.run_etapes (mission_id, cle) where statut = 'terminee';

-- ─── Machine à états ───────────────────────────────────────────────────────
create table mkt.transitions_permises (de text not null, vers text not null, primary key (de, vers));
insert into mkt.transitions_permises (de, vers) values
  ('draft', 'planned'), ('draft', 'cancelled'),
  ('planned', 'awaiting_approval'), ('planned', 'queued'), ('planned', 'cancelled'), ('planned', 'blocked'),
  ('awaiting_approval', 'approved'), ('awaiting_approval', 'rejected'), ('awaiting_approval', 'cancelled'), ('awaiting_approval', 'expired'),
  ('approved', 'queued'), ('approved', 'cancelled'),
  ('queued', 'running'), ('queued', 'cancelled'), ('queued', 'paused'), ('queued', 'blocked'), ('queued', 'expired'),
  ('running', 'succeeded'), ('running', 'failed'), ('running', 'waiting'), ('running', 'queued'),
  ('running', 'blocked'), ('running', 'paused'), ('running', 'cancelled'),
  ('waiting', 'queued'), ('waiting', 'cancelled'), ('waiting', 'expired'), ('waiting', 'paused'),
  ('paused', 'queued'), ('paused', 'cancelled'),
  ('blocked', 'queued'), ('blocked', 'cancelled'),
  ('failed', 'queued'), ('failed', 'cancelled');

-- Change le statut si la transition est permise (et si le statut courant est celui attendu,
-- quand p_de est donné). Libère le bail en quittant « running ». Renvoie false si la mission
-- n'est plus dans l'état attendu (concurrence), lève une erreur si la transition est illégale.
create function mkt.transition(p_mission uuid, p_vers text, p_acteur_type text, p_acteur_id text,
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
         attend = case when p_vers = 'waiting' then attend else null end
   where id = p_mission;
  insert into mkt.mission_transitions (mission_id, departement_id, de, vers, acteur_type, acteur_id, motif)
  values (p_mission, dep, courant, p_vers, p_acteur_type, p_acteur_id, p_motif);
  return true;
end $$;

-- ─── RLS ───────────────────────────────────────────────────────────────────
-- Pages : lecture des départements visibles. Agents : lecture de leur département ; les
-- transitions et les baux restent au propriétaire du schéma (orchestrateur), jamais aux outils.
do $$
declare t text;
begin
  foreach t in array array['missions', 'mission_transitions', 'mission_messages', 'runs', 'run_etapes'] loop
    execute format('alter table mkt.%I enable row level security', t);
    execute format('create policy app on mkt.%I for select to bh_app using (departement_id in (select mkt.departements_visibles()))', t);
    execute format('create policy agent on mkt.%I for select to bh_agent using (departement_id = mkt.departement_courant())', t);
  end loop;
end $$;

alter table mkt.mission_dependances enable row level security;
create policy app on mkt.mission_dependances for select to bh_app
  using (mission_id in (select id from mkt.missions));
create policy agent on mkt.mission_dependances for select to bh_agent
  using (mission_id in (select id from mkt.missions));

alter table mkt.transitions_permises enable row level security;
create policy lecture on mkt.transitions_permises for select to bh_app, bh_agent using (true);

grant select on mkt.missions, mkt.mission_dependances, mkt.mission_transitions, mkt.mission_messages,
                mkt.runs, mkt.run_etapes, mkt.transitions_permises to bh_app, bh_agent;
revoke execute on function mkt.transition(uuid, text, text, text, text, text) from public;
