# AI Marketing Department — Plan de développement

Version 2 — 2026-11-01. Statut : **plan acté**, lots à exécuter dans l'ordre. Complexité relative :
S (≤ 2 j), M (3–5 j), L (> 5 j).

## Avancement (branche `ai-marketing-department`)

| Lot | État | Preuve |
|---|---|---|
| L0 Design system et coque | **Fait** (2026-11-01) | Identité Velosiq, coque par décisions, anciens écrans recalés ; vérifié au navigateur (bureau et mobile) |
| L1 Socle département | **Fait** (2026-11-01) | `0014_mkt_socle.sql`, `src/server/mkt/departements.ts`, 10 tests d'isolation (`tests/mkt-isolation.test.ts`) |
| L2 Moteur de missions | **Fait** (2026-11-01) | `0015_mkt_missions.sql`, `src/server/mkt/orchestrateur.ts`, 13 tests (`tests/mkt-missions.test.ts`), essai de bout en bout BullMQ |
| L3 Registre, runtime, protocole de brief | **Fait** | `catalogue.ts`, `runtime-agent.ts`, `outils.ts`, `controles.ts` |
| L4 Connaissance | **Partiel** | Sources lues, contrôles de citation, sources internes (livrables) ; mémoire vectorielle à faire |
| L5 Directeur v1 | **Fait** | Conversation, découverte bornée (essentiel connu ou 9 questions), validation du profil |
| L6 Stratégie, approbations, budget | **Fait** | `0017`, `strategie.ts` : stratège, entonnoir recalculé par le code, versions, plafonds par canal |
| L7 Équipe | **Fait** | `0018`, `equipe.ts` : Copywriter (chiffres sourcés), Lead Generation Expert (NAF, SIRENE, cible BH) |
| L8 Autonomie et rapports | **Fait** | Agenda chaque minute, rapport hebdomadaire chiffré par le code |
| L9 Simulateur et LinkedIn Ads Expert | **Fait** | `0019`, `simulateur-linkedin.ts`, `campagnes.ts` : dépense approuvée, exécution idempotente |
| L10 Leads | **Fait** | Leads des campagnes, qualification expliquée, marqués simulation |
| L11 Analytics et apprentissage | **Fait** | Page Résultats (réel et simulé séparés), bilans en apprentissages |
| L12 Moyens et régies | **Fait** | `moyens.ts` (inventaire réel, choix du stratège par canal), `plateformes.ts` : LinkedIn Ads, Google Ads, publicité ChatGPT simulés, moteur commun |
| L13 Pôle éditorial | **Fait** | `redaction.ts`, Responsable éditorial ; API v1 de la Rédaction (`/opt/blog`, `api-externe.ts`) : état, commandes idempotentes, suivi |
| L14 Mesure d'audience | **Fait** | `umami.ts` : lecture par liens de partage ; tontongg.com, directcomptoir.com, blogs de la Rédaction équipés |
| L15 Pilotage | **Fait** | `analyse.ts` (Analyste de performance, réallocations), `leads.ts` (étapes jusqu'au client, prospection importée), `parcours.ts`, visuels de campagne (Rédaction), vues par article (Umami) |
| L16 → | À faire | Connecteurs réels LinkedIn Ads, Google Ads, OpenAI Ads ; publication LinkedIn organique |

Tests de base de données : `npm run test:db` (base jetable créée puis supprimée ; aucun rôle de
production modifié). **Mise en ligne en mode à chaud** : `sh scripts/migrer.sh` (sauvegarde puis
migrations), puis le code arrive par git dans `/opt/bh` (site et worker rechargés seuls).

**Définition de Done commune** : intégré au produit, droits vérifiés côté serveur, erreurs et reprise
gérées, tests verts (dont négatifs d'isolation quand des données sont touchées), événements
importants journalisés, secrets protégés, documentation à jour, l'interface montre le vrai statut
(y compris `simulation`) sans jamais faire passer un résultat simulé pour réel.

## Vue d'ensemble

```
L0 design system + coque (identité Velosiq) ─┐
L1 socle département + isolation ────────────┼─ L2 moteur de missions durable
                                             │        │
                    L3 registre + runtime + protocole de brief + contrôles
                                             │
                    L4 connaissance ── L5 directeur v1 (entretien + audit)
                                             │
                    L6 stratégie + approbations + budget + calculs d'entonnoir
                                             │
                    L7 équipe (Copywriter, Lead Gen sur BH) ── L8 autonomie & rapports
                                             │
                    L9 simulateur de régies (LinkedIn d'abord) + LinkedIn Ads Expert
                                             │
                    L10 leads ── L11 analytics & apprentissage ── L12 évaluation & choix des modèles
                                             │
              Ensuite : L13 connecteur Rédaction · L14 connecteurs réels · L15 Direction générale
```
**Parcours du cahier atteint à la fin de L9** (en simulation de bout en bout : création, entretien,
audit, stratégie, validation, équipe, campagne LinkedIn préparée, approuvée, lancée dans le
simulateur, suivie) ; **complet à L11** (bilan et apprentissage).

---

## L0 — Design system et coque — M
- **Fonctionnalités** : jetons de l'identité Velosiq (clair et sombre), composants shadcn/Radix portés
  dans `src/components/ui`, Inter, nouvelle coque (barre latérale, sélecteur d'entreprise avec accent
  de marque, palette ⌘K, notifications), page d'accueil « Direction » (squelette réel, sans donnée
  inventée), migration des écrans BH existants vers le nouveau système sans changer leur logique.
- **Préalable** : commit du travail en cours (espace `/s/[soc]`).
- **Fichiers** : `src/app/globals.css`, `src/components/ui/*`, `src/app/(app)/coque.tsx`,
  `src/app/(app)/(global)/page.tsx`, écrans `s/[soc]/*`.
- **Tests** : rendu des pages existantes (pas de régression fonctionnelle), typecheck, vitest.
- **Acceptation** : toutes les pages actuelles fonctionnent dans la nouvelle identité ; mobile correct.

## L1 — Socle département et isolation — M
- **Fonctionnalités** : département créé depuis une société (nouvelle ou existante), profil v1,
  directeur à l'état `discovery`, membres, kill switch global et départemental, journal d'audit
  append-only.
- **Base** : `0014_mkt_socle.sql` (schéma `mkt`, `reglages`, `departements`, `membres`, `directeurs`,
  `profils`, `audit`, rôle `bh_agent`, `mkt.departements_visibles()`, RLS des deux rôles).
- **Backend** : `src/server/mkt/departements.ts`, `audit.ts`, `withDepartement()` dans `db.ts`
  (`AGENT_DATABASE_URL`).
- **Frontend** : création de département, carte sur l'accueil Direction, page département.
- **Tests** : base de test jetable ; lectures et écritures croisées refusées sous `bh_app` et
  `bh_agent` ; audit non modifiable ; suspension effective.
- **Acceptation** : deux départements, aucune fuite prouvée par test automatisé.

## L2 — Moteur de missions durable — L
- **Fonctionnalités** : machine à états (`mkt.transition`), dépendances par identifiant, leases et
  battement, réconciliateur, essais avec backoff, file morte, concurrence par département et par
  fournisseur, plafonds par mission (pas, jetons, coût, durée).
- **Base** : `0015_mkt_missions.sql` (`missions`, `mission_dependances`, `mission_transitions`,
  `mission_messages`, `runs`, `run_etapes`).
- **Backend** : `src/server/mkt/orchestrateur.ts`, `agenda.ts` ; file BullMQ `mkt`, tâche
  `mkt-reconciliation` (60 s) dans `worker/index.ts`.
- **Tests** : worker tué en cours d'étape → reprise sans rejouer ; Redis vidé → reprise ; deux
  workers ne prennent jamais la même mission ; dépassement de plafond → `blocked`.
- **Acceptation** : une mission multi-étapes survit à un redémarrage et à un vidage de Redis.

## L3 — Registre, runtime, protocole de brief, contrôles — L
- **Fonctionnalités** : catalogue versionné (versions publiées immuables) ; Tool Registry vérifié à
  chaque appel ; client LLM porté de la Rédaction (Trooper par défaut, routes basculables) ;
  **protocole de brief** (brief → cadrage → validation → exécution → livrable → revue → révision,
  `clarification_requise`) ; **contrôles programmatiques** par type de livrable (citations ⊂ pages
  lues, URLs existantes, champs obligatoires, chiffres présents dans les entrées) ; garde-fous de
  génération (répétition, troncature, relance). Premier agent : **Business Analyst**.
- **Base** : `0016_mkt_registre.sql` (`agents`, `agent_versions`, `affectations`, `livrables`,
  `demandes_agent`).
- **Backend** : `src/server/mkt/{llm,registre}.ts`, `outils/*`, `runtime/{agent,cadrage,controles}.ts`,
  `agents/business-analyst/1.0.0.md`, `scripts/agents.ts publier`.
- **Frontend** : catalogue, fiche agent, fil d'une mission.
- **Tests** : même version sur deux départements ; outil non accordé refusé ; citation d'une page non
  lue rejetée ; version publiée immuable ; dégénérescence détectée et relancée.
- **Acceptation** : le Business Analyst cadre sa mission, pose une question si besoin, lit réellement
  le site et rend un livrable dont chaque affirmation pointe une page lue.

## L4 — Knowledge Engine — M
- Sources, faits (fait / hypothèse / inconnu / contredit), mémoires, segments bge-m3 HNSW + `tsvector`,
  RRF, recherche filtrée par département sous `bh_agent`, contenus externes encapsulés ;
  **détection de contradictions** entre faits (ex. éditeur DeltaPro vs SASU LUNA).
- **Base** : `0017_mkt_connaissance.sql`. **Tests** : aucune fuite inter-départements ; page piégée
  sans effet ; contradiction signalée.

## L5 — Directeur v1 : entretien et audit — L
- Conversation ; tours de décision sur événements ; décisions typées ; profil sans question
  redondante ; plan d'audit ; **Market Researcher** (protocole de recherche imposé : lecture avant
  citation, sources minimales) et **Competitor Analyst** ; synthèse d'audit avec passe critique.
