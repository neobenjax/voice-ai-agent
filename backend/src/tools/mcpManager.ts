import crypto from 'crypto';
import fs from 'fs';
import { Type, type FunctionDeclaration, type Schema } from '@google/genai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { AppConfig } from '../config';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { ToolRiskLevel, ToolSpec } from './registry';

export interface McpServerConfig {
  id: string;
  transport: 'streamable-http' | 'sse' | 'stdio';
  enabled?: boolean;
  /** Required for streamable-http and sse */
  url?: string;
  headers?: Record<string, string>;
  /** Required for stdio */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** HITL defaults for discovered tools from this server */
  defaultRiskLevel?: ToolRiskLevel;
  allowAlwaysApprove?: boolean;
  cacheable?: boolean;
  cacheTtlSec?: number;
  /** Optional per-tool overrides */
  toolOverrides?: Record<
    string,
    {
      riskLevel?: ToolRiskLevel;
      allowAlwaysApprove?: boolean;
      cacheable?: boolean;
      invalidatesNamespaces?: string[];
    }
  >;
}

export interface McpConfigFile {
  servers: McpServerConfig[];
}

export interface McpServerStatus {
  id: string;
  transport: string;
  connected: boolean;
  toolCount: number;
  error?: string;
}

interface ConnectedMcpServer {
  id: string;
  transportType: string;
  client: Client;
  transport: Transport;
  tools: Map<string, { rawName: string; spec: ToolSpec }>;
}

/**
 * Safe OS & Android Termux environment variables allowed into stdio MCP child processes.
 * Backend secrets (GEMINI_API_KEY, GOOGLE_CLIENT_SECRET, APP_AUTH_TOKEN) are NEVER inherited.
 */
const SAFE_STDIO_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'PREFIX',
  'LD_LIBRARY_PATH',
  'ANDROID_DATA',
  'ANDROID_ROOT',
];

export function buildSafeStdioEnv(
  customEnv?: Record<string, string>,
  sourceEnv: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const key of SAFE_STDIO_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === 'string' && val.length > 0) {
      safe[key] = val;
    }
  }
  if (customEnv) {
    for (const [k, v] of Object.entries(customEnv)) {
      if (typeof v === 'string') {
        safe[k] = v;
      }
    }
  }
  return safe;
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function buildNamespacedMcpToolName(serverId: string, rawToolName: string): string {
  const base = `mcp__${sanitizeSegment(serverId)}__${sanitizeSegment(rawToolName)}`;
  if (base.length <= 64) {
    return base;
  }
  // Append a deterministic 6-char hash so long colliding prefixes stay unique within 64 chars
  const hash = crypto.createHash('sha256').update(`${serverId}::${rawToolName}`).digest('hex').slice(0, 6);
  return `${base.slice(0, 57)}_${hash}`;
}

/**
 * Recursively converts an MCP JSON Schema object into a Gemini-compatible Schema,
 * handling nullable union types (e.g., ["string", "null"]) and stripping unsupported keywords.
 */
