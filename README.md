# Site QA Launcher

A lightweight Node.js & Playwright developer QA tool to open any website across **isolated Microsoft Edge browser windows**, each starting with a **clean cookie jar / ephemeral profile** and its own **configured proxy endpoint**.

Built for developers and QA engineers who need to verify geo-localization, CDN routing, cookie consent banners, A/B variations, and clean first-visit rendering without manual profile switching.

---

## Key Features

- **100% Isolated Browser Sessions**: Every window runs in a fresh ephemeral Edge profile — zero shared cookies, `localStorage`, cache, or service workers between sessions.
- **Per-Window Proxy Routing**: Supports `http://`, `https://`, `socks4://`, and `socks5://` proxies from `proxies.json` or `proxies.txt`, including HTTP/HTTPS `username`/`password` authentication.
- **Visible Inspection or Automated QA Reports**:
  - Default mode keeps all cascaded Edge windows open until you press `Enter` (or `Ctrl+C`).
  - Optional `--auto-close`, `--screenshots`, and `--report` flags export PNG viewport screenshots and a `qa-report.json` summary (`status`, `finalUrl`, `title`, `loadTimeMs`, `consoleErrors`, `pageErrors`, `requestFailures`).
- **Safe by Default**: `proxies.txt`, `proxies.json`, and `reports/` are gitignored so proxy credentials and local test artifacts are never committed accidentally.

---

## Prerequisites

- **Windows** with **Microsoft Edge** installed (or Playwright-supported Edge channel)
- **Node.js 18+** (tested on Node.js v22)

---

## Quick Start

### 1. Clone & Install

```powershell
git clone https://github.com/abhi7567/site-qa-launcher.git
cd site-qa-launcher
npm install
```

> **Windows PowerShell note:** If PowerShell blocks `npm` due to execution policy (`npm.ps1 cannot be loaded`), run `npm.cmd install` and `npm.cmd test` instead.

### 2. Configure Your Proxies

Copy either template file and add your own proxy endpoints:

**Option A — Plain Text (`proxies.txt`)**
```powershell
copy proxies.example.txt proxies.txt
```
Example `proxies.txt`:
```text
http://1.2.3.4:8080 # US-East
http://user:pass@5.6.7.8:3128 # UK-Staging
127.0.0.1:8888:myuser:mypass # Local-Proxy
socks5://127.0.0.1:1080 # Local-SOCKS5
```

**Option B — JSON (`proxies.json`)**
```powershell
copy proxies.example.json proxies.json
```
Example `proxies.json`:
```json
{
  "proxies": [
    {
      "label": "US-Test",
      "server": "http://127.0.0.1:8001",
      "username": "optional_user",
      "password": "optional_password"
    },
    {
      "label": "EU-Test",
      "server": "socks5://127.0.0.1:1080"
    }
  ]
}
```

Also supports **GeoNode / free-proxy-list JSON exports** (`proxy` or `ip`+`port`+`protocol`, `ip_data` geo labels, `alive`, `ssl`, `uptime`):
```powershell
node src/cli.mjs --url https://your-site.example --proxies free-proxy-list.json --ssl-only --min-uptime 80 --sort-best --count 5
```

> **Important Chromium Limitation:** Microsoft Edge / Chromium supports `username` and `password` authentication for **HTTP/HTTPS** proxies, but **SOCKS5** in Chromium only supports unauthenticated endpoints (`socks5://host:port`).

### 3. Run the Launcher

**Interactive Mode (Windows double-click or CLI):**
- Double-click `start.bat`, or run `node src/cli.mjs`.
- Enter the target URL and how many isolated Edge windows to open.
- Press `Enter` in the terminal when finished to close all opened Edge windows cleanly.

**CLI Examples:**

Open one isolated Edge window per configured proxy:
```powershell
node src/cli.mjs --url https://your-site.example
```

Open 10 isolated sessions (cycles round-robin over your proxy list, or opens 10 separate sessions through a rotating proxy gateway):
```powershell
node src/cli.mjs --url https://your-site.example --count 10 --concurrency 3
```

Run headless QA checks, capture screenshots, and save `qa-report.json`:
```powershell
node src/cli.mjs --url https://your-site.example --count 5 --headless --screenshots --report
```

Test clean first-visit cookies locally without any proxy:
```powershell
node src/cli.mjs --url http://localhost:3000 --no-proxy --count 3
```

---

## CLI Options

| Flag | Description | Default |
|---|---|---|
| `--url <url>` | Target website URL (`http://` or `https://`) | Interactive prompt |
| `--proxies <path>` | Custom path to `.json` or `.txt` proxy file | Auto-detects `proxies.json` / `proxies.txt` |
| `--count <n>` | Number of isolated sessions to open | Number of proxies (`1` with `--no-proxy`) |
| `--concurrency <n>` | Simultaneous browser launches | `3` |
| `--timeout <ms>` | Navigation timeout per session in ms | `30000` |
| `--ssl-only` | Exclude proxies explicitly marked `ssl: false` in JSON lists | `false` |
| `--min-uptime <0-100>` | Minimum uptime percentage when JSON includes `uptime` | `0` |
| `--sort-best` | Sort proxies by SSL support, highest uptime, and lowest latency | `false` |
| `--no-proxy` | Run isolated clean-cookie sessions without proxies | `false` |
| `--auto-close` | Close each window right after page load | `false` |
| `--headless` | Run Edge headless (implies `--auto-close`) | `false` |
| `--screenshots` | Save viewport PNGs into `reports/run-<timestamp>/` | `false` |
| `--report` | Save `qa-report.json` into `reports/run-<timestamp>/` | `false` |
| `-h`, `--help` | Show CLI help | — |

---

## Project Structure

```text
site-qa-launcher/
├── src/
│   ├── cli.mjs               # CLI flag parser & interactive runner
│   ├── config.mjs            # URL validation & JSON/TXT proxy loader
│   └── launcher.mjs          # Isolated Edge session & QA batch runner
├── test/
│   ├── config.test.mjs       # Unit tests for config, proxy parsing & CLI args
│   └── e2e.test.mjs          # End-to-end Edge test with cookie & proxy auth checks
├── proxies.example.json      # JSON proxy configuration template
├── proxies.example.txt       # Plain-text proxy list template
├── start.bat                 # Windows double-click launcher
├── package.json
├── .gitignore
└── LICENSE
```

---

## Running Tests

```powershell
npm.cmd test
```

The test suite includes unit tests and a real Microsoft Edge end-to-end test using a local HTTP target server and local HTTP proxies (both unauthenticated and Basic-authenticated) to verify cookie isolation and proxy routing.

---

## License

[MIT](LICENSE)
