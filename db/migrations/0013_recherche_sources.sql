-- Pages réellement lues par le conseiller pour une réponse : affichées sous la réponse,
-- pour que « j'ai lu votre site » soit vérifiable.
alter table hub.recherche_messages add column sources text[] not null default '{}';
