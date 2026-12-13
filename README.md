# lean-tokens-mcp

`lean-tokens-mcp` is a standalone MCP server that selects local repository context, compacts noisy text before model calls, and tracks estimated before/after token savings.

## Features

- `optimize_context`: one tool for text compaction, repository context selection,
  automatic session cache reuse, and full cached-content retrieval
- `get_optimization_summary`: aggregate token savings
- `generate_optimization_dashboard`: offline charts, cumulative and per-chat
  savings, persistent report history, and caller-supplied prompt improvements

## Quick start from source

**Requirements:** Node.js 20+ and npm (prefer a supported Node LTS), Git, and an
MCP client such as VS Code with Copilot. No API key or paid service is required
by this server; your AI client may have its own requirements.

**Availability:** The npm package is not published yet. Use this source setup
now; the npm commands below become available after the first public release.

```sh
git clone https://github.com/vinayos/lean-tokens-mcp.git
cd lean-tokens-mcp
npm ci
node ./src/cli.js --config
```

The last command prints JSON using your actual Node executable and checkout
paths. It does not edit any files or start the server.

1. For native Copilot, copy the output into `.mcp.json` at the root of the
   **project you want to work on**, or merge its entry into an existing
   `mcpServers` object. For personal setup across projects, use
   `~/.copilot/mcp-config.json` (or `$COPILOT_HOME/mcp-config.json`).
2. For editor-managed VS Code MCP configuration, run
   `node ./src/cli.js --config-vscode` instead and copy/merge the output into
   `.vscode/mcp.json`. This format uses `servers`, not `mcpServers`.
   See the [VS Code configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)
   to choose the destination for your client.
3. Restart the MCP server or reload your client's tool list. In VS Code, use
   **MCP: List Servers**, or **Chat: Open Customizations > MCP Servers** for
   native Copilot. Review and accept the server trust prompt if you trust it.
4. Enable the server's tools in your chat session and try:

   > Use lean-tokens-mcp's optimize_context with operation "compact", content
   > "INFO ready\nINFO ready\nERROR demo failure", and maxLines 2. Show the result.

You should see a tool call returning `reducedContent` and estimated token counts.
Then ask for `get_optimization_summary` to verify that the call was recorded.

Keep the checkout at the generated path. If you move it or change your Node
installation, regenerate the config. Absolute paths are machine-specific; do not
commit your generated local config as a team-wide setup.

## Install from npm (after the first release)

No global install is needed. First verify the published version:

```sh
npx -y @vinay-projects/lean-tokens-mcp@0.1.0 --version
```

For native Copilot's `.mcp.json`, use:

```json
{
  "mcpServers": {
    "lean-tokens-mcp": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@vinay-projects/lean-tokens-mcp@0.1.0"]
    }
  }
}
```

For editor-managed `.vscode/mcp.json`, change the top-level `mcpServers` key to
`servers`. For other stdio MCP clients, use the same command and arguments with
their documented configuration format. Pin a published version for reproducible
team setups; update the version deliberately when upgrading.

Alternatively, install the CLI globally:

```sh
npm install -g @vinay-projects/lean-tokens-mcp
lean-tokens-mcp --config
```

Do not use config generated from an `npx` temporary install for a permanent setup:
its cache path can disappear. Use the `npx` launch configuration above instead.

## Get the most benefit

- **Explore before reading entire files:** use `select` with specific symbols or
  keywords and a small token budget. Broad queries can miss useful code.
- **Reuse context within a conversation:** keep one unique `sessionId` per chat.
  Unchanged sections can then be returned as references rather than repeated text.
- **Reduce noisy logs before sending them:** use `compact` and preserve important
  diagnostics with `keepPatterns`. Pasting both full and reduced text saves nothing.
- **Keep correctness first:** inspect original code/logs for important decisions.
  Selection is bounded, signatures omit bodies, and compaction is lossy.
