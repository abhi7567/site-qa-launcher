import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  filterAndSortProxies,
  loadProxiesFromFile,
  normalizeProxyEntry,
  parseProxyLine,
  validateTargetUrl,
} from '../src/config.mjs';
import { buildSessionPlan } from '../src/launcher.mjs';
import { parseArgs } from '../src/cli.mjs';

test('validateTargetUrl normalizes and validates schemes', () => {
  assert.equal(validateTargetUrl('example.com'), 'https://example.com/');
  assert.equal(validateTargetUrl('http://localhost:3000/test'), 'http://localhost:3000/test');
  assert.throws(() => validateTargetUrl(''), /required/i);
  assert.throws(() => validateTargetUrl('ftp://example.com'), /Unsupported URL protocol/);
});

test('parseProxyLine parses supported proxy formats', () => {
  assert.equal(parseProxyLine('', 1), null);
  assert.equal(parseProxyLine('# comment', 2), null);

  assert.deepEqual(parseProxyLine('http://10.0.0.1:8080 # US-East', 3), {
    label: 'US-East',
    server: 'http://10.0.0.1:8080',
  });

  assert.deepEqual(parseProxyLine('10.0.0.2:3128:alice:secret', 4), {
    label: 'Proxy-4',
    server: 'http://10.0.0.2:3128',
    username: 'alice',
    password: 'secret',
  });

  assert.deepEqual(parseProxyLine('socks5://127.0.0.1:1080', 5), {
    label: 'Proxy-5',
    server: 'socks5://127.0.0.1:1080',
  });

  assert.throws(() => parseProxyLine('bad:format:here', 6), /Invalid proxy format/);
  assert.throws(() => parseProxyLine('10.0.0.1:99999', 7), /Invalid proxy (port|server)/);
});

test('normalizeProxyEntry rejects unsupported proxy protocols', () => {
  assert.throws(
    () => normalizeProxyEntry({ server: 'ftp://1.2.3.4:21' }, 'Proxy-1'),
    /Unsupported proxy protocol/
  );
});

test('loadProxiesFromFile loads JSON and TXT formats', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-cfg-'));
  try {
    const jsonPath = path.join(dir, 'proxies.json');
    await fs.writeFile(
      jsonPath,
      JSON.stringify({
        proxies: [{ label: 'EU', server: 'http://127.0.0.1:8001', username: 'u', password: 'p' }],
      }),
      'utf8'
    );
    const fromJson = await loadProxiesFromFile(jsonPath);
    assert.deepEqual(fromJson, [
      { label: 'EU', server: 'http://127.0.0.1:8001', username: 'u', password: 'p' },
    ]);

    const txtPath = path.join(dir, 'proxies.txt');
    await fs.writeFile(txtPath, '# header\n127.0.0.1:8002 # Local\n', 'utf8');
    const fromTxt = await loadProxiesFromFile(txtPath);
    assert.deepEqual(fromTxt, [{ label: 'Local', server: 'http://127.0.0.1:8002' }]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('buildSessionPlan handles round-robin and no-proxy sessions', () => {
  const proxies = [
    { label: 'P1', server: 'http://1.1.1.1:80' },
    { label: 'P2', server: 'http://2.2.2.2:80' },
  ];
  const plan = buildSessionPlan({ proxies, count: 3 });
  assert.equal(plan.length, 3);
  assert.equal(plan[0].label, 'P1#1');
  assert.equal(plan[1].label, 'P2#1');
  assert.equal(plan[2].label, 'P1#2');

  const direct = buildSessionPlan({ proxies: [], count: 2, noProxy: true });
  assert.equal(direct.length, 2);
  assert.equal(direct[0].proxy, null);

  assert.throws(() => buildSessionPlan({ proxies: [] }), /No proxies configured/);
});

test('parseArgs parses CLI options cleanly', () => {
  const parsed = parseArgs([
    '--url',
    'https://example.com',
    '--count',
    '4',
    '--concurrency',
    '2',
    '--auto-close',
    '--screenshots',
  ]);
  assert.equal(parsed.url, 'https://example.com');
  assert.equal(parsed.count, 4);
  assert.equal(parsed.concurrency, 2);
  assert.equal(parsed.autoClose, true);
  assert.equal(parsed.screenshots, true);

  assert.throws(() => parseArgs(['--count', '0']), /positive whole number/);
  assert.throws(() => parseArgs(['--min-uptime', '150']), /between 0 and 100/);
  assert.throws(() => parseArgs(['--unknown']), /Unknown/);
});

test('supports GeoNode/free-proxy-list JSON format and quality filtering', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-geonode-'));
  try {
    const filePath = path.join(dir, 'free-proxy-list.json');
    await fs.writeFile(
      filePath,
      JSON.stringify({
        proxies: [
          {
            alive: false,
            proxy: 'http://1.1.1.1:8080',
            ssl: true,
            uptime: 100,
          },
          {
            alive: true,
            proxy: 'http://2.2.2.2:3128',
            ssl: false,
            uptime: 95,
            average_timeout: 200,
            ip_data: { countryCode: 'NL', city: 'Amsterdam' },
          },
          {
            alive: true,
            ip: '3.3.3.3',
            port: 1080,
            protocol: 'socks5',
            ssl: true,
            uptime: 80,
            average_timeout: 500,
            ip_data: { countryCode: 'US', city: 'Chicago' },
          },
          {
            alive: true,
            proxy: 'socks5://4.4.4.4:1080',
            ssl: true,
            uptime: 99,
            average_timeout: 300,
            ip_data: { countryCode: 'FR', city: 'Paris' },
          },
        ],
      }),
      'utf8'
    );

    const loaded = await loadProxiesFromFile(filePath);
    assert.equal(loaded.length, 3);
    assert.equal(loaded[0].label, 'NL-Amsterdam');
    assert.equal(loaded[1].server, 'socks5://3.3.3.3:1080');

    const best = filterAndSortProxies(loaded, { sslOnly: true, minUptime: 85, sortBest: true });
    assert.equal(best.length, 1);
    assert.equal(best[0].label, 'FR-Paris');
    assert.equal(best[0].server, 'socks5://4.4.4.4:1080');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
