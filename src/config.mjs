import fs from 'node:fs/promises';
import path from 'node:path';

const ALLOWED_TARGET_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks4:', 'socks5:']);

/**
 * Validate and normalize a target website URL.
 * @param {string} rawUrl
 * @returns {string}
 */
export function validateTargetUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    throw new Error('Target URL is required.');
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Invalid target URL: "${trimmed}"`);
  }

  if (!ALLOWED_TARGET_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Unsupported URL protocol "${parsed.protocol}". Only http:// and https:// are supported.`
    );
  }
  return parsed.toString();
}

/**
 * Normalize a proxy object into Playwright's proxy configuration shape.
 * Supports `{ server }` as well as GeoNode/free-proxy-list `{ proxy }` or `{ ip, port, protocol }`.
 * @param {{
 *   label?: string,
 *   server?: string,
 *   proxy?: string,
 *   ip?: string,
 *   port?: number|string,
 *   protocol?: string,
 *   username?: string,
 *   password?: string,
 *   ssl?: boolean,
 *   uptime?: number,
 *   average_timeout?: number,
 *   ip_data?: { countryCode?: string, city?: string }
 * }} entry
 * @param {string} fallbackLabel
 */
export function normalizeProxyEntry(entry, fallbackLabel) {
  if (!entry || typeof entry !== 'object') {
    throw new Error(`Proxy entry (${fallbackLabel}) must be an object.`);
  }
  let rawServer = String(entry.server ?? entry.proxy ?? '').trim();
  if (!rawServer && entry.ip && entry.port !== undefined) {
    const proto = String(entry.protocol ?? 'http').trim().toLowerCase();
    rawServer = `${proto}://${String(entry.ip).trim()}:${entry.port}`;
  }
  if (!rawServer) {
    throw new Error(`Proxy entry (${fallbackLabel}) is missing "server" (or "proxy" / "ip"+"port").`);
  }

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawServer)
    ? rawServer
    : `http://${rawServer}`;

  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Invalid proxy server "${rawServer}" in ${fallbackLabel}.`);
  }

  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Unsupported proxy protocol "${parsed.protocol}" in ${fallbackLabel}. Use http, https, socks4, or socks5.`
    );
  }
  if (!parsed.hostname) {
    throw new Error(`Proxy server "${rawServer}" is missing a hostname in ${fallbackLabel}.`);
  }

  const portNum = parsed.port ? Number(parsed.port) : defaultPortForProtocol(parsed.protocol);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new Error(`Invalid proxy port in "${rawServer}" (${fallbackLabel}).`);
  }

  const username =
    entry.username !== undefined && entry.username !== ''
      ? String(entry.username)
      : parsed.username
        ? decodeURIComponent(parsed.username)
        : undefined;
  const password =
    entry.password !== undefined && entry.password !== ''
      ? String(entry.password)
      : parsed.password
        ? decodeURIComponent(parsed.password)
        : undefined;

  const server = `${parsed.protocol}//${parsed.hostname}:${portNum}`;
  const geoLabel = formatGeoLabel(entry.ip_data);
  const label = String(entry.label ?? '').trim() || geoLabel || fallbackLabel;

  return {
    label,
    server,
    ...(username !== undefined ? { username } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(typeof entry.ssl === 'boolean' ? { ssl: entry.ssl } : {}),
    ...(typeof entry.uptime === 'number' ? { uptime: entry.uptime } : {}),
    ...(typeof entry.average_timeout === 'number' ? { averageTimeoutMs: entry.average_timeout } : {}),
  };
}

function formatGeoLabel(ipData) {
  if (!ipData || typeof ipData !== 'object') return '';
  const cc = String(ipData.countryCode ?? '').trim();
  const city = String(ipData.city ?? '').trim();
  if (cc && city) return `${cc}-${city}`;
  return cc || city;
}

function defaultPortForProtocol(protocol) {
  if (protocol === 'https:') return 443;
  if (protocol === 'socks4:' || protocol === 'socks5:') return 1080;
  return 8080;
}

