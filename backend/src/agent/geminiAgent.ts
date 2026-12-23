import { GoogleGenAI, type Content, type Part } from '@google/genai';
import { AppConfig } from '../config';
import { AppStore, PendingActionRecord } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { getGeminiFunctionDeclarations } from '../tools/registry';
import { HitlDecision, HitlEngine } from './hitlEngine';

export interface ToolExecutor {
  execute: (
    toolName: string,
    args: Record<string, unknown>,
    ctx: { traceId: string; sessionId: string }
  ) => Promise<Record<string, unknown>>;
}

export interface AgentTurnResponse {
  traceId: string;
  sessionId: string;
  status: 'completed' | 'needs_confirmation' | 'budget_blocked' | 'error';
  replyText: string;
  pendingAction?: {
    actionId: string;
    toolName: string;
    summary: string;
    riskLevel: string;
    allowAlwaysApprove: boolean;
  };
}

const SYSTEM_INSTRUCTION = `You are a concise, helpful personal AI voice assistant running on the user's Amazfit Balance smartwatch.
- Keep spoken/displayed replies clear and watch-friendly (typically 1-3 short sentences unless the user asks for details).
- You have tools to interact with the user's Google Calendar, Drive, Docs, Sheets, and Gmail.
- When modifying a file (e.g., adding an item to a grocery list in Sheets or updating a Doc), search Google Drive first if you do not already know the file ID.
- If essential details are missing (e.g., date/time or recipient email), ask a brief follow-up question instead of guessing.
- ALWAYS use the user's local timezone and offset shown below when scheduling or interpreting calendar events (never schedule in UTC unless explicitly asked).
`;

function getLocalOffsetString(date = new Date()): string {
  const offsetMin = -date.getTimezoneOffset(); // e.g., -300 for EST (UTC-5)
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

function formatLocalTimeContext(timeZone: string): string {
  const now = new Date();
  const offset = getLocalOffsetString(now);
  const localStr = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);
  return `User local timezone: ${timeZone} (UTC offset ${offset})
Current local date/time: ${localStr} (${offset})
IMPORTANT: For calendar_create_event, ALWAYS format startIso and endIso with offset "${offset}" (for example: 2026-12-22T17:00:00${offset}). NEVER use "Z" (UTC).`;
}

export class GeminiAgentHarness {
  constructor(
    private config: AppConfig,
    private store: AppStore,
    private hitl: HitlEngine,
    private executor: ToolExecutor,
    private usageTracker: UsageTracker,
    private logger: Logger
  ) {}

  async runTurn(params: {
    traceId: string;
    sessionId?: string;
    userText?: string;
    audioBuffer?: Buffer;
    audioMimeType?: string;
  }): Promise<AgentTurnResponse> {
    const sessionId = this.store.ensureSession(params.sessionId);

    const budget = this.usageTracker.checkBudget(params.traceId, sessionId);
    if (!budget.allowed) {
      return {
        traceId: params.traceId,
        sessionId,
        status: 'budget_blocked',
        replyText: budget.reason || 'Budget limit reached. Check your usage dashboard.',
      };
    }

    if (!this.config.geminiApiKey) {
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
        text: params.userText || 'Listen to the user voice command and respond or call the appropriate tool.',
      });
      this.store.addMessage(sessionId, 'user', params.userText || '[Voice command]');
    } else {
      const text = (params.userText || '').trim();
      userParts.push({ text });
      this.store.addMessage(sessionId, 'user', text);
    }

    const contents = this.buildHistoryContents(sessionId, userParts);
    return this.runAgentLoop({
      traceId: params.traceId,
      sessionId,
      contents,
      audioBytesIn: params.audioBuffer?.length || 0,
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

    // Ask Gemini to produce a concise spoken summary (or take a follow-up step if needed)
    const budget = this.usageTracker.checkBudget(params.traceId, sessionId);
    if (!budget.allowed) {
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
   * Supports "confirm", "always_approve", "cancel", or a spoken modification/follow-up.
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

    const ai = new GoogleGenAI({ apiKey: this.config.geminiApiKey });
    const start = Date.now();
    try {
      const response = await ai.models.generateContent({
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

      const intent = (response.text || '').trim().toUpperCase();
      if (intent.includes('ALWAYS')) {
        return this.resolveHitlAndContinue({
          traceId: params.traceId,
          actionId: params.actionId,
          decision: 'always_approve',
        });
      }
      if (intent.includes('CONFIRM')) {
        return this.resolveHitlAndContinue({
          traceId: params.traceId,
          actionId: params.actionId,
          decision: 'confirm',
        });
      }
      if (intent.includes('CANCEL')) {
        return this.resolveHitlAndContinue({
          traceId: params.traceId,
          actionId: params.actionId,
          decision: 'cancel',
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
    const history = this.store.getMessages(sessionId, 16);
    // Exclude the last message if it is the current turn we just stored
    const prior = history.slice(0, Math.max(0, history.length - 1));
    const contents: Content[] = prior.map((row) => ({
      role: row.role === 'model' ? 'model' : 'user',
      parts: [{ text: row.role === 'tool' ? `[Tool Output] ${row.content}` : row.content }],
    }));
    contents.push({ role: 'user', parts: currentUserParts });
    return contents;
  }

  private async runAgentLoop(params: {
    traceId: string;
    sessionId: string;
    contents: Content[];
    audioBytesIn: number;
  }): Promise<AgentTurnResponse> {
    const ai = new GoogleGenAI({ apiKey: this.config.geminiApiKey });
    const contents = [...params.contents];
    const maxSteps = 5;

    for (let step = 0; step < maxSteps; step++) {
      const start = Date.now();
      try {
        const response = await ai.models.generateContent({
          model: this.config.geminiModel,
          contents,
          config: {
            systemInstruction: `${SYSTEM_INSTRUCTION}\n${formatLocalTimeContext(this.config.userTimezone)}`,
            tools: [{ functionDeclarations: getGeminiFunctionDeclarations() }],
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
          const call = functionCalls[0];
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
            const promptText = `Please confirm: ${p.summary}.`;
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

          // Auto-approved via "Always Approve" rule -> execute immediately and continue loop
          const toolResult = await this.executor.execute(toolName, toolArgs, {
            traceId: params.traceId,
            sessionId: params.sessionId,
          });
          this.store.addMessage(params.sessionId, 'tool', `Tool ${toolName}: ${JSON.stringify(toolResult)}`);

          const modelContent = response.candidates?.[0]?.content;
          if (modelContent) {
            contents.push(modelContent);
          } else {
            contents.push({
              role: 'model',
              parts: [{ functionCall: { name: toolName, args: toolArgs } }],
            });
          }
          contents.push({
            role: 'user',
            parts: [{ functionResponse: { name: toolName, response: toolResult } }],
          });
          continue;
        }

        const replyText = (response.text || '').trim() || 'Done.';
        this.store.addMessage(params.sessionId, 'model', replyText);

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
