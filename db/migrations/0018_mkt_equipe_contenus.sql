-- AI Marketing Department, lot L7 : équipe constituée après la stratégie, contenus à valider,
-- propositions de cibles de prospection (reliées à hub.lignes, l'équipe prospection de BH).

create table mkt.contenus (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  mission_id uuid references mkt.missions(id) on delete set null,
  canal text not null,
  format text not null,
  titre text not null default '',
  texte text not null,
  appel_action text not null default '',
  cible text not null default '',
  variante text not null default '',
  statut text not null default 'a_valider' check (statut in ('a_valider', 'valide', 'refuse', 'publie')),
  commentaire text,
  decide_par uuid references hub.utilisateurs(id),
  decide_le timestamptz,
  cree_le timestamptz not null default now()
);
create index on mkt.contenus (departement_id, statut);

create table mkt.propositions_cibles (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  mission_id uuid references mkt.missions(id) on delete set null,
  proposition jsonb not null,
  volume int,
  notes text[] not null default '{}',
  ligne_code text references hub.lignes(code) on delete set null,
  statut text not null default 'proposee' check (statut in ('proposee', 'creee', 'ecartee')),
  decide_par uuid references hub.utilisateurs(id),
  decide_le timestamptz,
  cree_le timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['contenus', 'propositions_cibles'] loop
    execute format('alter table mkt.%I enable row level security', t);
    execute format('create policy app on mkt.%I for select to bh_app using (departement_id in (select mkt.departements_visibles()))', t);
    execute format('create policy agent on mkt.%I for select to bh_agent using (departement_id = mkt.departement_courant())', t);
  end loop;
end $$;
grant select on mkt.contenus, mkt.propositions_cibles to bh_app, bh_agent;
