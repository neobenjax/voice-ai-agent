import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

export interface AppConfig {
  host: string;
  port: number;
  nodeEnv: string;
  appAuthToken: string;
  publicBaseUrl: string;
  dataDir: string;
  logDir: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  ffmpegPath: string;
  geminiApiKey: string;
  geminiModel: string;
  geminiTtsModel: string;
  geminiTtsVoice: string;
  priceInputPer1MUsd: number;
  priceOutputPer1MUsd: number;
  priceTtsPer1MCharsUsd: number;
  dailyBudgetUsd: number;
  monthlyBudgetUsd: number;
  budgetHardStop: boolean;
  maxAudioDurationSec: number;
  ttsBitrate: string;
  userTimezone: string;
  googleClientId: string;
  googleClientSecret: string;
  googleRedirectUri: string;
}

function parseNumber(val: string | undefined, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function parseBool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined) return fallback;
  return val.toLowerCase() === 'true' || val === '1';
}

export function loadConfig(): AppConfig {
  const cwd = process.cwd();
  return {
    host: (process.env.HOST || '0.0.0.0').trim() || '0.0.0.0',
    port: parseNumber(process.env.PORT, 8080),
    nodeEnv: process.env.NODE_ENV || 'development',
    appAuthToken: process.env.APP_AUTH_TOKEN || 'dev-token-change-me',
    publicBaseUrl: (process.env.PUBLIC_BASE_URL || 'http://localhost:8080').replace(/\/+$/, ''),
    dataDir: path.resolve(cwd, process.env.DATA_DIR || './data'),
    logDir: path.resolve(cwd, process.env.LOG_DIR || './logs'),
    logLevel: (process.env.LOG_LEVEL as AppConfig['logLevel']) || 'info',
    ffmpegPath: (process.env.FFMPEG_PATH || '').trim(),
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    geminiTtsModel: process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-lite-tts',
    geminiTtsVoice: process.env.GEMINI_TTS_VOICE || 'Kore',
    priceInputPer1MUsd: parseNumber(process.env.PRICE_INPUT_PER_1M_USD, 0.30),
    priceOutputPer1MUsd: parseNumber(process.env.PRICE_OUTPUT_PER_1M_USD, 2.50),
    priceTtsPer1MCharsUsd: parseNumber(process.env.PRICE_TTS_PER_1M_CHARS_USD, 16.00),
    dailyBudgetUsd: parseNumber(process.env.DAILY_BUDGET_USD, 1.00),
    monthlyBudgetUsd: parseNumber(process.env.MONTHLY_BUDGET_USD, 10.00),
    budgetHardStop: parseBool(process.env.BUDGET_HARD_STOP, true),
    maxAudioDurationSec: parseNumber(process.env.MAX_AUDIO_DURATION_SEC, 60),
    ttsBitrate: process.env.TTS_BITRATE || '48k',
    userTimezone: process.env.USER_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    googleRedirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8080/auth/google/callback',
  };
}
