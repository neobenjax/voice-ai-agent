# Specification — Personal AI Voice Assistant (Amazfit Balance)

## 1. Product Goal
A personal, hands-free AI Voice Assistant running on an **Amazfit Balance** smartwatch powered by **Google Gemini** and connected to the user's personal **Google Workspace** (Calendar, Drive, Docs, Sheets, Gmail) with Human-in-the-Loop (HITL) safety confirmations, spoken audio replies on the watch speaker, and full API usage/cost traceability.

## 2. Watch App UX — Aether Watch AI (6-Step Circular Journey)
Designed for 480×480 circular AMOLED (`watch-app/utils/theme.js`):

| Step | Screen | Bezel Ring | Behavior |
|---|---|---|---|
| **01 · Idle** | `page/index.js` | Dark (`#282932`) | Hero **TALK** button, bottom **AUDIO: ON / MUTED** toggle (mute persists for the conversation; resets to ON on `NEW` or app relaunch). |
| **02 · Listening** | `page/index.js` | Pulsing Blue (`#2F81F7`) | Records OPUS audio (max 30s, 128 KB cap), live `MM:SS` timer, **STOP** to send or **CANCEL**. |
| **03 · Processing** | `page/index.js` | Rotating Red (`#F85149`) | Keeps screen awake (`@zos/display`), uploads audio over ZML BLE → backend, shows **RESET** escape hatch & 35s timeout. |
| **04 · Playback & Transcription** | `page/playback.js` | Green (`#2EA043`) | Plays Gemini's MP3 reply through the watch speaker via `utils/media.js` while displaying cleaned transcript text. |
| **05 · HITL Authorization** | `page/confirm.js` | Neutral (2.5s) → Pulsing Blue (`#2F81F7`) | Displays pending action summary + **APPROVE**, **ALWAYS APPROVE** (if permitted), **CANCEL**, and **STOP MIC ↔ OPEN MIC** toggle. After a 2.5s reading delay, opens the mic in-place for 5s hands-free voice confirmation (*"Approve"*, *"Always approve"*, *"Cancel"*). Tapping any button takes immediate priority. |
| **06 · End of Interaction** | `page/playback.js` | Green (`#2EA043`) | After playback finishes, reveals **NEW** (resets session & purges temp files, returns to Step 01) and **EXIT** (purges temp files & closes app cleanly via `home()`). |

## 3. Shared Watch Modules
- `watch-app/utils/media.js` — Singleton Balance-safe `Player` + `Recorder` controller (deferred `stop()`/`release()`, zero double-release, mic permission helper).
- `watch-app/utils/theme.js` — Aether Watch AI color palette & 480×480 circular ring geometry.
- `watch-app/utils/codec.js` — Chunked Base64 encoder/decoder, markdown stripper, `MM:SS` formatter.
- `watch-app/utils/awake.js` — `@zos/display` keep-awake / allow-sleep helpers.
- `watch-app/app-side/index.js` — Phone companion ZML service bridging watch BLE requests to backend HTTP endpoints.
- `watch-app/setting/index.js` — Zepp App settings UI (Backend URL, Auth Token, Auto-Play Audio, Auto-Listen).

## 4. Backend Architecture (`backend/`)
- **Runtime:** Node.js 22+ (`>=22.0.0`), TypeScript, Express, built-in `node:sqlite` (`DatabaseSync`), `@google/genai`, `@modelcontextprotocol/sdk`, `googleapis`, `msedge-tts` (pure-JS), optional `ffmpeg-static` (system `ffmpeg` on Android Termux/Linux), `zod`.
- **Models & TTS Cascade:**
  - Chat / Tool Calling & Search Grounding: `gemini-3.5-flash-lite` (configurable via `GEMINI_MODEL`)
  - Primary Speech Synthesis (TTS): Free pure-JS Microsoft Edge Neural TTS (`TTS_PROVIDER=auto`, `$0.00`, logged as `free_tts`) with native voices for `fr-CA` (Quebec French default), `fr-FR`, `es-MX` (Mexican Spanish default), `es-ES`, `en-CA` (Canadian English default), `en-US`, `zh-CN`, `ja-JP`, `ar-SA`.
  - Fallback Speech Synthesis (TTS): `gemini-3.8-flash-lite-tts` (configurable via `GEMINI_TTS_MODEL`, voice `Kore`), strictly gated by Gemini budget caps — only paid provider allowed.
- **Audio & Watch Output Pipeline (`backend/src/audio/`, `backend/src/utils/timeAndText.ts`):**
  - Inbound: Zepp `opus_demo` → Ogg/Opus (`zeppOpusToOgg.ts`) → 16 kHz mono WAV → optional cost-first `SttService` (`STT_PROVIDER=auto`: local offline `whisper-cli` `$0.00` → schema-free lean Gemini STT ~150 tokens) so voice turns hit `$0.00` fast-paths (`smart_translate`, `convert_units`, `query_cache`) while preserving raw `.wav` audio for pronunciation coaching.
  - Outbound: Watch display text capped at `MAX_WATCH_REPLY_CHARS` (default `500`), TTS input capped at `MAX_TTS_CHARS` (default `260`) → single-voice or bilingual `speechSegments` stitched with 220ms inter-segment pause via FFmpeg → 44.1 kHz mono CBR MP3 at `TTS_BITRATE` (default `48k`, `-write_xing 0`, 200ms silent tail pad) returned as `audioBase64` (<= 96 KB inline BLE cap) + served at `/api/audio/:id`.
