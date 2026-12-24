# Google OAuth 2.0 & Gemini API Setup Guide

This guide walks you through creating the **Google Cloud OAuth 2.0 credentials** (for Calendar, Drive, Docs, Sheets, and Gmail) and obtaining your **Gemini API key** for personal single-user use.

---

## Part 1: Get a Gemini API Key (Google AI Studio)

1. Go to [Google AI Studio](https://aistudio.google.com/apikey).
2. Sign in with your personal Google account.
3. Click **Create API key** (you can attach it to a new or existing Google Cloud project).
4. Copy the key and save it as `GEMINI_API_KEY` in `backend/.env`.
5. Confirm your preferred models on [Google AI Studio Models](https://aistudio.google.com/docs/models):
   - Default main model in `.env`: `GEMINI_MODEL=gemini-3.5-flash-lite`
   - Default TTS model in `.env`: `GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts`

> **Tip:** In Google Cloud Billing, you can also set a Google Cloud Budget Alert on the project as a second layer of protection alongside the app's built-in `DAILY_BUDGET_USD` / `MONTHLY_BUDGET_USD` guardrails.

---

## Part 2: Create Google Cloud Project & Enable Workspace APIs

1. Open the [Google Cloud Console](https://console.cloud.google.com/).
2. Create a new project (e.g., `amazfit-ai-assistant`) or select the same project created in Part 1.
3. In the left menu, go to **APIs & Services → Library**, search for, and **Enable** each of the following 6 APIs:
   - **Google Calendar API**
   - **Google Drive API**
   - **Google Docs API**
   - **Google Sheets API**
   - **Google Slides API**
   - **Gmail API**

---

## Part 3: Configure the OAuth Consent Screen (Personal / Testing Mode)

1. Go to **APIs & Services → OAuth consent screen** (or **Google Auth Platform → Branding / Audience**).
2. Choose **External** as the User Type (required for personal `@gmail.com` accounts) and click **Create**.
3. Fill in the required fields:
   - **App name:** `Amazfit AI Voice Assistant`
   - **User support email:** your Gmail address
   - **Developer contact email:** your Gmail address
4. **Scopes:** Add the following scopes (the backend also requests them automatically during login):
   - `https://www.googleapis.com/auth/calendar`
   - `https://www.googleapis.com/auth/drive`
   - `https://www.googleapis.com/auth/documents`
   - `https://www.googleapis.com/auth/spreadsheets`
   - `https://www.googleapis.com/auth/presentations`
   - `https://www.googleapis.com/auth/gmail.modify`
5. **Test Users (Important!):**
   - Keep the app in **Testing** publishing status (no Google verification review required for personal use).
   - Under **Test users**, click **+ Add users** and add your personal Gmail address.

> **Note about Testing Mode:** Refresh tokens for apps in Google OAuth "Testing" mode expire after 7 days unless the app is published, or you can simply re-click `/auth/google` once a week (takes 5 seconds). When ready for long-term unattended use, you can publish to Production (for personal use, you'll just click "Advanced → Continue" once during login).

---

## Part 4: Create OAuth 2.0 Client ID

1. Go to **APIs & Services → Credentials** (or **Google Auth Platform → Clients**).
2. Click **+ Create Credentials → OAuth client ID**.
3. Select Application type: **Web application**.
4. Name: `Amazfit Assistant Backend`.
5. Under **Authorized redirect URIs**, add:
   - For local development:
     ```text
     http://localhost:8080/auth/google/callback
     ```
   - When you deploy to Google Cloud Run (later), also add:
     ```text
     https://<your-cloud-run-service-url>/auth/google/callback
     ```
6. Click **Create**.
7. Copy the **Client ID** and **Client Secret** into `backend/.env`:
   ```env
   GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-your-client-secret
   GOOGLE_REDIRECT_URI=http://localhost:8080/auth/google/callback
   ```

---

## Part 5: Authorize Your Account

1. Start the backend (`npm run dev` in `backend/`).
2. Open `http://localhost:8080/auth/google` in your browser.
3. Sign in with your Google account and grant the requested permissions.
4. You will see a confirmation message (`Google account connected successfully`). Your refresh token is stored locally in `backend/data/assistant.db` and automatically refreshed when needed.
