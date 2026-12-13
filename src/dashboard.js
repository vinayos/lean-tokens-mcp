import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { metricPaths, readJsonLines, readMetrics, summarizeMetrics } from './metrics.js';
import { reportContextProperties, validateDashboardInput as validateInput } from './report-context.js';

export { dashboardInputSchema } from './report-context.js';

const contextFields = Object.keys(reportContextProperties);
const contextFrom = record => Object.fromEntries(contextFields
  .filter(name => record[name] !== undefined).map(name => [name, record[name]]));

const escapeHtml = text => String(text)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const number = value => value.toLocaleString('en-US');
const digest = metrics => createHash('sha256').update(JSON.stringify(metrics)).digest('hex');
const chatLabel = (chatId, summary) => {
  if (chatId == null) return 'Chat ID not recorded';
  if (!summary) return `${chatId} - No summary supplied`;
  const words = summary.trim().split(/\s+/);
  return `${chatId} - ${words.slice(0, 8).join(' ')}${words.length > 8 ? '...' : ''}`;
};
const scopeLabel = report => report.chatId === null ? 'All chats snapshot' : chatLabel(report.chatId, report.chatSummary);
const savedLabel = summary => summary.afterTokens > summary.beforeTokens
  ? `${number(summary.afterTokens - summary.beforeTokens)} overhead`
  : `${number(summary.savedTokens)} saved`;

const readHistory = () => readJsonLines(metricPaths.reportsFilePath).map((record, index) => {
  const validSummary = summary => summary && ['calls', 'beforeTokens', 'afterTokens', 'savedTokens']
    .every(key => Number.isSafeInteger(summary[key]) && summary[key] >= 0) &&
    Number.isFinite(summary.reductionPercent);
  if (record.version !== 1 || typeof record.id !== 'string' ||
      typeof record.generatedAt !== 'string' || !Number.isFinite(Date.parse(record.generatedAt)) ||
      !Number.isSafeInteger(record.metricCount) || record.metricCount < 0 ||
      typeof record.metricDigest !== 'string' || !/^[a-f0-9]{64}$/.test(record.metricDigest) ||
      ![record.summary, record.totals, record.newSavings].every(validSummary) ||
      (record.chatId !== null && typeof record.chatId !== 'string') ||
      (record.contextMetricCount !== undefined &&
        (!Number.isSafeInteger(record.contextMetricCount) || record.contextMetricCount < 0 ||
          record.contextMetricCount > record.metricCount))) {
    throw new Error(`Invalid dashboard history record ${index + 1} in ${metricPaths.reportsFilePath}.`);
  }
  const input = record.chatId === null ? {} : { chatId: record.chatId };
  for (const name of ['chatSummary', 'originalPrompt', 'suggestions', 'improvedPrompt']) {
    if (record[name] !== undefined) input[name] = record[name];
  }
  validateInput(input);
  return record;
});

const savedContext = (chatId, metrics, history) => {
  const index = metrics.findLastIndex(metric => metric.chatId === chatId && metric.reportContext !== undefined);
  const previous = history.findLast(record => record.chatId === chatId &&
    contextFields.some(name => record[name] !== undefined));
  // Keep the original context cursor when reusing a snapshot; generation is not a context update.
  if (previous && (previous.contextMetricCount ?? previous.metricCount) >= index + 1) {
    return {
      ...contextFrom(previous),
      contextCapturedAt: previous.contextCapturedAt ?? previous.generatedAt,
      contextMetricCount: previous.contextMetricCount ?? previous.metricCount
    };
  }
  if (index !== -1) {
    return {
      ...metrics[index].reportContext,
      contextCapturedAt: metrics[index].timestamp,
      contextMetricCount: index + 1
    };
  }
  return {};
};

