import { GoogleGenAI } from '@google/genai';
import { AppConfig } from '../config';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { formatWatchReply } from '../utils/timeAndText';

export interface WebSearchResult {
  summary: string;
  sources: string[];
  query: string;
}

/**
 * Budget-conscious web search using Gemini's built-in Google Search grounding.
 * Uses the configured fast/cheap model with strict maxOutputTokens so quick watch
 * inquiries stay concise, fast, and inexpensive — with zero extra API keys or
 * Termux child processes.
 */
export class WebSearchService {
  private genaiClient: GoogleGenAI | null;

  constructor(
    private config: AppConfig,
    private usageTracker: UsageTracker,
    private logger: Logger
  ) {
    this.genaiClient = this.config.geminiApiKey
      ? new GoogleGenAI({ apiKey: this.config.geminiApiKey })
      : null;
  }

  async search(
    query: string,
    ctx: { traceId: string; sessionId: string }
  ): Promise<WebSearchResult> {
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) {
      throw new Error('Missing web search query.');
    }
    if (!this.config.geminiApiKey) {
      throw new Error('Gemini API key is not configured for web search.');
    }

    const budget = this.usageTracker.checkBudget(ctx.traceId, ctx.sessionId);
    if (!budget.allowed) {
      throw new Error(budget.reason || 'Budget limit reached.');
    }

    const ai = this.genaiClient ?? new GoogleGenAI({ apiKey: this.config.geminiApiKey });
    const start = Date.now();

    try {
      const response = await ai.models.generateContent({
        model: this.config.geminiModel,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Answer this quick smartwatch inquiry concisely using live web search.
Rules:
- Maximum 2 short sentences (under ${Math.min(320, this.config.maxWatchReplyChars)} characters).
- Plain spoken text only (no markdown bullets, no URLs, no disclaimers).
- Lead directly with the answer.

Query: ${cleanQuery}`,
              },
            ],
          },
        ],
        config: {
          tools: [{ googleSearch: {} }],
          maxOutputTokens: 220,
          temperature: 0.2,
          thinkingConfig: { thinkingBudget: 0 },
        },
      });

      const usage = response.usageMetadata;
      this.usageTracker.recordGeminiCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        model: this.config.geminiModel,
        promptTokens: usage?.promptTokenCount ?? 0,
        outputTokens: usage?.candidatesTokenCount ?? 0,
        thinkingTokens: usage?.thoughtsTokenCount ?? 0,
        latencyMs: Date.now() - start,
        status: 'ok',
        detail: 'web_search_grounding',
      });

      const rawText = (response.text || '').trim();
      if (!rawText) {
        throw new Error('No clear web results found.');
      }
      const summary = formatWatchReply(rawText, this.config.maxWatchReplyChars);

      // Extract up to 3 grounding source titles for traceability
      const chunks =
        (response.candidates?.[0]?.groundingMetadata as { groundingChunks?: Array<{ web?: { title?: string; uri?: string } }> } | undefined)
          ?.groundingChunks || [];
      const sources = chunks
        .map((c) => c.web?.title || c.web?.uri || '')
        .filter(Boolean)
        .slice(0, 3);

      this.logger.info('Web search grounding completed', {
        trace_id: ctx.traceId,
        query: cleanQuery,
        summary_chars: summary.length,
        sources_count: sources.length,
        latency_ms: Date.now() - start,
      });

      return { query: cleanQuery, summary, sources };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.usageTracker.recordGeminiCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        model: this.config.geminiModel,
        promptTokens: 0,
        outputTokens: 0,
        latencyMs: Date.now() - start,
        status: 'error',
        detail: `web_search_grounding: ${message}`,
      });
      throw err;
    }
  }
}
