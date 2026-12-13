import { readFileSync } from 'node:fs';
import { optimizeContext } from './optimize.js';
import { dashboardInputSchema, generateDashboard } from './dashboard.js';
import { readMetrics, summarizeMetrics } from './metrics.js';
import { reportContextSchema } from './report-context.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const serverInfo = {
  name: 'lean-tokens-mcp',
  version
};

const tools = [
  {
    name: 'optimize_context',
    description: 'Optimize context: compact noisy text, select relevant local code/text with session cache reuse, or resolve cached identifiers. Estimates savings, not API usage. For dashboard labels, send the same unique chatId on every compact/select call. Include reportContext.chatSummary in a few redacted words on the first call and when the topic changes. Only include prompt and advice fields when requested.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['compact', 'select', 'resolve'], description: 'compact: supply content; select: supply rootPath, query, sessionId; resolve: supply sessionId, ids.' },
        content: { type: 'string', description: 'compact only: raw logs/text to reduce.' },
        maxLines: { type: 'number', description: 'compact only: maximum output lines.', default: 120 },
        keepPatterns: { type: 'array', items: { type: 'string' }, description: 'compact only: case-insensitive regex patterns to prioritize.' },
        dropPatterns: { type: 'array', items: { type: 'string' }, description: 'compact only: case-insensitive regex patterns to drop unless explicitly kept.' },
        rootPath: { type: 'string', description: 'Absolute local directory to search. Use a trusted repository root.' },
        query: { type: 'string', description: 'Keywords or symbol names to find (local lexical search).' },
        sessionId: { type: 'string', description: 'Caller-owned context session. Change when previous content is no longer available.' },
        chatId: { type: 'string', minLength: 1, maxLength: 128, description: 'compact/select only: unique conversation ID for persistent per-chat savings. Use the same ID when generating its dashboard; independent of cache sessionId.' },
        reportContext: reportContextSchema,
        maxFiles: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
        maxTokens: { type: 'integer', minimum: 1, maximum: 20000, default: 2000 },
        forceFull: { type: 'boolean', default: false, description: 'select only: return content even if previously sent in this session.' },
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100, description: 'resolve only: cached section identifiers to retrieve in full.' }
      },
      required: ['operation'],
      additionalProperties: false,
      oneOf: [
        { properties: { operation: { const: 'compact' } }, required: ['content'] },
        { properties: { operation: { const: 'select' } }, required: ['rootPath', 'query', 'sessionId'] },
        { properties: { operation: { const: 'resolve' } }, required: ['sessionId', 'ids'] }
      ]
    }
  },
  {
    name: 'get_optimization_summary',
    description: 'Return aggregated token savings metrics for this tool usage.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'generate_optimization_dashboard',
    description: 'Generate an offline HTML dashboard automatically from saved metrics and chat context. No arguments appends a global snapshot and a separate record for every tracked chat, reusing saved prompts and advice. Optionally supply chatId to restrict new records to one chat, or fresh metadata to update its context. Cannot read unsent conversations or generate advice itself.',
    inputSchema: dashboardInputSchema
  }
];

const writeMessage = message => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

const successResult = (id, payload) => {
  writeMessage({
    jsonrpc: '2.0',
    id,
    result: payload
  });
};

const errorResult = (id, code, message) => {
  writeMessage({
    jsonrpc: '2.0',
    id,
    error: { code, message }
  });
};

const toToolText = object => ({
  content: [{ type: 'text', text: JSON.stringify(object, null, 2) }]
});

const handleToolCall = async (id, params) => {
  const toolName = params?.name;
  const args = params?.arguments || {};

  if (toolName === 'optimize_context') {
    const result = await optimizeContext(args);
    successResult(id, toToolText(result));
    return;
  }
  if (toolName === 'get_optimization_summary') {
    const summary = summarizeMetrics(readMetrics());
    successResult(id, toToolText(summary));
    return;
  }
  if (toolName === 'generate_optimization_dashboard') {
    const dashboard = generateDashboard(args);
    successResult(id, toToolText(dashboard));
    return;
  }

  errorResult(id, -32601, `Unknown tool: ${toolName}`);
};

const handleRequest = async request => {
  const { id, method, params } = request;

  if (method === 'initialize') {
    successResult(id, {
      protocolVersion: '2024-11-05',
      serverInfo,
      instructions: 'For chat reporting, automatically include the same unique chatId on every optimize_context compact/select call and reportContext.chatSummary on the first call and whenever the topic changes. Use a few redacted words. If prompt advice is requested, also send originalPrompt, suggestions and improvedPrompt together. Only include information the user wants saved locally. Never copy a full transcript or ask the user to construct JSON. The terminal --dashboard command loads saved details without another AI call.',
      capabilities: {
        tools: {}
      }
    });
    return;
  }
  if (method === 'tools/list') {
    successResult(id, { tools });
    return;
  }
  if (method === 'tools/call') {
    try {
      await handleToolCall(id, params);
    } catch (error) {
      errorResult(id, -32000, error instanceof Error ? error.message : 'Unexpected error');
    }
    return;
  }
  if (method === 'notifications/initialized') {
    return;
  }

  if (typeof id !== 'undefined') {
    errorResult(id, -32601, `Unsupported method: ${method}`);
  }
};

export const runServer = () => {
  let buffer = '';
  let queue = Promise.resolve();
  process.stdin.setEncoding('utf8');

  process.stdin.on('data', chunk => {
    buffer += chunk;
    const parts = buffer.split('\n');
    buffer = parts.pop() || '';

    for (const rawLine of parts) {
      const line = rawLine.trim();
      if (!line) {
        continue;
      }
      queue = queue.then(async () => {
        try {
          const request = JSON.parse(line);
          await handleRequest(request);
        } catch {
          writeMessage({
            jsonrpc: '2.0',
            error: {
              code: -32700,
              message: 'Parse error'
            }
          });
        }
      });
    }
  });
};
