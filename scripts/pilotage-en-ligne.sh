#!/bin/sh
# Met en ligne le pilotage : visuels de campagne dans l'API de la Rédaction, puis migration 0021
# de BH (visuels, étapes des leads, analyses). Le code de BH arrive ensuite par git (mode à chaud).
set -eu
cd /opt/blog
git merge --ff-only api-bh
docker compose build web
docker compose up -d web
for i in $(seq 1 60); do curl -fsS http://127.0.0.1:3290/api/health >/dev/null 2>&1 && break; sleep 2; done
JETON=$(grep '^REDACTION_API_TOKEN=' /opt/blog/.env | tail -1 | cut -d= -f2-)
CODE=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: api.lefrero.com" -H "Authorization: Bearer $JETON" "http://127.0.0.1:3290/api/v1/media/isoligne/visuels?cles=verification")
echo "Rédaction : API des visuels → $CODE (200 attendu)"
cd /opt/bh
sh scripts/migrer.sh
