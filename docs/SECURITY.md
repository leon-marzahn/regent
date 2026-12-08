# Security

What Elizabeth's Proxy (`regent`) protects today, how each boundary is enforced in the server, and what stays your responsibility.

## Encryption at rest

Provider credentials and server secrets stored in SQLite are encrypted with **AES-256-GCM** using a versioned envelope (`enc:v1:<keyId>:<iv>:<tag>:<ciphertext>`) with a random 12-byte IV per value. Each ciphertext's additional authenticated data (AAD) binds it to its table, column, row ID, and JSON path, so a value copied into another row or field fails authentication.

- **What is encrypted:** every secret-named field (`apiKey`, `*Token`, `*Secret`, `password`, `cookie`, `authorization`, and related keys) across `providerConnections`, `proxyPools`, and `settings`, plus proxy URLs (which may contain `user:pass`), the redeploy webhook URL, the encrypted MITM sudo password, and AWS access key IDs.
- **Key management:** the server loads a 32-byte key from `CREDENTIALS_KEY` (64 hex or 44 base64/base64url characters; weak keys with fewer than 16 distinct bytes are rejected) or, if unset, from `DATA_DIR/credentials.key`. On first start with an unencrypted database, `credentials.key` is generated with mode `0600`. The key is never stored inside SQLite.
- **Fail-closed startup:** if the database already holds encrypted values and the matching key is missing or wrong, the server refuses to start rather than generating a new key or falling back to plaintext.
- **Rotation:** run `vp run rotate-credentials-key`. In key-file mode (when `CREDENTIALS_KEY` is unset), the script appends the current key to `DATA_DIR/credentials.key.previous` and writes a new `DATA_DIR/credentials.key`. In env mode (when `CREDENTIALS_KEY` is set), it writes a new key to `DATA_DIR/credentials.key.new-<ts>` (mode `0600`) for you to set as `CREDENTIALS_KEY` while putting the old key in `CREDENTIALS_KEY_PREVIOUS`. On the next start, all stored credentials are re-encrypted under the new key, and SQLite runs `VACUUM` and `PRAGMA wal_checkpoint(TRUNCATE)` so old plaintext or ciphertext pages are cleared from the database file and WAL; in env mode, delete the `.new-<ts>` file and remove `CREDENTIALS_KEY_PREVIOUS` once that start succeeds (keep the old key only alongside older backups).
- **Back up the key with the database:** without `credentials.key` (or your `CREDENTIALS_KEY`), stored credentials cannot be decrypted.

### What is not encrypted at rest

- Client API keys in the `apiKeys` table (used to authenticate callers on `/v1/*` and `/customer`).
- The JSON database export (`GET /api/settings/database`), which decrypts stored provider and proxy credentials for portability and requires re-entering the dashboard password (or presenting the local CLI token). Server-managed secrets (redeploy webhook URL/token, SMTP password, Resend key) are omitted from exports.
- Pinned pre-encryption restore points left on disk for downgrade recovery.
- Tool configuration files written to your home directory by the **CLI Tools** page.

## SSRF guard

The call sites listed below pass target URLs through a shared three-layer SSRF guard (`assertPublicUrl`, `assertPublicUrlResolved`, and `fetchPublic`):

