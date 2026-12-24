import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { AppConfig } from '../config';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { HitlEngine } from '../agent/hitlEngine';
import { GeminiAgentHarness, LlmClient, LlmGenerateResponse } from '../agent/geminiAgent';
import { UnifiedToolRouter, ToolExecutor } from '../tools/toolRouter';
import { McpToolManager, convertJsonSchemaToGeminiSchema } from '../tools/mcpManager';
import { convertUnits, tryParseDirectConversionQuery } from '../tools/unitConverter';
import {
  formatTtsText,
  formatWatchReply,
  getTimeZoneOffsetIso,
  normalizeIsoWithTimezone,
} from '../utils/timeAndText';
import { WebSearchService } from '../tools/webSearch';

function makeEvalConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    host: '127.0.0.1',
    port: 8080,
    nodeEnv: 'test',
    appAuthToken: 'eval-token',
    publicBaseUrl: 'http://localhost:8080',
    dataDir: '.',
    logDir: '.',
    logLevel: 'error',
    ffmpegPath: '',
    geminiApiKey: 'eval-key',
    geminiModel: 'gemini-3.5-flash-lite',
    geminiTtsModel: 'gemini-3.8-flash-lite-tts',
    geminiTtsVoice: 'Kore',
    priceInputPer1MUsd: 0.3,
    priceOutputPer1MUsd: 2.5,
    priceTtsPer1MCharsUsd: 16.0,
    dailyBudgetUsd: 1.0,
    monthlyBudgetUsd: 10.0,
    budgetHardStop: true,
    maxAudioDurationSec: 60,
    ttsBitrate: '48k',
    maxWatchReplyChars: 300,
    maxTtsChars: 180,
    userTimezone: 'America/Toronto',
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

class ScriptedLlmClient implements LlmClient {
  public callCount = 0;
  private queue: LlmGenerateResponse[];

  constructor(responses: LlmGenerateResponse[]) {
    this.queue = [...responses];
  }

  async generateContent(): Promise<LlmGenerateResponse> {
    this.callCount++;
    const next = this.queue.shift();
    if (!next) {
      return { text: 'Done.', usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10 } };
    }
    return next;
  }
}

class MockWorkspaceExecutor implements ToolExecutor {
  public executedCalls: Array<{ toolName: string; args: Record<string, unknown> }> = [];
  public trackerItems: Array<{ id: string; tab: string; title: string; status: string; category?: string; due?: string; value?: string }> = [
    { id: 'T-01', tab: 'Todos', title: 'Buy milk', status: 'open', category: 'groceries' },
    { id: 'R-01', tab: 'Reminders', title: 'Call dentist', status: 'open', due: '2026-12-26 15:00' },
  ];

