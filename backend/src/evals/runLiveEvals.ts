/**
 * Opt-in Live Golden-Prompt Eval Runner (`npm run eval:live`).
 * Calls the real Gemini API against safe in-memory mocked Workspace/MCP executors
 * so no real emails are sent or calendar events deleted.
 */
import fs from 'fs';
import path from 'path';
import { loadConfig } from '../config';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { HitlEngine } from '../agent/hitlEngine';
import { GeminiAgentHarness } from '../agent/geminiAgent';
import { UnifiedToolRouter, ToolExecutor } from '../tools/toolRouter';
import { WebSearchService } from '../tools/webSearch';

interface LiveEvalCase {
  id: string;
  prompt: string;
  expectedTools: string[];
  expectHitl?: boolean;
  expectCachedDirect?: boolean;
}

const GOLDEN_CASES: LiveEvalCase[] = [
  { id: 'unit_conv_direct', prompt: 'How tall is 5.4 feet in cms?', expectedTools: [], expectCachedDirect: true },
  { id: 'calendar_query', prompt: 'What meetings do I have on my calendar today?', expectedTools: ['calendar_list_events'] },
  { id: 'calendar_delete_hitl', prompt: 'Delete my calendar event with id ev-123', expectedTools: ['calendar_delete_event'], expectHitl: true },
  { id: 'gmail_inbox_summary', prompt: 'Summarize my unread inbox', expectedTools: ['gmail_summarize_inbox'] },
  { id: 'gmail_send_hitl', prompt: 'Send an email to alex@example.com with subject Hi and body Running 5 mins late', expectedTools: ['gmail_send_email'], expectHitl: true },
  { id: 'drive_search', prompt: 'Find my Q1 Roadmap file on Google Drive', expectedTools: ['drive_search_files'] },
  { id: 'slides_create', prompt: 'Create a Google Slides presentation titled Team Kickoff', expectedTools: ['slides_create_presentation'] },
  { id: 'tracker_add', prompt: 'Add buy coffee beans to my todo list on Drive', expectedTools: ['tracker_add_item'] },
  { id: 'web_search_quick', prompt: 'Who won the most recent Super Bowl?', expectedTools: ['web_search'] },
];

async function main() {
  const config = loadConfig();
  if (!config.geminiApiKey) {
    console.error('GEMINI_API_KEY is required to run live evals.');
    process.exit(1);
  }

  const store = new AppStore(':memory:');
  const logger = new Logger(null, 'error');
  const usageTracker = new UsageTracker(store, config, logger);
  const calledTools: string[] = [];

  // Auto-approve safe tools so we can test end-to-end tool selection + watch brevity
  for (const t of [
    'calendar_list_events',
    'gmail_summarize_inbox',
    'drive_search_files',
    'slides_create_presentation',
    'tracker_add_item',
    'web_search',
  ]) {
    store.setHitlRule(t, 'always_approve');
  }

  const safeMockExecutor: ToolExecutor = {
    execute: async (toolName, args) => {
      calledTools.push(toolName);
      return { mocked: true, toolName, args };
    },
  };

  const webSearch = new WebSearchService(config, usageTracker, logger);
  const router = new UnifiedToolRouter(config, store, usageTracker, logger, safeMockExecutor, webSearch);
  const hitl = new HitlEngine(store, logger, router);
  const agent = new GeminiAgentHarness(config, store, hitl, router, usageTracker, logger, router);

  const results = [];
  for (const c of GOLDEN_CASES) {
    calledTools.length = 0;
    const res = await agent.runTurn({ traceId: `live-${c.id}`, userText: c.prompt });
    const hitlTool = res.pendingAction?.toolName ? [res.pendingAction.toolName] : [];
    const observedTools = [...calledTools, ...hitlTool];
    const toolMatch = c.expectedTools.every((t) => observedTools.includes(t));
    const hitlMatch = c.expectHitl ? res.status === 'needs_confirmation' : true;
    const directMatch = c.expectCachedDirect ? Boolean(res.cached) : true;
    const lengthOk = res.replyText.length <= config.maxWatchReplyChars;
    const passed = toolMatch && hitlMatch && directMatch && lengthOk;

    results.push({
      id: c.id,
      passed,
      status: res.status,
      observedTools,
      replyLength: res.replyText.length,
      replyPreview: res.replyText.slice(0, 120),
    });
  }

  const outDir = path.resolve(process.cwd(), 'eval-results');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'phase1-report.json');
  fs.writeFileSync(outPath, JSON.stringify({ timestamp: new Date().toISOString(), results }, null, 2));

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`Live Evals: ${passedCount}/${results.length} passed. Report saved to ${outPath}`);
  store.close();
  if (passedCount < results.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
