# AI Marketing Department — Modèle de données

Version 2 — 2026-11-01. Statut : **schéma logique acté, migrations à écrire lot par lot**. Aucune migration n'est
créée. Conventions de BH reprises : identifiants en français, `cree_le` / `maj_le`, toute donnée
collectée porte `source` et date, écritures sensibles faites par le serveur après contrôle.

Schéma dédié : **`mkt`**, dans la base BH. Le département s'appuie sur `hub.societes` (identité de
la marque) et `hub.utilisateurs` (propriétaire, approbateurs).

## 1. Correspondance avec le modèle indicatif du dossier

| Dossier (04) | Proposé | Remarque |
|---|---|---|
| `marketing_departments` | `mkt.departements` | 1:1 avec `hub.societes` |
| `department_profiles` | `mkt.profils` | versionné |
| `marketing_directors` | `mkt.directeurs` | 1:1 avec le département |
| `marketing_strategies` | `mkt.strategies` | versionnée, jamais écrasée |
| `agent_definitions` / `agent_versions` | `mkt.agents` / `mkt.agent_versions` | global |
| `department_agent_assignments` | `mkt.affectations` | |
| `marketing_tasks` | `mkt.missions` + `mkt.mission_dependances` + `mkt.mission_transitions` | machine à états |
| `agent_runs` | `mkt.runs` + `mkt.run_etapes` | étapes checkpointées |
| `marketing_approvals` | `mkt.approbations` | à périmètre |
| `external_connections` | `mkt.connexions` | jeton chiffré |
| `campaigns` / `campaign_metrics` | `mkt.campagnes` / `mkt.metriques` | |
| `leads` | `mkt.leads` | relie `hub.entreprises` / `hub.contacts` quand c'est du B2B français |
| `knowledge_documents` | `mkt.sources`, `mkt.faits`, `mkt.memoires`, `mkt.segments`, `mkt.connaissances` | séparés par nature |
| `decision_log` | `mkt.decisions` | |
| `audit_events` | `mkt.audit` | append-only |
| — | `mkt.mission_messages`, `mkt.simulations`, `mkt.evenements_directeur`, `mkt.agenda`, `mkt.livrables`, `mkt.actions_externes`, `mkt.budget_mouvements`, `mkt.conversations`, `mkt.messages`, `mkt.reglages` | ajouts nécessaires |

## 2. Diagramme

```mermaid
erDiagram
  HUB_SOCIETES ||--|| DEPARTEMENTS : "identité"
  DEPARTEMENTS ||--|| DIRECTEURS : a
  DEPARTEMENTS ||--o{ PROFILS : versions
  DEPARTEMENTS ||--o{ STRATEGIES : versions
  DEPARTEMENTS ||--o{ AFFECTATIONS : recrute
  AGENTS ||--o{ AGENT_VERSIONS : publie
  AGENT_VERSIONS ||--o{ AFFECTATIONS : "est recrutée"
  DEPARTEMENTS ||--o{ MISSIONS : pilote
  AFFECTATIONS ||--o{ MISSIONS : réalise
  MISSIONS ||--o{ MISSIONS : "sous-missions"
  MISSIONS ||--o{ MISSION_DEPENDANCES : dépend
  MISSIONS ||--o{ RUNS : exécutions
  RUNS ||--o{ RUN_ETAPES : étapes
  RUNS ||--o{ LIVRABLES : produit
  LIVRABLES }o--o{ SOURCES : cite
  DEPARTEMENTS ||--o{ FAITS : sait
  DEPARTEMENTS ||--o{ MEMOIRES : retient
  DEPARTEMENTS ||--o{ SEGMENTS : indexe
  DEPARTEMENTS ||--o{ APPROBATIONS : demande
  STRATEGIES ||--o{ CAMPAGNES : engendre
  DEPARTEMENTS ||--o{ CONNEXIONS : possède
  CAMPAGNES ||--o{ ACTIONS_EXTERNES : "actions"
  APPROBATIONS ||--o{ ACTIONS_EXTERNES : autorise
  APPROBATIONS ||--o{ BUDGET_MOUVEMENTS : couvre
  CAMPAGNES ||--o{ METRIQUES : mesure
  CAMPAGNES ||--o{ LEADS : génère
  DEPARTEMENTS ||--o{ EVENEMENTS_DIRECTEUR : reçoit
  DEPARTEMENTS ||--o{ DECISIONS : trace
  DEPARTEMENTS ||--o{ AUDIT : journal
```

## 3. Tables (schéma logique)

Colonnes communes non répétées : `id uuid primary key default gen_random_uuid()`, `cree_le
timestamptz not null default now()`. Toute table départementale porte
`departement_id uuid not null references mkt.departements(id)` et un index sur
`(departement_id, statut)` ou `(departement_id, cree_le desc)`.

