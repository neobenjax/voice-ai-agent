import { GoogleGenAI, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import { AppConfig } from '../config';
import { AppStore, PendingActionRecord } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { getGeminiFunctionDeclarations, TOOL_SPEC_MAP } from '../tools/registry';
import { ToolExecutor, ToolRegistryProvider } from '../tools/toolRouter';
import { tryParseDirectConversionQuery } from '../tools/unitConverter';
import { SmartTranslateService, tryParseDirectTranslationQuery } from '../tools/smartTranslate';
import { SpeechSegment } from '../audio/edgeTts';
import {
  formatLocalTimeContext,
  formatWatchReply,
  normalizeCacheQuery,
} from '../utils/timeAndText';
import { HitlDecision, HitlEngine } from './hitlEngine';

export { ToolExecutor };

export interface LlmGenerateResponse {
  text?: string;
  functionCalls?: Array<{ name?: string; args?: Record<string, unknown> }>;
  candidates?: Array<{ content?: Content }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

export interface LlmClient {
  generateContent: (params: {
    model: string;
    contents: Content[];
    config?: {
      systemInstruction?: string;
      tools?: Array<{ functionDeclarations: FunctionDeclaration[] }>;
    };
  }) => Promise<LlmGenerateResponse>;
}

export interface AgentTurnResponse {
  traceId: string;
  sessionId: string;
  status: 'completed' | 'needs_confirmation' | 'budget_blocked' | 'error';
  replyText: string;
  speechSegments?: SpeechSegment[];
  cached?: boolean;
  pendingAction?: {
    actionId: string;
    toolName: string;
    summary: string;
    riskLevel: string;
    allowAlwaysApprove: boolean;
  };
}

const SYSTEM_INSTRUCTION = `You are a concise, helpful personal AI voice assistant running on the user's Amazfit Balance smartwatch.
- Keep spoken/displayed replies crisp and watch-friendly (1-3 short sentences, plain text, no long lists unless asked).
- You have tools for Google Calendar, Gmail, Drive, Docs, Sheets, Slides, a central Drive Tracker (Reminders, Todos, Tracking), live Web Search, deterministic Unit Conversion, Smart Translation, and connected MCP tools.
- For ANY measurement or unit conversion (feet to cm, pounds to kg, Fahrenheit to Celsius, etc.), ALWAYS call convert_units — NEVER use web_search.
- For translations, regional slang/idiom meanings, or phrasing/grammar checks, ALWAYS call smart_translate (defaults: Quebec French fr-CA for French, Mexican Spanish es-MX for Spanish, Canadian English en-CA for English; also supports fr-FR, zh-CN, ja-JP, ar-SA).
- If the user asks you to evaluate or correct their spoken pronunciation in a voice recording, listen directly to their audio and reply in 1-2 short, encouraging sentences with the phonetic tip and correct phrasing.
- Use web_search only for live or general web facts, and summarize the result in 1-2 short watch-friendly sentences.
- For reminders, todo lists, or habit/expense tracking, use the tracker_* tools (which save everything to the user's central Google Drive Tracker spreadsheet).
- When modifying a Drive file, Doc, Sheet, or Slides presentation, search Google Drive first if you do not already know its file ID.
- If essential details are missing (e.g., date/time or recipient email), ask a brief follow-up question instead of guessing.
- ALWAYS use the user's local timezone and offset shown below when scheduling or modifying calendar events (never use UTC "Z" unless explicitly asked).
`;

const UNCACHEABLE_QUERY_PATTERNS = [
  /\b(what time is it|current time|right now|time is it)\b/i,
  /^(what about|how about|and |summarize it|read it|do it|yes|no|ok|cancel)\b/i,
];

function isQueryCacheable(norm: string): boolean {
  if (!norm || norm.length < 4) return false;
  return !UNCACHEABLE_QUERY_PATTERNS.some((re) => re.test(norm));
}

export function parseVoiceHitlIntent(rawText: string): 'always_approve' | 'confirm' | 'cancel' | 'modify' {
  const cleaned = String(rawText || '')
    .trim()
    .toUpperCase()
    .replace(/^[`"'*\s]+|[`"'*.\s]+$/g, '');

  // Strict exact-token matching only — fail-closed so "DO NOT CONFIRM — CANCEL" never executes!
  if (cleaned === 'ALWAYS_APPROVE') return 'always_approve';
  if (cleaned === 'CONFIRM') return 'confirm';
  if (cleaned === 'CANCEL') return 'cancel';
  if (cleaned === 'MODIFY') return 'modify';

  // Fail-closed: any negation or mention of CANCEL/NO/STOP cancels safely
  if (/\b(CANCEL|NO|NOT|DON'T|DONT|STOP|ABORT|NEVER)\b/.test(cleaned)) {
    return 'cancel';
  }
  return 'modify';
}

export class GeminiAgentHarness {
  private llmClient: LlmClient | null;

  constructor(
    private config: AppConfig,
    private store: AppStore,
    private hitl: HitlEngine,
    private executor: ToolExecutor,
    private usageTracker: UsageTracker,
    private logger: Logger,
    private registry?: ToolRegistryProvider,
    injectedLlmClient?: LlmClient,
    private smartTranslate?: SmartTranslateService
  ) {
    if (injectedLlmClient) {
      this.llmClient = injectedLlmClient;
    } else if (this.config.geminiApiKey) {
      const ai = new GoogleGenAI({ apiKey: this.config.geminiApiKey });
      this.llmClient = {
        generateContent: (params) =>
          ai.models.generateContent(params) as unknown as Promise<LlmGenerateResponse>,
      };
    } else {
      this.llmClient = null;
    }
  }

  private getDeclarations(): FunctionDeclaration[] {
    return this.registry ? this.registry.getAllDeclarations() : getGeminiFunctionDeclarations();
  }

  private resolveSpec(toolName: string) {
    return this.registry?.getToolSpec(toolName) ?? TOOL_SPEC_MAP.get(toolName);
  }

  async runTurn(params: {
    traceId: string;
    sessionId?: string;
    userText?: string;
    audioBuffer?: Buffer;
    audioMimeType?: string;
  }): Promise<AgentTurnResponse> {
    const sessionId = this.store.ensureSession(params.sessionId);
    const trimmedText = (params.userText || '').trim();

    // 1. Fast-path deterministic unit conversion for text turns ($0.00 cost, <1ms, zero web search)
    if (!params.audioBuffer && trimmedText) {
      const directConversion = tryParseDirectConversionQuery(trimmedText);
      if (directConversion) {
        const replyText = formatWatchReply(directConversion.formatted, this.config.maxWatchReplyChars);
        this.store.addMessage(sessionId, 'user', trimmedText);
        this.store.addMessage(sessionId, 'model', replyText);
        this.usageTracker.recordCacheHit({
          traceId: params.traceId,
          sessionId,
          source: 'deterministic:convert_units',
          detail: `${directConversion.value} ${directConversion.fromUnit} -> ${directConversion.toUnit}`,
        });
        return {
          traceId: params.traceId,
          sessionId,
          status: 'completed',
          replyText,
          cached: true,
        };
      }

      // 1b. Fast-path smart translation for text turns (Local phrasebook/cache -> Free MT -> Lean Gemini)
      if (this.smartTranslate) {
        const directTranslation = tryParseDirectTranslationQuery(trimmedText, {
          defaultFrench: this.config.translateDefaultFrench,
          defaultSpanish: this.config.translateDefaultSpanish,
          defaultEnglish: this.config.translateDefaultEnglish,
        });
        if (directTranslation) {
          const translated = await this.smartTranslate.handle(directTranslation, {
            traceId: params.traceId,
            sessionId,
          });
          const replyText = formatWatchReply(translated.replyText, this.config.maxWatchReplyChars);
          this.store.addMessage(sessionId, 'user', trimmedText);
          this.store.addMessage(sessionId, 'model', replyText);
          return {
            traceId: params.traceId,
            sessionId,
            status: 'completed',
            replyText,
            speechSegments: translated.speechSegments,
            cached: translated.sourceTier === 'local_phrasebook' || translated.sourceTier === 'sqlite_cache',
          };
        }
      }

      // 2. Session-scoped SQLite query cache for repeated identical read questions
      if (this.config.cacheEnabled) {
        const norm = normalizeCacheQuery(trimmedText);
        if (isQueryCacheable(norm)) {
          const cachedReply = this.store.getCache<{ replyText: string }>(`query:${sessionId}:${norm}`);
          if (cachedReply?.replyText) {
            this.store.addMessage(sessionId, 'user', trimmedText);
            this.store.addMessage(sessionId, 'model', cachedReply.replyText);
            this.usageTracker.recordCacheHit({
              traceId: params.traceId,
              sessionId,
              source: 'query_cache',
              detail: norm.slice(0, 80),
            });
            this.logger.info('Direct query cache hit (bypassed LLM)', {
              trace_id: params.traceId,
              query: norm.slice(0, 80),
            });
            return {
              traceId: params.traceId,
              sessionId,
              status: 'completed',
              replyText: cachedReply.replyText,
              cached: true,
            };
          }
        }
      }
    }

    const budget = this.usageTracker.checkBudget(params.traceId, sessionId);
    if (!budget.allowed) {
      return {
        traceId: params.traceId,
        sessionId,
        status: 'budget_blocked',
        replyText: budget.reason || 'Budget limit reached. Check your usage dashboard.',
      };
    }

    if (!this.llmClient) {
      return {
        traceId: params.traceId,
        sessionId,
        status: 'error',
        replyText: 'Gemini API key is not configured on the backend.',
      };
    }

    const userParts: Part[] = [];
    if (params.audioBuffer && params.audioMimeType) {
      userParts.push({
        inlineData: {
          mimeType: params.audioMimeType,
          data: params.audioBuffer.toString('base64'),
        },
      });
      userParts.push({
        text: trimmedText || 'Listen to the user voice command and respond or call the appropriate tool.',
      });
      this.store.addMessage(sessionId, 'user', trimmedText || '[Voice command]');
    } else {
      userParts.push({ text: trimmedText });
      this.store.addMessage(sessionId, 'user', trimmedText);
    }

    const contents = this.buildHistoryContents(sessionId, userParts);
    const norm = !params.audioBuffer && this.config.cacheEnabled ? normalizeCacheQuery(trimmedText) : '';
    const cacheableQueryKey = isQueryCacheable(norm) ? `query:${sessionId}:${norm}` : undefined;

    return this.runAgentLoop({
      traceId: params.traceId,
      sessionId,
      contents,
      audioBytesIn: params.audioBuffer?.length || 0,
      cacheableQueryKey,
    });
  }

  async resolveHitlAndContinue(params: {
    traceId: string;
    actionId: string;
    decision: HitlDecision;
  }): Promise<AgentTurnResponse> {
    const { action, shouldExecute } = this.hitl.resolveDecision(params.actionId, params.decision);
    const sessionId = action.session_id;

    if (!shouldExecute) {
      const msg = `Action cancelled: ${action.summary}.`;
      this.store.addMessage(sessionId, 'model', msg);
      return {
        traceId: params.traceId,
        sessionId,
        status: 'completed',
        replyText: msg,
      };
    }

    const args = JSON.parse(action.tool_args_json) as Record<string, unknown>;
    const toolResult = await this.executor.execute(action.tool_name, args, {
      traceId: params.traceId,
      sessionId,
    });

    const succeeded = !('error' in toolResult);
    this.hitl.markExecuted(action.action_id, succeeded);

    const toolSummaryText = `Tool ${action.tool_name} result: ${JSON.stringify(toolResult)}`;
    this.store.addMessage(sessionId, 'tool', toolSummaryText);

    const budget = this.usageTracker.checkBudget(params.traceId, sessionId);
    if (!budget.allowed || !this.llmClient) {
      return {
        traceId: params.traceId,
        sessionId,
        status: 'completed',
        replyText: succeeded
          ? `Done: ${action.summary}.`
          : `Failed to execute ${action.summary}: ${String(toolResult.error)}`,
      };
    }

    const contents = this.buildHistoryContents(sessionId, [
      {
        text: `The user approved the action "${action.summary}". Here is the tool result:\n${JSON.stringify(
          toolResult
        )}\nPlease give a short, natural watch-friendly reply (or call the next tool if another step is required).`,
      },
    ]);

    return this.runAgentLoop({
      traceId: params.traceId,
      sessionId,
      contents,
      audioBytesIn: 0,
    });
  }

  /**
   * Interprets a spoken voice reply to a pending HITL confirmation prompt.
   * Uses strict fail-closed token parsing so negated replies never execute high-risk actions.
   */
  async handleVoiceHitlResponse(params: {
    traceId: string;
    sessionId?: string;
    actionId: string;
    audioBuffer: Buffer;
    audioMimeType: string;
  }): Promise<AgentTurnResponse> {
    const pending = this.store.getPendingAction(params.actionId);
    if (!pending || pending.status !== 'pending') {
      return this.runTurn({
        traceId: params.traceId,
        sessionId: params.sessionId,
        audioBuffer: params.audioBuffer,
        audioMimeType: params.audioMimeType,
      });
    }

    const sessionId = pending.session_id;
    const budget = this.usageTracker.checkBudget(params.traceId, sessionId);
    if (!budget.allowed) {
      return {
        traceId: params.traceId,
        sessionId,
        status: 'budget_blocked',
        replyText: budget.reason || 'Budget limit reached.',
      };
    }

    if (!this.llmClient) {
      return {
        traceId: params.traceId,
        sessionId,
        status: 'error',
        replyText: 'Gemini API key is not configured on the backend.',
      };
    }

    const start = Date.now();
    try {
      const response = await this.llmClient.generateContent({
        model: this.config.geminiModel,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: params.audioMimeType,
                  data: params.audioBuffer.toString('base64'),
                },
              },
              {
                text: `The assistant just asked the user to confirm this action: "${pending.summary}".
Listen to the user's short voice reply and respond with ONLY one of these exact tokens:
- CONFIRM (if the user says yes, confirm, go ahead, do it, ok, sure, proceed, etc.)
- ALWAYS_APPROVE (if the user says always, always approve, approve always, don't ask again, etc.)
- CANCEL (if the user says no, cancel, stop, abort, never mind, don't do it, etc.)
- MODIFY (if the user is changing details or asking something else instead of confirming/cancelling).`,
              },
            ],
          },
        ],
      });

      const usage = response.usageMetadata;
      this.usageTracker.recordGeminiCall({
        traceId: params.traceId,
        sessionId,
        model: this.config.geminiModel,
        promptTokens: usage?.promptTokenCount ?? 0,
        outputTokens: usage?.candidatesTokenCount ?? 0,
        thinkingTokens: usage?.thoughtsTokenCount ?? 0,
        audioBytesIn: params.audioBuffer.length,
        latencyMs: Date.now() - start,
        status: 'ok',
        detail: 'voice_hitl_intent',
      });

      const parsedIntent = parseVoiceHitlIntent(response.text || '');
      if (parsedIntent === 'always_approve' || parsedIntent === 'confirm' || parsedIntent === 'cancel') {
        return this.resolveHitlAndContinue({
          traceId: params.traceId,
          actionId: params.actionId,
          decision: parsedIntent,
        });
      }

      // User wants to modify or asked something else: cancel old pending action and run normal voice turn
      this.hitl.resolveDecision(params.actionId, 'cancel');
      return this.runTurn({
        traceId: params.traceId,
        sessionId,
        audioBuffer: params.audioBuffer,
        audioMimeType: params.audioMimeType,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error('Voice HITL intent classification failed', {
        trace_id: params.traceId,
        error: message,
      });
      return {
        traceId: params.traceId,
        sessionId,
        status: 'error',
        replyText: `Could not understand confirmation: ${message}`,
      };
    }
  }

  private buildHistoryContents(sessionId: string, currentUserParts: Part[]): Content[] {
    const history = this.store.getMessages(sessionId, 12);
    const prior = history.slice(0, Math.max(0, history.length - 1));
    const contents: Content[] = prior.map((row) => {
      const capped = row.content.length > 1200 ? `${row.content.slice(0, 1200)}…` : row.content;
      return {
        role: row.role === 'model' ? 'model' : 'user',
        parts: [{ text: row.role === 'tool' ? `[Tool Output] ${capped}` : capped }],
      };
    });
    contents.push({ role: 'user', parts: currentUserParts });
    return contents;
  }

  private async runAgentLoop(params: {
    traceId: string;
    sessionId: string;
    contents: Content[];
    audioBytesIn: number;
    cacheableQueryKey?: string;
  }): Promise<AgentTurnResponse> {
    if (!this.llmClient) {
      return {
        traceId: params.traceId,
        sessionId: params.sessionId,
        status: 'error',
        replyText: 'Gemini API key is not configured on the backend.',
      };
    }

    const contents = [...params.contents];
    const maxSteps = 5;
    let executedWriteTool = false;
    let hadToolError = false;

    for (let step = 0; step < maxSteps; step++) {
      // Enforce budget hard-stop on EVERY step (not just step 0)
      if (step > 0) {
        const stepBudget = this.usageTracker.checkBudget(params.traceId, params.sessionId);
        if (!stepBudget.allowed) {
          return {
            traceId: params.traceId,
            sessionId: params.sessionId,
            status: 'budget_blocked',
            replyText: stepBudget.reason || 'Budget limit reached.',
          };
        }
      }

      const start = Date.now();
      try {
        const response = await this.llmClient.generateContent({
          model: this.config.geminiModel,
          contents,
          config: {
            systemInstruction: `${SYSTEM_INSTRUCTION}\n${formatLocalTimeContext(this.config.userTimezone)}`,
            tools: [{ functionDeclarations: this.getDeclarations() }],
          },
        });

        const usage = response.usageMetadata;
        this.usageTracker.recordGeminiCall({
          traceId: params.traceId,
          sessionId: params.sessionId,
          model: this.config.geminiModel,
          promptTokens: usage?.promptTokenCount ?? 0,
          outputTokens: usage?.candidatesTokenCount ?? 0,
          thinkingTokens: usage?.thoughtsTokenCount ?? 0,
          audioBytesIn: step === 0 ? params.audioBytesIn : 0,
          latencyMs: Date.now() - start,
          status: 'ok',
        });

        const functionCalls = response.functionCalls;
        if (functionCalls && functionCalls.length > 0) {
          // Pre-check HITL across the entire batch BEFORE committing any write side effects
          for (const call of functionCalls) {
            const toolName = call.name || '';
            const toolArgs = (call.args || {}) as Record<string, unknown>;
            const hitlCheck = this.hitl.evaluateToolCall({
              sessionId: params.sessionId,
              traceId: params.traceId,
              toolName,
              args: toolArgs,
            });

            if (hitlCheck.requiresApproval && hitlCheck.pendingAction) {
              const p: PendingActionRecord = hitlCheck.pendingAction;
              const promptText = formatWatchReply(
                `Please confirm: ${p.summary}.`,
                this.config.maxWatchReplyChars
              );
              this.store.addMessage(params.sessionId, 'model', promptText);
              return {
                traceId: params.traceId,
                sessionId: params.sessionId,
                status: 'needs_confirmation',
                replyText: promptText,
                pendingAction: {
                  actionId: p.action_id,
                  toolName: p.tool_name,
                  summary: p.summary,
                  riskLevel: p.risk_level,
                  allowAlwaysApprove: p.allow_always_approve === 1,
                },
              };
            }
          }

          // All calls in this batch are auto-approved -> execute all and return all responses
          const functionResponseParts: Part[] = [];
          const modelCallParts: Part[] = [];
          let directReturnResult: { replyText: string; speechSegments?: SpeechSegment[]; cached?: boolean } | null = null;

          for (const call of functionCalls) {
            const toolName = call.name || '';
            const toolArgs = (call.args || {}) as Record<string, unknown>;
            const spec = this.resolveSpec(toolName);
            if (spec && spec.riskLevel !== 'read') {
              executedWriteTool = true;
            }

            const toolResult = await this.executor.execute(toolName, toolArgs, {
              traceId: params.traceId,
              sessionId: params.sessionId,
            });
            if ('error' in toolResult) {
              hadToolError = true;
            } else if (
              functionCalls.length === 1 &&
              toolResult.directReturn === true &&
              typeof toolResult.replyText === 'string' &&
              toolResult.replyText.trim()
            ) {
              directReturnResult = {
                replyText: formatWatchReply(toolResult.replyText, this.config.maxWatchReplyChars),
                speechSegments: Array.isArray(toolResult.speechSegments)
                  ? (toolResult.speechSegments as SpeechSegment[])
                  : undefined,
                cached: Boolean(toolResult._cached || toolResult.sourceTier === 'local_phrasebook' || toolResult.sourceTier === 'sqlite_cache'),
              };
            }
            this.store.addMessage(
              params.sessionId,
              'tool',
              `Tool ${toolName}: ${JSON.stringify(toolResult)}`
            );
            modelCallParts.push({ functionCall: { name: toolName, args: toolArgs } });
            functionResponseParts.push({
              functionResponse: { name: toolName, response: toolResult },
            });
          }

          // Direct-return short-circuit (e.g. smart_translate): avoids a redundant Turn-2 LLM call
          if (directReturnResult) {
            this.store.addMessage(params.sessionId, 'model', directReturnResult.replyText);
            return {
              traceId: params.traceId,
              sessionId: params.sessionId,
              status: 'completed',
              replyText: directReturnResult.replyText,
              speechSegments: directReturnResult.speechSegments,
              cached: directReturnResult.cached,
            };
          }

          const modelContent = response.candidates?.[0]?.content;
          if (modelContent) {
            contents.push(modelContent);
          } else {
            contents.push({ role: 'model', parts: modelCallParts });
          }
          contents.push({ role: 'user', parts: functionResponseParts });
          continue;
        }

        const rawReply = (response.text || '').trim() || 'Done.';
        const replyText = formatWatchReply(rawReply, this.config.maxWatchReplyChars);
        this.store.addMessage(params.sessionId, 'model', replyText);

        // Cache read-only, error-free text turn answers (session-scoped)
        if (
          params.cacheableQueryKey &&
          !executedWriteTool &&
          !hadToolError &&
          this.config.cacheEnabled
        ) {
          this.store.setCache(
            params.cacheableQueryKey,
            'query',
            { replyText },
            this.config.cacheQueryTtlSec
          );
        }

        return {
          traceId: params.traceId,
          sessionId: params.sessionId,
          status: 'completed',
          replyText,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.usageTracker.recordGeminiCall({
          traceId: params.traceId,
          sessionId: params.sessionId,
          model: this.config.geminiModel,
          promptTokens: 0,
          outputTokens: 0,
          latencyMs: Date.now() - start,
          status: 'error',
          detail: message,
        });
        this.logger.error('Gemini API call failed', {
          trace_id: params.traceId,
          error: message,
        });
        return {
          traceId: params.traceId,
          sessionId: params.sessionId,
          status: 'error',
          replyText: `Sorry, I hit an AI error: ${message}`,
        };
      }
    }

    return {
      traceId: params.traceId,
      sessionId: params.sessionId,
      status: 'completed',
      replyText: 'I completed multiple steps. Please ask if you need anything else.',
    };
  }
}