- **Built-in Tools (`backend/src/tools/`):**
  - **Calendar:** `calendar_list_events`, `calendar_create_event`, `calendar_update_event`, `calendar_delete_event`
  - **Gmail:** `gmail_summarize_inbox`, `gmail_search_messages`, `gmail_get_message`, `gmail_create_draft`, `gmail_send_email`
  - **Drive:** `drive_search_files`, `drive_create_folder`, `drive_create_file`, `drive_update_file`
  - **Docs / Sheets / Slides:** `docs_read_document`, `docs_create_draft`, `docs_append_text`, `sheets_create_spreadsheet`, `sheets_read_range`, `sheets_update_range`, `sheets_append_row`, `slides_create_presentation`, `slides_read_presentation`, `slides_add_slide`
  - **Drive-Backed Central Hub Tracker:** `tracker_list_items`, `tracker_add_item`, `tracker_update_item` (auto-provisions `AI Assistant/AI Assistant Tracker` Sheet with `Reminders`, `Todos`, `Tracking` tabs; server-side filtered compact reads)
  - **Web Search (`webSearch.ts`):** `web_search` using Gemini Google Search grounding (`maxOutputTokens: 220`, `thinkingBudget: 0`, watch-concise summaries)
  - **Deterministic Unit Converter (`unitConverter.ts`):** `convert_units` (auto-approved pure local math + \$0.00 fast-path for direct conversion queries; never calls `web_search`)
  - **Smart Translation & Language Coach (`smartTranslate.ts`):** `smart_translate` (auto-approved 3-tier cost-first cascade: 1. Local offline phrasebook/slang/grammar table + 30-day SQLite cache → 2. Free keyless MyMemory HTTP MT → 3. Budget-gated lean Gemini Flash-Lite JSON call; defaults `fr-CA`, `es-MX`, `en-CA`; supports text fast-path and Turn-2 voice short-circuit; pronunciation coaching handled directly via multimodal audio in `geminiAgent.ts`)
- **MCP Connectivity (`backend/src/tools/mcpManager.ts`, `toolRouter.ts`):**
  - Connects external MCP servers configured in `MCP_CONFIG_PATH` (`streamable-http`, `sse`, or opt-in `stdio` capped by `MCP_MAX_STDIO_SERVERS`).
  - Namespaces discovered tools (`mcp__<server>__<tool>`), normalizes JSON Schemas for Gemini, enforces default-safe HITL (`write_high_risk`, `allowAlwaysApprove: false` unless overridden), and strips backend secrets from `stdio` child environments.
- **SQLite Caching (`backend/src/db/store.ts`):**
  - `response_cache` table caches session-scoped read query answers and cacheable tool results (`calendar`, `gmail`, `drive`, `tracker`, `web_search`, `unit_convert`, `smart_translate`, `mcp:*`) with automatic namespace invalidation on writes and `$0.00` `cache_hit` tracking.
  - `app_meta` table caches Drive Tracker folder/sheet IDs to avoid redundant Drive lookups.
- **HITL Policy Engine (`backend/src/agent/hitlEngine.ts`):**
  - Every tool action is gated by HITL unless pure local/read-only auto-approved (`convert_units`, `smart_translate`) or previously granted **Always Approve** (`hitl_rules` table).
  - Pre-batch HITL checks prevent partial write execution on parallel tool calls.
  - Hard-coded `allowAlwaysApprove: false` safeguard for destructive/irreversible actions (`gmail_send_email`, `calendar_delete_event`, and untrusted MCP tools).
  - Fail-closed exact-token voice confirmation classifier (`parseVoiceHitlIntent` / `handleVoiceHitlResponse`).
- **API Endpoints:**
  - `GET /health` — Health, OAuth status, `ttsProvider`, `sttProvider`, tool count, MCP server status, and cache stats
  - `GET /auth/google`, `GET /auth/google/callback` — Google OAuth 2.0 flow (clears cache on re-auth)
  - `POST /api/voice-turn`, `POST /api/text-turn` — Accepts audio (multipart or Base64 JSON) or text, runs optional STT fast-path + Gemini + HITL + cache, returns `{ traceId, sessionId, status, replyText, speechSegments, cached, audioBase64, audioUrl, pendingAction }`
  - `POST /api/hitl/resolve`, `GET/DELETE /api/hitl/rules` — Resolves pending actions and manages Always-Approve rules
  - `GET /api/audio/:id` — Streams generated TTS MP3
  - `GET /api/usage/summary`, `GET /api/usage/traces`, `GET /dashboard` — Real-time observability dashboard grouping traces by `trace_id` event-thread (collapsible per-turn step flow & totals), universal inline audio playback for both `free_tts` and `gemini_tts`, and daily/monthly USD budget hard-stops.

## 5. Security & Governance
- Bearer token authentication (`APP_AUTH_TOKEN`) on all `/api/*` endpoints.
- OAuth refresh tokens stored locally in SQLite (`backend/data/assistant.db`), never committed to Git.
- Gmail MIME headers sanitized against CRLF injection; Sheets/Tracker writes use `valueInputOption: 'RAW'` against formula injection; `stdio` MCP subprocesses receive only a safe OS/Termux env allowlist.
- End-to-end `trace_id` propagation across watch, phone side-service, backend structured logs (`backend/logs/app.log`), and SQLite usage ledger.
- Configurable daily (`DAILY_BUDGET_USD`) and monthly (`MONTHLY_BUDGET_USD`) spending caps enforced on every agent step, web search, and TTS synthesis call.
