import { Router } from 'express';
import { UsageTracker } from '../observability/usageTracker';
import { AppStore } from '../db/store';

const MAX_TRACE_LIMIT = 1000;

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseIsoParam(raw: unknown): { value?: string; error?: string } {
  if (raw === undefined || raw === null || raw === '') {
    return {};
  }
  if (typeof raw !== 'string') {
    return { error: 'Timestamp parameter must be an ISO-8601 string.' };
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    return { error: `Invalid ISO-8601 timestamp: "${raw}"` };
  }
  return { value: new Date(ms).toISOString() };
}

export function createUsageRoutes(usageTracker: UsageTracker, _store: AppStore): Router {
  const router = Router();

  router.get('/summary', (_req, res) => {
    res.json(usageTracker.getSummary());
  });

  router.get('/traces', (req, res) => {
    const fromParsed = parseIsoParam(req.query.from);
    if (fromParsed.error) {
      res.status(400).json({ error: `Invalid "from" parameter: ${fromParsed.error}` });
      return;
    }

    const toParsed = parseIsoParam(req.query.to);
    if (toParsed.error) {
      res.status(400).json({ error: `Invalid "to" parameter: ${toParsed.error}` });
      return;
    }

    const rawLimit = typeof req.query.limit === 'string' ? req.query.limit.trim().toLowerCase() : '';
    let limit: number;
    if (rawLimit === 'all') {
      limit = MAX_TRACE_LIMIT;
    } else if (rawLimit !== '') {
      const n = Number(rawLimit);
      if (!Number.isFinite(n) || n < 1) {
        res.status(400).json({ error: 'Invalid "limit" parameter: must be a positive integer or "all".' });
        return;
      }
      limit = Math.min(MAX_TRACE_LIMIT, Math.floor(n));
    } else if (fromParsed.value || toParsed.value) {
      limit = MAX_TRACE_LIMIT;
    } else {
      limit = 50;
    }

    const traces = usageTracker.getTraces({
      from: fromParsed.value,
      to: toParsed.value,
      limit,
    });

    res.json({ traces, count: traces.length });
  });

  return router;
}

