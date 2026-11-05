-- Comptages d'entreprises du registre gardés avec les autres mesures : le marché annoncé par une
-- stratégie se contrôle contre eux (il se compte en entreprises, pas en membres LinkedIn).
alter table mkt.mesures drop constraint mesures_type_check;
alter table mkt.mesures add constraint mesures_type_check check (type in ('volumes_google', 'audience_linkedin', 'comptage_entreprises'));
