#!/bin/sh
# Applique les migrations en attente à la base BH, après une sauvegarde. Sans reconstruction ni
# redémarrage : en mode à chaud, le code arrive ensuite par les sources (git).
set -eu
cd /opt/bh
D=/opt/backups/bh; mkdir -p "$D"
F="$D/bh-avant-migration-$(date +%F-%H%M).dump"
docker compose exec -T db pg_dump -U bh -d bh -Fc > "$F"
echo "Sauvegarde : $F ($(du -h "$F" | cut -f1))"
set -a; . ./.env; set +a
DATABASE_URL="postgres://bh:$POSTGRES_PASSWORD@127.0.0.1:5490/bh" npx tsx scripts/migrate.ts
