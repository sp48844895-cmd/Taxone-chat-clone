#!/usr/bin/env bash
# Pack, upload, and apply release on test.metalink.vision EC2.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PEM="${TAXONE_SSH_KEY:-$HOME/.ssh/metalink-vision-crm.pem}"
HOST="${TAXONE_SSH_HOST:-ec2-user@16.60.173.45}"

if [[ ! -f "$PEM" ]]; then
  echo "SSH key not found: $PEM" >&2
  exit 1
fi

OUT_DIR="${TAXONE_DEPLOY_DIR:-$HOME/taxone-deploy}"
"$ROOT/scripts/deploy/pack-release.sh"
# shellcheck disable=SC1091
source "$OUT_DIR/last-release.env"
if [[ -z "${TAG:-}" || -z "${REL:-}" || ! -f "$REL" ]]; then
  echo "pack-release failed (TAG=${TAG:-} REL=${REL:-})" >&2
  exit 1
fi

REMOTE_REL="/tmp/taxone-release-${TAG}.tgz"
echo "== upload $REL"
scp -i "$PEM" -o ConnectTimeout=30 "$REL" "$HOST:$REMOTE_REL"
scp -i "$PEM" -o ConnectTimeout=30 "$ROOT/scripts/deploy/aws-remote-deploy.sh" "$HOST:/tmp/aws-remote-deploy.sh"

echo "== remote deploy RELEASE_TAG=$TAG"
ssh -i "$PEM" -o ConnectTimeout=30 "$HOST" "chmod +x /tmp/aws-remote-deploy.sh && RELEASE_TAG=$TAG bash /tmp/aws-remote-deploy.sh"

echo "== public health"
curl -sS "https://test.metalink.vision/api/health"; echo
curl -sS -o /dev/null -w "gst-billing=%{http_code}\n" "https://test.metalink.vision/gst-billing"
curl -sS -o /dev/null -w "easy-tally=%{http_code}\n" "https://test.metalink.vision/easy-tally/index.html"