# Project Context — Personal AI Voice Assistant for Amazfit Balance

## 1. Hardware & Platform Target
- **Device:** Amazfit Balance (480×480 circular AMOLED, microphone + speaker)
- **OS & Firmware:** Zepp OS 4.0, SW `3.28.90.1`, **API Level `3.6`** (`deviceSource`: `8519936` / `8519937` / `8519939`)
- **Simulator Image:** `Balance v2.0.0 (OS 4.0, API Level 3.6)` (NOT Balance 2 / OS 5.0)
- **UI Design Source:** Google Stitch project **`Smartwatch Voice Assistant Journey`** (`3139330864665631871`) — *Aether Watch AI* 6-step circular bezel ring journey.

## 2. Architecture Overview
```
[Amazfit Balance Watch App (Zepp OS / QuickJS)]
   └─ ZML BLE messaging (chunked Base64 audio) ──► [Zepp Phone App Side Service (app-side/index.js)]
                                                        └─ HTTP JSON / Multipart ──► [Node.js + TS Backend (port 8080)]
                                                                                         ├─ FFmpeg (opus_demo ↔ WAV / MP3)
                                                                                         ├─ Gemini 3.5 Flash-Lite + TTS
                                                                                         ├─ HITL Approval Engine + SQLite
                                                                                         ├─ Google Workspace OAuth 2.0
                                                                                         └─ /dashboard (Usage, Cost, Audio Logs)
```

## 3. Hard-Won Lessons (DO NOT REPEAT THESE MISTAKES)

### A. Amazfit Balance `@zos/media` Crash Prevention
Full details in [docs/zepp-os-balance-audio-notes.md](docs/zepp-os-balance-audio-notes.md). All watch pages MUST use the shared controller [watch-app/utils/media.js](watch-app/utils/media.js) instead of importing `@zos/media` directly:
1. **NEVER call `stop()`, `release()`, `setSource()`, or `prepare()` synchronously inside `PREPARE` or `COMPLETE` callbacks.** Always defer with `setTimeout(..., 0)`. Calling them inside a callback crashes the native media thread and reboots the watch — even when `PREPARE` returns `false`.
2. **NEVER double-release (`stop()` + `release()` twice) on `EXIT`, `NEW`, or `onDestroy()`.** Track `playerNeedsRelease` and only stop/release when `isPlaying && playerNeedsRelease`. Double-releasing causes an immediate reboot when exiting the app.
3. **Keep ONE singleton `Player` and ONE singleton `Recorder` in `getApp().globalData`.** Register `PREPARE`/`COMPLETE` listeners once, swap page callbacks via `detachPlayerCallbacks()`, and do NOT destroy `Player` when starting `Recorder` (a second `create(id.PLAYER)` after `RECORDER` returns `null` on Balance).
4. **Supported playback formats:** `id.PLAYER` supports **MP3** and **watch-recorded OPUS** only. Raw WAV (`pcm_s16le`) fails `PREPARE` (`false`).

### B. Zepp OS Watch App Quirks
- **Mic Permission:** Requires `"device:os.mic"` in `watch-app/app.json` + runtime `queryPermission` / `requestPermission`.
- **Recorder File Handling:** Always `rmSync` the target `.opus` file before `recorder.start()` (otherwise Zepp OS appends to the previous recording). Wait ~250ms after `recorder.stop()` before reading the file.
- **Zepp OPUS Format:** `codec.OPUS` writes raw `opus_demo` length-prefixed packets (`[uint32BE len][uint32BE finalRange][payload]`, TOC `0x48` = 16 kHz SILK wideband mono) and may leave trailing truncated bytes on `stop()`. `backend/src/audio/zeppOpusToOgg.ts` wraps this cleanly into standard Ogg/Opus before FFmpeg decodes to 16 kHz WAV for Gemini.
- **BLE Audio Transport:** `@zos/ble/TransferFile` was unreliable in both directions on Balance. Both voice upload (`SEND_VOICE_TURN`) and TTS download (`ASSISTANT_REPLY` with `audioBase64`) use chunked Base64 over ZML messaging + `@zos/fs` `readFileSync`/`writeFileSync`.
- **Exiting the App:** Use `home()` from `@zos/router` (NOT `exit()` from `@zos/app`).
- **QuickJS Memory:** Encode/decode Base64 in chunks (`watch-app/utils/codec.js`) to avoid QuickJS OOM on audio buffers.

### C. Backend & Gemini 3.5 Quirks
- **Deprecated Models:** `gemini-2.5-flash` is deprecated; use `gemini-3.5-flash-lite` for chat/tool-calling and `gemini-3.8-flash-lite-tts` for speech synthesis (configured in `backend/.env`).
- **`thought_signature` Preservation:** Gemini 3.5 rejects multi-turn function calls (`400 Function call is missing a thought_signature`) unless you push the exact `response.candidates[0].content` object back into conversation history.
- **Calendar Timezones:** Always pass the user's explicit numeric UTC offset (e.g., `-05:00`) in the system prompt and normalize ISO timestamps with `normalizeLocalIso()` + `timeZone` in `backend/src/tools/googleWorkspace.ts`.
- **Logger Redaction:** Keep `SENSITIVE_KEYS` in `backend/src/observability/logger.ts` narrow so `prompt_tokens` / `output_tokens` are not redacted.
- **SQLite:** Uses Node 22 built-in `node:sqlite` (`DatabaseSync`) — zero native C++ build dependencies on Windows or Android Termux.
- **Android Termux (Non-Root Local Hosting):** `ffmpeg-static` is an `optionalDependency`; `resolveFfmpegPath()` prefers `FFMPEG_PATH` and native system `ffmpeg` (`pkg install ffmpeg`) on Android/Linux. Set `HOST=127.0.0.1` so the backend is only reachable by the phone's Zepp Side Service (`http://127.0.0.1:8080`) and local browser.

## 4. Development Commands
- **Backend (PC):** `cd backend && npm run dev` (port `8080`, dashboard at `http://localhost:8080/dashboard`)
- **Backend (Android Termux):** `bash scripts/termux/setup-termux.sh`, `start-assistant.sh`, `stop-assistant.sh`, `update-assistant.sh`, `install-shortcuts.sh` (see [docs/android-termux-setup.md](docs/android-termux-setup.md))
- **Backend Verification:** `cd backend && npm run build && npm test`
- **Watch Build & Sideload:** `cd watch-app && zeus build` / `zeus preview`
- **Google OAuth Setup:** See [docs/google-oauth-setup.md](docs/google-oauth-setup.md)
- **Future Cloud Roadmap:** See [docs/future-mvp-roadmap.md](docs/future-mvp-roadmap.md) (Google Cloud Run + GCS FUSE)
