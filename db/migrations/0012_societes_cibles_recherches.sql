-- BH — Une société, plusieurs cibles, une conversation pour les définir.
--
-- Jusqu'ici une marque = une ligne. Désormais une société (la marque qui prospecte) porte
-- plusieurs cibles ; une cible reste une ligne (hub.lignes), rien ne change pour les flux.
-- Les boîtes d'envoi appartiennent à la société : toutes ses cibles s'en servent.
-- « Mes recherches » garde les échanges avec le conseiller qui propose et ajuste les cibles.

create table hub.societes (
  code text primary key check (code ~ '^[a-z0-9_]+$'),
  nom text not null,
  raison_sociale text,
  site text,
  presentation text,
  cree_par uuid references hub.utilisateurs(id),
  cree_le timestamptz not null default now()
);

insert into hub.societes (code, nom, raison_sociale, site, presentation) values
  ('ttgg', 'Tonton Gégé', 'Tonton Gégé', 'tontongg.com',
   'Plateforme pour les domaines viticoles indépendants : vente aux professionnels, catalogue, commandes. TTGG Pro outille les agents commerciaux en vins.'),
  ('velosiq', 'Velosiq', 'DeltaPro', 'velosiq.com',
   'Logiciel pour les commissionnaires de transport et déclarants en douane : déclarations, conformité, suivi des dossiers.'),
  ('isoligne', 'Isoligne', 'LUNA', 'isoligne.com',
   'Mesure ce qu''un assistant IA peut lire d''un site (catalogue, prix, disponibilité, FAQ) et dit ce qu''il faut corriger pour être cité.');

alter table hub.lignes
  add column societe_code text references hub.societes(code),
  add column description text,
  add column sequence_modele jsonb not null default '{}';

update hub.lignes set societe_code = case code
  when 'ttgg_agents' then 'ttgg' when 'velosiq_transit' then 'velosiq' when 'isoligne_pme' then 'isoligne' end;
alter table hub.lignes alter column societe_code set not null;
create index on hub.lignes (societe_code);

-- Modèle de séquence : une consigne (l'angle de chaque message) et un exemple facultatif
-- dont le Rédacteur reprend la structure et le ton, jamais les faits.
update hub.lignes set sequence_modele = jsonb_build_object(
  'j0', jsonb_build_object('consigne', 'Dire qui écrit et pour quelle société, citer un constat précis, finir par une seule question simple.', 'exemple', ''),
  'j7', jsonb_build_object('consigne', 'Relance sous un autre angle : un autre constat ou l''offre d''entrée. Une question.', 'exemple', ''),
  'j14', jsonb_build_object('consigne', 'Dernier message, court et poli, qui laisse la porte ouverte.', 'exemple', ''),
  'linkedin_note', jsonb_build_object('consigne', 'Note d''invitation qui cite le constat, sans lien.', 'exemple', ''),
  'script_appel', jsonb_build_object('consigne', 'Qui appelle, pourquoi ce compte (le constat), une question ouverte.', 'exemple', ''));

-- Sociétés visibles : l'administrateur voit tout ; les autres, les sociétés dont ils voient une cible.
create function hub.societes_visibles() returns setof text language sql stable security definer set search_path = hub as $$
  select s.code from hub.societes s
  where exists (select 1 from hub.utilisateurs u where u.id = hub.utilisateur_courant() and u.super_admin and u.actif)
     or exists (select 1 from hub.lignes l where l.societe_code = s.code and l.code in (select hub.lignes_visibles()))
$$;

alter table hub.societes enable row level security;
create policy societes_lecture on hub.societes for select using (code in (select hub.societes_visibles()));

create table hub.recherches (
  id uuid primary key default gen_random_uuid(),
  societe_code text not null references hub.societes(code) on delete cascade,
  titre text not null default 'Nouvelle recherche',
  cree_par uuid references hub.utilisateurs(id),
  cree_le timestamptz not null default now(),
  maj_le timestamptz not null default now()
);
create index on hub.recherches (societe_code, maj_le desc);

create table hub.recherche_messages (
  id uuid primary key default gen_random_uuid(),
  recherche_id uuid not null references hub.recherches(id) on delete cascade,
  role text not null check (role in ('utilisateur', 'assistant')),
  contenu text not null,
  proposition jsonb,
  appliquee_a text references hub.lignes(code) on delete set null,
  cree_le timestamptz not null default now()
);
create index on hub.recherche_messages (recherche_id, cree_le);

alter table hub.recherches enable row level security;
alter table hub.recherche_messages enable row level security;
create policy p on hub.recherches using (societe_code in (select hub.societes_visibles()));
create policy p on hub.recherche_messages using (recherche_id in (select id from hub.recherches));

-- Écritures par le serveur (sysSql) après contrôle des droits ; l'application ne fait que lire.
revoke insert, update on hub.societes, hub.recherches, hub.recherche_messages from bh_app;
grant select on hub.societes, hub.recherches, hub.recherche_messages to bh_app;