export function convertJsonSchemaToGeminiSchema(rawSchema: unknown): Schema {
  if (!rawSchema || typeof rawSchema !== 'object') {
    return { type: Type.OBJECT, properties: {} };
  }
  const s = rawSchema as Record<string, unknown>;

  let rawType = 'object';
  if (typeof s.type === 'string') {
    rawType = s.type.toLowerCase();
  } else if (Array.isArray(s.type)) {
    const nonNull = s.type.find((t) => typeof t === 'string' && t.toLowerCase() !== 'null');
    rawType = typeof nonNull === 'string' ? nonNull.toLowerCase() : 'string';
  }

  let geminiType: Type;
  switch (rawType) {
    case 'string':
      geminiType = Type.STRING;
      break;
    case 'number':
      geminiType = Type.NUMBER;
      break;
    case 'integer':
      geminiType = Type.INTEGER;
      break;
    case 'boolean':
      geminiType = Type.BOOLEAN;
      break;
    case 'array':
      geminiType = Type.ARRAY;
      break;
    default:
      geminiType = Type.OBJECT;
      break;
  }

  const out: Schema = { type: geminiType };
  if (typeof s.description === 'string' && s.description.trim()) {
    out.description = s.description.trim();
  }
  if (Array.isArray(s.enum) && s.enum.every((v) => typeof v === 'string')) {
    out.enum = s.enum as string[];
  }
  if (geminiType === Type.ARRAY && s.items) {
    out.items = convertJsonSchemaToGeminiSchema(s.items);
  }
  if (geminiType === Type.OBJECT) {
    const props: Record<string, Schema> = {};
    if (s.properties && typeof s.properties === 'object') {
      for (const [k, v] of Object.entries(s.properties as Record<string, unknown>)) {
        props[k] = convertJsonSchemaToGeminiSchema(v);
      }
    }
    out.properties = props;
    if (Array.isArray(s.required)) {
      const req = s.required.filter((r): r is string => typeof r === 'string' && r in props);
      if (req.length > 0) {
        out.required = req;
      }
    }
  }
  return out;
}

const MCP_CONNECT_TIMEOUT_MS = 5000;
const MCP_REQUEST_TIMEOUT_MS = 20000;

export class McpToolManager {
  private servers = new Map<string, ConnectedMcpServer>();
  private toolIndex = new Map<string, { serverId: string; rawName: string; spec: ToolSpec }>();
  private statuses = new Map<string, McpServerStatus>();
  private stdioCount = 0;

  constructor(
    private config: Pick<AppConfig, 'mcpConfigPath' | 'mcpMaxStdioServers'>,
    private usageTracker: UsageTracker,
    private logger: Logger
  ) {}