- **Base** : `0018_mkt_directeur.sql` (`conversations`, `messages`, `evenements_directeur`, `agenda`,
  `decisions`). **Frontend** : fil du directeur, conversation, décisions.
- **Acceptation** : on présente une entreprise ; le directeur questionne, lance seul l'audit, gère les
  allers-retours de cadrage avec ses agents et rend une synthèse sourcée, même page fermée.

## L6 — Stratégie, approbations, budget — L
- **Marketing Strategist** ; stratégie versionnée ; **calculs d'entonnoir par le code** (taille de
  marché par segment, saturation, démos nécessaires vs capacité, coût par client vs valeur client),
  incohérences renvoyées au stratège ; passe critique du directeur ; approbations à périmètre ; grand
  livre budgétaire ; `autoriser()`.
- **Base** : `0019_mkt_strategie.sql`. **Tests** : v2 sans écraser v1 ; validation de stratégie ≠
  droit de dépense ; réservations concurrentes plafonnées ; entonnoir incohérent détecté.
- **Acceptation** : Velosiq (B2B) et un département B2C reçoivent des stratégies différentes, chiffrées
  et cohérentes ; la validation est tracée.

## L7 — Équipe : Copywriter, Lead Generation sur BH — M
- Recrutement justifié, missions dépendantes, demande de nouvel agent (sans création automatique) ;
  **Copywriter** (aucun fait inventé, contrôle programmatique) ; **Lead Generation Expert** qui crée
  et pilote des cibles BH (`hub.lignes`) depuis la stratégie et lit les résultats F1→F7 ; le conseiller
  « Mes recherches » devient sa compétence.