export function createDashboardRoute(usageTracker: UsageTracker, store: AppStore): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const summary = usageTracker.getSummary();
    const rules = store.listHitlRules();
    const tokenParam = typeof req.query.token === 'string' ? encodeURIComponent(req.query.token) : '';
    const tokenQuery = tokenParam ? `?token=${tokenParam}` : '';

    const rulesHtml = rules.length
      ? rules
          .map(
            (r) => `<li class="rule-item" data-tool="${escapeHtml(r.tool_name)}">
          <div class="rule-meta">
            <code>${escapeHtml(r.tool_name)}</code>
            <span class="sub">— ${escapeHtml(r.decision)} (<span class="local-time" data-iso="${escapeHtml(r.created_at)}">${escapeHtml(r.created_at)}</span>)</span>
          </div>
          <button type="button" class="btn btn-danger-outline revoke-rule-btn" data-tool="${escapeHtml(r.tool_name)}">Revoke</button>
        </li>`
          )
          .join('')
      : '<li class="empty-rules">No Always-Approve rules saved yet (all tool calls require watch confirmation).</li>';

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
    .section-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
    .section-header h2 { margin-bottom: 0; }
    .rules-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 10px; }
    .rule-item { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; background: #0f172a; border: 1px solid #334155; border-radius: 8px; }
    .rule-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .empty-rules { color: #94a3b8; font-size: 0.9rem; }
    .status-msg { margin-top: 10px; font-size: 0.85rem; min-height: 1.2em; }
    .status-msg.ok { color: #6ee7b7; }
    .status-msg.error { color: #fca5a5; }
    .filter-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 14px; background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 12px 16px; }
    .filter-group { display: flex; align-items: center; gap: 8px; }
    .filter-group label { font-size: 0.85rem; color: #94a3b8; font-weight: 500; }
    select, input[type="date"] { background: #0f172a; color: #e2e8f0; border: 1px solid #475569; border-radius: 6px; padding: 6px 10px; font-size: 0.85rem; }
    select:focus, input[type="date"]:focus { outline: 2px solid #38bdf8; outline-offset: 1px; }
    .btn { background: #334155; color: #f8fafc; border: 1px solid #475569; border-radius: 6px; padding: 6px 12px; font-size: 0.85rem; font-weight: 600; cursor: pointer; transition: background 0.15s ease, border-color 0.15s ease; }
    .btn:hover:not(:disabled) { background: #475569; }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-danger { background: #991b1b; border-color: #dc2626; color: #fee2e2; }
    .btn-danger:hover:not(:disabled) { background: #b91c1c; }
    .btn-danger-outline { background: transparent; border-color: #ef4444; color: #fca5a5; padding: 4px 10px; font-size: 0.8rem; }
    .btn-danger-outline:hover:not(:disabled) { background: #7f1d1d; color: #fee2e2; }
    .hidden { display: none; }
    .table-wrap { overflow-x: auto; border-radius: 10px; border: 1px solid #334155; }
    table { width: 100%; border-collapse: collapse; background: #1e293b; font-size: 0.85rem; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #334155; }
    th { background: #0b1220; color: #94a3b8; white-space: nowrap; }
    .badge { padding: 2px 8px; border-radius: 999px; font-weight: 600; font-size: 0.75rem; }
    .badge.ok { background: #064e3b; color: #6ee7b7; }
    .badge.error { background: #7f1d1d; color: #fca5a5; }
    .badge.blocked { background: #78350f; color: #fcd34d; }
    .badge.steps { background: #1e3a5f; color: #7dd3fc; margin-left: 6px; }
    tr.thread-header { background: #132036; cursor: pointer; border-top: 2px solid #334155; }
    tr.thread-header:hover { background: #1a2c4a; }
    tr.thread-header td:first-child { border-left: 3px solid #38bdf8; }
    tr.thread-step { background: #1a2436; }
    tr.thread-step td:first-child { padding-left: 26px; border-left: 3px solid #334155; color: #94a3b8; }
    tr.thread-step.hidden { display: none; }
    .thread-toggle { display: inline-block; width: 14px; color: #38bdf8; font-weight: 700; margin-right: 4px; }
    .step-arrow { color: #64748b; margin-right: 6px; }
    .cost-free { color: #6ee7b7; font-weight: 600; }
    .pipeline-flow { font-size: 0.78rem; color: #cbd5e1; }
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
      <p><a href="/api/usage/summary${tokenQuery}">JSON Usage Summary</a> | <a href="/api/usage/traces${tokenQuery}">JSON Traces</a></p>
    </div>
  </div>

  <div class="section-header">
    <h2>Saved HITL Always-Approve Rules</h2>
    <button type="button" id="reset-all-rules-btn" class="btn btn-danger"${rules.length === 0 ? ' disabled' : ''}>Reset All Rules</button>
  </div>
  <div class="card" style="margin-bottom:24px;">
    <ul id="rules-list" class="rules-list">${rulesHtml}</ul>
    <div id="rules-status" class="status-msg" aria-live="polite"></div>
  </div>

  <div class="section-header">
    <h2>Recent API Traces</h2>
    <span id="traces-count" class="sub">Loading traces...</span>
  </div>
  <div class="filter-bar">
    <div class="filter-group">
      <label for="trace-day-filter">Day:</label>
      <select id="trace-day-filter">
        <option value="today" selected>Today</option>
        <option value="yesterday">Yesterday</option>
        <option value="custom">Custom Date</option>
        <option value="all">All Days</option>
      </select>
    </div>
    <div id="custom-date-group" class="filter-group hidden">
      <label for="trace-date-input">Date:</label>
      <input type="date" id="trace-date-input" />
    </div>
    <div class="filter-group">
      <label for="trace-limit-filter">Max Results:</label>
      <select id="trace-limit-filter">
        <option value="25">25</option>
        <option value="50">50</option>
        <option value="100">100</option>
        <option value="200">200</option>
        <option value="all" selected>All</option>
      </select>
    </div>
    <button type="button" id="trace-refresh-btn" class="btn">Refresh</button>
  </div>
  <div class="table-wrap">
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
      <tbody id="traces-tbody">
        <tr><td colspan="10">Loading traces...</td></tr>
      </tbody>
    </table>
  </div>

  <script>
    (function () {
      const urlParams = new URLSearchParams(window.location.search);
      const authToken = urlParams.get('token') || '';
      const authHeaders = authToken ? { Authorization: 'Bearer ' + authToken } : {};

      function escapeHtml(value) {
        return String(value ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function formatLocalTime(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        return d.toLocaleString();
      }

      function getLocalDateString(offsetDays) {
        const d = new Date();
        d.setDate(d.getDate() + offsetDays);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return y + '-' + m + '-' + day;
      }

      function getLocalDayBoundsIso(yyyyMmDd) {
        const parts = yyyyMmDd.split('-').map(Number);
        const start = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
        const end = new Date(parts[0], parts[1] - 1, parts[2] + 1, 0, 0, 0, 0);
        return { from: start.toISOString(), to: end.toISOString() };
      }

      // Format server-rendered rule timestamps to browser local time
      document.querySelectorAll('.local-time[data-iso]').forEach((el) => {
        const iso = el.getAttribute('data-iso');
        if (iso) {
          el.textContent = formatLocalTime(iso);
          el.title = iso;
        }
      });

      // --- HITL Always-Approve Rules Management ---
      const rulesList = document.getElementById('rules-list');
      const resetAllBtn = document.getElementById('reset-all-rules-btn');
      const rulesStatus = document.getElementById('rules-status');

      function setRulesStatus(message, isError) {
        rulesStatus.textContent = message;
        rulesStatus.className = 'status-msg ' + (isError ? 'error' : 'ok');
      }

      function updateRulesEmptyState() {
        const items = rulesList.querySelectorAll('.rule-item');
        if (items.length === 0) {
          rulesList.innerHTML =
            '<li class="empty-rules">No Always-Approve rules saved yet (all tool calls require watch confirmation).</li>';
          resetAllBtn.disabled = true;
        } else {
          resetAllBtn.disabled = false;
        }
      }

      rulesList.addEventListener('click', async (event) => {
        const btn = event.target.closest('.revoke-rule-btn');
        if (!btn) return;

        const toolName = btn.getAttribute('data-tool');
        if (!toolName) return;

        const confirmed = window.confirm(
          'Revoke Always-Approve rule for "' +
            toolName +
            '"? Future calls to this tool will require watch confirmation.'
        );
        if (!confirmed) return;

        btn.disabled = true;
        try {
          const res = await fetch('/api/hitl/rules/' + encodeURIComponent(toolName), {
            method: 'DELETE',
            headers: authHeaders,
          });
          if (!res.ok) {
            throw new Error('Request failed (' + res.status + ')');
          }
          const item = btn.closest('.rule-item');
          if (item) item.remove();
          updateRulesEmptyState();
          setRulesStatus('Revoked Always-Approve rule for "' + toolName + '".', false);
        } catch (err) {
          btn.disabled = false;
          setRulesStatus('Failed to revoke rule: ' + (err.message || err), true);
        }
      });

      resetAllBtn.addEventListener('click', async () => {
        const count = rulesList.querySelectorAll('.rule-item').length;
        if (count === 0) return;

        const confirmed = window.confirm(
          'Reset all ' +
            count +
            ' Always-Approve rule' +
            (count === 1 ? '' : 's') +
            '? All future tool calls will require watch confirmation.'
        );
        if (!confirmed) return;

        resetAllBtn.disabled = true;
        try {
          const res = await fetch('/api/hitl/rules', {
            method: 'DELETE',
            headers: authHeaders,
          });
          if (!res.ok) {
            throw new Error('Request failed (' + res.status + ')');
          }
          const data = await res.json();
          rulesList.innerHTML = '';
          updateRulesEmptyState();
          setRulesStatus('Cleared ' + (data.deletedCount ?? count) + ' Always-Approve rule(s).', false);
        } catch (err) {
          updateRulesEmptyState();
          setRulesStatus('Failed to reset rules: ' + (err.message || err), true);
        }
      });

      // --- Recent API Traces Filtering ---
      const daySelect = document.getElementById('trace-day-filter');
      const customDateGroup = document.getElementById('custom-date-group');
      const dateInput = document.getElementById('trace-date-input');
      const limitSelect = document.getElementById('trace-limit-filter');
      const refreshBtn = document.getElementById('trace-refresh-btn');
      const tracesTbody = document.getElementById('traces-tbody');
      const tracesCount = document.getElementById('traces-count');

      dateInput.value = getLocalDateString(0);

      function syncDateVisibility() {
        if (daySelect.value === 'custom') {
          customDateGroup.classList.remove('hidden');
        } else {
          customDateGroup.classList.add('hidden');
        }
      }

      function renderAudioPlayer(audioId) {
        if (!audioId) return '-';
        const tokenSuffix = authToken ? '?token=' + encodeURIComponent(authToken) : '';
        return (
          '<audio controls preload="none" style="height:28px;width:190px" src="/api/audio/' +
          escapeHtml(audioId) +
          tokenSuffix +
          '"></audio>'
        );
      }

      function isPlayableTts(t) {
        return (t.event_type === 'gemini_tts' || t.event_type === 'free_tts') && t.status === 'ok' && Boolean(t.detail);
      }

      function renderStepRow(t, threadKey) {
        const audioCell = isPlayableTts(t) ? renderAudioPlayer(t.detail) : '-';
        const localTs = formatLocalTime(t.created_at || '');
        const thinkingText = t.thinking_tokens ? ' (+' + t.thinking_tokens + 't)' : '';
        const costNum = typeof t.estimated_cost_usd === 'number' ? t.estimated_cost_usd : 0;
        const costClass = costNum === 0 ? ' class="cost-free"' : '';

        return (
          '<tr class="thread-step" data-thread="' + escapeHtml(threadKey) + '">' +
          '<td title="' + escapeHtml(t.created_at || '') + '"><span class="step-arrow">↳</span><code>' + escapeHtml(localTs) + '</code></td>' +
          '<td><code>' + escapeHtml(String(t.trace_id || '').slice(0, 8)) + '</code></td>' +
          '<td>' + escapeHtml(t.event_type) + '</td>' +
          '<td><code>' + escapeHtml(t.model_or_tool) + '</code></td>' +
          '<td>' + escapeHtml(t.prompt_tokens) + ' / ' + escapeHtml(t.output_tokens) + escapeHtml(thinkingText) + '</td>' +
          '<td>' + escapeHtml(t.tts_chars) + '</td>' +
          '<td>' + escapeHtml(t.latency_ms) + ' ms</td>' +
          '<td' + costClass + '>$' + escapeHtml(costNum.toFixed(6)) + '</td>' +
          '<td><span class="badge ' + escapeHtml(t.status) + '">' + escapeHtml(t.status) + '</span></td>' +
          '<td>' + audioCell + '</td>' +
          '</tr>'
        );
      }

      function groupTracesByThread(traces) {
        const map = new Map();
        for (const t of traces) {
          const key = t.trace_id || ('single_' + (t.id ?? Math.random()));
          if (!map.has(key)) {
            map.set(key, []);
          }
          map.get(key).push(t);
        }
        // Order threads newest-first; within each thread order steps chronologically (earliest -> latest)
        const groups = [];
        for (const [traceId, items] of map.entries()) {
          const steps = items.slice().sort((a, b) => {
            const ta = Date.parse(a.created_at || '') || 0;
            const tb = Date.parse(b.created_at || '') || 0;
            if (ta !== tb) return ta - tb;
            return (a.id || 0) - (b.id || 0);
          });
          groups.push({ traceId, steps });
        }
        return groups;
      }

      function renderThreadGroup(group, idx) {
        const threadKey = 't_' + idx;
        const steps = group.steps;
        const first = steps[0];
        const totalPrompt = steps.reduce((s, r) => s + (Number(r.prompt_tokens) || 0), 0);
        const totalOut = steps.reduce((s, r) => s + (Number(r.output_tokens) || 0), 0);
        const totalThink = steps.reduce((s, r) => s + (Number(r.thinking_tokens) || 0), 0);
        const totalTtsChars = steps.reduce((s, r) => s + (Number(r.tts_chars) || 0), 0);
        const totalLatency = steps.reduce((s, r) => s + (Number(r.latency_ms) || 0), 0);
        const totalCost = steps.reduce((s, r) => s + (Number(r.estimated_cost_usd) || 0), 0);
        const hasBlocked = steps.some((r) => r.status === 'blocked');
        const hasError = steps.some((r) => r.status === 'error');
        const threadStatus = hasBlocked ? 'blocked' : hasError ? 'error' : 'ok';
        const ttsStep = steps.slice().reverse().find(isPlayableTts);
        const audioCell = ttsStep ? renderAudioPlayer(ttsStep.detail) : '-';
        const flow = steps.map((r) => r.event_type).join(' → ');
        const thinkingText = totalThink ? ' (+' + totalThink + 't)' : '';
        const costClass = totalCost === 0 ? ' class="cost-free"' : '';
        const localTs = formatLocalTime(first?.created_at || '');

        const headerRow =
          '<tr class="thread-header" data-toggle-thread="' + escapeHtml(threadKey) + '">' +
          '<td title="' + escapeHtml(first?.created_at || '') + '"><span class="thread-toggle">▾</span><code>' + escapeHtml(localTs) + '</code></td>' +
          '<td><code>' + escapeHtml(String(group.traceId || '').slice(0, 8)) + '</code></td>' +
          '<td><strong>Turn</strong><span class="badge steps">' + steps.length + (steps.length === 1 ? ' step' : ' steps') + '</span></td>' +
          '<td class="pipeline-flow">' + escapeHtml(flow) + '</td>' +
          '<td><strong>' + escapeHtml(totalPrompt) + ' / ' + escapeHtml(totalOut) + escapeHtml(thinkingText) + '</strong></td>' +
          '<td>' + escapeHtml(totalTtsChars) + '</td>' +
          '<td><strong>' + escapeHtml(totalLatency) + ' ms</strong></td>' +
          '<td' + costClass + '><strong>$' + escapeHtml(totalCost.toFixed(6)) + '</strong></td>' +
          '<td><span class="badge ' + escapeHtml(threadStatus) + '">' + escapeHtml(threadStatus) + '</span></td>' +
          '<td onclick="event.stopPropagation()">' + audioCell + '</td>' +
          '</tr>';

        return headerRow + steps.map((s) => renderStepRow(s, threadKey)).join('');
      }

      tracesTbody.addEventListener('click', (event) => {
        if (event.target.closest('audio')) return;
        const header = event.target.closest('tr.thread-header');
        if (!header) return;
        const threadKey = header.getAttribute('data-toggle-thread');
        if (!threadKey) return;
        const rows = tracesTbody.querySelectorAll('tr.thread-step[data-thread="' + threadKey + '"]');
        let collapsed = false;
        rows.forEach((row) => {
          row.classList.toggle('hidden');
          collapsed = row.classList.contains('hidden');
        });
        const icon = header.querySelector('.thread-toggle');
        if (icon) icon.textContent = collapsed ? '▸' : '▾';
      });

      async function loadTraces() {
        syncDateVisibility();
        const dayMode = daySelect.value;
        const limitVal = limitSelect.value;
        const params = new URLSearchParams();
        let dayLabel = 'All Days';

        if (dayMode === 'today') {
          const todayStr = getLocalDateString(0);
          const bounds = getLocalDayBoundsIso(todayStr);
          params.set('from', bounds.from);
          params.set('to', bounds.to);
          dayLabel = 'Today (' + todayStr + ')';
        } else if (dayMode === 'yesterday') {
          const yestStr = getLocalDateString(-1);
          const bounds = getLocalDayBoundsIso(yestStr);
          params.set('from', bounds.from);
          params.set('to', bounds.to);
          dayLabel = 'Yesterday (' + yestStr + ')';
        } else if (dayMode === 'custom') {
          const chosenDate = dateInput.value || getLocalDateString(0);
          dateInput.value = chosenDate;
          const bounds = getLocalDayBoundsIso(chosenDate);
          params.set('from', bounds.from);
          params.set('to', bounds.to);
          dayLabel = chosenDate;
        }

        if (limitVal) {
          params.set('limit', limitVal);
        }

        tracesCount.textContent = 'Loading...';
        try {
          const res = await fetch('/api/usage/traces?' + params.toString(), {
            headers: authHeaders,
          });
          if (!res.ok) {
            throw new Error('Request failed (' + res.status + ')');
          }
          const data = await res.json();
          const traces = Array.isArray(data.traces) ? data.traces : [];
          const groups = groupTracesByThread(traces);
          tracesCount.textContent =
            'Showing ' +
            groups.length +
            ' turn' +
            (groups.length === 1 ? '' : 's') +
            ' (' +
            traces.length +
            ' event' +
            (traces.length === 1 ? '' : 's') +
            ') · ' +
            dayLabel +
            ' (Local time)';

          if (groups.length === 0) {
            tracesTbody.innerHTML =
              '<tr><td colspan="10">No events found for the selected filter.</td></tr>';
          } else {
            tracesTbody.innerHTML = groups.map(renderThreadGroup).join('');
          }
        } catch (err) {
          tracesCount.textContent = 'Failed to load traces';
          tracesTbody.innerHTML =
            '<tr><td colspan="10" style="color:#fca5a5">Error loading traces: ' +
            escapeHtml(err.message || err) +
            '</td></tr>';
        }
      }

      daySelect.addEventListener('change', loadTraces);
      dateInput.addEventListener('change', loadTraces);
      limitSelect.addEventListener('change', loadTraces);
      refreshBtn.addEventListener('click', loadTraces);

      loadTraces();
    })();
  </script>
</body>
</html>`);
  });

  return router;
}
