# Claude Code

Point Anthropic's Claude Code CLI at Elizabeth's Proxy (`regent`) over the Anthropic Messages API (`/v1/messages`).

## Connection

- **Base URL:** `http://localhost:20128/v1` (`ANTHROPIC_BASE_URL`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it as `ANTHROPIC_AUTH_TOKEN`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-5`, `cc/claude-opus-5`, `cc/claude-haiku-4-5-20251001`, or any combo name). Claude Code maps four tier defaults (`fable`, `opus`, `sonnet`, `haiku`) via `ANTHROPIC_DEFAULT_*_MODEL`.

## Configuration

**CLI Tools → Claude Code → Connect** (or **Update**) merges the following fields into `~/.claude/settings.json` (preserving unrelated keys; also available via **Manual config**):

```json
{
  "hasCompletedOnboarding": true,
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:20128/v1",
    "ANTHROPIC_AUTH_TOKEN": "YOUR_REGENT_API_KEY",
    "ANTHROPIC_DEFAULT_FABLE_MODEL": "cc/claude-fable-5",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "cc/claude-opus-5",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "cc/claude-sonnet-5",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "cc/claude-haiku-4-5-20251001"
  }
}
```

Optional settings written when enabled in the dashboard:

- **Auto-compact window:** sets `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW` (e.g. `"198000"`, `"298000"`, `"498000"`, `"698000"`). Setting it back to Default removes the key.
- **1M context:** appends `[1m]` to each mapped `ANTHROPIC_DEFAULT_*_MODEL` value.
- **Web search (Exa MCP):** writes `mcpServers.exa` into `~/.claude.json` (Claude Code reads MCP servers from `~/.claude.json`, not `settings.json`).

**Disconnect** removes `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_DEFAULT_FABLE_MODEL`, `API_TIMEOUT_MS`, and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` from `~/.claude/settings.json`, plus `mcpServers.exa` from `~/.claude.json`. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/messages \
  -H "x-api-key: YOUR_REGENT_API_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-5","max_tokens":32,"messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- If `~/.claude/settings.json` already contains a non-placeholder `ANTHROPIC_AUTH_TOKEN`, **Connect** / **Update** keeps the existing token instead of overwriting it; use **Disconnect** first to replace it.
- Claude Code assumes a 200K context window unless the model string ends with `[1m]`. Only enable **1M context** for models that support it.
- Restart Claude Code after toggling **Web search (Exa MCP)**.
- Dashboard **Connect** only works when Regent runs on the same machine as Claude Code (`/api/cli-tools/*` is local-only).
