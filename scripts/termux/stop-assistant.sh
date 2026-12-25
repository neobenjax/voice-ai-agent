#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
PID_FILE="$BACKEND_DIR/data/assistant.pid"

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    echo "Stopping AI Assistant backend (PID $PID)..."
    kill -TERM "$PID" 2>/dev/null || true
    for _ in 1 2 3 4 5; do
      if ! kill -0 "$PID" 2>/dev/null; then
        break
      fi
      sleep 1
    done
    if kill -0 "$PID" 2>/dev/null; then
      echo "Process still alive; sending SIGKILL..."
      kill -KILL "$PID" 2>/dev/null || true
    fi
    echo "Backend stopped."
  else
    echo "No active backend process found for PID file."
  fi
  rm -f "$PID_FILE"
else
  echo "No PID file found; checking for any running backend process..."
fi

if command -v pgrep >/dev/null 2>&1 && pgrep -f "node dist/index.js" >/dev/null 2>&1; then
  echo "Stopping stray AI Assistant backend process..."
  pkill -TERM -f "node dist/index.js" 2>/dev/null || true
  sleep 1
  if pgrep -f "node dist/index.js" >/dev/null 2>&1; then
    pkill -KILL -f "node dist/index.js" 2>/dev/null || true
  fi
  echo "Stray backend process stopped."
fi

if command -v termux-wake-unlock >/dev/null 2>&1; then
  termux-wake-unlock || true
  echo "Released Termux wake-lock (battery saver restored)."
fi

if command -v termux-notification-remove >/dev/null 2>&1; then
  termux-notification-remove amazfit-ai-assistant || true
fi
