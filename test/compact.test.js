import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-compact-test-'));
const previousHome = process.env.HOME;
const previousProfile = process.env.USERPROFILE;
process.env.HOME = temporary;
process.env.USERPROFILE = temporary;
const { compactContext } = await import('../src/compact.js');
after(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = previousProfile;
  fs.rmSync(temporary, { recursive: true, force: true });
});

const sample = [
  'debug starting step A',
  'debug starting step A',
  'INFO boot',
  'WARN retry on endpoint /v1/jobs',
  'TRACE ignored details',
  'ERROR failed to start worker at worker.ts:55',
  'ERROR failed to start worker at worker.ts:55',
  'HTTP 500 from service',
  'stack trace line 1',
  'stack trace line 2'
].join('\n');

const result = compactContext({
  content: sample,
  maxLines: 5,
  keepPatterns: ['error', '500'],
  dropPatterns: ['^debug', '^trace']
});

assert.ok(result.reducedContent.includes('ERROR failed to start worker'));
assert.ok(result.reducedContent.includes('HTTP 500 from service'));
assert.ok(!result.reducedContent.toLowerCase().includes('debug'));
assert.ok(result.afterLines <= 5);
assert.ok(result.afterTokens <= result.beforeTokens);

process.stdout.write('compact.test.js passed\n');
