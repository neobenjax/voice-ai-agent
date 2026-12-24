import { google } from 'googleapis';
import { AppConfig } from '../config';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';

export type GoogleOAuthClient = InstanceType<typeof google.auth.OAuth2>;

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/presentations',
  'https://www.googleapis.com/auth/gmail.modify',
];

const PROVIDER_KEY = 'google_workspace';

export class GoogleOAuthManager {
  constructor(
    private config: AppConfig,
    private store: AppStore,
    private logger: Logger
  ) {}

  isConfigured(): boolean {
    return Boolean(this.config.googleClientId && this.config.googleClientSecret);
  }

  createClient(): GoogleOAuthClient {
    return new google.auth.OAuth2(
      this.config.googleClientId,
      this.config.googleClientSecret,
      this.config.googleRedirectUri
    );
  }

  getAuthUrl(): string {
    const client = this.createClient();
    return client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: GOOGLE_SCOPES,
    });
  }

  async handleCallback(code: string): Promise<void> {
    const client = this.createClient();
    const { tokens } = await client.getToken(code);
    this.store.saveOAuthTokens(PROVIDER_KEY, {
      access_token: tokens.access_token ?? null,
      refresh_token: tokens.refresh_token ?? null,
      expiry_date: tokens.expiry_date ?? null,
      scope: tokens.scope ?? null,
      token_type: tokens.token_type ?? null,
    });
    this.store.clearAllCache();
    this.logger.info('Google OAuth tokens saved successfully (cache cleared)');
  }

  isAuthorized(): boolean {
    const saved = this.store.getOAuthTokens(PROVIDER_KEY);
    return Boolean(saved && (saved.refresh_token || saved.access_token));
  }

  async getAuthorizedClient(): Promise<GoogleOAuthClient> {
    const saved = this.store.getOAuthTokens(PROVIDER_KEY);
    if (!saved || (!saved.refresh_token && !saved.access_token)) {
      throw new Error(
        'Google account is not connected. Open /auth/google in your browser to authorize access.'
      );
    }

    const client = this.createClient();
    client.setCredentials({
      access_token: saved.access_token ?? undefined,
      refresh_token: saved.refresh_token ?? undefined,
      expiry_date: saved.expiry_date ?? undefined,
      scope: saved.scope ?? undefined,
      token_type: saved.token_type ?? undefined,
    });

    // Persist refreshed tokens automatically
    client.on('tokens', (tokens) => {
      this.store.saveOAuthTokens(PROVIDER_KEY, {
        access_token: tokens.access_token ?? null,
        refresh_token: tokens.refresh_token ?? null,
        expiry_date: tokens.expiry_date ?? null,
        scope: tokens.scope ?? null,
        token_type: tokens.token_type ?? null,
      });
      this.logger.info('Google OAuth access token auto-refreshed');
    });

    return client;
  }
}
