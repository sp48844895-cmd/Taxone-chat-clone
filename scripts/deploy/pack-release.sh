#!/usr/bin/env bash
# Build Practiq + embedded Easy Tally and pack a slim production tarball for AWS.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="${TAXONE_DEPLOY_DIR:-$HOME/taxone-deploy}"
mkdir -p "$OUT_DIR"

cd "$ROOT"
SHORT="$(git rev-parse --short HEAD)"
SUFFIX=""
if [[ -n "$(git status --porcelain)" ]]; then
  SUFFIX="-w"
fi
TAG="${SHORT}${SUFFIX}"
REL="$OUT_DIR/taxone-release-${TAG}.tgz"

echo "== npm run build (Easy Tally + Next)"
npm run build

STAGE="$(mktemp -d)"
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT

rsync -a \
  --exclude cache \
  --exclude dev \
  "$ROOT/.next/" "$STAGE/.next/"

cp -R "$ROOT/public" "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/prisma" "$ROOT/next.config.ts" "$STAGE/"

# Ship Easy Tally code only. data, Saved Invoices and Trash are this machine's
# own books: packing them would overwrite the server's with a developer copy.
rsync -a \
  --exclude node_modules \
  --exclude dist \
  --exclude '/data' \
  --exclude '/Saved Invoices' \
  --exclude '/Trash' \
  "$ROOT/easy-tally/" "$STAGE/easy-tally/"

mkdir -p "$STAGE/scripts/deploy"
cp "$ROOT/scripts/deploy/aws-remote-deploy.sh" "$ROOT/scripts/deploy/taxone-easy-tally-api.service" "$ROOT/scripts/deploy/taxone.service" \
  "$ROOT/scripts/deploy/backup-db.sh" "$ROOT/scripts/deploy/taxone-backup.service" "$ROOT/scripts/deploy/taxone-backup.timer" "$STAGE/scripts/deploy/"
mkdir -p "$STAGE/scripts"
cp "$ROOT/scripts/start-with-easy-tally.sh" "$ROOT/scripts/sync-workspaces-to-json.mjs" "$STAGE/scripts/"

tar czf "$REL" -C "$STAGE" .
MANIFEST="$OUT_DIR/last-release.env"
{
  echo "TAG=$TAG"
  echo "REL=$REL"
  if command -v sha256sum >/dev/null 2>&1; then
    echo "SHA=$(sha256sum "$REL" | cut -c1-16)"
  else
    echo "SHA=$(shasum -a 256 "$REL" | cut -c1-16)"
  fi
  echo "BUILD_ID=$(cat "$ROOT/.next/BUILD_ID")"
} | tee "$MANIFEST"