# Continue

Point the Continue IDE extension at Elizabeth's Proxy (`regent`) as an OpenAI-compatible model entry.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`apiBase`).
- **API key:** Create a key in **Endpoint & Key → Keys** (`YOUR_REGENT_API_KEY`).
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

Continue uses guided setup in **CLI Tools** (there is no automatic **Connect** button). Open your Continue configuration file (`~/.continue/config.json`) and add an entry to the `models` array:

```json
{
  "apiBase": "http://localhost:20128/v1",
  "title": "cc/claude-sonnet-4-6",
  "model": "cc/claude-sonnet-4-6",
  "provider": "openai",
  "apiKey": "YOUR_REGENT_API_KEY"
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

- No one-click **Connect** or **Disconnect** in the dashboard; edit your Continue config file directly.
- Each model you want in Continue's picker needs its own object in the `models` array.
