<div align="center">
  <img src="./public/icons/icon-192.svg" alt="" width="72" height="72"/>

  # Elizabeth's Proxy

  Share your AI subscriptions and keys safely: one OpenAI-compatible endpoint, a key per person with spend caps and usage, and fallback across 40+ providers and accounts.
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/hero-dark.webp">
  <img alt="Providers overview: live providers, healthy accounts and failures at a glance" src="docs/images/readme/hero-light.webp">
</picture>

<a href="docs/images/launch/demo.mp4"><img alt="60-second demo: dashboard, one routed request, a key with a budget, and its usage (open for the video)" src="docs/images/launch/demo.gif" width="720"></a>

**Share access without handing out raw provider keys.** Run one self-hosted gateway and give each teammate or customer their own Regent API key, with spend caps, price plans, model allow-lists, and an isolated usage view — while keeping your upstream credentials encrypted on your machine. For your own tools (Claude Code, Codex, Cursor, Cline, OpenCode, or any OpenAI-compatible client), point everything at `http://localhost:20128/v1` and let Elizabeth's Proxy translate formats and fall back across accounts when one hits a rate limit.

- **Small teams and resellers:** hand each teammate or customer their own key with budgets, markup plans, and a record of what it spent. Customer keys are for API-key access; subscription accounts are for sharing within your own team where provider terms permit ([`docs/SECURITY.md`](docs/SECURITY.md)).
- **Solo power users:** one endpoint for all your AI tools, falling back to another account or provider when one hits a rate limit or an expired token.

Elizabeth's Proxy (`regent` for the command, package, data folder, and Docker image) is a fork of [9Router](https://github.com/decolua/9router) that pulls in upstream updates. Data stays local on your machine; nothing is reachable from outside unless you expose the port or open a tunnel.

## Quick start (5 minutes)

### 1. Start Regent with Docker

```bash
docker run -d --name regent -p 127.0.0.1:20128:20128 \
  -e INITIAL_PASSWORD='pick-a-real-password' \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -v regent-data:/app/data \
  ghcr.io/leon-marzahn/regent:102
```

This binds to localhost only (change `127.0.0.1:20128:20128` to `20128:20128` if you intentionally want LAN access, or use a tunnel from **Endpoint & Key**). Wait a few seconds for startup (`curl http://localhost:20128/api/health` returns `200`).

> [!IMPORTANT]
> Provider credentials are encrypted at rest. On first start the key is generated into the data folder as `credentials.key`. **Back it up together with the database**: without it the stored credentials can't be read. To manage the key yourself, pass `-e CREDENTIALS_KEY="$(openssl rand -base64 32)"` instead.

### 2. Sign in to the dashboard

Open <http://localhost:20128/dashboard>, enter the `INITIAL_PASSWORD` you set above, and click **Login**. You land on **Endpoint**.

### 3. Add one provider

1. Open **Providers** in the sidebar.
2. **Built-in provider:** click **Connect another provider** (or switch the list toggle to **All**), select a provider such as **OpenAI** or **Anthropic**, click **Add API key** (or **Sign in to connect** for an OAuth account), paste your credential, and save.
3. **Custom or local upstream:** click **OpenAI-compatible** (or **Anthropic-compatible**), enter a **Name**, **Base URL** (for example `http://host.docker.internal:11434/v1`), and **API key**, then click **Create endpoint**.

### 4. Create an API key

1. Open **Endpoint & Key** in the sidebar.
2. In the **Keys** section, click **New key**.
3. Enter a name (for example `My laptop`), click **Create key**, and copy the key using its copy button.

### 5. Send your first request

Replace `<your-regent-key>` and `<provider>/<model>` (for example `openai/gpt-4o-mini` or `anthropic/claude-sonnet-4-5`, or `<prefix>/<model>` for a custom endpoint):

```bash
curl http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer <your-regent-key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-4o-mini",
    "messages": [{"role": "user", "content": "Say hello in one sentence."}]
  }'
```

Your request is routed to the connected provider and appears immediately under **Usage** in the dashboard.