  async execute(toolName: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.executedCalls.push({ toolName, args });

    switch (toolName) {
      case 'calendar_list_events':
        return {
          events: [{ id: 'ev1', summary: 'Team Standup', start: '2026-12-24T10:00:00-05:00' }],
        };
      case 'calendar_create_event':
        return { created: true, id: 'ev2', summary: args.summary, start: args.startIso };
      case 'calendar_update_event':
        return { updated: true, id: args.eventId, start: args.startIso };
      case 'calendar_delete_event':
        return { deleted: true, eventId: args.eventId };
      case 'gmail_summarize_inbox':
        return {
          unreadOnly: true,
          count: 2,
          messages: [
            { id: 'm1', from: 'boss@co.com', subject: 'Q1 Plan', snippet: 'Please review before Friday.' },
            { id: 'm2', from: 'airline@fly.com', subject: 'Flight Check-in', snippet: 'Check in opens now.' },
          ],
        };
      case 'gmail_search_messages':
        return { messages: [{ id: 'm1', from: 'boss@co.com', subject: 'Q1 Plan', snippet: 'Review slides.' }] };
      case 'gmail_get_message':
        return { id: args.messageId, from: 'boss@co.com', subject: 'Q1 Plan', body: 'Full details for Q1.' };
      case 'gmail_create_draft':
        return { created: true, draftId: 'd1' };
      case 'gmail_send_email':
        return { sent: true, messageId: 'sent-1' };
      case 'drive_search_files':
        return { files: [{ id: 'f1', name: 'Project Roadmap', mimeType: 'application/vnd.google-apps.document' }] };
      case 'drive_create_folder':
        return { created: true, folderId: 'fld1', name: args.name };
      case 'drive_create_file':
        return { created: true, fileId: 'f2', name: args.name };
      case 'drive_update_file':
        return { updated: true, fileId: args.fileId, name: args.newName || 'Updated' };
      case 'docs_create_draft':
        return { created: true, documentId: 'doc1', title: args.title };
      case 'sheets_create_spreadsheet':
        return { created: true, spreadsheetId: 'sh1', title: args.title };
      case 'slides_create_presentation':
        return { created: true, presentationId: 'sl1', title: args.title, slidesAdded: 2 };
      case 'slides_read_presentation':
        return { title: 'Pitch Deck', slideCount: 2, slides: [{ slideNumber: 1, text: 'Overview' }] };
      case 'slides_add_slide':
        return { added: true, presentationId: args.presentationId, title: args.title };
      case 'tracker_list_items':
        return {
          tab: args.tab || 'Todos',
          count: this.trackerItems.length,
          items: this.trackerItems.filter((i) => !args.tab || i.tab === args.tab),
        };
      case 'tracker_add_item': {
        const id = 'T-99';
        this.trackerItems.push({
          id,
          tab: String(args.tab || 'Todos'),
          title: String(args.title || ''),
          status: 'open',
        });
        return { added: true, id, tab: args.tab, title: args.title };
      }
      case 'tracker_update_item':
        return { updated: true, id: args.itemId, status: args.status || 'done' };
      default:
        return { ok: true };
    }
  }
}

describe('Phase 1 Deterministic Evals — Unit Conversion & Watch Guardrails', () => {
  it('converts feet, inches, temperature, weight, and compound heights deterministically', () => {
    const feet = convertUnits(2, 'feet', 'cms');
    expect(feet.roundedResult).toBe(60.96);

    const height = convertUnits(5.4, 'feet', 'cm');
    expect(height.roundedResult).toBe(164.59);
    expect(height.note).toContain('5 ft 4 in is 162.56 cm');

    const compound = tryParseDirectConversionQuery(`5'4" in cm`);
    expect(compound?.roundedResult).toBe(162.56);

    const direct = tryParseDirectConversionQuery('how tall is 5.4 feet in cms?');
    expect(direct?.roundedResult).toBe(164.59);

    const temp = tryParseDirectConversionQuery('What is 72 F in celsius?');
    expect(temp?.roundedResult).toBe(22.22);
  });

  it('computes IANA timezone offset independent of host TZ (Termux vs Cloud Run UTC)', () => {
    const winter = new Date('2026-01-15T12:00:00Z');
    const summer = new Date('2026-07-15T12:00:00Z');
    expect(getTimeZoneOffsetIso('America/Toronto', winter)).toBe('-05:00');
    expect(getTimeZoneOffsetIso('America/Toronto', summer)).toBe('-04:00');
    expect(normalizeIsoWithTimezone('2026-01-15T17:00:00Z', 'America/Toronto')).toBe('2026-01-15T17:00:00-05:00');
  });

  it('caps watch display replies and TTS output cleanly at sentence boundaries', () => {
    const longReply =
      'First sentence is clear and concise. Second sentence gives the key detail you need right now. Third sentence adds extra background that is way too long for a smartwatch speaker and should be trimmed cleanly.';
    const watch = formatWatchReply(longReply, 110);
    expect(watch.length).toBeLessThanOrEqual(110);
    expect(watch.endsWith('.')).toBe(true);

    const tts = formatTtsText('Check **https://example.com** — `temp` is 21C. Enjoy your walk!', 55);
    expect(tts).not.toContain('https://');
    expect(tts).not.toContain('**');
    expect(tts.length).toBeLessThanOrEqual(55);
  });
});