- **Measure honestly:** summary/dashboard numbers cover only tool-processed
  content, not total Copilot usage, billing, or guaranteed net session savings.

Installing the server makes tools available; it does not force the model to call
them. To encourage appropriate use across chats, merge
[these optional instructions](./examples/copilot-instructions.md) into your
project's `.github/copilot-instructions.md`, preserving existing instructions.
Skip optimization for small tasks where an extra tool call adds overhead.

## How to use

Typical flow:

1. Call `optimize_context` with the appropriate operation below.
2. Use reduced output in your next model/tool call.
3. Check savings with `get_optimization_summary`.
4. Generate/share dashboard with `generate_optimization_dashboard`.

### One optimization tool, three operations

| `operation` | Required inputs | Behavior |
| --- | --- | --- |
| `compact` | `content` | Reduce noisy text using line filtering and deduplication |
| `select` | `rootPath`, `query`, `sessionId` | Select relevant repository sections; automatically reuse unchanged cached content |
| `resolve` | `sessionId`, `ids` | Retrieve full cached sections previously returned by `select` |

Every response echoes `operation`. Supply only the arguments for that operation;
missing required inputs and mixed-operation arguments produce errors.
Compaction and selection record estimated savings; resolving a cached section
restores content and does not record additional savings.

**Migration:** The separate `compact_context`, `select_context`, and
`get_cached_context` tool names have been removed. Change the tool name to
`optimize_context` and add `operation: "compact"`, `"select"`, or `"resolve"`,
respectively. Restart/reload the MCP server to refresh its tool list.
The summary tool is unchanged. No-argument dashboard calls remain supported;
optional chat metadata enables the richer reporting described below.

### Text compaction input

```json
{
  "operation": "compact",
  "chatId": "conversation-123",
  "content": "raw multiline text...",
  "maxLines": 120,
  "keepPatterns": ["error", "exception", "http 500"],
  "dropPatterns": ["^debug", "^trace"]
}
```

### Compaction output fields

- `reducedContent`: compacted text
- `beforeTokens`: estimated input tokens
- `afterTokens`: estimated output tokens
- `savedTokens`: estimated tokens saved
- `reductionPercent`: estimated reduction percentage
- `beforeLines` / `afterLines`: line counts before/after

### Repository context selection and reuse

Call `optimize_context` with `operation: "select"`, a trusted local repository
directory, and keywords or symbol names:

```json
{
  "operation": "select",
  "rootPath": "D:\\code_base\\my-project",
  "query": "authenticate refreshToken",
  "sessionId": "conversation-123",
  "chatId": "conversation-123",
  "maxFiles": 5,
  "maxTokens": 2000,
  "forceFull": false
}
```

The tool ranks files using keyword matches in paths and contents, then ranks
matching sections and returns only those fitting the budget. Search is local and
lexical, not semantic/embedding-based; no code is sent to external services.

Each returned section includes its relative `path`, `rootPath`, `fileVersion`
(a whole-file SHA-256), `startLine`, `endLine`, `language`, `mode`, `kind`, `id`,
and `status`. On first use, `status` is `full` and `content` is included. Repeating
the call with the same session returns `unchanged` references without content.
Changes to the file, root, section, or extraction mode produce a different ID.

Only reuse a `sessionId` while the caller still retains previously returned
content. A reference is not a summary and cannot replace content the model has
never seen. After conversation truncation, start a new session ID or set
`forceFull: true`. Retrieve an individual cached section with:

```json
{
  "operation": "resolve",
  "sessionId": "conversation-123",
  "ids": ["section-id-from-a-select-response"]
}
```

Send this input to the same `optimize_context` tool. It returns full content or an explicit
error if unavailable. Cache data stays in process memory, is bounded to 32
sessions with 4 MiB per session, and disappears on server restart or eviction.
Reference reuse avoids repeated transmission, not repository scanning.

#### Structured extraction and compression

