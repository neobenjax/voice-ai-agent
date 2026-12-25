#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
ENV_FILE="$BACKEND_DIR/.env"

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: $ENV_FILE not found. Run setup-termux.sh first."
  exit 1
fi

get_env_value() {
  local key="$1"
  local fallback="$2"
  local val
  val="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true)"
  if [ -n "$val" ]; then
    echo "$val"
  else
    echo "$fallback"
  fi
}

PORT="$(get_env_value PORT 8080)"
TOKEN="$(get_env_value APP_AUTH_TOKEN "")"

if ! curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  echo "AI Assistant backend is not running on port $PORT."
  echo "Start it first with: bash \"$SCRIPT_DIR/start-assistant.sh\""
  exit 1
fi

if [ "${1:-}" = "--auth" ]; then
  URL="http://localhost:${PORT}/auth/google"
else
  URL="http://127.0.0.1:${PORT}/dashboard?token=${TOKEN}"
fi

echo "Opening: $URL"
if command -v termux-open-url >/dev/null 2>&1; then
  termux-open-url "$URL"
else
  echo "termux-open-url not found; open this URL manually in your mobile browser:"
  echo "  $URL"
fi
