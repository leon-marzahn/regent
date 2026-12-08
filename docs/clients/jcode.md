# jcode

Point jcode at Elizabeth's Proxy (`regent`) as a named `regent` OpenAI-compatible provider profile.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`[providers.regent].base_url`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys**. **Connect** writes `JCODE_REGENT_API_KEY` into `~/.config/jcode/provider-regent.env` (respecting `XDG_CONFIG_HOME` when set).
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → jcode → Connect** (or **Update**) updates two files (also available via **Manual config**).

`~/.jcode/config.toml`:

```toml
[providers.regent]
type = "openai-compatible"
base_url = "http://localhost:20128/v1"
auth = "bearer"
api_key_env = "JCODE_REGENT_API_KEY"
env_file = "provider-regent.env"
default_model = "cc/claude-sonnet-4-6"
requires_api_key = true

[[providers.regent.models]]
id = "cc/claude-sonnet-4-6"
```

`~/.config/jcode/provider-regent.env`:

```dotenv
JCODE_REGENT_API_KEY="YOUR_REGENT_API_KEY"
```

Run jcode with the `regent` profile:

```bash
jcode --provider-profile regent
```

**Disconnect** deletes `[providers.regent]` (and any legacy `[providers.9router]`) from `~/.jcode/config.toml` and clears `JCODE_REGENT_API_KEY` from `provider-regent.env`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- You must launch jcode with `--provider-profile regent` (or set it as your default profile) for it to use `[providers.regent]`.
- **Connect** writes a single `default_model` (the first selected model) into `[providers.regent]`.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); use **Manual config** or create both files manually when Regent runs on another host.