const trendChart = history => {
  const visible = history.slice(-12);
  const maximum = Math.max(1, ...visible.flatMap(record => [record.summary.beforeTokens, record.summary.afterTokens]));
  const x = index => 74 + index * 600 / Math.max(1, visible.length - 1);
  const y = value => 180 - value / maximum * 140;
  const series = (key, className) => {
    const points = visible.map((record, index) => `${x(index)},${y(record.summary[key])}`).join(' ');
    return `<polyline class="${className}" points="${points}" fill="none" stroke-width="3" />
      ${visible.map((record, index) => `<circle class="${className}" cx="${x(index)}" cy="${y(record.summary[key])}" r="4">
        <title>Report ${history.length - visible.length + index + 1}: ${key} ${number(record.summary[key])}</title>
      </circle>`).join('')}`;
  };
  return `<svg viewBox="0 0 720 222" role="img" aria-label="Cumulative before and after estimated tokens across the latest ${visible.length} reports">
    <line x1="74" y1="40" x2="690" y2="40" class="grid-line" />
    <line x1="74" y1="110" x2="690" y2="110" class="grid-line" />
    <line x1="74" y1="180" x2="690" y2="180" class="grid-line" />
    <text x="4" y="44">${number(maximum)}</text><text x="4" y="114">${number(Math.round(maximum / 2))}</text><text x="4" y="184">0</text>
    ${series('beforeTokens', 'before-line')}${series('afterTokens', 'after-line')}
    ${visible.map((record, index) => `<text x="${x(index)}" y="210" text-anchor="middle">#${history.length - visible.length + index + 1}</text>`).join('')}
  </svg>`;
};

const chatChart = (metrics, contexts) => {
  const groups = new Map();
  for (const metric of metrics) {
    const key = metric.chatId ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(metric);
  }
  const chats = [...groups].map(([chatId, items]) => ({ chatId, ...summarizeMetrics(items) }));
  const maximum = Math.max(1, ...chats.flatMap(chat => [chat.beforeTokens, chat.afterTokens]));
  return chats.length ? chats.map(chat => `<div class="chat-bar">
    <div class="bar-label"><strong>${escapeHtml(chatLabel(chat.chatId, contexts.get(chat.chatId)?.chatSummary))}</strong>
      <span>Calls: ${number(chat.calls)} &middot; ${savedLabel(chat)}</span></div>
    <div class="bar-row"><span>Before</span><div class="track"><div class="fill before-fill" style="width:${chat.beforeTokens / maximum * 100}%"></div></div><b>${number(chat.beforeTokens)}</b></div>
    <div class="bar-row"><span>After</span><div class="track"><div class="fill after-fill" style="width:${chat.afterTokens / maximum * 100}%"></div></div><b>${number(chat.afterTokens)}</b></div>
  </div>`).join('') : '<p class="empty">No optimization calls yet. Run optimize_context to start tracking savings.</p>';
};

const reportCard = (record, index, latest) => `<details class="report" ${latest ? 'open' : ''}>
  <summary><span class="report-index">#${index + 1}</span><span class="report-heading">
    <strong>${escapeHtml(scopeLabel(record))}</strong><span>${escapeHtml(record.generatedAt)} &middot; New calls: ${number(record.newSavings.calls)}</span>
    </span><span class="pill">${savedLabel(record.newSavings)}</span></summary>
  <div class="report-body">
    <div class="report-stats">
      <div><span>New input / output</span><strong>${number(record.newSavings.beforeTokens)} / ${number(record.newSavings.afterTokens)}</strong></div>
      <div><span>${record.chatId === null ? 'All chats' : 'Chat'} cumulative</span><strong>${savedLabel(record.totals)}</strong></div>
      <div><span>All-time saved at generation</span><strong>${number(record.summary.savedTokens)}</strong></div>
    </div>
    ${record.newSavings.calls === 0 ? '<p class="notice">No new optimization calls for this scope since its previous report. No extra savings were counted.</p>' : ''}
    ${record.chatId === null ? '<p class="notice">Cumulative snapshot. Chat logs and advice are shown in the separate chat records.</p>' : `<div class="prompt-grid">
      <section><h3>Chat log summary</h3><p class="provided">Client-supplied and redacted; not an automatically captured transcript.</p>
        <pre>${escapeHtml(record.chatSummary ?? 'Not supplied by the AI client. Enable chat reporting so it sends reportContext during optimization.')}</pre>
        <h3>Original prompt</h3><pre>${escapeHtml(record.originalPrompt ?? 'Not supplied.')}</pre></section>
      <section><h3>How to improve this prompt</h3><p class="provided">Advice supplied by the calling AI, not measured or verified by this server.</p>
        ${record.suggestions ? `<ul class="suggestions">${record.suggestions.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p class="empty">No advice supplied by the AI client. The terminal cannot generate AI advice from token counts alone.</p>'}
        <h3>Suggested improved prompt</h3><pre class="improved">${escapeHtml(record.improvedPrompt ?? 'Not supplied. No rewrite has been invented.')}</pre></section>
    </div>`}
    ${record.contextCapturedAt ? `<p class="meta">Context last supplied: ${escapeHtml(record.contextCapturedAt)}. Reused automatically; reflects only details sent by the AI client.</p>` : ''}
    <p class="meta">Report ID: ${escapeHtml(record.id)} &middot; Suggestions are not executed and do not contribute to savings totals.</p>
  </div>
</details>`;

const renderDashboard = (metrics, history) => {
  const latest = history.at(-1);
  const { summary } = latest;
  const contexts = new Map(history.map(record => [record.chatId, record]));
  for (const [index, metric] of metrics.entries()) {
    const previous = contexts.get(metric.chatId);
    if (metric.reportContext && index >= (previous?.contextMetricCount ?? previous?.metricCount ?? 0)) {
      contexts.set(metric.chatId, metric.reportContext);
    }
  }
  const generations = [...new Map(history.map(record => [record.generationId ?? record.id, record])).values()];
  const cards = [
    ['Optimization calls', number(summary.calls), 'Across all chats and legacy records'],
    ['Before', number(summary.beforeTokens), 'Estimated input tokens'],
    ['After', number(summary.afterTokens), 'Estimated returned tokens'],
    ['Tokens saved', number(summary.savedTokens), `${summary.reductionPercent}% reduction overall`]
  ];
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
  <title>Lean Tokens | Chat savings report</title>
  <style>
    :root { color-scheme: light; --ink:#172b42; --muted:#52657a; --line:#dce5ee; --blue:#5369c9; --green:#087e72; }
    * { box-sizing:border-box; }
    body { margin:0; font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--ink); background:#f3f6fa; }
    main { max-width:1240px; margin:auto; padding:40px 24px 60px; }
    h1,h2,h3,p { margin:0; } h1 { font-size:clamp(28px,4vw,40px); line-height:1.2; letter-spacing:-1px; margin:8px 0 12px; }
    h2 { font-size:20px; } h3 { font-size:15px; margin:18px 0 6px; }
    .eyebrow { color:var(--green); font-size:12px; font-weight:800; letter-spacing:2px; text-transform:uppercase; }
    .header { display:flex; align-items:flex-start; justify-content:space-between; gap:20px; margin-bottom:28px; }
    .subtext,.meta,.provided { color:var(--muted); } .provided,.meta { font-size:12px; }
    .badge,.pill { border-radius:24px; background:#e1f3ed; color:#086457; padding:6px 12px; font-size:12px; font-weight:700; }
    .badge { white-space:nowrap; margin-top:10px; }
    .stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:16px; margin-bottom:20px; }
    .stat,.panel { border:1px solid var(--line); border-radius:16px; background:#fff; box-shadow:0 3px 12px #172b4205; }
    .stat { padding:20px; } .stat .label { color:var(--muted); font-size:13px; }
    .stat .value { font-size:clamp(23px,3vw,32px); font-weight:750; margin:4px 0; overflow-wrap:anywhere; }
    .stat:last-child { background:#eaf7f3; border-color:#bfe0d5; } .stat:last-child .value { color:var(--green); }
    .stat small { color:var(--muted); font-size:12px; display:block; }
    .latest { display:flex; flex-wrap:wrap; gap:8px 18px; align-items:center; border-left:4px solid var(--green); padding:14px 18px; background:#fff; border-radius:8px; margin-bottom:24px; overflow-wrap:anywhere; }
    .charts { display:grid; grid-template-columns:1.15fr 1fr; gap:20px; margin-bottom:32px; }
    .panel { padding:22px; min-width:0; } .panel p { font-size:13px; color:var(--muted); margin:4px 0 14px; }
    .legend { display:flex; gap:18px; font-size:12px; margin-bottom:12px; }
    .legend span:before { content:""; display:inline-block; width:9px; height:9px; border-radius:50%; background:var(--blue); margin-right:6px; }
    .legend span:last-child:before { background:var(--green); }
    svg { width:100%; height:auto; display:block; } svg text { font-size:12px; fill:var(--muted); }
    .grid-line { stroke:#e3eaf1; } .before-line { stroke:var(--blue); } circle.before-line { fill:var(--blue); }
    .after-line { stroke:var(--green); } circle.after-line { fill:var(--green); }
    .chat-bars { max-height:310px; overflow:auto; } .chat-bar { margin-bottom:18px; }
    .bar-label { display:flex; flex-wrap:wrap; justify-content:space-between; gap:4px 12px; font-size:12px; margin-bottom:6px; overflow-wrap:anywhere; }
    .bar-label span { color:var(--muted); } .bar-row { display:grid; grid-template-columns:40px minmax(0,1fr) 64px; align-items:center; gap:8px; font-size:11px; color:var(--muted); }
    .bar-row b { text-align:right; overflow-wrap:anywhere; } .track { background:#eef2f7; border-radius:5px; height:9px; overflow:hidden; }
    .fill { height:100%; border-radius:5px; } .before-fill { background:var(--blue); } .after-fill { background:var(--green); }
    .section-heading { display:flex; flex-wrap:wrap; justify-content:space-between; gap:12px; margin-bottom:14px; }
    .section-heading p { color:var(--muted); font-size:13px; }
    .report { background:#fff; border:1px solid var(--line); border-radius:14px; margin-bottom:12px; overflow:hidden; }
    .report>summary { cursor:pointer; display:flex; gap:14px; padding:18px 20px; align-items:center; list-style:none; }
    .report>summary::-webkit-details-marker { display:none; } .report>summary:after { content:"+"; font-size:22px; color:var(--muted); } .report[open]>summary:after { content:"-"; }
    .report>summary:focus-visible { outline:3px solid var(--blue); outline-offset:-4px; }
    .report-index { border-radius:9px; background:#eef2f8; padding:8px; font-size:12px; color:var(--muted); }
    .report-heading { flex:1; min-width:0; overflow-wrap:anywhere; } .report-heading span { display:block; color:var(--muted); font-size:12px; }
    .report-body { padding:0 20px 20px; border-top:1px solid var(--line); }
    .report-stats { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; padding:18px 0; }
    .report-stats span { display:block; font-size:12px; color:var(--muted); } .report-stats strong { font-size:17px; overflow-wrap:anywhere; }
    .prompt-grid { display:grid; grid-template-columns:1fr 1fr; gap:24px; } .prompt-grid section { min-width:0; }
    pre { white-space:pre-wrap; overflow-wrap:anywhere; font:13px/1.65 ui-monospace,Consolas,monospace; padding:14px; border:1px solid var(--line); border-radius:8px; background:#f7f9fc; max-height:330px; overflow:auto; }
    pre.improved { border-color:#bfe0d5; background:#effaf6; }
    .suggestions { padding-left:20px; font-size:14px; } .suggestions li { padding:3px 0; white-space:pre-wrap; overflow-wrap:anywhere; }
    .notice,.empty { font-size:13px; color:var(--muted); padding:12px; background:#f4f7fb; border-radius:8px; }
    .table-wrap { overflow:auto; max-height:360px; margin-top:12px; }
    table { border-collapse:collapse; width:100%; font-size:12px; } th,td { text-align:left; padding:10px 12px; border-bottom:1px solid var(--line); } th { background:#f3f6fa; }
    footer { margin-top:24px; font-size:12px; color:var(--muted); overflow-wrap:anywhere; } footer p { margin:6px 0; }
    @media(max-width:800px) { .charts,.prompt-grid { grid-template-columns:1fr; } .stats { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    @media(max-width:480px) { main { padding:24px 14px; } .header { flex-direction:column; gap:0; } .report>summary { padding:14px 12px; gap:8px; flex-wrap:wrap; } .report-stats { grid-template-columns:1fr; } .panel { padding:16px; } .stat { padding:14px; } .report-body { padding:0 12px 16px; } }
  </style>
</head>
<body><main>
  <header class="header"><div><div class="eyebrow">Lean Tokens MCP / Local insights</div>
    <h1>Less context. More clarity.</h1><p class="subtext">Cumulative savings, individual chat records, and better prompts in one place.</p>
    </div><span class="badge">Offline report &middot; Estimated tokens</span></header>
  <section class="stats" aria-label="Cumulative totals">${cards.map(([label, value, detail]) => `<div class="stat"><div class="label">${label}</div><div class="value">${value}</div><small>${detail}</small></div>`).join('')}</section>
  <section class="latest" aria-label="Latest report"><strong>Latest: ${escapeHtml(scopeLabel(latest))}</strong>
    <span>New calls: ${number(latest.newSavings.calls)}</span><span class="pill">${savedLabel(latest.newSavings)}</span>
    <span class="meta">Since the previous report for this scope &middot; ${escapeHtml(latest.generatedAt)}</span></section>
  <div class="charts">
    <section class="panel"><h2>Cumulative token trend</h2><p>Last ${Math.min(12, generations.length)} generations. Snapshots, not additional usage.</p>
      <div class="legend"><span>Before optimization</span><span>After optimization</span></div>${trendChart(generations)}</section>
    <section class="panel"><h2>Before &amp; after by chat</h2><p>All recorded calls, grouped by the chat ID supplied by your client.</p>
      ${metrics.some(metric => metric.chatId == null) ? '<p class="notice">Some calls were saved without a chat ID. Their conversations and summaries cannot be recovered from token counts. For future calls, have the client send a stable chatId on every compact/select call and reportContext.chatSummary on the first call and when the topic changes.</p>' : ''}
      <div class="legend"><span>Before optimization</span><span>After optimization</span></div><div class="chat-bars">${chatChart(metrics, contexts)}</div></section>
  </div>
  <section aria-label="Report history"><div class="section-heading"><div><h2>Chat records &amp; prompt improvements</h2>
    <p>Every generation is preserved. Expand a record to see its chat log and advice.</p></div><span class="badge">${number(history.length)} report records</span></div>
    ${history.map((record, index) => reportCard(record, index, index === history.length - 1)).reverse().join('')}
  </section>
  <details class="panel"><summary>Optimization call details (latest 200 of ${number(metrics.length)})</summary>
    <div class="table-wrap"><table><thead><tr><th>Timestamp</th><th>Chat</th><th>Chat summary</th><th>Operation</th><th>Before</th><th>After</th><th>Saved / overhead</th></tr></thead>
      <tbody>${metrics.slice(-200).reverse().map(item => `<tr><td>${escapeHtml(item.timestamp ?? '')}</td><td>${escapeHtml(item.chatId ?? 'Chat ID not recorded')}</td><td>${escapeHtml(item.reportContext?.chatSummary ?? contexts.get(item.chatId)?.chatSummary ?? 'No summary supplied')}</td>
        <td>${escapeHtml(item.operation ?? item.tool ?? '')}</td><td>${number(item.beforeTokens)}</td><td>${number(item.afterTokens)}</td>
        <td>${savedLabel(summarizeMetrics([item]))}</td></tr>`).join('') || '<tr><td colspan="7">No optimization calls recorded.</td></tr>'}</tbody></table></div>
  </details>
  <footer><p>Estimates cover only content processed by optimize_context, not total model usage, API billing, or guaranteed savings. Report generation and prompt advice do not add optimization calls.</p>
    <p>Global snapshots and per-chat snapshots overlap; never add report totals together. New savings are computed from new calls in that report's scope, not by subtracting clamped cumulative savings.</p>
    <p>Only caller-supplied chat information is saved. Review and redact it before sharing. Advice is not evaluated or automatically applied.</p>
    <p>Dashboard: ${escapeHtml(metricPaths.dashboardPath)}<br />History: ${escapeHtml(metricPaths.reportsFilePath)}</p></footer>
</main></body></html>`;
};

const withDashboardLock = action => {
  fs.mkdirSync(metricPaths.storageDir, { recursive: true });
  const lockPath = path.join(metricPaths.storageDir, 'dashboard.lock');
  let lock;
  try {
    lock = fs.openSync(lockPath, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error(`Dashboard generation is locked (${lockPath}). Retry after the other generator finishes; remove a stale lock only after confirming no generator is running.`, { cause: error });
    }
    throw error;
  }
  try {
    return action();
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
};

export const resetHistory = () => withDashboardLock(() => {
  for (const file of [metricPaths.dashboardPath, metricPaths.reportsFilePath, metricPaths.metricsFilePath]) {
    fs.rmSync(file, { force: true });
  }
});

export const generateDashboard = (input = {}) => {
  validateInput(input);
  return withDashboardLock(() => writeDashboard(input));
};

const writeDashboard = input => {
  const temporaryPath = path.join(metricPaths.storageDir, `dashboard-${randomUUID()}.tmp`);
  try {
    const metrics = readMetrics();
    const history = readHistory();
    const last = history.at(-1);
    // The cursor is safe only while the already-reported metric prefix is unchanged.
    if (last && (last.metricCount > metrics.length ||
        digest(metrics.slice(0, last.metricCount)) !== last.metricDigest)) {
      throw new Error('Metrics were removed or changed since the last report. Restore the original metrics, or archive both metrics and dashboard history together before starting fresh.');
    }
    const chatIds = [...new Set([
      ...history.map(record => record.chatId),
      ...metrics.map(metric => metric.chatId)
    ].filter(chatId => chatId !== null && chatId !== undefined))];
    const scopes = input.chatId === undefined ? [null, ...chatIds] : [input.chatId];
    const generatedAt = new Date().toISOString();
    const generationId = randomUUID();
    const summary = summarizeMetrics(metrics);
    const metricDigest = digest(metrics);
    const records = scopes.map(chatId => {
      const previous = history.findLast(record => record.chatId === chatId);
      const inScope = metric => chatId === null || metric.chatId === chatId;
      const hasFreshContext = contextFields.some(name => input[name] !== undefined);
      const context = chatId === null ? {} : hasFreshContext ? {
        ...contextFrom(input), contextCapturedAt: generatedAt, contextMetricCount: metrics.length
      } : savedContext(chatId, metrics, history);
      return {
        version: 1,
        id: randomUUID(),
        generationId,
        generatedAt,
        ...context,
        chatId,
        metricCount: metrics.length,
        metricDigest,
        summary,
        totals: summarizeMetrics(metrics.filter(inScope)),
        newSavings: summarizeMetrics(metrics.slice(previous?.metricCount ?? 0).filter(inScope))
      };
    });
    const html = renderDashboard(metrics, [...history, ...records]);
    fs.writeFileSync(temporaryPath, html, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporaryPath, metricPaths.dashboardPath);
    fs.appendFileSync(metricPaths.reportsFilePath, records.map(record => JSON.stringify(record)).join('\n') + '\n',
      { encoding: 'utf8', mode: 0o600 });
    return {
      dashboardPath: metricPaths.dashboardPath,
      reportsFilePath: metricPaths.reportsFilePath,
      summary,
      reportCount: history.length + records.length,
      report: records[0],
      reports: records
    };
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
};
