#!/bin/sh
# Accès en lecture seule de BH à la mesure d'audience (Umami) : un lien de partage par site.
# Un lien ne donne que les statistiques de son site ; l'interface d'Umami n'écoute que sur le
# réseau interne du serveur. Rejouable : un lien existant est conservé.
set -eu
docker exec umami-db pg_dump -U umami -d umami -Fc > "/opt/backups/umami-avant-partages-$(date +%F-%H%M).dump"
docker exec umami-db psql -U umami -d umami -qtA -c "update website set share_id = substr(replace(gen_random_uuid()::text, '-', ''), 1, 16), updated_at = now() where deleted_at is null and share_id is null"
PARTAGES=$(docker exec umami-db psql -U umami -d umami -qtA -c "select string_agg(domain || '=' || share_id, ',' order by domain) from website where deleted_at is null and share_id is not null")
F=/opt/bh/.env
grep -v '^UMAMI_PARTAGES=' "$F" | grep -v '^UMAMI_URL=' > "$F.tmp"
printf 'UMAMI_URL=http://umami:3000\nUMAMI_PARTAGES=%s\n' "$PARTAGES" >> "$F.tmp"
chmod --reference="$F" "$F.tmp" && mv "$F.tmp" "$F"
echo "Liens de lecture Umami : $(echo "$PARTAGES" | tr ',' '\n' | wc -l) sites, écrits dans /opt/bh/.env"
