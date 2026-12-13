export const reportContextProperties = {
  chatSummary: { type: 'string', minLength: 1, maxLength: 8000, description: 'Describe the chat topic in a few redacted words for its dashboard label.' },
  originalPrompt: { type: 'string', minLength: 1, maxLength: 20000, description: 'The user prompt being addressed, with sensitive content removed.' },
  suggestions: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 2000 }, description: 'Specific advice from the calling AI for improving this prompt; not measured savings.' },
  improvedPrompt: { type: 'string', minLength: 1, maxLength: 20000, description: 'An improved version of this prompt from the calling AI; not automatically executed.' }
};

export const reportContextSchema = {
  type: 'object',
  description: 'For chat reporting, automatically supply this redacted context on the first compact/select call and when the prompt or advice changes. The MCP server persists it so terminal --dashboard needs no JSON or additional AI call. Do not ask the user to construct this object. Only include information the user wants saved.',
  properties: reportContextProperties,
  required: ['chatSummary'],
  oneOf: [{ maxProperties: 1 }, { required: Object.keys(reportContextProperties) }],
  additionalProperties: false
};

export const dashboardInputSchema = {
  type: 'object',
  properties: {
    chatId: { type: 'string', minLength: 1, maxLength: 128, description: 'Optional: restrict the new snapshot to this chat. Omit all arguments to report all tracked chats using saved context.' },
    ...reportContextProperties
  },
  additionalProperties: false
};

export const validateChatId = chatId => {
  if (chatId !== undefined &&
      (typeof chatId !== 'string' || !chatId.trim() || chatId.length > 128)) {
    throw new Error('chatId must be a nonempty string of at most 128 characters.');
  }
};

export const validateDashboardInput = input => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Dashboard arguments must be an object.');
  }
  validateChatId(input.chatId);
  for (const [name, value] of Object.entries(input)) {
    if (!Object.hasOwn(dashboardInputSchema.properties, name)) {
      throw new Error(`Unsupported dashboard argument: ${name}.`);
    }
    const rule = dashboardInputSchema.properties[name];
    if (name !== 'chatId' && input.chatId === undefined) {
      throw new Error('chatId is required when supplying chat logs or prompt advice.');
    }
    if (rule.type === 'string') {
      if (typeof value !== 'string' || !value.trim() || value.length > rule.maxLength) {
        throw new Error(`${name} must be nonempty text of at most ${rule.maxLength} characters.`);
      }
    } else if (!Array.isArray(value) || value.length < rule.minItems || value.length > rule.maxItems ||
        value.some(item => typeof item !== 'string' || !item.trim() || item.length > rule.items.maxLength)) {
      throw new Error('suggestions must contain 1 to 10 nonempty strings of at most 2000 characters each.');
    }
  }
};

export const validateReportContext = (context, chatId) => {
  if (context === undefined) return;
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    throw new Error('reportContext must be an object.');
  }
  if (chatId === undefined) {
    throw new Error('chatId is required with reportContext.');
  }
  for (const name of Object.keys(context)) {
    if (!Object.hasOwn(reportContextProperties, name)) {
      throw new Error(`Unsupported reportContext field: ${name}.`);
    }
  }
  const required = Object.keys(context).length === 1 && Object.hasOwn(context, 'chatSummary')
    ? ['chatSummary'] : Object.keys(reportContextProperties);
  for (const name of required) {
    if (!Object.hasOwn(context, name)) {
      throw new Error(`reportContext.${name} is required. Send a complete context update to keep the prompt and advice together.`);
    }
  }
  validateDashboardInput({ chatId, ...context });
};
