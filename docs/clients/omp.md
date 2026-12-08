# Oh My Pi

Point Oh My Pi (`omp`) at Elizabeth's Proxy (`regent`) with proxy model auto-discovery.

## Connection

- **Base URL:** `http://localhost:20128/v1` (`providers.regent.baseUrl`; **Connect** appends `/v1` automatically if omitted).
- **API key:** Create a key in **Endpoint & Key → Keys** and set it in `providers.regent.apiKey`.
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name. With `discovery.type: proxy`, `omp` fetches available models automatically from `/v1/models` and lists them under `regent` in `/model`.

## Configuration

**CLI Tools → Oh My Pi → Connect** (or **Update**) writes the `regent` provider block into `~/.omp/agent/models.yml`:

```yaml
providers:
  regent:
    baseUrl: "http://localhost:20128/v1"
    apiKey: "YOUR_REGENT_API_KEY"
    api: openai-completions
    authHeader: true
    disableStrictTools: true
    discovery:
      type: proxy
```

When `better-sqlite3` is available, **Connect** also updates the `regent` row in `~/.omp/agent/agent.db` (`auth_credentials` table) on a best-effort basis; `models.yml` is the primary config.

Run `omp` and pick any discovered model under `regent` with `/model`.

**Disconnect** removes the `regent` (and any legacy `9router`) block from `~/.omp/agent/models.yml`, deleting the file if `providers:` becomes empty. **Restore previous** restores the backup saved before the last change.

## Test

```bash
curl -sS http://localhost:20128/v1/models \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY"
```

## Known limits

- Model auto-discovery queries `/v1/models`; if the API key has a model/combo allow-list, only allowed models appear in `/model`.
- **Disconnect** removes the block from `models.yml`, not the optional `auth_credentials` row in `agent.db`.
- Dashboard **Connect** is local-only (`/api/cli-tools/*`); edit `~/.omp/agent/models.yml` manually when Regent runs on another host.