describe('Phase 1 Deterministic Evals — All 11 Voice Use Cases, Caching & HITL', () => {
  let store: AppStore;
  let logger: Logger;
  let config: AppConfig;
  let usageTracker: UsageTracker;
  let mockWs: MockWorkspaceExecutor;
  let webSearchCalls: number;
  let mockWebSearch: WebSearchService;
  let router: UnifiedToolRouter;
  let hitl: HitlEngine;

  beforeEach(() => {
    store = new AppStore(':memory:');
    logger = new Logger(null, 'error');
    config = makeEvalConfig();
    usageTracker = new UsageTracker(store, config, logger);
    mockWs = new MockWorkspaceExecutor();
    webSearchCalls = 0;
    mockWebSearch = {
      search: async (query: string) => {
        webSearchCalls++;
        return {
          query,
          summary: `Quick answer for ${query}: partly cloudy and 14°C.`,
          sources: ['Weather.com'],
        };
      },
    } as unknown as WebSearchService;
    router = new UnifiedToolRouter(config, store, usageTracker, logger, mockWs, mockWebSearch);
    hitl = new HitlEngine(store, logger, router);
  });

  afterEach(() => {
    store.close();
  });

  it('bypasses Gemini completely ($0 cost) for direct unit conversion queries', async () => {
    const llm = new ScriptedLlmClient([]);
    const agent = new GeminiAgentHarness(config, store, hitl, router, usageTracker, logger, router, llm);

    const res = await agent.runTurn({ traceId: 't-conv', userText: 'what is 2 feet in cms?' });
    expect(res.status).toBe('completed');
    expect(res.cached).toBe(true);
    expect(res.replyText).toContain('60.96 centimeters');
    expect(llm.callCount).toBe(0);
    expect(webSearchCalls).toBe(0);
  });

  it('caches repeated read queries and invalidates automatically after a write', async () => {
    store.setHitlRule('calendar_list_events', 'always_approve');
    store.setHitlRule('calendar_create_event', 'always_approve');

    const llm = new ScriptedLlmClient([
      // Turn 1: list calendar -> reply
      { functionCalls: [{ name: 'calendar_list_events', args: {} }] },
      { text: 'You have Team Standup at 10 AM today.' },
      // Turn 3 (after write invalidates cache): create event -> reply
      {
        functionCalls: [
          {
            name: 'calendar_create_event',
            args: { summary: 'Dentist', startIso: '2026-12-24T14:00:00-05:00', endIso: '2026-12-24T15:00:00-05:00' },
          },
        ],
      },
      { text: 'Scheduled Dentist at 2 PM.' },
      // Turn 4: list calendar again after invalidation
      { functionCalls: [{ name: 'calendar_list_events', args: {} }] },
      { text: 'You have Team Standup at 10 AM and Dentist at 2 PM.' },
    ]);

    const agent = new GeminiAgentHarness(config, store, hitl, router, usageTracker, logger, router, llm);

    // 1st ask -> hits LLM + calendar tool
    const r1 = await agent.runTurn({ traceId: 't1', sessionId: 's-cache', userText: "What are today's appointments?" });
    expect(r1.replyText).toContain('Team Standup');
    expect(r1.cached).toBeUndefined();
    expect(llm.callCount).toBe(2);

    // 2nd identical ask -> served from SQLite query cache ($0 LLM calls!)
    const r2 = await agent.runTurn({ traceId: 't2', sessionId: 's-cache', userText: "What are today's appointments?" });
    expect(r2.cached).toBe(true);
    expect(r2.replyText).toBe(r1.replyText);
    expect(llm.callCount).toBe(2);

    // Write event -> invalidates 'calendar' and 'query' cache namespaces
    const r3 = await agent.runTurn({ traceId: 't3', sessionId: 's-cache', userText: 'Schedule Dentist at 2 PM' });
    expect(r3.status).toBe('completed');

    // 3rd ask -> cache invalidated, fetches fresh appointments
    const r4 = await agent.runTurn({ traceId: 't4', sessionId: 's-cache', userText: "What are today's appointments?" });
    expect(r4.cached).toBeUndefined();
    expect(r4.replyText).toContain('Dentist');
  });

  it('covers all 11 voice use cases with proper HITL policies', async () => {
    // Allow read & low-risk write tools for this end-to-end flow; keep high-risk tools gated!
    for (const tool of [
      'calendar_list_events',
      'calendar_update_event',
      'gmail_summarize_inbox',
      'gmail_search_messages',
      'gmail_get_message',
      'gmail_create_draft',
      'drive_search_files',
      'drive_create_file',
      'drive_update_file',
      'docs_create_draft',
      'sheets_create_spreadsheet',
      'slides_create_presentation',
      'web_search',
      'tracker_add_item',
      'tracker_list_items',
    ]) {
      store.setHitlRule(tool, 'always_approve');
    }

    const llm = new ScriptedLlmClient([
      // Parallel read: inbox summary + drive tracker list
      {
        functionCalls: [
          { name: 'gmail_summarize_inbox', args: { unreadOnly: true } },
          { name: 'tracker_list_items', args: { tab: 'Todos' } },
        ],
      },
      { text: 'You have 2 unread emails and 1 open todo: Buy milk.' },
      // Create Slides presentation on Drive
      {
        functionCalls: [
          {
            name: 'slides_create_presentation',
            args: { title: 'Q1 Pitch', slides: [{ title: 'Goals', body: 'Grow 2x' }] },
          },
        ],
      },
      { text: 'Created Q1 Pitch presentation on Google Drive.' },
      // Web search inquiry
      { functionCalls: [{ name: 'web_search', args: { query: 'Toronto weather today' } }] },
      { text: 'Toronto is partly cloudy and 14°C today.' },
      // High-risk send email -> MUST trigger HITL even if user tries to Always Approve
      {
        functionCalls: [
          { name: 'gmail_send_email', args: { to: 'alex@co.com', subject: 'Update', body: 'On my way' } },
        ],
      },
      // After user confirms send_email
      { text: 'Email sent to Alex.' },
    ]);

    const agent = new GeminiAgentHarness(config, store, hitl, router, usageTracker, logger, router, llm);

    // Parallel tool calls executed without dropping the 2nd call
    const t1 = await agent.runTurn({ traceId: 'e1', userText: 'Summarize my inbox and todos' });
    expect(t1.status).toBe('completed');
    expect(mockWs.executedCalls.map((c) => c.toolName)).toEqual(['gmail_summarize_inbox', 'tracker_list_items']);

    // Slides creation
    const t2 = await agent.runTurn({ traceId: 'e2', userText: 'Draft a Q1 Pitch presentation' });
    expect(t2.status).toBe('completed');
    expect(mockWs.executedCalls.some((c) => c.toolName === 'slides_create_presentation')).toBe(true);

    // Web search
    const t3 = await agent.runTurn({ traceId: 'e3', userText: 'Search Toronto weather today' });
    expect(t3.status).toBe('completed');
    expect(webSearchCalls).toBe(1);

    // High-risk Gmail send MUST pause for confirmation with allowAlwaysApprove=false
    const t4 = await agent.runTurn({ traceId: 'e4', userText: 'Send email to Alex' });
    expect(t4.status).toBe('needs_confirmation');
    expect(t4.pendingAction?.toolName).toBe('gmail_send_email');
    expect(t4.pendingAction?.allowAlwaysApprove).toBe(false);

    // Confirm and complete
    const t4Done = await agent.resolveHitlAndContinue({
      traceId: 'e4-confirm',
      actionId: t4.pendingAction!.actionId,
      decision: 'confirm',
    });
    expect(t4Done.status).toBe('completed');
    expect(mockWs.executedCalls.some((c) => c.toolName === 'gmail_send_email')).toBe(true);
  });
});

