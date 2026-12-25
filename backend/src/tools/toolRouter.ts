import type { FunctionDeclaration } from '@google/genai';
import { AppConfig } from '../config';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { TOOL_SPEC_MAP, TOOL_SPECS, ToolSpec } from './registry';
import { convertUnits } from './unitConverter';
import { SmartTranslateService } from './smartTranslate';
import { WebSearchService } from './webSearch';
import { McpToolManager } from './mcpManager';

export interface ToolExecutor {
  execute: (
    toolName: string,
    args: Record<string, unknown>,
    ctx: { traceId: string; sessionId: string }
  ) => Promise<Record<string, unknown>>;
}

export interface ToolRegistryProvider {
  getToolSpec: (toolName: string) => ToolSpec | undefined;
  getAllDeclarations: () => FunctionDeclaration[];
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

/**
 * Unified tool router combining:
 * 1. Deterministic local tools (convert_units, smart_translate 3-tier cascade)
 * 2. Budget-conscious WebSearchService (web_search)
 * 3. In-process Google Workspace, Slides, and Drive-backed Tracker tools
 * 4. Dynamically discovered MCP tools via McpToolManager
 *
 * Also handles SQLite read caching + automatic namespace invalidation on writes.
 */
export class UnifiedToolRouter implements ToolExecutor, ToolRegistryProvider {
  constructor(
    private config: Pick<AppConfig, 'cacheEnabled' | 'cacheReadToolTtlSec' | 'cacheWebSearchTtlSec'>,
    private store: AppStore,
    private usageTracker: UsageTracker,
    private logger: Logger,
    private workspaceExecutor: ToolExecutor,
    private webSearch?: WebSearchService,
    private mcpManager?: McpToolManager,
    private smartTranslate?: SmartTranslateService
  ) {}

  getToolSpec(toolName: string): ToolSpec | undefined {
    return TOOL_SPEC_MAP.get(toolName) ?? this.mcpManager?.getToolSpec(toolName);
  }

  getAllDeclarations(): FunctionDeclaration[] {
    const builtIn = TOOL_SPECS.map((t) => t.declaration);
    const mcp = this.mcpManager ? this.mcpManager.getAllToolSpecs().map((t) => t.declaration) : [];
    return [...builtIn, ...mcp];
  }

  async execute(
    toolName: string,
    args: Record<string, unknown>,
    ctx: { traceId: string; sessionId: string }
  ): Promise<Record<string, unknown>> {
    const spec = this.getToolSpec(toolName);
    const canCache = Boolean(this.config.cacheEnabled && spec?.cacheable);
    const cacheKey = canCache ? `tool:${toolName}:${stableJson(args)}` : '';

    if (canCache) {
      const cached = this.store.getCache<Record<string, unknown>>(cacheKey);
      if (cached) {
        this.usageTracker.recordCacheHit({
          traceId: ctx.traceId,
          sessionId: ctx.sessionId,
          source: `tool:${toolName}`,
          detail: 'sqlite_tool_cache',
        });
        this.logger.info('Tool cache hit', { trace_id: ctx.traceId, tool: toolName });
        return { ...cached, _cached: true };
      }
    }

    let result: Record<string, unknown>;

    if (toolName === 'convert_units') {
      const start = Date.now();
      try {
        const converted = convertUnits(
          Number(args.value),
          String(args.fromUnit || ''),
          String(args.toUnit || ''),
          args.inchesExtra !== undefined ? Number(args.inchesExtra) : undefined
        );
        result = { ...converted };
        this.usageTracker.recordToolCall({
          traceId: ctx.traceId,
          sessionId: ctx.sessionId,
          toolName,
          latencyMs: Date.now() - start,
          status: 'ok',
          eventType: 'google_tool',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result = { error: msg };
      }
    } else if (toolName === 'smart_translate') {
      if (!this.smartTranslate) {
        result = { error: 'Smart translation service is not configured.' };
      } else {
        try {
          const res = await this.smartTranslate.handle(
            {
              text: String(args.text || ''),
              targetLang: typeof args.targetLang === 'string' ? args.targetLang : undefined,
              sourceLang: typeof args.sourceLang === 'string' ? args.sourceLang : undefined,
              responseLang: typeof args.responseLang === 'string' ? args.responseLang : undefined,
              mode:
                args.mode === 'translate' ||
                args.mode === 'meaning' ||
                args.mode === 'grammar_check' ||
                args.mode === 'pronunciation'
                  ? args.mode
                  : undefined,
              intendedMeaning: typeof args.intendedMeaning === 'string' ? args.intendedMeaning : undefined,
              regionOrContext: typeof args.regionOrContext === 'string' ? args.regionOrContext : undefined,
              register:
                args.register === 'casual' ||
                args.register === 'polite' ||
                args.register === 'formal' ||
                args.register === 'slang'
                  ? args.register
                  : undefined,
            },
            ctx
          );
          result = { ...res };
        } catch (err) {
          result = { error: err instanceof Error ? err.message : String(err) };
        }
      }
    } else if (toolName === 'web_search') {
      if (!this.webSearch) {
        result = { error: 'Web search service is not configured.' };
      } else {
        try {
          const searchRes = await this.webSearch.search(String(args.query || ''), ctx);
          result = { ...searchRes };
        } catch (err) {
          result = { error: err instanceof Error ? err.message : String(err) };
        }
      }
    } else if (this.mcpManager?.hasTool(toolName)) {
      result = await this.mcpManager.executeTool(toolName, args, ctx);
    } else {
      result = await this.workspaceExecutor.execute(toolName, args, ctx);
    }

    const succeeded = !('error' in result);
    if (succeeded && canCache && spec) {
      const ttl =
        spec.cacheTtlSec ??
        (toolName === 'web_search' ? this.config.cacheWebSearchTtlSec : this.config.cacheReadToolTtlSec);
      this.store.setCache(cacheKey, spec.cacheNamespace || toolName, result, ttl);
    }

    if (succeeded && spec?.invalidatesNamespaces?.length) {
      for (const ns of spec.invalidatesNamespaces) {
        const cleared = this.store.invalidateCacheNamespace(ns);
        if (cleared > 0) {
          this.logger.debug('Invalidated cache namespace after write', {
            trace_id: ctx.traceId,
            tool: toolName,
            namespace: ns,
            cleared,
          });
        }
      }
    }

    return result;
  }
}
