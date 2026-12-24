# Live Handoff — MVP Phase 1 (`v1.4.0` / 2026-12-24)

## Current State
- **Branch:** `feat/phase1-mcp-workspace-cache-evals` → merged into `main` via **PR #5** (`b45fd99`)
- **Status:** **MVP Phase 1 is complete and merged to `main`.** Ready for field testing on Android Termux + Amazfit Balance before starting **MVP Phase 2 (`@google/adk` TypeScript orchestration migration)**.
- **Verification:** `backend` `npm run build` (0 errors), `npm test` (**26/26 passing** across `core.test.ts` + `evals.test.ts` including in-memory MCP server & 5 independent cross-model adversarial tests), `dist/index.js` boot verified with zero native runtime addons.

## What Was Delivered in MVP Phase 1
- **Standardized MCP Connectivity (`@modelcontextprotocol/sdk`):** `McpToolManager` (`streamable-http`, `sse`, opt-in `stdio` with Termux `MCP_MAX_STDIO_SERVERS` cap, secret-stripped env allowlist, non-fatal startup, 20s request timeout, default-safe HITL) + `UnifiedToolRouter` + `backend/mcp.servers.example.json`.
- **All 11 Voice Use Cases Covered:**
  - Calendar query, create, **update**, delete
  - Gmail **inbox summary**, search, **full message read**, draft, send
  - Drive search, **create folder/file**, **update/rename/move**
  - Docs create/read/append, Sheets **create**/read/**update**/append, **Google Slides create/read/add slide** (+ `presentations` OAuth scope)
  - **Drive-Backed Central Hub Tracker** (`AI Assistant/AI Assistant Tracker` Sheet with `Reminders`, `Todos`, `Tracking` tabs; server-side filtered compact reads)
  - **Budget-Conscious Web Search** (`WebSearchService` via Gemini Google Search grounding, `maxOutputTokens: 220`, `thinkingBudget: 0`)
- **Budget Economics, Caching & Deterministic Math:**
  - `convert_units` deterministic local math engine (`backend/src/tools/unitConverter.ts`) + \$0.00 fast-path for direct conversion queries (never calls `web_search`).
  - Persistent SQLite `response_cache` (session-scoped query cache + tool read cache + automatic namespace invalidation on writes + `cache_hit` tracking).
  - Watch screen & audio caps (`MAX_WATCH_REPLY_CHARS=500`, `MAX_TTS_CHARS=260`, `TTS_BITRATE=48k`) + budget hard-stop enforced on every agent step and TTS synthesis.
- **Independent Cross-Model Audit Hardening:** Fail-closed exact-token Voice HITL parsing (`parseVoiceHitlIntent`), pre-batch HITL checks for parallel calls, IANA `USER_TIMEZONE` offset calculation, Gmail CRLF header sanitization, Sheets `RAW` input (no formula injection), and 15s FFmpeg timeouts.

## Before Field Testing on Android Termux + Watch
1. Pull latest `main` on Termux (`AI-Update` shortcut or `bash scripts/termux/update-assistant.sh`).
2. In **Google Cloud Console → APIs & Services → Library**, enable **Google Slides API** (if not already enabled).
3. Re-authorize once via `bash scripts/termux/open-dashboard.sh --auth` (or `http://localhost:8080/auth/google`) so the new `presentations` scope is granted.
4. Optionally tune new env vars in `backend/.env` (see `backend/.env.example`: `MAX_WATCH_REPLY_CHARS`, `MAX_TTS_CHARS`, `CACHE_*`, `MCP_CONFIG_PATH`).

## Next Milestone — MVP Phase 2 (`@google/adk` Migration)
After Termux + Amazfit Balance field testing passes:
1. Migrate orchestration internals in `backend/src/agent/` from the custom loop to **Google ADK for TypeScript (`@google/adk` core only — never `@google/adk-devtools` on Termux)**.
2. Implement `SqliteSessionService` on top of existing `node:sqlite` `AppStore`.
3. Map `UsageTracker` to `beforeModelCallback` / `afterModelCallback` and `HitlEngine` to `beforeToolCallback`.
4. Add optional `AGENT_TOPOLOGY=single|multi` specialist routing and enforce 100% parity on the Phase 1 deterministic + cross-model eval suites.
