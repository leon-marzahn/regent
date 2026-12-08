# Client Tools

How to point each supported client tool at Elizabeth's Proxy (`regent`).

Every `/v1` client needs three values:

- **Base URL:** `http://localhost:20128/v1` (or your reverse-proxy / tunnel URL ending in `/v1`; Cline is the one exception and omits `/v1`).
- **API key:** create one in **Endpoint & Key → Keys** (`New key`, shown as `YOUR_REGENT_API_KEY` in the examples below).
- **Model name:** `provider/model` (for example `openai/gpt-5` or `cc/claude-sonnet-4-6`), or a combo name from **Combos**. Tools that register Regent as a named provider (OpenCode, Open Claw) prefix it with `regent/` in their own config (`regent/provider/model`).

When Regent runs on the same machine as the client, **CLI Tools** can write the configuration for you with **Connect** (which becomes **Update** once connected; a backup is kept before every change so **Restore previous** can roll back, and **Disconnect** removes Regent's entries). When Regent runs on another machine or inside Docker, click **Manual config** in the dashboard or copy the config from the tool's page below.

## Supported `/v1` clients

### Dashboard Connect (writes local config)

| Tool                   | Config file(s)                                                | Page                               |
| ---------------------- | ------------------------------------------------------------- | ---------------------------------- |
| Claude Code            | `~/.claude/settings.json`                                     | [claude.md](claude.md)             |
| Claude Cowork          | `Claude-3p/configLibrary/<id>.json`                           | [cowork.md](cowork.md)             |
| Cline                  | `~/.cline/data/globalState.json`, `secrets.json`              | [cline.md](cline.md)               |
| CodeWhale              | `~/.codewhale/config.toml`                                    | [codewhale.md](codewhale.md)       |
| Crush                  | `~/.config/crush/crush.json`                                  | [crush.md](crush.md)               |
| DeepSeek TUI           | `~/.deepseek/config.toml`                                     | [deepseek-tui.md](deepseek-tui.md) |
| Factory Droid          | `~/.factory/settings.json`                                    | [droid.md](droid.md)               |
| ForgeCode              | `~/.forge/config.toml`                                        | [forge.md](forge.md)               |
| Grok Build             | `~/.grok/config.toml`                                         | [grok-build.md](grok-build.md)     |
| Hermes Agent           | `~/.hermes/config.yaml`, `.env`                               | [hermes.md](hermes.md)             |
| jcode                  | `~/.jcode/config.toml`, `~/.config/jcode/provider-regent.env` | [jcode.md](jcode.md)               |
| Kilo Code              | `~/.local/share/kilo/auth.json`                               | [kilo.md](kilo.md)                 |
| Oh My Pi               | `~/.omp/agent/models.yml`                                     | [omp.md](omp.md)                   |
| Open Claw              | `~/.openclaw/openclaw.json`                                   | [openclaw.md](openclaw.md)         |
| OpenAI Codex CLI / App | `~/.codex/config.toml`                                        | [codex.md](codex.md)               |
| OpenCode               | `~/.config/opencode/opencode.json`                            | [opencode.md](opencode.md)         |
| Pi (`pi-coding-agent`) | `~/.pi/agent/models.json`                                     | [pi.md](pi.md)                     |
| Smelt                  | `~/.smelt/config.json`                                        | [smelt.md](smelt.md)               |

### Guided setup (configured inside the tool)

| Tool           | How it connects                           | Page                       |
| -------------- | ----------------------------------------- | -------------------------- |
| Amp CLI        | Environment variables + CLI flag          | [amp.md](amp.md)           |
| Continue       | JSON model entry                          | [continue.md](continue.md) |
| Cursor         | Settings → Models (requires external URL) | [cursor.md](cursor.md)     |
| GitHub Copilot | VS Code extension                         | [copilot.md](copilot.md)   |
| Qwen Code      | `~/.qwen/settings.json`                   | [qwen.md](qwen.md)         |
| Roo            | Roo Settings panel                        | [roo.md](roo.md)           |

## Other tools in the dashboard

A few entries on the **CLI Tools** page do not speak to `/v1` directly and therefore do not have client pages here:

- **Devin CLI (`devin`):** a local binary spawned by the Devin CLI provider over ACP/stdio, not a routed `/v1` client.
- **OpenDesign (`opendesign`):** a plugin/skills pack installed into a host agent (Claude Code, Cursor, Codex, Gemini CLI, or OpenCode) that inherits the host agent's `/v1` configuration.
- **Antigravity and Kiro (`MITM_TOOLS`):** desktop IDEs intercepted through the local MITM proxy rather than configured with a `/v1` base URL.
