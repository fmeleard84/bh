#!/bin/sh
# Bascule BH en mode « à chaud » (voir docker-compose.chaud.yml). Une seule fois : ensuite,
# toute modification des sources est en ligne sans reconstruction.
set -eu
cd /opt/bh
docker compose -f docker-compose.yml -f docker-compose.chaud.yml up -d --no-build web worker
echo "Attente du site (première compilation)…"
for i in $(seq 1 60); do curl -fsS http://127.0.0.1:3300/api/health >/dev/null 2>&1 && break; sleep 2; done
curl -fsS http://127.0.0.1:3300/api/health && echo
docker compose -f docker-compose.yml -f docker-compose.chaud.yml logs --since 2m worker | grep -E "catalogue|prêt|rror" || true
echo "Mode à chaud actif : https://bh.vaya.rip"
