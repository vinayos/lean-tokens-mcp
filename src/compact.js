import { appendMetric, estimateTokens, validateChatId } from './metrics.js';
import { validateReportContext } from './report-context.js';

const SCORE_PATTERNS = [
  /\berror\b/i,
  /\bexception\b/i,
  /\bfail(ed|ure)?\b/i,
  /\bwarn(ing)?\b/i,
  /\btimeout\b/i,
  /\btrace\b/i,
  /\bassert\b/i,
  /\bhttp\s*[45]\d\d\b/i
];

const scoreLine = line => {
  let score = 0;
  for (const pattern of SCORE_PATTERNS) {
    if (pattern.test(line)) {
      score += 2;
    }
  }
  if (/:[0-9]+(?::[0-9]+)?/.test(line)) {
    score += 1;
  }
  if (line.length > 200) {
    score += 1;
  }
  return score;
};

const toRegexList = patterns =>
  (Array.isArray(patterns) ? patterns : [])
    .map(item => {
      try {
        return new RegExp(item, 'i');
      } catch {
        return null;
      }
    })
    .filter(Boolean);

const dedupeLines = lines => {
  const seen = new Set();
  const output = [];
  for (const line of lines) {
    if (seen.has(line)) {
      continue;
    }
    seen.add(line);
    output.push(line);
  }
  return output;
};

export const compactContext = ({
  content,
  chatId,
  reportContext,
  maxLines = 120,
  keepPatterns = [],
  dropPatterns = ['^\\s*debug\\b', '^\\s*trace\\b']
}) => {
  validateChatId(chatId);
  validateReportContext(reportContext, chatId);
  const source = String(content || '');
  const lines = source
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => line.length > 0);

  const safeMaxLines = Number.isFinite(maxLines) ? Math.max(1, Math.min(1000, Math.floor(maxLines))) : 120;
  const keepRegexes = toRegexList(keepPatterns);
  const dropRegexes = toRegexList(dropPatterns);

  const keptFirst = [];
  const filtered = [];

  for (const line of lines) {
    if (dropRegexes.some(regex => regex.test(line)) && !keepRegexes.some(regex => regex.test(line))) {
      continue;
    }
    if (keepRegexes.some(regex => regex.test(line))) {
      keptFirst.push(line);
      continue;
    }
    filtered.push(line);
  }

  const dedupedKept = dedupeLines(keptFirst);
  const dedupedFiltered = dedupeLines(filtered);
  const scored = dedupedFiltered
    .map(line => ({ line, score: scoreLine(line) }))
    .sort((a, b) => b.score - a.score)
    .map(item => item.line);

  const headCount = Math.max(0, Math.floor(safeMaxLines * 0.35));
  const head = dedupedFiltered.slice(0, headCount);
  const priorityBudget = Math.max(0, safeMaxLines - dedupedKept.length - head.length);
  const priority = scored.filter(line => !head.includes(line)).slice(0, priorityBudget);

  const resultLines = dedupeLines([...dedupedKept, ...head, ...priority]).slice(0, safeMaxLines);
  const reducedContent = resultLines.join('\n');

  const beforeTokens = estimateTokens(source);
  const afterTokens = estimateTokens(reducedContent);
  appendMetric({
    tool: 'optimize_context',
    operation: 'compact',
    chatId,
    reportContext,
    timestamp: new Date().toISOString(),
    beforeTokens,
    afterTokens,
    inputLines: lines.length,
    outputLines: resultLines.length,
    savedTokens: Math.max(0, beforeTokens - afterTokens),
    reductionPercent: beforeTokens ? Math.round(((beforeTokens - afterTokens) / beforeTokens) * 10000) / 100 : 0
  });

  return {
    reducedContent,
    beforeTokens,
    afterTokens,
    savedTokens: Math.max(0, beforeTokens - afterTokens),
    reductionPercent: beforeTokens ? Math.round(((beforeTokens - afterTokens) / beforeTokens) * 10000) / 100 : 0,
    beforeLines: lines.length,
    afterLines: resultLines.length
  };
};
