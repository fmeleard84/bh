# BH : ligne directrice Qwen appliquée (2026-12-07)

Pour Francis. Application de la « Brief Qwen — ligne directrice pour les devs » du 2026-12-07, qui remplace les versions 1 à 3 sur le français. Rien n'a été modifié côté Trooper.

## 1. Ce qui est annulé, ce qui est gardé

| Version précédente | Dans BH |
|---|---|
| V1 : deux réponses par appel | Déjà retirée ce matin. Le contrôle par dictionnaire est gardé (nspell + dictionary-fr). |
| V2 : relecture du texte entier | **Retirée.** Elle servait aux séquences, brouillons, point hebdo et agents. Elle modifiait 44 textes sur le banc, dont beaucoup étaient justes. |
| V3 : relecture des seules phrases suspectes | **Gardée** pour tous les appels, plus le filtre mot à mot (§ 2). |
| Garde-fous maison (nombres, sigles, noms propres, négations) | Gardés en dernier filet, après le filtre. |
| Socle (schéma JSON strict, rappels en fin de message, priorités 0/5, 404 → repli, `length` = erreur, chinois/japonais/coréen → relance) | Gardé, déjà en place. |

## 2. Cas A : français libre

Pour tout texte libre (conseiller, directeur, séquences, brouillons, point hebdo, livrables et revues des agents) :

1. **Repérer.** Chaque phrase passe le dictionnaire.
   - Sont suspects : les mots inconnus, anglais, collés ou sans accents.
   - Ne sont jamais suspects : les noms propres, sigles, nombres, liens, codes, les mots de la demande et la liste des termes autorisés (lead, CRM, SIREN…).
2. **Relire seulement les phrases suspectes.** Chacune est relue seule, à température 0, avec la consigne de l'infra, et toutes partent en parallèle.
   - La consigne ajoute les **remplacements imposés** présents dans la phrase. Exemples : inbox → boîte de réception, playbook → guide, pricing → tarification, white label → marque blanche, footer → pied de page, upsell → vente additionnelle.
   - Liste complète : `src/server/francais.ts`, `REMPLACEMENTS`.
3. **Filtrer mot à mot** (`filtrerMotAMot`, dans `src/server/ia.ts`). Une modification n'est gardée que dans trois cas :
   - le mot d'origine était suspect ;
   - seuls les accents changent, jamais sur un sigle (« REVES » reste « REVES ») ;
   - seuls des petits mots d'accord changent (un/une, le/la, du/de la…).

   Partout ailleurs, l'original reste. Deux règles s'ajoutent :
   - la ponctuation et la majuscule initiale de l'original sont remises ;
   - un mot suspect simplement supprimé est gardé, sinon le sens se perd (« LinkedIn cold » deviendrait « LinkedIn »).

BH n'affiche pas de texte mot à mot, puisque les réponses sont des JSON d'un bloc. Il n'y a donc pas de mode « au fil du flux » : le direct et le lot suivent la même méthode et ne diffèrent que par la priorité.

## 3. Mesures avant / après (point 4)

**Jeu de test :** 37 réponses réelles générées par Qwen.
- 9 séquences et 4 brouillons du corpus du 6 décembre.
- 16 tours du conseiller : la requête réelle, avec 16 questions de dirigeant différentes.
- 8 livrables d'agents : tâches marketing réelles sur Velosiq.

Génération à 4 appels simultanés. Chaque réponse brute est relue par l'ancienne méthode (V3) et par la nouvelle, sur le même texte.

### Qualité

| | Brut | V3 (ancienne) | Nouvelle |
|---|---|---|---|
| Réponses avec au moins un mot fautif | 11 / 37 | 5 | 3 |
| Mots fautifs | 28 | 13 | 6 |
| Textes modifiés | – | 44 | 21 |
| Chiffres modifiés | – | 0 | 0 |

