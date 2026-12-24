# Future MVP Roadmap

This document tracks planned hosting and architecture upgrades beyond the current single-user Android Termux setup.

---

## Future MVP 1: Google Cloud Run + GCS FUSE Persistent Storage (\$0/month Free Tier)

**Goal:** Host `backend/` in the cloud 24/7 with zero phone battery impact and support for iOS or multiple watches/devices, while staying within Google Cloud's always-free tier.

### Architecture Summary
- **Compute:** Google Cloud Run running the existing [`backend/Dockerfile`](../backend/Dockerfile) (`node:22-slim` + system `ffmpeg` + port `8080`).
  - Free tier allowance: 2M requests, 360,000 GB-seconds memory, 180,000 vCPU-seconds/month.
  - Deploy with `--min-instances=0 --max-instances=1` to keep cost at \$0 and ensure single-writer access to SQLite and `/api/audio/:id` cache.
- **Persistent Storage (GCS FUSE Volume):**
  - Create a standard Google Cloud Storage bucket in an always-free US region (`us-central1`, `us-east1`, or `us-west1` — 5 GB free).
  - Mount the bucket to `/app/data` in Cloud Run via Cloud Storage FUSE volume mounts so `assistant.db` (Google OAuth refresh token, HITL rules, chat history, and usage ledger) survives scale-to-zero and redeployments.
  - **Implementation note for SQLite on GCS FUSE:** Use `PRAGMA journal_mode=DELETE;` (instead of WAL) in `backend/src/db/store.ts` to avoid POSIX lock issues on FUSE-backed object storage, and keep `--max-instances=1`.
- **Configuration Updates Required:**
  - Set `HOST=0.0.0.0`, `NODE_ENV=production`, `PUBLIC_BASE_URL=https://<service-url>.run.app`, and `GOOGLE_REDIRECT_URI=https://<service-url>.run.app/auth/google/callback` via Cloud Run env vars / Secret Manager.
  - Add `https://<service-url>.run.app/auth/google/callback` to Authorized Redirect URIs in Google Cloud Console.
  - Update `Backend URL` in the Zepp App Settings to `https://<service-url>.run.app`.

---

## Future MVP 2: Stateless Multi-Device Cloud Persistence (Firestore or Turso)

**Goal:** Remove the `--max-instances=1` single-writer constraint if the assistant ever expands to multiple users or concurrent devices.

- Refactor `AppStore` (`backend/src/db/store.ts`) from synchronous `node:sqlite` to an async repository interface backed by:
  - **Google Firestore** (1 GB + 50k reads / 20k writes per day free, inside the same GCP project), or
  - **Turso (libSQL)** (hosted SQLite with minimal SQL changes).
