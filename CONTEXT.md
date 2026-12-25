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
                                                                                         ├─ FFmpeg (opus_demo ↔ WAV / MP3 + bilingual segment stitching, 15s timeout)
                                                                                         ├─ Gemini 3.5 Flash-Lite + Cost-First Multilingual TTS (Edge Neural $0 -> Gemini TTS fallback)
                                                                                         ├─ UnifiedToolRouter + SQLite Response/Tool Cache
                                                                                         ├─ HITL Approval Engine (strict token Voice HITL)
                                                                                         ├─ Google Workspace (Calendar, Gmail, Drive, Docs, Sheets, Slides)
                                                                                         ├─ Drive-Backed Central Hub Tracker + Web Search + Unit Converter + Smart Translate
                                                                                         ├─ McpToolManager (@modelcontextprotocol/sdk, HTTP/SSE/opt-in stdio)
                                                                                         └─ /dashboard (Usage, Cost, Cache Hits, Audio Logs)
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

### C. Backend, MCP & Gemini 3.5 Quirks
- **Deprecated Models:** `gemini-2.5-flash` is deprecated; use `gemini-3.5-flash-lite` for chat/tool-calling and `gemini-3.8-flash-lite-tts` as budget-gated TTS fallback (configured in `backend/.env`).
- **Cost-First Multilingual TTS, Voice STT Fast-Path & Smart Translation:** `AudioPipeline` defaults to `TTS_PROVIDER=auto` — using pure-JS `msedge-tts` (`$0.00`, native neural voices for `fr-CA` Quebec French, `fr-FR`, `es-MX` Mexican Spanish, `en-CA`, `zh-CN`, `ja-JP`, `ar-SA`, with single-pass FFmpeg bilingual segment stitching into the exact Balance-safe `44.1kHz mono 48k CBR MP3, -write_xing 0, 200ms pad` format) and falling back to budget-gated Gemini TTS only on error. `SttService` (`STT_PROVIDER=auto`, `backend/src/audio/sttProvider.ts`) pre-transcribes watch voice turns via local offline `whisper-cli` (`$0.00`, optional `scripts/termux/setup-whisper-stt.sh`) or schema-free lean Gemini Flash-Lite STT (~150 tokens vs ~4,254) so voice turns hit `$0.00` fast-paths (`smart_translate`, `convert_units`, `query_cache`) while preserving raw `.wav` audio for pronunciation coaching. `smart_translate` (`backend/src/tools/smartTranslate.ts`) enforces Local Phrasebook + 30-day SQLite cache → Free keyless MyMemory HTTP → Budget-gated lean Gemini, and short-circuits Turn 2 on voice turns.
- **`thought_signature` Preservation:** Gemini 3.5 rejects multi-turn function calls (`400 Function call is missing a thought_signature`) unless you push the exact `response.candidates[0].content` object back into conversation history.
- **Calendar Timezones (Termux & Cloud Run):** Always compute the numeric UTC offset from `USER_TIMEZONE` via `getTimeZoneOffsetIso()` / `normalizeIsoWithTimezone()` in `backend/src/utils/timeAndText.ts` (never rely on host `Date.getTimezoneOffset()` which breaks on UTC Cloud Run containers).
- **Deterministic Math & Caching:** Measurement conversions (`backend/src/tools/unitConverter.ts`) run deterministically at \$0 cost and never invoke `web_search`. Repeated session-scoped read queries and cacheable tool results are cached in SQLite `response_cache` and automatically invalidated on writes.
- **Voice HITL Fail-Closed Parsing:** Always use exact-token matching (`parseVoiceHitlIntent` in `geminiAgent.ts`) — never `.includes('CONFIRM')`, which can execute on negated replies like `"DO NOT CONFIRM — CANCEL"`.
- **MCP on Termux (Non-Root ARM64):** `@modelcontextprotocol/sdk` is pure JS/TS (zero native addons). Prefer remote `streamable-http` / `sse` MCP servers on Android; cap local `stdio` servers (`MCP_MAX_STDIO_SERVERS=2` default on Android), use `buildSafeStdioEnv()` so backend secrets never leak to child processes while preserving Termux `PREFIX`/`TMPDIR`, and never install `@google/adk-devtools` on Termux (pulls native `esbuild`/`@mikro-orm/sqlite`).
- **Logger Redaction:** Keep `SENSITIVE_KEYS` in `backend/src/observability/logger.ts` narrow so `prompt_tokens` / `output_tokens` are not redacted.
- **SQLite:** Uses Node 22 built-in `node:sqlite` (`DatabaseSync`) — zero native C++ build dependencies on Windows or Android Termux.
- **Android Termux (Non-Root Local Hosting):** `ffmpeg-static` is an `optionalDependency`; `resolveFfmpegPath()` prefers `FFMPEG_PATH` and native system `ffmpeg` (`pkg install ffmpeg`) on Android/Linux. Set `HOST=127.0.0.1` so the backend is only reachable by the phone's Zepp Side Service (`http://127.0.0.1:8080`) and local browser.

## 4. Development Commands
- **Backend (PC):** `cd backend && npm run dev` (port `8080`, dashboard at `http://localhost:8080/dashboard`)
- **Backend (Android Termux):** `bash scripts/termux/setup-termux.sh`, `start-assistant.sh`, `stop-assistant.sh`, `update-assistant.sh --restart`, `install-shortcuts.sh`, optional `setup-whisper-stt.sh` (see [docs/android-termux-setup.md](docs/android-termux-setup.md))
- **Backend Verification:** `cd backend && npm run build && npm test` (39 deterministic unit + MCP + translation/TTS + STT/dashboard + adversarial eval tests)
- **Live Golden-Prompt Evals (Opt-in):** `cd backend && npm run eval:live` (requires `GEMINI_API_KEY`, uses safe mock executors)
- **Watch Build & Sideload:** `cd watch-app && zeus build` / `zeus preview`
- **Google OAuth Setup:** See [docs/google-oauth-setup.md](docs/google-oauth-setup.md) (6 APIs including Google Slides)
- **Future Cloud Roadmap:** See [docs/future-mvp-roadmap.md](docs/future-mvp-roadmap.md) (Google Cloud Run + GCS FUSE)
