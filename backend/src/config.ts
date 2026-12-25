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
  maxWatchReplyChars: number;
  maxTtsChars: number;
  userTimezone: string;
  googleClientId: string;
  googleClientSecret: string;
  googleRedirectUri: string;
  cacheEnabled: boolean;
  cacheReadToolTtlSec: number;
  cacheWebSearchTtlSec: number;
  cacheQueryTtlSec: number;
  driveTrackerFolderName: string;
  driveTrackerSheetName: string;
  mcpConfigPath: string;
  mcpMaxStdioServers: number;
  ttsProvider: 'auto' | 'edge' | 'gemini';
  sttProvider: 'auto' | 'whisper_cli' | 'gemini_lite' | 'off';
  whisperCliPath: string;
  whisperModelPath: string;
  translateDefaultFrench: string;
  translateDefaultSpanish: string;
  translateDefaultEnglish: string;
  translateCacheTtlSec: number;
  translateFreeApiEnabled: boolean;
}

function parseNumber(val: string | undefined, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function parseBool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined) return fallback;
  return val.toLowerCase() === 'true' || val === '1';
}

function parseTtsProvider(val: string | undefined): 'auto' | 'edge' | 'gemini' {
  const norm = (val || '').trim().toLowerCase();
  if (norm === 'edge' || norm === 'gemini' || norm === 'auto') {
    return norm;
  }
  return 'auto';
}

function parseSttProvider(val: string | undefined): 'auto' | 'whisper_cli' | 'gemini_lite' | 'off' {
  const norm = (val || '').trim().toLowerCase();
  if (norm === 'auto' || norm === 'whisper_cli' || norm === 'gemini_lite' || norm === 'off') {
    return norm;
  }
  return 'auto';
}

export function loadConfig(): AppConfig {
  const cwd = process.cwd();
  const defaultMaxStdio = process.platform === 'android' ? 2 : 5;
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
    maxWatchReplyChars: parseNumber(process.env.MAX_WATCH_REPLY_CHARS, 500),
    maxTtsChars: parseNumber(process.env.MAX_TTS_CHARS, 260),
    userTimezone: process.env.USER_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    googleRedirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8080/auth/google/callback',
    cacheEnabled: parseBool(process.env.CACHE_ENABLED, true),
    cacheReadToolTtlSec: parseNumber(process.env.CACHE_READ_TOOL_TTL_SEC, 180),
    cacheWebSearchTtlSec: parseNumber(process.env.CACHE_WEB_SEARCH_TTL_SEC, 1800),
    cacheQueryTtlSec: parseNumber(process.env.CACHE_QUERY_TTL_SEC, 300),
    driveTrackerFolderName: (process.env.DRIVE_TRACKER_FOLDER_NAME || 'AI Assistant').trim() || 'AI Assistant',
    driveTrackerSheetName: (process.env.DRIVE_TRACKER_SHEET_NAME || 'AI Assistant Tracker').trim() || 'AI Assistant Tracker',
    mcpConfigPath: (process.env.MCP_CONFIG_PATH || '').trim(),
    mcpMaxStdioServers: parseNumber(process.env.MCP_MAX_STDIO_SERVERS, defaultMaxStdio),
    ttsProvider: parseTtsProvider(process.env.TTS_PROVIDER),
    sttProvider: parseSttProvider(process.env.STT_PROVIDER),
    whisperCliPath: (process.env.WHISPER_CLI_PATH || '').trim(),
    whisperModelPath: (process.env.WHISPER_MODEL_PATH || '').trim(),
    translateDefaultFrench: (process.env.TRANSLATE_DEFAULT_FRENCH || 'fr-CA').trim() || 'fr-CA',
    translateDefaultSpanish: (process.env.TRANSLATE_DEFAULT_SPANISH || 'es-MX').trim() || 'es-MX',
    translateDefaultEnglish: (process.env.TRANSLATE_DEFAULT_ENGLISH || 'en-CA').trim() || 'en-CA',
    translateCacheTtlSec: parseNumber(process.env.TRANSLATE_CACHE_TTL_SEC, 60 * 60 * 24 * 30),
    translateFreeApiEnabled: parseBool(process.env.TRANSLATE_FREE_API_ENABLED, true),
  };
}
