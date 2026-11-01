# AI Marketing Department — Décisions

Version 2 — 2026-11-01.

## Actées

| # | Sujet | Décision | Source |
|---|---|---|---|
| D1 | Socle | BH, schéma `mkt`, un département = une société | Francis, 2026-11-01 |
| D1b | Existant BH | Moteur intégré comme équipe prospection ; interface refaite entièrement | Choix technique délégué |
| D3 | Modèles | Gemma d'abord avec compensations du runtime ; externe seulement pour les routes de jugement, après évaluation | Francis : « teste avant de conclure » ; `MODEL_BENCHMARK.md` |
| D4 | Orchestration | Postgres (état) + BullMQ (réveils) | Choix technique délégué |
| D5 | Plateformes | Simulateur fidèle d'abord (LinkedIn), connecteurs réels ensuite | Francis, 2026-11-01 |
| D6 | CRM | BH lui-même en V1 | Choix technique délégué |
| D13 | Nommage | Identifiants français dans `mkt` | Convention du dépôt |
| D14 | Conseiller « Mes recherches » | Devient une compétence du Lead Generation Expert (L7) | Choix technique délégué |
| D15 | Identité visuelle | Identité Velosiq, accent de marque par département | Francis, 2026-11-01 |

## À trancher plus tard (n'empêchent pas de démarrer)

| # | Question | Recommandation | Quand |
|---|---|---|---|
| D2 | Collaborateurs ou clients | Modèle `membres` dès L1, ouverture plus tard | Avant d'inviter quelqu'un |
| D3b | Clé de modèle externe | Essai comparatif sur le banc (< 2 $), puis décision par route ; 5 à 15 $/département/mois estimés | L12 |
| D5b | Accès LinkedIn réel | Déposer la demande Advertising API + Lead Sync quand on approche de L14 (délai inconnu) | Fin L9 |
| D7 | Sources de prospection hors France | France d'abord | — |
| D8 | Autonomie par action | Tableau de `PROJECT_ARCHITECTURE.md` §8.2, ajustable par département | L8 |
| D9 | Plafonds | Global, par département, par canal, quotidien ; alerte à 80 % | L6 |
| D10 | Notifications | Interface d'abord ; email ou Telegram ensuite | L8 |
| D11 | Rétention | Étapes de run 90 jours ; audit et métriques conservés | L2 |
| D12 | Coûts par département | LLM, outils, médias suivis séparément | L6 |
| D16 | Commit du travail en cours | Le travail non commité sur l'espace société doit être commité avant L0 | Maintenant |
