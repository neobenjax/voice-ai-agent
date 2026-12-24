# Changelog

All notable changes to this project are documented in this file.

## [1.3.0] - 2026-12-23
### Added
- **Android Termux 24/7 Local Backend Support (Non-Root):**
  - `HOST` and `FFMPEG_PATH` configuration options in `backend/src/config.ts` & `backend/.env.example` (`HOST=127.0.0.1` for phone-only loopback security; `platform` exposed on `/health`).
  - Termux lifecycle & battery-management scripts in `scripts/termux/`: `setup-termux.sh`, `start-assistant.sh` (with `termux-wake-lock`), `stop-assistant.sh` (with `termux-wake-unlock`), `status-assistant.sh`, `update-assistant.sh` (`git pull` + rebuild + auto-restart), `open-dashboard.sh` (`--auth` & `/dashboard?token=...`), and `install-shortcuts.sh` (6 one-tap **Termux:Widget** shortcuts + optional `--with-boot`).
  - [docs/android-termux-setup.md](docs/android-termux-setup.md) — step-by-step non-root Android Termux setup, home-screen widget controls, and Chrome dashboard shortcut guide.
  - [docs/future-mvp-roadmap.md](docs/future-mvp-roadmap.md) — registers **Google Cloud Run + GCS FUSE Volume Storage** and stateless Firestore/Turso multi-device persistence as Future MVPs.
- **Unit Tests:** Added 4 unit tests in `backend/src/__tests__/core.test.ts` covering `resolveFfmpegPath()` precedence (explicit override, Android system preference, Windows static fallback) and `HOST`/`FFMPEG_PATH` config loading (`13/13` passing).

### Changed
- **Android ARM64 `ffmpeg` Compatibility:** Moved `ffmpeg-static` to `optionalDependencies` in `backend/package.json` and updated `resolveFfmpegPath()` in `backend/src/audio/audioPipeline.ts` to prefer `FFMPEG_PATH` and native system `ffmpeg` on Android/Linux before falling back to `ffmpeg-static`.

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
