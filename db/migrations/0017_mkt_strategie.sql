-- AI Marketing Department, lot L6 : stratégie versionnée, approbations à périmètre, budget.
--
-- Une stratégie n'est jamais écrasée : chaque proposition est une version. La valider ne donne
-- aucun droit de publier ni de dépenser : chaque dépense passera par une approbation à périmètre
-- (plateforme, compte, montants, période, actions permises) et une réservation au grand livre.

create table mkt.strategies (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  version int not null check (version > 0),
  statut text not null default 'proposee'
    check (statut in ('proposee', 'validee', 'refusee', 'modifications_demandees', 'remplacee')),
  mission_id uuid references mkt.missions(id) on delete set null,
  livrable_id uuid references mkt.livrables(id) on delete set null,
  contenu jsonb not null,
  calculs jsonb not null default '{}',
  budget_mensuel_cents bigint not null default 0,
  devise char(3) not null default 'EUR',
  commentaire_proprietaire text,
  decidee_par uuid references hub.utilisateurs(id),
  decidee_le timestamptz,
  cree_le timestamptz not null default now(),
  unique (departement_id, version)
);
create index on mkt.strategies (departement_id, version desc);

alter table mkt.directeurs add foreign key (strategie_reference_id) references mkt.strategies(id);

create table mkt.approbations (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  type text not null check (type in ('strategie', 'depense', 'publication', 'plan_mission', 'agent')),
  objet_type text not null,
  objet_id uuid,
  objet_version int,
  titre text not null,
  perimetre jsonb not null default '{}',
  montant_cents bigint,
  devise char(3) default 'EUR',
  valide_du timestamptz,
  valide_au timestamptz,
  statut text not null default 'demandee'
    check (statut in ('demandee', 'approuvee', 'refusee', 'modifications_demandees', 'revoquee', 'expiree')),
  demandee_par_type text not null check (demandee_par_type in ('directeur', 'agent', 'systeme')),
  demandee_par_id text,
  justification text,
  decidee_par uuid references hub.utilisateurs(id),
  decidee_le timestamptz,
  motif text,
  cree_le timestamptz not null default now()
);
create index on mkt.approbations (departement_id, statut);

-- Grand livre : allocation (plafond mensuel par canal, issue d'une stratégie validée), réservation
-- (avant une dépense), consommation (dépense constatée), libération (réservation annulée).
create table mkt.budget_mouvements (
  id bigint generated always as identity primary key,
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  approbation_id uuid references mkt.approbations(id) on delete set null,
  canal text not null,
  type text not null check (type in ('allocation', 'reservation', 'consommation', 'liberation')),
  montant_cents bigint not null check (montant_cents >= 0),
  mois char(7) not null check (mois ~ '^\d{4}-\d{2}$|^\*{7}$'),  -- 'AAAA-MM', ou '*******' pour un plafond mensuel récurrent
  simulation boolean not null default false,
  reference text,
  motif text,
  cree_le timestamptz not null default now()
);
create index on mkt.budget_mouvements (departement_id, canal, mois);

-- Solde d'un canal pour un mois : plafond mensuel récurrent − réservations − consommations + libérations.
create view mkt.budget_soldes with (security_invoker = true) as
  select d.departement_id, d.canal, m.mois,
    coalesce(sum(case when d.type = 'allocation' then d.montant_cents end), 0) as plafond_cents,
    coalesce((select sum(case x.type when 'reservation' then x.montant_cents when 'consommation' then x.montant_cents when 'liberation' then -x.montant_cents else 0 end)
              from mkt.budget_mouvements x where x.departement_id = d.departement_id and x.canal = d.canal and x.mois = m.mois), 0) as engage_cents
  from mkt.budget_mouvements d
  cross join lateral (select to_char(now(), 'YYYY-MM') as mois) m
  where d.type = 'allocation'
  group by d.departement_id, d.canal, m.mois;

do $$
declare t text;
begin
  foreach t in array array['strategies', 'approbations', 'budget_mouvements'] loop
    execute format('alter table mkt.%I enable row level security', t);
    execute format('create policy app on mkt.%I for select to bh_app using (departement_id in (select mkt.departements_visibles()))', t);
    execute format('create policy agent on mkt.%I for select to bh_agent using (departement_id = mkt.departement_courant())', t);
  end loop;
end $$;
grant select on mkt.strategies, mkt.approbations, mkt.budget_mouvements, mkt.budget_soldes to bh_app, bh_agent;
