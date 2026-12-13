import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, beforeEach, test } from 'node:test';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-dashboard-test-'));
const previousHome = process.env.HOME;
const previousProfile = process.env.USERPROFILE;
process.env.HOME = temporary;
process.env.USERPROFILE = temporary;
const { appendMetric, metricPaths, readMetrics } = await import('../src/metrics.js');
const { generateDashboard } = await import('../src/dashboard.js');
const history = () => fs.readFileSync(metricPaths.reportsFilePath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
const metric = (chatId, beforeTokens, afterTokens) => appendMetric({
  tool: 'optimize_context', operation: 'compact', chatId,
  timestamp: new Date().toISOString(), beforeTokens, afterTokens
});
const advice = {
  chatId: 'chat-a',
  chatSummary: 'Investigated a timeout; the initial request did not identify the endpoint.',
  originalPrompt: 'Fix the timeout.',
  suggestions: ['Name the endpoint and include one redacted error with its timestamp.'],
  improvedPrompt: 'Investigate the /jobs timeout using the attached redacted error. Report the likely cause and verification steps.'
};

beforeEach(() => {
  fs.rmSync(metricPaths.storageDir, { recursive: true, force: true });
});
after(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = previousProfile;
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('retains every generation, separates interleaved chats, and avoids counting snapshots as savings', () => {
  metric(undefined, 100, 60);
  metric('chat-a', 200, 50);
  metric('chat-b', 80, 100);
  const first = generateDashboard(advice);
  assert.equal(first.summary.calls, 3);
  assert.equal(first.summary.savedTokens, 170);
  assert.equal(first.report.totals.savedTokens, 150);
  assert.equal(first.report.newSavings.savedTokens, 150);
  const second = generateDashboard({ chatId: 'chat-b' });
  assert.equal(second.report.newSavings.calls, 1);
  assert.equal(second.report.newSavings.savedTokens, 0);
  assert.equal(second.report.newSavings.afterTokens, 100);
  metric('chat-a', 100, 40);
  const third = generateDashboard({ ...advice, improvedPrompt: 'A later prompt for the same chat.' });
  assert.equal(third.report.newSavings.savedTokens, 60);
  assert.equal(third.report.totals.savedTokens, 210);
  assert.equal(third.summary.savedTokens, 230);
  assert.equal(generateDashboard({ chatId: 'chat-a' }).report.newSavings.calls, 0);
  assert.equal(generateDashboard().report.newSavings.calls, 4);
  const repeated = generateDashboard();
  assert.equal(repeated.report.newSavings.calls, 0);
  assert.equal(repeated.summary.calls, 4);
  assert.equal(readMetrics().length, 4);
  const records = history();
  assert.equal(records.length, 10);
  assert.equal(new Set(records.map(record => record.id)).size, 10);
  assert.deepEqual(records[0], first.report);
  assert.equal(records[0].improvedPrompt, advice.improvedPrompt);
  const html = fs.readFileSync(first.dashboardPath, 'utf8');
  assert.match(html, /Cumulative token trend/);
  assert.match(html, /Before &amp; after by chat/);
  assert.match(html, /<td>Chat ID not recorded<\/td><td>No summary supplied<\/td>/);
  assert.match(html, /20 overhead/);
  assert.equal((html.match(/<details class="report"/g) || []).length, 10);
  assert.match(html, /Last 6 generations/);
  assert.match(html, /No new optimization calls/);

  const restart = spawnSync(process.execPath, [
    fileURLToPath(new URL('../src/cli.js', import.meta.url)), '--dashboard'
  ], { env: process.env, encoding: 'utf8', timeout: 15000 });
  assert.equal(restart.status, 0, restart.stderr);
  const result = JSON.parse(restart.stdout);
  assert.equal(result.reportCount, 13);
  assert.equal(result.report.newSavings.savedTokens, 0);
  assert.deepEqual(result.summary, repeated.summary);
});

test('a separate terminal process automatically loads multiple chats saved by MCP optimization calls', () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const env = { ...process.env };
  const { chatId, ...reportContext } = advice;
  const runMcp = requests => {
    const child = spawnSync(process.execPath, [cli], {
      env, encoding: 'utf8', timeout: 15000,
      input: requests.map(request => JSON.stringify(request)).join('\n') + '\n'
    });
    assert.equal(child.status, 0, child.stderr);
    const responses = child.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.ok(responses.every(response => !response.error), child.stdout);
    return responses;
  };
  const optimize = (id, targetChat, context) => ({
    jsonrpc: '2.0', id, method: 'tools/call', params: {
      name: 'optimize_context', arguments: {
        operation: 'compact', content: 'ERROR demo\nERROR demo', chatId: targetChat,
        ...(context === undefined ? {} : { reportContext: context })
      }
    }
  });
  const initialized = runMcp([
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    optimize(2, chatId, reportContext),
    optimize(3, 'chat-b', { chatSummary: 'Build & test diagnostics' }),
    optimize(4, chatId)
  ]);
  assert.match(initialized[0].result.instructions, /automatically include.*reportContext/);
  assert.equal(readMetrics().length, 3);
  const terminal = () => {
    const child = spawnSync(process.execPath, [cli, '--dashboard'], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  const first = terminal();
  assert.equal(first.reports.length, 3);
  const a = first.reports.find(report => report.chatId === chatId);
  const b = first.reports.find(report => report.chatId === 'chat-b');
  assert.equal(a.newSavings.calls, 2);
  assert.equal(a.originalPrompt, advice.originalPrompt);
  assert.deepEqual(a.suggestions, advice.suggestions);
  assert.equal(b.originalPrompt, undefined);
  assert.equal(b.chatSummary, 'Build & test diagnostics');
  const html = fs.readFileSync(first.dashboardPath, 'utf8');
  assert.match(html, /<th>Chat<\/th><th>Chat summary<\/th>/);
  assert.match(html, /<td>chat-b<\/td><td>Build &amp; test diagnostics<\/td>/);
  assert.match(html, /<strong>chat-b - Build &amp; test diagnostics<\/strong>/);
  assert.equal(html.split(`<td>chat-a</td><td>${reportContext.chatSummary}</td>`).length - 1, 2);
  assert.equal(b.newSavings.calls, 1);
  assert.match(fs.readFileSync(first.dashboardPath, 'utf8'), /Context last supplied:/);
  const repeat = terminal();
  assert.ok(repeat.reports.every(report => report.newSavings.calls === 0));
  assert.deepEqual(repeat.summary, first.summary);
  assert.equal(repeat.reports.find(report => report.chatId === chatId).contextCapturedAt, a.contextCapturedAt);
  assert.match(fs.readFileSync(first.dashboardPath, 'utf8'), /Last 2 generations/);

  const updated = { ...reportContext, originalPrompt: 'Investigate a new timeout.', suggestions: ['Specify the new endpoint.'] };
  runMcp([optimize(5, chatId, updated)]);
  const third = terminal();
  const newA = third.reports.find(report => report.chatId === chatId);
  assert.equal(newA.newSavings.calls, 1);
  assert.equal(newA.originalPrompt, updated.originalPrompt);
  assert.deepEqual(newA.suggestions, updated.suggestions);
  assert.equal(third.reports.find(report => report.chatId === 'chat-b').chatSummary, b.chatSummary);
  assert.equal(history()[1].originalPrompt, advice.originalPrompt);
});

test('saved context is reused without mixing a new explicit prompt with old advice', () => {
  metric('chat-a', 100, 20);
  generateDashboard(advice);
  const reused = generateDashboard().reports.find(report => report.chatId === 'chat-a');
  assert.equal(reused.originalPrompt, advice.originalPrompt);
  const replacement = generateDashboard({ chatId: 'chat-a', originalPrompt: 'A different request.' });
  assert.equal(replacement.report.suggestions, undefined);
  const latest = generateDashboard().reports.find(report => report.chatId === 'chat-a');
  assert.equal(latest.originalPrompt, 'A different request.');
  assert.equal(latest.suggestions, undefined);
});

test('invalid report context is rejected before an optimization metric is written', async () => {
  const { optimizeContext } = await import('../src/optimize.js');
  const { chatId, ...reportContext } = advice;
  for (const args of [
    { reportContext },
    { chatId, reportContext: null },
    { chatId, reportContext: { originalPrompt: 'Missing fields' } },
    { chatId, reportContext: { ...reportContext, chatId: 'wrong-chat' } },
    { chatId, reportContext: { ...reportContext, suggestions: [] } }
  ]) {
    await assert.rejects(optimizeContext({ operation: 'compact', content: 'ERROR demo', ...args }),
      /required|must|Unsupported/);
  }
  assert.equal(readMetrics().length, 0);
});

test('computes new savings from new calls even when prior overhead offsets cumulative savings', () => {
  metric('chat-a', 10, 50);
  assert.equal(generateDashboard({ chatId: 'chat-a' }).report.totals.savedTokens, 0);
  metric('chat-a', 100, 80);
  const result = generateDashboard({ chatId: 'chat-a' });
  assert.equal(result.report.totals.savedTokens, 0);
  assert.equal(result.report.newSavings.savedTokens, 20);
  assert.equal(result.report.newSavings.reductionPercent, 20);
  assert.equal(result.report.newSavings.calls, 1);
});

test('renders caller-supplied chat logs and advice safely, including an empty chat', () => {
  const hostile = '</pre><script>alert("x")</script><img src="https://example.invalid/pixel">';
  const result = generateDashboard({
    chatId: hostile, originalPrompt: hostile, chatSummary: hostile,
    suggestions: [hostile], improvedPrompt: hostile
  });
  assert.equal(result.summary.calls, 0);
  assert.equal(result.report.newSavings.savedTokens, 0);
  assert.equal(history()[0].chatSummary, hostile);
  const html = fs.readFileSync(result.dashboardPath, 'utf8');
  assert.match(html, /&lt;script&gt;/);
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img'));
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /No optimization calls yet/);
  assert.match(html, /Advice supplied by the calling AI/);
  assert.match(html, /role="img"/);
  const noAdvice = generateDashboard({ chatId: 'another-chat' });
  assert.equal(noAdvice.report.suggestions, undefined);
  assert.match(fs.readFileSync(noAdvice.dashboardPath, 'utf8'), /No advice supplied/);
});

test('rejects invalid metadata instead of silently storing or misattributing it', () => {
  for (const input of [
    null, [], { chatId: '' }, { chatId: 'x'.repeat(129) }, { originalPrompt: 'No chat ID' },
    { chatId: 'a', transcript: 'Unsupported field' }, { chatId: 'a', chatSummary: ' ' },
    { chatId: 'a', originalPrompt: 'x'.repeat(20001) }, { chatId: 'a', suggestions: 'not an array' },
    { chatId: 'a', suggestions: [] }, { chatId: 'a', suggestions: [1] },
    { chatId: 'a', suggestions: Array(11).fill('too many') }, { chatId: 'a', improvedPrompt: null }
  ]) {
    assert.throws(() => generateDashboard(input), /must|Unsupported|required/);
  }
  assert.equal(fs.existsSync(metricPaths.reportsFilePath), false);
});

test('surfaces corrupted storage and prevents a reset from silently re-counting old metrics', () => {
  metric('chat-a', 100, 20);
  const first = generateDashboard(advice);
  const originalMetrics = fs.readFileSync(metricPaths.metricsFilePath, 'utf8');
  const originalHistory = fs.readFileSync(metricPaths.reportsFilePath, 'utf8');
  fs.appendFileSync(metricPaths.metricsFilePath, '{broken}\n');
  assert.throws(() => generateDashboard(), /Cannot read .*line 2/);
  assert.equal(fs.readFileSync(metricPaths.reportsFilePath, 'utf8'), originalHistory);
  fs.writeFileSync(metricPaths.metricsFilePath, '{"beforeTokens":-1,"afterTokens":0}\n');
  assert.throws(() => generateDashboard(), /Invalid token counts/);
  fs.writeFileSync(metricPaths.metricsFilePath, '');
  assert.throws(() => generateDashboard(), /removed or changed/);
  fs.writeFileSync(metricPaths.metricsFilePath, originalMetrics.replace('"beforeTokens":100', '"beforeTokens":200'));
  assert.throws(() => generateDashboard(), /removed or changed/);
  fs.writeFileSync(metricPaths.metricsFilePath, originalMetrics);
  fs.appendFileSync(metricPaths.reportsFilePath, 'not json\n');
  assert.throws(() => generateDashboard(), /Cannot read .*line 2/);
  fs.writeFileSync(metricPaths.reportsFilePath, originalHistory);
  assert.deepEqual(generateDashboard({ chatId: 'chat-a' }).summary, first.summary);
  assert.equal(history().at(-1).newSavings.calls, 0);
});

test('does not consume new savings when HTML generation fails and respects another generator lock', () => {
  metric('chat-a', 100, 20);
  generateDashboard(advice);
  metric('chat-a', 50, 10);
  fs.unlinkSync(metricPaths.dashboardPath);
  fs.mkdirSync(metricPaths.dashboardPath);
  assert.throws(() => generateDashboard(advice));
  assert.equal(history().length, 1);
  assert.ok(!fs.readdirSync(metricPaths.storageDir).some(name => name.endsWith('.tmp')));
  fs.rmdirSync(metricPaths.dashboardPath);
  const lockPath = path.join(metricPaths.storageDir, 'dashboard.lock');
  fs.writeFileSync(lockPath, 'another generator');
  assert.throws(() => generateDashboard(advice), /generation is locked/);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), 'another generator');
  fs.unlinkSync(lockPath);
  const result = generateDashboard(advice);
  assert.equal(result.report.newSavings.savedTokens, 40);
  assert.equal(result.reportCount, 2);
});
