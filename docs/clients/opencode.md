# OpenCode

Point OpenCode at Elizabeth's Proxy (`regent`) as an OpenAI-compatible provider with multi-model support.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`provider.regent.options.baseURL`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it in `provider.regent.options.apiKey`.
- **Model naming:** Define models under `provider.regent.models` using Regent's `provider/model` ID (for example `cc/claude-sonnet-4-6`). In top-level `model` and `agent.explorer.model`, prefix it with `regent/` (for example `regent/cc/claude-sonnet-4-6`).

## Configuration

**CLI Tools → OpenCode → Connect** (or **Update**) merges the following structure into `~/.config/opencode/opencode.json` (also available via **Manual config**):

```json
{
  "provider": {
    "regent": {
      "npm": "@ai-sdk/openai-compatible",
      "options": {
        "baseURL": "http://localhost:20128/v1",
        "apiKey": "YOUR_REGENT_API_KEY"
      },
      "models": {
        "cc/claude-sonnet-4-6": {
          "name": "cc/claude-sonnet-4-6",
          "modalities": {
            "input": ["text", "image"],
            "output": ["text"]
          }
        }
      }
    }
  },
  "model": "regent/cc/claude-sonnet-4-6",
  "agent": {
    "explorer": {
      "description": "Fast explorer subagent for codebase exploration",
      "mode": "subagent",
      "model": "regent/cc/claude-sonnet-4-6"
    }
  }
}
```

For models with reasoning levels in Regent, **Connect** also adds a `variants` map (each level mapped to `{ "reasoningEffort": "<level>" }`) unless you already customized `variants` for that model.

**Disconnect** removes `provider.regent`, clears `model` when it starts with `regent/`, and removes `agent.explorer` when it points at `regent/`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- Every model you want to switch to in OpenCode must be listed under `provider.regent.models`.
- When you pass a model name in `config.model` or `agent.explorer.model`, OpenCode requires the `regent/` provider prefix (`regent/<provider>/<model>`).
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); if Regent runs remotely or in Docker, use **Manual config** or edit `~/.config/opencode/opencode.json` by hand.
