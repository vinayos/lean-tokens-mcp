import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import ignore from 'ignore';
import { appendMetric, estimateTokens, validateChatId } from './metrics.js';
import { extractSections, relevance } from './structure.js';
import { validateReportContext } from './report-context.js';

const sessions = new Map();
const MAX_SESSIONS = 32;
const MAX_CACHE_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const excludedDirectories = new Set([
  'node_modules', 'vendor', 'dist', 'build', 'coverage', '__pycache__', 'target'
]);
const excludedFiles = /(?:^\.|(?:^|[._-])(?:credentials|secrets?)(?:[._-]|$)|\.(?:pem|key|p12|pfx)$|^(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$)/i;

const isIgnored = (absolute, directory, rules) => {
  let ignored = false;
  for (const rule of rules) {
    const relative = path.relative(rule.base, absolute).split(path.sep).join('/') + (directory ? '/' : '');
    const result = rule.matcher.test(relative);
    if (result.ignored) {
      ignored = true;
    } else if (result.unignored) {
      ignored = false;
    }
  }
  return ignored;
};

const integer = (value, fallback, maximum, name) => {
  const result = value === undefined ? fallback : value;
  if (!Number.isInteger(result) || result < 1 || result > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}.`);
  }
  return result;
};

const sessionFor = sessionId => {
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 128) {
    throw new Error('sessionId must be a nonempty string of at most 128 characters.');
  }
  let session = sessions.get(sessionId);
  if (!session) {
    session = { entries: new Map(), bytes: 0 };
  }
  sessions.delete(sessionId);
  sessions.set(sessionId, session);
  if (sessions.size > MAX_SESSIONS) {
    sessions.delete(sessions.keys().next().value);
  }
  return session;
};

const store = (session, id, entry) => {
  if (session.entries.has(id)) {
    return;
  }
  const bytes = Buffer.byteLength(JSON.stringify(entry));
  while (session.bytes + bytes > MAX_CACHE_BYTES && session.entries.size) {
    const oldest = session.entries.keys().next().value;
    session.bytes -= session.entries.get(oldest).bytes;
    session.entries.delete(oldest);
  }
  session.entries.set(id, { entry, bytes });
  session.bytes += bytes;
};

export const getCachedContext = ({ sessionId, ids } = {}) => {
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
      ids.some(id => typeof id !== 'string')) {
    throw new Error('ids must contain between 1 and 100 content identifiers.');
  }
  const session = sessionFor(sessionId);
  return {
    sections: ids.map(id => {
      const cached = session.entries.get(id);
      if (!cached) {
        throw new Error(`Content ${id} is unavailable in this session; select context again with forceFull.`);
      }
      return { id, status: 'full', ...cached.entry };
    })
  };
};

export const selectContext = async ({
  rootPath, query, sessionId, chatId, reportContext, maxFiles, maxTokens, forceFull = false
} = {}) => {
  validateChatId(chatId);
  validateReportContext(reportContext, chatId);
  if (typeof rootPath !== 'string' || !path.isAbsolute(rootPath)) {
    throw new Error('rootPath must be an absolute directory path.');
  }
  if (typeof query !== 'string' || !query.trim() || query.length > 1000) {
    throw new Error('query must be nonempty text of at most 1000 characters.');
  }
  if (typeof forceFull !== 'boolean') {
    throw new Error('forceFull must be a boolean.');
  }
  const fileLimit = integer(maxFiles, 5, 20, 'maxFiles');
  const tokenLimit = integer(maxTokens, 2000, 20000, 'maxTokens');
  const session = sessionFor(sessionId);
  const root = fs.realpathSync(rootPath);
  if (!fs.statSync(root).isDirectory()) {
    throw new Error('rootPath must identify a directory.');
  }
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_$]+/gu) || [])];
  if (!terms.length) {
    throw new Error('query must contain at least one word.');
  }
  const scan = { entries: 0, files: 0, bytes: 0, skipped: 0, limited: false };
  const candidates = [];
  const pending = [{ directory: root, rules: [] }];
  while (pending.length && !scan.limited) {
    const { directory, rules: inheritedRules } = pending.pop();
    const rules = [...inheritedRules];
    const entries = fs.readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    const ignoreEntry = entries.find(entry => entry.name === '.gitignore' && entry.isFile());
    if (ignoreEntry) {
      rules.push({
        base: directory,
        matcher: ignore().add(fs.readFileSync(path.join(directory, '.gitignore'), 'utf8'))
      });
    }
    for (const entry of entries) {
      scan.entries += 1;
      if (scan.entries > MAX_ENTRIES) {
        scan.limited = true;
        break;
      }
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink() || entry.name.startsWith('.') ||
          isIgnored(absolute, entry.isDirectory(), rules)) {
        scan.skipped += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (!excludedDirectories.has(entry.name.toLowerCase())) {
          pending.push({ directory: absolute, rules });
        }
        continue;
      }
      if (!entry.isFile() || excludedFiles.test(entry.name)) {
        scan.skipped += 1;
        continue;
      }
      const size = fs.statSync(absolute).size;
      if (size > MAX_FILE_BYTES) {
        scan.skipped += 1;
        continue;
      }
      if (scan.bytes + size > MAX_SCAN_BYTES) {
        scan.limited = true;
        break;
      }
      const buffer = fs.readFileSync(absolute);
      if (buffer.length > MAX_FILE_BYTES) {
        scan.skipped += 1;
        continue;
      }
      if (scan.bytes + buffer.length > MAX_SCAN_BYTES) {
        scan.limited = true;
        break;
      }
      scan.bytes += buffer.length;
      scan.files += 1;
      if (buffer.includes(0)) {
        scan.skipped += 1;
        continue;
      }
      const source = buffer.toString('utf8');
      const relative = path.relative(root, absolute);
      const score = relevance(relative, terms) * 3 + relevance(source, terms);
      if (score) {
        candidates.push({
          absolute, relative, source, score,
          fileVersion: createHash('sha256').update(buffer).digest('hex')
        });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.relative.localeCompare(b.relative));
  const selected = [];
  const warnings = [];
  let beforeTokens = 0;
  let budgetLimited = false;
  const usedFiles = new Set();
  const selectedRanges = new Map();
  const pool = [];
  for (const file of candidates.slice(0, fileLimit)) {
    beforeTokens += estimateTokens(file.source);
    const extracted = await extractSections(file.absolute, file.source, terms);
    if (extracted.warning) {
      warnings.push(`${file.relative}: ${extracted.warning}`);
    }
    for (const section of extracted.sections) {
      const score = relevance(section.content, terms);
      if (!score && !relevance(file.relative, terms)) {
        continue;
      }
      pool.push({
        path: file.relative, fileVersion: file.fileVersion,
        language: extracted.language, mode: extracted.mode,
        ...section,
        score: score + relevance(section.signature || '', terms) * 2
      });
    }
  }
  pool.sort((a, b) => b.score - a.score || a.content.length - b.content.length ||
    a.path.localeCompare(b.path) || a.startLine - b.startLine);
  for (const candidate of pool) {
    const { score, signature, ...section } = candidate;
    const ranges = selectedRanges.get(section.path) || [];
    if (ranges.some(range => section.startLine <= range.end && section.endLine >= range.start)) {
      continue;
    }
    const original = { ...section, rootPath: root };
    let entry = original;
    let id = createHash('sha256').update(JSON.stringify(entry)).digest('hex');
    let status = !forceFull && session.entries.has(id) ? 'unchanged' : 'full';
    let output = { id, status, ...entry };
    if (status === 'unchanged') {
      const { content, ...metadata } = entry;
      output = { id, status, ...metadata };
    }
    if (estimateTokens(JSON.stringify([...selected, output])) > tokenLimit &&
        signature && estimateTokens(signature) < estimateTokens(entry.content)) {
      entry = {
        ...original, content: signature, kind: `${original.kind}:signature`, mode: 'ast-signature',
        endLine: original.startLine + signature.split('\n').length - 1
      };
      id = createHash('sha256').update(JSON.stringify(entry)).digest('hex');
      status = !forceFull && session.entries.has(id) ? 'unchanged' : 'full';
      const { content, ...metadata } = entry;
      output = status === 'full' ? { id, status, ...entry } : { id, status, ...metadata };
    }
    if (estimateTokens(JSON.stringify([...selected, output])) > tokenLimit) {
      budgetLimited = true;
      continue;
    }
    selected.push(output);
    store(session, id, entry);
    ranges.push({ start: section.startLine, end: section.endLine });
    selectedRanges.set(section.path, ranges);
    usedFiles.add(section.path);
  }
  const afterTokens = estimateTokens(JSON.stringify(selected));
  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  const reductionPercent = beforeTokens
    ? Math.round(((beforeTokens - afterTokens) / beforeTokens) * 10000) / 100 : 0;
  appendMetric({
    tool: 'optimize_context', operation: 'select', chatId, reportContext, timestamp: new Date().toISOString(),
    beforeTokens, afterTokens, savedTokens, reductionPercent
  });
  return {
    sections: selected, beforeTokens, afterTokens, savedTokens, reductionPercent,
    selectedFiles: usedFiles.size, matchingFiles: candidates.length,
    scan, budgetLimited, warnings,
    tokenEstimateScope: 'Selected-section JSON, including references and metadata; excludes this response envelope.'
  };
};
