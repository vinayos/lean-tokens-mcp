#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { generateDashboard, resetHistory } from './dashboard.js';
import { metricPaths, readMetrics, summarizeMetrics } from './metrics.js';
import { runServer, serverInfo } from './server.js';

const usage = `Usage: lean-tokens-mcp [option]

With no options, starts the MCP server over standard input/output.

  --help       Show this help
  --version    Show the installed version
  --config     Print native Copilot MCP config (.mcp.json)
  --config-vscode  Print editor-managed VS Code config (.vscode/mcp.json)
  --summary    Print estimated token savings
  --dashboard  Generate cumulative and per-chat reports using saved chat details
  --reset-history  Permanently delete local metrics, report history, and generated HTML
  --paths      Print the local metrics and dashboard paths`;

const printJson = value => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
const [option, ...extra] = process.argv.slice(2);

if (extra.length) {
  process.stderr.write('Expected at most one option. Run lean-tokens-mcp --help.\n');
  process.exitCode = 1;
} else {
  switch (option) {
    case undefined:
      runServer();
      break;
    case '--help':
    case '-h':
      process.stdout.write(`${usage}\n`);
      break;
    case '--version':
    case '-v':
      process.stdout.write(`${serverInfo.version}\n`);
      break;
    case '--config':
    case '--config-vscode':
      printJson({
        [option === '--config' ? 'mcpServers' : 'servers']: {
          'lean-tokens-mcp': {
            type: 'stdio',
            command: process.execPath,
            args: [fileURLToPath(import.meta.url)]
          }
        }
      });
      break;
    case '--dashboard':
      printJson(generateDashboard());
      break;
    case '--summary':
      printJson(summarizeMetrics(readMetrics()));
      break;
    case '--reset-history':
      resetHistory();
      process.stdout.write('Cleared local metrics, dashboard history, and generated HTML.\n');
      break;
    case '--paths':
      printJson(metricPaths);
      break;
    default:
      process.stderr.write(`Unknown option: ${option}. Run lean-tokens-mcp --help.\n`);
      process.exitCode = 1;
  }
}
