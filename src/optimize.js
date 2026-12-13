import { compactContext } from './compact.js';
import { getCachedContext, selectContext } from './context.js';

const operationFields = {
  compact: ['content', 'chatId', 'reportContext', 'maxLines', 'keepPatterns', 'dropPatterns'],
  select: ['rootPath', 'query', 'sessionId', 'chatId', 'reportContext', 'maxFiles', 'maxTokens', 'forceFull'],
  resolve: ['sessionId', 'ids']
};

export const optimizeContext = async (input = {}) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Arguments must be an object.');
  }
  const { operation, ...args } = input;
  if (typeof operation !== 'string' || !Object.hasOwn(operationFields, operation)) {
    throw new Error('operation must be compact, select, or resolve.');
  }
  const unexpected = Object.keys(args).filter(key => !operationFields[operation].includes(key));
  if (unexpected.length) {
    throw new Error(`Unsupported arguments for ${operation}: ${unexpected.join(', ')}.`);
  }

  if (operation === 'compact') {
    if (typeof args.content !== 'string') {
      throw new Error('content must be a string for compact.');
    }
    if (args.maxLines !== undefined && !Number.isFinite(args.maxLines)) {
      throw new Error('maxLines must be a finite number.');
    }
    for (const name of ['keepPatterns', 'dropPatterns']) {
      if (args[name] !== undefined &&
          (!Array.isArray(args[name]) || args[name].some(pattern => typeof pattern !== 'string'))) {
        throw new Error(`${name} must be an array of strings.`);
      }
    }
    return { operation, ...compactContext(args) };
  }
  if (operation === 'select') {
    return { operation, ...await selectContext(args) };
  }
  return { operation, ...getCachedContext(args) };
};
