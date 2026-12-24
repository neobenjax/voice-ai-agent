# Live Handoff — Iteration `v1.3.0` (2026-12-23)

## Current State
- **Branch:** `deploy_backend_free_tier` → merged into `main` (release tag: `v1.3.0`)
- **Status:** Backend is now **Android Termux (non-root) ready** so the personal AI Voice Assistant can run 24/7 directly on your Android phone at `http://127.0.0.1:8080` without keeping a PC on, while still supporting PC dev and Docker/Cloud Run.
- **Verification:** `backend` `npm run build` (0 errors) and `npm test` (13/13 passing); all 7 Termux scripts verified with LF line endings.

## What Works Right Now
- **On-Phone Android Termux Hosting:** `scripts/termux/setup-termux.sh` installs Node 22 + native `ffmpeg`, skips incompatible `ffmpeg-static` via `--omit=optional`, builds `backend/`, and configures loopback-only `HOST=127.0.0.1`.
- **Battery-Friendly 1-Tap Controls:** `scripts/termux/install-shortcuts.sh` installs 6 **Termux:Widget** shortcuts (`AI-Start`, `AI-Stop`, `AI-Status`, `AI-Dashboard`, `AI-Logs`, `AI-Update`) that manage `termux-wake-lock` / `termux-wake-unlock`, open `/dashboard?token=...`, and pull updates via `git pull`.
- **Watch App (Aether Watch AI 6-step UI):** End-to-end hands-free voice workflow + HITL confirmation + shared media engine (`watch-app/utils/media.js`) running smoothly on physical Amazfit Balance.
- **Documentation:** [docs/android-termux-setup.md](docs/android-termux-setup.md) (temporary public sync — can be made private/local later) and [docs/future-mvp-roadmap.md](docs/future-mvp-roadmap.md) (Google Cloud Run + GCS FUSE).

## Quick Start for Next Thread
1. **On Android (Termux):** Clone/pull `main`, run `bash scripts/termux/setup-termux.sh`, edit `backend/.env`, run `start-assistant.sh`, authorize at `open-dashboard.sh --auth`, and set Zepp App Backend URL to `http://127.0.0.1:8080`.
2. **On PC:** `cd backend && npm run dev` (or `npm run build && npm test`).
3. Read `CONTEXT.md` first for Balance `@zos/media` and Android Termux rules before editing code.

## Known Areas for Next Iteration
- **Android Termux Field Test:** Verify end-to-end watch → Zepp Side Service → `127.0.0.1:8080` Termux backend flow on physical Android device and remove private setup guides from the public repo once synced locally.
- **UX Polish & Conversational Flow:** Smoother multi-turn follow-ups (optional auto-listen after playback without requiring `NEW`) and cleaner scrolling for longer transcripts on the 480×480 screen.
- **Future MVP Cloud Hosting:** Deploy `backend/Dockerfile` to **Google Cloud Run + GCS FUSE Volume Storage** (or Firestore/Turso) when multi-device or iOS support is needed (see `docs/future-mvp-roadmap.md`).
