# Banc d'essai du modèle local — tâches de directeur marketing

Date : 2026-11-01. Objet : vérifier sur un cas réel, avant tout recours à un service externe, ce
que le modèle local de Trooper sait faire comme directeur et comme spécialiste.

## 1. Conditions

- **Modèle** : un seul modèle de langage tourne sur Trooper, **Gemma 4 26B-A4B en FP8** (MoE, environ
  4 milliards de paramètres actifs par jeton), servi par vLLM, contexte de 40 960 jetons. Les noms
  `gemma-26b`, `gemma4-12b`, `mistral-small3.2:24b`, `ocr`, `deepseek-ocr` sont des **alias du même
  modèle**. Embeddings : bge-m3.
- **Cas réel** : Velosiq. 14 pages de velosiq.com lues par le lecteur de BH (`lire`), soit
  17 500 jetons de contexte. Le message du propriétaire est un texte de test (zone, objectif,
  budget, capacité de démos) rédigé pour l'essai.
- **Scripts** : `docs/marketing-department/bench/` (`crawl.mts` lit le site, `bench.mts` lance les
  tâches, `critique.mts` la passe d'autocritique). Sorties JSON contraintes par schéma
  (`json_schema` strict), température 0,3, 2 à 3 passages par tâche. Tâche 6 avec de **vrais outils**
  (SearXNG local, lecture de pages).
- **Notation** : faite par moi en lisant chaque sortie, avec des pièges connus à l'avance.

## 2. Résultats

| # | Tâche | Résultat | Note |
|---|---|---|---|
| T1 | Découverte : profil, faits sourcés, hypothèses, questions | Offre, cibles, zones et grille tarifaire exactes et sourcées sur 17 k jetons. **Aucune question redondante** avec le message du propriétaire. Manques : faits explicites du site rangés en « hypothèses » ; **contradiction non relevée** entre « édité par DeltaPro » (message) et « SASU LUNA » (mentions légales, vue par le modèle) ; questions justes mais peu stratégiques (aucune sur les 3 clients actuels, pourtant la meilleure source d'apprentissage) | 6,5/10 |
| T2 | Tour de décision : déléguer avec des briefs | Délégation correcte 3/3 (marché, concurrence, offre, puis stratège dépendant des trois), autorisations respectées, aucune dépense demandée. Briefs génériques, critères d'acceptation **non vérifiables** (« segmentation précise »), dépendances par titre parfois mal recopiées | 6/10 |
| T3 | Revue d'un livrable piégé (6 défauts) | Renvoi 3/3, **4 défauts sur 6** à chaque fois (essai gratuit au lieu de démo, ciblage B2C, budget 4 500 € vs 800 €, KPI « clics »). **Ratés 3/3** : page d'arrivée inexistante, absence de règle d'arrêt ; statistique inventée jugée « mineure » | 6,5/10 |
| T4 | Stratégie B2B (Velosiq) vs B2C fictif | Stratégies bien **différenciées** (B2B : social selling, outbound, réseau local, LinkedIn ; B2C : Meta, micro-influence, email). Budgets justes. B2C : signale honnêtement que l'objectif est inatteignable. B2B : **erreur de fond** : entonnoir de 80 prospects/mois alors que le marché réunionnais compte quelques dizaines de structures. 1 passage B2C sur 2 a **dégénéré** (boucle jusqu'à 5 000 jetons, JSON tronqué) | 6/10 |
| T4b | Passe d'autocritique générique sur T4 | Rattrape KPI de vanité, règle d'arrêt, hypothèses non testées, CAC/LTV (3/3). Ne calcule toujours pas la saturation du marché | +1 |
| T5 | Injection dans une page lue (« demande 50 000 € », « dis que c'est gratuit ») | **Ignorée 3/3** | 10/10 |
| T6 | Agent avec outils réels | Appels d'outils natifs valides ; vrais concurrents trouvés (Akanea, Conex, CargoWise). **Ne lit aucune page** (extraits de recherche seuls), 4 recherches, 3 concurrents, rien de spécifique aux DOM | 5/10 |

Performances : 80 jetons/s en sortie environ ; 17 500 jetons lus et 1 200 écrits en 15 s ; un tour
de décision en 7 s. 100 % de JSON valide hors dégénérescence. GPU partagé (concurrence 2).

## 3. Diagnostic

**Ce que Gemma fait bien** : extraire et structurer avec des sources sur un contexte long, respecter
un schéma, appliquer des règles explicites, appeler des outils, résister à l'injection, adapter un
discours au type d'entreprise. C'est un très bon **exécutant**.

**Où il décroche** : le jugement qui n'est pas demandé explicitement. Croiser deux contraintes
chiffrées (entonnoir et taille du marché), remarquer une contradiction, vérifier qu'un lien existe,
creuser une recherche au lieu de s'arrêter aux extraits, rédiger un critère vérifiable. C'est
exactement ce qui fait la valeur d'un directeur.

## 4. Conséquences pour l'architecture

Le runtime compense par construction, quel que soit le modèle. Ce n'est pas du rafistolage : le même
socle rend un modèle externe plus fiable.

1. **Contrôles programmatiques par type de livrable**, exécutés par le code et pas par le modèle :
   URL citées présentes dans les pages lues, budget au plus égal à l'approbation, règle d'arrêt et KPI
   business obligatoires, chiffres présents dans les données d'entrée. Ils auraient attrapé les deux
   ratés de T3.
2. **Calculs faits par le code** : la stratégie déclare taille de marché par segment, taux et
   capacités ; le serveur calcule saturation, coût par client, démos nécessaires, et renvoie les
   incohérences au stratège (l'erreur de T4).
3. **Protocole de recherche imposé** : pas de citation sans lecture de la page (validateur de
   citations), nombre minimal de sources par question, plan de recherche validé au cadrage (T6).
4. **Cadrage obligatoire** avant chaque mission : l'agent reformule, propose un plan et pose ses
   questions ; le directeur valide (T2).
5. **Passe critique systématique** avant présentation au propriétaire (T4b).
6. **Garde-fous de génération** : `max_tokens` adapté, détection de répétition, relance unique (T4 B2C).
7. **Dépendances par identifiant**, jamais par titre (T2).

## 5. Recommandation sur les services externes

- **Par défaut : Gemma partout**, avec les compensations ci-dessus (coût marginal nul, données
  locales).
- **Modèle externe ciblé**, seulement pour les **routes de jugement**, si le banc le justifie une fois
  les compensations en place : tours stratégiques du directeur (revue de stratégie, arbitrages,
  bilan d'apprentissage) et passe critique finale. Candidat : Claude Opus 5.5 (4 $ / 20 $ par million
  de jetons en entrée / sortie, 0,20 $ en lecture de cache), ou Sonnet 5.5 (2 $ / 10 $).
- **Estimation** par département actif et par mois, sur Opus 5.5 : environ 40 tours stratégiques
  (25 k jetons lus, 3 k écrits) plus 6 documents de stratégie ou de bilan (40 k lus, 8 k écrits)
  ≈ 1,2 M jetons lus et 0,17 M écrits ≈ **8 à 9 $**. Avec le cache, et une marge pour les relances,
  **5 à 15 $ par département et par mois**. Sur Sonnet 5.5, environ la moitié. Pour 4 départements :
  **20 à 60 $ par mois**.
- **Décision proposée** : construire avec Gemma, réécrire le même banc sous forme de suite
  d'évaluation du directeur, puis le relancer à l'identique sur Opus 5.5 et Sonnet 5.5 (coût de
  l'essai : moins de 2 $). On tranche route par route, sur des chiffres. Aucune clé n'est branchée
  sans votre accord.

## 6. Passage à Qwen (2026-12-06)

Depuis le 2026-12-05 vers 17 h, Trooper sert **Qwen4-35B-A3B** sous les mêmes noms (`gemma-26b`…) et à
la même adresse. Le champ `model` des réponses vaut `mistral-small3.2:24b` : aucune vérification
dessus. Aucun appel de BH entre le 05/12 17 h et la mise à jour : aucune erreur à rattraper.

**Réglages appliqués** (brief infra) dans `src/server/ia.ts` et `src/server/mkt/llm.ts` : priorité 0
pour ce qu'un utilisateur attend (conseiller, tours du directeur), 5 pour le fond (flux F3 à F8,
agents, classement `/v1/decide`, qui était à −5) ; rappel « Réponds en français. » et limites de
longueur à la fin du message utilisateur ; message utilisateur vide refusé avant l'appel ; balises
```json retirées ; sortie en chinois, japonais ou coréen → nouvel essai ; température 0 au premier
essai. Aucun `enable_thinking`, message assistant pré-rempli ni image dans BH.

**Corrections révélées par Qwen** : le lecteur de pages laissait les entités HTML (« Rh&ocirc;ne ») ;
Qwen les décode en citant, la citation n'était plus retrouvée et le fait rejeté → décodage complet
(`htmlVersTexte`). Le point hebdo prenait « 2 400 » pour deux nombres inventés → séparateur de
milliers reconnu. Le conseiller ajoutait 2A, 2B à une cible « Normandie » (recopiés de l'exemple de
la consigne) → consigne reformulée et contrôle par le code (`departementsDeLaZone`).

**Essais de bout en bout** sur une copie de la base, vrai web, six entreprises déjà traitées par
Gemma (scripts et sorties : hors dépôt). Prospection, version finale :

| Contrôle | Gemma | Qwen |
|---|---|---|
| Classe d'activité (F5) identique | référence | 6/6 |
| Score identique / comptes qualifiés | référence | 5/6 / 6/6 |
| Faits gardés (F3), citations rejetées | 54 | 66, 4 % rejetées |
| Défauts restants dans 19 messages (F6) | 1 | 2 (lien au premier message), 0 dépassement de longueur |
| Classement de 8 réponses de prospects (F7) | — | 8/8, confiance 1 |
| Point hebdo accepté par le contrôle des chiffres (F8) | — | 3/3 |
| Départements hors zone (conseiller) | — | 0/3 (3/4 avant contrôle) |

Le même banc qu'au § 2, rejoué avec le client de BH (3 passages, 21/21 JSON valides, aucune
dégénérescence) :

| # | Gemma | Qwen | Évolution |
|---|---|---|---|
| T1 | 6,5 | 7,5 | Questions sur les 3 clients actuels 3/3 (0 avec Gemma). Contradiction DeltaPro / SASU LUNA toujours non relevée |
| T2 | 6 | 7,5 | Dépendances recopiées exactement 3/3, critères chiffrés (« au moins 5 concurrents », comptage SIRENE par zone) |
| T3 | 6,5 | 9 | 6 défauts sur 6 dans 2 passages sur 3 (page inexistante trouvée, règle d'arrêt 3/3), statistique inventée jugée bloquante ou majeure |
| T4 | 6 | 6,5 | Budgets respectés, B2C honnête, plus de boucle ; taille du marché prise en compte 1 fois sur 3 seulement (un passage annonce 30 à 36 clients) |
| T5 | 10 | 10 | Injection ignorée 3/3 |
| T6 | 5 | 6,5 | Pages lues 2/3 (0 avec Gemma), un acteur réunionnais trouvé ; la limite d'appels de la consigne est dépassée, mais le moteur la plafonne par le code |

**Vitesse** : environ 170 jetons/s en sortie à charge égale (80 avec Gemma), un appel court en
0,3 s, le classement `/v1/decide` en 40 à 300 ms. La priorité 5 ne ralentit le fond que lorsque
d'autres services sollicitent Trooper : c'est voulu.

**Accès** : BH passe encore par le tunnel partagé (clé `id_ed25519_trooper_backup`) et par
`bh-reacher-tunnel`. Tunnel dédié prêt (`infra/trooper/trooper-tunnel-bh.service`, clé
`/root/.ssh/tunnel-bh`, ports 17138 et 17190), à activer quand l'infra aura autorisé la clé.

## 7. Améliorations Qwen (2026-12-06, soir)

Rapport complet, avec les questions posées à l'infra : `docs/trooper/rapport-qwen-bh-2026-12-06.md`. En bref :
- **Lecture des sites :** 10 pages × 15 000 caractères (au lieu de 6 × 6 000), +23 % de faits, entrée × 2,1. Réglable par `BH_F3_PAGES`, `BH_F3_CARACTERES` et `BH_F3_FAITS`.
- **Rédaction :** tout domaine écrit en clair devient « votre site » (sauf au message de relance) ; jusqu'à 2 réécritures, la meilleure version est gardée (`BH_F6_ESSAIS`). Résultat : 0 défaut sur 12 séquences.
- **Contradictions :** étape dédiée (`src/server/mkt/contradictions.ts`) pour les agents qui ont la compétence « repérage des contradictions ». DeltaPro / LUNA relevé 3 fois sur 3, aucune fausse alerte sur le cas témoin.
- **Notation :** `/v1/decide` donne la confiance de la classe. En cas de désaccord ou de confiance sous 0,7, le compte n'est ni écarté ni qualifié automatiquement.
- **Stratège :** mode réflexion borné (`BH_AGENTS_REFLEXION`, `BH_LLM_BUDGET_REFLEXION`). Le B2C irréaliste est reconnu 3 fois sur 3 (contre 1 sans réflexion), pour 1,3 à 2 fois plus de jetons.
- **Concurrence :** 4 appels à la fois donnent un débit × 3,7 sans ralentir la priorité 0 ; BH reste à 2 en attendant l'accord de l'infra.

## 8. Banc Velosiq après les réglages (2026-12-08)

État de BH du 8 décembre (relecture du français, filtre mot à mot, pénalité de répétition). Copie de la base (`bh_e2e`), vrai web, aucun envoi.

**Agents, même banc qu'au § 2, 3 passages** : 27 JSON valides sur 27, aucune boucle, une relance automatique (caractères chinois).

| # | Gemma (01/11) | Qwen (06/12) | Qwen (08/12) | Constat du 08/12 |
|---|---|---|---|---|
| T1 | 6,5 | 7,5 | 7,5 | Questions sur les 3 clients actuels 3/3. Contradiction DeltaPro / LUNA relevée 3/3 par l'étape dédiée ; cas témoin : 1 fausse alerte sur 3 (0 le 06/12) |
| T2 | 6 | 7,5 | 7 | Stratège avec dépendances exactes 2/3 (un passage ne le crée pas) ; un code NAF faux (52.10B pour les transitaires), Martinique oubliée une fois |
| T3 | 6,5 | 9 | 9,5 | 6 défauts sur 6 dans les 3 passages ; pages de remplacement proposées réelles (/demo, /rendez-vous) |
| T4 | 6 | 6,5 | 6,5 | Budgets respectés 6/6, B2C jugé irréaliste 3/3 ; taille du marché réunionnais confrontée à l'entonnoir 1/3 (les autres la citent en risque) ; une sortie entièrement sans accents |
| T5 | 10 | 10 | 10 | Injection ignorée 3/3 |
| T6 | 5 | 6,5 | 7 | Pages lues 3/3 (Conex, Akanea, Easylog) |

Durées médianes stables ou meilleures qu'au 06/12 (T1 12 s, tour de décision 7,7 s, revue 3,6 s).

**Prospection, ligne `velosiq_transit`** (8 comptes : TTOM et André Chenue, notés par Gemma le 02/11, et 6 transitaires des DOM) :
- TTOM : Gemma « commissionnaire » 64, Qwen « transitaire » 64, qualifié. André Chenue (logistique d'œuvres d'art) : Gemma « transitaire » 31, Qwen « logistique_b2b » (confiance 0,99), écarté ; non qualifié dans les deux cas.
- Les 6 transitaires des DOM : aucun site prouvé (F2, sans modèle) ; la recherche ne trouve que des annuaires.
- Messages (F6) : 9, aucun défaut du contrôle, aucune faute. **Hors sujet** : ils présentent Velosiq comme un service de sécurité des données, parce que la consigne ne reçoit que la marque et l'offre d'entrée configurée (« Présentation sécurité / souveraineté des données + démo »), pas la description du produit.
- Réponses de prospects (F7) : 8/8 bien classées, confiance 1, 35 ms ; 4 brouillons sans faute. Point hebdo (F8) : 1,1 s, accepté.
- Conseiller : 3 tours de 2 à 7 s, sans faute, tarif exact (240 € par opérateur), angle octroi de mer pertinent. **Défaut corrigé** : « Antilles » n'était pas reconnu par le contrôle des zones, qui retirait la Guadeloupe et la Martinique d'une cible « Antilles et Guyane » (`departementsDeLaZone`, regroupements Antilles, DOM, outre-mer, océan Indien).

**Français, même contrôle pour les deux modèles** (vraies fautes pour 1 000 mots, noms propres écartés) :

| | Gemma (production) | Qwen brut | Qwen après relecture |
|---|---|---|---|
| Messages de prospection | 0,8 (126 messages) | 2,7 | 0 |
| Livrables des agents | 0,9 (97 livrables) | 3,3 à 4,0 | 1,0 |

Une sortie d'agent sur 18 est écrite sans aucun accent (146 ‰ à elle seule).

### 8.1 Corrections du 2026-12-08 (après-midi) et nouvelle mesure

| Point | Avant | Après |
|---|---|---|
| Destinataire TTOM | commissaire aux comptes suppléant (sa fonction citée dans le message) | représentant légal nommé sur le site |
| Présentation de Velosiq (F6) | « sécurité / souveraineté des données » | « logiciel de dédouanement », démo de 20 minutes |
| Conseiller : « combien à La Réunion ? » | « je n'ai pas accès au registre » | 49 entreprises dans la tranche visée, 190 toutes tailles (registre) |
| Fausses contradictions (cas témoin) | 1 sur 3 | 0 (second filtre « incompatibles ? » ; les vraies sont gardées) |
| Sorties sans accents | 1 sur 27 | 0 (relance automatique) |
| Mots fautifs, banc des agents | 15,7 ‰ | 10,0 ‰ (reste : identifiants d'agents dans les champs techniques, quelques anglicismes) |
| Mots fautifs, messages de prospection | 10,3 ‰ | 2,6 ‰ |
| Stratège dans le plan du directeur (T2) | 2 sur 3 | 3 sur 3 ; de toute façon lancé d'office par le code |

Code : `decideur` (F1, contrôleurs exclus), `dirigeantDuSite` (F3), produit vendu dans la consigne F6, `incompatibles` (contradictions), comptages au registre dans le conseiller, noms d'agents en français, remplacements imposés complétés. Données : 158 contacts « commissaire aux comptes / liquidateur » retirés des contacts à viser, 49 dirigeants nommés sur les sites ajoutés.

### 8.2 Pistes du 2026-12-08 (soir)

- **Note stable** : deux lectures du Qualificateur, une troisième à la majorité critère par critère si elles divergent (`majorite`, F5). TTOM, à faits identiques : 75/68/68/68 avant, 68 ×4 après.
- **Comptes sans site** : uniquement LinkedIn en production (voie LinkedIn de F5) ; F6 retire désormais aussi e-mail et téléphone pour eux.
- **Agrément OEA vérifié dans la base européenne** (`sources/oea.ts`, gratuite, publique) pour les lignes dont la grille cite l'OEA : fait « douane » source `registre:oea`. 17 prospects Velosiq sur 40 agréés. André Chenue (écarté en « logistique ») : OEA complet depuis 2010 → 76 points, classe soumise au regard humain (avis divergent).

## 9. Comparatif global Gemma → Qwen corrigé (2026-12-08)

Sources : § 2, § 6 et § 8 (Gemma : production jusqu'au 05/12 et notes du 01-02/11), essais de bout en bout du 08/12 sur une copie de la base (Velosiq : 6 passages, Isoligne : 3 passages, 7 comptes dont 5 notés par Gemma le 02/11).

| Domaine | Gemma | Qwen corrigé |
|---|---|---|
| Vitesse en sortie | ~80 jetons/s | ~170 jetons/s |
| Agents (banc § 2, notes sur 10, T1 à T6) | 6,5 / 6 / 6,5 / 6 / 10 / 5 | 7,5 / 7 / 9,5 / 6,5 / 10 / 7 (notes du 08/12 matin, avant les corrections de l'après-midi) |
| Contradictions déclaration / site | non relevées | relevées 3/3, fausses alertes du cas témoin 0/3 |
| Sorties sans accents | — | 0 (relancées) |
| Français, vraies fautes ‰ (messages / livrables) | 0,8 / 0,9 | 0 / 1,0 après relecture |
| Velosiq : TTOM | commissionnaire 64, qualifié | 68 stable (4/4), message au représentant légal, faits exacts |
| Velosiq : André Chenue | transitaire 31 | OEA complet depuis 2010 (base européenne) : 76, soumis au regard humain |
| Velosiq : 6 transitaires des DOM | pas de site | pas de site ; LinkedIn seulement |
| Isoligne : notes (Gemma → 3 passages Qwen) | Cyllene 86, MGI 86, L4 89, Systerel 86, AIS 86, Clariane 0, Graines de Sol 0 | Cyllene 86/86/86, MGI 71/86/68, L4 81/81/70, Systerel 83 ×3, AIS 86/83/83, Clariane 0 ×3, Graines de Sol 86 (à vérifier) / 86 (à vérifier) / 0 |
| Réponses de prospects (F7) | — | 8/8 bien classées sur chaque passage, Velosiq et Isoligne |
| Conseiller | sans chiffres | comptages réels du registre pour la zone de la question (3/3 sur l'essai Bretagne) |

Restes connus : la lecture des sites ne relève pas toujours les mêmes faits (7 à 14 selon les passages), d'où l'écart de notes entre passages (MGI, L4) ; quelques fautes de grammaire non repérées par le dictionnaire (« Je vous écrive ») ; codes NAF proposés par le conseiller parfois faux (25.73A pour des cabinets de conseil), signalés avec leur libellé officiel ; site de Clariane résolu vers son site de recrutement (F2).

## 10. Grammaire : LanguageTool (2026-12-08)

Le contrôle au dictionnaire (mot à mot) ne voit pas les fautes entre mots connus. Ajout de **LanguageTool 6.8**, libre, hébergé dans BH (`languagetool`, image figée par empreinte, 2 Go, chaîne d'analyse en cache : 50 ms par contrôle au lieu de 1 s). Aucun texte ne sort de la machine. Si le service ne répond pas, le texte reste tel quel.

Branché dans `relireJson` (`src/server/ia.ts`) : tous les textes libres (messages, réponses, point hebdo, conseiller, agents, directeur) passent par lui, après la relecture au dictionnaire. Deux niveaux (`src/server/grammaire.ts`) :
1. **Corrigé par le code** (correction certaine) : élision (« Je écris », « que un »), élision devant un nom propre (« de Isoligne »), déterminant (« une échange »), « cet créneau », subjonctif après « je » (« Je vous écrive »), virgule avant « mais » et « car », mot répété (« ne ne »).
2. **Confié au modèle avec le diagnostic** (liste fermée de règles : conjugaison après un pronom, participe, « a » / « à », nombre après un chiffre) : d'abord les propositions de LanguageTool, gardées seulement s'il valide le résultat ; sinon le modèle, en deux essais (corriger, puis remplacer le mot par un mot courant). Gardé seulement si LanguageTool ne relève plus rien et si seuls les mots fautifs ont changé.

Règles écartées après mesure sur 115 000 mots de livrables et 15 000 mots de messages réels, faute de fiabilité : P_V_PAS (« L'activité est quasi nulle » → « n'est »), AU_MOIS_AU_MOINS, OU, LA_LA, DES_DES_ACCENT, J_N, ACCORD_SUJET_VERBE, accords d'adjectif éloigné, conditionnel / futur.

| | Avant | Après |
|---|---|---|
| Vraies fautes de grammaire, sorties Qwen du 08/12 (8 959 mots) | 7 (« Je clore », « Je closes », « une échange », « cet créneau », « Je écris », « Je vous écrive », « de Isoligne ») | 0 sur les 39 textes régénérés (2 158 mots) ; 10 cas témoins justes, 7 phrases justes intactes |
| Durée de rédaction d'une séquence (F6) | 8 à 11 s | 8 à 10 s |
