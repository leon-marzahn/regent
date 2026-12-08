# Amp CLI

Point Sourcegraph's Amp CLI at Elizabeth's Proxy (`regent`) using OpenAI-compatible environment variables.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`OPENAI_BASE_URL`).
- **API key:** Create a key in **Endpoint & Key → Keys** and export it as `OPENAI_API_KEY`.
- **Model naming:** `provider/model` (for example `gemini/gemini-2.5-pro` or `cc/claude-sonnet-4-6`), a combo name, or a Regent model alias (such as `g25p` or `cs45`) configured in the dashboard.

## Configuration

Amp CLI uses guided setup in **CLI Tools** (there is no automatic **Connect** button). Export the base URL and API key in your shell and pass `--model`:

```bash
export OPENAI_API_KEY="YOUR_REGENT_API_KEY"
export OPENAI_BASE_URL="http://localhost:20128/v1"
amp --model "cc/claude-sonnet-4-6"
```

You can also map short aliases in Regent (for example `g25p` → `gemini/gemini-2.5-pro`, `cs45` → `cc/claude-sonnet-4-5-20250929`) so your local Amp commands stay stable when upstream model versions change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- No one-click **Connect** or **Disconnect** in the dashboard; environment variables must be exported in your shell or profile.
- Shorthand model aliases only resolve if you define matching aliases in Regent.
