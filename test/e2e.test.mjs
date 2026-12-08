import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runQaBatch } from '../src/launcher.mjs';

function startTargetServer() {
  let hitCount = 0;
  const receivedCookies = [];

  const server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    hitCount += 1;
    receivedCookies.push({ url: req.url, cookie: req.headers.cookie ?? null });
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Set-Cookie': `qa_session=visit_${hitCount}; Path=/`,
    });
    res.end(`<html><head><title>QA Page #${hitCount}</title></head><body>Visit ${hitCount}</body></html>`);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        receivedCookies,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function startHttpProxyServer({ expectedAuth = null } = {}) {
  const proxiedUrls = [];

  const server = http.createServer((req, res) => {
    if (expectedAuth) {
      const expectedHeader = `Basic ${Buffer.from(expectedAuth).toString('base64')}`;
      if (req.headers['proxy-authorization'] !== expectedHeader) {
        res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="QA Proxy"' });
        res.end('Proxy auth required');
        return;
      }
    }

    proxiedUrls.push(req.url);
    const targetUrl = new URL(req.url);
    const proxyReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port,
        path: targetUrl.pathname + targetUrl.search,
        method: req.method,
        headers: { ...req.headers },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(res, { end: true });
      }
    );
    proxyReq.on('error', (err) => {
      res.writeHead(502);
      res.end(err.message);
    });
    req.pipe(proxyReq, { end: true });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        proxiedUrls,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('Edge QA sessions isolate cookies and route through configured proxies (including auth)', async () => {
  const target = await startTargetServer();
  const proxyNoAuth = await startHttpProxyServer();
  const proxyWithAuth = await startHttpProxyServer({ expectedAuth: 'devuser:devpass' });
  const screenshotDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-shots-'));

  try {
    // Use a non-loopback hostname? Wait: test with localtest.me vs 127.0.0.1 to verify Chromium proxy behavior!
    // We check directly whether Chromium routes 127.0.0.1 or needs <-loopback> if proxying local test target.
    const targetUrl = `http://127.0.0.1:${target.port}/check`;
    const sessions = [
      { index: 1, label: 'Proxy-Open', proxy: { server: `http://127.0.0.1:${proxyNoAuth.port}` } },
      {
        index: 2,
        label: 'Proxy-Auth',
        proxy: {
          server: `http://127.0.0.1:${proxyWithAuth.port}`,
          username: 'devuser',
          password: 'devpass',
        },
      },
    ];

    const batch = await runQaBatch({
      targetUrl,
      sessions,
      concurrency: 2,
      headless: true,
      keepOpen: false,
      screenshotDir,
    });

    assert.equal(batch.results.length, 2);
    for (const r of batch.results) {
      assert.equal(r.error, null, `Unexpected error in ${r.label}: ${r.error}`);
      assert.equal(r.status, 200);
      assert.ok(r.screenshotPath);
    }

    // Both isolated browser sessions should start with zero cookies from prior visits
    assert.deepEqual(target.receivedCookies, [
      { url: '/check', cookie: null },
      { url: '/check', cookie: null },
    ]);

    // Verify each session routed /check through its assigned proxy (including auth)
    assert.equal(
      proxyNoAuth.proxiedUrls.filter((u) => u === targetUrl).length,
      1,
      'Proxy 1 should handle session 1 /check'
    );
    assert.equal(
      proxyWithAuth.proxiedUrls.filter((u) => u === targetUrl).length,
      1,
      'Proxy 2 should handle session 2 /check with auth'
    );
  } finally {
    await fs.rm(screenshotDir, { recursive: true, force: true });
    await Promise.all([target.close(), proxyNoAuth.close(), proxyWithAuth.close()]);
  }
});