- **Acceptation** : après validation, l'équipe est constituée, le Lead Gen lance une vraie cible BH
  dans le périmètre autorisé.

## L8 — Autonomie permanente et rapports — M
- Niveaux d'autonomie par type d'action, agenda récurrent, **Marketing Analyst**, rapport
  hebdomadaire, plafonds de coût, notifications (interface d'abord).
- **Acceptation** : rapport produit sans intervention, chiffres vérifiés contre la base.

## L9 — Simulateur de régies et LinkedIn Ads Expert — L
- **Simulateur LinkedIn** fidèle au modèle d'objets de l'API Marketing (comptes, groupes de
  campagnes, campagnes, créations, formulaires), statuts, validations, estimation d'audience, horloge
  simulée, métriques et leads générés par un modèle à graine sensible aux choix ; badge et marquage
  `simulation` partout. Interface de connecteur identique au futur connecteur réel.
- **LinkedIn Ads Expert** : cadrage, hypothèses, variantes, plan, approbation de dépense, création,
  activation dans le périmètre, suivi, optimisations dans les limites, demandes au-delà.
- **Base** : `0020_mkt_connecteurs.sql` (`connexions`, `campagnes`, `actions_externes`, `metriques`,
  `simulations`). **Tests** : idempotence au retry ; action hors périmètre refusée ; même graine →
  mêmes résultats ; aucun résultat simulé dans la mémoire réelle.
- **Acceptation** : le parcours complet du cahier fonctionne de bout en bout, en simulation.

## L10 — Leads et conversion — M
Leads issus de BH et des formulaires (simulés puis réels) ; déduplication, provenance, base légale,
qualification expliquée, suppression de groupe respectée ; passage en opportunité / client dans BH.

## L11 — Analytics et apprentissage — M
KPI par stratégie, métriques plateforme vs business, hypothèses vs résultats, bilan, apprentissages
départementaux (simulés séparés des réels), réutilisés par le directeur au tour suivant.

## L12 — Évaluation et choix des modèles — S
Le banc `docs/marketing-department/bench/` devient la suite d'évaluation du directeur et des agents
(pièges connus, notation automatique là où c'est possible). Relance à l'identique sur Gemma, puis,
si Francis l'autorise, sur Opus 5.5 et Sonnet 5.5 (moins de 2 $). Décision par route, chiffrée.

## Ensuite, à la demande
- **L13 Connecteur Rédaction** : API côté Rédaction (commande de contenu, état, publication,
  mesures) ; le Content Strategist et le Copywriter commandent la production éditoriale.
- **L14 Connecteurs réels** : LinkedIn (Advertising API, Lead Sync : demande d'accès à déposer),
  puis Google Ads, Meta, YouTube, chacun derrière son simulateur déjà validé.
- **L15 Direction générale** : arbitrage du budget entre entreprises, playbooks partagés anonymisés,
  boucle de revenu réel, boîte de décisions mobile.

## Premier pas
1. Commit du travail en cours sur l'espace société (à faire par Francis, ou par moi sur accord).
2. **L0 et L1 en parallèle**, puis L2. Ce sont les fondations : identité et coque, isolation,
   durabilité. Aucun agent n'est écrit avant que ces trois lots soient verts.
