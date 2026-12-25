#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
PID_FILE="$BACKEND_DIR/data/assistant.pid"
FORCE_RESTART=0

if [ "${1:-}" = "--restart" ]; then
  FORCE_RESTART=1
fi

PORT="8080"
if [ -f "$BACKEND_DIR/.env" ]; then
  ENV_PORT="$(grep -E '^PORT=' "$BACKEND_DIR/.env" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true)"
  if [ -n "$ENV_PORT" ]; then
    PORT="$ENV_PORT"
  fi
fi

WAS_RUNNING=0
if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    WAS_RUNNING=1
  fi
fi
if [ "$WAS_RUNNING" -eq 0 ] && curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  WAS_RUNNING=1
fi

echo "==> Pulling latest changes from Git..."
cd "$REPO_ROOT"
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"
git fetch origin
if [ "$CURRENT_BRANCH" = "main" ]; then
  git pull --ff-only origin main
else
  git pull --ff-only
fi

if command -v pkg >/dev/null 2>&1 && ! command -v ffmpeg >/dev/null 2>&1; then
  echo "==> Installing missing system ffmpeg via Termux pkg..."
  pkg install -y ffmpeg
fi

echo "==> Installing dependencies (pure-JS, skipping optional native binaries) & rebuilding backend..."
cd "$BACKEND_DIR"
npm install --omit=optional
npm run build

# Non-destructively append any newly introduced optional env defaults if absent
if [ -f "$BACKEND_DIR/.env" ]; then
  node -e '
    const fs = require("fs");
    const envPath = process.argv[1];
    let text = fs.readFileSync(envPath, "utf8");
    const defaults = [
      ["TTS_PROVIDER", "auto"],
      ["STT_PROVIDER", "auto"],
      ["TRANSLATE_DEFAULT_FRENCH", "fr-CA"],
      ["TRANSLATE_DEFAULT_SPANISH", "es-MX"],
      ["TRANSLATE_DEFAULT_ENGLISH", "en-CA"],
      ["TRANSLATE_CACHE_TTL_SEC", "2592000"],
      ["TRANSLATE_FREE_API_ENABLED", "true"],
    ];
    const added = [];
    for (const [k, v] of defaults) {
      if (!new RegExp(`^${k}=`, "m").test(text)) {
        text += `${text.endsWith("\n") ? "" : "\n"}${k}=${v}\n`;
        added.push(`${k}=${v}`);
      }
    }
    if (added.length > 0) {
      fs.writeFileSync(envPath, text, "utf8");
      console.log("==> Added new default env settings to backend/.env:", added.join(", "));
    }
  ' "$BACKEND_DIR/.env"
fi

chmod +x "$SCRIPT_DIR"/*.sh

# Keep Termux:Widget home-screen shortcuts automatically in sync
if [ -d "$HOME/.shortcuts" ]; then
  echo "==> Refreshing Termux:Widget shortcuts..."
  bash "$SCRIPT_DIR/install-shortcuts.sh" >/dev/null 2>&1 || true
fi

if [ "$WAS_RUNNING" -eq 1 ] || [ "$FORCE_RESTART" -eq 1 ]; then
  echo "==> Restarting AI Assistant backend..."
  bash "$SCRIPT_DIR/stop-assistant.sh"
  bash "$SCRIPT_DIR/start-assistant.sh"
else
  echo "==> Update complete. Backend was stopped and remains stopped."
fi
