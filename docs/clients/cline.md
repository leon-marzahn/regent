# Cline

Point Cline at Elizabeth's Proxy (`regent`) using Cline's OpenAI-compatible provider mode.

## Connection

- **Base URL:** `http://localhost:20128` (**without** `/v1` — Cline appends `/v1` itself, and **Connect** strips a trailing `/v1` automatically).
- **API key:** Create a key in **Endpoint & Key → Keys** and store it in `~/.cline/data/secrets.json` as `openAiApiKey`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → Cline → Connect** (or **Update**) updates two files under `~/.cline/data/` (also available via **Manual config**).

`~/.cline/data/globalState.json`:

```json
{
  "actModeApiProvider": "openai",
  "planModeApiProvider": "openai",
  "openAiBaseUrl": "http://localhost:20128",
  "openAiModelId": "cc/claude-sonnet-4-6",
  "planModeOpenAiModelId": "cc/claude-sonnet-4-6"
}
```

`~/.cline/data/secrets.json`:

```json
{
  "openAiApiKey": "YOUR_REGENT_API_KEY"
}
```

**Disconnect** deletes `openAiBaseUrl`, `openAiModelId`, and `planModeOpenAiModelId`, sets `actModeApiProvider` and `planModeApiProvider` back to `"cline"`, and removes `openAiApiKey` from `secrets.json`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- Cline expects `openAiBaseUrl` **without** `/v1`; including `/v1` causes double `/v1/v1` paths.
- **Connect** writes both Act mode (`openAiModelId`) and Plan mode (`planModeOpenAiModelId`) to the same model; edit `globalState.json` directly if you want different models for Plan and Act.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); use **Manual config** or edit `~/.cline/data/globalState.json` and `~/.cline/data/secrets.json` directly when Regent runs remotely.
