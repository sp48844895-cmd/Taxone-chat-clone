#!/usr/bin/env bash
# Single production entry: Easy Tally JSON API + Next.js (one systemd unit / one npm start).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ET="$ROOT/easy-tally"
ET_PID=""

cleanup() {
  if [[ -n "$ET_PID" ]] && kill -0 "$ET_PID" 2>/dev/null; then
    kill "$ET_PID" 2>/dev/null || true
    wait "$ET_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if [[ ! -f "$ET/server.js" ]]; then
  echo "easy-tally/server.js missing — run npm run easy-tally:sync" >&2
  exit 1
fi

if [[ ! -d "$ROOT/public/easy-tally" ]]; then
  echo "public/easy-tally missing — run npm run easy-tally:build" >&2
  exit 1
fi

export ET_DATA_DIR="${ET_DATA_DIR:-$ET/data}"
mkdir -p "$ET_DATA_DIR"

if [[ ! -d "$ET/node_modules" ]]; then
  echo "Installing Easy Tally API dependencies…" >&2
  (cd "$ET" && npm ci --omit=dev)
fi

(
  cd "$ET"
  exec node server.js
) &
ET_PID=$!

# Wait until Express is accepting connections (port file or default).
PORT_FILE="$ET_DATA_DIR/port.txt"
DEADLINE=$((SECONDS + 45))
while (( SECONDS < DEADLINE )); do
  ET_PORT=47371
  if [[ -f "$PORT_FILE" ]]; then
    ET_PORT="$(tr -d '[:space:]' < "$PORT_FILE")"
  fi
  if curl -sf "http://127.0.0.1:${ET_PORT}/api/bills" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$ET_PID" 2>/dev/null; then
    echo "Easy Tally API exited during startup" >&2
    wait "$ET_PID" || true
    exit 1
  fi
  sleep 0.5
done

export EASY_TALLY_API_URL="http://127.0.0.1:${ET_PORT:-47371}"

cd "$ROOT"
NEXT_PORT="${PORT:-4317}"
NEXT_BIND="${TAXONE_BIND:-127.0.0.1}"
NODE_BIN="${NODE_BIN:-/opt/node22/bin/node}"
exec "$NODE_BIN" node_modules/next/dist/bin/next start --hostname "$NEXT_BIND" --port "$NEXT_PORT"