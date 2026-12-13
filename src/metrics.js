import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateChatId, validateReportContext } from './report-context.js';

export { validateChatId } from './report-context.js';

const storageDir = path.join(os.homedir(), '.lean-tokens-mcp');
const metricsFilePath = path.join(storageDir, 'metrics.jsonl');
const dashboardPath = path.join(storageDir, 'dashboard.html');
const reportsFilePath = path.join(storageDir, 'dashboard-history.jsonl');

export const metricPaths = {
  storageDir,
  metricsFilePath,
  dashboardPath,
  reportsFilePath
};

const ensureStorage = () => {
  if (!fs.existsSync(storageDir)) {
    fs.mkdirSync(storageDir, { recursive: true });
  }
};

export const estimateTokens = text => {
  if (!text) {
    return 0;
  }

  return Math.ceil(String(text).length / 4);
};

export const appendMetric = metric => {
  ensureStorage();
  fs.appendFileSync(metricsFilePath, `${JSON.stringify(metric)}\n`, 'utf8');
};

export const readJsonLines = filePath => {
  if (!fs.existsSync(filePath)) {
    return [];
  }

  return fs.readFileSync(filePath, 'utf8').split('\n').flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      const record = JSON.parse(line);
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new Error('Expected a JSON object.');
      }
      return [record];
    } catch (error) {
      throw new Error(`Cannot read ${filePath}, line ${index + 1}: ${error.message}`, { cause: error });
    }
  });
};

export const readMetrics = () => {
  const metrics = readJsonLines(metricsFilePath);
  for (const [index, metric] of metrics.entries()) {
    if (![metric.beforeTokens, metric.afterTokens].every(value => Number.isSafeInteger(value) && value >= 0)) {
      throw new Error(`Invalid token counts in ${metricsFilePath}, record ${index + 1}.`);
    }
    validateChatId(metric.chatId);
    validateReportContext(metric.reportContext, metric.chatId);
    if (metric.reportContext !== undefined &&
        (typeof metric.timestamp !== 'string' || !Number.isFinite(Date.parse(metric.timestamp)))) {
      throw new Error(`Invalid report context timestamp in ${metricsFilePath}, record ${index + 1}.`);
    }
  }
  return metrics;
};

export const summarizeMetrics = metrics => {
  const safeMetrics = Array.isArray(metrics) ? metrics : [];
  const totals = safeMetrics.reduce(
    (acc, item) => {
      acc.before += Number(item.beforeTokens || 0);
      acc.after += Number(item.afterTokens || 0);
      acc.calls += 1;
      return acc;
    },
    { before: 0, after: 0, calls: 0 }
  );

  const saved = Math.max(0, totals.before - totals.after);
  const reductionPercent = totals.before ? Math.round((saved / totals.before) * 10000) / 100 : 0;

  return {
    calls: totals.calls,
    beforeTokens: totals.before,
    afterTokens: totals.after,
    savedTokens: saved,
    reductionPercent
  };
};