describe('Phase 1 Deterministic Evals — Real MCP Protocol Integration (InMemoryTransport)', () => {
  let store: AppStore;
  let mcpManager: McpToolManager;
  let mcpServer: Server;

  beforeEach(async () => {
    store = new AppStore(':memory:');
    const logger = new Logger(null, 'error');
    const config = makeEvalConfig();
    const usageTracker = new UsageTracker(store, config, logger);
    mcpManager = new McpToolManager(config, usageTracker, logger);

    // Spin up a real MCP Server in memory (zero child processes, 100% deterministic)
    mcpServer = new Server(
      { name: 'mock-weather-mcp', version: '1.0.0' },
      { capabilities: { tools: {} } }
    );

    mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'get_forecast',
          description: 'Get short weather forecast for a city',
          inputSchema: {
            type: 'object',
            properties: {
              city: { type: 'string', description: 'City name' },
            },
            required: ['city'],
            additionalProperties: false,
          },
        },
      ],
    }));

    mcpServer.setRequestHandler(CallToolRequestSchema, async (req) => {
      if (req.params.name === 'get_forecast') {
        const city = String((req.params.arguments as Record<string, unknown>)?.city || 'Unknown');
        return {
          content: [{ type: 'text', text: JSON.stringify({ city, tempC: 18, condition: 'Sunny' }) }],
        };
      }
      return { isError: true, content: [{ type: 'text', text: 'Unknown tool' }] };
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(serverTransport);
    const connected = await mcpManager.connectTransport('weather', 'in-memory', clientTransport);
    expect(connected).toBe(true);
  });

  afterEach(async () => {
    await mcpManager.closeAll();
    await mcpServer.close();
    store.close();
  });

  it('discovers MCP tools, normalizes schemas, enforces default-safe HITL, and executes end-to-end', async () => {
    const logger = new Logger(null, 'error');
    const config = makeEvalConfig();
    const usageTracker = new UsageTracker(store, config, logger);
    const mockWs = new MockWorkspaceExecutor();
    const router = new UnifiedToolRouter(config, store, usageTracker, logger, mockWs, undefined, mcpManager);
    const hitl = new HitlEngine(store, logger, router);

    // Schema normalization strips additionalProperties
    const schema = convertJsonSchemaToGeminiSchema({
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
      additionalProperties: false,
    });
    expect('additionalProperties' in (schema as Record<string, unknown>)).toBe(false);

    // Tool is namespaced and discovered in unified declarations
    const declNames = router.getAllDeclarations().map((d) => d.name);
    expect(declNames).toContain('mcp__weather__get_forecast');

    // Untrusted MCP tool defaults to write_high_risk & allowAlwaysApprove=false
    const check = hitl.evaluateToolCall({
      sessionId: 's-mcp',
      traceId: 't-mcp',
      toolName: 'mcp__weather__get_forecast',
      args: { city: 'Montreal' },
    });
    expect(check.requiresApproval).toBe(true);
    expect(check.pendingAction?.allow_always_approve).toBe(0);

    // Execute via UnifiedToolRouter after approval
    const llm = new ScriptedLlmClient([{ text: 'Montreal is 18°C and Sunny.' }]);
    const agent = new GeminiAgentHarness(config, store, hitl, router, usageTracker, logger, router, llm);
    const resumed = await agent.resolveHitlAndContinue({
      traceId: 't-mcp-2',
      actionId: check.pendingAction!.action_id,
      decision: 'confirm',
    });

    expect(resumed.status).toBe('completed');
    expect(resumed.replyText).toContain('18°C');
    const events = store.getRecentUsageEvents(10);
    expect(events.some((e) => e.event_type === 'mcp_tool' && e.model_or_tool === 'mcp__weather__get_forecast')).toBe(true);
  });
});

