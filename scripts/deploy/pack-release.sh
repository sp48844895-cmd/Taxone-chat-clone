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

rsync -a \
  --exclude node_modules \
  --exclude dist \
  "$ROOT/easy-tally/" "$STAGE/easy-tally/"

mkdir -p "$STAGE/scripts/deploy"
cp "$ROOT/scripts/deploy/aws-remote-deploy.sh" "$ROOT/scripts/deploy/taxone-easy-tally-api.service" "$ROOT/scripts/deploy/taxone.service" "$STAGE/scripts/deploy/"
mkdir -p "$STAGE/scripts"
cp "$ROOT/scripts/start-with-easy-tally.sh" "$ROOT/scripts/sync-workspaces-to-json.mjs" "$STAGE/scripts/"

tar czf "$REL" -C "$STAGE" .
MANIFEST="$OUT_DIR/last-release.env"
{
  echo "TAG=$TAG"
  echo "REL=$REL"
  echo "SHA=$(sha256sum "$REL" | cut -c1-16)"
  echo "BUILD_ID=$(cat "$ROOT/.next/BUILD_ID")"
} | tee "$MANIFEST"