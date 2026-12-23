# Changelog

All notable changes to this project are documented in this file.

## [1.2.0] - 2026-12-23
### Added
- **Aether Watch AI 6-Step Circular UI** (based on Google Stitch *Smartwatch Voice Assistant Journey*):
  - `watch-app/utils/theme.js`, `watch-app/utils/codec.js`, `watch-app/utils/awake.js`
  - Dedicated `watch-app/page/playback.js` & `playback.r.layout.js` (Green Ring speaking & transcript + `DONE` / `NEW` / `EXIT` controls)
  - Revamped `watch-app/page/index.js` & `index.r.layout.js` (Idle, Pulsing Blue Ring Listening, Rotating Red Ring Processing)
  - Revamped `watch-app/page/confirm.js` & `confirm.r.layout.js` (2.5s `REVIEW ACTION` delay → Pulsing Blue Ring `VOICE READY` hands-free confirmation + `APPROVE` / `ALWAYS APPROVE` / `CANCEL` + `STOP MIC` ↔ `OPEN MIC` toggle)
- **Balance-Safe Shared Media Controller** (`watch-app/utils/media.js`):
  - Single shared `id.PLAYER` and `id.RECORDER` in `getApp().globalData` used across all watch pages
  - Deferred `setTimeout(..., 0)` `stop()` + `release()` outside `PREPARE` / `COMPLETE` callbacks
  - `playerNeedsRelease` guard eliminating double-release crashes on `EXIT`, `NEW`, and `onDestroy()`
- **Project Documentation:**
  - `docs/zepp-os-balance-audio-notes.md` — Amazfit Balance `@zos/media` hardware lessons
  - `CONTEXT.md`, `SPEC.md`, `CHANGELOG.md`, and `HANDOFF.md`

### Fixed
- **Amazfit Balance Watch Freeze & Reboot on Audio Playback / Exit:** Root-caused and eliminated native media thread crashes caused by synchronous `stop()`/`release()` inside event callbacks and double-release on app exit.
- **`EXIT` Button Behavior:** Switched from `@zos/app` `exit()` to `@zos/router` `home()` and purged temporary audio files + session state on `NEW` and `EXIT`.
- **Mute Persistence:** Muting via `AUDIO: ON` → `MUTED` now persists across the entire conversation and resets to `AUDIO: ON` on `NEW` or app relaunch.
- **Zepp OPUS Reverse Converter & Tests:** Added `extractOggToZeppOpus` utilities and expanded backend unit tests (`9/9` passing).

## [1.1.0] - 2026-12-22
### Added
- Voice HITL confirmation (`handleVoiceHitlResponse`) in backend and hands-free reply flow.
- Keep-awake display management during voice processing and playback.
- Inline `<audio controls>` TTS playback in the `/dashboard` observability UI.

### Fixed
- Calendar event local timezone handling (`normalizeLocalIso` + explicit UTC offset in system prompt).
- Watch microphone permission (`device:os.mic`) and chunked Base64 encoding to avoid QuickJS OOM.
- Zepp `opus_demo` trailing truncated byte tolerance in `wrapZeppOpusToOgg`.
- Gemini 3.5 `thought_signature` preservation in multi-turn tool-calling loops.

## [1.0.0] - 2026-12-22
### Added
- Initial MVP: Node.js + TypeScript backend (`gemini-3.5-flash-lite` + `gemini-3.8-flash-lite-tts`), Google Workspace OAuth 2.0 (Calendar, Drive, Docs, Sheets, Gmail), HITL approval engine with `never_auto_approve` safeguard, SQLite usage/cost ledger with budget guardrails, `/dashboard`, and Zepp OS watch app + side-service + settings UI.
