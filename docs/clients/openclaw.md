# Open Claw

Point Open Claw at Elizabeth's Proxy (`regent`) over the OpenAI Chat Completions API (`/v1/chat/completions`).

## Connection

- **Base URL:** `http://localhost:20128/v1` (`models.providers.regent.baseUrl`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it in `models.providers.regent.apiKey`.
- **Model naming:** List models under `models.providers.regent.models` with Regent's `provider/model` ID (for example `cc/claude-sonnet-4-6`). Reference them in `agents.defaults.model.primary`, `agents.defaults.models`, and per-agent `model` fields with the `regent/` prefix (`regent/cc/claude-sonnet-4-6`).

## Configuration

**CLI Tools → Open Claw → Connect** (or **Update**) merges the following fields into `~/.openclaw/openclaw.json` (also available via **Manual config**):

```json
{
  "agents": {
    "defaults": {
      "model": {
        "primary": "regent/cc/claude-sonnet-4-6"
      }
    }
  },
  "models": {
    "providers": {
      "regent": {
        "baseUrl": "http://localhost:20128/v1",
        "apiKey": "YOUR_REGENT_API_KEY",
        "api": "openai-completions",
        "models": [
          {
            "id": "cc/claude-sonnet-4-6",
            "name": "claude-sonnet-4-6"
          }
        ]
      }
    }
  }
}
```

**Connect** also adds each selected model to `agents.defaults.models` (as `"regent/<model>": {}`), and for every agent in `agents.list` with an `agentDir`, writes `<agentDir>/models.json` with `providers.regent`.

**Disconnect** removes `models.providers.regent`, all `regent/*` entries from `agents.defaults.models`, and `agents.defaults.model.primary` when it points at `regent/*`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- **Disconnect** cleans `~/.openclaw/openclaw.json`, not per-agent `<agentDir>/models.json` files.
- Open Claw stores `agents[].model` as either a plain string or `{ primary, fallbacks }`; **Connect** replaces `regent/*` entries with the prefixed string form when assigning per-agent overrides.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); use **Manual config** or edit `~/.openclaw/openclaw.json` manually when Regent runs on another host.
