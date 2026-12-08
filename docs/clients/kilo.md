# Kilo Code

Point Kilo Code (CLI and VS Code extension) at Elizabeth's Proxy (`regent`) as an OpenAI-compatible provider.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`baseUrl`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it as `apiKey`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name.

## Configuration

**CLI Tools → Kilo Code → Connect** (or **Update**) merges `"openai-compatible"` into `~/.local/share/kilo/auth.json` (also available via **Manual config**):

```json
{
  "openai-compatible": {
    "type": "api-key",
    "apiKey": "YOUR_REGENT_API_KEY",
    "baseUrl": "http://localhost:20128/v1",
    "model": "cc/claude-sonnet-4-6"
  }
}
```

**Connect** also performs a best-effort update of VS Code's user `settings.json` (`~/Library/Application Support/Code/User/settings.json` on macOS, `%APPDATA%\Code\User\settings.json` on Windows, `~/.config/Code/User/settings.json` on Linux):

```json
{
  "kilocode.customProvider": {
    "name": "Elizabeth's Proxy",
    "baseURL": "http://localhost:20128/v1",
    "apiKey": "YOUR_REGENT_API_KEY"
  },
  "kilocode.defaultModel": "cc/claude-sonnet-4-6"
}
```

**Disconnect** removes `"openai-compatible"` (and any legacy `regent`/`9router` keys) from `~/.local/share/kilo/auth.json`, and deletes `kilocode.customProvider` and `kilocode.defaultModel` from VS Code's `settings.json`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- If VS Code's `settings.json` is not valid JSONC or is not writable, **Connect** skips updating VS Code and only writes `~/.local/share/kilo/auth.json`.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); use **Manual config** or copy the snippets manually when Regent runs on another host.
