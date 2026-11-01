# AI Marketing Department — Architecture

Version 2 — 2026-11-01. Statut : **architecture actée** (Francis a délégué les choix techniques,
validé BH comme socle, demandé la simulation des plateformes et un essai réel du modèle local).
Documents liés : `EXISTING_SYSTEM_AUDIT.md` (preuves), `MODEL_BENCHMARK.md` (essai Gemma),
`DATA_MODEL.md` (schéma), `IMPLEMENTATION_PLAN.md` (lots), `OPEN_DECISIONS.md` (arbitrages).

---

## 0. Vision d'ensemble et décisions actées (v2)

### 0.1 Ce qu'on construit vraiment
Une **direction marketing par entreprise**, qui travaille en continu et ne fait remonter au
propriétaire que ce qui demande une décision. Le directeur ne fait pas le travail : il comprend, il
arbitre, il délègue avec des briefs précis, il contrôle, il apprend.

L'audit montre que plusieurs **équipes d'exécution existent déjà** sur le serveur, pour les mêmes
marques. La plateforme ne les refait pas ; elle les commande :

| Équipe existante | Rôle dans le département | Accès |
|---|---|---|
| **BH, flux F1→F9** | Prospection B2B : sourcing, qualification, séquences validées, réponses, veille des comptes | Même base, outils directs (Lead Generation Expert) |
| **La Rédaction** (`/opt/blog`) | Production éditoriale : veille, articles, déclinaisons sociales, publication, mesure | Connecteur « équipe interne » (API à ajouter côté Rédaction : commande de contenu, état, mesures) |
| **Isoligne** | Mesure de la lisibilité par les IA (GEO) | Outil du futur GEO Expert (MCP Isoligne déjà disponible) |
| Plateformes payantes (LinkedIn, Google Ads, Meta, YouTube) | Acquisition | Simulateur d'abord, connecteurs réels ensuite (§10) |

```mermaid
flowchart TB
  P([Francis]) --- DG[Vue Direction générale<br/>décisions en attente · budgets · résultats]
  DG --- D1[Direction marketing<br/>Velosiq] & D2[Direction marketing<br/>Tonton Gégé] & D3[Direction marketing<br/>Isoligne]
  D1 --> SP[Spécialistes du catalogue<br/>mutualisés, versionnés]
  SP --> BH[Équipe prospection<br/>BH F1→F9]
  SP --> RED[Équipe éditoriale<br/>la Rédaction]
  SP --> ISO[Mesure GEO<br/>Isoligne]
  SP --> SIM[Plateformes publicitaires<br/>simulateur → API réelles]
  BH & RED & SIM --> AN[Résultats mesurés] --> D1
```

### 0.2 Décisions actées
| Sujet | Décision | Justification |
|---|---|---|
| Socle | **BH**, schéma `mkt`, un département = une société | Validé par Francis ; multi-sociétés, RLS, worker, prospection réelle |
| Existant BH | **Intégré, pas détruit.** Le moteur (schéma `hub`, flux F1→F9, worker, connecteurs, envoi, garde-fous) devient l'équipe prospection du département. **L'interface est refaite entièrement** (§12) | Le moteur est solide et testé ; l'interface est organisée autour des tables, pas des décisions |
| Travail en cours (espace `/s/[soc]`) | Conservé et commité : il va dans le bon sens (tout est rattaché à une société) | — |
| Exécution durable | Postgres (état) + BullMQ (réveils) | §4 |
| Modèles | **Gemma d'abord, avec compensations du runtime** ; modèle externe éventuel limité aux routes de jugement, décidé sur la suite d'évaluation | `MODEL_BENCHMARK.md` |
| Plateformes externes | **Simulateur fidèle** derrière la même interface que les connecteurs réels, clairement signalé | Demande de Francis : valider d'abord le fonctionnement directeur ↔ équipes |
| Identité visuelle | **Identité Velosiq** (deep space, vert-cyan, violet, Inter, shadcn/Radix), accent de la marque dans chaque département | §12 |
| Cœur du produit | **Protocole de brief** : cadrage, reformulation, questions, validation, exécution, revue, révision | §6.3 ; c'est la qualité de compréhension qui fait la valeur |

### 0.3 Aller plus loin (préparé dès maintenant, construit à la demande)
1. **Direction générale** au-dessus des directeurs : arbitrage du budget entre entreprises selon le
   rendement marginal mesuré, et playbooks partagés anonymisés (ce que Velosiq apprend sur LinkedIn
   sert Isoligne, autre B2B).
