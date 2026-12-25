import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import {
  isPronunciationQuery,
  LeanGeminiSttClient,
  LocalWhisperRunner,
  SttService,
} from '../audio/sttProvider';
import { createDashboardRoute } from '../routes/usageRoutes';

function makeDeps(overrides: Partial<ReturnType<typeof loadConfig>> = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amazfit-stt-dash-test-'));
  const config = {
    ...loadConfig(),
    dataDir: tmpDir,
    logDir: tmpDir,
    geminiApiKey: 'test-key',
    sttProvider: 'auto' as const,
    dailyBudgetUsd: 1.0,
    monthlyBudgetUsd: 10.0,
    budgetHardStop: true,
    ...overrides,
  };
  const logger = new Logger(tmpDir, 'error');
  const store = new AppStore(':memory:');
  const usageTracker = new UsageTracker(store, config, logger);
  return { config, logger, store, usageTracker };
}

describe('SttService Cost-First Voice Fast-Path', () => {
  it('detects pronunciation coaching queries so raw WAV audio is preserved for Gemini', () => {
    expect(isPronunciationQuery('Did I pronounce bonjour correctly?')).toBe(true);
    expect(isPronunciationQuery('¿Lo dije bien en francés?')).toBe(true);
    expect(isPronunciationQuery('Check my pronunciation of croissant')).toBe(true);
    expect(isPronunciationQuery('How to say Merry Christmas in French?')).toBe(false);
    expect(isPronunciationQuery('Convert 5 feet 10 to centimeters')).toBe(false);
  });

  it('uses local whisper-cli ($0.00, 0 tokens) first when available and records free_stt', async () => {
    const { config, logger, store, usageTracker } = makeDeps();
    const mockWhisper: LocalWhisperRunner = {
      isAvailable: () => true,
      transcribeWav: vi.fn(async () => 'how to say merry Christmas in French?'),
    };
    const mockGeminiStt: LeanGeminiSttClient = {
      transcribeAudio: vi.fn(async () => ({
        text: 'SHOULD_NOT_CALL',
        promptTokens: 150,
        outputTokens: 12,
        thinkingTokens: 0,
      })),
    };

    const stt = new SttService(config, usageTracker, logger, mockWhisper, mockGeminiStt);
    expect(stt.getActiveMode()).toBe('whisper_cli');

    const res = await stt.transcribe(Buffer.from('RIFF0000WAVE'), 'audio/wav', {
      traceId: 'trace-whisper-1',
      sessionId: 'sess-1',
    });

    expect(res).toEqual({
      text: 'how to say merry Christmas in French?',
      provider: 'whisper_cli',
    });
    expect(mockGeminiStt.transcribeAudio).not.toHaveBeenCalled();
    expect(usageTracker.getSummary().daily.estimated_cost_usd).toBe(0);
    const traces = usageTracker.getRecentTraces(5);
    expect(traces[0].event_type).toBe('free_stt');
    expect(traces[0].model_or_tool).toBe('whisper-cli');
    store.close();
  });

  it('falls back to schema-free lean Gemini STT (~150 tokens) when whisper-cli is unavailable', async () => {
    const { config, logger, store, usageTracker } = makeDeps();
    const mockWhisper: LocalWhisperRunner = {
      isAvailable: () => false,
      transcribeWav: vi.fn(async () => null),
    };
    const mockGeminiStt: LeanGeminiSttClient = {
      transcribeAudio: vi.fn(async () => ({
        text: 'what does a double double mean in Canadian slang?',
        promptTokens: 148,
        outputTokens: 11,
        thinkingTokens: 0,
      })),
    };

    const stt = new SttService(config, usageTracker, logger, mockWhisper, mockGeminiStt);
    expect(stt.getActiveMode()).toBe('gemini_lite');

    const res = await stt.transcribe(Buffer.from('RIFF0000WAVE'), 'audio/wav', {
      traceId: 'trace-gmini-1',
      sessionId: 'sess-2',
    });

    expect(res).toEqual({
      text: 'what does a double double mean in Canadian slang?',
      provider: 'gemini_lite',
    });
    expect(mockGeminiStt.transcribeAudio).toHaveBeenCalledTimes(1);
    const traces = usageTracker.getRecentTraces(5);
    expect(traces[0].model_or_tool).toContain(':stt');
    expect(traces[0].prompt_tokens).toBe(148);
    store.close();
  });

  it('returns null immediately when STT_PROVIDER=off', async () => {
    const { config, logger, store, usageTracker } = makeDeps({ sttProvider: 'off' });
    const stt = new SttService(config, usageTracker, logger);
    expect(stt.getActiveMode()).toBe('off');
    const res = await stt.transcribe(Buffer.from('RIFF0000WAVE'), 'audio/wav', {
      traceId: 'trace-off-1',
      sessionId: 'sess-3',
    });
    expect(res).toBeNull();
    store.close();
  });
});

describe('Dashboard Event-Thread Grouping & Universal TTS Audio Player', () => {
  it('renders grouped thread logic and playable audio for both free_tts and gemini_tts', async () => {
    const { store, usageTracker } = makeDeps();
    const app = express();
    app.use('/dashboard', createDashboardRoute(usageTracker, store));

    const server = app.listen(0);
    const port = (server.address() as { port: number }).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/dashboard`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('groupTracesByThread');
      expect(html).toContain('renderThreadGroup');
      expect(html).toContain("t.event_type === 'gemini_tts' || t.event_type === 'free_tts'");
      expect(html).toContain('tr.thread-header');
      expect(html).toContain('tr.thread-step');
    } finally {
      server.close();
      store.close();
    }
  });
});
