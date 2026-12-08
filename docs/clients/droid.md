# Factory Droid

Point Factory Droid at Elizabeth's Proxy (`regent`) via custom OpenAI-compatible model entries.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`baseUrl`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it in each entry's `apiKey`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → Factory Droid → Connect** (or **Update**) merges entries into `customModels` in `~/.factory/settings.json` (re-indexing so the active model is at index `0`; also available via **Manual config**):

```json
{
  "customModels": [
    {
      "model": "cc/claude-sonnet-4-6",
      "id": "custom:regent-0",
      "index": 0,
      "baseUrl": "http://localhost:20128/v1",
      "apiKey": "YOUR_REGENT_API_KEY",
      "displayName": "cc/claude-sonnet-4-6",
      "maxOutputTokens": 131072,
      "noImageSupport": false,
      "provider": "openai"
    }
  ]
}
```

When multiple models are selected, **Connect** writes one entry per model with IDs `custom:regent-0`, `custom:regent-1`, and so on, placing the active model first.

**Disconnect** removes only `custom:regent-*` (and legacy `custom:9Router*`) entries from `customModels`, keeping any other custom models intact. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- **Connect** writes a fixed `maxOutputTokens` of `131072` and `noImageSupport: false` for every entry; edit `~/.factory/settings.json` directly if a specific model needs different limits.
- Each **Connect** / **Update** replaces all existing `custom:regent-*` entries with the currently selected list.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); use **Manual config** or copy the JSON manually when Regent runs on another host.