  async initializeFromConfig(): Promise<void> {
    if (!this.config.mcpConfigPath) {
      return;
    }
    if (!fs.existsSync(this.config.mcpConfigPath)) {
      this.logger.warn('MCP_CONFIG_PATH does not exist; skipping MCP initialization', {
        path: this.config.mcpConfigPath,
      });
      return;
    }

    try {
      const raw = fs.readFileSync(this.config.mcpConfigPath, 'utf8');
      const parsed = JSON.parse(raw) as McpConfigFile;
      const list = Array.isArray(parsed.servers) ? parsed.servers : [];

      for (const serverCfg of list) {
        if (serverCfg.enabled === false) continue;
        await this.connectServer(serverCfg);
      }
    } catch (err) {
      this.logger.error('Failed to parse MCP config file', {
        path: this.config.mcpConfigPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async disconnectServer(id: string): Promise<void> {
    const existing = this.servers.get(id);
    if (!existing) return;
    for (const toolKey of existing.tools.keys()) {
      this.toolIndex.delete(toolKey);
    }
    this.servers.delete(id);
    if (existing.transportType === 'stdio' && this.stdioCount > 0) {
      this.stdioCount--;
    }
    try {
      await existing.client.close();
    } catch {
      // Ignore close error
    }
    try {
      await existing.transport.close();
    } catch {
      // Ignore transport close error
    }
  }

  async connectServer(serverCfg: McpServerConfig): Promise<boolean> {
    const id = sanitizeSegment(serverCfg.id).slice(0, 32);
    if (!id) return false;

    if (serverCfg.transport === 'stdio') {
      const replacingSameStdio = this.servers.get(id)?.transportType === 'stdio';
      if (!replacingSameStdio && this.stdioCount >= this.config.mcpMaxStdioServers) {
        const msg = `Skipped stdio MCP server "${id}": exceeds MCP_MAX_STDIO_SERVERS (${this.config.mcpMaxStdioServers}) Termux safety cap.`;
        this.logger.warn(msg);
        this.statuses.set(id, { id, transport: 'stdio', connected: false, toolCount: 0, error: msg });
        return false;
      }
      if (!serverCfg.command) {
        const msg = `Invalid stdio MCP server "${id}": missing "command".`;
        this.statuses.set(id, { id, transport: 'stdio', connected: false, toolCount: 0, error: msg });
        return false;
      }
      const transport = new StdioClientTransport({
        command: serverCfg.command,
        args: serverCfg.args || [],
        env: buildSafeStdioEnv(serverCfg.env),
      });
      const ok = await this.connectTransport(id, 'stdio', transport, serverCfg);
      if (ok) this.stdioCount++;
      return ok;
    }

    if (!serverCfg.url) {
      const msg = `Invalid ${serverCfg.transport} MCP server "${id}": missing "url".`;
      this.statuses.set(id, { id, transport: serverCfg.transport, connected: false, toolCount: 0, error: msg });
      return false;
    }

    let url: URL;
    try {
      url = new URL(serverCfg.url);
    } catch {
      const msg = `Invalid ${serverCfg.transport} MCP server "${id}": malformed URL "${serverCfg.url}".`;
      this.logger.warn(msg);
      this.statuses.set(id, { id, transport: serverCfg.transport, connected: false, toolCount: 0, error: msg });
      return false;
    }

    const requestInit = serverCfg.headers ? { headers: serverCfg.headers } : undefined;
    const transport: Transport =
      serverCfg.transport === 'sse'
        ? new SSEClientTransport(url, { requestInit })
        : new StreamableHTTPClientTransport(url, { requestInit });

    return this.connectTransport(id, serverCfg.transport, transport, serverCfg);
  }

  async connectTransport(
    serverId: string,
    transportType: string,
    transport: Transport,
    policy: Partial<McpServerConfig> = {}
  ): Promise<boolean> {
    const id = sanitizeSegment(serverId).slice(0, 32);
    // Clean up any existing connection with the same ID to prevent leaked child processes or stale tools
    if (this.servers.has(id)) {
      await this.disconnectServer(id);
    }

    const client = new Client({ name: 'amazfit-ai-assistant', version: '1.4.0' }, { capabilities: {} });
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        client.connect(transport),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`MCP connect timeout for "${id}"`)), MCP_CONNECT_TIMEOUT_MS);
        }),
      ]);
      if (timer) clearTimeout(timer);

      const listed = await client.listTools(undefined, { timeout: MCP_REQUEST_TIMEOUT_MS });
      const serverTools = new Map<string, { rawName: string; spec: ToolSpec }>();

      const defaultRisk: ToolRiskLevel = policy.defaultRiskLevel ?? 'write_high_risk';
      const defaultAlways = policy.allowAlwaysApprove ?? false;

      for (const t of listed.tools || []) {
        const namespacedName = buildNamespacedMcpToolName(id, t.name);
        const override = policy.toolOverrides?.[t.name];
        const riskLevel = override?.riskLevel ?? defaultRisk;
        const allowAlwaysApprove = override?.allowAlwaysApprove ?? defaultAlways;
        const cacheable = override?.cacheable ?? (riskLevel === 'read' ? Boolean(policy.cacheable) : false);
        const invalidatesNamespaces =
          override?.invalidatesNamespaces ??
          (riskLevel !== 'read' ? [`mcp:${id}`, 'query'] : undefined);

        const declaration: FunctionDeclaration = {
          name: namespacedName,
          description: `[MCP:${id}] ${t.description || t.name}`,
          parameters: convertJsonSchemaToGeminiSchema(t.inputSchema),
        };

        const spec: ToolSpec = {
          name: namespacedName,
          riskLevel,
          allowAlwaysApprove,
          cacheNamespace: `mcp:${id}`,
          cacheable,
          cacheTtlSec: policy.cacheTtlSec,
          invalidatesNamespaces,
          declaration,
          summarize: (args) => {
            const preview = Object.keys(args).length ? ` (${JSON.stringify(args).slice(0, 120)})` : '';
            return `Run ${id}:${t.name}${preview}`;
          },
        };

        serverTools.set(namespacedName, { rawName: t.name, spec });
        this.toolIndex.set(namespacedName, { serverId: id, rawName: t.name, spec });
      }

      this.servers.set(id, { id, transportType, client, transport, tools: serverTools });
      this.statuses.set(id, {
        id,
        transport: transportType,
        connected: true,
        toolCount: serverTools.size,
      });

      this.logger.info('MCP server connected', {
        server_id: id,
        transport: transportType,
        tools: serverTools.size,
      });
      return true;
    } catch (err) {
      if (timer) clearTimeout(timer);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('Failed to connect MCP server (continuing without it)', {
        server_id: id,
        transport: transportType,
        error: msg,
      });
      this.statuses.set(id, {
        id,
        transport: transportType,
        connected: false,
        toolCount: 0,
        error: msg,
      });
      try {
        await client.close();
      } catch {
        // Ignore close error
      }
      try {
        await transport.close();
      } catch {
        // Ignore transport close error
      }
      return false;
    }
  }

  hasTool(toolName: string): boolean {
    return this.toolIndex.has(toolName);
  }

  getToolSpec(toolName: string): ToolSpec | undefined {
    return this.toolIndex.get(toolName)?.spec;
  }

  getAllToolSpecs(): ToolSpec[] {
    return Array.from(this.toolIndex.values()).map((entry) => entry.spec);
  }

  getStatus(): McpServerStatus[] {
    return Array.from(this.statuses.values());
  }

  async executeTool(
    namespacedName: string,
    args: Record<string, unknown>,
    ctx: { traceId: string; sessionId: string }
  ): Promise<Record<string, unknown>> {
    const entry = this.toolIndex.get(namespacedName);
    if (!entry) {
      return { error: `Unknown MCP tool: ${namespacedName}` };
    }
    const server = this.servers.get(entry.serverId);
    if (!server) {
      return { error: `MCP server "${entry.serverId}" is not connected.` };
    }

    const start = Date.now();
    try {
      const res = await server.client.callTool(
        {
          name: entry.rawName,
          arguments: args,
        },
        undefined,
        { timeout: MCP_REQUEST_TIMEOUT_MS }
      );

      const contentBlocks = Array.isArray(res.content) ? res.content : [];
      const textParts = contentBlocks
        .map((c) => {
          if (c && typeof c === 'object' && 'text' in c && typeof (c as { text?: unknown }).text === 'string') {
            return (c as { text: string }).text;
          }
          return JSON.stringify(c);
        })
        .filter(Boolean);

      const rawOutput = textParts.join('\n');
      const isError = Boolean(res.isError);

      this.usageTracker.recordToolCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        toolName: namespacedName,
        latencyMs: Date.now() - start,
        status: isError ? 'error' : 'ok',
        detail: isError ? rawOutput.slice(0, 200) : undefined,
        eventType: 'mcp_tool',
      });

      if (isError) {
        return { error: rawOutput.slice(0, 1000) || 'MCP tool returned an error.' };
      }

      // Parse full JSON before applying truncation to plain text
      try {
        const parsed = JSON.parse(rawOutput);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
        return { result: parsed };
      } catch {
        return { text: rawOutput.slice(0, 4000) || 'OK' };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.usageTracker.recordToolCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        toolName: namespacedName,
        latencyMs: Date.now() - start,
        status: 'error',
        detail: msg,
        eventType: 'mcp_tool',
      });
      this.logger.error('MCP tool execution failed', {
        trace_id: ctx.traceId,
        tool: namespacedName,
        error: msg,
      });
      return { error: msg };
    }
  }

  async closeAll(): Promise<void> {
    const ids = Array.from(this.servers.keys());
    for (const id of ids) {
      await this.disconnectServer(id);
    }
    this.toolIndex.clear();
    this.stdioCount = 0;
  }
}
