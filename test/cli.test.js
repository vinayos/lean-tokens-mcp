import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'lean cli test '));
const options = {
  cwd: temporary,
  env: { ...process.env, HOME: temporary, USERPROFILE: temporary },
  encoding: 'utf8',
  timeout: 15000
};
after(() => fs.rmSync(temporary, { recursive: true, force: true }));

for (const [flag, key] of [['--config', 'mcpServers'], ['--config-vscode', 'servers']]) {
  test(`${flag} emits a runnable local MCP config without modifying the caller's directory`, () => {
    const output = spawnSync(process.execPath, [cliPath, flag], options);
    assert.equal(output.error, undefined);
    assert.equal(output.status, 0, output.stderr);
    assert.equal(output.stderr, '');
    const config = JSON.parse(output.stdout);
    assert.deepEqual(Object.keys(config), [key]);
    const server = config[key]['lean-tokens-mcp'];
    assert.equal(server.type, 'stdio');
    assert.ok(path.isAbsolute(server.command));
    assert.ok(path.isAbsolute(server.args[0]));
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'onboarding-test', version: '1.0.0' }
      } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    ];
    const session = spawnSync(server.command, server.args, {
      ...options,
      input: requests.map(request => JSON.stringify(request)).join('\n') + '\n'
    });
    assert.equal(session.error, undefined);
    assert.equal(session.status, 0, session.stderr);
    assert.equal(session.stderr, '');
    const responses = session.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(responses.length, 2);
    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, 'lean-tokens-mcp');
    assert.equal(responses[1].id, 2);
    assert.ok(responses[1].result.tools.some(tool => tool.name === 'optimize_context'));
    assert.deepEqual(fs.readdirSync(temporary), []);
  });
}

test('CLI help explains setup and rejects ambiguous or unknown options', () => {
  const help = spawnSync(process.execPath, [cliPath, '--help'], options);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--config\s/);
  assert.match(help.stdout, /--config-vscode\s/);
  for (const args of [['--unknown'], ['--config', '--summary']]) {
    const result = spawnSync(process.execPath, [cliPath, ...args], options);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Run lean-tokens-mcp --help/);
  }
});

test('--reset-history clears dashboard data only and allows a fresh report', () => {
  const run = flag => {
    const result = spawnSync(process.execPath, [cliPath, flag], options);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const { storageDir, metricsFilePath, dashboardPath, reportsFilePath } = JSON.parse(run('--paths'));
  assert.equal(path.dirname(storageDir), temporary);
  fs.mkdirSync(storageDir);
  fs.writeFileSync(metricsFilePath, '{"beforeTokens":40,"afterTokens":10,"chatId":"old-chat"}\n');
  fs.writeFileSync(path.join(storageDir, 'keep.txt'), 'keep');
  assert.equal(JSON.parse(run('--dashboard')).summary.savedTokens, 30);
  run('--reset-history');
  run('--reset-history');
  for (const file of [metricsFilePath, reportsFilePath, dashboardPath]) {
    assert.equal(fs.existsSync(file), false);
  }
  assert.equal(fs.readFileSync(path.join(storageDir, 'keep.txt'), 'utf8'), 'keep');
  const report = JSON.parse(run('--dashboard'));
  assert.equal(report.reportCount, 1);
  assert.equal(report.summary.calls, 0);
  assert.equal(report.summary.savedTokens, 0);
});
