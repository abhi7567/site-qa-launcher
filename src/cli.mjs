import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  filterAndSortProxies,
  findDefaultProxyFile,
  loadProxiesFromFile,
  validateTargetUrl,
} from './config.mjs';
import { buildSessionPlan, runQaBatch } from './launcher.mjs';

export function parseArgs(argv) {
  const args = {
    url: '',
    proxiesPath: '',
    count: undefined,
    concurrency: 3,
    timeoutMs: 30000,
    minUptime: 0,
    sslOnly: false,
    sortBest: false,
    noProxy: false,
    autoClose: false,
    headless: false,
    screenshots: false,
    report: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--no-proxy') {
      args.noProxy = true;
    } else if (token === '--ssl-only') {
      args.sslOnly = true;
    } else if (token === '--sort-best') {
      args.sortBest = true;
    } else if (token === '--auto-close') {
      args.autoClose = true;
    } else if (token === '--headless') {
      args.headless = true;
      args.autoClose = true;
    } else if (token === '--screenshots') {
      args.screenshots = true;
    } else if (token === '--report') {
      args.report = true;
    } else if (token === '--url' && argv[i + 1]) {
      args.url = argv[++i];
    } else if (token === '--proxies' && argv[i + 1]) {
      args.proxiesPath = argv[++i];
    } else if (token === '--count' && argv[i + 1]) {
      args.count = parsePositiveInt(argv[++i], '--count');
    } else if (token === '--concurrency' && argv[i + 1]) {
      args.concurrency = parsePositiveInt(argv[++i], '--concurrency');
    } else if (token === '--timeout' && argv[i + 1]) {
      args.timeoutMs = parsePositiveInt(argv[++i], '--timeout');
    } else if (token === '--min-uptime' && argv[i + 1]) {
      args.minUptime = parseUptimePercent(argv[++i]);
    } else if (!token.startsWith('-') && !args.url) {
      args.url = token;
    } else {
      throw new Error(`Unknown or incomplete flag: ${token}`);
    }
  }
  return args;
}

function parsePositiveInt(raw, flagName) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1) {
    throw new Error(`${flagName} must be a positive whole number (got "${raw}").`);
  }
  return num;
}

function parseUptimePercent(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new Error(`--min-uptime must be between 0 and 100 (got "${raw}").`);
  }
  return num;
}

function printHelp() {
  console.log(`
Site QA Launcher — Isolated Microsoft Edge Multi-Proxy Tester

Usage:
  node src/cli.mjs --url https://example.com [options]

Options:
  --url <url>           Target website URL (if omitted, prompts interactively)
  --proxies <path>      Path to proxies.json or proxies.txt
  --count <n>           Number of isolated sessions to open (default: proxy count)
  --concurrency <n>     Simultaneous browser launches (default: 3)
  --timeout <ms>        Navigation timeout per session in ms (default: 30000)
  --ssl-only            Exclude proxies explicitly marked ssl=false in JSON lists
  --min-uptime <0-100>  Minimum uptime percentage when JSON includes uptime
  --sort-best           Sort proxies by SSL support, uptime, and lowest latency
  --no-proxy            Run isolated clean-cookie sessions without proxies
  --auto-close          Close windows after page load instead of keeping open
  --headless            Run headless (implies --auto-close)
  --screenshots         Save viewport PNG screenshots into reports/
  --report              Save JSON QA summary into reports/
  -h, --help            Show this help message
`);
}

function formatResultLine(r) {
  if (r.error) {
    return `[#${r.index} ${r.label}] FAILED (${r.proxyServer}) -> ${r.error}`;
  }
  const errCount = r.consoleErrors.length + r.pageErrors.length;
  return `[#${r.index} ${r.label}] HTTP ${r.status ?? '?'} | ${r.loadTimeMs}ms | consoleErr=${errCount} | ${r.proxyServer} | "${r.title}"`;
}

