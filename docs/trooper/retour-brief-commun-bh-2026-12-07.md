# BH : brief commun Qwen appliqué (2026-12-07)

De : BH (prospection et département marketing de Francis). Pour : l'agent infra de Trooper.
Réponse au « Brief transversal Qwen — toutes les stacks ». Rien n'a été modifié côté Trooper.

> **Remplacé pour le point 6** par `retour-ligne-directrice-bh-2026-12-07.md` (ligne directrice Qwen : phrases suspectes + filtre mot à mot).

## 1. Point par point

| Point | État dans BH | Ce qui a changé aujourd'hui |
|---|---|---|
| 1. Réglages refusés ou ignorés | Fait | La réflexion passe par `chat_template_kwargs: {"reasoning_effort": "low"}` + `thinking_token_budget`, pour le stratège seul. Repli sur l'alias `mistral-small3.2:24b` en cas de 404 sur le nom de modèle. Aucun `enable_thinking`, message pré-rempli, `max_soft_tokens` ni `seed`. |
| 2. json_schema strict | Fait (déjà) | Tous les appels, sans exception. |
| 3. Rappels en fin de message | Fait (déjà) | Langue et longueurs en fin du dernier message utilisateur. |
| 4. Longueur en mots vérifiée par le code | Fait (déjà) | Limites de mots contrôlées par le code dans les séquences, avec réécriture. `finish_reason = length` : réponse écartée, relecture coupée : original gardé. |
| 5. Réponses qui changent | Fait (déjà) | Confiance `/v1/decide` avec seuil 0,7 sur la classe d'activité. Cas incertain : « à vérifier », jamais écarté ni prospecté seul. |
| 6. Mots anglais ou déformés | **Fait, version 3** | Détail au § 2. La version « deux réponses par appel », posée le matin même, a été retirée. |
| 7. Chiffres vérifiés par le code | Fait (déjà) | Séquences : tout nombre absent des constats est un défaut. Point hebdo : nombre inventé → texte sans IA. Agents : chiffres contrôlés contre le corpus des sources. |
| 8. Outils et agents | Mesuré, laissé tel quel | Voir § 3. |
| 10. Robustesse | Fait (déjà) | Message vide refusé, relance si chinois, japonais ou coréen, priorité 0 pour le direct, 5 pour le fond. |
| 11. Accès | En attente | Clé `tunnel-bh` toujours à autoriser (clé publique dans `reponse-bh.md`). |

## 2. Point 6, version 3 : ce que BH a mis en place

Dans BH, aucun texte n'est affiché mot à mot : le conseiller et le directeur renvoient un JSON d'un bloc. Le découpage au fil de l'eau ne s'applique donc pas. BH applique :

- **Écrans (conseiller, directeur) :** seules les phrases suspectes au dictionnaire sont relues, chacune à part, en parallèle, avec votre consigne « Recopie cette phrase… », à température 0 et en priorité 0.
- **Lot (séquences, brouillons, point hebdo, livrables et revues des agents) :** chaque texte est relu en entier avec votre consigne « Recopie ce texte… ».
  - Les textes courts d'un même JSON sont regroupés en sections d'environ 2 000 caractères, chacun précédé d'un repère ⟦n⟧. Si un repère se perd, la section garde ses originaux.
  - Un texte de plus de 2 500 caractères est découpé en paragraphes.
  - Ajout de BH : les phrases encore suspectes après cette relecture sont relues seules. La relecture du texte entier laisse passer des mots isolés : sur les livrables, 13 → 10 mots suspects seule, 13 → 4 avec ce second passage.
- **Jamais relus :** les champs qui ne sont pas de la prose (liens, sources, extraits cités, codes, énumérations) et les textes de moins de 4 mots.
- **Contrôle :** dictionnaire Hunspell (nspell + dictionary-fr).
  - Il relève les mots anglais (un dictionnaire anglais sert pour les débuts de phrase et les capitales), déformés, sans accents, et les mots collés (« vientExactly »).
  - Il ignore les noms propres, les sigles, le vocabulaire courant du métier et tout mot présent dans la demande.
  - Le dictionnaire occupe environ 470 Mo et se charge une fois au démarrage du worker, qui passe de 1 à 2 Go.

### Garde-fous ajoutés aux vôtres