### 3.1 Départements et directeur
```sql
mkt.reglages (cle text primary key, valeur jsonb)           -- arret_global, plafonds globaux
mkt.departements (
  societe_code text not null unique references hub.societes(code),
  proprietaire_id uuid not null references hub.utilisateurs(id),
  secteur text, perimetre_marche jsonb not null default '{}',   -- pays, zones, types de contacts
  objectifs_initiaux text,
  statut text not null check (statut in ('discovery','audit','strategie_proposee','actif','en_pause','archive')),
  suspendu boolean not null default false, suspendu_motif text,
  maj_le timestamptz)
mkt.membres (departement_id, utilisateur_id, role check in ('proprietaire','approbateur','lecteur'),
             primary key (departement_id, utilisateur_id))
mkt.directeurs (
  departement_id unique, politique jsonb not null,              -- règles de décision
  autonomie jsonb not null,                                      -- par type d'action (Architecture §8.2)
  modele_politique jsonb not null,
  etat text check (etat in ('actif','en_pause','suspendu')),
  profil_reference_id uuid, strategie_reference_id uuid,
  dernier_tour_le timestamptz, dernier_battement_le timestamptz)
mkt.profils (
  departement_id, version int, unique (departement_id, version),
  offre jsonb, modele_economique jsonb, marches jsonb, segments jsonb, cycle_vente jsonb,
  valeur_client jsonb, capacite_commerciale jsonb, contraintes jsonb,
  questions_ouvertes jsonb not null default '[]',
  valide_par uuid, valide_le timestamptz, cree_par_type text, cree_par_id text)
```

### 3.2 Conversation et événements
```sql
mkt.conversations (departement_id, titre, maj_le)
mkt.messages (conversation_id, departement_id, role check in ('proprietaire','directeur'),
              contenu text, decisions_ids uuid[], sources_ids uuid[])
mkt.evenements_directeur (departement_id, type text, charge jsonb, traite_par_run uuid, traite_le timestamptz)
  -- index partiel (departement_id) where traite_le is null
mkt.agenda (departement_id, echeance timestamptz, objet text, recurrence text,  -- cron
            actif boolean, derniere_execution_le timestamptz)
mkt.decisions (departement_id, run_id, type text, charge jsonb, justification text,
               resultat text check in ('appliquee','refusee_politique','en_attente_approbation','erreur'),
               motif_refus text)
```

### 3.3 Catalogue d'agents (global, sans donnée d'entreprise)
```sql
mkt.agents (slug text unique, nom, specialite, categorie,
            statut check in ('brouillon','publie','retire'))
mkt.agent_versions (
  agent_id, version text, unique (agent_id, version),          -- semver
  instructions_chemin text, instructions_hash text,
  schema_entree jsonb, schema_sortie jsonb,
  outils text[] not null,                                       -- noms du Tool Registry
  modele_politique jsonb, plafonds jsonb,                       -- pas, jetons, coût, durée
  evaluation jsonb,                                             -- suite de contrôles
  statut check in ('brouillon','en_evaluation','publiee','retiree'),
  publiee_par uuid, publiee_le timestamptz)
  -- une version publiée est immuable (déclencheur)
mkt.demandes_agent (departement_id, competence text, justification text, agent_proche text,
                    statut check in ('ouverte','acceptee','refusee','realisee'), agent_version_id uuid)
mkt.affectations (departement_id, agent_version_id, nom, objet,
                  statut check in ('active','terminee'), justification text)
```

