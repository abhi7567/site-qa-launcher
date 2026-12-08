import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

/**
 * Build the ordered list of QA sessions to run.
 * @param {{
 *   proxies: Array<{ label: string, server: string, username?: string, password?: string }>,
 *   count?: number,
 *   noProxy?: boolean
 * }} options
 */
export function buildSessionPlan({ proxies, count, noProxy = false }) {
  if (noProxy) {
    const total = count ?? 1;
    return Array.from({ length: total }, (_, idx) => ({
      index: idx + 1,
      label: `Direct-${idx + 1}`,
      proxy: null,
    }));
  }

  if (!Array.isArray(proxies) || proxies.length === 0) {
    throw new Error(
      'No proxies configured. Add proxies to proxies.json / proxies.txt, or pass --no-proxy for direct clean-cookie sessions.'
    );
  }

  const total = count ?? proxies.length;
  return Array.from({ length: total }, (_, idx) => {
    const proxy = proxies[idx % proxies.length];
    const cycle = Math.floor(idx / proxies.length) + 1;
    const label = total > proxies.length ? `${proxy.label}#${cycle}` : proxy.label;
    return {
      index: idx + 1,
      label,
      proxy,
    };
  });
}

function toPlaywrightProxy(proxy) {
  const out = { server: proxy.server };
  if (proxy.username !== undefined) out.username = proxy.username;
  if (proxy.password !== undefined) out.password = proxy.password;
  return out;
}

function getWindowArgs(index, headless) {
  if (headless) return [];
  const offset = (index - 1) % 6;
  const x = 40 + offset * 55;
  const y = 40 + offset * 45;
  return [`--window-position=${x},${y}`, '--window-size=1100,800'];
}

/**
 * Open a single isolated Microsoft Edge session and gather QA diagnostics.
 * Each browser instance starts with a fresh ephemeral profile and empty cookies.
 */
export async function openQaSession({
  targetUrl,
  session,
  channel = 'msedge',
  headless = false,
  timeoutMs = 30000,
  waitUntil = 'domcontentloaded',
  screenshotDir = null,
  keepOpen = true,
  onEvent = () => {},
}) {
  const startedAt = Date.now();
  const consoleErrors = [];
  const pageErrors = [];
  const requestFailures = [];
  let browser = null;

  if (
    session.proxy?.server?.startsWith('socks') &&
    (session.proxy.username || session.proxy.password)
  ) {
    onEvent({
      type: 'warn',
      session,
      message:
        'Chromium/Edge does not natively support SOCKS5 username/password auth. Prefer HTTP/HTTPS proxies with auth or unauthenticated SOCKS5.',
    });
  }

  try {
    browser = await chromium.launch({
      channel,
      headless,
      proxy: session.proxy ? toPlaywrightProxy(session.proxy) : undefined,
      args: getWindowArgs(session.index, headless),
    });

    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(timeoutMs);

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('requestfailed', (req) => {
      requestFailures.push({
        url: req.url(),
        failure: req.failure()?.errorText ?? 'unknown',
      });
    });

    const response = await page.goto(targetUrl, { waitUntil, timeout: timeoutMs });
    const loadTimeMs = Date.now() - startedAt;
    const status = response ? response.status() : null;
    const finalUrl = page.url();
    const title = await page.title().catch(() => '');

    let screenshotPath = null;
    if (screenshotDir) {
      await fs.mkdir(screenshotDir, { recursive: true });
      const safeLabel = session.label.replace(/[^a-zA-Z0-9_-]/g, '_');
      screenshotPath = path.join(screenshotDir, `session-${session.index}-${safeLabel}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: false });
    }

    const result = {
      index: session.index,
      label: session.label,
      proxyServer: session.proxy ? session.proxy.server : 'direct',
      targetUrl,
      finalUrl,
      status,
      title,
      loadTimeMs,
      consoleErrors,
      pageErrors,
      requestFailures,
      screenshotPath,
      error: null,
    };

    onEvent({ type: 'loaded', result });

    if (!keepOpen) {
      await browser.close();
      browser = null;
    }

    return { result, browser };
  } catch (err) {
    const loadTimeMs = Date.now() - startedAt;
    const result = {
      index: session.index,
      label: session.label,
      proxyServer: session.proxy ? session.proxy.server : 'direct',
      targetUrl,
      finalUrl: null,
      status: null,
      title: '',
      loadTimeMs,
      consoleErrors,
      pageErrors,
      requestFailures,
      screenshotPath: null,
      error: err.message,
    };
    onEvent({ type: 'error', result });

    if (browser && !keepOpen) {
      await browser.close().catch(() => {});
      browser = null;
    }
    return { result, browser };
  }
}

/**
 * Run sessions in bounded-concurrency batches.
 */
export async function runQaBatch({
  targetUrl,
  sessions,
  concurrency = 3,
  channel = 'msedge',
  headless = false,
  timeoutMs = 30000,
  waitUntil = 'domcontentloaded',
  screenshotDir = null,
  keepOpen = true,
  onEvent = () => {},
}) {
  const limit = Math.max(1, Math.min(concurrency, sessions.length || 1));
  const results = new Array(sessions.length);
  const openBrowsers = [];
  let cursor = 0;

  async function worker() {
    while (cursor < sessions.length) {
      const idx = cursor;
      cursor += 1;
      const session = sessions[idx];
      const { result, browser } = await openQaSession({
        targetUrl,
        session,
        channel,
        headless,
        timeoutMs,
        waitUntil,
        screenshotDir,
        keepOpen,
        onEvent,
      });
      results[idx] = result;
      if (browser) {
        openBrowsers.push(browser);
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));

  return {
    results,
    async closeAll() {
      await Promise.all(openBrowsers.map((b) => b.close().catch(() => {})));
    },
  };
}
