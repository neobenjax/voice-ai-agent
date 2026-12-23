import { Router } from 'express';
import { GoogleOAuthManager } from '../auth/googleOAuth';
import { Logger } from '../observability/logger';

export function createAuthRoutes(oauth: GoogleOAuthManager, logger: Logger): Router {
  const router = Router();

  router.get('/google', (_req, res) => {
    if (!oauth.isConfigured()) {
      res.status(500).send(
        '<h2>Google OAuth Not Configured</h2><p>Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend/.env. See docs/google-oauth-setup.md.</p>'
      );
      return;
    }
    res.redirect(oauth.getAuthUrl());
  });

  router.get('/google/callback', async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code) {
      res.status(400).send('Missing OAuth authorization code.');
      return;
    }
    try {
      await oauth.handleCallback(code);
      res.send(`<!doctype html>
<html><body style="font-family:system-ui;padding:32px;background:#0f172a;color:#f8fafc">
  <h2>Google Account Connected</h2>
  <p>Your Amazfit Balance AI Assistant is now authorized to access Google Calendar, Drive, Docs, Sheets, and Gmail.</p>
  <p>You can close this tab or open <a href="/dashboard" style="color:#38bdf8">/dashboard</a>.</p>
</body></html>`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('Google OAuth callback failed', { error: msg });
      res.status(500).send(`OAuth failed: ${msg}`);
    }
  });

  router.get('/status', (_req, res) => {
    res.json({
      configured: oauth.isConfigured(),
      authorized: oauth.isAuthorized(),
    });
  });

  return router;
}