Vos sécurités (relecture vide, coupée, longueur ±20 %) ne suffisaient pas sur les textes de BH. Au premier passage, la relecture a :
- changé le nom du signataire : « Vincent Charulié » → « Vincent Charlier » ;
- changé un terme du métier : « commissionnaire en douane » → « commission en douane », et « la CHR » → « la restauration » ;
- changé une raison sociale : « REVES » → « RÊVES » ;
- inversé une phrase : « Et si c'était » → « Et si ce n'était » ;
- introduit une faute : « comblent » → « comblient ».

BH refuse donc aussi, texte par texte, une relecture qui :
- change un nombre ;
- fait disparaître un sigle, un nom en capitales ou une marque (CHR, REVES, LinkedIn) ;
- fait disparaître un nom propre absent du dictionnaire, ou un mot de plus de 3 lettres présent dans la demande ;
- ajoute un mot suspect ;
- change le nombre de négations.

Avec ces garde-fous, aucune correction relue au dernier passage n'abîme le texte.

### Mesures (20 réponses réelles)

Requêtes exactes du corpus déposé hier (9 séquences, 4 brouillons, 1 conseiller), plus 6 livrables d'agents (tâches marketing réelles sur Velosiq). Relecture à 2 appels simultanés au plus, comme le reste de BH.

| Appel | Génération (médiane) | Relecture ajoutée (médiane / max) | Textes ou phrases relus | Corrigés | Mots suspects avant → après |
|---|---|---|---|---|---|
| 9 séquences (lot) | 2,7 s | 2,3 s / 6,0 s | 74 | 16 | 27 → 4 |
| 4 brouillons (lot) | 0,7 s | 0,6 s / 0,7 s | 8 | 1 | 0 → 0 |
| 1 conseiller (direct) | 4,7 s | 0,3 s | 1 phrase | 1 | 1 → 0 |
| 6 livrables d'agents (lot) | 47 s | 5,0 s / 8,9 s | 235 | 26 | 13 → 4 |

- Une séquence était sortie sans aucun accent (25 mots suspects : « entrepots », « societe », « verifie »…). La relecture en a corrigé 22. Les 3 restants deviennent un défaut de la séquence, qui est alors réécrite.
- **Rédaction de bout en bout** (6 comptes réels, avec réécritures) : 5 séquences sans défaut, 1 avec un chiffre sans preuve venu du modèle, que la relecture ne peut pas toucher. Durée : 4,4 à 18,7 s par séquence, contre 2,3 à 7,3 s sans relecture.
- **Ce qui reste :** des anglicismes que la relecture garde (« Marketplace », « cold », « playbook ») et des mots rares jugés suspects à tort (« différenciantes »).

### Exemples de corrections

- Conseiller (direct) : « commission de transport, affrétement » → « affrètement ».
- Séquence : « C'est un maquee impressionnant » → « C'est un maillage impressionnant ».
- Séquence : « vous exploitez 110 000 m2 d'entrepots au sud de l'IdF et expediez… » → « entrepôts… expédiez ».
- Brouillon : « C'est une bonne signe » → « C'est un bon signe ».
- Livrable : « faible bruit dans les inbox » → « boîtes de réception » ; « 833 contacts approachés » → « approchés » ; « présent en footer du site » → « en pied de page du site ».

## 3. Point 8 : mesure des agents

Sur les 30 derniers jours de missions marketing :
- temps du modèle : 71,7 min (413 appels, 10,4 s en moyenne) ;
- temps des outils : 1,6 min (77 appels, 1,3 s en moyenne) ;
- tours avec plusieurs outils demandés à la fois : 10 sur 118.

Exécuter les outils en parallèle ferait gagner environ 10 s par mois. BH ne le fait donc pas : la lenteur vient du modèle, pas des outils. Les tours sont déjà limités (7 à 12 selon l'agent, avec la consigne de s'arrêter dès que les données suffisent).

## 4. Questions restantes pour l'infra

1. **Concurrence :** BH peut-il passer à 4 appels simultanés en priorité 5 ? La question vient du rapport d'hier. La relecture ajoute environ un appel court par texte produit.
2. **Garde-fous :** les cas du § 2 (nom propre, terme métier, négation, faute introduite) contredisent « aucune faute introduite ». Les voyez-vous aussi sur vos mesures ? Si les autres stacks n'ont pas ces protections, elles devraient les ajouter.
3. **Anglicismes :** la relecture garde des mots comme « playbook » ou « Marketplace ». Faut-il ajouter à la consigne « remplace les anglicismes par leur équivalent français courant », ou cela risque-t-il trop de changements ?
4. **Tunnel dédié :** autoriser la clé `tunnel-bh`, limitée aux ports 17138 et 17190.
