#!/usr/bin/env bash
set -euo pipefail

# Optional 1-command installer for 100% offline, $0.00 local Speech-to-Text (whisper.cpp) on Termux ARM64.
# Once installed, the backend auto-detects whisper-cli + ggml-tiny.bin when STT_PROVIDER=auto.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
WHISPER_DIR="$HOME/whisper.cpp"
MODEL_NAME="${1:-tiny}"
MODEL_FILE="$WHISPER_DIR/models/ggml-${MODEL_NAME}.bin"
BIN_FILE="$WHISPER_DIR/build/bin/whisper-cli"

echo "==> Installing optional local whisper.cpp STT (model: ${MODEL_NAME}) for Termux ARM64..."
if command -v pkg >/dev/null 2>&1; then
  pkg update -y
  pkg install -y git cmake clang make curl
fi

if [ ! -d "$WHISPER_DIR" ]; then
  git clone --depth 1 https://github.com/ggerganov/whisper.cpp.git "$WHISPER_DIR"
else
  (cd "$WHISPER_DIR" && git pull --ff-only || true)
fi

cd "$WHISPER_DIR"
cmake -S . -B build -DGGML_NO_OPENMP=ON
cmake --build build -j"$(nproc 2>/dev/null || echo 2)" --target whisper-cli

if [ ! -f "$MODEL_FILE" ]; then
  echo "==> Downloading multilingual Whisper GGML model (${MODEL_NAME})..."
  bash ./models/download-ggml-model.sh "$MODEL_NAME"
fi

if [ -f "$BACKEND_DIR/.env" ]; then
  node -e '
    const fs = require("fs");
    const [envPath, binPath, modelPath] = process.argv.slice(1);
    let text = fs.readFileSync(envPath, "utf8");
    const setKey = (k, v) => {
      if (new RegExp(`^${k}=`, "m").test(text)) {
        text = text.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`);
      } else {
        text += `${text.endsWith("\n") ? "" : "\n"}${k}=${v}\n`;
      }
    };
    setKey("STT_PROVIDER", "auto");
    setKey("WHISPER_CLI_PATH", binPath);
    setKey("WHISPER_MODEL_PATH", modelPath);
    fs.writeFileSync(envPath, text, "utf8");
  ' "$BACKEND_DIR/.env" "$BIN_FILE" "$MODEL_FILE"
fi

echo "==> Local whisper.cpp STT ready!"
echo "    Binary: $BIN_FILE"
echo "    Model:  $MODEL_FILE"
echo "    Restart the backend (AI-Start / AI-Update) and check /health for \"sttProvider\":\"whisper_cli\"."
