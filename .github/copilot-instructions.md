When using lean-tokens-mcp in this workspace, send a unique, stable `chatId` on
every `compact` or `select` call. On the first call and when the topic changes,
send `reportContext.chatSummary` as a few redacted words describing the task.
Do not include prompts, advice, or transcript text unless requested.
