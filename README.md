# Amazfit Balance AI Voice Assistant

A personal AI Voice Assistant for the **Amazfit Balance** (Zepp OS 3.0+) powered by **Google Gemini (`gemini-3.5-flash-lite` + TTS)** and your **Google Workspace ecosystem** (Calendar, Drive, Docs, Sheets, Gmail), with **Human-in-the-Loop (HITL)** confirmation controls, end-to-end traceability (`trace_id`), and budget guardrails.

## Architecture

- **`watch-app/`** — Zepp OS Mini Program for Amazfit Balance (`480x480`), including:
  - Device App (`page/`): `@zos/media` voice recording (`.opus`), speaker playback (`.mp3`), Auto-Play / Mute toggle, multi-turn Follow-up, and HITL confirmation screen (`Confirm` / `Always Approve` / `Cancel`).
  - Side Service (`app-side/`): BLE `TransferFile` bridge and `fetch()` / `network.downloader` client with `X-Trace-Id` propagation.
  - Settings App (`setting/`): Mobile UI in the Zepp App for Backend URL, Auth Token, and audio preferences.
- **`backend/`** — Node.js + TypeScript Express server (runs on Android Termux, locally on PC, or Docker/Google Cloud Run):
  - Gemini Agent Harness (`@google/genai`) with native audio input, multi-turn memory, and function calling.
  - HITL Policy Engine with persistent `Always Approve` rules and `never_auto_approve` safeguards for high-risk actions.
  - Google Workspace OAuth 2.0 integration (Calendar, Drive, Docs, Sheets, Gmail).
  - Structured JSON logging, SQLite API usage & cost ledger, daily/monthly budget guardrails, and a lightweight `/dashboard` web UI.
- **`docs/`** — Step-by-step setup guides & roadmap:
  - [Google OAuth 2.0 & Gemini API Setup Guide](docs/google-oauth-setup.md)
  - [Android Termux 24/7 Local Setup Guide (Non-Root)](docs/android-termux-setup.md)
  - [Future MVP Roadmap (Google Cloud Run + GCS FUSE)](docs/future-mvp-roadmap.md)

## Quick Start

1. Follow [docs/google-oauth-setup.md](docs/google-oauth-setup.md) to get your Gemini API key and Google OAuth 2.0 credentials.
2. Configure and start the backend:
   ```powershell
   cd backend
   cp .env.example .env
   npm install
   npm run dev
   ```
3. Authorize your Google account at `http://localhost:8080/auth/google` and open `http://localhost:8080/dashboard` to view usage and traces.
4. Build and preview the watch app on your Amazfit Balance:
   ```powershell
   cd watch-app
   npm install
   zeus preview
   ```
