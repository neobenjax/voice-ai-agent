# Live Handoff — Smart Translate & Multilingual TTS (`v1.5.0` / 2026-12-25)

## Current State
- **Branch:** `feat/smart-translate-multilingual-tts` (PR open against `main`)
- **Status:** **MVP Phase 1 + Smart Translation & Cost-First Multilingual TTS complete.** Ready for merge and field testing on Android Termux + Amazfit Balance before starting **MVP Phase 2 (`@google/adk` TypeScript orchestration migration)**.
- **Verification:** `backend` `npm run build` (0 errors), `npm test` (**34/34 passing** across `core.test.ts`, `evals.test.ts`, and `smartTranslate.test.ts`), zero native runtime addons (`msedge-tts` is pure JS/TS).

## What Is Built & Verified
- **Cost-First Multilingual TTS (`backend/src/audio/edgeTts.ts`, `audioPipeline.ts`):**
  - Primary `$0.00` pure-JS `msedge-tts` neural voices (`TTS_PROVIDER=auto`, tracked as `free_tts` at `$0.00`) supporting `fr-CA` (Quebec French default), `fr-FR`, `es-MX` (Mexican Spanish default), `es-ES`, `en-CA` (Canadian English default), `en-US`, `zh-CN`, `ja-JP`, and `ar-SA`.
  - Single-pass FFmpeg bilingual segment stitching (220ms pause between languages) producing the exact Amazfit Balance-safe `44.1 kHz mono 48k CBR MP3, -write_xing 0, 200ms tail` format (`<= 96 KB` inline BLE) — zero watch-app changes required.
  - Automatic fallback to budget-gated `gemini-3.8-flash-lite-tts` only on error (no other paid providers).
- **3-Tier Smart Translation & Language Coach (`backend/src/tools/smartTranslate.ts`):**
  - Auto-approved `smart_translate` tool (`translate | meaning | grammar_check | pronunciation`) with `fr-CA`, `es-MX`, and `en-CA` defaults:
    1. **Tier 1 (Local, `$0.00`):** 30-day SQLite `response_cache` + curated offline phrasebook, Canadian/Quebecois/Mexican slang dictionary, and common false-friend grammar checks.
    2. **Tier 2 (Free 3rd-Party, `$0.00`):** Keyless MyMemory public HTTP API for unseen literal translations (cached in SQLite after first lookup).
    3. **Tier 3 (Budget-Gated Gemini):** Lean `gemini-3.5-flash-lite` JSON query (`thinkingBudget: 0`, `maxOutputTokens: 180`, no tool schemas) for unseen slang, regional nuance, or grammar checks.
  - Text fast-path (`tryParseDirectTranslationQuery`) bypasses the main LLM completely; voice turns calling `smart_translate` short-circuit Turn 2 (1 LLM call instead of 2); spoken pronunciation coaching uses the direct multimodal `.wav` audio turn.
- **Full MVP Phase 1 Foundation:** MCP connectivity (`@modelcontextprotocol/sdk`), all 11 Google Workspace/Slides/Drive Tracker/Web Search/Unit Converter voice use cases, SQLite caching, fail-closed exact-token Voice HITL, and `/dashboard` budget telemetry.

## Before Field Testing on Android Termux + Watch
1. Pull latest changes on Termux (`AI-Update` shortcut or `bash scripts/termux/update-assistant.sh`) — automatically installs `msedge-tts` with `--omit=optional`, ensures system `ffmpeg`, appends new default env keys (`TTS_PROVIDER=auto`, `TRANSLATE_DEFAULT_FRENCH=fr-CA`, `TRANSLATE_DEFAULT_SPANISH=es-MX`, `TRANSLATE_DEFAULT_ENGLISH=en-CA`) non-destructively to `backend/.env`, rebuilds, and restarts the server.
2. In **Google Cloud Console → APIs & Services → Library**, ensure **Google Slides API** is enabled and re-authorize once via `bash scripts/termux/open-dashboard.sh --auth` if not already done.

## Next Milestone — MVP Phase 2 (`@google/adk` Migration)
After Termux + Amazfit Balance field testing passes:
1. Migrate orchestration internals in `backend/src/agent/` from the custom loop to **Google ADK for TypeScript (`@google/adk` core only — never `@google/adk-devtools` on Termux)**.
2. Implement `SqliteSessionService` on top of existing `node:sqlite` `AppStore`.
3. Map `UsageTracker` to `beforeModelCallback` / `afterModelCallback` and `HitlEngine` to `beforeToolCallback`.
4. Add optional `AGENT_TOPOLOGY=single|multi` specialist routing and enforce 100% parity on all 34 deterministic + cross-model eval tests.