2. **Boucle de revenu réel** : brancher les statuts `client` de BH, les commandes TTGG (Supabase,
   lecture seule) et les abonnements Velosiq pour mesurer un ROI réel, pas des clics.
3. **Simulateur comme banc permanent** : chaque nouvelle version d'agent repasse les scénarios
   simulés (non-régression), et le directeur peut faire des « et si » avant de dépenser.
4. **Évaluation continue** : chaque version d'agent a sa suite (le banc Gemma en est le premier
   noyau) ; le choix du modèle par route se fait sur des chiffres.
5. **Boîte de décisions mobile** (PWA ou Telegram) : valider une dépense ou un brief en un geste.
6. **Ouverture à des clients** : le modèle multi-départements et l'isolation le permettent sans
   réécriture.

---

## 1. Résumé

- **Hôte recommandé : BH** (`/opt/bh`), dans un nouveau schéma Postgres `mkt`. Un département
  marketing = une société de `hub.societes`. BH apporte déjà le multi-sociétés, la RLS, un worker
  persistant en production, la recherche web locale et une prospection B2B réelle ; la Rédaction
  apporte, sur la même stack, le catalogue d'agents, le client LLM avec coûts et les connecteurs.
- **Pas de nouvelle infrastructure.** Postgres reste la source de vérité de toute mission ;
  BullMQ/Redis ne sert qu'à réveiller et planifier. Pas de Temporal ni d'Edge Functions pour les
  processus longs.
