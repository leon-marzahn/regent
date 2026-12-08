# Demo Mode

Run Elizabeth's Proxy with `REGENT_DEMO=1` to explore the dashboard and API using seeded fake data, without real provider keys or outbound provider calls.

## Run locally in Docker

Start an ephemeral container with no host volume mounted so it boots against a fresh, empty database:

```bash
docker run --rm \
  -p 20128:20128 \
  -e REGENT_DEMO=1 \
  --name regent-demo \
  ghcr.io/leon-marzahn/regent:latest
```

Open [http://localhost:20128](http://localhost:20128). No sign-in is required in demo mode.

To build and run from a local checkout instead:

```bash
docker build -t regent:demo .
docker run --rm \
  -p 20128:20128 \
  -e REGENT_DEMO=1 \
  --name regent-demo \
  regent:demo
```

If you expose the demo container under a hostname other than `localhost`, add it to `ALLOWED_HOSTS` (for example `-e ALLOWED_HOSTS=demo.example.com`).

## Try the API

Demo mode seeds three fake API keys:

| Name              | Key                                  |
| ----------------- | ------------------------------------ |
| Laptop (demo)     | `sk-regent-demo-laptop-0000000000`   |
| CI runner (demo)  | `sk-regent-demo-ci-000000000000000`  |
| Team share (demo) | `sk-regent-demo-team-00000000000000` |

Send a chat completion request to test the canned responder (streaming and non-streaming both work, and no outbound provider call is made):

```bash
curl http://localhost:20128/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-regent-demo-laptop-0000000000" \
  -d '{
    "model": "demo-smart",
    "messages": [{"role": "user", "content": "Hello from demo mode"}]
  }'
```

Anthropic (`/v1/messages`), OpenAI Responses (`/v1/responses`), Embeddings (`/v1/embeddings`), Gemini (`/v1beta/models/<model>:generateContent`), and the dashboard Playground (`/api/dashboard/chat/completions`) are also answered by the canned responder.

## What demo mode seeds

On startup against an empty database, `REGENT_DEMO=1` seeds deterministic fake data:

- Provider connections (API-key and OAuth accounts in active, rate-limited, error, and paused states)
- A custom OpenAI-compatible provider node and media providers
- Three fake API keys (`sk-regent-demo-*`)
- Six combos (`demo-fast`, `demo-smart`, `coding`, `cheap-bulk`, `subscriptions`, `search-combo`)
- Customer price plans, budgets, proxy pools, request pipelines, 30 days of usage history, and request-inspector entries

All credentials and account names are placeholders; none are accepted by any real upstream provider.

## Safety guarantees

- **Refuses non-seeded databases:** Demo mode refuses to start if `DATA_DIR` points at a database containing any non-seeded data, or if a previously seeded demo database has been modified. Never mount your real `~/.regent` directory into a demo container.
- **Public read-only dashboard, deny-by-default API:** Dashboard pages and an explicit allow-list of read-only `GET` API routes are served without login so visitors can browse immediately. Every write route (`POST`, `PUT`, `PATCH`, `DELETE`) and every unlisted or host-access route (`/api/cli-tools/*`, `/api/mcp/*`, `/api/tunnel/*` writes, `/api/oauth/*`, `/api/settings/database`, `/api/shutdown`, `/api/headroom/*`, `/api/pxpipe/*`, `/api/providers/suggested-models`, `/v0/*`) is refused with HTTP `403`.
- **No outbound provider calls:** Heavy startup tasks (update checks, tunnel/tailscale/MITM auto-resume, connection cleanup, quota auto-ping), background OAuth token refresh, and model catalog sync are disabled. LLM inference endpoints, `/v1/models`, `/v1beta/models`, and per-connection quota/model reads return canned responses without contacting any upstream host; other outbound `/v1/*` endpoints (such as `/v1/videos/*`, `/v1/search`, `/v1/web/fetch`) are refused with HTTP `403`.
