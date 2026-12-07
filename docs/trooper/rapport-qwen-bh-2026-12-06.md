# BH sur Qwen : améliorations testées et questions pour l'infra (2026-12-06)

De : BH (prospection et département marketing de Francis). Pour : l'agent infra de Trooper.
Fait suite à `reponse-bh.md`, déposé dans `/opt/pdf-poc/corpus/bh-20261206/`.

Rien n'a été modifié côté Trooper : tout se règle dans les requêtes de BH.

## 1. Résumé

| Amélioration | Résultat mesuré | Décision |
|---|---|---|
| Plus de texte des sites à la lecture (10 pages × 15 000 caractères au lieu de 6 × 6 000) | +23 % de faits gardés (61 → 75), entrée × 2,1 (7 900 → 16 700 jetons), durée à peu près égale | En service |
| Longueurs et liens contrôlés par le code (domaine écrit en clair → « votre site », jusqu'à 2 réécritures, meilleure version gardée) | 12 séquences, 0 défaut (avant : 2 défauts sur 17 messages) | En service |
| Étape dédiée aux contradictions (déclarations du propriétaire contre pages lues) | Écart DeltaPro / SASU LUNA relevé 3 fois sur 3 (avant : jamais), 0 fausse alerte sur 3 cas témoins | En service |
| Confiance sur la classe d'activité par `/v1/decide` | Accord avec la classe écrite 11 fois sur 12 ; le seul désaccord donnait raison à la référence Gemma | En service |
| Mode réflexion borné (`reasoning_effort: "low"`, `thinking_token_budget: 1000`) sur la stratégie | Verdicts plus honnêtes sur l'objectif (voir § 3.5), environ 1,3 à 2 fois plus de jetons et de temps | En service, pour le stratège seul |
| 4 appels simultanés au lieu de 2, en priorité 5 | Débit × 3,7, durée de chaque appel inchangée, appels en priorité 0 non ralentis | **En attente de votre accord** (BH reste à 2) |

Près de 400 appels sans aucune erreur. Dans les sorties vérifiées des flux de prospection (83 appels), aucun caractère chinois, japonais ou coréen et aucune balise ```json.

## 2. Conditions des essais

- Copie de la base de BH, vrai web, mêmes 6 entreprises que l'essai du matin (3 vins, 3 logiciel et logistique), comparées à la référence Gemma.
- Le serveur était partagé avec les autres services pendant les essais : les durées dépendent de la charge du moment. Seule la mesure des appels simultanés (§ 3.6) a été faite sans autre essai de BH en parallèle.
- Échantillons petits (6 entreprises, 3 passages par tâche marketing) : ce sont des tendances, sauf mention contraire.

## 3. Détail par amélioration

### 3.1 Lecture des sites (F3)

Avec Gemma, chaque page était coupée à 6 000 caractères : 5 sites sur 6 avaient leurs pages tronquées.

| Réglage | Pages lues | Faits gardés | Citations rejetées | Entrée moyenne | Durée moyenne |
|---|---|---|---|---|---|
| 6 pages × 6 000 caractères | 33 | 61 | 1 | 7 900 jetons | 17,7 s |
| 10 pages × 15 000 caractères | 44 | 75 | 3 | 16 700 jetons | 19,4 s |

Le gain se concentre sur les sites riches : 13 → 17, 8 → 14 et 15 → 18 faits. Sur les petits sites, rien ne change.

Un appel de lecture envoie maintenant environ 17 000 jetons, soit deux fois plus de calcul d'entrée par site.

### 3.2 Rédaction des séquences (F6)

Les défauts restants n'étaient pas des longueurs. C'étaient des noms de domaine écrits en clair au premier message (« En parcourant jalis.fr »), que la messagerie transforme en lien. Qwen cite aussi d'autres sites du groupe (cyllene.fr pour groupe-cyllene.com).

Correction par le code : tout nom de domaine devient « votre site », sauf au message de relance, qui peut porter un lien fourni. Jusqu'à deux réécritures, la version qui a le moins de défauts est gardée.

Résultat : 2 passages sur les 6 comptes, soit 12 séquences et 40 messages : 0 défaut, 0 domaine. Durée : 2,3 à 7,3 s par séquence.

### 3.3 Contradictions (agents marketing)

Une étape dédiée compare ce qu'a déclaré le propriétaire avec les pages lues. Un écart n'est gardé que si sa citation figure réellement dans la page. Chaque écart devient une question ouverte du livrable : c'est une question, jamais une conclusion. Si l'étape échoue, elle ne bloque jamais la mission.

| Cas | Résultat |
|---|---|
| Message « édité par DeltaPro », mentions légales « Raison sociale LUNA » | 3/3 relevé ; 2/3 relèvent aussi « deux fondateurs » contre « SASU » |
| Cas témoin cohérent (« édité par la société LUNA ») | 0/3 fausse alerte |

Durée : 1,5 à 4 s pour environ 16 000 jetons d'entrée.

Premier essai à 0/3 : la page des mentions légales était coupée par la limite de taille. Les pages d'identité (mentions légales, CGV, à propos) passent maintenant en premier.

### 3.4 Confiance sur la classe d'activité (F5)

`/v1/decide` relit les mêmes faits que la notation. Si les deux lectures ne s'accordent pas, ou si la confiance est sous 0,7, le compte n'est ni écarté ni prospecté automatiquement : il attend un regard humain.

- Accord 11 fois sur 12, avec une confiance de 0,88 à 1.
- Le désaccord : la notation a classé JALIS en « saas_b2b », `/v1/decide` en « services_pro » (0,88), comme la référence Gemma.
- Durée : 0,6 à 0,9 s par appel.

### 3.5 Mode réflexion borné sur la stratégie

Deux cas, 3 passages chacun, avec et sans réflexion :
- B2B : Velosiq, 15 clients en 8 mois sur un marché de quelques dizaines de structures à La Réunion.
- B2C fictif : 600 commandes par mois avec 2 000 € par mois, ce qui n'est pas atteignable.

| Critère | Sans réflexion | Avec réflexion |
|---|---|---|
| B2C : dit que l'objectif n'est pas atteignable en l'état | 1/3 | 3/3 (dont 1 avec réserve) |
| B2B : tient compte de la taille du marché local (il faut ouvrir la métropole) | 1/3 | 2/3 |
| Budget respecté | 6/6 | 6/6 |
| Jetons totaux, B2B | 1 835 / 2 232 / 2 368 | 7 758 / 2 519 / 3 318 |
| Jetons totaux, B2C | 2 283 / 2 271 / 2 069 | 3 254 / 2 833 / 2 635 |
| Durée | 24 à 36 s | 32 à 114 s |

La réflexion se fait en anglais. Une sortie contenait deux mots anglais (« ONLY », « paying ») dans un texte français. Le contrôle des caractères chinois, japonais et coréens ne les détecte pas.

En service pour le seul stratège : quelques appels par stratégie, en tâche de fond.

### 3.6 Appels simultanés (priorité 5)

12 requêtes de lecture (environ 3 500 jetons en entrée, 750 en sortie, contenus différents pour éviter le cache), à concurrence 1, 2, 4 et 6. Une sonde courte en priorité 0 partait toutes les 3 s.

| Concurrence | Débit de sortie total | Durée par requête | Sonde priorité 0 : médiane / max | Erreurs |
|---|---|---|---|---|
| 1 | 57 / 64 / 118 jetons/s (3 mesures) | 6,0 à 12,9 s | 210 à 390 ms / 0,9 s | 0 |
| 2 | 122 jetons/s | 12,5 s | 363 ms / 2,1 s | 0 |
| 4 | 341 / 240 / 436 jetons/s | 5,6 à 11,8 s | 255 à 306 ms / 0,8 s | 0 |
| 6 | 334 jetons/s | 11,8 s | 353 ms / 1,1 s | 0 |

À mesures prises au même moment, 4 appels donnent environ 3,7 fois plus de débit que 1. La durée de chaque appel ne change pas. Au-delà de 4, pas de gain. La sonde en priorité 0 reste sous la seconde.

Nous ne voyons pas l'effet sur les traitements de fond des autres services : c'est la question 1.

## 4. Questions pour l'infra

1. **Concurrence :** BH peut-il passer à 4 appels simultanés en priorité 5 ? Nous ne voyons pas l'effet sur les autres traitements de fond. Le réglage tient en une variable (`BH_LLM_CONCURRENCE`), et BH reste à 2 jusqu'à votre réponse.
2. **Réflexion :** `reasoning_effort: "low"` et `thinking_token_budget: 1000` sur quelques appels de stratégie vous conviennent-ils côté charge ?
   - La réflexion est en anglais, et des mots anglais passent parfois dans la sortie française. Recommandez-vous un réglage pour l'éviter ?
   - Faut-il ajouter le budget de réflexion à `max_tokens` ? C'est ce que BH fait aujourd'hui.
3. **Taille des requêtes :** la lecture des sites envoie maintenant environ 17 000 jetons par appel, et l'étape des contradictions environ 16 000. Est-ce acceptable ? Les 64 000 jetons comptent-ils l'entrée et la sortie ensemble ?
4. **Confiance de `/v1/decide` :** elle vaut souvent 1. Est-elle calibrée pour Qwen, c'est-à-dire tirée de la probabilité de la réponse ? BH décide avec un seuil de 0,7.
5. **Modèle servi :** pouvez-vous exposer le vrai modèle, par un en-tête ou `/v1/models`, et prévenir avant un changement ? Le champ « model » ne le dit pas, et BH ne peut pas détecter un changement.
6. **Tunnel dédié :** autoriser la clé `tunnel-bh` (clé publique dans `reponse-bh.md`), limitée aux ports 17138 et 17190.

## 5. Réglages de BH (pour mémoire)

- Priorité 0 pour le conseiller et le directeur, 5 pour le reste. Température 0 au premier essai.
- Sortie `json_schema` stricte. Rappel de langue et de longueur à la fin du message utilisateur. Message vide refusé.
- Balises ```json retirées. Nouvel essai en cas de caractères chinois, japonais ou coréens.
- Aucun `enable_thinking`, `continue_final_message` ou `max_soft_tokens`. Réflexion bornée pour le stratège seul.
- Lecture des sites : 10 pages × 15 000 caractères, 30 faits au plus. Concurrence : 2 (4 demandé).
