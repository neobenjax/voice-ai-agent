import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// Node 22 built-in SQLite (zero native compilation required)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (location: string) => SqliteDatabase;
};

interface SqliteStatement {
  run: (...params: unknown[]) => { changes: number; lastInsertRowid: number | bigint };
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Record<string, unknown>[];
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
}

export interface ChatMessageRow {
  id: number;
  session_id: string;
  role: 'user' | 'model' | 'tool';
  content: string;
  created_at: string;
}

export interface OAuthTokenRecord {
  provider: string;
  access_token: string | null;
  refresh_token: string | null;
  expiry_date: number | null;
  scope: string | null;
  token_type: string | null;
  updated_at: string;
}

export interface HitlRuleRecord {
  tool_name: string;
  decision: 'always_approve';
  created_at: string;
}

export interface PendingActionRecord {
  action_id: string;
  session_id: string;
  trace_id: string;
  tool_name: string;
  tool_args_json: string;
  summary: string;
  risk_level: string;
  allow_always_approve: number;
  status: 'pending' | 'approved' | 'always_approved' | 'cancelled' | 'executed' | 'failed';
  created_at: string;
  resolved_at: string | null;
}

export interface UsageEventRecord {
  id?: number;
  trace_id: string;
  session_id: string;
  event_type: 'gemini_chat' | 'gemini_tts' | 'free_tts' | 'free_stt' | 'google_tool' | 'mcp_tool' | 'cache_hit' | 'budget_blocked';
  model_or_tool: string;
  prompt_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  tts_chars: number;
  audio_bytes_in: number;
  audio_bytes_out: number;
  latency_ms: number;
  estimated_cost_usd: number;
  status: 'ok' | 'error' | 'blocked';
  detail: string | null;
  created_at?: string;
}

export interface UsageEventQueryOptions {
  from?: string;
  to?: string;
  limit?: number;
}