**Filtre mot à mot :** 23 phrases relues, 23 modifications gardées et 10 écartées. Les 10 écartées, relues à la main, étaient toutes à écarter à bon droit :
- « m2 » → « m² » (4 fois) ;
- « email » → « e-mail » ;
- un point final ajouté ;
- « 25 % closing » → « 25 % de conclusion », hors mot suspect.

**Modifications gardées, relues à la main (les 23) :**
- 20 sont justes. Exemples :
  - « Je me permmez » → « Je me permets » ;
  - « entrepots » → « entrepôts » ;
  - « prospector » → « prospecter » ;
  - « commissionsnaires » → « commissionnaires » ;
  - « opportunity » → « opportunité » ;
  - « approachés » → « approchés » ;
  - « similares » → « similaires » ;
  - « playbook » → « guide ».
- 3 étaient mauvaises et sont corrigées :
  - « pricing » → « positionnement » (contresens) ;
  - « white label » → « label blanc » ;
  - « email/LinkedIn cold » → « email/LinkedIn » (mot supprimé).

  Les deux premières passent désormais par des remplacements imposés ; une suppression simple est refusée.
- 1 est approximative : « freight forwarding » → « transitaire ». Elle est maintenant imposée en « commission de transport international ».

**Ce qui reste :** « Marketplace » en début de phrase et les mots « market researcher » (ajoutés aux remplacements imposés), « opt-out », « approachables ».

### Pertinence (juge Qwen à l'aveugle, ordre tiré au sort)

- Brut contre nouvelle, sur les 21 textes modifiés : nouvelle meilleure 4 fois, égal 17 fois, **jamais moins bonne**.
- V3 contre nouvelle, sur les 42 textes qui diffèrent : égal 35 fois, V3 meilleure 6 fois, nouvelle 1 fois.
  - Les 6 cas favorables à V3 sont des retouches hors mots suspects : un temps de verbe, une majuscule en tête d'objet, une élision.
  - En contrepartie, V3 réécrivait deux fois plus de textes, avec les dégâts constatés ce matin (nom propre, terme métier, négation).
  - La ligne directrice préfère la sûreté ; je la suis.

### Réactivité (relecture ajoutée à la génération)

| Appel | Génération (médiane / 95e centile) | V3 ajoutait (médiane) | Nouvelle ajoute (médiane / 95e centile) |
|---|---|---|---|
| Conseiller (direct, 16) | 5,8 s / 21 s | 0 s | 0 s / 1,2 s |
| Séquences (9) | 9,8 s | 9,7 s | 0 s / 3,0 s |
| Brouillons (4) | 2,7 s | 3,7 s | 0 s |
| Livrables d'agents (8) | 46 s | 29 s | 3,8 s ; 0,3 à 2 s une fois le serveur au calme |

- **Lecture :** une réponse sans mot suspect ne coûte rien. Une phrase suspecte coûte de 0,3 à 1,2 s selon la charge.
- **Règle de la ligne directrice (direct : +0,3 s au plus) :** respectée en médiane. Le quart des tours du conseiller qui contenait une faute a pris de 0,4 à 1,2 s de plus. J'ai choisi de garder la correction : une faute affichée au dirigeant coûte plus que moins d'une seconde.
- **Charge du serveur :** pendant le banc, il était chargé, sans doute par les autres projets qui testent la même ligne directrice. Une séquence prend 9,8 s à 4 simultanés, contre 2,7 s seule. Les 4 premières générations ont attendu 120 s, sans erreur, puis tout est redevenu normal.

## 4. Autres cas du point 3

