# Share Regent with a Teammate

Give a teammate their own Elizabeth's Proxy (`regent`) API key with a budget cap, check their usage, and rotate or revoke the key when needed. Your upstream provider keys stay in Regent.

This walkthrough assumes you have finished the [quick start](../README.md#quick-start-5-minutes) and have Regent running with at least one connected provider.

> [!NOTE]
> Key sharing and budgets are for API-key access and for sharing within your own team where your upstream provider agreements permit it. Do not use them to resell consumer subscriptions. See [Provider terms and sharing](SECURITY.md#provider-terms-and-sharing) and the [Hardening checklist](SECURITY.md#hardening-checklist) before exposing Regent beyond `localhost`.

## Before you start

Your teammate's machine needs a reachable `/v1` URL for Regent. On **Endpoint & Key**, the **Who can reach it** panel shows **Public URL** (Cloudflare tunnel) and **Tailnet** (Tailscale Funnel). Both stay locked until **Require login**, **Password changed from default**, and **Require API key** are all checked green. If you expose Regent over a LAN or reverse proxy instead, follow the [Hardening checklist](SECURITY.md#hardening-checklist).

## 1. Create a key

1. Open **Endpoint & Key** in the sidebar.
2. Check that **Every request needs a key** is turned on.
3. In the **Keys** section, click **New key**.
4. Enter a **Name** that identifies your teammate (for example `Team share`), then click **Create key**.
5. Click the copy button on the new key card to copy the key.

_(Optional)_ To restrict which models or combos this key can call, toggle **Limit models** on the key card, confirm **Limit models**, and click **Add…** to pick the allowed models or combos. Requests for any unlisted model fail with HTTP `403`.

## 2. Set a budget

1. On the teammate's key card, click **Set budget**.
2. Choose a **Period**: **Daily** (resets at `00:00 UTC`) or **Monthly** (resets on the 1st of the month at `00:00 UTC`).
3. Fill in one or more limits: **Spend limit (USD)**, **Token limit**, or **Request limit**.
4. Leave **Warn at (%)** at `80` (or enter up to three percentages, such as `50, 80`). If you configured email alerts in **Settings**, you can also add their address in **Customer email (optional)**.
5. Turn on **Hard stop** to block requests once a limit is reached (leaving it off sends warnings only). Keep **Enforced** turned on.
6. Click **Save budget**.

A budget meter appears on the key card showing usage so far, percentage used, and the UTC reset time. When a hard-stop limit is reached, Regent refuses further requests for that key with HTTP `429` (`budget_exceeded`) before contacting any upstream provider, and the meter shows **Blocked** until the period resets or you click **Edit** to raise the limit.

## 3. Hand the key over

Send your teammate three values over a private channel:

- **Base URL:** your Regent `/v1` URL (for example `http://localhost:20128/v1`, or your LAN, reverse-proxy, or tunnel URL ending in `/v1`).
- **API key:** the key you copied (shown below using the placeholder demo key `sk-regent-demo-team-00000000000000`).
- **Model name:** a `provider/model` or combo name connected in your Regent instance (shown below with the placeholder `openai/gpt-4o-mini`).

They can verify access with one `curl` call, replacing the URL, placeholder key, and placeholder model with the values you sent:

```bash
curl http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer sk-regent-demo-team-00000000000000" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-4o-mini",
    "messages": [{"role": "user", "content": "Say hello."}]
  }'
```

A working key calling a connected model returns HTTP `200` with the model's reply. Once a hard-stop limit is hit, the same call returns HTTP `429`:

```json
{
  "error": {
    "message": "This API key has reached its spending limit for this period. Try again after it resets.",
    "type": "insufficient_quota",
    "code": "budget_exceeded"
  }
}
```

To configure their editor or CLI tool (Claude Code, Codex, OpenCode, Cursor, Cline, and others), send them to the [client setup guides](clients/README.md).

## 4. Watch their usage

1. Open **Usage** in the sidebar. Every request through the gateway appears in **Live traffic**; click a row to inspect its route, tokens, and latency.
2. In the right column, pick a time window and click your teammate's key under **By key**. The **Requests**, **Est. cost**, token totals, **Trend**, and **By model** breakdown narrow to that key (the **Live traffic** list itself stays unfiltered).
3. On **Endpoint & Key**, check the key card's budget meter for their current period spend and reset time.

_(Optional)_ If you want your teammate to view their own spend without dashboard access, open **Settings → Customer view** and turn on **Customer view**. They enter their API key at `/customer` and see only their own usage and budget, never your providers, accounts, upstream costs, or other keys ([API key isolation](SECURITY.md#api-key-isolation)).

## 5. Rotate or revoke the key

- **Pause temporarily:** on **Endpoint & Key**, toggle the switch at the top-right of the key card and confirm **Pause key**. Requests with that key immediately fail with HTTP `401` (`invalid_api_key`) until you switch it back on.
- **Rotate without downtime:**
  1. Click **New key**, create a replacement key, and set the same **Limit models** and **Set budget** rules on the new card.
  2. Send the new key to your teammate so they can update their tool configuration.
  3. Once traffic moves to the new key on **Usage**, click **Delete** on the old key card and confirm **Delete key** (or pause it first if you want a grace window).
- **Revoke permanently:** click **Delete** at the bottom of the key card and confirm **Delete key**. Any request using the deleted key immediately returns HTTP `401` (`invalid_api_key`).