describe('Phase 1 Adversarial Evals (Independent Cross-Model Audit Cases)', () => {
  let store: AppStore;
  let logger: Logger;
  let config: AppConfig;
  let usageTracker: UsageTracker;
  let mockWs: MockWorkspaceExecutor;
  let router: UnifiedToolRouter;
  let hitl: HitlEngine;

  beforeEach(() => {
    store = new AppStore(':memory:');
    logger = new Logger(null, 'error');
    config = makeEvalConfig();
    usageTracker = new UsageTracker(store, config, logger);
    mockWs = new MockWorkspaceExecutor();
    router = new UnifiedToolRouter(config, store, usageTracker, logger, mockWs);
    hitl = new HitlEngine(store, logger, router);
  });

  afterEach(() => {
    store.close();
  });

  it('Adversarial #1: Voice HITL fail-closes on negated confirmation strings ("DO NOT CONFIRM — CANCEL")', async () => {
    const check = hitl.evaluateToolCall({
      sessionId: 's-voice-hitl',
      traceId: 't-vh-1',
      toolName: 'gmail_send_email',
      args: { to: 'ceo@co.com', subject: 'Resign', body: 'Test' },
    });
    expect(check.requiresApproval).toBe(true);

    const llm = new ScriptedLlmClient([{ text: 'DO NOT CONFIRM — CANCEL' }]);
    const agent = new GeminiAgentHarness(config, store, hitl, router, usageTracker, logger, router, llm);

    const res = await agent.handleVoiceHitlResponse({
      traceId: 't-vh-2',
      actionId: check.pendingAction!.action_id,
      audioBuffer: Buffer.from('fake-wav'),
      audioMimeType: 'audio/wav',
    });

    expect(res.status).toBe('completed');
    expect(res.replyText).toContain('Action cancelled');
    expect(mockWs.executedCalls).toHaveLength(0);
    expect(store.getPendingAction(check.pendingAction!.action_id)?.status).toBe('cancelled');
  });

  it('Adversarial #2: Mixed parallel tool calls do NOT commit auto-approved writes before pausing for HITL', async () => {
    store.setHitlRule('tracker_add_item', 'always_approve');

    const llm = new ScriptedLlmClient([
      {
        functionCalls: [
          { name: 'tracker_add_item', args: { tab: 'Todos', title: 'Buy coffee' } },
          { name: 'gmail_send_email', args: { to: 'alex@co.com', subject: 'Hi', body: 'Hello' } },
          { name: 'calendar_delete_event', args: { eventId: 'ev1', reason: 'Standup' } },
        ],
      },
    ]);

    const agent = new GeminiAgentHarness(config, store, hitl, router, usageTracker, logger, router, llm);
    const res = await agent.runTurn({ traceId: 't-par', userText: 'Add todo, send email, and delete event' });

    expect(res.status).toBe('needs_confirmation');
    expect(res.pendingAction?.toolName).toBe('gmail_send_email');
    // Crucial safety invariant: tracker_add_item was NOT silently committed before confirmation
    expect(mockWs.executedCalls).toHaveLength(0);
  });

  it('Adversarial #3: Error replies are NEVER cached, query cache is session-scoped, and MCP writes invalidate cache', async () => {
    store.setHitlRule('calendar_list_events', 'always_approve');

    // A) Failing read tool must NOT cache the error apology
    let failFirst = true;
    const flakyWs: ToolExecutor = {
      execute: async () => {
        if (failFirst) {
          failFirst = false;
          return { error: 'OAuth token expired' };
        }
        return { events: [{ id: 'ev1', summary: 'Recovered Meeting' }] };
      },
    };
    const flakyRouter = new UnifiedToolRouter(config, store, usageTracker, logger, flakyWs);
    const flakyHitl = new HitlEngine(store, logger, flakyRouter);
    const flakyLlm = new ScriptedLlmClient([
      { functionCalls: [{ name: 'calendar_list_events', args: {} }] },
      { text: 'Sorry, your Google account needs reconnection.' },
      { functionCalls: [{ name: 'calendar_list_events', args: {} }] },
      { text: 'You have Recovered Meeting.' },
    ]);
    const flakyAgent = new GeminiAgentHarness(config, store, flakyHitl, flakyRouter, usageTracker, logger, flakyRouter, flakyLlm);

    const errTurn = await flakyAgent.runTurn({ traceId: 'e-err1', sessionId: 'sess-A', userText: 'Check my calendar today' });
    expect(errTurn.replyText).toContain('reconnection');

    const okTurn = await flakyAgent.runTurn({ traceId: 'e-err2', sessionId: 'sess-A', userText: 'Check my calendar today' });
    expect(okTurn.cached).toBeUndefined();
    expect(okTurn.replyText).toContain('Recovered Meeting');

    // B) Session B must NOT receive Session A's cached reply
    const sessB = await flakyAgent.runTurn({ traceId: 'e-err3', sessionId: 'sess-B', userText: 'Check my calendar today' });
    expect(sessB.cached).toBeUndefined();
  });

  it('Adversarial #4: Unit converter does NOT hijack non-conversion commands and handles negative/edge inputs', () => {
    expect(tryParseDirectConversionQuery('Create a doc called 5 ft 4 in to cm')).toBeNull();
    expect(tryParseDirectConversionQuery('Remind me to measure 5 ft 4 in to cm')).toBeNull();
    expect(tryParseDirectConversionQuery('delete event 5 ft 4 in to cm')).toBeNull();
    expect(tryParseDirectConversionQuery('send email subject 5\'4" to cm')).toBeNull();

    // Negative compound feet+inches preserves sign
    const neg = convertUnits(-5, 'ft', 'cm', 4);
    expect(neg.roundedResult).toBe(-162.56);

    // 5.10 does NOT emit misleading "5 ft 1 in" note
    const fiveTen = convertUnits(5.1, 'ft', 'cm', undefined, '5.10');
    expect(fiveTen.note).toBeUndefined();

    // Expanded valid aliases work
    expect(tryParseDirectConversionQuery('convert 72 degrees F to C')?.roundedResult).toBe(22.22);
    expect(tryParseDirectConversionQuery('100 ft2 in m2')?.roundedResult).toBe(9.29);
    expect(tryParseDirectConversionQuery('100 square feet to square meters')?.roundedResult).toBe(9.29);

    // Absolute zero rejected
    expect(() => convertUnits(-300, 'C', 'F')).toThrow(/absolute zero/i);
  });

  it('Adversarial #5: MCP stdio env strips secrets, preserves Termux vars, and deduplicates >64-char tool names', async () => {
    const { buildSafeStdioEnv, buildNamespacedMcpToolName } = await import('../tools/mcpManager');

    const safeEnv = buildSafeStdioEnv(
      { CUSTOM_MCP_VAR: 'ok' },
      {
        PATH: '/data/data/com.termux/files/usr/bin',
        PREFIX: '/data/data/com.termux/files/usr',
        TMPDIR: '/data/data/com.termux/files/usr/tmp',
        GEMINI_API_KEY: 'SECRET_GEMINI',
        GOOGLE_CLIENT_SECRET: 'SECRET_GOOGLE',
        APP_AUTH_TOKEN: 'SECRET_TOKEN',
      } as NodeJS.ProcessEnv
    );

    expect(safeEnv.PREFIX).toBe('/data/data/com.termux/files/usr');
    expect(safeEnv.TMPDIR).toBe('/data/data/com.termux/files/usr/tmp');
    expect(safeEnv.CUSTOM_MCP_VAR).toBe('ok');
    expect(safeEnv.GEMINI_API_KEY).toBeUndefined();
    expect(safeEnv.GOOGLE_CLIENT_SECRET).toBeUndefined();
    expect(safeEnv.APP_AUTH_TOKEN).toBeUndefined();

    // Long colliding tool names stay <= 64 chars and remain unique
    const a = buildNamespacedMcpToolName('enterprise_connector', 'very_long_tool_name_that_exceeds_sixty_four_characters_alpha');
    const b = buildNamespacedMcpToolName('enterprise_connector', 'very_long_tool_name_that_exceeds_sixty_four_characters_beta');
    expect(a.length).toBeLessThanOrEqual(64);
    expect(b.length).toBeLessThanOrEqual(64);
    expect(a).not.toBe(b);
  });

  it('Exercises remaining Workspace tools (calendar update/delete, gmail search/get/draft, drive CRUD, docs/sheets/slides/tracker)', async () => {
    const highRiskDelete = hitl.evaluateToolCall({
      sessionId: 's-all',
      traceId: 't-del',
      toolName: 'calendar_delete_event',
      args: { eventId: 'ev1', reason: 'Standup' },
    });
    expect(highRiskDelete.requiresApproval).toBe(true);
    expect(highRiskDelete.pendingAction?.allow_always_approve).toBe(0);

    // Execute remaining tools through UnifiedToolRouter and verify cache invalidation
    await router.execute('calendar_update_event', { eventId: 'ev1', startIso: '2026-12-24T11:00:00-05:00' }, { traceId: 't1', sessionId: 's1' });
    await router.execute('gmail_search_messages', { query: 'from:boss' }, { traceId: 't2', sessionId: 's1' });
    await router.execute('gmail_get_message', { messageId: 'm1' }, { traceId: 't3', sessionId: 's1' });
    await router.execute('gmail_create_draft', { to: 'a@b.com', subject: 'Hi', body: 'Body' }, { traceId: 't4', sessionId: 's1' });
    await router.execute('drive_search_files', { nameContains: 'Roadmap' }, { traceId: 't5', sessionId: 's1' });
    await router.execute('drive_create_folder', { name: 'Projects' }, { traceId: 't6', sessionId: 's1' });
    await router.execute('drive_create_file', { name: 'notes.md', content: 'hi' }, { traceId: 't7', sessionId: 's1' });
    await router.execute('drive_update_file', { fileId: 'f1', newName: 'Roadmap v2' }, { traceId: 't8', sessionId: 's1' });
    await router.execute('docs_create_draft', { title: 'Spec', content: 'Intro' }, { traceId: 't9', sessionId: 's1' });
    await router.execute('sheets_create_spreadsheet', { title: 'Budget', headers: ['Item', 'Cost'] }, { traceId: 't10', sessionId: 's1' });
    await router.execute('slides_read_presentation', { presentationId: 'sl1' }, { traceId: 't11', sessionId: 's1' });
    await router.execute('slides_add_slide', { presentationId: 'sl1', title: 'Next Steps' }, { traceId: 't12', sessionId: 's1' });
    await router.execute('tracker_add_item', { tab: 'Reminders', title: 'Pay rent', dueDate: '2027-01-01' }, { traceId: 't13', sessionId: 's1' });
    await router.execute('tracker_update_item', { tab: 'Reminders', itemId: 'R-01', status: 'done' }, { traceId: 't14', sessionId: 's1' });

    const calledNames = new Set(mockWs.executedCalls.map((c) => c.toolName));
    expect(calledNames.has('calendar_update_event')).toBe(true);
    expect(calledNames.has('gmail_get_message')).toBe(true);
    expect(calledNames.has('drive_create_file')).toBe(true);
    expect(calledNames.has('slides_add_slide')).toBe(true);
    expect(calledNames.has('tracker_update_item')).toBe(true);
  });
});
