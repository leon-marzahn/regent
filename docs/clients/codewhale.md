# CodeWhale

Point CodeWhale at Elizabeth's Proxy (`regent`) via the `[openai]` section in its TOML config.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`[openai].base_url`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it as `[openai].api_key`.
- **Model naming:** `provider/model` (for example `deepseek/deepseek-chat` or `cc/claude-sonnet-4-6`) or a combo name.

## Configuration

**CLI Tools → CodeWhale → Connect** (or **Update**) merges the `[openai]` table into `~/.codewhale/config.toml`:

```toml
# CodeWhale config — managed by Elizabeth's Proxy

[openai]
base_url = "http://localhost:20128/v1"
api_key = "YOUR_REGENT_API_KEY"
model = "deepseek/deepseek-chat"
```

**Disconnect** deletes the `[openai]` section from `~/.codewhale/config.toml` (and removes the file if no other sections remain). **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"deepseek/deepseek-chat","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- **Connect** / **Update** overwrites the entire `[openai]` section of `~/.codewhale/config.toml`; any extra keys inside `[openai]` are replaced.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); edit `~/.codewhale/config.toml` directly when Regent runs on another host.