/**
 * Parse one line from a plain-text proxy list.
 * Supported formats:
 *   - http://host:port
 *   - socks5://user:pass@host:port
 *   - host:port
 *   - host:port:user:pass
 *   - Optional inline label after `#`, e.g. `http://1.2.3.4:8080 # US-East`
 * @param {string} line
 * @param {number} lineNumber
 */
export function parseProxyLine(line, lineNumber) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) {
    return null;
  }

  let body = trimmed;
  let inlineLabel = '';
  const hashIdx = trimmed.indexOf(' #');
  if (hashIdx !== -1) {
    body = trimmed.slice(0, hashIdx).trim();
    inlineLabel = trimmed.slice(hashIdx + 2).trim();
  }

  const fallbackLabel = `Proxy-${lineNumber}`;
  if (body.includes('://')) {
    return normalizeProxyEntry(
      { server: body, label: inlineLabel || fallbackLabel },
      `line ${lineNumber}`
    );
  }

  const parts = body.split(':');
  if (parts.length === 2) {
    const [host, port] = parts;
    return normalizeProxyEntry(
      { server: `http://${host}:${port}`, label: inlineLabel || fallbackLabel },
      `line ${lineNumber}`
    );
  }
  if (parts.length === 4) {
    const [host, port, username, password] = parts;
    return normalizeProxyEntry(
      {
        server: `http://${host}:${port}`,
        username,
        password,
        label: inlineLabel || fallbackLabel,
      },
      `line ${lineNumber}`
    );
  }

  throw new Error(
    `Invalid proxy format on line ${lineNumber}: "${body}". Use protocol://host:port, host:port, or host:port:user:pass.`
  );
}

/**
 * Load proxies from a `.json` or `.txt` file.
 * @param {string} filePath
 */
export async function loadProxiesFromFile(filePath) {
  const resolved = path.resolve(filePath);
  const raw = await fs.readFile(resolved, 'utf8');
  const ext = path.extname(resolved).toLowerCase();

  if (ext === '.json') {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed?.proxies;
    if (!Array.isArray(list)) {
      throw new Error(`"${resolved}" must be a JSON array or { "proxies": [...] }.`);
    }
    return list
      .filter((item) => item?.alive !== false)
      .map((item, idx) => normalizeProxyEntry(item, `Proxy-${idx + 1}`));
  }

  const results = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const entry = parseProxyLine(lines[i], i + 1);
    if (entry) results.push(entry);
  }
  return results;
}

/**
 * Resolve default proxy file in baseDir (`proxies.json` first, then `proxies.txt`).
 * @param {string} baseDir
 */
export async function findDefaultProxyFile(baseDir) {
  for (const name of ['proxies.json', 'proxies.txt']) {
    const candidate = path.join(baseDir, name);
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * Filter and sort normalized proxies using optional quality metadata (`ssl`, `uptime`, `averageTimeoutMs`).
 * @param {Array<object>} proxies
 * @param {{ sslOnly?: boolean, minUptime?: number, sortBest?: boolean }} options
 */
export function filterAndSortProxies(proxies, { sslOnly = false, minUptime = 0, sortBest = false } = {}) {
  let out = proxies.filter((p) => {
    if (sslOnly && p.ssl === false) return false;
    if (minUptime > 0 && typeof p.uptime === 'number' && p.uptime < minUptime) return false;
    return true;
  });

  if (sortBest) {
    out = [...out].sort((a, b) => {
      const sslDiff = (b.ssl === true ? 1 : 0) - (a.ssl === true ? 1 : 0);
      if (sslDiff !== 0) return sslDiff;
      const uptimeDiff = (b.uptime ?? -1) - (a.uptime ?? -1);
      if (uptimeDiff !== 0) return uptimeDiff;
      return (a.averageTimeoutMs ?? Infinity) - (b.averageTimeoutMs ?? Infinity);
    });
  }
  return out;
}
