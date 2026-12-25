# Live Handoff — Dashboard Threads, Voice STT Fast-Path & 1-Tap Termux Update (`v1.6.0` / 2026-12-25)

## Current State
- **Branch:** `feat/dashboard-threads-free-stt-termux-update` (PR open against `main`)
- **Status:** **Complete and verified.** Adds grouped per-turn dashboard traces, universal TTS audio playback (`free_tts` + `gemini_tts`), cost-first voice STT fast-path (`whisper-cli` `$0.00` → schema-free lean Gemini STT), and hardened 1-tap `AI-Update` Termux scripts.
- **Verification:** `backend` `npm run build` (0 errors), `npm test` (**39/39 passing** across `core.test.ts`, `evals.test.ts`, `smartTranslate.test.ts`, `sttAndDashboard.test.ts`), zero native runtime addons.

## What Is Built & Verified
- **Dashboard Event-Thread Grouping & Universal Audio (`backend/src/routes/usageRoutes.ts`):**
  - Traces grouped by `trace_id` into collapsible per-turn threads showing chronological step flow (`free_stt → cache_hit → free_tts`), turn totals (tokens, latency, cost), and green `$0.000000` highlighting.
  - Playable `<audio controls>` rendered for **all** spoken replies (`free_tts` and `gemini_tts`) on both the turn header row and the TTS step row.
- **Cost-First Voice STT Fast-Path (`backend/src/audio/sttProvider.ts`, `voiceRoutes.ts`):**
  - `STT_PROVIDER=auto` pre-transcribes watch voice turns via local offline `whisper-cli` (`$0.00`, optional `scripts/termux/setup-whisper-stt.sh`) or schema-free lean Gemini Flash-Lite STT (~150 tokens vs ~4,254 full-agent tokens, ~96% savings) so voice turns hit `$0.00` fast-paths (`smart_translate`, `convert_units`, `query_cache`).
  - Pronunciation coaching queries (`isPronunciationQuery`) automatically bypass text-only mode and pass raw `.wav` audio to multimodal Gemini.
- **Hardened 1-Tap Termux `AI-Update` (`scripts/termux/`):**
  - `stop-assistant.sh` also cleans up stray `node dist/index.js` processes when the PID file is stale/missing.
  - `update-assistant.sh --restart` detects live `/health`, pulls `origin/main`, installs pure-JS deps, rebuilds, appends new `.env` defaults (`STT_PROVIDER=auto`, `TTS_PROVIDER=auto`, `TRANSLATE_*`), refreshes `~/.shortcuts/AI-*`, and restarts cleanly.
- **Smart Translation, Multilingual Edge TTS & MVP Phase 1 Foundation:**
  - 3-tier `smart_translate` (Local phrasebook/slang/grammar + 30-day SQLite cache → Free MyMemory HTTP → Budget-gated lean Gemini; defaults `fr-CA`, `es-MX`, `en-CA`), pure-JS `msedge-tts` (`$0.00`) + single-pass FFmpeg bilingual MP3 stitching, MCP connectivity, all 11 Google Workspace/Slides/Tracker/Web Search/Unit Converter use cases, and fail-closed Voice HITL.

## On Termux After Merging
1. Tap **`AI-Update`** on your home screen (or run `bash scripts/termux/update-assistant.sh --restart` once if updating from an older shortcut).
2. *(Optional, for 100% offline `$0.00` local STT)* Run `bash scripts/termux/setup-whisper-stt.sh` once in Termux to compile `whisper.cpp` + download `ggml-tiny.bin` (~75 MB); `/health` will then report `"sttProvider":"whisper_cli"`.

## Next Milestone — MVP Phase 2 (`@google/adk` Migration)
1. Migrate orchestration internals in `backend/src/agent/` from the custom loop to **Google ADK for TypeScript (`@google/adk` core only — never `@google/adk-devtools` on Termux)**.
2. Implement `SqliteSessionService` on top of existing `node:sqlite` `AppStore`.
3. Map `UsageTracker` to `beforeModelCallback` / `afterModelCallback` and `HitlEngine` to `beforeToolCallback`.
4. Add optional `AGENT_TOPOLOGY=single|multi` specialist routing and enforce 100% parity on all 39 deterministic + cross-model eval tests.
