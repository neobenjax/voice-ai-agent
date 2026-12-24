#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
PID_FILE="$BACKEND_DIR/data/assistant.pid"
OUT_LOG="$BACKEND_DIR/logs/termux-stdout.log"

mkdir -p "$BACKEND_DIR/data" "$BACKEND_DIR/logs"

get_env_value() {
  local key="$1"
  local fallback="$2"
  if [ -f "$BACKEND_DIR/.env" ]; then
    local val
    val="$(grep -E "^${key}=" "$BACKEND_DIR/.env" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true)"
    if [ -n "$val" ]; then
      echo "$val"
      return
    fi
  fi
  echo "$fallback"
}

PORT="$(get_env_value PORT 8080)"

if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "AI Assistant backend is already running (PID $OLD_PID) on port $PORT."
    exit 0
  fi
  rm -f "$PID_FILE"
fi

if [ ! -f "$BACKEND_DIR/dist/index.js" ]; then
  echo "Compiled backend not found; running npm run build..."
  (cd "$BACKEND_DIR" && npm run build)
fi

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
fi

cd "$BACKEND_DIR"
nohup node dist/index.js >> "$OUT_LOG" 2>&1 &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"

echo "Starting AI Assistant backend (PID $NEW_PID) on 127.0.0.1:$PORT..."

HEALTH_OK=0
for _ in 1 2 3 4 5 6 7 8; do
  if ! kill -0 "$NEW_PID" 2>/dev/null; then
    echo "ERROR: Backend exited unexpectedly. Recent output:"
    tail -n 25 "$OUT_LOG" || true
    rm -f "$PID_FILE"
    if command -v termux-wake-unlock >/dev/null 2>&1; then
      termux-wake-unlock || true
    fi
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [ "$HEALTH_OK" -eq 1 ]; then
  echo "AI Assistant is ONLINE: http://127.0.0.1:${PORT}/health"
  curl -fsS "http://127.0.0.1:${PORT}/health"
  echo ""
  if command -v termux-notification >/dev/null 2>&1; then
    termux-notification \
      --id amazfit-ai-assistant \
      --title "Amazfit AI Assistant Running" \
      --content "Listening on 127.0.0.1:${PORT} (PID ${NEW_PID})" \
      --ongoing || true
  fi
else
  echo "Started (PID $NEW_PID), but /health did not respond within 8s. Check $OUT_LOG."
fi
