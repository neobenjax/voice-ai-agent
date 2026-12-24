import http from 'http';
import express from 'express';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { HitlEngine } from '../agent/hitlEngine';
import { AppConfig, loadConfig } from '../config';
import { resolveFfmpegPath } from '../audio/audioPipeline';
import { wrapZeppOpusToOgg, extractOggToZeppOpus } from '../audio/zeppOpusToOgg';
import { createDashboardRoute, createUsageRoutes } from '../routes/usageRoutes';
import { createHitlRoutes } from '../routes/hitlRoutes';

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    host: '127.0.0.1',
    port: 8080,
    nodeEnv: 'test',
    appAuthToken: 'test-token',
    publicBaseUrl: 'http://localhost:8080',
    dataDir: '.',
    logDir: '.',
    logLevel: 'error',
    ffmpegPath: '',
    geminiApiKey: 'test-key',
    geminiModel: 'gemini-3.5-flash-lite',
    geminiTtsModel: 'gemini-3.8-flash-lite-tts',
    geminiTtsVoice: 'Kore',
    priceInputPer1MUsd: 0.3,
    priceOutputPer1MUsd: 2.5,
    priceTtsPer1MCharsUsd: 16.0,
    dailyBudgetUsd: 0.01,
    monthlyBudgetUsd: 1.0,
    budgetHardStop: true,
    maxAudioDurationSec: 60,
    ttsBitrate: '48k',
    maxWatchReplyChars: 500,
    maxTtsChars: 260,
    userTimezone: 'America/New_York',
    googleClientId: '',
    googleClientSecret: '',
    googleRedirectUri: 'http://localhost:8080/auth/google/callback',
    cacheEnabled: true,
    cacheReadToolTtlSec: 180,
    cacheWebSearchTtlSec: 1800,
    cacheQueryTtlSec: 300,
    driveTrackerFolderName: 'AI Assistant',
    driveTrackerSheetName: 'AI Assistant Tracker',
    mcpConfigPath: '',
    mcpMaxStdioServers: 2,
    ...overrides,
  };
}

describe('HITL Engine', () => {
  let store: AppStore;
  let hitl: HitlEngine;

  beforeEach(() => {
    store = new AppStore(':memory:');
    hitl = new HitlEngine(store, new Logger(null, 'error'));
  });

  afterEach(() => {
    store.close();
  });

  it('requires confirmation by default for a tool call', () => {
    const check = hitl.evaluateToolCall({
      sessionId: 's1',
      traceId: 't1',
      toolName: 'sheets_append_row',
      args: { spreadsheetId: 'abc', spreadsheetTitle: 'Groceries', range: 'A:B', values: ['Sugar'] },
    });

    expect(check.requiresApproval).toBe(true);
    expect(check.pendingAction?.allow_always_approve).toBe(1);
    expect(check.pendingAction?.summary).toContain('Sugar');
  });

  it('persists Always Approve for non-harmful recurring tools and skips future prompts', () => {
    const first = hitl.evaluateToolCall({
      sessionId: 's1',
      traceId: 't1',
      toolName: 'sheets_append_row',
      args: { spreadsheetId: 'abc', range: 'A:B', values: ['Sugar'] },
    });
    expect(first.requiresApproval).toBe(true);

    const resolved = hitl.resolveDecision(first.pendingAction!.action_id, 'always_approve');
    expect(resolved.shouldExecute).toBe(true);

    const second = hitl.evaluateToolCall({
      sessionId: 's1',
      traceId: 't2',
      toolName: 'sheets_append_row',
      args: { spreadsheetId: 'abc', range: 'A:B', values: ['Milk'] },
    });
    expect(second.requiresApproval).toBe(false);
  });

  it('never saves Always Approve for high-risk tools like gmail_send_email', () => {
    const first = hitl.evaluateToolCall({
      sessionId: 's1',
      traceId: 't1',
      toolName: 'gmail_send_email',
      args: { to: 'alex@example.com', subject: 'Hi', body: 'Hello' },
    });
    expect(first.requiresApproval).toBe(true);
    expect(first.pendingAction?.allow_always_approve).toBe(0);

    // Even if client sends always_approve, it executes once and does NOT create a saved rule
    const resolved = hitl.resolveDecision(first.pendingAction!.action_id, 'always_approve');
    expect(resolved.shouldExecute).toBe(true);
    expect(store.getHitlRule('gmail_send_email')).toBeNull();

    const second = hitl.evaluateToolCall({
      sessionId: 's1',
      traceId: 't2',
      toolName: 'gmail_send_email',
      args: { to: 'alex@example.com', subject: 'Follow up', body: 'Hello again' },
    });
    expect(second.requiresApproval).toBe(true);
  });

  it('cancels pending action when user chooses cancel', () => {
    const check = hitl.evaluateToolCall({
      sessionId: 's1',
      traceId: 't1',
      toolName: 'docs_create_draft',
      args: { title: 'Proposal XYZ', content: 'Draft...' },
    });
    const resolved = hitl.resolveDecision(check.pendingAction!.action_id, 'cancel');
    expect(resolved.shouldExecute).toBe(false);
    expect(resolved.action.status).toBe('cancelled');
  });
});