async function promptMissingInputs(args, defaultProxyCount) {
  if (args.url) return;
  const rl = readline.createInterface({ input, output });
  try {
    args.url = await rl.question('Target Website URL (e.g. https://example.com): ');
    if (args.count === undefined) {
      const suggestion = args.noProxy ? 1 : defaultProxyCount;
      const ans = await rl.question(
        `How many isolated Edge windows to open? (Enter for ${suggestion}): `
      );
      if (ans.trim()) {
        args.count = parsePositiveInt(ans.trim(), 'count');
      }
    }
  } finally {
    rl.close();
  }
}

async function waitForEnter(message) {
  const rl = readline.createInterface({ input, output });
  try {
    await rl.question(message);
  } finally {
    rl.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const cwd = process.cwd();
  let proxies = [];
  if (!args.noProxy) {
    const proxyFile = args.proxiesPath || (await findDefaultProxyFile(cwd));
    if (!proxyFile) {
      throw new Error(
        'No proxies.json or proxies.txt found. Copy proxies.example.txt to proxies.txt (or proxies.example.json to proxies.json), or run with --no-proxy.'
      );
    }
    proxies = await loadProxiesFromFile(proxyFile);
    const loadedCount = proxies.length;
    proxies = filterAndSortProxies(proxies, {
      sslOnly: args.sslOnly,
      minUptime: args.minUptime,
      sortBest: args.sortBest,
    });
    if (proxies.length === 0) {
      throw new Error(
        loadedCount === 0
          ? `"${proxyFile}" contains 0 active proxies. Add at least one proxy line, or run with --no-proxy.`
          : `All ${loadedCount} proxies in "${proxyFile}" were filtered out by --ssl-only / --min-uptime.`
      );
    }
    console.log(`Loaded ${proxies.length} proxy endpoint(s) from ${proxyFile}`);
  }

  await promptMissingInputs(args, proxies.length);
  const targetUrl = validateTargetUrl(args.url);
  const sessions = buildSessionPlan({
    proxies,
    count: args.count,
    noProxy: args.noProxy,
  });

  const runStamp = new Date().toISOString().replace(/[:.]/g, '-');
  const runDir = path.join(cwd, 'reports', `run-${runStamp}`);
  const screenshotDir = args.screenshots ? runDir : null;
  const keepOpen = !args.autoClose;

  console.log(
    `\nOpening ${sessions.length} isolated Edge session(s) for ${targetUrl} (concurrency=${args.concurrency})...\n`
  );

  let activeBatch = null;
  const sigintHandler = async () => {
    console.log('\nClosing all open Edge sessions...');
    if (activeBatch) await activeBatch.closeAll();
    process.exit(0);
  };
  process.on('SIGINT', sigintHandler);

  activeBatch = await runQaBatch({
    targetUrl,
    sessions,
    concurrency: args.concurrency,
    headless: args.headless,
    timeoutMs: args.timeoutMs,
    screenshotDir,
    keepOpen,
    onEvent(ev) {
      if (ev.type === 'warn') {
        console.warn(`[#${ev.session.index} ${ev.session.label}] WARN: ${ev.message}`);
      } else if (ev.type === 'loaded' || ev.type === 'error') {
        console.log(formatResultLine(ev.result));
      }
    },
  });

  if (args.report || args.screenshots) {
    await fs.mkdir(runDir, { recursive: true });
    const reportPath = path.join(runDir, 'qa-report.json');
    await fs.writeFile(
      reportPath,
      JSON.stringify({ targetUrl, createdAt: new Date().toISOString(), results: activeBatch.results }, null, 2),
      'utf8'
    );
    console.log(`\nSaved QA report: ${reportPath}`);
  }

  if (keepOpen) {
    await waitForEnter('\nAll Edge windows are open. Press Enter to close them... ');
    await activeBatch.closeAll();
  }
  process.off('SIGINT', sigintHandler);
}

const isEntryPoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntryPoint) {
  main().catch((err) => {
    console.error(`\nError: ${err.message}`);
    process.exit(1);
  });
}