export class AppStore {
  private db: SqliteDatabase;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);

      CREATE TABLE IF NOT EXISTS oauth_tokens (
        provider TEXT PRIMARY KEY,
        access_token TEXT,
        refresh_token TEXT,
        expiry_date INTEGER,
        scope TEXT,
        token_type TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hitl_rules (
        tool_name TEXT PRIMARY KEY,
        decision TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_actions (
        action_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        trace_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        tool_args_json TEXT NOT NULL,
        summary TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        allow_always_approve INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        model_or_tool TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        thinking_tokens INTEGER NOT NULL DEFAULT 0,
        tts_chars INTEGER NOT NULL DEFAULT 0,
        audio_bytes_in INTEGER NOT NULL DEFAULT 0,
        audio_bytes_out INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ok',
        detail TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_events(created_at);
      CREATE INDEX IF NOT EXISTS idx_usage_trace ON usage_events(trace_id);

      CREATE TABLE IF NOT EXISTS response_cache (
        cache_key TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        value_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cache_ns ON response_cache(namespace);
      CREATE INDEX IF NOT EXISTS idx_cache_exp ON response_cache(expires_at);

      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  // --- Sessions & Messages ---

  ensureSession(sessionId?: string): string {
    const id = sessionId && sessionId.trim() ? sessionId.trim() : crypto.randomUUID();
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT session_id FROM sessions WHERE session_id = ?').get(id);
    if (!existing) {
      this.db
        .prepare('INSERT INTO sessions (session_id, created_at, updated_at) VALUES (?, ?, ?)')
        .run(id, now, now);
    } else {
      this.db.prepare('UPDATE sessions SET updated_at = ? WHERE session_id = ?').run(now, id);
    }
    return id;
  }

  addMessage(sessionId: string, role: 'user' | 'model' | 'tool', content: string): void {
    this.ensureSession(sessionId);
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)')
      .run(sessionId, role, content, now);
  }

  getMessages(sessionId: string, limit = 20): ChatMessageRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, session_id, role, content, created_at
         FROM messages
         WHERE session_id = ?
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(sessionId, limit) as unknown as ChatMessageRow[];
    return rows.reverse();
  }

  // --- OAuth Tokens ---

  saveOAuthTokens(provider: string, tokens: Partial<OAuthTokenRecord>): void {
    const now = new Date().toISOString();
    const existing = this.getOAuthTokens(provider);
    const mergedRefresh = tokens.refresh_token || existing?.refresh_token || null;

    this.db
      .prepare(
        `INSERT INTO oauth_tokens (provider, access_token, refresh_token, expiry_date, scope, token_type, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET
           access_token = excluded.access_token,
           refresh_token = COALESCE(excluded.refresh_token, oauth_tokens.refresh_token),
           expiry_date = excluded.expiry_date,
           scope = COALESCE(excluded.scope, oauth_tokens.scope),
           token_type = COALESCE(excluded.token_type, oauth_tokens.token_type),
           updated_at = excluded.updated_at`
      )
      .run(
        provider,
        tokens.access_token ?? existing?.access_token ?? null,
        mergedRefresh,
        tokens.expiry_date ?? existing?.expiry_date ?? null,
        tokens.scope ?? existing?.scope ?? null,
        tokens.token_type ?? existing?.token_type ?? null,
        now
      );
  }

  getOAuthTokens(provider: string): OAuthTokenRecord | null {
    const row = this.db
      .prepare('SELECT * FROM oauth_tokens WHERE provider = ?')
      .get(provider) as unknown as OAuthTokenRecord | undefined;
    return row ?? null;
  }

  // --- HITL Rules & Pending Actions ---

  setHitlRule(toolName: string, decision: 'always_approve'): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO hitl_rules (tool_name, decision, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(tool_name) DO UPDATE SET decision = excluded.decision, created_at = excluded.created_at`
      )
      .run(toolName, decision, now);
  }

  getHitlRule(toolName: string): HitlRuleRecord | null {
    const row = this.db
      .prepare('SELECT * FROM hitl_rules WHERE tool_name = ?')
      .get(toolName) as unknown as HitlRuleRecord | undefined;
    return row ?? null;
  }

  listHitlRules(): HitlRuleRecord[] {
    return this.db
      .prepare('SELECT * FROM hitl_rules ORDER BY tool_name ASC')
      .all() as unknown as HitlRuleRecord[];
  }

  deleteHitlRule(toolName: string): boolean {
    const res = this.db.prepare('DELETE FROM hitl_rules WHERE tool_name = ?').run(toolName);
    return res.changes > 0;
  }

  clearAllHitlRules(): number {
    const res = this.db.prepare('DELETE FROM hitl_rules').run();
    return res.changes;
  }

  createPendingAction(action: Omit<PendingActionRecord, 'created_at' | 'resolved_at'>): PendingActionRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pending_actions (
          action_id, session_id, trace_id, tool_name, tool_args_json,
          summary, risk_level, allow_always_approve, status, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        action.action_id,
        action.session_id,
        action.trace_id,
        action.tool_name,
        action.tool_args_json,
        action.summary,
        action.risk_level,
        action.allow_always_approve,
        action.status,
        now
      );
    return { ...action, created_at: now, resolved_at: null };
  }

  getPendingAction(actionId: string): PendingActionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM pending_actions WHERE action_id = ?')
      .get(actionId) as unknown as PendingActionRecord | undefined;
    return row ?? null;
  }

  updatePendingActionStatus(
    actionId: string,
    status: PendingActionRecord['status']
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE pending_actions SET status = ?, resolved_at = ? WHERE action_id = ?')
      .run(status, now, actionId);
  }

  // --- Usage & Traceability Events ---

  recordUsageEvent(event: UsageEventRecord): void {
    const now = event.created_at || new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO usage_events (
          trace_id, session_id, event_type, model_or_tool,
          prompt_tokens, output_tokens, thinking_tokens, tts_chars,
          audio_bytes_in, audio_bytes_out, latency_ms, estimated_cost_usd,
          status, detail, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.trace_id,
        event.session_id,
        event.event_type,
        event.model_or_tool,
        event.prompt_tokens,
        event.output_tokens,
        event.thinking_tokens,
        event.tts_chars,
        event.audio_bytes_in,
        event.audio_bytes_out,
        event.latency_ms,
        event.estimated_cost_usd,
        event.status,
        event.detail,
        now
      );
  }

  getUsageAggregateSince(isoStart: string): {
    total_events: number;
    unique_traces: number;
    prompt_tokens: number;
    output_tokens: number;
    thinking_tokens: number;
    tts_chars: number;
    estimated_cost_usd: number;
  } {
    const row = this.db
      .prepare(
        `SELECT
          COUNT(*) as total_events,
          COUNT(DISTINCT trace_id) as unique_traces,
          COALESCE(SUM(prompt_tokens), 0) as prompt_tokens,
          COALESCE(SUM(output_tokens), 0) as output_tokens,
          COALESCE(SUM(thinking_tokens), 0) as thinking_tokens,
          COALESCE(SUM(tts_chars), 0) as tts_chars,
          COALESCE(SUM(estimated_cost_usd), 0) as estimated_cost_usd
         FROM usage_events
         WHERE created_at >= ?`
      )
      .get(isoStart) as Record<string, number>;

    return {
      total_events: Number(row.total_events || 0),
      unique_traces: Number(row.unique_traces || 0),
      prompt_tokens: Number(row.prompt_tokens || 0),
      output_tokens: Number(row.output_tokens || 0),
      thinking_tokens: Number(row.thinking_tokens || 0),
      tts_chars: Number(row.tts_chars || 0),
      estimated_cost_usd: Number(row.estimated_cost_usd || 0),
    };
  }

  getUsageEvents(options: UsageEventQueryOptions = {}): UsageEventRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (options.from) {
      clauses.push('created_at >= ?');
      params.push(options.from);
    }
    if (options.to) {
      clauses.push('created_at < ?');
      params.push(options.to);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const hasLimit =
      typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0;
    const limitSql = hasLimit ? 'LIMIT ?' : '';
    if (hasLimit) {
      params.push(Math.floor(options.limit!));
    }

    const sql = `SELECT * FROM usage_events ${whereSql} ORDER BY id DESC ${limitSql}`.trim();
    return this.db.prepare(sql).all(...params) as unknown as UsageEventRecord[];
  }

  getRecentUsageEvents(limit = 50): UsageEventRecord[] {
    return this.getUsageEvents({ limit });
  }

  // --- Response & Tool Cache ---

  getCache<T>(cacheKey: string): T | null {
    const now = Date.now();
    const row = this.db
      .prepare('SELECT value_json, expires_at FROM response_cache WHERE cache_key = ?')
      .get(cacheKey) as { value_json?: string; expires_at?: number } | undefined;

    if (!row || typeof row.value_json !== 'string') {
      return null;
    }
    if (typeof row.expires_at === 'number' && row.expires_at <= now) {
      this.db.prepare('DELETE FROM response_cache WHERE cache_key = ?').run(cacheKey);
      return null;
    }

    this.db.prepare('UPDATE response_cache SET hit_count = hit_count + 1 WHERE cache_key = ?').run(cacheKey);
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      this.db.prepare('DELETE FROM response_cache WHERE cache_key = ?').run(cacheKey);
      return null;
    }
  }

  setCache(cacheKey: string, namespace: string, value: unknown, ttlSec: number): void {
    if (ttlSec <= 0) return;
    const now = Date.now();
    const expiresAt = now + Math.floor(ttlSec * 1000);
    const createdAt = new Date(now).toISOString();
    const valueJson = JSON.stringify(value);

    this.db
      .prepare(
        `INSERT INTO response_cache (cache_key, namespace, value_json, expires_at, hit_count, created_at)
         VALUES (?, ?, ?, ?, 0, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           namespace = excluded.namespace,
           value_json = excluded.value_json,
           expires_at = excluded.expires_at,
           created_at = excluded.created_at`
      )
      .run(cacheKey, namespace, valueJson, expiresAt, createdAt);
  }

  invalidateCacheNamespace(namespace: string): number {
    const res = this.db.prepare('DELETE FROM response_cache WHERE namespace = ?').run(namespace);
    return res.changes;
  }

  clearAllCache(): number {
    const res = this.db.prepare('DELETE FROM response_cache').run();
    return res.changes;
  }

  clearExpiredCache(): number {
    const res = this.db.prepare('DELETE FROM response_cache WHERE expires_at <= ?').run(Date.now());
    return res.changes;
  }

  getCacheStats(): { entries: number; total_hits: number } {
    this.clearExpiredCache();
    const row = this.db
      .prepare('SELECT COUNT(*) as entries, COALESCE(SUM(hit_count), 0) as total_hits FROM response_cache')
      .get() as { entries?: number; total_hits?: number } | undefined;
    return {
      entries: Number(row?.entries || 0),
      total_hits: Number(row?.total_hits || 0),
    };
  }

  // --- Key-Value Metadata (e.g., Drive Tracker IDs) ---

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as
      | { value?: string }
      | undefined;
    return typeof row?.value === 'string' ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO app_meta (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, now);
  }
}
