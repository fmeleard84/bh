#!/bin/sh
# Mise en production des directions marketing (lots L0 à L5).
# 1. sauvegarde de la base ; 2. mot de passe du rôle bh_agent dans .env s'il manque ;
# 3. migrations 0014 à 0016 (additives : schéma mkt, rien de modifié dans hub) ;
# 4. reconstruction et redémarrage de web et worker ; 5. contrôle de santé.
# Retour arrière : docker compose up -d avec l'image précédente ne suffit pas pour la base ;
# restaurer la sauvegarde de l'étape 1 (pg_restore) si nécessaire.
set -eu
cd /opt/bh

echo "1/5 Sauvegarde de la base"
D=/opt/backups/bh; mkdir -p "$D"
F="$D/bh-avant-mkt-$(date +%F-%H%M).dump"
docker compose exec -T db pg_dump -U bh -d bh -Fc > "$F"
echo "    $F ($(du -h "$F" | cut -f1))"

echo "2/5 Mot de passe du rôle bh_agent"
if grep -q '^AGENT_DB_PASSWORD=' .env; then echo "    déjà présent"; else
  echo "AGENT_DB_PASSWORD=$(openssl rand -hex 24)" >> .env; echo "    ajouté à .env"; fi

echo "3/5 Migrations"
set -a; . ./.env; set +a
DATABASE_URL="postgres://bh:$POSTGRES_PASSWORD@127.0.0.1:5490/bh" npx tsx scripts/migrate.ts

echo "4/5 Reconstruction de web et worker"
docker compose build web worker
docker compose up -d web worker

echo "5/5 Contrôle de santé"
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3300/api/health >/dev/null 2>&1; then break; fi; sleep 2
done
curl -fsS http://127.0.0.1:3300/api/health && echo
docker compose logs --since 2m worker | grep -E "catalogue|worker BH prêt|non synchronisé" || true
echo "Terminé : https://bh.vaya.rip"
