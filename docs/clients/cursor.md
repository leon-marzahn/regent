# Cursor

Point Cursor at Elizabeth's Proxy (`regent`) using Cursor's custom OpenAI API key and base URL settings.

## Connection

- **Base URL:** A publicly reachable HTTPS URL ending in `/v1` (for example `https://your-regent-host.example/v1`, via **Endpoint & Key** (**Public URL** or **Tailnet**) or your own reverse proxy). `http://localhost:20128/v1` will **not** work because Cursor sends requests from its own cloud backend.
- **API key:** Create a key in **Endpoint & Key → Keys** (`YOUR_REGENT_API_KEY`).
- **Model naming:** `provider/model` (for example `cc/claude-sonnet-4-6` or `openai/gpt-5`) or a combo name. Add each model under **Custom Models**.

## Configuration

Cursor uses guided setup in **CLI Tools** (there is no automatic **Connect** button):

1. Expose Regent on a reachable HTTPS URL (for example via **Public URL** or **Tailnet** on **Endpoint & Key**; see [`docs/SECURITY.md`](../SECURITY.md) before exposing beyond `localhost`).
2. In Cursor, open **Settings → Models**.
3. Enable **OpenAI API key** and paste `YOUR_REGENT_API_KEY`.
4. Override the **OpenAI Base URL** with `https://your-regent-host.example/v1`.
5. Click **View All Models → Add Custom Model** and add your `provider/model` name (or combo name).

## Test

```bash
curl -sS https://your-regent-host.example/v1/chat/completions \
  -H "Authorization: Bearer YOUR_REGENT_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"cc/claude-sonnet-4-6","messages":[{"role":"user","content":"Reply with ok"}]}'
```

## Known limits

- Cursor routes custom OpenAI API calls through Cursor's servers, so `localhost` / `127.0.0.1` endpoints are unreachable; you must use a tunnel or public reverse proxy.
- Requires a Cursor Pro account to use custom OpenAI API keys.
- No one-click **Connect** or **Disconnect** in the dashboard; settings are managed inside Cursor's UI.
