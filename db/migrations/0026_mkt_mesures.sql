-- AI Marketing Department : mesures de marché faites par les agents (volumes de recherche Google,
-- audience et prix LinkedIn). Gardées par mission, elles servent de preuve : un canal payant n'est
-- retenu, et une campagne n'est proposée, que sur des chiffres mesurés ; le propriétaire les voit.
create table mkt.mesures (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  mission_id uuid references mkt.missions(id) on delete set null,
  type text not null check (type in ('volumes_google', 'audience_linkedin')),
  statut text not null check (statut in ('mesure', 'acces_en_attente', 'sans_compte', 'erreur')),
  entree jsonb not null,
  resultat jsonb not null,
  cree_le timestamptz not null default now()
);
create index on mkt.mesures (mission_id);
create index on mkt.mesures (departement_id, cree_le desc);
alter table mkt.mesures enable row level security;
create policy app on mkt.mesures for select to bh_app using (departement_id in (select mkt.departements_visibles()));
create policy agent on mkt.mesures to bh_agent using (departement_id = mkt.departement_courant()) with check (departement_id = mkt.departement_courant());
grant select on mkt.mesures to bh_app, bh_agent;
grant insert on mkt.mesures to bh_agent;

-- Estimation d'une campagne proposée, tirée des mesures (recherches ou audience, prix du clic, clics et leads attendus).
alter table mkt.campagnes add column estimation jsonb;
grant select (estimation) on mkt.campagnes to bh_app, bh_agent;

-- Stratégie proposée qui retenait une régie payante sans mesure de la demande : le directeur la refait.
alter table mkt.strategies drop constraint strategies_statut_check;
alter table mkt.strategies add constraint strategies_statut_check check (statut in ('proposee', 'validee', 'refusee', 'modifications_demandees', 'remplacee', 'a_reexaminer'));
