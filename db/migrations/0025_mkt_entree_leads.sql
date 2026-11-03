-- AI Marketing Department : entrée des leads du site. Le site d'une société (formulaires,
-- rendez-vous, souscriptions) envoie chaque demande à BH avec sa campagne d'origine (utm), par une
-- adresse protégée par une clé propre à la société. Un lead = une personne identifiable (e-mail),
-- comptée une fois ; ses demandes suivantes la font avancer (rendez-vous, client). Un test anonyme
-- n'est qu'un signal d'intérêt, compté par campagne.

-- Clé d'entrée d'une société : seule son empreinte (sha256) est gardée.
create table mkt.entrees_leads (
  departement_id uuid primary key references mkt.departements(id) on delete cascade,
  cle_empreinte text not null,
  cree_le timestamptz not null default now(),
  derniere_reception_le timestamptz,
  receptions int not null default 0
);
alter table mkt.entrees_leads enable row level security;
create policy app on mkt.entrees_leads for select to bh_app using (departement_id in (select mkt.departements_visibles()));
grant select (departement_id, cree_le, derniere_reception_le, receptions) on mkt.entrees_leads to bh_app;

-- Chaque demande reçue (rejouable : une même référence n'est comptée qu'une fois).
create table mkt.leads_evenements (
  id uuid primary key default gen_random_uuid(),
  departement_id uuid not null references mkt.departements(id) on delete cascade,
  ref_externe text not null,
  type text not null check (type in ('interet', 'lead', 'rendez_vous', 'client')),
  lead_id uuid references mkt.leads(id) on delete set null,
  campagne_id uuid references mkt.campagnes(id) on delete set null,
  origine jsonb,
  essai boolean not null default false,
  recu_le timestamptz not null default now(),
  unique (departement_id, ref_externe)
);
create index on mkt.leads_evenements (campagne_id) where campagne_id is not null;
do $$
declare t text;
begin
  foreach t in array array['leads_evenements'] loop
    execute format('alter table mkt.%I enable row level security', t);
    execute format('create policy app on mkt.%I for select to bh_app using (departement_id in (select mkt.departements_visibles()))', t);
    execute format('create policy agent on mkt.%I for select to bh_agent using (departement_id = mkt.departement_courant())', t);
  end loop;
end $$;
grant select on mkt.leads_evenements to bh_app, bh_agent;

-- Origine du lead (première demande identifiée) et câblage vérifié de la page d'arrivée.
alter table mkt.leads add column origine jsonb;
alter table mkt.campagnes add column cablage jsonb;
grant select (origine) on mkt.leads to bh_app, bh_agent;
grant select (cablage) on mkt.campagnes to bh_app, bh_agent;