1. **Literal host and IP check:** blocks `localhost`, `ip6-localhost`, `ip6-loopback`, `.internal`, `.local`, `.localhost` (including trailing-dot forms), private/reserved IPv4 ranges (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`), and private/reserved IPv6 ranges (`::`, `::1`, `fe80::/10`, `fc00::/7`, IPv4-mapped `::ffff:0:0/96`, NAT64 `64:ff9b::/96`, and IPv4-compatible `::a.b.c.d/96`).
2. **DNS resolution check:** resolves hostnames and rejects the URL if any returned A or AAAA record falls in a blocked range, blocking wildcard-DNS and rebinding domains pointed at internal addresses.
3. **Manual redirect validation:** follows redirects manually (up to 5 hops), re-validating every target URL and failing closed on unresolvable hostnames. On cross-origin redirects, only `accept`, `accept-language`, `content-type`, and `user-agent` headers are kept so credentials never leak to another host.

Where SSRF checks apply:

- **Web fetch, web search, and MCP tool discovery:** `/v1/fetch`, search callers, and `/api/cli-tools/cowork-mcp-tools` validate URLs with the three-layer guard.
- **Remote images during translation:** image URL fetching resolves DNS once, rejects any host whose records hit the shared IP blocklist, pins the connection to the resolved public IP, does not follow redirects, enforces a byte cap, and checks image magic bytes.
- **Provider validation:** remote calls to `POST /api/provider-nodes/validate` run under the three-layer guard. A signed-in dashboard session may also test LAN and Tailscale hosts (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` excluding `100.100.100.0/24`, and Tailscale's `fd7a:115c:a1e0::/48`); loopback, link-local, and cloud metadata addresses remain blocked. Local-machine requests may validate self-hosted endpoints such as local Ollama.
- **Email alerts:** SMTP hosts are resolved once, checked against the SSRF guard (set `NOTIFY_SMTP_ALLOW_PRIVATE=true` to allow a local mail relay), and connected to by resolved IP with TLS hostname verification. Resend requests never follow redirects.
- **Redeploy webhook:** requires `https` (plain `http` is accepted only for local/private network addresses), rejects `user:password` in the URL, and never follows redirects.
- **Not SSRF-guarded:** operator-configured provider base URLs (for example custom OpenAI- or Anthropic-compatible endpoints stored on a connection) are called directly during upstream request execution so self-hosted and LAN upstreams work.

## Access control and key isolation

### Dashboard and host boundaries

- **Protected by default:** both "Require login" (`requireLogin`) and "Require API key" (`requireApiKey`) default to `true`. All `/dashboard` and `/api/*` routes are deny-by-default and require a dashboard session cookie (JWT) or the local CLI token. Client API keys never open dashboard or management routes.
- **Login off is local-only:** turning off "Require login" only waives sign-in for a browser on the same machine (loopback TCP peer, loopback `Host` and `Origin`, and no proxy forwarding headers). LAN, Docker-by-host-IP, reverse-proxy, and tunnel callers still require a dashboard session. Do not disable login behind a same-machine reverse proxy that strips or omits forwarding headers.
- **Host allow-list (DNS rebinding):** `/dashboard` and `/api/*` answer only to `localhost`, `127.0.0.1`, `[::1]`, IP literals, `BASE_URL` / `NEXT_PUBLIC_BASE_URL`, active tunnel/Tailscale hosts, and names listed in `ALLOWED_HOSTS`. Other `Host` values receive HTTP `421`.
- **Local-only and always-protected routes:** routes that touch host files, spawn processes, or manage tunnels (`/api/cli-tools/*`, `/api/mcp/*`, `/api/tunnel/enable`, `/api/tunnel/disable`, `/api/tunnel/tailscale-install`, `/api/tunnel/tailscale-enable`, `/api/tunnel/tailscale-disable`, `/api/tunnel/tailscale-check`, `/api/headroom/start`, `/api/headroom/stop`, `/api/headroom/proxy`, `/api/headroom/extras`, `/api/headroom/restart`, `/api/auth/reset-password`, `/api/oauth/*/auto-import`, and `/api/oauth/minimax-code{,-global}/lease`) are restricted to local requests or the local CLI token. Database export/import (`/api/settings/database`), shutdown (`/api/shutdown`, `/api/version/shutdown`), and desktop credential auto-import/lease routes always require a valid JWT or CLI token even when `requireLogin` is off.
- **Tunnel exposure gate:** Cloudflare and Tailscale tunnels refuse to start unless login is enabled, the default dashboard password (`123456`) has been changed, and "Require API key" is enabled.
- **Client IP trust rules:** `custom-server.js` derives the client IP from the TCP socket and strips client-supplied `X-Forwarded-For`. Forwarding headers are trusted only from a loopback proxy or IP/CIDR entries in `TRUSTED_PROXIES`.

### API key isolation

- **Model and combo allow-lists:** a restricted API key can call only the combos and models in its allow-list. Matching runs on resolved combo names and canonical `provider/model` identities before any provider credential lookup, so aliases or alternate spellings cannot bypass the list. `/v1/models` returns only what the key is allowed to call, and OpenRouter routing-override fields (`models`, `route`, `plugins`) are stripped from restricted keys' requests.
- **Hard-stop budgets:** keys (and global spend) configured with a hard stop receive HTTP `429` before any upstream call once their period limit is reached.
- **Customer view (`/customer`, `GET /api/customer/usage`):** disabled by default and configurable to exclude individual keys. Authenticates only via `Authorization: Bearer <key>` (never query parameters) using constant-time comparison across all keys, with per-IP failed-attempt rate limiting. Every query filters `usageHistory` by that matched key's `id:<keyId>` reference (raw API keys are not stored in usage rows), so one key can never read another key's rows. Responses include only the model name the caller requested, their billed charge (`charge`, falling back to `cost` only if the `charge` column is absent from the schema), token counts, and a coarse status (`ok`, `error`, or HTTP status code) — never the provider, account, resolved upstream model, routing trace, upstream URL, or prompt/response bodies.
- **Secret redaction and pinned plugins:** dashboard API responses replace secret-named fields with `has<Key>: true` flags and mask `user:pass` in URLs. Optional `pxpipe-proxy` installs are verified against a pinned version, tarball integrity hash, and extracted file-tree SHA-256 before loading.

## What Regent never sends

- **No telemetry or analytics:** Regent collects and sends no usage metrics, crash reports, or install identifiers to its authors or any analytics service. Per-connection machine IDs and client fingerprint headers (such as the Kiro machine ID sent to AWS) are sent only to the upstream providers you configure.
- **No hosted service:** Regent runs as a single self-hosted instance. Your database, credentials, and usage history stay in `DATA_DIR` (default `~/.regent`).

Outbound network calls Regent makes by default:

- Requests and OAuth token refreshes to the upstream AI providers you configure.
- A release check at most once every 24 hours (polled every 6 hours against a 24-hour cache) against `https://api.github.com/repos/leon-marzahn/regent/releases?per_page=30` (sending only `User-Agent: regent/<version>`) to show update notices. Disable with `REGENT_UPDATE_CHECK=false`.
- A model capability catalog sync every 24 hours from `https://models.dev/api.json`. Disable with `MODEL_CATALOG_SYNC=off`.
- When sending requests with Claude CLI headers, a lookup (cached 6 hours) to `https://registry.npmjs.org/@anthropic-ai/claude-code/latest` for the current CLI version. Disable by pinning `CLAUDE_CLI_VERSION=<x.y.z>`.

Additional outbound calls happen only when you configure or trigger the feature: a redeploy webhook ([`docs/UPDATES.md`](UPDATES.md)), SMTP or Resend budget alert emails, Cloudflare or Tailscale tunnels (and installer downloads), the pinned `pxpipe-proxy` install from `https://registry.npmjs.org/`, proxy-pool tests and deploys, and MCP registry lookups.

## Provider terms and sharing

Many AI providers prohibit sharing or reselling personal or consumer subscription accounts (OAuth-connected plans) in their terms of service.

Regent's key sharing, price plans, budgets, and `/customer` view are built for **API-key access** and for sharing within **your own team** where your provider agreements permit it — never for reselling consumer subscriptions. You are responsible for ensuring the accounts you connect and the keys you issue comply with each upstream provider's terms.

## Hardening checklist

Before exposing Regent beyond `localhost`:

1. Set a strong `INITIAL_PASSWORD` (do not keep `123456`) and random values for `JWT_SECRET`, `API_KEY_SECRET`, and `MACHINE_ID_SALT`.
2. Keep **Require login** and **Require API key** turned on.
3. Back up `DATA_DIR/credentials.key` (or manage `CREDENTIALS_KEY` in your secret store) alongside your database.
4. Set `ALLOWED_HOSTS` for your reverse-proxy or LAN hostname, and `TRUSTED_PROXIES` for any non-loopback proxy in front of Regent.