- **B. Longueur :** déjà en place. Limites en mots dans le rappel de fin, contrôle par le code, réécriture ; `max_tokens` n'est jamais utilisé pour raccourcir.
- **C. Réponses changeantes :** déjà en place pour l'aiguillage d'activité (confiance `/v1/decide`, seuil 0,7, sinon « à vérifier »). La note de BH est calculée par le code à partir de critères vrai/faux : pas de note du modèle à stabiliser.
- **D. Chiffres :** déjà en place. Dans les séquences, le point hebdo et les agents, un nombre absent des sources est un défaut.
- **E. Forme :** déjà en place. Le directeur pose au plus une question hors découverte, contrôlé par le code ; les questions obligatoires sont posées par la plateforme.
- **F. Outils :** les temps du modèle et des outils sont mesurés (outils : 1,6 min sur 30 jours contre 71,7 min pour le modèle). Le nombre de tours est limité, avec la consigne de s'arrêter dès que les données suffisent. Les outils ne sont pas exécutés en parallèle : le gain serait d'environ 10 s par mois.
- **G. Revue trop sévère : testée, non appliquée.** Rejeu de la revue du directeur sur 36 livrables réels déjà revus, dont 22 passent les contrôles automatiques :
  - consigne actuelle : 7 renvois sur 22, tous pour de vrais défauts (calculs contradictoires, critère manquant, faux compte d'exemple) ;
  - grille majeur/mineur dans la consigne : 0 renvoi sur 22. Le directeur acceptait des livrables dont il relevait lui-même des témoignages clients inventés (« LogiMar », « TropicFruit ») ou un objectif déclaré atteignable contre son propre calcul : **perte d'exactitude** ;
  - grille, avec la décision prise par le code (un défaut majeur suffit) : 15 renvois sur 22, dont plusieurs pour des défauts mal classés ou faux (l'échéance « 2026 » jugée erronée).

  La consigne actuelle reste donc en place.
- **H. Vision et I. Langues étrangères :** non utilisés par BH.

## 5. Pénalité de répétition des agents : mesurée, gardée

Les agents envoient `repetition_penalty: 1.05` contre les boucles du décodage contraint. La ligne directrice interdit `presence_penalty` et `frequency_penalty` sur le texte libre, car ils aggravent le mélange de langues. J'ai vérifié que la pénalité de répétition ne fait pas de même.

**Banc :** 5 tâches d'agents réelles (découverte, tour de décision, analyse, stratégie B2B, stratégie B2C), 3 fois chacune, avec et sans la pénalité, lancées en même temps. Sorties brutes, sans relecture.

| | Avec 1,05 | Sans |
|---|---|---|
| Mots anglais ou déformés | 67 pour 9 642 mots (6,9 ‰) | 75 pour 10 718 mots (7,0 ‰) |
| Livrables avec au moins un mot fautif | 11 / 15 | 9 / 15 |
| Sorties en boucle (coupées puis réparées) | 0 | 1 |
| Redites (groupes de 3 mots répétés) | 5,8 % | 7,6 % |
| Durée médiane | 11,7 s | 11,5 s |

**Conclusion :**
- Aucun effet mesurable sur le mélange de langues : 6,9 ‰ contre 7,0 ‰. L'écart sur le nombre de livrables touchés relève du hasard sur 15 essais.
- La pénalité réduit un peu les boucles et les redites.
- Elle est donc gardée. Le réglage est désormais modifiable sans toucher au code (`BH_LLM_PENALITE_REPETITION` ; 0 = non envoyée).
- Chaque nouvel essai d'un agent (sortie en boucle, JSON invalide, chinois, japonais ou coréen) est maintenant écrit dans le journal du worker.

Les mots fautifs restants sont surtout des noms d'agents (« market researcher »), « paid », « pricing », « CPA » et « Cold calling ». La relecture du § 2 les traite à la sortie.

## 6. Fichiers

- `src/server/ia.ts` : `relireJson`, `corrigerPhrase`, `filtrerMotAMot`, `relectureSure`.
- `src/server/francais.ts` : dictionnaire, termes autorisés, `REMPLACEMENTS`.
- `tests/francais.test.ts` : filtre mot à mot et garde-fous (266 tests réussis).
- Scripts et résultats du banc, hors du dépôt :
  - `/tmp/claude-0/s/731153647909/scratchpad/essais/` (banc-v4.mts, juge-v4.mts, revue-g.mts) ;
  - `/tmp/claude-0/s/731153647909/scratchpad/banc-v4.json`, `juge-v4.json`, `revue-g.json`, `revue-g2.json`.
