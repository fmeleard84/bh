# AI Marketing Department — Audit de l'existant

Version 1 — 2026-11-01. Statut : audit en lecture seule. Aucun code, aucune migration, aucune
configuration n'a été modifié. Aucun secret n'a été lu ni recopié (seuls des **noms** de variables
d'environnement sont cités).

Légende : **[V]** vérifié dans le code, la base ou les conteneurs ; **[S]** supposé ou déduit.

---

## 0. Premier constat : le cahier ne décrit pas le dépôt courant

Le cahier décrit un socle « React 18 / Vite / Supabase / Edge Functions Deno ». Le dépôt où la
session est ouverte, `/opt/bh`, est autre chose : **Next.js 16 + postgres.js + BullMQ/Redis +
Postgres pgvector**, sans Supabase [V `package.json`, `docker-compose.yml`].

Le serveur héberge plusieurs projets qui portent chacun une partie des briques citées par le cahier :

| Projet | Stack | Ce qui intéresse le projet | État |
|---|---|---|---|
| **`/opt/bh`** — Business Hub | Next 16, React 19, postgres.js, BullMQ, pgvector (image), Trooper, SearXNG, crawl4ai | Multi-sociétés, RLS, worker persistant, prospection réelle F1→F8, connecteurs Apify/Serper, conseiller conversationnel | En production, actif (commits du 31/10) [V] |
| **`/opt/blog`** — la Rédaction | Next 16, drizzle/postgres.js, BullMQ, pgvector | **Catalogue d'agents versionnés**, client LLM multi-fournisseurs avec coûts, connecteurs + secrets chiffrés, revues/autonomie, recherche web sourcée | En production, actif (30/10) [V] |
| `/opt/assistant` | Next 14, `pg`, zod 3, pgvector | **Isolation par `company_id` + RLS forcée**, file de tâches Postgres `SKIP LOCKED`, RAG hybride RRF, banc d'évaluation | En production, peu actif (06/10) [V] |
| `/opt/tontongg/tontongg/repo` | React 18, Vite 5, Supabase (392 migrations, ~150 Edge Functions) | Socle « décrit » par le cahier : registre de capacités `assistant_capabilities`, base de connaissances `kb_*` (pgvector 1024, bge-m3), adaptateurs Trooper | SaaS mono-entreprise (Tonton Gégé) en production [V par sous-agent] |
| `/opt/agent` | FastAPI/Python, React 19, Postgres 18 pgvector | Agents en base, délégation manager → spécialiste (runs enfants), mémoire `agent_memories`, actions en attente | **En panne de fait** : aucun run réussi depuis le 02/06/2026, pas de git [V par sous-agent] |
| `/opt/llm-trooper-shared/rag-api` | Fastify, Qdrant, bge-m3 | Proxy RAG multi-locataires (collection par projet × locataire) | En service, utilisé seulement par Mami Futée (0 recherche en 7 jours) [V par sous-agent] |
| `/opt/hermes` | Python + n8n, pas de git | Idées : « council » Stratège/Perturbateur/Synthèse, thèse vivante, fiche agent en 10 sections | Code fragile (lit les `.env` d'autres projets) [V par sous-agent] |

**Conclusion de l'audit** : la brique la plus mûre pour un *moteur* durable et multi-entreprises
n'est pas le socle Supabase, mais le couple **BH (hôte) + Rédaction (agents, LLM, connecteurs)**,
qui partagent exactement la même stack. Le choix de l'hôte est détaillé dans
`PROJECT_ARCHITECTURE.md` §2 et reste une décision du propriétaire (`OPEN_DECISIONS.md` D1).

---

## 1. `/opt/bh` — cartographie détaillée

### 1.1 Frontend et routes [V]
App Router Next.js, `src/app/(app)/` :
- Vue globale : `(global)/page.tsx`, `(global)/pilotage`, `(global)/conformite`.
- Espace société : `s/[soc]/layout.tsx` (tableau de bord, « Mes recherches », « Mes cibles », comptes),
  `s/[soc]/recherches/[id]` (conversation avec le conseiller), `s/[soc]/cibles/[code]` (réglages,
  séquence), `s/[soc]/comptes/[siren]`.
- Désinscription publique : `src/app/d/[jeton]`. Santé : `src/app/api/health/route.ts` (base, Redis, battement du worker).
- **Travail en cours non commité** (passage à l'espace par société `/s/[soc]`) : l'audit ne le modifie pas.

### 1.2 Backend [V]
- `src/server/db.ts` : deux connexions. `sysSql` (propriétaire, **sans RLS**, worker et scripts) et
  `asUser(userId, fn)` (rôle `bh_app`, RLS, `set_config('app.user_id', …, true)` par transaction).
- `src/server/auth.ts` : session JWT (jose) en cookie httpOnly, bcrypt ; `peutPiloter`, `peutPiloterSociete`.
- `src/server/ia.ts` : client LLM **Trooper uniquement** (`gemma-26b`), sortie JSON contrainte par
  `json_schema` strict, 1 relance, concurrence bornée (GPU partagé). Pas de suivi de coût (local).
- `src/server/conseiller.ts` + `prompts/conseiller.md` : conversation qui lit réellement le site
  (`lireSite`), vérifie ce qui se vérifie (codes NAF officiels, volume SIRENE réel) et **n'applique
  rien sans clic**. Les pages lues sont conservées (`recherche_messages.sources`). C'est le motif à
  généraliser pour le directeur.
- `src/server/flux/f1…f8` : chaîne de prospection réelle (sourcing SIRENE → site prouvé → lecture →
  contacts → score → séquence → envoi SMTP → relevé IMAP des réponses → pilotage/rapport hebdo).
- `src/server/sources/` : `web.ts` (fetch direct, crawl4ai pour le JS, SearXNG, Serper avec plafond
  mensuel dans Redis), `apify.ts` (registre de robots, secours par priorité, coût réel relu, plafond
  mensuel `APIFY_PLAFOND_CENTS`), `recherche-entreprises.ts` (API publique).

### 1.3 Schéma PostgreSQL et RLS [V `db/migrations/0001…0013`]
Schéma `hub` : `utilisateurs`, `societes` (0012), `lignes` (= cibles), `acces_lignes`, `entreprises`
(SIREN), `ciblages`, `contacts`, `signaux` (preuve obligatoire), `scores` (versionnés par grille),
`sequences`, `echanges` (brouillon `a_valider` → `valide` → `envoye`, `valide_par`, `valide_le`),
`taches` (tâches humaines), `suppression` (liste de groupe), `runs` (traces de flux), `evenements`,
`boites`, `rapports`, `recherches`, `recherche_messages`, `connecteurs`, `consommation`.

RLS (0002, 0012) : visibilité **par ligne** via `hub.lignes_visibles()` ; sociétés via
`hub.societes_visibles()` ; écritures sensibles retirées à `bh_app` (`revoke insert, update`) et
faites par le serveur après contrôle. Pas de colonne vectorielle : **pgvector est dans l'image mais
inutilisé** [V grep].

### 1.4 Authentification et multi-tenant [V]
Utilisateurs locaux, `super_admin`, rôles par ligne (`responsable`, `membre`, `lecteur`). Le
« locataire » naturel est la **société** (`hub.societes` : ttgg, velosiq, isoligne) ; la RLS est
cependant posée sur la ligne, la société en dérive.

### 1.5 Exécution asynchrone [V `worker/index.ts`, `src/server/queue.ts`]
- Une file BullMQ par flux, Redis en AOF `noeviction`, déduplication par clé (`deduplication.id`),
  3 tentatives, backoff exponentiel 60 s.
- Tâches planifiées idempotentes (`upsertJobScheduler`) : envoi 2 min, relevé 5 min, seuils 1 h, F8
  le lundi 7 h, F6 jours ouvrés 8 h (Europe/Paris).
- Battement de cœur Redis lu par `/api/health` ; au démarrage, les `runs` `en_cours` passent à
  `interrompu` ; arrêt propre (`stop_grace_period: 60s`).
- **Limite** : l'état d'avancement d'un travail vit dans Redis/BullMQ, pas en base. Un travail
  long découpé en étapes ne sait pas reprendre à l'étape N après redémarrage ; `hub.runs` est une
  trace, pas un état reprenable.

### 1.6 Garde-fous déjà en place [V]
- Trois verrous avant tout envoi (`BH_ENVOI_ACTIF=1`, ligne active, boîte active) et revérification
  **avant chaque message** (`flux/envoi.ts`) : exactement le principe « contrôle au moment de
  l'action » demandé par le cahier.
- Suppression de groupe `hub.est_supprime()` vérifiée avant tout envoi.
- Seuils d'arrêt automatiques (rebonds > 2 % → boîte en pause) dans F8.
- Plafonds de dépense Apify et Serper, consommation journalisée.
- Résumé IA rejeté s'il contient un chiffre absent des données (F8).

### 1.7 Tests, observabilité, déploiement [V]
- Vitest : 2 fichiers, 43 tests, **verts** (lancés pendant l'audit). Aucun test RLS automatisé.
- Observabilité : `hub.runs`, `hub.evenements`, logs conteneurs. Pas de journal d'audit append-only
  (`bh_app` a `update` sur `evenements`).
- Déploiement : `docker compose` (web, worker, db, redis) sur vaya, Traefik par labels, mémoire
  plafonnée par conteneur, sauvegarde `scripts/backup.sh` (14 jours).
- Variables d'environnement présentes (noms seulement) : `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`,
  `SESSION_SECRET`, `SERPER_API_KEY`, `SERPER_MAX_MOIS`, `REACHER_URL`, `REACHER_TOKEN`,
  `APIFY_API_KEY`, secrets de boîtes. **Aucune clé de modèle externe** (Anthropic/OpenAI).

---

## 2. Briques réutilisables hors BH

### 2.1 Rédaction (`/opt/blog`) — à porter, même stack [V par sous-agent, recoupé]
| Brique | Chemin | Usage cible |
|---|---|---|
| Registre d'agents `{id, name, version, role, defaultLlm, lane}` + compétence en `prompts/agents/<id>.md` | `src/server/agents/index.ts`, `prompts/agents/*.md` [V] | Modèle de l'Agent Registry (à passer en base, versionné) |
| Héritage 3 niveaux : défaut agent < réglage plateforme < surcharge par média | idem | Agent mutualisé + spécialisation par département |
| Client LLM : trooper / openrouter / anthropic / openai, JSON, relances, repli, table `PRICES`, coût écrit dans `runs` | `packages/ai-services/src/llm.ts` [V], `embed.ts` | Client LLM unique avec coûts |
| Connecteurs `{publish, unpublish, test, listPublished, configFields}` ; secrets AES-256-GCM | `src/server/connectors/*`, `src/server/core/secrets.ts` [V] | Connector Layer + coffre de jetons OAuth |
| Revues agent/humain, suggestions apprises acceptées par l'humain, autonomie `manual/review/auto` par canal | `pipeline/production.ts`, tables `reviews`, `suggestions`, `media_bricks` | Approval Engine, niveaux d'autonomie |
| Dossier de recherche numéroté (Google News RSS, SearXNG, Readability, crawl4ai) | `core/research.ts` | Outil `web_research` des agents |
| Essais A/B en mémoire sans sauvegarde | `pipeline/trials.ts` | Mode test de réglages |

Limites : pas de validation de schéma stricte des sorties (JSON + regex), LinkedIn/Instagram
**organiques seulement via n8n**, aucune régie publicitaire, analytics = logs Traefik.

### 2.2 Assistant (`/opt/assistant`) — motifs [V par sous-agent, recoupé pour la file]
- Isolation `company_id` + RLS forcée sur `current_setting('app.company_id')`, `withCompany()` par
  transaction : **le bon modèle pour isoler les départements jusque dans le worker**.
- File Postgres `jobs` (`for update skip locked`, verrou périmé à 10 min, dédup `on conflict`,
  gel après 5 essais) [V `src/lib/jobs.ts`].
- RAG hybride HNSW + `tsvector` français fusionné par RRF ; bissection des embeddings NaN ;
  extraction de faits typés avec citation exacte et consigne d'ignorer les instructions du document.
- Banc d'évaluation YAML (`expect_any`, `expect_source`, `forbid`) par personne.

### 2.3 TontonGG (Supabase) — à consulter, pas à héberger [V par sous-agent]
- `assistant_capabilities` / `assistant_route_exemplars` / `assistant_routing_log`
  (`supabase/migrations/20260704090000_assistant_orchestrator.sql`) : routage d'un message vers une
  capacité, « ajouter un besoin = insérer une ligne ».
- Base de connaissances `kb_sources`, `kb_documents`, `kb_chunks`, `kb_qa`, `kb_gaps`,
  `kb_eval_results`… (`20260703120000_kb_metier_vigneron.sql`), recherche hybride `match_kb_chunks_hybrid`.
- Adaptateurs Trooper `functions/_shared/{llm,embeddings,reranker}-trooper.ts`.
- `pro_agents` désigne des **agents commerciaux humains**, pas des agents IA.

Ces données appartiennent au SaaS Tonton Gégé (données clients des domaines). Y héberger les
départements Velosiq ou Isoligne violerait le principe d'isolation et lierait la plateforme
personnelle au cycle de vie d'un produit client. Ce sont des **sources de connaissances** possibles
pour le département TTGG (via un connecteur en lecture), pas un hôte.

### 2.4 `/opt/agent` — idées, pas de code [V par sous-agent]
Agent = ligne en base (`handler`, `config.system_prompt`, `output_schema`, `mcp_servers[]`, `role`
manager/specialist) ; spécialistes exposés aux managers comme outils `specialist:<slug>` avec runs
enfants et garde-fous de profondeur/cycle ; `agent_state` `pending_action` avec TTL.
Rejeté comme socle : mono-utilisateur, pas de file ni de reprise, planificateur en mémoire de
processus, en échec continu depuis juin, versionnage réduit à un champ texte.

### 2.5 `rag-api` — utilisable plus tard
Qdrant, collection par `projet__locataire__sémantique`, ID déterministes. Pas de découpage, pas de
tests, pas de limitation de débit, exposé publiquement (sondes de scanners dans les logs). Pour la V1,
**pgvector dans la base du département** suffit et garde la RLS au même endroit que les données.

---

## 3. Classement des capacités demandées

| Capacité | Classement | Où |
|---|---|---|
| Entités « entreprise / département » | **À adapter** | `hub.societes` = identité du département ; il manque le profil, la stratégie, le budget, l'état |
| Conversation avec un responsable IA rattaché à l'entreprise | **À adapter** | `conseiller.ts`, `recherches`, `recherche_messages` |
| Isolation par la base | **À adapter** | RLS par ligne ; à étendre au département, et **le worker contourne la RLS** |
| Worker persistant, files, planification | **Réutilisable** | BullMQ + `upsertJobScheduler` + battement |
| Missions longues reprenables, dépendances, leases, DLQ | **Absent** | état en Redis seulement |
| Agent Registry versionné | **Absent dans BH**, motif dans la Rédaction | à créer en base |
| Agent Runtime avec outils contrôlés côté serveur | **Absent** | motifs Rédaction, Assistant, `/opt/agent` |
| Client LLM multi-fournisseurs + coûts | **À porter** | Rédaction `llm.ts` |
| Recherche web sourcée | **Réutilisable** | `sources/web.ts` (BH) + `core/research.ts` (Rédaction) |
| Lecture de site | **Réutilisable** | `lire`, `lireSite`, F3 |
| Données d'entreprises françaises | **Réutilisable** | API Recherche d'entreprises, SIRENE |
| Génération de leads B2B réelle | **Réutilisable** | F1→F7 (sourcing, contacts, score, séquences validées, réponses) |
| Mémoire / RAG | **Absent dans BH** | motifs Assistant (RRF) et TontonGG (kb_*) |
| Validations traçables | **À adapter** | `echanges.statut_envoi` + `valide_par/le` ; il manque une approbation à périmètre (budget, période, actions) |
| Plafonds de dépense | **À adapter** | Apify/Serper ; il manque un grand livre par département et par canal |
| Kill switch | **Partiel** | `BH_ENVOI_ACTIF` (global, envoi seulement) |
| Journal d'audit append-only | **Absent** | `evenements` modifiable |
| Connecteur LinkedIn Ads | **Absent** | rien sur le serveur (LinkedIn organique via n8n dans la Rédaction) |
| Analytics de campagnes payantes | **Absent** | F8 couvre l'email uniquement |
| Modèle externe performant | **À vérifier / accès manquant** | aucune clé en `.env` ; Gemma 26B seul en local |
| Accès LinkedIn Advertising API | **Accès manquant** | demande d'accès à déposer (voir `OPEN_DECISIONS.md` D5) |

---

## 4. Risques identifiés

1. **Fuite inter-départements par le worker.** Tout le code du worker utilise `sysSql` sans RLS. Un
   agent qui traite du contenu web non fiable avec des outils de lecture en base pourrait lire les
   données d'un autre département si un filtre est oublié. → Rôle dédié `bh_agent` soumis à la RLS
   et département posé par transaction (Architecture §9).
2. **Injection de prompt.** Pages web, emails entrants (F7), publications LinkedIn (F9) arrivent
   dans les prompts. → Contenu externe encapsulé et marqué non fiable, outils à effet externe
   jamais déclenchés directement par une sortie de modèle sans passer par la politique.
3. **Capacité du modèle local.** Gemma 26B tient l'extraction et la rédaction contrainte ; il est
   probablement insuffisant pour la stratégie d'un directeur (raisonnement long, arbitrages). Le
   GPU Trooper est partagé (Rédaction, BH, autres) : concurrence 2. → Modèle hybride (D3).
4. **Dépendance plateforme LinkedIn.** Advertising API soumise à approbation ; palier Development :
   lecture illimitée, **modification limitée à 5 comptes publicitaires**, **1 compte de test
   créable par API** ; palier Standard sur demande au support [V documentation officielle, voir
   sources]. Délai d'approbation inconnu.
5. **Coûts.** Aucune limite de coût LLM aujourd'hui (local = 0). Un directeur autonome sur un modèle
   payant sans plafond est un risque. → Grand livre des coûts par département, plafond vérifié avant
   chaque appel.
6. **Mémoire des hôtes.** Conteneurs plafonnés (worker 768 Mo, web 512 Mo) sur un serveur partagé :
   écarte l'ajout d'un moteur lourd (Temporal).
7. **Conformité prospection.** BH applique déjà opposition, suppression de groupe, minimisation.
   Les leads issus de LinkedIn Lead Gen Forms auront une base légale différente : à tracer par lead.

## 5. Sources externes consultées
- LinkedIn Marketing API, *Increasing Access* (version li-lms-2026-10) :
  https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access
- LinkedIn Ads, *Getting started* : https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads/getting-started
