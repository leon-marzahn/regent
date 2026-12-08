# Updates

## Upgrading

Back up before every update. A restore puts the database and `credentials.key` back together; one without the other leaves stored secrets unreadable.

1. **Back up.** In the dashboard: **Settings → Backup → Download full backup**. With the CLI: `regent backup regent-backup.tar.gz`, which works only on the machine that runs the server, with the same data folder (`-p <port>` if it isn't on 20128). Docker installs use the dashboard. The archive holds your secrets: keep it private.
2. **Update.** Pull the new image tag, or reinstall the CLI by hand (see below).
3. **Read the release notes** of the version you move to, on its [GitHub release](https://github.com/leon-marzahn/regent/releases). Releases after v102.9.0 end with an **Upgrade notes** section: the manual steps for that release, or "none". Older releases have none. When you skip versions, read each one in between.
4. **Check.** Open the dashboard, look at **Providers** and **Usage** in the sidebar, and send one test request.

To roll back, stop the new version and start the old image tag. If the data needs to go back too, restore the backup: **Settings → Backup → Restore full backup**, or `regent restore regent-backup.tar.gz`. A restore replaces the database and credentials key, so anything changed since the backup is lost. A version from before the Backup section has neither; put the backed-up data folder, including `credentials.key`, back by hand instead.

## Update notice

The dashboard checks GitHub for a newer release about once a day and shows a quiet "vX available" line in the account menu and in **Settings → About**. Only the version list is fetched; nothing about your install is sent. Set `REGENT_UPDATE_CHECK=false` to turn the check (and the redeploy hook below) off.

## Docker image tags

Images are published to `ghcr.io/leon-marzahn/regent` (amd64 + arm64). Versions use [epoch semver](https://antfu.me/posts/epoch-semver), so the major is a number like `100`.

| Tag | Tracks |
| --- | --- |
| `100.2.3` | exactly that release, never moves |
| `100.2` | the newest patch of 100.2 |
| `100` | the newest release within major 100: new features, no breaking changes (recommended) |
| `latest` | the newest stable release, including new majors that may need manual steps |

Prereleases (`100.3.0-rc.1`) get only their own tag.

To update automatically, pin a floating tag (`:100`) and let a watcher pull it:

- [Watchtower](https://containrrr.dev/watchtower/) pulls and restarts the container when the tag moves.
- [Diun](https://crazymax.dev/diun/) only notifies you, if you'd rather update by hand.

## Redeploy webhook

If your platform redeploys from a webhook (Coolify, Portainer, CapRover, Dokploy…), paste its deploy-hook URL in **Settings → Updates**. When the daily check finds a newer release on the channel you follow ("same major" or "any newer"), the dashboard sends one `POST` to the hook with a small JSON body (`{"event":"regent.update","version":"…","current":"…"}`), then shows the result. It calls the hook at most once per version and never for a version older than or equal to the one running. "Send test" calls it with `"event":"regent.test"`.

### Example: Coolify

1. Open the application → **Webhooks** and copy the deploy webhook (`https://<coolify>/api/v1/deploy?uuid=…&force=false`).
2. Create an API token with deploy permission under **Keys & Tokens**.
3. Paste both into **Settings → Updates**. The token goes in the optional token field and is sent as `Authorization: Bearer …`.
4. Deploy the image with a floating tag such as `:100`, so the redeploy pulls the new release.

### Rules for the hook

- The hook URL and token are stored as secrets: they're never shown in the dashboard again, never returned by the API (only its host), and left out of backups.
- It must be `https`. Plain `http` is accepted only for local network addresses (private IPs, `localhost`, `*.local`, `*.lan`, `*.internal`, single-label hostnames).
- Redirects are not followed.

## CLI and tray

The `regent` CLI launcher and tray don't update themselves yet; reinstall the new version by hand.