### 3.4 Missions et exécutions
```sql
mkt.missions (
  departement_id, parent_id uuid, affectation_id uuid,         -- null pour tour_directeur
  type text check in ('tour_directeur','agent'),
  titre, brief jsonb not null, criteres_acceptation jsonb,
  outils_accordes text[] not null default '{}',
  contexte jsonb,                                                -- extrait figé
  priorite int default 50,
  statut text not null check in ('draft','planned','awaiting_approval','approved','queued','running',
          'waiting','succeeded','rejected','cancelled','paused','failed','blocked','expired'),
  motif_statut text, attend jsonb,                               -- événement attendu
  essais int default 0, essais_max int default 3, prochain_essai_le timestamptz,
  lease_par text, lease_jusqu_a timestamptz,
  plafonds jsonb, cout_cents numeric default 0,
  planifiee_le timestamptz, echeance timestamptz, cree_par_type text, cree_par_id text, maj_le timestamptz)
  -- index (statut, prochain_essai_le), (departement_id, statut)
  -- unique (departement_id) where type='tour_directeur' and statut in ('queued','running')
mkt.mission_dependances (mission_id, depend_de uuid, primary key (mission_id, depend_de))
mkt.mission_transitions (mission_id, departement_id, de, vers, acteur_type, acteur_id, motif)
mkt.runs (departement_id, mission_id, agent_version_id, statut, debut_le, fin_le,
          jetons_entree int, jetons_sortie int, cout_cents numeric, erreur_code, erreur text)
mkt.run_etapes (run_id, departement_id, rang int, unique (run_id, rang),
                type check in ('modele','outil'), nom, entree jsonb, sortie jsonb,
                cle_idempotence text, modele text, jetons int, cout_cents numeric, duree_ms int, erreur text)
mkt.mission_messages (mission_id, departement_id, rang int, auteur check in ('directeur','agent','proprietaire','systeme'),
                      type check in ('brief','cadrage','validation_cadrage','clarification_requise','reponse',
                                     'livrable_soumis','revue','escalade'),
                      contenu jsonb not null, unique (mission_id, rang))   -- fil du protocole de brief
mkt.livrables (departement_id, mission_id, run_id, type, version int, contenu jsonb,  -- validé par schema_sortie
               evaluation jsonb, statut check in ('soumis','accepte','renvoye'), revu_par_type, revu_motif)
```

### 3.5 Connaissance et mémoire
```sql
mkt.sources (departement_id, url, titre, type, outil, collecte_le timestamptz not null,
             hash text, extrait text, unique (departement_id, hash))
mkt.livrable_sources (livrable_id, source_id, primary key (livrable_id, source_id))
mkt.faits (departement_id, sujet, enonce, statut check in ('fait','hypothese','inconnu','contredit'),
           sources_ids uuid[], confiance numeric, valide_par uuid, valide_le timestamptz, remplace_id uuid)
mkt.memoires (departement_id, type check in ('decision','apprentissage','preference','contrainte'),
              contenu, importance int, provenance jsonb, expire_le timestamptz)
mkt.segments (departement_id, objet_type, objet_id, texte, tsv tsvector,
              embedding vector(1024))                            -- HNSW cosinus + GIN tsv
mkt.connaissances (departement_id uuid null, statut check in ('proposee','approuvee'),
                   titre, contenu, origine jsonb)                -- null = global approuvé, anonymisé
-- Fonction : mkt.rechercher(p_requete text, p_embedding vector, k int) security invoker
--   → RRF(HNSW, tsvector) sur segments où departement_id = app.departement_id
```

### 3.6 Stratégie, approbations, budget
```sql
mkt.strategies (
  departement_id, version int, unique (departement_id, version), parent_id uuid,
  statut check in ('brouillon','proposee','validee','refusee','remplacee'),
  resume, analyse_marche jsonb, analyse_concurrence jsonb, segments jsonb, personas jsonb,
  positionnement jsonb, propositions_valeur jsonb,
  canaux jsonb,                       -- retenus ET écartés, avec justification
  strategie_editoriale jsonb, strategie_acquisition jsonb,
  budget_previsionnel jsonb, objectifs jsonb, planning jsonb, kpis jsonb, plan_tests jsonb,
  risques jsonb, sources_ids uuid[], livrables_ids uuid[], validee_le timestamptz)
mkt.approbations (
  departement_id, type check in ('strategie','budget','plan_mission','publication','depense','agent'),
  objet_type, objet_id uuid, objet_version int,
  perimetre jsonb not null,           -- plateforme, compte, campagne, actions[], montants, devise, période, arrêts
  montant_cents bigint, devise char(3), valide_du timestamptz, valide_au timestamptz,
  statut check in ('demandee','approuvee','refusee','modifications_demandees','revoquee','expiree'),
  demandee_par_type, demandee_par_id, justification,
  decidee_par uuid references hub.utilisateurs(id), decidee_le timestamptz, motif, revoquee_le timestamptz)
mkt.budget_mouvements (
  departement_id, approbation_id, canal text,
  type check in ('allocation','reservation','consommation','liberation'),
  montant_cents bigint not null, devise char(3), action_externe_id uuid, run_id uuid, motif)
  -- vue mkt.budget_soldes(departement_id, canal) ; contrôle dans la transaction de autoriser()
```

