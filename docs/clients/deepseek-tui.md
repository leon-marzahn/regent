# DeepSeek TUI

Point DeepSeek TUI at Elizabeth's Proxy (`regent`) via its `openai` provider mode.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`[providers.openai].base_url`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it as `[providers.openai].api_key`.
- **Model naming:** `provider/model` (for example `deepseek/deepseek-chat` or `cc/claude-sonnet-4-6`) or a combo name.

## Configuration

**CLI Tools → DeepSeek TUI → Connect** (or **Update**) merges the following section into `~/.deepseek/config.toml` (Windows: `%USERPROFILE%\.deepseek\config.toml`; also available via **Manual config**) and sets top-level `provider = "openai"`:

```toml
[providers.openai]
base_url = "http://localhost:20128/v1"
api_key = "YOUR_REGENT_API_KEY"
model = "deepseek/deepseek-chat"
```

When configuring manually, also set `provider = "openai"` at the top level of `~/.deepseek/config.toml`.

**Disconnect** removes `provider = "openai"` and the `base_url`, `api_key`, and `model` keys under `[providers.openai]`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"deepseek/deepseek-chat","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- If `~/.deepseek/config.toml` already exists and contains invalid TOML, **Connect** fails with HTTP `409` rather than overwriting the file; fix or remove the broken TOML first.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); use **Manual config** or edit `~/.deepseek/config.toml` directly when Regent runs remotely.
