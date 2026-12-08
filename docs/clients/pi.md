# Pi (pi-coding-agent)

Point Pi (`pi-coding-agent`) at Elizabeth's Proxy (`regent`) as an OpenAI-compatible provider.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`providers.regent.baseUrl`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it in `providers.regent.apiKey`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → Pi → Connect** (or **Update**) merges `providers.regent` into `~/.pi/agent/models.json` (or `~/.pi/models.json` if that legacy path already exists and `~/.pi/agent/models.json` does not):

```json
{
  "providers": {
    "regent": {
      "baseUrl": "http://localhost:20128/v1",
      "apiKey": "YOUR_REGENT_API_KEY",
      "api": "openai-completions",
      "models": [
        {
          "id": "cc/claude-sonnet-4-6",
          "name": "cc/claude-sonnet-4-6",
          "contextWindow": 200000,
          "maxTokens": 64000
        }
      ]
    }
  }
}
```

When model capabilities (`input`, `reasoning`, `thinkingLevelMap`) are configured in the dashboard, **Connect** includes those sanitized fields on each model entry. Select the model in Pi with `/model`.

**Disconnect** removes `providers.regent` (and any legacy `providers.9router`) from `models.json`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- **Connect** defaults each model's `contextWindow` to `200000` (capped at `2000000`) and `maxTokens` to `64000` (capped at `200000`) unless overridden.
- If `providers.regent.apiKey` is already set in `models.json` and no new key is passed, **Connect** / **Update** keeps the existing key.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); edit `~/.pi/agent/models.json` manually when Regent runs on another host.
