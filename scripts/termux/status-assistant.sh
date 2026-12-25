#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
PID_FILE="$BACKEND_DIR/data/assistant.pid"

PORT="8080"
if [ -f "$BACKEND_DIR/.env" ]; then
  ENV_PORT="$(grep -E '^PORT=' "$BACKEND_DIR/.env" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true)"
  if [ -n "$ENV_PORT" ]; then
    PORT="$ENV_PORT"
  fi
fi

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    echo "Status: RUNNING (PID $PID)"
    echo "Health:"
    curl -fsS "http://127.0.0.1:${PORT}/health" || echo "  (Health endpoint unreachable)"
    echo ""
    exit 0
  fi
fi

echo "Status: STOPPED"
exit 1
