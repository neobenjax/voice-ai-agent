import { AppConfig } from '../config';
import { AppStore, UsageEventQueryOptions, UsageEventRecord } from '../db/store';
import { Logger } from './logger';

export interface BudgetStatus {
  allowed: boolean;
  reason?: string;
  dailySpendUsd: number;
  dailyBudgetUsd: number;
  monthlySpendUsd: number;
  monthlyBudgetUsd: number;
}

export class UsageTracker {
  constructor(
    private store: AppStore,
    private config: AppConfig,
    private logger: Logger
  ) {}

  private getStartOfDayIso(): string {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    return d.toISOString();
  }

  private getStartOfMonthIso(): string {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCHours(0, 0, 0, 0);
    return d.toISOString();
  }

  calculateGeminiCostUsd(promptTokens: number, outputTokens: number, thinkingTokens = 0): number {
    const inputCost = (promptTokens / 1_000_000) * this.config.priceInputPer1MUsd;
    const outputCost = ((outputTokens + thinkingTokens) / 1_000_000) * this.config.priceOutputPer1MUsd;
    return Number((inputCost + outputCost).toFixed(8));
  }

  calculateTtsCostUsd(charCount: number): number {
    return Number(((charCount / 1_000_000) * this.config.priceTtsPer1MCharsUsd).toFixed(8));
  }

  checkBudget(traceId: string, sessionId: string): BudgetStatus {
    const daily = this.store.getUsageAggregateSince(this.getStartOfDayIso());
    const monthly = this.store.getUsageAggregateSince(this.getStartOfMonthIso());

    const dailyExceeded = this.config.dailyBudgetUsd > 0 && daily.estimated_cost_usd >= this.config.dailyBudgetUsd;
    const monthlyExceeded =
      this.config.monthlyBudgetUsd > 0 && monthly.estimated_cost_usd >= this.config.monthlyBudgetUsd;

    if (dailyExceeded || monthlyExceeded) {
      const reason = dailyExceeded
        ? `Daily budget limit ($${this.config.dailyBudgetUsd.toFixed(2)}) reached ($${daily.estimated_cost_usd.toFixed(4)} spent today).`
        : `Monthly budget limit ($${this.config.monthlyBudgetUsd.toFixed(2)}) reached ($${monthly.estimated_cost_usd.toFixed(4)} spent this month).`;

      this.logger.warn('Budget threshold reached', {
        trace_id: traceId,
        session_id: sessionId,
        dailySpendUsd: daily.estimated_cost_usd,
        monthlySpendUsd: monthly.estimated_cost_usd,
        hardStop: this.config.budgetHardStop,
      });

      if (this.config.budgetHardStop) {
        this.store.recordUsageEvent({
          trace_id: traceId,
          session_id: sessionId,
          event_type: 'budget_blocked',
          model_or_tool: this.config.geminiModel,
          prompt_tokens: 0,
          output_tokens: 0,
          thinking_tokens: 0,
          tts_chars: 0,
          audio_bytes_in: 0,
          audio_bytes_out: 0,
          latency_ms: 0,
          estimated_cost_usd: 0,
          status: 'blocked',
          detail: reason,
        });
        return {
          allowed: false,
          reason,
          dailySpendUsd: daily.estimated_cost_usd,
          dailyBudgetUsd: this.config.dailyBudgetUsd,
          monthlySpendUsd: monthly.estimated_cost_usd,
          monthlyBudgetUsd: this.config.monthlyBudgetUsd,
        };
      }
    }

    return {
      allowed: true,
      dailySpendUsd: daily.estimated_cost_usd,
      dailyBudgetUsd: this.config.dailyBudgetUsd,
      monthlySpendUsd: monthly.estimated_cost_usd,
      monthlyBudgetUsd: this.config.monthlyBudgetUsd,
    };
  }

  recordGeminiCall(params: {
    traceId: string;
    sessionId: string;
    model: string;
    promptTokens: number;
    outputTokens: number;
    thinkingTokens?: number;
    audioBytesIn?: number;
    latencyMs: number;
    status: 'ok' | 'error';
    detail?: string;
  }): number {
    const thinking = params.thinkingTokens ?? 0;
    const cost = this.calculateGeminiCostUsd(params.promptTokens, params.outputTokens, thinking);

    this.store.recordUsageEvent({
      trace_id: params.traceId,
      session_id: params.sessionId,
      event_type: 'gemini_chat',
      model_or_tool: params.model,
      prompt_tokens: params.promptTokens,
      output_tokens: params.outputTokens,
      thinking_tokens: thinking,
      tts_chars: 0,
      audio_bytes_in: params.audioBytesIn ?? 0,
      audio_bytes_out: 0,
      latency_ms: params.latencyMs,
      estimated_cost_usd: cost,
      status: params.status,
      detail: params.detail ?? null,
    });

    this.logger.info('Gemini API usage recorded', {
      trace_id: params.traceId,
      session_id: params.sessionId,
      model: params.model,
      prompt_tokens: params.promptTokens,
      output_tokens: params.outputTokens,
      thinking_tokens: thinking,
      latency_ms: params.latencyMs,
      estimated_cost_usd: cost,
    });

    return cost;
  }

