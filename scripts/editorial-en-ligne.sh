#!/bin/sh
# Met en ligne le pôle éditorial et la mesure d'audience : API de la Rédaction (et balise Umami de
# ses blogs hébergés), jeton partagé, migration BH, liens de lecture Umami, rechargement de BH.
# Rejouable sans risque : le jeton n'est créé qu'une fois, la fusion est en avance rapide seulement.
set -eu

# 1. Jeton partagé Rédaction ↔ BH (jamais affiché).
if ! grep -q '^REDACTION_API_TOKEN=' /opt/blog/.env; then
  printf '\n# Jeton de l API v1 (pilotage par la direction marketing BH)\nREDACTION_API_TOKEN=%s\n' "$(openssl rand -hex 32)" >> /opt/blog/.env
fi
JETON=$(grep '^REDACTION_API_TOKEN=' /opt/blog/.env | tail -1 | cut -d= -f2-)
grep -q '^REDACTION_API_TOKEN=' /opt/bh/.env || printf '\n# Rédaction (pôle éditorial)\nREDACTION_URL=https://api.lefrero.com\nREDACTION_API_TOKEN=%s\n' "$JETON" >> /opt/bh/.env
echo "Jeton en place dans les deux .env"

# 2. Rédaction : code de l'API (branche api-bh), reconstruction du site seul.
cd /opt/blog
git merge --ff-only api-bh
docker compose build web
docker compose up -d web
for i in $(seq 1 60); do curl -fsS http://127.0.0.1:3290/api/health >/dev/null 2>&1 && break; sleep 2; done
CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: api.lefrero.com" -H "Authorization: Bearer $JETON" http://127.0.0.1:3290/api/v1/media/isoligne/etat)
echo "Rédaction : API état du média isoligne → $CODE (200 attendu)"

# 3. BH : sauvegarde et migration 0020 (commandes éditoriales).
cd /opt/bh
sh scripts/migrer.sh

# 3 bis. Mesure d'audience : liens de lecture Umami pour BH.
sh scripts/umami-partages.sh

# 4. BH : site et worker recréés pour lire le jeton (mode à chaud conservé).
docker compose -f docker-compose.yml -f docker-compose.chaud.yml up -d --no-build web worker
for i in $(seq 1 60); do curl -fsS http://127.0.0.1:3300/api/health >/dev/null 2>&1 && break; sleep 2; done
echo "BH rechargé."
