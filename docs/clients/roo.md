# Roo

Point Roo Code at Elizabeth's Proxy (`regent`) from the Roo Settings panel.

## Connection

- **Base URL:** `http://localhost:20128/v1` (or your reverse-proxy / tunnel URL ending in `/v1`).
- **API key:** Create a key in **Endpoint & Key → Keys** (`YOUR_REGENT_API_KEY`).
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

Roo uses guided setup in **CLI Tools** (there is no automatic **Connect** button):

1. Open the **Roo Settings** panel in VS Code.
2. Under **API Provider**, select **Ollama**.
3. Set **Base URL** to `http://localhost:20128/v1`.
4. Set **API Key** to `YOUR_REGENT_API_KEY`.
5. Enter or select your `provider/model` ID (for example `cc/claude-sonnet-4-6`).

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- No one-click **Connect** or **Disconnect** in the dashboard; configuration is stored inside Roo's VS Code extension settings.
- Switching between multiple Regent models requires updating the model field or creating separate profiles in Roo.
