-- AI Marketing Department : plafonds publicitaires mensuels d'une société (direction), toutes régies
-- confondues (« toutes ») et par régie. Le propriétaire fixe le MAXIMUM ; le plafond COURANT (celui
-- qui s'applique) est réglé par le propriétaire, ou ajusté par le directeur ou un expert de campagne,
-- jamais au-delà du maximum. Seules les dépenses réelles comptent (la simulation ne coûte rien).
create table mkt.plafonds_pub (
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  regie text not null check (regie in ('toutes', 'linkedin_ads', 'google_ads', 'chatgpt_ads')),
  maximum_cents bigint not null check (maximum_cents >= 0),
  courant_cents bigint not null check (courant_cents >= 0),
  regle_par_type text not null check (regle_par_type in ('utilisateur', 'directeur', 'agent')),
  regle_par text,
  motif text,
  applique_regie text,                      -- plafond aussi posé chez la régie (ex. « openai »), sinon appliqué par BH
  maj_le timestamptz not null default now(),
  primary key (departement_id, regie),
  check (courant_cents <= maximum_cents)
);
alter table mkt.plafonds_pub enable row level security;
create policy app on mkt.plafonds_pub for select to bh_app using (departement_id in (select mkt.departements_visibles()));
create policy agent on mkt.plafonds_pub for select to bh_agent using (departement_id = mkt.departement_courant());
grant select on mkt.plafonds_pub to bh_app, bh_agent;