- Tree-sitter ASTs identify whole declarations and nested definitions, including
  functions, methods, and classes. Selected sections remain intact rather than
  being filtered or reordered line by line.
- When a declaration is too large for the budget, its AST-derived header can be
  returned as `mode: "ast-signature"`. Signatures intentionally omit bodies and
  are contextual information, not runnable code.
- The maintained grammar bundle provides 17 parsers: JavaScript/JSX,
  TypeScript, TSX, Python, Java, C, C++, C#, Go, Rust, Ruby, PHP, Swift, Dart,
  Solidity, CSS, and Vue, selected by file extension.
- Other text languages are accepted with `mode: "text"`, using nearby lines
  around keyword matches. This fallback is not AST-aware. Syntax errors in a
  supported language also trigger text fallback with an explicit warning.
- Use `operation: "compact"` for noisy logs. It still performs lossy line filtering;
  it should not be used to preserve executable source syntax.

#### Limits and metrics

- `maxFiles`: 1–20, default 5. AST processing considers the highest-ranked files.
- `maxTokens`: 1–20,000, default 2,000. The limit applies to the estimated tokens
  of the serialized `sections` array, including reference metadata, not the
  complete MCP response or conversation.
- Scanning is bounded to 5,000 directory entries and 8 MiB of file contents;
  files over 256 KiB are skipped. Hidden files/directories, symbolic links,
  common dependency/build directories, binary files containing NUL bytes,
  credential/secret filenames, key files, and dependency lockfiles are excluded.
  Root and nested `.gitignore` rules are honored.
- `scan` reports files/bytes examined, skipped entries, and whether scanning
  reached a limit. `budgetLimited` reports skipped sections due to the budget.
  These bounds mean results are not an exhaustive repository search.
- `beforeTokens` estimates whole-file text for the candidate files considered;
  `afterTokens` estimates the returned section JSON. Savings compare these two,
  not all scanned files or actual API billing. Response-envelope overhead is
  excluded. No matches yield an empty `sections` array.

Choose a narrowly scoped, trusted repository root. Exclusions are a precaution,
not a guarantee that files contain no sensitive data.

### Chat reports, charts, and prompt improvements

**No dashboard request object is needed in the terminal.** Once the MCP client
has saved chat details during normal tool calls, run:

```powershell
lean-tokens-mcp --dashboard
```

Or, from the source checkout:

```powershell
npm run dashboard:lean-tokens-mcp
```

Open the printed `dashboardPath`. The command automatically reads saved metrics,
chat summaries, prompts, and advice, creates cumulative and separate chat records,
and refreshes the HTML. It works after the MCP server exits and needs no AI call
at report-generation time.

#### How details get saved automatically

Restart the MCP server after upgrading so the client receives its updated
instructions and tool schema. Tell your assistant in plain language:

> Use lean-tokens-mcp for this work and keep redacted chat context and prompt
> improvement advice for my reports. Do not save secrets or the full transcript.

The MCP initialization instructions and tool descriptions direct the **AI client**
to handle the data handoff, not ask you to construct JSON:

1. Use a unique, stable `chatId` on `compact` and `select` calls.
2. Attach `reportContext` on the first call and whenever the prompt, summary, or
   advice changes. For a dashboard label, send just `chatSummary`: a few redacted
   words describing the task. Expand **Optimization call details** to see the ID
   under **Chat** and the full description under **Chat summary**. For prompt advice, also send `originalPrompt`, `suggestions`,
   and `improvedPrompt` together.
3. The MCP server validates and saves that bundle alongside the optimization
   metric. Later calls can omit an unchanged bundle but must repeat the ID for
   attribution. A summary-only update does not carry forward previous advice.
4. The terminal command automatically reuses the latest saved bundle for each
   chat. Details from earlier explicit dashboard calls can also be reused.
   The report labels when context was last supplied; generating HTML does not
   pretend to refresh the conversation or advice.

