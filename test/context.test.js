import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { after, test } from 'node:test';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-context-test-'));
const previousHome = process.env.HOME;
const previousProfile = process.env.USERPROFILE;
process.env.HOME = temporary;
process.env.USERPROFILE = temporary;
const { selectContext, getCachedContext } = await import('../src/context.js');
const { extractSections } = await import('../src/structure.js');
const { optimizeContext } = await import('../src/optimize.js');
const { readMetrics } = await import('../src/metrics.js');
after(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = previousProfile;
  fs.rmSync(temporary, { recursive: true, force: true });
});

const fixture = (name, files) => {
  const root = path.join(temporary, name);
  fs.mkdirSync(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
};

test('selects relevant complete declarations, omits irrelevant code, and enforces serialized section budget', async () => {
  const rootPath = fixture('selection', {
    'worker.js': `function needle() {\n  return 'useful';\n}\nfunction unrelated() {\n${'  doOtherWork();\n'.repeat(100)} }\n`,
    'other.js': 'function irrelevant() { return 0; }'
  });
  const result = await selectContext({ rootPath, query: 'needle', sessionId: 'selection', maxTokens: 300 });
  assert.equal(result.selectedFiles, 1);
  assert.equal(result.sections[0].mode, 'ast');
  assert.equal(result.sections[0].content, "function needle() {\n  return 'useful';\n}");
  assert.equal(result.sections[0].startLine, 1);
  assert.equal(result.sections[0].endLine, 3);
  assert.ok(!JSON.stringify(result.sections).includes('doOtherWork'));
  assert.equal(result.afterTokens, Math.ceil(JSON.stringify(result.sections).length / 4));
  assert.ok(result.afterTokens <= 300);
  assert.ok(result.savedTokens > 0);
});

test('reuses only same-session content, supports full retrieval, and invalidates changed files', async () => {
  const rootPath = fixture('cache', { 'worker.ts': 'export function needle(): number { return 1; }' });
  const args = { rootPath, query: 'needle', sessionId: 'cache' };
  const first = await selectContext(args);
  const second = await selectContext(args);
  assert.ok(first.sections.length);
  assert.equal(first.sections[0].status, 'full');
  assert.equal(second.sections[0].status, 'unchanged');
  assert.ok(!('content' in second.sections[0]));
  assert.ok(second.afterTokens < first.afterTokens);
  assert.equal(getCachedContext({ sessionId: 'cache', ids: [first.sections[0].id] }).sections[0].content,
    first.sections[0].content);
  assert.throws(() => getCachedContext({ sessionId: 'different', ids: [first.sections[0].id] }), /unavailable/);
  assert.equal((await selectContext({ ...args, forceFull: true })).sections[0].status, 'full');
  fs.writeFileSync(path.join(rootPath, 'worker.ts'), 'export function needle(): number { return 2; }');
  const changed = await selectContext(args);
  assert.equal(changed.sections[0].status, 'full');
  assert.notEqual(changed.sections[0].id, first.sections[0].id);
  const anotherRoot = fixture('other-root', { 'worker.ts': 'export function needle(): number { return 2; }' });
  assert.equal((await selectContext({ ...args, rootPath: anotherRoot })).sections[0].status, 'full');
});

test('uses ASTs for multiple languages and explicit fallback for unknown or malformed text', async () => {
  for (const [file, content, language] of [
    ['sample.py', 'def needle():\n    return 1\n', 'python'],
    ['sample.rs', 'fn needle() -> i32 { 1 }', 'rust'],
    ['sample.go', 'package main\nfunc needle() int { return 1 }', 'go'],
    ['sample.java', 'class Sample { int needle() { return 1; } }', 'java'],
    ['sample.tsx', 'export function needle() { return <div />; }', 'tsx'],
    ['sample.js', 'function needle() { return 1; }', 'javascript'],
    ['sample.ts', 'function needle(): number { return 1; }', 'typescript'],
    ['sample.c', 'int needle() { return 1; }', 'c'],
    ['sample.cpp', 'int needle() { return 1; }', 'cpp'],
    ['sample.cs', 'class Sample { int needle() { return 1; } }', 'c_sharp'],
    ['sample.css', '.needle { color: red; }', 'css'],
    ['sample.dart', 'int needle() => 1;', 'dart'],
    ['sample.php', '<?php function needle() { return 1; }', 'php'],
    ['sample.rb', 'def needle\n  1\nend\n', 'ruby'],
    ['sample.sol', 'contract Needle { function value() public pure returns(uint) { return 1; } }', 'solidity'],
    ['sample.swift', 'func needle() -> Int { return 1 }', 'swift'],
    ['sample.vue', '<template><div>needle</div></template>', 'vue']
  ]) {
    const result = await extractSections(file, content, ['needle']);
    assert.equal(result.mode, 'ast', file);
    assert.equal(result.language, language);
    assert.ok(result.sections.some(section => section.content.toLowerCase().includes('needle')), file);
  }
  const unknown = await extractSections('sample.custom', 'first\nneedle example\nlast', ['needle']);
  assert.equal(unknown.mode, 'text');
  assert.ok(unknown.sections[0].content.includes('needle'));
  for (const file of ['sample.yaml', 'sample.sh', 'sample.html', 'sample.elm']) {
    const fallback = await extractSections(file, 'needle example', ['needle']);
    assert.equal(fallback.mode, 'text', file);
    assert.ok(fallback.sections[0].content.includes('needle'));
  }
  const invalid = await extractSections('sample.js', 'function needle( {', ['needle']);
  assert.equal(invalid.mode, 'text');
  assert.match(invalid.warning, /Syntax errors/);
});

test('omits ignored, hidden, sensitive, binary and oversized files and honors nested ignore exceptions', async () => {
  const rootPath = fixture('excluded', {
    '.gitignore': 'ignored.js\n*.tmp\n',
    'ignored.js': 'function needle() {}',
    '.env': 'needle=secret',
    'service.credentials.txt': 'needle secret',
    'binary.dat': Buffer.from('needle\0hidden'),
    'large.txt': 'needle'.repeat(60000),
    [path.join('nested', '.gitignore')]: '!keep.tmp\n',
    [path.join('nested', 'keep.tmp')]: 'needle allowed',
    [path.join('nested', 'omit.tmp')]: 'needle hidden',
    [path.join('node_modules', 'dependency.js')]: 'function needle() {}',
    'allowed.js': 'function needle() {}'
  });
  const result = await selectContext({ rootPath, query: 'needle', sessionId: 'excluded', maxFiles: 20 });
  assert.deepEqual(new Set(result.sections.map(section => section.path)),
    new Set(['allowed.js', path.join('nested', 'keep.tmp')]));
  assert.ok(result.scan.skipped >= 5);
});

test('large declarations become labeled signatures, and tiny budgets never return partial source', async () => {
  const rootPath = fixture('signature', {
    'large.js': `function needle() {\n${'  doOtherWork();\n'.repeat(1000)}}`
  });
  const result = await selectContext({ rootPath, query: 'needle', sessionId: 'signature', maxTokens: 250 });
  assert.equal(result.sections[0].mode, 'ast-signature');
  assert.equal(result.sections[0].content, 'function needle()');
  assert.ok(result.afterTokens <= 250);
  const tiny = await selectContext({ rootPath, query: 'needle', sessionId: 'tiny', maxTokens: 1 });
  assert.deepEqual(tiny.sections, []);
  assert.equal(tiny.budgetLimited, true);
});

test('rejects invalid inputs and reports no matches without fabricated context', async () => {
  await assert.rejects(selectContext({ rootPath: '.', query: 'needle', sessionId: 'invalid' }), /absolute/);
  const rootPath = fixture('empty', { 'empty.txt': 'nothing relevant' });
  await assert.rejects(selectContext({ rootPath, query: '!!!', sessionId: 'invalid' }), /word/);
  await assert.rejects(selectContext({ rootPath, query: 'needle', sessionId: 'invalid', maxTokens: 0 }), /maxTokens/);
  await assert.rejects(selectContext({ rootPath, query: 'needle' }), /sessionId/);
  const result = await selectContext({ rootPath, query: 'needle', sessionId: 'empty' });
  assert.equal(result.matchingFiles, 0);
  assert.deepEqual(result.sections, []);
});

test('unified optimizer rejects missing, invalid, and mixed-operation arguments', async () => {
  for (const operation of [undefined, 'unknown', 'toString', ['compact']]) {
    await assert.rejects(optimizeContext({ operation }), /operation must be/);
  }
  await assert.rejects(optimizeContext(null), /Arguments must be an object/);
  await assert.rejects(optimizeContext({ operation: 'compact' }), /content must be a string/);
  await assert.rejects(optimizeContext({ operation: 'compact', content: '', ids: [] }), /Unsupported arguments/);
  await assert.rejects(optimizeContext({ operation: 'compact', content: '', maxLines: '5' }), /finite number/);
  await assert.rejects(optimizeContext({ operation: 'compact', content: '', keepPatterns: 'error' }), /array of strings/);
  await assert.rejects(optimizeContext({ operation: 'compact', content: '', chatId: ' ' }), /chatId must/);
  await assert.rejects(optimizeContext({ operation: 'select', chatId: 1 }), /chatId must/);
  await assert.rejects(optimizeContext({ operation: 'select' }), /absolute directory/);
  await assert.rejects(optimizeContext({ operation: 'resolve', sessionId: 'missing', ids: ['absent'] }), /unavailable/);
});

test('unified optimizer preserves compact output and records one correctly labeled metric per optimization', async () => {
  const before = readMetrics().length;
  const result = await optimizeContext({
    operation: 'compact', content: 'DEBUG ignored\nERROR needle\nERROR needle', maxLines: 1, chatId: 'metrics-chat'
  });
  assert.equal(result.operation, 'compact');
  assert.equal(result.reducedContent, 'ERROR needle');
  const rootPath = fixture('unified-metrics', { 'worker.js': 'function needle() {}' });
  const reportContext = {
    chatSummary: 'Located the requested function.', originalPrompt: 'Find needle.',
    suggestions: ['Specify the expected file or language.'], improvedPrompt: 'Find needle in the TypeScript worker.'
  };
  await optimizeContext({
    operation: 'select', rootPath, query: 'needle', sessionId: 'unified-metrics',
    chatId: 'metrics-chat', reportContext
  });
  const metrics = readMetrics().slice(before);
  assert.deepEqual(metrics.map(metric => [metric.tool, metric.operation]),
    [['optimize_context', 'compact'], ['optimize_context', 'select']]);
  assert.deepEqual(metrics.map(metric => metric.chatId), ['metrics-chat', 'metrics-chat']);
  assert.deepEqual(metrics[1].reportContext, reportContext);
});

test('unified MCP tool handles all operations, cache reuse, errors, and removal of old tool names', async () => {
  const rootPath = fixture('protocol', { 'worker.js': 'function needle() { return 1; }' });
  const seed = await selectContext({ rootPath, query: 'needle', sessionId: 'protocol-seed' });
  const child = spawn(process.execPath, [path.resolve('src', 'cli.js')], { env: process.env });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', data => { output += data; });
  child.stderr.setEncoding('utf8').on('data', data => { errors += data; });
  child.stdin.end([
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
      name: 'optimize_context', arguments: { operation: 'select', rootPath, query: 'needle', sessionId: 'protocol' }
    } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
      name: 'optimize_context', arguments: { operation: 'select', rootPath, query: 'needle', sessionId: 'protocol' }
    } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: {
      name: 'optimize_context', arguments: { operation: 'select', rootPath: '.', query: 'needle', sessionId: 'protocol' }
    } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: {
      name: 'optimize_context', arguments: { operation: 'compact', content: 'ERROR needle', maxLines: 1, chatId: 'protocol-chat' }
    } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: {
      name: 'optimize_context', arguments: { operation: 'resolve', sessionId: 'protocol', ids: [seed.sections[0].id] }
    } },
    ...['compact_context', 'select_context', 'get_cached_context'].map((name, index) => ({
      jsonrpc: '2.0', id: 7 + index, method: 'tools/call', params: { name, arguments: {} }
    })),
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'get_optimization_summary' } },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: {
      name: 'generate_optimization_dashboard', arguments: {
        chatId: 'protocol-chat', chatSummary: 'Debugged a worker failure.',
        originalPrompt: 'Fix worker.', suggestions: ['Include the error location.'],
        improvedPrompt: 'Find the worker error and verify the fix with a focused test.'
      }
    } },
    { jsonrpc: '2.0', id: 12, method: 'tools/call', params: {
      name: 'generate_optimization_dashboard', arguments: { originalPrompt: 'No chat ID' }
    } }
  ].map(request => JSON.stringify(request)).join('\n') + '\n');
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  assert.equal(code, 0, errors);
  assert.equal(errors, '');
  const responses = output.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(responses.map(response => response.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(responses[0].result.tools.map(tool => tool.name),
    ['optimize_context', 'get_optimization_summary', 'generate_optimization_dashboard']);
  assert.equal(JSON.parse(responses[1].result.content[0].text).sections[0].mode, 'ast');
  assert.equal(JSON.parse(responses[2].result.content[0].text).sections[0].status, 'unchanged');
  assert.equal(responses[3].error.code, -32000);
  assert.equal(JSON.parse(responses[4].result.content[0].text).reducedContent, 'ERROR needle');
  const resolved = JSON.parse(responses[5].result.content[0].text);
  assert.equal(resolved.operation, 'resolve');
  assert.equal(resolved.sections[0].status, 'full');
  assert.equal(resolved.sections[0].content, seed.sections[0].content);
  assert.ok(responses.slice(6, 9).every(response => response.error.code === -32601));
  assert.ok(JSON.parse(responses[9].result.content[0].text).calls > 0);
  const dashboard = JSON.parse(responses[10].result.content[0].text);
  assert.equal(dashboard.report.chatId, 'protocol-chat');
  assert.equal(dashboard.report.totals.calls, 1);
  assert.equal(dashboard.report.originalPrompt, 'Fix worker.');
  assert.deepEqual(dashboard.report.suggestions, ['Include the error location.']);
  assert.equal(responses[11].error.code, -32000);
  assert.match(responses[11].error.message, /chatId is required/);
});
