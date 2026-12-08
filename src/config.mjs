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
 * @param {{ label?: string, server: string, username?: string, password?: string }} entry
 * @param {string} fallbackLabel
 */
export function normalizeProxyEntry(entry, fallbackLabel) {
  if (!entry || typeof entry !== 'object') {
    throw new Error(`Proxy entry (${fallbackLabel}) must be an object.`);
  }
  const rawServer = String(entry.server ?? '').trim();
  if (!rawServer) {
    throw new Error(`Proxy entry (${fallbackLabel}) is missing "server".`);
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
  const label = String(entry.label ?? '').trim() || fallbackLabel;

  return {
    label,
    server,
    ...(username !== undefined ? { username } : {}),
    ...(password !== undefined ? { password } : {}),
  };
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
    return list.map((item, idx) => normalizeProxyEntry(item, `Proxy-${idx + 1}`));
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
