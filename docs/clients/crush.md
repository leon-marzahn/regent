# Crush

Point Charm's Crush terminal coding agent at Elizabeth's Proxy (`regent`) as an `openai-compat` provider.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`providers.regent.base_url`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it as `providers.regent.api_key`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → Crush → Connect** (or **Update**) merges `providers.regent` into `~/.config/crush/crush.json` (respecting `XDG_CONFIG_HOME` when set):

```json
{
  "providers": {
    "regent": {
      "type": "openai-compat",
      "base_url": "http://localhost:20128/v1",
      "api_key": "YOUR_REGENT_API_KEY",
      "models": [
        {
          "id": "cc/claude-sonnet-4-6",
          "name": "cc/claude-sonnet-4-6",
          "context_window": 128000
        }
      ]
    }
  }
}
```

**Disconnect** removes `providers.regent` (and any legacy `providers.9router`) from `crush.json`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- **Connect** writes a single model entry with a fixed `context_window` of `128000`; edit `~/.config/crush/crush.json` directly to add multiple models or adjust `context_window`.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); edit `crush.json` manually when Regent runs on another host.