describe('UsageTracker & Budget Guardrails', () => {
  let store: AppStore;
  let tracker: UsageTracker;

  beforeEach(() => {
    store = new AppStore(':memory:');
    tracker = new UsageTracker(store, makeTestConfig({ dailyBudgetUsd: 0.01 }), new Logger(null, 'error'));
  });

  afterEach(() => {
    store.close();
  });

  it('calculates Gemini token cost and enforces daily budget hard stop', () => {
    expect(tracker.checkBudget('t1', 's1').allowed).toBe(true);

    // Record usage exceeding $0.01 (e.g., 5,000 output tokens @ $2.50/1M = $0.0125)
    const cost = tracker.recordGeminiCall({
      traceId: 't1',
      sessionId: 's1',
      model: 'gemini-3.5-flash-lite',
      promptTokens: 1000,
      outputTokens: 5000,
      latencyMs: 320,
      status: 'ok',
    });

    expect(cost).toBeGreaterThan(0.01);

    const budgetAfter = tracker.checkBudget('t2', 's1');
    expect(budgetAfter.allowed).toBe(false);
    expect(budgetAfter.reason).toContain('Daily budget limit');

    const traces = tracker.getRecentTraces(10);
    expect(traces.some((e) => e.event_type === 'budget_blocked')).toBe(true);
  });
});

describe('Zepp OS opus_demo to Ogg/Opus wrapper', () => {
  it('wraps valid opus_demo length-prefixed frames into an OggS container with OpusHead and OpusTags', () => {
    const fakeOpusPacket = Buffer.from([0x78, 0x01, 0x02, 0x03, 0x04]); // 20ms SILK frame
    const frameHeader = Buffer.alloc(8);
    frameHeader.writeUInt32BE(fakeOpusPacket.length, 0);
    frameHeader.writeUInt32BE(0x12345678, 4);
    const zeppOpus = Buffer.concat([frameHeader, fakeOpusPacket, frameHeader, fakeOpusPacket]);

    const ogg = wrapZeppOpusToOgg(zeppOpus, 16000, 1);
    expect(ogg).not.toBeNull();
    expect(ogg!.subarray(0, 4).toString('ascii')).toBe('OggS');
    expect(ogg!.includes(Buffer.from('OpusHead'))).toBe(true);
    expect(ogg!.includes(Buffer.from('OpusTags'))).toBe(true);

    // Round-trip back to Zepp OS native opus_demo format for watch speaker playback
    const roundTrip = extractOggToZeppOpus(ogg!);
    expect(roundTrip).not.toBeNull();
    expect(roundTrip!.readUInt32BE(0)).toBe(fakeOpusPacket.length);
    expect(roundTrip!.subarray(8, 8 + fakeOpusPacket.length).equals(fakeOpusPacket)).toBe(true);
  });
});

