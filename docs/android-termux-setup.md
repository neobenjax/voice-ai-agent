# Running the Backend 24/7 on Android (Termux, Non-Root)

Run the Amazfit Balance AI Voice Assistant backend directly on your Android phone using **Termux**—no PC running 24/7, no cloud billing card, zero extra network hop, and full local SQLite persistence (`backend/data/assistant.db`).

When you don't need the AI assistant, tap **AI-Stop** (or run `stop-assistant.sh`) to shut down the Node process and release the wake-lock so it uses **zero battery**.

---

## 1. Install Termux Apps (F-Droid Recommended)

> **Important:** Install Termux from **F-Droid** (or GitHub Releases), **not** Google Play—the Play Store build is outdated and breaks `pkg install`.

1. Install **Termux** from F-Droid.
2. *(Recommended)* Install **Termux:Widget** from F-Droid for 1-tap Android home-screen buttons (**Start**, **Stop**, **Dashboard**, **Logs**, **Update**).
3. *(Optional)* Install **Termux:API** (shows an ongoing status notification when the backend is running) and **Termux:Boot** (only if you want auto-start on phone reboot).

---

## 2. Prevent Android from Killing Termux While Active

On Android (Settings → Apps → **Termux** → **Battery**):
- Set Battery usage to **Unrestricted** (or "Don't optimize").
- On Samsung/Xiaomi/OnePlus/Pixel devices, allow Termux to run in the background.

> You still stay in full control of battery life: `start-assistant.sh` acquires `termux-wake-lock`, and `stop-assistant.sh` calls `termux-wake-unlock` immediately when you stop the server.

---

## 3. Clone the Repository & Run Setup

Open **Termux** on your Android phone and run:

```bash
pkg update -y && pkg install -y git
git clone <YOUR_GITHUB_REPO_URL> ~/ai-voice-assistant
cd ~/ai-voice-assistant
bash scripts/termux/setup-termux.sh
```

What `setup-termux.sh` does automatically:
- Installs `nodejs` (v22+ with built-in `node:sqlite`), `ffmpeg`, `git`, and `curl`.
- Runs `npm install --omit=optional` (skips `ffmpeg-static` so native Termux `ffmpeg` is used cleanly on Android ARM64) and compiles TypeScript (`npm run build`).
- Creates `backend/.env` with loopback security defaults (`HOST=127.0.0.1`, `PUBLIC_BASE_URL=http://127.0.0.1:8080`, `GOOGLE_REDIRECT_URI=http://localhost:8080/auth/google/callback`) and generates a strong random `APP_AUTH_TOKEN`.

---

## 4. Configure `backend/.env`

Edit `backend/.env` in Termux:

```bash
nano ~/ai-voice-assistant/backend/.env
```

