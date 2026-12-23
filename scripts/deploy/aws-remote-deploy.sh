#!/bin/bash
# Runs on the EC2 host. Environment:
#   RELEASE_TAG   e.g. a31985a-w (file /tmp/taxone-release-$RELEASE_TAG.tgz must exist)
set -euo pipefail
export PATH=/opt/node22/bin:$PATH
: "${RELEASE_TAG:?set RELEASE_TAG}"
APP=/var/www/taxone
REL="/tmp/taxone-release-${RELEASE_TAG}.tgz"
STAGE="/home/ec2-user/taxone-staging"
TS=$(date -u +%Y%m%d-%H%M%S)

echo "== sha"; sha256sum "$REL" | cut -c1-16
echo "== backup code"
sudo tar czf "/home/ec2-user/taxone-backups/code-$TS.tgz" -C /var/www \
  --exclude=taxone/node_modules --exclude=taxone/.next/cache taxone
echo "== backup db"
sudo docker exec taxone-postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' \
  | gzip > "/home/ec2-user/taxone-backups/db-$TS.sql.gz"

rm -rf "$STAGE" && mkdir -p "$STAGE"
tar xzf "$REL" -C "$STAGE"
cd "$APP"
rm -rf .next
rsync -a "$STAGE/" "$APP/"
rm -rf .next/server/route-cache
mkdir -p .next/node_modules/@prisma
ln -sf ../../../node_modules/@prisma/client .next/node_modules/@prisma/client-2c3a283f134fdcb6
npx prisma generate
npx prisma migrate deploy
sudo systemctl restart taxone
sleep 8
systemctl is-active taxone
curl -s http://127.0.0.1:4317/api/health; echo
echo "BUILD_ID $(cat .next/BUILD_ID)"
rm -rf "$STAGE"
echo "BACKUP_TS $TS"
echo DONE