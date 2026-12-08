# Qwen Code

Point Alibaba's Qwen Code CLI (`qwen`) at Elizabeth's Proxy (`regent`) as an OpenAI-compatible provider.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`security.auth.baseUrl`).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it as `security.auth.apiKey`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6`, `gemini/gemini-3.1-pro-high`, or any Qwen/OpenRouter model) or a combo name. Any model available in Regent works, not only Qwen models.

## Configuration

Qwen Code uses guided setup in **CLI Tools** (there is no automatic **Connect** button). Save the following JSON to `~/.qwen/settings.json` (Windows: `%USERPROFILE%\.qwen\settings.json`):

```json
{
  "security": {
    "auth": {
      "selectedType": "openai",
      "apiKey": "YOUR_REGENT_API_KEY",
      "baseUrl": "http://localhost:20128/v1"
    }
  },
  "model": {
    "name": "cc/claude-sonnet-4-6"
  }
}
```

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- Qwen's OAuth free tier was discontinued on 2026-04-15; route Qwen Code through Regent backed by an API-key or connected provider (such as OpenRouter, Anthropic, or Gemini).
- No one-click **Connect** or **Disconnect** in the dashboard; edit `~/.qwen/settings.json` manually.
