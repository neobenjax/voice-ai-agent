import { Router } from 'express';
import { UsageTracker } from '../observability/usageTracker';
import { AppStore } from '../db/store';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function createUsageRoutes(usageTracker: UsageTracker, store: AppStore): Router {
  const router = Router();

  router.get('/summary', (_req, res) => {
    res.json(usageTracker.getSummary());
  });

  router.get('/traces', (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    res.json({ traces: usageTracker.getRecentTraces(limit) });
  });

  return router;
}

export function createDashboardRoute(usageTracker: UsageTracker, store: AppStore): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const summary = usageTracker.getSummary();
    const traces = usageTracker.getRecentTraces(50);
    const rules = store.listHitlRules();
    const tokenParam = typeof req.query.token === 'string' ? encodeURIComponent(req.query.token) : '';

    const rowsHtml = traces
      .map(
        (t) => {
          const audioCell =
            t.event_type === 'gemini_tts' && t.status === 'ok' && t.detail
              ? `<audio controls preload="none" style="height:28px;width:190px" src="/api/audio/${escapeHtml(
                  t.detail
                )}?token=${tokenParam}"></audio>`
              : '-';
          return `<tr>
          <td><code>${escapeHtml(t.created_at || '')}</code></td>
          <td><code>${escapeHtml(t.trace_id.slice(0, 8))}</code></td>
          <td>${escapeHtml(t.event_type)}</td>
          <td><code>${escapeHtml(t.model_or_tool)}</code></td>
          <td>${t.prompt_tokens} / ${t.output_tokens}${t.thinking_tokens ? ` (+${t.thinking_tokens}t)` : ''}</td>
          <td>${t.tts_chars}</td>
          <td>${t.latency_ms} ms</td>
          <td>$${t.estimated_cost_usd.toFixed(6)}</td>
          <td><span class="badge ${escapeHtml(t.status)}">${escapeHtml(t.status)}</span></td>
          <td>${audioCell}</td>
        </tr>`;
        }
      )
      .join('');

    const rulesHtml = rules.length
      ? rules
          .map((r) => `<li><code>${escapeHtml(r.tool_name)}</code> — ${escapeHtml(r.decision)} (${escapeHtml(r.created_at)})</li>`)
          .join('')
      : '<li>No Always-Approve rules saved yet (all tool calls require watch confirmation).</li>';

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Amazfit AI Assistant — Usage & Trace Dashboard</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 24px; }
    h1, h2 { margin-top: 0; color: #f8fafc; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; margin-bottom: 24px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 16px; }
    .metric { font-size: 1.6rem; font-weight: 700; color: #38bdf8; margin: 6px 0; }
    .sub { font-size: 0.85rem; color: #94a3b8; }
    table { width: 100%; border-collapse: collapse; background: #1e293b; border-radius: 10px; overflow: hidden; font-size: 0.85rem; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #334155; }
    th { background: #0b1220; color: #94a3b8; }
    .badge { padding: 2px 8px; border-radius: 999px; font-weight: 600; font-size: 0.75rem; }
    .badge.ok { background: #064e3b; color: #6ee7b7; }
    .badge.error { background: #7f1d1d; color: #fca5a5; }
    .badge.blocked { background: #78350f; color: #fcd34d; }
    a { color: #38bdf8; }
  </style>
</head>
<body>
  <h1>Amazfit Balance AI Assistant — Observability & Budget</h1>
  <div class="grid">
    <div class="card">
      <div class="sub">Today's Estimated Spend</div>
      <div class="metric">$${summary.daily.estimated_cost_usd.toFixed(5)}</div>
      <div class="sub">Budget: $${summary.daily.budget_usd.toFixed(2)} | Remaining: $${summary.daily.remaining_usd.toFixed(4)}</div>
      <div class="sub">Turns: ${summary.daily.unique_traces} | Tokens: ${summary.daily.prompt_tokens + summary.daily.output_tokens}</div>
    </div>
    <div class="card">
      <div class="sub">Monthly Estimated Spend</div>
      <div class="metric">$${summary.monthly.estimated_cost_usd.toFixed(5)}</div>
      <div class="sub">Budget: $${summary.monthly.budget_usd.toFixed(2)} | Remaining: $${summary.monthly.remaining_usd.toFixed(4)}</div>
      <div class="sub">Hard Stop: ${summary.hard_stop_enabled ? 'ENABLED' : 'WARN ONLY'}</div>
    </div>
    <div class="card">
      <div class="sub">Quick Links</div>
      <p><a href="/auth/google">Connect / Refresh Google OAuth</a></p>
      <p><a href="/api/usage/summary">JSON Usage Summary</a> | <a href="/api/usage/traces">JSON Traces</a></p>
    </div>
  </div>

  <h2>Saved HITL Always-Approve Rules</h2>
  <div class="card" style="margin-bottom:24px;">
    <ul>${rulesHtml}</ul>
  </div>

  <h2>Recent API Traces (Last 50 Events)</h2>
  <table>
    <thead>
      <tr>
        <th>Timestamp</th>
        <th>Trace</th>
        <th>Type</th>
        <th>Model / Tool</th>
        <th>In / Out Tokens</th>
        <th>TTS Chars</th>
        <th>Latency</th>
        <th>Est. Cost</th>
        <th>Status</th>
        <th>TTS Audio</th>
      </tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="10">No events recorded yet.</td></tr>'}</tbody>
  </table>
</body>
</html>`);
  });

  return router;
}