### Other ways to run

- **Docker Compose:** set `INITIAL_PASSWORD` and `JWT_SECRET` in `.env` (or your shell) and run `docker compose up -d` using [`docker-compose.yml`](docker-compose.yml). Full Docker guide: [`DOCKER.md`](DOCKER.md).
- **From source:** needs Node (version in `.node-version`) to run and [Bun](https://bun.sh) 1.3+ to install.

```bash
cp .env.example .env          # set INITIAL_PASSWORD, JWT_SECRET and DATA_DIR
bun install
bun run build
PORT=20128 bun run start      # dashboard: http://localhost:20128/dashboard
```

For development: `PORT=20128 NEXT_PUBLIC_BASE_URL=http://localhost:20128 bun run dev`.

Images are multi-arch (amd64, arm64). Tags follow [epoch semver](https://antfu.me/posts/epoch-semver):

| Tag | Tracks |
| --- | --- |
| `102.0.1` | exactly that release |
| `102.0` | newest patch of 102.0 |
| `102` | newest release in major 102, no breaking changes (recommended) |
| `latest` | newest stable release, including new majors |

Older majors keep getting fixes for a while: backports are released from `support/v<major>` branches and move that major's tags, never `latest`. More in [`docs/UPDATES.md`](docs/UPDATES.md).

### Configuration

The full list, with comments, is in [`.env.example`](.env.example). The ones that matter for a deployment you keep:

| Variable | What it does |
| --- | --- |
| `INITIAL_PASSWORD` | Dashboard password on first start. The default is `123456`: change it. |
| `JWT_SECRET` | Signs the session cookie. Set a long random value. |
| `DATA_DIR` | Where the database lives (default `~/.regent`, `/app/data` in Docker). |
| `CREDENTIALS_KEY` | Encryption key for stored credentials. Unset: `DATA_DIR/credentials.key` is generated and used. |
| `CREDENTIALS_KEY_PREVIOUS` | Old keys during a rotation (`vp run rotate-credentials-key`). |
| `API_KEY_SECRET` | HMAC secret for API key checksums. Unset: `DATA_DIR/api-key-secret` is generated and used. |
| `MACHINE_ID_SALT` | Server-side salt with a placeholder default. Set your own. |
| `TRUSTED_PROXIES` | Reverse proxies besides loopback whose `X-Forwarded-For` is believed. |
| `REGENT_UPDATE_CHECK` | `false` turns off the daily release check. |

The `regent` CLI launcher (tray icon, auto-start) lives in [`cli/`](cli/) and isn't on npm yet.

## Connect your tools

Open **CLI Tools** in the dashboard, pick a tool, choose an endpoint, API key and models, and click **Apply**. It writes the tool's own config file and keeps a backup, so **Reset** puts it back. Tools it can't write to get a paste-ready **Manual Config**.

Step-by-step setup guides for each supported client tool are in [`docs/clients/`](docs/clients/README.md).

<img alt="CLI Tools: Claude Code connect panel" src="docs/images/readme/cli-tools.webp" width="720">

Anything else: use base URL `http://localhost:20128/v1` and a key from **Endpoint**. Models are addressed as `provider/model` (for example `anthropic/claude-sonnet-4-5`) or by a combo name.

## What it does

### Keys, pricing and budgets

- **Per-person API keys and allow-lists.** Issue a separate key per teammate, customer, or tool, pause or revoke it anytime, and optionally restrict it to specific models or combos.
- **Price plans per key.** Charge each key by a plan: a markup over upstream cost, an optional minimum per request, and custom per-model rates. Usage records both what you pay (cost) and what the key is charged.
- **Budgets and hard stops.** Per key (on what it's charged) and global (on what you pay), per day or month: spend, token and request limits, warnings at chosen percentages, and an optional hard stop that refuses requests once a limit is reached. Alerts go out by email over SMTP or Resend, to you and optionally to the key's holder.

  <img alt="API key card with its price plan and budget meter" src="docs/images/readme/key-billing.webp" width="320">

- **Isolated customer view.** At `/customer`, a key holder enters their key to see their own spend, budget, daily chart and recent requests. It shows the model name they asked for, never the provider, account, your cost, or another key's data. Off unless you turn it on in **Settings**, and can be blocked per key.

  <img alt="Customer view of one key's spend and budget" src="docs/images/readme/customer-view.webp" width="720">

### Routing and fallback

- **Multi-account fallback.** Several accounts per provider rotate; one that hits a limit cools down per model and the next takes over. A conversation sticks to the same account while it can, so the provider's prompt cache keeps getting hits.
- **Combos.** Name a list of models and send that name as the model. Steps run in order, take turns, run per chat, or are all asked at once. After a fallback a combo can stay on the step that worked or go back up. Resting steps are skipped without a request.

  <img alt="Combo with four steps and its routing options" src="docs/images/readme/combos.webp" width="720">

- **Format translation.** Clients speak OpenAI Chat, OpenAI Responses, Anthropic Messages or Gemini; the proxy translates to whatever the upstream speaks (including Kiro, Cursor, Vertex, Ollama and others), streaming included.
- **OAuth and API keys.** Sign in with subscription accounts via OAuth or paste API keys; tokens refresh on their own. Free, no-auth providers work out of the box.
- **Media providers.** Speech, transcription, embeddings, image, video and music generation, web search and fetch, each with its own providers and combos.
- **Request pipelines.** Steps that clean requests before they reach a provider: strip tags or sections, redact keys and tokens, custom regex. Attach one to an API key or combo, or pick it per request with the `X-Regent-Pipeline` header.

  <img alt="Request pipeline with its steps and a live preview" src="docs/images/readme/request-pipelines.webp" width="720">

- **Token saver.** Compresses tool output (command logs, file listings, diffs) before the model sees it. If anything goes wrong it leaves the request untouched.
- **TLS fingerprint impersonation (opt-in).** Per connection, upstream calls can present a Chrome, Edge, Firefox, Safari or OkHttp TLS/HTTP2 fingerprint (via the optional `wreq-js` package).

### Observability

- **Live traffic and usage.** Every request as it happens: model, provider, tokens in/out, cache hits, cost, latency, errors. Totals and trends by day, week or month.

  <img alt="Usage page with live traffic and totals" src="docs/images/readme/usage.webp" width="720">

- **Request inspector.** Click a request to see its route: which combo step and account were tried, why each one failed, and which one answered.

  <img alt="Request inspector showing two fallbacks before a successful attempt" src="docs/images/readme/request-inspector.webp" width="720">

- **Quota.** Remaining limits per subscription account (Claude Code, Codex, GitHub Copilot, Groq and others that report them): session and weekly windows, a timeline of upcoming resets, and capacity left across all accounts of a provider.

  <img alt="Quota page with per-account limits and a reset timeline" src="docs/images/readme/quota.webp" width="720">

- **Playground.** Chat with a connected model from the dashboard to try it out.

### Reaching it

- **Endpoint.** API keys for your clients, a "every request needs a key" switch, and optional Cloudflare or Tailscale tunnels. Tunnels stay locked until login, a changed password and API keys are all on.

  <img alt="Endpoint page with access checks and API keys" src="docs/images/readme/endpoint.webp" width="720">

- **Update notices.** About once a day the dashboard checks GitHub for a newer release and shows a quiet notice. Only the version list is fetched. Optionally it calls a redeploy webhook (Coolify, Portainer, Dokploy…) when a new version lands; set it up in **Settings → Updates**. Details: [`docs/UPDATES.md`](docs/UPDATES.md).

## Security

- **Local by default.** Data stays on your machine in `~/.regent` (`%APPDATA%\regent` on Windows), or `DATA_DIR`. Nothing is reachable from the internet unless you start a tunnel or expose the port yourself.
- **Login and keys on by default.** The dashboard requires login and the API requires a key out of the box. Routes that write tool configs, start tunnels or install software are limited to the local machine (or the local CLI's token).
- **Login off means this machine only.** With "Require login" off, only a browser on the same machine (loopback peer, loopback Origin, no proxy or tunnel in between) skips login; everyone else, including LAN, Docker-by-host-IP, reverse-proxy, tunnel and Tailscale users, still needs to sign in. Login is waived only when the Host is `localhost`, `127.0.0.1` or `[::1]` and no forwarding header (`X-Forwarded-*`, `X-Real-IP`, `Forwarded`, `Via`, `CF-Connecting-IP`) is present. **Don't turn login off behind a reverse proxy on the same machine that adds none of these** (nginx's bare `proxy_pass` sends `Host: 127.0.0.1` and no forwarding headers): its traffic looks local.
- **Host allow-list.** The dashboard and `/api` answer only to `localhost`, `127.0.0.1`, `[::1]`, IP addresses, the `BASE_URL` / `NEXT_PUBLIC_BASE_URL` host, the active tunnel and Tailscale hosts, and names in `ALLOWED_HOSTS`; any other Host gets 421, which blocks DNS rebinding. Behind a reverse proxy or under a LAN name, add that name to `ALLOWED_HOSTS`. `/v1` with an API key works under any Host.
- **Change the defaults.** Set `INITIAL_PASSWORD`, a long random `JWT_SECRET`, and your own `API_KEY_SECRET` and `MACHINE_ID_SALT`.
- **Credentials encrypted at rest.** Provider API keys and OAuth tokens, proxy passwords and notification and SSO secrets are stored with AES-256-GCM. The key is `CREDENTIALS_KEY` or `DATA_DIR/credentials.key`; without it the server refuses to start rather than fall back to plaintext. Rotate it with `vp run rotate-credentials-key`. Not encrypted: client API keys, the password-protected DB export, and the config files the CLI Tools page writes.
- **Secrets stay out of responses and logs.** Stored secrets are never sent back by the API (it reports only that one is set) and are left out of backups. Keys, tokens and cookies are redacted in request logs and debug output.
- **Forwarded headers.** `X-Forwarded-For` is trusted only from a loopback proxy, or from the hosts listed in `TRUSTED_PROXIES`.
- **Pinned PXPIPE.** The optional PXPIPE install is pinned to one version and hash; a copy that doesn't match is not loaded.

Full details (encryption at rest, SSRF guard, key isolation, outbound traffic and provider terms) are in [`docs/SECURITY.md`](docs/SECURITY.md).

## Docs

- [`docs/clients/`](docs/clients/README.md): per-tool setup guides (Claude Code, Codex, Cursor, Cline, OpenCode and more).
- [`docs/SHARING.md`](docs/SHARING.md): share your Regent with a teammate, step by step.
- [`docs/COMPARISON.md`](docs/COMPARISON.md): how it compares with 9Router, LiteLLM and OpenRouter.
- [`docs/SECURITY.md`](docs/SECURITY.md): encryption at rest, SSRF guard, key isolation, outbound traffic and provider terms.
- [`DOCKER.md`](DOCKER.md): Docker and Docker Compose setup, volumes, and image publishing.
- [`docs/ROADMAP.md`](docs/ROADMAP.md): current priorities.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): request lifecycle, fallback, OAuth and token refresh, data model.
- [`docs/DESIGN.md`](docs/DESIGN.md): the dashboard's design system.
- [`docs/UPDATES.md`](docs/UPDATES.md): update notices, image tags, the redeploy webhook.
- [`CHANGELOG.md`](CHANGELOG.md): what changed in each release.
- [`CLAUDE.md`](CLAUDE.md): commands, tests and conventions for contributors. README screenshots are retaken from demo data with `bun run readme:shots`.

## Credits

Elizabeth's Proxy is a fork of [9Router](https://github.com/decolua/9router) by decolua and contributors and pulls in upstream updates. Installs from before the rename are moved over from `~/.9router` on first start. It builds on [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) and [Ponytail](https://github.com/DietrichGebert/ponytail).

## License

MIT. See [LICENSE](LICENSE).
