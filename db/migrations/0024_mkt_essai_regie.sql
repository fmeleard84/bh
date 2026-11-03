-- Dernier essai à blanc de chaque compte publicitaire (campagne créée en brouillon, relue, supprimée) :
-- le rapport reste affiché sur la page Campagnes.
alter table mkt.connexions add column dernier_essai jsonb;
grant select (dernier_essai) on mkt.connexions to bh_app, bh_agent;