Fill in your credentials (see [docs/google-oauth-setup.md](google-oauth-setup.md) if you haven't created them yet):

```dotenv
HOST=127.0.0.1
PORT=8080
NODE_ENV=production
APP_AUTH_TOKEN=<generated-token-from-setup>
PUBLIC_BASE_URL=http://127.0.0.1:8080

GEMINI_API_KEY=<your-gemini-api-key>
USER_TIMEZONE=America/New_York

GOOGLE_CLIENT_ID=<your-client-id>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<your-client-secret>
GOOGLE_REDIRECT_URI=http://localhost:8080/auth/google/callback
```

Save and exit (`Ctrl+O`, `Enter`, `Ctrl+X`).

> **Note:** Make sure `http://localhost:8080/auth/google/callback` is listed under **Authorized redirect URIs** in your Google Cloud Console OAuth 2.0 client.

---

## 5. Start the Server & Authorize Google Workspace

Start the backend:

```bash
bash ~/ai-voice-assistant/scripts/termux/start-assistant.sh
```

You should see `AI Assistant is ONLINE: http://127.0.0.1:8080/health` with `"platform":"android"`.

Now authorize your Google account right from your phone's browser:

```bash
bash ~/ai-voice-assistant/scripts/termux/open-dashboard.sh --auth
```

(Or manually open `http://localhost:8080/auth/google` in Chrome on your phone.)
Complete the Google consent flow. Your refresh token is stored locally in `backend/data/assistant.db` on your phone.

---

## 6. Configure the Zepp App on Your Phone

1. Open the **Zepp** mobile app → Profile → Amazfit Balance → App Settings → **AI Voice Assistant**.
2. Set:
   - **Backend URL:** `http://127.0.0.1:8080`
   - **APP_AUTH_TOKEN:** the token from `backend/.env`
3. Trigger a voice command on your watch—the Zepp Side Service talks directly to `127.0.0.1:8080` over local loopback.

---

## 7. One-Tap Home-Screen Controls & Dashboard Shortcut

### A. Install Termux:Widget Shortcuts (Start / Stop / Dashboard / Logs / Update)

Run once in Termux:

```bash
bash ~/ai-voice-assistant/scripts/termux/install-shortcuts.sh
```

*(Pass `--with-boot` if you also want Termux:Boot to auto-start the backend after a phone reboot.)*

This creates 6 ready-to-use scripts in `~/.shortcuts/`:
- **`AI-Start`** — starts the backend + acquires wake-lock
- **`AI-Stop`** — stops the backend + releases wake-lock (saves battery)
- **`AI-Status`** — checks PID and `/health` JSON
- **`AI-Dashboard`** — opens `/dashboard?token=...` in your Android browser
- **`AI-Logs`** — shows the last 40 structured log entries from `backend/logs/app.log`
- **`AI-Update`** — runs `git pull --ff-only`, rebuilds, and restarts the server if it was running

To place them on your Android home screen:
1. Long-press your home screen → **Widgets** → **Termux:Widget**.
2. Add either the **Termux:Widget list** (shows all 6 buttons in one compact card) or individual **Termux Shortcut** icons for `AI-Start`, `AI-Stop`, and `AI-Dashboard`.

### B. Pin the Web Dashboard as an Android Home-Screen App Shortcut

Whenever the backend is running, you can also pin the live dashboard directly as a browser app icon:
1. Tap **`AI-Dashboard`** (or open `http://127.0.0.1:8080/dashboard?token=<APP_AUTH_TOKEN>` in Chrome).
2. In Chrome, tap the menu (**⋮**) → **Add to Home screen** → **Create shortcut** (e.g., *"AI Dashboard"*).
3. Now you have a dedicated icon on your Android home screen to inspect traces, daily/monthly budget spend, and manage HITL Always-Approve rules whenever the server is running.

---

## 8. Pulling Updates Anytime

Whenever you push new changes to GitHub from your PC:
- Tap **`AI-Update`** in your Termux:Widget, **or**
- Run in Termux:
  ```bash
  bash ~/ai-voice-assistant/scripts/termux/update-assistant.sh
  ```

Your `backend/.env` and SQLite database (`backend/data/assistant.db`) are gitignored and remain untouched across updates.

---

## Troubleshooting

- **`ffmpeg` conversion errors:** Verify `ffmpeg -version` works in Termux. On Android, the backend automatically uses system `ffmpeg` (and you can also force a path with `FFMPEG_PATH=/data/data/com.termux/files/usr/bin/ffmpeg` in `backend/.env`).
- **Node.js `node:sqlite` error:** Run `node -v`. If below v22, run `pkg upgrade nodejs`.
- **Android kills the server after screen-off:** Make sure Termux is set to **Unrestricted** battery mode in Android Settings, and check that `start-assistant.sh` ran `termux-wake-lock`.
- **Watch says "Could not reach backend server":** Tap `AI-Status` to confirm the server is running and verify `Backend URL` in Zepp Settings is `http://127.0.0.1:8080` (not `https://`).
- **View raw stdout/stderr errors:** Check `tail -n 50 ~/ai-voice-assistant/backend/logs/termux-stdout.log`.
