# Roadmap

Current priorities for Elizabeth's Proxy (`regent`), in the order we are working through them. Priorities may shift based on feedback; no dates are promised.

## 1. Try it in 5 minutes (done)

The path from first install to first routed request is fast and predictable:

- A README and quick start built around key sharing, with Docker and source installs.
- A page per client tool in [`docs/clients/`](clients/README.md).
- A seeded, read-only demo mode ([`docs/DEMO.md`](DEMO.md)).

## 2. Trust

Make the security posture and sharing boundaries explicit before anyone hands out a key:

- Clear, code-backed security documentation ([`docs/SECURITY.md`](SECURITY.md)) covering encryption at rest, SSRF protection, key isolation, what Regent never sends, and provider-terms guidance.
- Tightening any rough edges uncovered while auditing the sharing and exposure paths.

## 3. Key-holder self-service rotation and usage view

Expand `/customer` so key holders can manage their own access without waiting on the operator:

- Build on the existing per-key usage, spend, and budget view.
- Add self-service API key rotation so a key holder can roll a compromised or aging key on their own while preserving their plan, budget, and usage history.

## 4. Backup, restore, and upgrade notes (done)

Make running Regent long-term boring and recoverable:

- `regent backup` and `regent restore`, and Settings → Backup, cover the SQLite database together with `credentials.key`.
- Upgrade steps in [`docs/UPDATES.md`](UPDATES.md), and an upgrade-notes section on each release.

## 5. Launch assets (done)

Everything a newcomer needs to decide in a minute:

- A 60-second demo clip in the README.
- A tutorial for [sharing Regent with a teammate](SHARING.md).
- An honest [comparison](COMPARISON.md) with 9Router, LiteLLM and OpenRouter.
