#!/bin/bash
# Nightly database backup. Runs on the app host from taxone-backup.timer.
#
# Writes a compressed dump locally, then copies it off the host when
# BACKUP_S3_URI is set (for example s3://my-bucket/taxone). A backup that only
# exists on the same disk as the database is lost with that disk, so the job
# exits non-zero when no off-host target is configured.
#
# Settings are read from /etc/taxone-backup.env when present:
#   BACKUP_S3_URI=s3://bucket/prefix   off-host target (needs the aws CLI and an instance role)
#   BACKUP_KEEP_DAYS=14                local copies kept
set -euo pipefail
[[ -f /etc/taxone-backup.env ]] && . /etc/taxone-backup.env
DIR="${BACKUP_DIR:-/home/ec2-user/taxone-backups/nightly}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
CONTAINER="${BACKUP_PG_CONTAINER:-taxone-postgres}"
ET_DATA="${BACKUP_ET_DATA:-/var/www/taxone/easy-tally/data}"
TS=$(date -u +%Y%m%d-%H%M%S)
mkdir -p "$DIR"

DB="$DIR/db-$TS.sql.gz"
docker exec "$CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$DB.part"
# An empty or truncated dump must not be mistaken for a backup.
gzip -t "$DB.part"
[[ $(stat -c %s "$DB.part") -gt 1024 ]] || { echo "dump too small" >&2; exit 1; }
mv "$DB.part" "$DB"
FILES=("$DB")

if [[ -d "$ET_DATA" ]]; then
  ET="$DIR/easy-tally-$TS.tgz"
  tar czf "$ET" -C "$(dirname "$ET_DATA")" "$(basename "$ET_DATA")"
  FILES+=("$ET")
fi

find "$DIR" -type f -mtime +"$KEEP" -delete

if [[ -z "${BACKUP_S3_URI:-}" ]]; then
  echo "Local backup written, but BACKUP_S3_URI is not set: nothing was copied off this host." >&2
  exit 2
fi
for f in "${FILES[@]}"; do
  aws s3 cp --only-show-errors "$f" "${BACKUP_S3_URI%/}/$(basename "$f")"
done
echo "backup ok $TS"
