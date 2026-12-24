#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"

echo "==> Setting up Amazfit AI Voice Assistant for Android Termux (non-root)"
echo "    Repo: $REPO_ROOT"

if command -v pkg >/dev/null 2>&1; then
  echo "==> Installing required Termux packages (nodejs, ffmpeg, git, curl)..."
  pkg update -y
  pkg install -y nodejs ffmpeg git curl
else
  echo "Warning: 'pkg' not found (not running inside Termux?). Skipping package install."
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
echo "==> Detected Node.js $(node -v) and $(ffmpeg -version | head -n 1)"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "ERROR: Node.js 22+ is required for built-in node:sqlite. Found $(node -v)."
  echo "       Run 'pkg upgrade nodejs' in Termux and try again."
  exit 1
fi

echo "==> Installing backend dependencies (skipping optional ffmpeg-static on Android)..."
cd "$BACKEND_DIR"
npm install --omit=optional

echo "==> Building TypeScript backend..."
npm run build

mkdir -p "$BACKEND_DIR/data" "$BACKEND_DIR/logs"

if [ ! -f "$BACKEND_DIR/.env" ]; then
  echo "==> Creating backend/.env from .env.example with Termux loopback defaults..."
  cp "$BACKEND_DIR/.env.example" "$BACKEND_DIR/.env"
  RANDOM_TOKEN="$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"
  node -e '
    const fs = require("fs");
    const envPath = process.argv[1];
    const token = process.argv[2];
    let text = fs.readFileSync(envPath, "utf8");
    text = text.replace(/^HOST=.*$/m, "HOST=127.0.0.1");
    text = text.replace(/^NODE_ENV=.*$/m, "NODE_ENV=production");
    text = text.replace(/^APP_AUTH_TOKEN=.*$/m, `APP_AUTH_TOKEN=${token}`);
    text = text.replace(/^PUBLIC_BASE_URL=.*$/m, "PUBLIC_BASE_URL=http://127.0.0.1:8080");
    text = text.replace(/^GOOGLE_REDIRECT_URI=.*$/m, "GOOGLE_REDIRECT_URI=http://localhost:8080/auth/google/callback");
    fs.writeFileSync(envPath, text, "utf8");
  ' "$BACKEND_DIR/.env" "$RANDOM_TOKEN"
  echo ""
  echo "    Generated APP_AUTH_TOKEN: $RANDOM_TOKEN"
  echo "    (Copy this into the Zepp App Settings -> APP_AUTH_TOKEN)"
else
  echo "==> Existing backend/.env detected; keeping your configuration."
fi

chmod +x "$SCRIPT_DIR"/*.sh

echo ""
echo "==> Setup complete!"
echo "Next steps:"
echo "  1. Edit backend/.env and fill in GEMINI_API_KEY, GOOGLE_CLIENT_ID, and GOOGLE_CLIENT_SECRET:"
echo "       nano \"$BACKEND_DIR/.env\""
echo "  2. Start the backend:"
echo "       bash \"$SCRIPT_DIR/start-assistant.sh\""
echo "  3. Authorize Google Workspace in your phone browser:"
echo "       bash \"$SCRIPT_DIR/open-dashboard.sh\" --auth"
echo "  4. (Optional) Install Termux:Widget home-screen shortcuts:"
echo "       bash \"$SCRIPT_DIR/install-shortcuts.sh\""
