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
- **Runtime:** Node.js 22+, TypeScript, Express, built-in `node:sqlite` (`DatabaseSync`), `@google/genai`, `googleapis`, `ffmpeg-static`, `zod`.
- **Models:**
  - Chat / Tool Calling: `gemini-3.5-flash-lite` (configurable via `GEMINI_CHAT_MODEL`)
  - Speech Synthesis (TTS): `gemini-3.8-flash-lite-tts` (configurable via `GEMINI_TTS_MODEL`, voice `Kore`)
- **Audio Pipeline (`backend/src/audio/`):**
  - Inbound: Zepp `opus_demo` → Ogg/Opus (`zeppOpusToOgg.ts`) → 16 kHz mono WAV for Gemini.
  - Outbound: Gemini TTS PCM → 44.1 kHz mono 64 kbps CBR MP3 (`-write_xing 0`, 200ms silent tail pad) returned as `audioBase64` + served at `/api/audio/:file` for `/dashboard` replay.
- **Google Workspace Tools (`backend/src/tools/googleWorkspace.ts`):**
  - Calendar: `calendar_list_events`, `calendar_create_event`, `calendar_delete_event`
  - Drive / Docs / Sheets: `drive_search_files`, `docs_create_document`, `docs_append_text`, `sheets_append_row`
  - Gmail: `gmail_list_messages`, `gmail_create_draft`, `gmail_send_email`
- **HITL Policy Engine (`backend/src/agent/hitlEngine.ts`):**
  - Every tool action is gated by HITL unless previously granted **Always Approve** (`approval_rules` table).
  - Hard-coded `never_auto_approve` safeguard for destructive/irreversible actions: `gmail_send_email` and `calendar_delete_event`.
  - Voice confirmation classifier (`handleVoiceHitlResponse`) supports hands-free approval, cancellation, or clarification.
- **API Endpoints:**
  - `GET /health` — Health & OAuth connection status
  - `GET /auth/google`, `GET /auth/google/callback` — Google OAuth 2.0 flow
  - `POST /api/voice/turn` — Accepts audio (multipart or Base64 JSON) or text, runs Gemini + HITL, returns `{ traceId, sessionId, status, replyText, audioBase64, audioUrl, pendingAction }`
  - `POST /api/hitl/resolve` — Resolves pending action (`confirm` | `always_approve` | `cancel`)
  - `GET /api/audio/:file` — Streams generated TTS MP3
  - `GET /api/usage/summary`, `GET /api/usage/traces`, `GET /dashboard` — Real-time observability dashboard with token/cost breakdown, inline `<audio controls>` TTS playback, and daily/monthly USD budget hard-stops.

## 5. Security & Governance
- Bearer token authentication (`APP_AUTH_TOKEN`) on all `/api/*` endpoints.
- OAuth refresh tokens stored locally in SQLite (`backend/data/assistant.sqlite`), never committed to Git.
- End-to-end `trace_id` propagation across watch, phone side-service, backend structured logs (`backend/logs/app.log`), and SQLite usage ledger.
- Configurable daily (`DAILY_BUDGET_USD`) and monthly (`MONTHLY_BUDGET_USD`) spending caps that block further Gemini calls when exceeded.