### 3.7 Connexions, campagnes, actions, métriques, leads
```sql
mkt.connexions (departement_id, fournisseur, compte_externe text, compte_libelle,
                scopes text[], jeton_chiffre bytea, jeton_expire_le timestamptz,
                statut check in ('active','a_reconnecter','revoquee'),
                mode_defaut check in ('live','sandbox','simulation','dry_run'), dernier_test jsonb, maj_le)
  -- jeton_chiffre jamais lisible par bh_app (colonne révoquée)
mkt.campagnes (departement_id, strategie_id, plateforme, connexion_id, id_externe text,
               nom, objectif, statut_interne, statut_plateforme, statut_relu_le timestamptz,
               mode check in ('live','sandbox','simulation','dry_run'), budget_total_cents, budget_jour_cents, devise,
               debut_le, fin_le, hypotheses jsonb, regles_arret jsonb, cree_par_run uuid, maj_le)
mkt.actions_externes (departement_id, connexion_id, campagne_id, approbation_id,
                      capacite text, mode, cle_idempotence text unique,
                      requete_expurgee jsonb, reponse_expurgee jsonb, id_externe text,
                      statut check in ('preparee','envoyee','confirmee','echec','simulee','dry_run'),
                      verifie_le timestamptz, erreur text, run_id uuid)
mkt.metriques (departement_id, campagne_id, nom, valeur numeric, unite,
               periode_debut, periode_fin, source text not null, collecte_le timestamptz not null,
               nature check in ('plateforme','business'),
               unique (campagne_id, nom, periode_debut, periode_fin, source))
mkt.kpis (departement_id, strategie_id, nom, definition, formule jsonb, cible numeric, unite, sens)
mkt.leads (departement_id, campagne_id, source text not null, id_externe text,
           siren char(9) references hub.entreprises, contact_id uuid references hub.contacts,
           donnees_ref jsonb,                    -- minimisées
           base_legale text not null, consentement jsonb,
           qualification check in ('a_qualifier','qualifie','non_qualifie','exclu'),
           qualification_motif text, manquants jsonb, transmis_le timestamptz, transmis_vers text,
           unique (departement_id, source, id_externe))
mkt.apprentissages (departement_id, campagne_id, hypothese, resultat, ecart jsonb,
                    explication, recommandation, statut check in ('departemental','propose_global'),
                    issu_de_simulation boolean not null)   -- jamais mélangé à la mémoire réelle
mkt.simulations (departement_id, connexion_id, plateforme, graine bigint, profil jsonb,  -- calibrage plateforme × secteur
                 horloge timestamptz)                       -- le simulateur avance les jours à son rythme
```

### 3.8 Journal
```sql
mkt.audit (id bigint generated always as identity primary key, departement_id uuid null,
           acteur_type check in ('utilisateur','directeur','agent','systeme'), acteur_id text,
           action text, cible_type, cible_id, autorisation_ref uuid, resultat, metadonnees_expurgees jsonb,
           cree_le timestamptz default now())
-- revoke update, delete pour bh_app et bh_agent ; déclencheur qui refuse toute modification
```

## 4. RLS et rôles

| Rôle | Usage | Règle |
|---|---|---|
| `bh_app` (existant) | Pages web | `departement_id in mkt.departements_visibles()` (propriétaire, membre, ou super-admin via `hub.societes_visibles()`) ; écritures sensibles révoquées, passées par le serveur |
| `bh_agent` (nouveau) | Runtimes et outils dans le worker | `departement_id = nullif(current_setting('app.departement_id', true), '')::uuid` ; aucune table d'un autre département n'est visible ; lecture du catalogue global ; aucune lecture de `connexions.jeton_chiffre` |
| propriétaire du schéma | Orchestrateur (leases, transitions), migrations, scripts | sans RLS, jamais exposé aux outils |

Tables globales (`agents`, `agent_versions`, `connaissances` où `departement_id is null` et
`statut = 'approuvee'`) : lecture seule pour `bh_app` et `bh_agent`.

## 5. Contraintes et index

- Index sur `departement_id`, `statut`, `planifiee_le`, `prochain_essai_le`, `echeance`.
- Versions immuables (stratégies validées, versions d'agents publiées) : déclencheurs.
- Suppression logique (`statut = 'archive'`) pour départements et campagnes ; `on delete cascade`
  seulement pour les données dérivées (segments, étapes).
- Idempotence : `actions_externes.cle_idempotence unique`, `run_etapes (run_id, rang) unique`.
- Rétention proposée : `run_etapes.entree/sortie` purgées après 90 jours (résumé conservé),
  métriques conservées, audit conservé. À confirmer (`OPEN_DECISIONS.md` D11).
- Données personnelles : les leads référencent `hub.contacts` quand il existe ; pas de copie.

## 6. Tests de base de données prévus
- Négatifs inter-départements pour chaque table `mkt`, sous `bh_app` (deux utilisateurs) et sous
  `bh_agent` (deux départements), y compris en passant un identifiant étranger.
- Transitions illégales refusées par `mkt.transition`.
- Réservation budgétaire concurrente : deux réservations simultanées ne dépassent pas le plafond.
- Audit : `update` et `delete` refusés.
