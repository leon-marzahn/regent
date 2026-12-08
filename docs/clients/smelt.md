# Smelt

Point Smelt at Elizabeth's Proxy (`regent`) as an OpenAI-compatible endpoint.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`baseUrl`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it as `apiKey`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → Smelt → Connect** (or **Update**) merges the following fields into `~/.smelt/config.json`:

```json
{
  "baseUrl": "http://localhost:20128/v1",
  "apiKey": "YOUR_REGENT_API_KEY",
  "model": "cc/claude-sonnet-4-6",
  "_managedBy": "regent"
}
```

**Disconnect** removes `baseUrl`, `apiKey`, `model`, and `_managedBy` from `~/.smelt/config.json` (and deletes the file if no other keys remain). **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- Smelt stores a single active `model` in `~/.smelt/config.json`; click **Update** or edit the file to switch models.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); edit `~/.smelt/config.json` manually when Regent runs on another host.
