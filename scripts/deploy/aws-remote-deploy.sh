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
LOCK_BEFORE=$(sha256sum "$APP/package-lock.json" 2>/dev/null | cut -c1-64 || true)
rm -rf .next
# Never let a release overwrite the server's own Easy Tally books.
rsync -a \
  --exclude '/easy-tally/data' \
  --exclude '/easy-tally/Saved Invoices' \
  --exclude '/easy-tally/Trash' \
  "$STAGE/" "$APP/"
LOCK_AFTER=$(sha256sum "$APP/package-lock.json" | cut -c1-64)
if [[ "$LOCK_BEFORE" != "$LOCK_AFTER" || ! -d "$APP/node_modules" ]]; then
  echo "== dependencies changed: npm ci"
  npm ci --omit=dev
fi
if [[ -f "$APP/easy-tally/package.json" ]]; then
  echo "== easy-tally API deps"
  (cd "$APP/easy-tally" && npm ci --omit=dev)
fi
if ! grep -q '^EASY_TALLY_API_URL=' "$APP/.env" 2>/dev/null; then
  echo 'EASY_TALLY_API_URL="http://127.0.0.1:47371"' | sudo tee -a "$APP/.env" >/dev/null
fi
if ! grep -q '^ET_PUBLIC_ORIGIN=' "$APP/.env" 2>/dev/null; then
  origin=$(grep '^APP_URL=' "$APP/.env" 2>/dev/null | cut -d= -f2- | tr -d '"' | tr -d "'")
  if [[ -n "$origin" ]]; then
    echo "ET_PUBLIC_ORIGIN=$origin" | sudo tee -a "$APP/.env" >/dev/null
  fi
fi
if [[ -f "$APP/scripts/deploy/taxone.service" ]]; then
  echo "== systemd taxone (Next + Easy Tally API)"
  sudo cp "$APP/scripts/deploy/taxone.service" /etc/systemd/system/taxone.service
  sudo systemctl daemon-reload
fi
rm -rf .next/server/route-cache
mkdir -p .next/node_modules/@prisma
ln -sf ../../../node_modules/@prisma/client .next/node_modules/@prisma/client-2c3a283f134fdcb6
npx prisma generate
npx prisma migrate deploy
if [[ -d "$APP/public/easy-tally" ]]; then
  echo "== easy-tally static present"
else
  echo "WARN: public/easy-tally missing — run npm run easy-tally:build before packaging"
fi
if systemctl list-unit-files taxone-easy-tally-api.service >/dev/null 2>&1; then
  sudo systemctl restart taxone-easy-tally-api || true
  sleep 2
  systemctl is-active taxone-easy-tally-api || true
fi
sudo systemctl restart taxone
sleep 8
systemctl is-active taxone
curl -s http://127.0.0.1:4317/api/health; echo
echo "BUILD_ID $(cat .next/BUILD_ID)"
rm -rf "$STAGE"
echo "BACKUP_TS $TS"
echo DONE