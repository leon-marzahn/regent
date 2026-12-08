# Hermes Agent

Point Nous Research's Hermes Agent at Elizabeth's Proxy (`regent`) as a `custom` OpenAI-compatible provider, per profile.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`base_url`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys**. **Connect** writes `OPENAI_API_KEY=<key>` to the profile's `.env` and references `${OPENAI_API_KEY}` in `config.yaml`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

For the default profile (`~/.hermes`), **CLI Tools → Hermes Agent → Connect** (or **Update**) updates `~/.hermes/config.yaml` and `~/.hermes/.env` (also available via **Manual config**). Named profiles live under `~/.hermes/profiles/<name>/` (created with `hermes profile create`).

`~/.hermes/config.yaml`:

```yaml
model:
  default: "cc/claude-sonnet-4-6"
  provider: "custom"
  base_url: "http://localhost:20128/v1"
  api_key: ${OPENAI_API_KEY}
```

Optional blocks **Connect** can also write into `config.yaml`:

- **Delegation (subagents):**
  ```yaml
  delegation:
    provider: "custom"
    model: "cc/claude-haiku-4-5-20251001"
    base_url: "http://localhost:20128/v1"
    api_key: ${OPENAI_API_KEY}
  ```
- **Auxiliary roles** (such as `vision`, `compression`, `title_generation`, `review`):
  ```yaml
  auxiliary:
    vision:
      provider: "custom"
      model: "cc/claude-sonnet-4-6"
      base_url: "http://localhost:20128/v1"
      api_key: ${OPENAI_API_KEY}
  ```
- **Speech-to-text (`/v1/audio/transcriptions`):**
  ```yaml
  stt:
    enabled: true
    provider: "openai"
    openai:
      model: "groq/whisper-large-v3"
      base_url: "http://localhost:20128/v1"
      api_key: ${OPENAI_API_KEY}
  ```

`~/.hermes/.env` (only `OPENAI_API_KEY` is upserted; other variables stay untouched):

```dotenv
OPENAI_API_KEY=YOUR_REGENT_API_KEY
```

**Disconnect** removes only blocks with `provider: "custom"` (plus Regent's `stt.openai` keys); blocks owned by other providers survive. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- Named profiles must already exist with a Hermes identity file (`config.yaml`, `.env`, `SOUL.md`, `profile.yaml`, `auth.json`, or `state.db`); **Connect** will not create a new profile directory.
- Updating all profiles at once only refreshes profiles already using `provider: "custom"` or with no main model yet; profiles on another provider are skipped.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); use **Manual config** or edit `config.yaml` and `.env` manually when Regent runs on another host.