Keep `chatId` stable even when the cache `sessionId` changes. `resolve` does not
record savings and does not accept `chatId` or `reportContext`. For consistent
client behavior, merge [the optional Copilot instructions](./examples/copilot-instructions.md)
into your project's instructions. Clients may not follow server instructions
automatically; the server cannot obtain chat information they never send.

If no context was saved, the report explicitly says it was not supplied. It does
not read private client history, label logs or search queries as the original
prompt, or invent advice. Existing optimization calls without reporting fields
remain supported.

The report includes:

- **Cumulative totals** across all optimization calls, including older records.
- An offline **cumulative trend chart** for the latest 12 report generations and
  a **before/after chart by chat**, with no CDN, scripts, or network requests.
- **Separate chat report records**, newest first, showing new calls/savings since
  that chat's previous report and its cumulative totals at generation time.
- The supplied **chat summary, original prompt, improvement suggestions, and
  improved prompt** inside each expandable record.
- An inspectable table of the latest 200 optimization calls. All metric records
  contribute to totals, and all report history remains saved and displayed.

Savings for a new interval are computed from its new calls, not by subtracting
cumulative saved totals. A repeated generation with no new calls still creates
a report record but reports zero new savings. If output exceeds input, the
report shows overhead rather than pretending that savings occurred. Generating
reports never adds optimization calls or savings.

**Existing metrics are preserved:** calls without `chatId` appear as
**Chat ID not recorded**; the server will not guess which chat they belong to.
Matching a cache `sessionId` alone does not attribute metrics to a chat.

With no arguments (including `--dashboard`), each generation appends one
**all-chats snapshot plus one snapshot for every tracked chat**. Each scope
records new savings since its previous snapshot; generating all chats therefore
advances each chat's interval. They share a `generationId`, so the trend chart
shows one point per generation, not one per chat. Global and per-chat snapshots
overlap; do not add them together. Cumulative totals come from metrics, not reports.

The response contains `dashboardPath`, `summary`, `reportsFilePath`, `reportCount`,
and `reports` (the snapshots created in this generation). `report` remains the
primary snapshot: global for a no-argument request, or the selected chat for a
scoped request. Each snapshot has its own ID, timestamp, global `summary`, scoped
`totals`, scoped `newSavings`, and available saved chat metadata.

**Chat information is opt-in and client-supplied.** The server cannot read your
Copilot conversation, generate AI suggestions itself, or measure savings from a
suggested prompt that has not been used. Missing metadata is explicitly labeled
as not supplied. Saved metadata is reused only within its matching chat, with its
original capture time. Advice is neither executed nor automatically applied.
There are no external AI calls by the server.

Metadata requires `chatId`. `chatSummary` accepts up to 8,000 characters;
`originalPrompt` and `improvedPrompt` accept up to 20,000 each; `suggestions`
accepts 1-10 strings of up to 2,000 characters each. Supplied values must be
nonempty. The server stores these fields as provided: **redact them before
submission**.

**Advanced client integration:** `generate_optimization_dashboard` still accepts
an optional `chatId` to generate only that chat's new snapshot. Its metadata
fields can override saved context as a new bundle, without filling missing
fields from an older prompt. [The low-level request example](./examples/dashboard-request.json)
is for client implementers; users do not need to pass it to the terminal command.

### CLI helpers

```powershell
lean-tokens-mcp --summary
lean-tokens-mcp --dashboard
lean-tokens-mcp --paths
lean-tokens-mcp --help
lean-tokens-mcp --version
lean-tokens-mcp --config
lean-tokens-mcp --config-vscode
```

From a source checkout, replace `lean-tokens-mcp` with `node ./src/cli.js`,
or use one of these namespaced npm scripts:

```powershell
npm run start:lean-tokens-mcp
npm run dashboard:lean-tokens-mcp
npm run summary:lean-tokens-mcp
```

The suffixed scripts replace `npm start`, `npm run dashboard`, and
`npm run summary` for this package. The installed CLI flags are unchanged.

