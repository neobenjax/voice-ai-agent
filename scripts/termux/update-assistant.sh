#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
PID_FILE="$BACKEND_DIR/data/assistant.pid"

WAS_RUNNING=0
if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    WAS_RUNNING=1
  fi
fi

echo "==> Pulling latest changes from Git..."
cd "$REPO_ROOT"
git pull --ff-only

echo "==> Installing dependencies & rebuilding backend..."
cd "$BACKEND_DIR"
npm install --omit=optional
npm run build

chmod +x "$SCRIPT_DIR"/*.sh

if [ "$WAS_RUNNING" -eq 1 ]; then
  echo "==> Restarting AI Assistant backend..."
  bash "$SCRIPT_DIR/stop-assistant.sh"
  bash "$SCRIPT_DIR/start-assistant.sh"
else
  echo "==> Update complete. Backend was stopped and remains stopped."
fi
