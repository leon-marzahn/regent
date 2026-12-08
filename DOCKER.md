# Docker

Run Elizabeth's Proxy (`regent`) in a container. Published image: [`ghcr.io/leon-marzahn/regent`](https://github.com/leon-marzahn/regent/pkgs/container/regent) (built by `.github/workflows/docker-publish.yml`) — multi-platform `linux/amd64` + `linux/arm64`.

---

## Quick start

```bash
docker run -d --name regent -p 127.0.0.1:20128:20128 \
  -e INITIAL_PASSWORD='pick-a-real-password' \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -v regent-data:/app/data \
  ghcr.io/leon-marzahn/regent:102
```

This binds to localhost only (replace `127.0.0.1:20128:20128` with `20128:20128` to expose it on your LAN). Wait a few seconds for startup (`curl http://localhost:20128/api/health` returns `200`). Open <http://localhost:20128/dashboard> and sign in with the `INITIAL_PASSWORD` you set above. The OpenAI-compatible endpoint is at `http://localhost:20128/v1`.

See [`README.md`](README.md#quick-start-5-minutes) for the full 5-minute walkthrough (login, add a provider, create an API key, send a first request with `curl`).

> [!IMPORTANT]
> Provider credentials are encrypted at rest. On first start the key is generated into `/app/data/credentials.key`. **Back up `credentials.key` together with the database**: without it, stored credentials cannot be decrypted. To supply the key yourself, pass `-e CREDENTIALS_KEY="$(openssl rand -base64 32)"`. More in [`docs/SECURITY.md`](docs/SECURITY.md).

## Docker Compose

Set `INITIAL_PASSWORD` and `JWT_SECRET` in `.env` (or export them in your shell), then start with [`docker-compose.yml`](docker-compose.yml). Any other variables you add to `.env` (such as `CREDENTIALS_KEY`, `API_KEY_SECRET`, or `ALLOWED_HOSTS`) are passed to the container automatically. The Compose file binds `127.0.0.1:20128:20128` by default (drop the `127.0.0.1:` prefix if you expose it on a LAN or to a remote reverse proxy) and maps its `regent-data` volume to `name: 9router-data` so existing Compose installs keep their stored data.

```bash
cat <<EOF > .env
INITIAL_PASSWORD=pick-a-real-password
JWT_SECRET=$(openssl rand -hex 32)
EOF
docker compose up -d
```

## Manage container

```bash
docker logs -f regent        # view logs
docker stop regent           # stop
docker start regent          # start again
docker rm -f regent          # remove
```

## Data persistence

The image sets `DATA_DIR=/app/data` by default. Mount either a named volume (`-v regent-data:/app/data`) or a host directory (`-v "$HOME/.regent:/app/data"`). In [`docker-compose.yml`](docker-compose.yml), the `regent-data` volume deliberately keeps `name: 9router-data` so existing Compose installs mount their existing data volume without a migration.

Data layout under `$DATA_DIR/`:

```text
$DATA_DIR/
├── credentials.key           # AES-256-GCM key for encrypted credentials (back up with db/)
├── db/
│   ├── data.sqlite           # main SQLite database
│   └── backups/              # auto backups
└── ...                       # certs, logs, runtime configs
```

## Environment variables

Common production variables (see [`.env.example`](.env.example) and [`docs/SECURITY.md`](docs/SECURITY.md) for the full list):

```bash
docker run -d --name regent -p 20128:20128 \
  -e INITIAL_PASSWORD='pick-a-real-password' \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -e API_KEY_SECRET="$(openssl rand -hex 32)" \
  -e MACHINE_ID_SALT="$(openssl rand -hex 32)" \
  -e ALLOWED_HOSTS='regent.example.com' \
  -v regent-data:/app/data \
  ghcr.io/leon-marzahn/regent:102
```

## Optional Headroom sidecar

The Regent image does not bundle Python or Headroom. To use Headroom in Docker, run it as a separate service and set `HEADROOM_URL`:

```yaml
services:
  regent:
    image: ghcr.io/leon-marzahn/regent:102
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - regent-data:/app/data
    environment:
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set INITIAL_PASSWORD}
      JWT_SECRET: ${JWT_SECRET:?Set JWT_SECRET}
      HEADROOM_URL: http://headroom:8787
    depends_on:
      - headroom

  headroom:
    image: ghcr.io/chopratejas/headroom:latest
    ports:
      - "127.0.0.1:8787:8787"

volumes:
  regent-data:
```

In the dashboard, open **Token Saver** → **Headroom**, confirm the URL is `http://headroom:8787`, recheck status, and enable Headroom.

If Headroom runs on the Docker host instead of as a sidecar, use `http://host.docker.internal:8787` on macOS/Windows. On Linux, add `--add-host=host.docker.internal:host-gateway` or the equivalent Compose `extra_hosts` entry.

## Image tags and updates

Tags follow [epoch semver](https://antfu.me/posts/epoch-semver): `:102` tracks the latest release in major 102 without breaking changes (recommended), `:102.9` tracks patches of 102.9, `:102.9.0` pins an exact release, and `:latest` tracks the newest stable release across majors. Details and automated update options are in [`docs/UPDATES.md`](docs/UPDATES.md).

```bash
docker pull ghcr.io/leon-marzahn/regent:102
docker rm -f regent
# re-run your docker run command (keeping the same volume)
```

---

## For developers

### Build image locally

```bash
docker build -t regent .

docker run --rm -p 20128:20128 \
  -e INITIAL_PASSWORD='pick-a-real-password' \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -v regent-data:/app/data \
  regent
```

The Dockerfile uses the official Alpine and npm registries by default. Regional mirrors can be supplied when needed:

```bash
docker build \
  --build-arg ALPINE_MIRROR=mirrors.aliyun.com \
  --build-arg NPM_REGISTRY=https://registry.npmmirror.com/ \
  -t regent .
```

### Publish (automatic via CI)

Push a Docker-safe semver git tag `vX.Y.Z` (or a prerelease such as `vX.Y.Z-rc.1`) → GitHub Actions builds `linux/amd64` and `linux/arm64` on native runners, health-checks each platform image, verifies the resulting manifest and `/api/health`, then publishes:

- `ghcr.io/leon-marzahn/regent:X.Y.Z`, `:X.Y`, `:X`, and `:latest` (for stable releases on the highest major)

The `v` prefix is used only for the git tag; image tags omit it. A stable tag push on the current major promotes `latest`; support-branch backports move only that major's tags, and prereleases publish only their numbered tag unless `promote_latest` is explicitly enabled. Promotion happens only after both native platform builds, both platform health checks, manifest inspection, and the resolved-manifest smoke test succeed.

The workflow rejects SemVer build metadata such as `v102.9.0+build.7` because the `+` form is not a valid Docker image tag. The git tag and both `package.json` versions (`package.json` and `cli/package.json`) must match exactly.

```bash
# Prepare release commit and tag (recommended)
vp run release 102.9.0
git push && git push origin v102.9.0
```

To republish or roll back an existing tag, run the `Build and Push Docker Image` workflow manually with `release_tag` (for example `v102.9.0`) and `promote_latest: false` (set `promote_latest: true` only for a deliberate rollback or recovery of `latest`). Recovery runs keep the selected tag's application source while using the Dockerfile from the workflow revision. Pushing a git tag does not automatically create a GitHub Release; see [`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml) and [`docs/UPDATES.md`](docs/UPDATES.md) for the full release and tag policy.

Numbered image tags are mutable because a republish can replace their manifest. For a deployment that must be immutable, pin the image digest instead:

```bash
docker pull ghcr.io/leon-marzahn/regent@sha256:<verified-digest>
```

GHCR publishing uses the workflow's `GITHUB_TOKEN` with package write permission; no extra secrets are needed. Optional repository variables `ALPINE_MIRROR` and `NPM_REGISTRY` override the default package mirrors used by the CI Docker build.

Workflow: `.github/workflows/docker-publish.yml`