describe('Dashboard Improvements — HITL Rule Revocation & Trace Filtering', () => {
  let store: AppStore;
  let tracker: UsageTracker;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    store = new AppStore(':memory:');
    const config = makeTestConfig();
    const logger = new Logger(null, 'error');
    tracker = new UsageTracker(store, config, logger);

    const app = express();
    app.use(express.json());
    app.use('/api/hitl', createHitlRoutes(config, store, {} as any, {} as any, logger));
    app.use('/api/usage', createUsageRoutes(tracker, store));
    app.use('/dashboard', createDashboardRoute(tracker, store));

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  });

  it('revokes individual HITL Always-Approve rules and resets all rules via API', async () => {
    store.setHitlRule('sheets_append_row', 'always_approve');
    store.setHitlRule('calendar_create_event', 'always_approve');
    store.setHitlRule('docs_create_draft', 'always_approve');

    // Revoke single rule
    const revokeRes = await fetch(`${baseUrl}/api/hitl/rules/sheets_append_row`, {
      method: 'DELETE',
    });
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toEqual({ deleted: true, toolName: 'sheets_append_row' });
    expect(store.listHitlRules().map((r) => r.tool_name)).toEqual([
      'calendar_create_event',
      'docs_create_draft',
    ]);

    // Reset all remaining rules
    const resetRes = await fetch(`${baseUrl}/api/hitl/rules`, { method: 'DELETE' });
    expect(resetRes.status).toBe(200);
    expect(await resetRes.json()).toEqual({ deletedCount: 2 });
    expect(store.listHitlRules()).toHaveLength(0);
  });

  it('filters usage traces by ISO date range and limit', async () => {
    const baseEvent = {
      session_id: 's1',
      event_type: 'gemini_chat' as const,
      model_or_tool: 'gemini-3.5-flash-lite',
      prompt_tokens: 100,
      output_tokens: 50,
      thinking_tokens: 0,
      tts_chars: 0,
      audio_bytes_in: 0,
      audio_bytes_out: 0,
      latency_ms: 120,
      estimated_cost_usd: 0.0001,
      status: 'ok' as const,
      detail: null,
    };

    store.recordUsageEvent({ ...baseEvent, trace_id: 'day1-a', created_at: '2026-12-21T10:00:00.000Z' });
    store.recordUsageEvent({ ...baseEvent, trace_id: 'day2-a', created_at: '2026-12-22T09:00:00.000Z' });
    store.recordUsageEvent({ ...baseEvent, trace_id: 'day2-b', created_at: '2026-12-22T15:00:00.000Z' });
    store.recordUsageEvent({ ...baseEvent, trace_id: 'day3-a', created_at: '2026-12-23T08:00:00.000Z' });

    // Filter to day 2 only
    const day2Res = await fetch(
      `${baseUrl}/api/usage/traces?from=${encodeURIComponent('2026-12-22T00:00:00.000Z')}&to=${encodeURIComponent('2026-12-23T00:00:00.000Z')}&limit=all`
    );
    expect(day2Res.status).toBe(200);
    const day2Body = (await day2Res.json()) as { traces: Array<{ trace_id: string }>; count: number };
    expect(day2Body.count).toBe(2);
    expect(day2Body.traces.map((t) => t.trace_id)).toEqual(['day2-b', 'day2-a']);

    // Combine date range + limit=1
    const limitedRes = await fetch(
      `${baseUrl}/api/usage/traces?from=${encodeURIComponent('2026-12-22T00:00:00.000Z')}&to=${encodeURIComponent('2026-12-23T00:00:00.000Z')}&limit=1`
    );
    expect(limitedRes.status).toBe(200);
    const limitedBody = (await limitedRes.json()) as { traces: Array<{ trace_id: string }>; count: number };
    expect(limitedBody.count).toBe(1);
    expect(limitedBody.traces[0].trace_id).toBe('day2-b');

    // Invalid timestamp returns 400
    const badRes = await fetch(`${baseUrl}/api/usage/traces?from=not-a-date`);
    expect(badRes.status).toBe(400);
  });

  it('renders dashboard HTML with HITL rule controls and Today-default trace filters', async () => {
    store.setHitlRule('sheets_append_row', 'always_approve');
    const res = await fetch(`${baseUrl}/dashboard?token=test-token`);
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).toContain('id="reset-all-rules-btn"');
    expect(html).toContain('revoke-rule-btn');
    expect(html).toContain('data-tool="sheets_append_row"');
    expect(html).toContain('id="trace-day-filter"');
    expect(html).toContain('<option value="today" selected>Today</option>');
    expect(html).toContain('id="trace-limit-filter"');
    expect(html).toContain('id="trace-date-input"');
  });
});

describe('Android Termux Compatibility — ffmpeg & host config', () => {
  it('prefers explicit FFMPEG_PATH over everything else', () => {
    const bin = resolveFfmpegPath({
      explicitPath: '/data/data/com.termux/files/usr/bin/ffmpeg',
      platform: 'android',
      hasSystemFfmpeg: () => true,
      loadStaticFfmpeg: () => '/fake/static/ffmpeg',
    });
    expect(bin).toBe('/data/data/com.termux/files/usr/bin/ffmpeg');
  });

  it('uses system ffmpeg on Android without loading ffmpeg-static', () => {
    let staticCalled = false;
    const bin = resolveFfmpegPath({
      explicitPath: '',
      platform: 'android',
      hasSystemFfmpeg: () => false,
      loadStaticFfmpeg: () => {
        staticCalled = true;
        return '/fake/static/ffmpeg';
      },
    });
    expect(bin).toBe('ffmpeg');
    expect(staticCalled).toBe(false);
  });

  it('falls back to ffmpeg-static on non-Android when system ffmpeg is absent', () => {
    const bin = resolveFfmpegPath({
      explicitPath: '',
      platform: 'win32',
      hasSystemFfmpeg: () => false,
      loadStaticFfmpeg: () => 'C:\\fake\\ffmpeg.exe',
    });
    expect(bin).toBe('C:\\fake\\ffmpeg.exe');
  });

  it('loads HOST and FFMPEG_PATH from environment variables', () => {
    const prevHost = process.env.HOST;
    const prevFfmpeg = process.env.FFMPEG_PATH;
    try {
      process.env.HOST = '127.0.0.1';
      process.env.FFMPEG_PATH = '/usr/bin/ffmpeg';
      const cfg = loadConfig();
      expect(cfg.host).toBe('127.0.0.1');
      expect(cfg.ffmpegPath).toBe('/usr/bin/ffmpeg');
    } finally {
      if (prevHost === undefined) delete process.env.HOST;
      else process.env.HOST = prevHost;
      if (prevFfmpeg === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = prevFfmpeg;
    }
  });
});