  recordTtsCall(params: {
    traceId: string;
    sessionId: string;
    model: string;
    charCount: number;
    audioBytesOut: number;
    latencyMs: number;
    status: 'ok' | 'error';
    detail?: string;
    eventType?: 'gemini_tts' | 'free_tts';
  }): number {
    const eventType = params.eventType ?? 'gemini_tts';
    const cost = eventType === 'free_tts' ? 0 : this.calculateTtsCostUsd(params.charCount);
    this.store.recordUsageEvent({
      trace_id: params.traceId,
      session_id: params.sessionId,
      event_type: eventType,
      model_or_tool: params.model,
      prompt_tokens: 0,
      output_tokens: 0,
      thinking_tokens: 0,
      tts_chars: params.charCount,
      audio_bytes_in: 0,
      audio_bytes_out: params.audioBytesOut,
      latency_ms: params.latencyMs,
      estimated_cost_usd: cost,
      status: params.status,
      detail: params.detail ?? null,
    });
    return cost;
  }

  recordFreeSttCall(params: {
    traceId: string;
    sessionId: string;
    model: string;
    audioBytesIn: number;
    latencyMs: number;
    status: 'ok' | 'error';
    detail?: string;
  }): void {
    this.store.recordUsageEvent({
      trace_id: params.traceId,
      session_id: params.sessionId,
      event_type: 'free_stt',
      model_or_tool: params.model,
      prompt_tokens: 0,
      output_tokens: 0,
      thinking_tokens: 0,
      tts_chars: 0,
      audio_bytes_in: params.audioBytesIn,
      audio_bytes_out: 0,
      latency_ms: params.latencyMs,
      estimated_cost_usd: 0,
      status: params.status,
      detail: params.detail ?? null,
    });
  }

  recordToolCall(params: {
    traceId: string;
    sessionId: string;
    toolName: string;
    latencyMs: number;
    status: 'ok' | 'error';
    detail?: string;
    eventType?: 'google_tool' | 'mcp_tool';
  }): void {
    this.store.recordUsageEvent({
      trace_id: params.traceId,
      session_id: params.sessionId,
      event_type: params.eventType ?? 'google_tool',
      model_or_tool: params.toolName,
      prompt_tokens: 0,
      output_tokens: 0,
      thinking_tokens: 0,
      tts_chars: 0,
      audio_bytes_in: 0,
      audio_bytes_out: 0,
      latency_ms: params.latencyMs,
      estimated_cost_usd: 0,
      status: params.status,
      detail: params.detail ?? null,
    });
  }

  recordCacheHit(params: {
    traceId: string;
    sessionId: string;
    source: string;
    latencyMs?: number;
    detail?: string;
  }): void {
    this.store.recordUsageEvent({
      trace_id: params.traceId,
      session_id: params.sessionId,
      event_type: 'cache_hit',
      model_or_tool: params.source,
      prompt_tokens: 0,
      output_tokens: 0,
      thinking_tokens: 0,
      tts_chars: 0,
      audio_bytes_in: 0,
      audio_bytes_out: 0,
      latency_ms: params.latencyMs ?? 0,
      estimated_cost_usd: 0,
      status: 'ok',
      detail: params.detail ?? null,
    });
  }

  getSummary(): {
    daily: ReturnType<AppStore['getUsageAggregateSince']> & { budget_usd: number; remaining_usd: number };
    monthly: ReturnType<AppStore['getUsageAggregateSince']> & { budget_usd: number; remaining_usd: number };
    hard_stop_enabled: boolean;
  } {
    const daily = this.store.getUsageAggregateSince(this.getStartOfDayIso());
    const monthly = this.store.getUsageAggregateSince(this.getStartOfMonthIso());

    return {
      daily: {
        ...daily,
        budget_usd: this.config.dailyBudgetUsd,
        remaining_usd: Math.max(0, Number((this.config.dailyBudgetUsd - daily.estimated_cost_usd).toFixed(6))),
      },
      monthly: {
        ...monthly,
        budget_usd: this.config.monthlyBudgetUsd,
        remaining_usd: Math.max(0, Number((this.config.monthlyBudgetUsd - monthly.estimated_cost_usd).toFixed(6))),
      },
      hard_stop_enabled: this.config.budgetHardStop,
    };
  }

  getTraces(options: UsageEventQueryOptions = {}): UsageEventRecord[] {
    return this.store.getUsageEvents(options);
  }

  getRecentTraces(limit = 50): UsageEventRecord[] {
    return this.store.getRecentUsageEvents(limit);
  }
}