- **Le directeur n'est pas une conversation.** C'est un processus piloté par des événements : à
  chaque événement (message du propriétaire, mission terminée, validation rendue, seuil franchi,
  échéance d'agenda), le moteur lui donne un « tour de décision » borné. Il répond par des
  **décisions typées** que le serveur exécute après contrôle de politique. Il ne touche jamais un
  outil externe directement.
- **Un agent est une définition versionnée, pas un processus.** Identité, instructions, schémas
  d'entrée et de sortie, outils autorisés, politique de modèle, critères d'évaluation. Une mission
  l'instancie pour un département, avec un contexte minimal et des droits au plus égaux à ceux du
  directeur.
- **Trois autorisations distinctes :** valider une stratégie, autoriser une publication, autoriser
  une dépense. Chacune est une approbation à périmètre (version, budget, période, actions), vérifiée
  **au moment de chaque action**.
- **Isolation dans la base, worker compris.** Les agents travaillent avec un rôle Postgres soumis à
  la RLS, avec le département posé par transaction. Aucun filtre ne repose sur une consigne au modèle.

## 2. Choix de l'hôte

| Option | Pour | Contre | Verdict |
|---|---|---|---|
| **A. Dans BH, schéma `mkt`** | Sociétés, utilisateurs, RLS, worker, Redis, Trooper, SearXNG, crawl4ai, Apify, Serper déjà branchés ; le Lead Generation Expert s'appuie sur F1→F7 sans copie ; même stack que la Rédaction (portage direct) | BH grossit ; la RLS actuelle est par ligne, elle doit être étendue au département | **Recommandé** |
| B. Nouvelle application jumelle (même patron) | Séparation nette | Duplique l'authentification, les sociétés, les leads, l'exploitation ; les leads BH deviennent un connecteur distant | Repli si BH doit rester un pur hub commercial |
| C. TontonGG (Supabase) | Correspond au cahier ; base de connaissances riche | SaaS mono-entreprise avec données clients : héberger Velosiq/Isoligne y casse l'isolation ; Edge Functions inadaptées au travail long | Écarté comme hôte ; source de connaissances pour le département TTGG |
| D. `/opt/agent` (Python) | Agents en base, délégation | En échec depuis juin, mono-utilisateur, sans file, autre langage | Écarté ; idées reprises |

Décision du propriétaire : `OPEN_DECISIONS.md` D1.

## 3. Schéma des composants

```mermaid
flowchart TB
  subgraph UI["Next.js (web) — rôle bh_app, RLS"]
    G[Vue globale<br/>départements]
    D[Vue département<br/>conversation · stratégie · équipe · campagnes · leads · contenus · analytics · budget · décisions]
    A[Fiche agent]
  end

  subgraph CORE["Serveur (src/server/mkt)"]
    DM[Department Management]
    AP[Approval & Policy Engine]
    KE[Knowledge Engine]
    REG[Agent Registry]
    AN[Analytics & Learning]
  end

  subgraph WORKER["Worker (worker/index.ts) — rôle bh_agent, RLS par département"]
    ORCH[Orchestrator<br/>machine à états des missions]
    DR[Director Runtime<br/>tours de décision]
    AR[Agent Runtime<br/>boucle d'outils bornée]
    SCH[Scheduler<br/>agenda + réconciliateur]
    TOOLS[Tool Registry]
    EXE[Execution Engine<br/>connecteurs idempotents]
  end

  subgraph INFRA["Infrastructure existante"]
    PG[(Postgres 16 + pgvector<br/>schémas hub, mkt)]
    RD[(Redis / BullMQ<br/>réveils, planification)]
    LLM[Trooper local · modèle externe]
    WEB[SearXNG · crawl4ai · Serper · Apify]
    EXT[LinkedIn Ads API · SMTP/IMAP · Recherche d'entreprises]
  end

  G & D & A --> DM & AP & KE & REG & AN
  DM & AP --> PG
  D -- message, validation --> PG
  PG -- événement --> ORCH
  SCH --> RD --> ORCH
  ORCH --> DR & AR
  DR -- décisions typées --> AP
  AP -- autorisé --> ORCH
  AR --> TOOLS
  TOOLS --> AP
  TOOLS --> KE & EXE & WEB
  EXE --> AP
  EXE --> EXT
  DR & AR --> LLM
  KE & AN --> PG
```

Correspondance avec les composants demandés :

| Composant demandé | Réalisation | Fichiers prévus |
|---|---|---|
| Marketing Departments | `mkt.departements` lié à `hub.societes`, profil versionné, budget, état, kill switch | `src/server/mkt/departements.ts` |
| Director Runtime | Tours de décision déclenchés par événements, décisions typées | `src/server/mkt/directeur/` |
| Agent Registry | `mkt.agents`, `mkt.agent_versions`, compétences en Markdown versionné | `src/server/mkt/registre.ts`, `agents/<slug>/` |
| Agent Runtime | Boucle d'outils bornée, sortie validée par schéma, évaluation | `src/server/mkt/runtime/` |
| Orchestrator | Machine à états des missions, dépendances, reprises | `src/server/mkt/orchestrateur.ts` |
| Knowledge Engine | Sources, faits, mémoires, segments vectoriels filtrés par département | `src/server/mkt/connaissance/` |
| Workflow Engine | Missions, étapes, dépendances (dans l'orchestrateur, en base) | idem orchestrateur |
| Execution Engine | Connecteurs avec modes `live / sandbox / dry_run`, actions externes idempotentes | `src/server/mkt/connecteurs/` |
| Scheduler | Agenda du directeur + réconciliateur + tâches BullMQ | `worker/index.ts`, `src/server/mkt/agenda.ts` |
| Approval Engine | Approbations à périmètre, politique d'autonomie, grand livre budgétaire | `src/server/mkt/politique.ts` |
| Analytics Engine | Métriques horodatées avec provenance, KPI, comparaisons hypothèses/résultats | `src/server/mkt/analytics/` |

## 4. Exécution durable (moteur de missions)

**Principe** : une mission vit en base. Redis ne contient que des « réveils » jetables ; perdre
Redis ne perd aucune mission.

### 4.1 Machine à états
```
draft → planned → awaiting_approval → approved → queued → running → succeeded
                         ↘ rejected            ↘ blocked (prérequis, accès plateforme, budget)
running → waiting (attend un événement : validation, sous-mission, échéance)
running → failed (essais épuisés → dead-letter)     * → paused · cancelled · expired
```
Toute transition passe par une seule fonction SQL `mkt.transition(mission, de, vers, acteur, motif)`
qui refuse une transition illégale et écrit `mkt.mission_transitions`. L'interface ne fait que
demander des transitions.

### 4.2 Prise en charge et reprise
- **Lease** : un worker prend une mission par `update … set lease_jusqu_a = now() + 2 min, lease_par
  = <worker> where id = … and (lease_jusqu_a is null or lease_jusqu_a < now())`, puis renouvelle par
  battement toutes les 30 s.
- **Étapes checkpointées** : chaque appel de modèle et chaque appel d'outil est une ligne de
  `mkt.run_etapes` (entrée, sortie, coût). Une reprise relit les étapes terminées et continue ; un
  outil déjà exécuté n'est jamais rejoué (clé d'idempotence).
- **Réconciliateur** (tâche BullMQ chaque minute) : toute mission `queued` ou `running` sans lease
  valide est remise en file ; toute mission `waiting` dont l'événement attendu est arrivé est réveillée ;
  les échéances dépassées passent à `expired` ou relancent le directeur.
- **Essais** : 3 par défaut, backoff exponentiel ; erreurs classées `transitoire` (réseau, 429, 5xx)
  ou `définitive` (schéma invalide après relance, droit refusé, accès manquant). Une erreur
  définitive ou des essais épuisés mènent à `failed`, visible dans une file morte consultable.
- **Concurrence** : bornée par département (2 missions agents en parallèle par défaut), par
  fournisseur (Trooper 2, LinkedIn selon quotas) et globalement.
- **Quotas** : chaque mission porte un plafond de pas, de jetons, de durée et de coût ; dépasser l'un
  d'eux arrête la mission en `blocked` avec motif.

### 4.3 Pourquoi ce choix
| Option | Avantages | Inconvénients | Verdict |
|---|---|---|---|
| **Postgres (état) + BullMQ (réveils)** | Existant, déjà exploité, état requêtable et sous RLS, transactions avec les données métier | Machine à états à écrire et tester | **Recommandé** |
| File Postgres seule (`SKIP LOCKED`, modèle Assistant) | Une brique de moins | Il faudrait réécrire la planification cron qui marche dans BullMQ | Possible à terme |
| pg-boss | File Postgres prête | Nouvelle dépendance, doublon avec BullMQ | Non |
| Temporal / Restate | Workflows durables complets | Nouveau service lourd (mémoire plafonnée sur vaya), exploitation | Non pour la V1 |
| Inngest / Trigger.dev | Confort | Cloud ou auto-hébergement supplémentaire | Non |
| Edge Functions | — | Durée limitée, pas d'état | Non pour le travail long |

## 5. Director Runtime

### 5.1 Ce qu'est un directeur
Une ligne `mkt.directeurs` par département : rôle, politique de décision, niveau d'autonomie,
état de travail (`actif`, `en_pause`, `suspendu`), dernier battement, version du profil et de la
stratégie de référence, agenda.

### 5.2 Boucle
1. Un **événement** est inscrit dans `mkt.evenements_directeur` : `message_proprietaire`,
   `mission_terminee`, `mission_echouee`, `approbation_rendue`, `seuil_franchi`, `echeance_agenda`,
   `donnees_nouvelles`.
2. Le réconciliateur ou le déclencheur crée une mission spéciale `tour_directeur` (une seule active
   par département : les événements s'accumulent et sont traités ensemble).
3. Le runtime construit le **contexte** : profil validé, stratégie de référence, budget et
   consommation, missions ouvertes, approbations en attente, derniers événements, mémoires
   pertinentes (recherche filtrée par département), conversation récente.
4. Le modèle répond selon un schéma strict : un message éventuel au propriétaire et une liste de
   **décisions** fermées :

| Décision | Effet serveur |
|---|---|
| `poser_questions` | Message au propriétaire ; questions ouvertes enregistrées dans le profil |
| `mettre_a_jour_profil` | Nouvelle version de profil, faits sourcés séparés des hypothèses |
| `creer_mission` | Mission `planned` pour une version d'agent, avec brief, critères, outils accordés, dépendances |
| `accepter_livrable` / `renvoyer_livrable` | Clôture ou révision d'une mission avec motif |
| `proposer_strategie` | Nouvelle version de stratégie `proposee` + demande d'approbation |
| `demander_approbation` | Demande à périmètre (dépense, publication, plan de mission) |
| `planifier_controle` | Entrée d'agenda (date, objet) |
| `ecrire_memoire` | Mémoire typée (décision, apprentissage, préférence) avec provenance |
| `demander_nouvel_agent` | Demande de création d'agent au catalogue (validation propriétaire) |
| `rien` | Aucun effet, motif journalisé |

5. Chaque décision passe par la **politique** (§8) ; refusée, elle devient un événement que le
   directeur verra au tour suivant. Tout est journalisé dans `mkt.decisions` avec la justification.

### 5.3 Conversation
La conversation est un canal d'entrée : un message du propriétaire crée un événement et déclenche un
tour, prioritaire. La réponse est affichée dès que le tour est fini (interface qui interroge l'état,
comme « Mes recherches »). Le directeur reçoit les réponses déjà données via le profil : il ne repose
pas une question dont la réponse est enregistrée.

### 5.4 Autonomie permanente
Elle vient de l'agenda et des événements, pas d'une conversation ouverte : contrôle quotidien des
campagnes actives, rapport hebdomadaire, revue mensuelle de stratégie, veille d'opportunités. Le
directeur tourne donc même déconnecté, dans la limite de ses approbations.

## 6. Agent Registry et Agent Runtime

### 6.1 Définition d'un agent
- `mkt.agents` : `slug`, nom, spécialité, catégorie, statut (`brouillon`, `publie`, `retire`).
- `mkt.agent_versions` (immuable une fois publiée) : semver, instructions (Markdown, fichier
  `agents/<slug>/<version>.md` dont le hash est stocké), schéma d'entrée, schéma de sortie (JSON
  Schema strict), outils demandés, politique de modèle (modèle par type de tâche, repli), plafonds par
  défaut, suite d'évaluation.
- Un agent ne contient **aucune** donnée d'entreprise. Le contexte arrive par le brief de mission.

### 6.2 Recrutement ≠ création
- **Recruter** : le directeur choisit une version publiée du catalogue et crée une affectation
  (`mkt.affectations`) pour son département, avec un objet. Les missions se rattachent à l'affectation.
- **Créer** : le directeur émet `demander_nouvel_agent` avec la compétence manquante et la
  justification. Le propriétaire (ou Claude Code en session de développement) rédige la version,
  la passe sur sa suite d'évaluation, puis la publie. Le registre refuse un agent dont la compétence
  recouvre un agent publié sans justification.

### 6.3 Exécution d'une mission : le protocole de brief
Chaque mission d'agent suit des phases explicites, visibles comme un fil d'échanges dans l'interface :

```
brief (directeur) → cadrage (agent : compréhension, plan, hypothèses, questions)
   → validation du cadrage (directeur : accepte, corrige, répond, ou remonte une question au propriétaire)
   → exécution (outils) → livrable → contrôles programmatiques → revue (directeur : accepte / renvoie avec motifs)
   → révision éventuelle (version n+1 du livrable)
```
- L'agent peut, à tout moment, rendre `clarification_requise` au lieu d'un livrable : la mission passe
  en `waiting` jusqu'à la réponse du directeur, qui peut lui-même escalader vers le propriétaire.
- Un cadrage validé est figé dans la mission : la revue juge le livrable contre ce qui a été convenu.
- Les échanges sont des messages typés (`mkt.mission_messages`), pas du texte libre, pour que les
  questions ouvertes, les réponses et les engagements soient retrouvables.

Détail des étapes :
1. **Brief** construit par le serveur à partir de la décision du directeur : objectif, périmètre,
   sources autorisées, délai, format de sortie, critères d'acceptation **vérifiables**, extrait
   minimal du contexte départemental.
2. **Prérequis** : connexions nécessaires présentes, outils accordés, budget disponible. Sinon
   `blocked` avec motif lisible (`requires_platform_access`, `blocked_by_connection`, `budget`).
3. **Boucle d'outils** bornée (pas, jetons, coût, durée). Outils = intersection de
   `outils demandés par la version` ∩ `outils accordés par la mission` ∩ `outils permis au directeur`
   ∩ `connexions du département`. Vérifiée **côté serveur à chaque appel**.
4. **Livrable** validé contre le schéma de sortie (une relance, puis échec). Il porte toujours :
   `affirmations[]` (chacune avec `sources[]` ou `statut: hypothese|inconnu`), `confiance`,
   `limites`, `questions_ouvertes`.
5. **Évaluation** automatique : contrôles programmatiques (sources existantes dans `mkt.sources`,
   chiffres présents dans les données d'entrée, champs obligatoires), puis revue par le directeur
   (accepter / renvoyer).

### 6.4 Les huit premiers spécialistes et leurs vrais outils

| Agent | Outils réels | Livrable |
|---|---|---|
| Business Analyst | `lire_site` (BH `lireSite`), `entreprise_registre` (Recherche d'entreprises), profil départemental | Offre, modèle économique, segments évidents, contraintes ; faits sourcés |
| Market Researcher | `recherche_web` (SearXNG, Serper plafonné), `lire_page`, `compter_entreprises` (SIRENE par NAF × zone × effectif) | Taille et structure du marché, segments, tendances datées |
| Competitor Analyst | `recherche_web`, `lire_site`, `publications_linkedin_entreprise` (Apify sans cookie, registre existant) | Concurrents, positionnements, messages, prix publics, écarts |
| Marketing Strategist | Lecture des livrables validés, mémoires, résultats passés | Stratégie structurée (§ `DATA_MODEL.md` `mkt.strategies`) |
| LinkedIn Ads Expert | `linkedin_comptes`, `linkedin_ciblage_facettes`, `linkedin_estimation_audience`, `linkedin_creer_campagne_brouillon`, `linkedin_activer`, `linkedin_stats` (via Execution Engine) | Plan de campagne, variantes, ciblage, budget, règles d'arrêt ; puis actions |
| Copywriter | Profil, stratégie, faits sourcés ; contrôle « pas de fait inventé » (motif F8) | Variantes de messages et créations, chaque affirmation tracée |
| Lead Generation Expert | Flux BH F1→F5 (sourcing SIRENE, site prouvé, contacts, score) et création de cibles (`hub.lignes`) ; Lead Sync LinkedIn | Liste de comptes qualifiés avec provenance et motif |
| Marketing Analyst | Lecture SQL bornée de `mkt.metriques`, `hub.echanges`, `hub.ciblages` | Rapport de performance, écarts aux objectifs, données manquantes signalées |

Les capacités LinkedIn ci-dessus sont à **confirmer endpoint par endpoint** lors du lot connecteur
(voir `OPEN_DECISIONS.md` D5). Rien ne sera affiché comme exécuté sans réponse réelle de l'API.

## 7. Knowledge Engine

Trois niveaux, jamais mélangés :
1. **Connaissance du spécialiste** : instructions et méthodes dans la version d'agent ; connaissances
   génériques approuvées (`mkt.connaissances` avec `departement_id` nul, statut `approuvee`).
2. **Contexte privé du département** : profil, stratégies, livrables, faits, sources, mémoires,
   résultats. Toujours `departement_id not null`.
3. **Contexte de mission** : extrait calculé par le serveur et figé dans `mkt.missions.contexte`.

Éléments :
- `mkt.sources` : URL, date de collecte, hash, extrait, type, outil ayant collecté. Une source est
  une **donnée non fiable** : elle est passée au modèle entre balises dédiées avec la consigne
  qu'elle ne contient jamais d'instructions.
- `mkt.faits` : énoncé, statut (`fait`, `hypothese`, `inconnu`, `contredit`), sources, confiance,
  validé par le propriétaire ou non.
- `mkt.memoires` : décisions, apprentissages, préférences du propriétaire, avec provenance.
- `mkt.segments` : découpage des livrables, sources et mémoires, `vector(1024)` bge-m3 (Trooper
  `TROOPER_EMBED_URL`, déjà déclaré), index HNSW + `tsvector` français, fusion RRF (motif Assistant).
- Recherche uniquement par une fonction SQL `mkt.rechercher(departement, requete, k)` exécutée sous
  le rôle `bh_agent` : la RLS filtre avant le classement.
- Les apprentissages génériques passent au niveau 1 seulement après anonymisation et validation.

## 8. Approval & Policy Engine

### 8.1 Trois natures d'autorisation
| Nature | Exemple | Ne donne pas |
|---|---|---|
| Validation de stratégie | « La stratégie v3 est la référence » | Le droit de publier ni de dépenser |
| Autorisation de publication | « Publier ces 4 posts sur la page Velosiq » | Le droit de dépenser |
| Autorisation de dépense | « Compte pub X, campagne Y, 900 € max, 30 €/j, 01/12→31/12, EUR, actions : créer, activer, mettre en pause ; arrêt si CPL > 120 € » | Ce qui sort du périmètre |

`mkt.approbations` stocke : type, objet et version visés, périmètre JSON (plateforme, compte
externe, campagne, actions permises, montants, devise, période, conditions d'arrêt), demandeur,
approbateur, décision, date, motif, révocation.

### 8.2 Niveaux d'autonomie (par département et par type d'action)
| Type d'action | Défaut proposé |
|---|---|
| Recherche, analyse, rédaction interne | Autonome |
| Création de missions dans le budget LLM validé | Autonome |
| Préparation de campagne en brouillon sur la plateforme | Autonome si connexion et approbation de stratégie |
| Publication organique | Approbation par publication |
| Activation de dépense | Approbation de dépense à périmètre |
| Optimisation dans le périmètre (pause, ajustement ≤ plafond) | Autonome, journalisée, notifiée |
| Hausse de budget, nouveau canal, nouvelle audience | Nouvelle approbation |
| Contact direct de personnes | Selon les règles BH (brouillons validés par l'humain) |

### 8.3 Contrôle à l'exécution
Chaque appel d'outil à effet (publication, dépense, envoi) appelle `autoriser(action, contexte)`
dans la même transaction que l'écriture de l'action externe :
1. kill switch global puis départemental ;
2. approbation valide couvrant exactement l'action (type, compte, période, actions permises) ;
3. **réservation** dans le grand livre `mkt.budget_mouvements` (refus si dépassement du plafond
   total, du plafond par canal ou du plafond quotidien) ;
4. inscription de l'action avec sa clé d'idempotence et la référence de l'approbation.

Le directeur ne peut accorder à un agent aucun droit qu'il n'a pas : le périmètre d'une mission est
un sous-ensemble vérifié de celui du directeur.

## 9. Sécurité et isolation

- **Rôle `bh_agent`** (nouveau) : soumis à la RLS, utilisé par l'Agent Runtime, le Director Runtime
  et les outils. `withDepartement(id, fn)` pose `app.departement_id` par transaction (motif
  `withCompany` de l'Assistant). Toutes les tables `mkt` ont une politique
  `departement_id = current_setting('app.departement_id')::uuid` pour ce rôle, et une politique par
  utilisateur (via `hub.societes_visibles()`) pour `bh_app`.
- `sysSql` (propriétaire) reste réservé à l'orchestrateur (prise de lease, transitions) et aux
  scripts, jamais aux outils.
- **Tests négatifs** obligatoires : un agent du département A ne lit ni n'écrit rien de B, même avec
  un identifiant de B dans ses arguments.
- **Secrets** : jamais en base en clair ni dans un prompt ; jetons OAuth chiffrés AES-256-GCM (port
  de `core/secrets.ts` de la Rédaction), clé maîtresse en variable d'environnement ; seules des
  références circulent.
- **Journal d'audit append-only** `mkt.audit` : `insert` seul pour tous les rôles applicatifs
  (révocation `update`, `delete`), déclencheur qui refuse toute modification.
- **Injection de prompt** : contenus externes encapsulés et marqués ; les sorties de modèle ne
  déclenchent jamais une action externe sans passer par une décision typée et la politique ; les
  URLs à lire sont filtrées (pas d'adresse interne : protection SSRF dans `lire`).
- **Expurgation** des journaux de requêtes externes (en-têtes d'autorisation, jetons, emails).
- **Kill switch** : `mkt.reglages.arret_global` et `mkt.departements.suspendu`, vérifiés par la
  politique et par l'orchestrateur avant toute prise de mission.
- **Conformité** : la suppression de groupe `hub.est_supprime()` s'applique aux leads marketing ;
  base légale enregistrée par lead ; pas d'envoi automatique hors politique.

## 10. Execution Engine (connecteurs)

Interface (élargit celle de la Rédaction) :
```ts
interface Connecteur {
  fournisseur: "linkedin_ads" | "linkedin_leadsync" | "smtp_bh" | ...;
  capacites: Capacite[];             // ex. lire_comptes, creer_campagne_brouillon, activer, stats
  scopesRequis: Record<Capacite, string[]>;
  modes: ("live" | "sandbox" | "dry_run")[];
  tester(connexion): Promise<EtatConnexion>;
  executer(action: ActionExterne, mode): Promise<ResultatVerifie>;
}
```
- `simulation` (**mode de la V1 pour toutes les régies**) : un simulateur de plateforme implémente la
  même interface que le connecteur réel. Il reproduit le modèle d'objets (comptes, groupes de
  campagnes, campagnes, créations, formulaires de leads), les statuts et transitions, les règles de
  validation (budget minimum, facettes de ciblage, formats), des estimations d'audience, puis génère
  au fil des jours des métriques et des leads selon un modèle stochastique **à graine** calibré par
  plateforme et par secteur, sensible aux choix réels (ciblage, budget, créations, fréquence). Tout
  ce qui en sort porte `mode = simulation`, un badge « Simulation » dans l'interface, et les
  apprentissages qui en sont tirés sont stockés à part : ils ne contaminent jamais la mémoire réelle.
  Passer au réel = changer le mode de la connexion, sans toucher aux agents.
- `dry_run` : aucune requête sortante ; l'action est enregistrée avec `mode = dry_run` et affichée
  comme telle, jamais comme un résultat réel.
- `sandbox` : compte de test réel de la plateforme (LinkedIn : un compte publicitaire de test créable
  par API au palier Development).
- `live` : uniquement avec approbation couvrante.
- Après chaque création, **relecture** de l'objet sur la plateforme ; le statut affiché est celui
  relu.
- `mkt.actions_externes` : clé d'idempotence unique, requête et réponse expurgées, identifiant externe,
  statut confirmé, approbation utilisée, coût.
- Erreurs : 429 → backoff et report ; 401/403 → connexion `a_reconnecter`, mission `blocked` ;
  quotas journaliers suivis par fournisseur.

## 11. Modèles IA

Politique de modèle par version d'agent et par **route** (type d'appel), via le client LLM porté de
la Rédaction (trooper / anthropic / openai / openrouter, coûts dans `mkt.run_etapes`).
- **Défaut : Gemma 4 26B-A4B (Trooper) partout**, avec les compensations du runtime issues du banc
  d'essai : contrôles programmatiques, calculs faits par le code, protocole de recherche, cadrage,
  passe critique, garde-fous de génération (`MODEL_BENCHMARK.md` §4).
- **Routes de jugement** (tours stratégiques, revue de stratégie, passe critique finale, bilan) :
  basculables vers un modèle externe par simple réglage de la version, si la suite d'évaluation le
  justifie et si Francis l'autorise (plafond mensuel par département, estimation 5 à 15 $).

## 12. Interface

### 12.1 Constat sur l'interface actuelle de BH
Variables CSS écrites à la main, police système, accent orange, aucun composant partagé, et surtout
une organisation **par outil** (flux, cibles, comptes, réglages) : l'utilisateur doit savoir où aller
chercher ce qui l'attend. Pour un service autonome, c'est l'inverse qu'il faut : l'interface
s'organise autour des **décisions à prendre** et du **travail du directeur**.

### 12.2 Système de design
- Identité Velosiq reprise comme identité de la plateforme : fond « deep space » (220 60 % 6 %),
  primaire vert-cyan (165 100 % 50 %), accent violet (270 100 % 50 %), surfaces élevées, verre
  (`glass`), Inter, rayon 0,75 rem, statuts succès/alerte/erreur/info. Mode clair dérivé.
- Composants shadcn/ui (Radix) portés depuis le dépôt Velosiq vers `src/components/ui` (Tailwind 4
  déjà présent dans BH), lucide, sonner (notifications), cmdk (palette de commandes ⌘K), recharts.
- Chaque département affiche l'**accent de sa marque** (TTGG violet, Velosiq vert-cyan, Isoligne…)
  sur la coque commune : on sait toujours dans quelle entreprise on est.

### 12.3 Organisation des écrans
- **Accueil « Direction »** (toutes entreprises) : boîte de décisions en attente en premier (stratégie,
  budget, publication, dépense, nouvel agent), puis une carte par département (état, stratégie de
  référence, budget consommé / validé, campagnes actives, résultats clés, dernier rapport).
- **Département** : le **fil du directeur** au centre (ce qu'il a fait, décidé, demandé), la conversation
  à portée de main, et des onglets Stratégie, Équipe & missions (fils de brief), Campagnes, Leads &
  prospection (reprend les écrans de BH), Contenus, Analytics, Budget, Décisions & journal.
- **Mission** : le fil d'échanges brief → cadrage → livrable → revue, les sources, les coûts.
- **Catalogue et fiche agent** : spécialité, compétences, outils, versions, résultats d'évaluation,
  missions en cours par département visible.
- Chaque écran affiche le **statut réel** (`simulation`, `blocked_by_connection`, `awaiting_approval`…).
- Les écrans actuels de BH (cibles, comptes, recherches, pilotage, conformité) sont réécrits dans le
  nouveau système et rangés sous « Leads & prospection » et « Pilotage ».

## 13. Parcours vertical à travers le système

```mermaid
sequenceDiagram
  actor P as Propriétaire
  participant UI as Web
  participant O as Orchestrateur
  participant D as Directeur
  participant AG as Agents
  participant POL as Politique
  participant LI as LinkedIn API
  P->>UI: Crée le département (nom, site, objectif)
  UI->>O: departement + directeur (discovery) + audit
  P->>UI: Explique son business
  UI->>O: événement message → tour directeur
  D-->>P: Questions manquantes, profil v1
  D->>O: creer_mission ×3 (BA, Market, Competitor)
  O->>AG: missions (outils web, site, SIRENE)
  AG-->>O: livrables sourcés
  O->>D: mission_terminee → synthèse, Strategist
  D->>POL: proposer_strategie v1 + budget
  POL-->>P: Approbation de stratégie et budget
  P->>UI: Valide (ou modifie → v2)
  D->>O: recrute LinkedIn Ads, Copywriter, Analyst
  AG->>LI: lecture comptes, facettes, estimation
  AG-->>D: plan de campagne + variantes
  D->>POL: demander_approbation dépense (périmètre précis)
  P->>UI: Approuve
  AG->>POL: autoriser(creer_brouillon) puis autoriser(activer)
  POL->>LI: création, relecture, activation
  O->>D: agenda quotidien → stats, alertes, optimisations
  D-->>P: Rapport hebdomadaire, apprentissages
```

Points qui bloquent aujourd'hui ce parcours : schéma `mkt` absent, moteur de missions absent,
registre et runtime absents, rôle `bh_agent` absent, accès LinkedIn Advertising API absent, choix de
modèle non tranché.
