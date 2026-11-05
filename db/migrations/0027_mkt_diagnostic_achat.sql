-- AI Marketing Department : découverte centrée sur la façon dont les clients achètent, hypothèses
-- séparées des dires du propriétaire, et stratégie « non aboutie » (contrôles non passés).
alter table mkt.profils
  add column clients_actuels jsonb not null default '{}',
  add column reseau jsonb not null default '{}',
  add column marge jsonb not null default '{}',
  add column capacite_production jsonb not null default '{}',
  add column frein_achat jsonb not null default '{}',
  add column hypotheses jsonb not null default '[]';

alter table mkt.strategies drop constraint strategies_statut_check;
alter table mkt.strategies add constraint strategies_statut_check check (statut in ('proposee', 'validee', 'refusee', 'modifications_demandees', 'remplacee', 'a_reexaminer', 'non_aboutie'));
