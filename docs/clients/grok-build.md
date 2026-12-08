# Grok Build

Point xAI's Grok Build CLI at Elizabeth's Proxy (`regent`) via custom TOML model slots.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`[model.regent].base_url`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it in `[model.regent].api_key`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → Grok Build → Connect** (or **Update**) merges `[models]` and `[model.regent]` into `~/.grok/config.toml` (Windows: `%USERPROFILE%\.grok\config.toml`; also available via **Manual config**), remembering your previous default in a comment marker so **Disconnect** can restore it:

```toml
[models]
default = "regent"

[model.regent]
model = "cc/claude-sonnet-4-6"
base_url = "http://localhost:20128/v1"
name = "Elizabeth's Proxy"
description = "Routed via Elizabeth's Proxy gateway"
api_backend = "chat_completions"
api_key = "YOUR_REGENT_API_KEY"
context_window = 200000
```

When subagent overrides (`general-purpose`, `explore`, or `plan`) are configured in the dashboard, **Connect** also adds `[subagents.models]` entries (`<type> = "regent-<type>"`) and matching `[model.regent-<type>]` sections. `context_window` is derived automatically from Regent's model capability table unless explicitly supplied.

Run `grok` (or switch inside a session with `/model regent`, and back with `/model grok-build`).

**Disconnect** removes `[model.regent]` and all `[model.regent-*]` sections and restores the previous default model (or `grok-build`). **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- `api_backend` is set to `"chat_completions"` (`/v1/chat/completions`).
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); use **Manual config** or edit `~/.grok/config.toml` manually when Regent runs on another host.
