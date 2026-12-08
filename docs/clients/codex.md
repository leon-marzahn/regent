# OpenAI Codex CLI / App

Point OpenAI Codex CLI (and Codex App) at Elizabeth's Proxy (`regent`) over the OpenAI Responses API (`/v1/responses`).

## Connection

- **Base URL:** `http://localhost:20128/v1` (`model_providers.regent.base_url`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys**. Codex ignores `auth.json` for custom providers, so the key is sent as a static `Authorization: Bearer <key>` header in `config.toml`.
- **Model naming:** `provider/model` (for example `cx/gpt-5-codex` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → OpenAI Codex CLI / App → Connect** (or **Update**) merges the following fields into `~/.codex/config.toml` (also available via **Manual config**) and migrates any `~/.codex/<name>.config.toml` profile files that still reference the legacy `9router` provider key:

```toml
model = "cx/gpt-5-codex"
model_provider = "regent"

[model_providers.regent]
name = "Elizabeth's Proxy"
base_url = "http://localhost:20128/v1"
wire_api = "responses"

[model_providers.regent.http_headers]
Authorization = "Bearer YOUR_REGENT_API_KEY"

[agents]
default_subagent_model = "cx/gpt-5-codex"
```

When a separate subagent model is chosen in the dashboard, `agents.default_subagent_model` is set to that model instead of repeating `model`.

**Disconnect** removes `model`, `model_provider`, `[model_providers.regent]`, and `agents.default_subagent_model` from `~/.codex/config.toml`, and removes `OPENAI_API_KEY` and `auth_mode` from `~/.codex/auth.json`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/responses \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cx/gpt-5-codex","input":"Reply with ok"}'
```

## Known limits

- Custom providers in Codex ignore `~/.codex/auth.json`, so the API key is stored in plaintext inside `~/.codex/config.toml` under `[model_providers.regent.http_headers]`.
- `wire_api` is fixed to `"responses"`; upstream models must work through Regent's Responses API route (`/v1/responses`).
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); if Regent runs remotely or in Docker, use **Manual config** or edit `~/.codex/config.toml` directly.
