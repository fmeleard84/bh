-- AI Marketing Department : pilotage. Visuels de campagne (Rédaction), suivi des leads jusqu'au
-- client, analyses de performance et leurs réallocations proposées.

-- Visuels d'une campagne commandés à la Rédaction (à la charte du média).
alter table mkt.campagnes add column visuels_cle text unique;
alter table mkt.campagnes add column visuels_statut text check (visuels_statut in ('commandes', 'prets', 'erreur'));
alter table mkt.campagnes add column visuels jsonb not null default '[]';

-- Suivi des leads : chaque lead avance de « nouveau » à « client » (ou « perdu »), à la main ou
-- depuis la prospection. Les étapes alimentent l'entonnoir réel comparé à celui de la stratégie.
alter table mkt.leads add column etape text not null default 'nouveau'
  check (etape in ('nouveau', 'contacte', 'rendez_vous', 'demo', 'client', 'perdu'));
alter table mkt.leads add column etape_le timestamptz not null default now();
alter table mkt.leads add column contact text;
alter table mkt.leads add column email text;
alter table mkt.leads add column valeur_mensuelle_eur numeric(12, 2);
alter table mkt.leads add column note text;
alter table mkt.leads add column ref_externe text;
create unique index on mkt.leads (departement_id, ref_externe) where ref_externe is not null;

create table mkt.leads_etapes (
  id bigint generated always as identity primary key,
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  lead_id uuid not null references mkt.leads(id) on delete cascade,
  de text, vers text not null,
  par uuid references hub.utilisateurs(id),
  cree_le timestamptz not null default now()
);

-- Analyses de performance (Analyste de performance) : constats, verdicts par canal, réallocations.
create table mkt.analyses (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  mission_id uuid references mkt.missions(id) on delete set null,
  periode text not null,
  faits jsonb not null,
  contenu jsonb not null,
  statut text not null default 'proposee' check (statut in ('proposee', 'appliquee', 'refusee', 'sans_reallocation')),
  strategie_id uuid references mkt.strategies(id),
  decidee_par uuid references hub.utilisateurs(id),
  decidee_le timestamptz,
  cree_le timestamptz not null default now()
);
create index on mkt.analyses (departement_id, cree_le desc);

do $$
declare t text;
begin
  foreach t in array array['leads_etapes', 'analyses'] loop
    execute format('alter table mkt.%I enable row level security', t);
    execute format('create policy app on mkt.%I for select to bh_app using (departement_id in (select mkt.departements_visibles()))', t);
    execute format('create policy agent on mkt.%I for select to bh_agent using (departement_id = mkt.departement_courant())', t);
  end loop;
end $$;
grant select on mkt.leads_etapes, mkt.analyses to bh_app, bh_agent;