With no option, the CLI starts the stdio MCP server and waits silently for client
requests. This is expected; use Ctrl+C to stop a manually started server.

## Privacy and local storage

Repository scanning, compaction, and parsing run locally with no telemetry or
external API calls by this server. npm needs network access to install dependencies.
Your MCP client receives tool results and may send them to its model provider;
local processing does not make those results private from the client.

Metrics, report history, and the generated dashboard are stored under your home directory:

- Windows: `%USERPROFILE%\.lean-tokens-mcp\`
- macOS/Linux: `~/.lean-tokens-mcp/`

Use `--paths` to see exact locations. Metrics store timestamps, operation labels,
counts, and optional chat IDs. When chat reporting is used, **`metrics.jsonl`,
`dashboard-history.jsonl`, and the HTML also contain the redacted chat summaries,
prompts, and advice sent by your AI client**. Raw optimization input is not
automatically stored. Reports also contain local file paths. Review files before
sharing; the server does not perform automatic redaction. These files remain
until you remove them, and report history is not capped. Selected source sections
are cached only in server memory unless a client explicitly includes their text
in reporting metadata.

For a fresh start, stop running server/generator processes and run
`lean-tokens-mcp --reset-history`. This permanently deletes the current user's
local metrics, report history for all chats, and generated HTML. Back up these
files first if needed. Totals return to zero; use `--dashboard` to generate a
new report. Reports detect edited/truncated prior metrics and fail
explicitly rather than silently double-counting them. Malformed metric or history
records also produce explicit errors; restore a valid backup before retrying.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| npm returns 404 | The package/version must be published first. Use the source quick start meanwhile. |
| Server cannot start / command not found | Check Node 20+, run `npm ci` in the checkout, and regenerate config with `--config` or `--config-vscode`. Absolute Node paths avoid client PATH differences. |
| No tools appear | Confirm the config destination and top-level key, restart the server, enable tools, and check the client's MCP output/trust prompts. Organization policy may disable MCP. |
| CLI appears to hang | No-argument mode waits for MCP input; use `--help` for interactive usage. |
| Selection returns no sections | Use an existing absolute repository root, specific keywords, and a sufficient `maxTokens`. Check scan limits and excluded files. |
| Only references or unavailable cache IDs | After truncation/restart, select again with `forceFull: true` or a new session ID. |
| Dashboard shows zero calls | The model must actually invoke optimization tools. Installing the server alone records no usage. |
| Chat has zero calls but global totals are nonzero | The AI client must send the same `chatId` on that chat's optimization calls. Old unassigned metrics are not retroactively linked. |
| Report has no chat log or advice | Restart the server and enable chat reporting in your client instructions so the AI attaches `reportContext` during optimization. The terminal automatically loads it once saved; unsent details cannot be recovered. |
| Dashboard generation is locked | Another process is generating the report. Retry after it finishes. After a crash, remove `dashboard.lock` only after confirming no generator is running. |

## Contributing and releases

See [CONTRIBUTING.md](./CONTRIBUTING.md) for local tests, bug reports, pull requests,
and the maintainer release checklist. CI runs tests and package checks; version
tags publish to npm using a configured trusted publisher and create a GitHub
Release. Publishing requires maintainer setup and is not part of installation.

## License

[MIT](./LICENSE).

## Examples

Ready-to-use examples are in [examples/](./examples/):

- [sample-log.txt](./examples/sample-log.txt)
- [compact-context-request.json](./examples/compact-context-request.json)
- [compact-context-response.json](./examples/compact-context-response.json)
- [Optional Copilot instructions](./examples/copilot-instructions.md)
- [Advanced client report request (not needed for terminal usage)](./examples/dashboard-request.json)

## Notes

- Token counts are estimated (`chars / 4`) for trends, not billing-precision.
- Only content explicitly passed through these tools is optimized. Use their
  output instead of the original text; existing conversation content is not
  retroactively removed.
