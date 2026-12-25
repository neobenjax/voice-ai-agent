#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
SHORTCUTS_DIR="$HOME/.shortcuts"

mkdir -p "$SHORTCUTS_DIR"

cat > "$SHORTCUTS_DIR/AI-Start" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
bash "$SCRIPT_DIR/start-assistant.sh"
echo ""
read -r -p "Press Enter to close..." _
EOF

cat > "$SHORTCUTS_DIR/AI-Stop" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
bash "$SCRIPT_DIR/stop-assistant.sh"
echo ""
read -r -p "Press Enter to close..." _
EOF

cat > "$SHORTCUTS_DIR/AI-Status" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
bash "$SCRIPT_DIR/status-assistant.sh" || true
echo ""
read -r -p "Press Enter to close..." _
EOF

cat > "$SHORTCUTS_DIR/AI-Dashboard" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
bash "$SCRIPT_DIR/open-dashboard.sh"
EOF

cat > "$SHORTCUTS_DIR/AI-Logs" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
LOG_FILE="$BACKEND_DIR/logs/app.log"
if [ -f "\$LOG_FILE" ]; then
  echo "=== Last 40 log entries (\$LOG_FILE) ==="
  tail -n 40 "\$LOG_FILE"
else
  echo "No log file found yet at \$LOG_FILE"
fi
echo ""
read -r -p "Press Enter to close..." _
EOF

cat > "$SHORTCUTS_DIR/AI-Update" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
bash "$SCRIPT_DIR/update-assistant.sh" --restart
echo ""
read -r -p "Press Enter to close..." _
EOF

chmod +x "$SHORTCUTS_DIR"/AI-*

echo "Installed Termux:Widget shortcuts into $SHORTCUTS_DIR:"
ls -1 "$SHORTCUTS_DIR"/AI-*

if [ "${1:-}" = "--with-boot" ]; then
  BOOT_DIR="$HOME/.termux/boot"
  mkdir -p "$BOOT_DIR"
  cat > "$BOOT_DIR/start-ai-assistant.sh" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
bash "$SCRIPT_DIR/start-assistant.sh"
EOF
  chmod +x "$BOOT_DIR/start-ai-assistant.sh"
  echo ""
  echo "Installed Termux:Boot auto-start script at $BOOT_DIR/start-ai-assistant.sh"
fi

echo ""
echo "Tip: Add the 'Termux:Widget' widget to your Android home screen for 1-tap Start/Stop/Dashboard/Logs/Update."
