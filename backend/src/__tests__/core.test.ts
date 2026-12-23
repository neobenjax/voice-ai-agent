import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { HitlEngine } from '../agent/hitlEngine';
import { AppConfig } from '../config';
import { wrapZeppOpusToOgg } from '../audio/zeppOpusToOgg';

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 8080,
    nodeEnv: 'test',
    appAuthToken: 'test-token',
    publicBaseUrl: 'http://localhost:8080',
    dataDir: '.',
    logDir: '.',
    logLevel: 'error',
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
    userTimezone: 'America/New_York',
    googleClientId: '',
    googleClientSecret: '',
    googleRedirectUri: 'http://localhost:8080/auth/google/callback',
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
  });
});
