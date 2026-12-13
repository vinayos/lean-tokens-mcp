# Using lean-tokens-mcp

When lean-tokens-mcp is available, prefer its optimize_context tool when useful:

- For repository exploration, use operation "select" with an absolute, narrowly
  scoped rootPath, specific keywords or symbol names, and a modest maxTokens budget.
- Use a unique sessionId per conversation; reuse it only while previously returned
  content remains available. After context truncation, use a new sessionId or
  forceFull: true. Use operation "resolve" for cached sections you need in full.
- Supply a unique, stable chatId on compact/select calls to attribute savings to
  this conversation. Keep chatId stable even if the cache sessionId changes.
- When the user wants chat reporting, automatically include reportContext on the
  first compact/select call and whenever the prompt, summary, or advice changes.
  For chat labels send just chatSummary in a few words. If prompt advice is
  requested, also send originalPrompt, suggestions, and improvedPrompt together.
  Redact sensitive information and include only details the
  user wants saved locally. Do not ask the user to construct any JSON.
  Send a complete update so a new prompt cannot inherit advice for an older one.
  Omit reportContext on later calls while it is unchanged.
- For lengthy noisy logs, use operation "compact". Preserve relevant diagnostics
  with keepPatterns. Do not compact executable source as though it were lossless.
- Use selected or reduced output instead of repeating the entire original input.
  Skip optimization for short inputs and simple tasks.
- Verify correctness-critical findings against original source or logs; signatures
  omit bodies and selected sections are not exhaustive.
- When asked for savings, call get_optimization_summary and optionally
  generate_optimization_dashboard with no arguments. It automatically loads saved
  context and creates cumulative and per-chat records. The user can do the same
  at any time by running lean-tokens-mcp --dashboard in a terminal; no JSON needed.
  If asked to generate a report before any optimization call, supply the
  redacted context directly to generate_optimization_dashboard yourself.
  Chat fields are persisted in metrics, report history, and HTML. Do not send the
  full transcript automatically. The server cannot obtain unsent chat logs or
  generate AI advice on its own.
  Report cumulative and new-since-previous-report estimates separately from
  actual model usage or billing, which this server does not measure. Do not claim
  the suggested improved prompt has measured savings until it is actually tested.

Tool availability does not guarantee automatic use. Follow client approval
requirements and never send sensitive content merely to improve a savings metric.
