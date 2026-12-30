# ORB Production Quickstart

Complete guide for deploying ORB in production, configuring every `.env` variable, putting TLS in front of it, and optionally extracting Star Citizen game data for the map views.

> **Pre-release:** The desktop client/overlay, relay, auth, and **Flat fleet view** work today. The **3D Starmap / Map view**, **Detailed POI view**, and `sc-map-builder` pipeline are still in progress, waiting on full 3D position data in Star Citizen Telemetry.

---

## 1. Prerequisites

- A Linux server (or host) with **Docker** and **Docker Compose v2**.
- A **domain name** pointing to your server (e.g. `https://orb.example.org`).
- A **TLS reverse proxy** (Caddy, Nginx, Traefik, Cloudflare Tunnel, etc.) in front of port `80` with **HTTP/2** support for gRPC.
- Either a **Discord application** (for Discord OAuth2) or an **OAuth2/OIDC provider** (Keycloak, Authentik, Authelia, GitHub, etc.).
- *(Optional, for map views)* A local licensed copy of Star Citizen (`Data.p4k`), **Node.js ≥ 20**, and [`starbreaker.exe`](tools/sc-map-builder/README.md) or `scdatatools` / `cgf-converter`.

---

## 2. Deploy with Docker Compose

```bash
git clone https://github.com/filliravaz/ORB.git
cd ORB
cp .env.example .env
```

Edit `.env` using the full reference below, then start the stack:

```bash
docker compose up -d
```

This starts three containers from the published GHCR images:

- `postgres` (`postgres:17-alpine`) — database, internal only.
- `server` (`ghcr.io/filliravaz/orb-server:${ORB_TAG}`) — .NET 10 HTTP/WebSocket (`:8080`) and gRPC (`:5001`) server, bound to `127.0.0.1` by default.
- `web` (`ghcr.io/filliravaz/orb-web:${ORB_TAG}`) — Caddy (distroless `scratch` image) serving the React dashboard, `/api/`, `/ws/`, `/grpc/`, `/orb.relay.v1.RelayService/`, and optional `/map-assets/` on port `80`.

Verify health:

```bash
docker compose ps
docker compose logs -f server
```

---

## 3. Full `.env` Reference

All variables live in `.env` next to [docker-compose.yml](docker-compose.yml).

### Image & Database

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `ORB_TAG` | `latest` | No | GHCR image tag for `orb-server` and `orb-web` (e.g. `latest`, `v1.2.3`). |
| `POSTGRES_DB` | `orb` | No | PostgreSQL database name. |
| `POSTGRES_USER` | `orb` | No | PostgreSQL username. |
| `POSTGRES_PASSWORD` | *(empty)* | **Yes** | Database password. Generate a long random string **before first start**. Changing it later does not update an existing database volume. *(Installs created with the old dev default must keep `orb_dev_password` until changed inside PostgreSQL.)* |

### Server & Networking

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `ASPNETCORE_ENVIRONMENT` | `Production` | No | Keep `Production` in production. Enables strict auth checks and disables `/api/dev/login`. |
| `Server__HttpPort` | `8080` | No | Internal HTTP/WebSocket port on `orb-server`. Also passed to `orb-web` as `ORB_HTTP_PORT`. |
| `Server__GrpcPort` | `5001` | No | Internal gRPC port on `orb-server`. Also passed to `orb-web` as `ORB_GRPC_PORT`. |
| `Server__PublicGrpcAddress` | `/grpc` | No | Address shown in the web dashboard for pilots to copy into the desktop client. Accepts a full URL, a bare port (`:8443`), or a path (`/grpc` when proxied through `orb-web`). |
| `Server__AllowPlaintextGrpcBehindProxy` | `true` | No | Allows plaintext h2c gRPC between `orb-web` (Caddy) and `orb-server:5001`. Set `false` only if you terminate TLS directly on `orb-server`. |
| `Server__TlsCertificatePath` | *(empty)* | Only for direct gRPC TLS | Path inside the `server` container to a `.pfx` certificate mounted via `./certs` (e.g. `/app/certs/orb.pfx`). |
| `Server__TlsCertificatePassword` | *(empty)* | Only for direct gRPC TLS | Password for the `.pfx` certificate above. |
| `ORB_GRPC_BIND` | `127.0.0.1` | No | Host interface binding for port `5001`. Leave `127.0.0.1` when proxying through `web`. Set `0.0.0.0` only when exposing direct gRPC TLS. |
| `Server__TrustedProxies` | `172.16.0.0/12` | No | Comma-separated proxy IPs or CIDRs trusted to set `X-Forwarded-For` / `X-Forwarded-Proto`. Default covers Docker bridge networks. On shared/multi-tenant hosts, narrow this to your reverse proxy's exact IP/subnet. If your TLS proxy runs outside Docker's default subnet, add its IP/CIDR. |
| `Auth__FrontendBaseUrl` | `http://localhost` | **Yes** | Exact public origin users open in the browser (e.g. `https://orb.example.org`, no trailing slash). WebSocket connections (`/ws/*`) are rejected from any other origin. |
| `Server__AllowedOrigins__0` | `Auth__FrontendBaseUrl` | No | Override allowed origin for CORS/WebSockets if it differs from `Auth__FrontendBaseUrl`. |

### Discord OAuth2

Set `Auth__Discord__Enabled=false` to hide and disable Discord login entirely.

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `Auth__Discord__Enabled` | `true` | No | Enable or disable Discord login. |
| `Auth__Discord__ClientId` | *(empty)* | If enabled | Discord application Client ID. |
| `Auth__Discord__ClientSecret` | *(empty)* | If enabled | Discord application Client Secret. |
| `Auth__Discord__RedirectUri` | `http://localhost:8080/api/auth/callback/discord` | If enabled | Must match the Discord Developer Portal redirect URI exactly: `https://orb.example.org/api/auth/callback/discord`. |
| `Auth__Discord__GuildId` | *(empty)* | **Yes** (in Production) | Discord server (guild) ID. Production **refuses to start** when `ClientId` is set without `GuildId`, so random Discord accounts cannot log in. |
| `Auth__Discord__VerifiedRoleId` | *(empty)* | No | Optional Discord role ID required to access the dashboard. |
| `Auth__Discord__AdminRoleId` | *(empty)* | No | Optional Discord role ID that grants admin access (user management, recordings/replay, settings). |

### External OAuth2 / OIDC Provider

Optional pluggable SSO (Keycloak, Authentik, Authelia, GitHub, Google, etc.). Can be used alone or alongside Discord.

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `Auth__External__Enabled` | `false` | No | Enable or disable external OAuth2/OIDC login. |
| `Auth__External__Name` | `SSO` | No | Label shown on the login button. |
| `Auth__External__ProviderKey` | `External` | No | Internal identifier stored with user accounts. Do not change after users sign in. |
| `Auth__External__AuthorizeUrl` | *(empty)* | If enabled | Provider authorization endpoint URL. |
| `Auth__External__TokenUrl` | *(empty)* | If enabled | Provider token exchange endpoint URL. |
| `Auth__External__UserInfoUrl` | *(empty)* | If enabled | Provider userinfo endpoint URL. |
| `Auth__External__ClientId` | *(empty)* | If enabled | OAuth2 Client ID. |
| `Auth__External__ClientSecret` | *(empty)* | If enabled | OAuth2 Client Secret. |
| `Auth__External__RedirectUri` | `http://localhost:8080/api/auth/callback/external` | If enabled | Must match your provider config: `https://orb.example.org/api/auth/callback/external`. |
| `Auth__External__Scopes` | `openid profile email` | No | Space-separated OAuth2 scopes requested on login. |
| `Auth__External__SubjectClaim` | `sub` | No | Userinfo JSON claim for unique user ID. |
| `Auth__External__CallsignClaim` | `preferred_username` | No | Userinfo JSON claim for default pilot callsign. |
| `Auth__External__UsernameClaim` | `preferred_username` | No | Userinfo JSON claim for display username. |
| `Auth__External__AvatarClaim` | `picture` | No | Userinfo JSON claim for avatar URL. |
| `Auth__External__RolesClaim` | `roles` | No | Userinfo JSON claim containing role list/value. |
| `Auth__External__VerifiedRoleValue` | *(empty)* | **Yes** (unless `AllowAnyAccount=true`) | Role value inside `RolesClaim` required to sign in. Production **refuses to start** without it unless `AllowAnyAccount=true`. |
| `Auth__External__AdminRoleValue` | *(empty)* | No | Role value inside `RolesClaim` that grants admin access. |
| `Auth__External__AllowAnyAccount` | `false` | No | Set `true` only if every account in your external provider should be allowed to log in. |

### Desktop Client Tokens

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `Auth__MaxDaysSinceLogin` | `30` | No | Desktop client relay tokens stop working if the pilot has not signed into the web dashboard within this many days. Set `0` to disable expiry checks. |

### Web Dashboard

| Variable | Default | Required | Description |
| --- | --- | --- | --- |
| `MAP_ASSETS_URL` | `/map-assets` | No | Base URL or relative path where the frontend loads map asset packs. Injected at container startup into `/config.json`. Keep `/map-assets` when using the Docker volume mount; set an HTTPS URL when hosting on S3/R2/MinIO. |

---

## 4. Minimal Production `.env` Example (Discord)

```dotenv
ORB_TAG=latest

POSTGRES_DB=orb
POSTGRES_USER=orb
POSTGRES_PASSWORD=replace-with-a-long-random-password

ASPNETCORE_ENVIRONMENT=Production
Server__PublicGrpcAddress=/grpc
Server__AllowPlaintextGrpcBehindProxy=true
Server__TrustedProxies=172.16.0.0/12
Auth__FrontendBaseUrl=https://orb.example.org

Auth__Discord__Enabled=true
Auth__Discord__ClientId=123456789012345678
Auth__Discord__ClientSecret=your-discord-client-secret
Auth__Discord__RedirectUri=https://orb.example.org/api/auth/callback/discord
Auth__Discord__GuildId=987654321098765432
Auth__Discord__VerifiedRoleId=
Auth__Discord__AdminRoleId=112233445566778899

Auth__MaxDaysSinceLogin=30
MAP_ASSETS_URL=/map-assets
```

---

## 5. Reverse Proxy & TLS

### Option A: Proxy everything through port `80` (recommended)

Put a TLS-terminating proxy with HTTP/2 enabled in front of `http://127.0.0.1:80`. The `web` container's Caddy ([web/Caddyfile](web/Caddyfile)) already handles HTTP, WebSockets (`/ws/`), gRPC (`/grpc/` and `/orb.relay.v1.RelayService/`), and map assets (`/map-assets/`).

Forward **every path** to the `web` container.

> **Important:** The desktop client ignores the path portion of the server address and calls `/orb.relay.v1.RelayService/` directly. If your proxy uses an explicit path allowlist, include **both**:
> - `/orb.relay.v1.RelayService/`
> - `/grpc/`
> - `/api/`
> - `/ws/`

**Caddy example:**
```caddy
orb.example.org {
    reverse_proxy 127.0.0.1:80
}
```

**Nginx upstream example:**
```nginx
server {
    listen 443 ssl http2;
    server_name orb.example.org;

    ssl_certificate     /etc/letsencrypt/live/orb.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/orb.example.org/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:80;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;
    }

    location /orb.relay.v1.RelayService/ {
        grpc_pass grpc://127.0.0.1:80;
        grpc_read_timeout 1h;
        grpc_send_timeout 1h;
        client_max_body_size 0;
        grpc_set_header Host $host;
        grpc_set_header X-Real-IP $remote_addr;
        grpc_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        grpc_set_header X-Forwarded-Proto $scheme;
    }
}
```

### Option B: Expose gRPC directly on port `5001` with TLS

Use this only if your reverse proxy cannot forward HTTP/2 gRPC:

1. Place your `.pfx` certificate in `./certs/` (e.g. `./certs/orb.pfx`).
2. Update `.env`:
   ```dotenv
   ORB_GRPC_BIND=0.0.0.0
   Server__PublicGrpcAddress=:5001
   Server__AllowPlaintextGrpcBehindProxy=false
   Server__TlsCertificatePath=/app/certs/orb.pfx
   Server__TlsCertificatePassword=your-pfx-password
   ```
3. Open TCP port `5001` in your firewall and run `docker compose up -d`.

---

## 6. Extract & Host Map Data (`map-assets/`)

> **Legal notice:** ORB never bundles, distributes, or hosts Star Citizen game assets. Do not commit `.p4k`, `.dds`, `.cgf`, extracted files, or `map-assets/` to Git (`.gitignore` already excludes them). Without a `map-assets/` pack, ORB falls back to its built-in synthetic demo system and POI.

Full CLI documentation lives in [tools/sc-map-builder/README.md](tools/sc-map-builder/README.md).

### Step 1: Install builder dependencies

On the machine that has your licensed Star Citizen installation (**Node.js ≥ 20**):

```powershell
cd tools/sc-map-builder
npm install

# Optional: only needed for --textures low|standard or --planet-res 512|2048
npm install --no-save sharp
```

Geometry-only holo/clay packs (`--textures none`) work without `sharp`.

### Step 2: Create a staging directory

```powershell
node src/build-pack.mjs --init-template C:\orb-staging
```

This creates empty `universe/`, `planets/`, `pois/`, and `raw-modules/` directories.

### Step 3: Extract data from `Data.p4k`

You can use either the automated StarBreaker orchestrator or manual community tools (`scdatatools` / `unp4k` / `cgf-converter`).

**Automated workflow (`extract-starbreaker.mjs`):**

Preview all commands first with `--dry-run`:

```powershell
node src/extract-starbreaker.mjs --dry-run `
  --p4k "D:\RSI\StarCitizen\LIVE\Data.p4k" `
  --starbreaker "C:\tools\starbreaker.exe" `
  --staging "C:\orb-staging" `
  --socpaks "covalexshippinghub,newbabbage" `
  --textures low `
  --lods
```

Run extraction and build:

```powershell
npm run extract -- --steps universe,planets,atmo,terrain,pois,textures,build `
  --p4k "D:\RSI\StarCitizen\LIVE\Data.p4k" `
  --starbreaker "C:\tools\starbreaker.exe" `
  --staging "C:\orb-staging" `
  --output ..\..\map-assets `
  --socpaks "covalexshippinghub,newbabbage" `
  --game-version "4.0-custom" `
  --textures low `
  --planet-res 512 `
  --lods
```

*(Note: StarBreaker outputs raw terrain files only. Converting them into `terrain/index.json` + `<body>_<hash>.bin` requires an operator conversion step.)*

**Manual / individual stages:**
- **Universe JSON (`universe/<system-id>.json`):** Run `compile-universe.mjs` against staged `starmap` DataForge records, `global.ini`, and system/body `.socpak` files:
  ```powershell
  node src/compile-universe.mjs `
    --staging C:\orb-staging `
    --output C:\orb-staging `
    --report-coverage C:\orb-staging\audit\universe-coverage.json
  ```
- **Textures on exported `.glb` modules:** `starbreaker.exe socpak export` stores `.tif` paths in metadata rather than embedding bitmaps. Embed them before compiling with `--textures low|standard`:
  ```powershell
  node src/embed-textures.mjs `
    --p4k "D:\RSI\StarCitizen\LIVE\Data.p4k" `
    --starbreaker "C:\tools\starbreaker.exe" `
    --in-place `
    C:\orb-staging\raw-modules\station\*.glb
  ```
- **Planet textures:** Convert equirectangular `.dds` maps to `.png`, `.jpg`, or `.webp` inside `C:\orb-staging\planets\` (`.dds` files are skipped with a warning).
- **Whole-universe POI models (`export-pois.mjs`):** Extracts all container `.socpak` files (~4 GB) and exports shared models once (needs `sharp`; resumable via `export-cache/`):
  ```powershell
  & $starbreaker p4k extract --p4k $p4k -o C:\orb-staging\p4k --regex '(?i)^Data\\ObjectContainers\\.*\.socpak$'
  node src/export-pois.mjs --staging C:\orb-staging --p4k $p4k --starbreaker $starbreaker --skip ..\..\map-assets\catalog.json
  ```

### Step 4: Compile & validate the pack

**Fast holo / clay pack (recommended, ~1–4 MB per POI, no `sharp` needed):**

```powershell
node src/build-pack.mjs `
  --input C:\orb-staging `
  --output ..\..\map-assets `
  --game-version "4.0-custom" `
  --textures none
```

**Or textured pack (requires `sharp`):**

```powershell
node src/build-pack.mjs `
  --input C:\orb-staging `
  --output ..\..\map-assets `
  --game-version "4.0-custom" `
  --tiers universe,planets,pois `
  --textures low `
  --planet-res 512
```

**Validate before uploading/deploying** (exits non-zero on any missing/broken file):

```powershell
node src/build-pack.mjs --validate ..\..\map-assets
```

### Step 5: Host the compiled pack

Choose one of three options:

1. **Same-origin Docker mount (simplest):** Copy the compiled `map-assets/` folder into `./map-assets` next to `docker-compose.yml`. It is already mounted read-only into `orb-web` at `/srv/map-assets`. Keep `MAP_ASSETS_URL=/map-assets`. Caddy automatically sets `no-cache` on `catalog.json` and 1-year `immutable` caching on hashed files under `modules/` and `terrain/`.
   - To restrict map assets to logged-in users, add Caddy `forward_auth` rules pointing to `http://orb-server:8080/api/auth/me` (example in [tools/sc-map-builder/README.md](tools/sc-map-builder/README.md#option-a-docker-read-only-mount-same-origin)).
2. **External S3 / Cloudflare R2 / MinIO bucket:** Upload `map-assets/` with CORS allowing your `Auth__FrontendBaseUrl` origin (`Cache-Control: public, max-age=31536000, immutable` on `modules/*.glb` and `no-cache` on `catalog.json`), then set in `.env`:
   ```dotenv
   MAP_ASSETS_URL=https://assets.example.org/orb-map-assets
   ```
   Restart `web`: `docker compose up -d web`.
3. **Zero-host local folder (browser only):** Do not upload anything. In the dashboard's **Detailed** view, click **Load Local Folder** and pick your local `map-assets/` directory.

---

## 7. Onboarding Pilots

1. Pilots open `https://orb.example.org` and sign in with Discord (or your SSO provider).
2. In the dashboard, they generate a **relay token**.
3. They download the [desktop client](https://github.com/filliravaz/ORB/releases) (`orb-client-*-windows-x64.zip` or `orb-client-*-linux-x64.tar.gz`).
4. In the client's **Account** section, they paste their server address and relay token.
5. With Star Citizen running in *Borderless Windowed* mode, the client connects to `127.0.0.1:2942`, relays throttled telemetry, and appears on the fleet grid.

---

## 8. Operations & Upgrades

**Persistent Docker volumes** (defined in [docker-compose.yml](docker-compose.yml)):
- `orb_pgdata` — PostgreSQL database.
- `orb_recordings` — recorded telemetry sessions.
- `orb_settings` — legal/server settings (`/app/settings/legal-settings.json`).
- `orb_dataprotection` — ASP.NET DataProtection keys (keeps user sessions valid across container recreations).

**Upgrading ORB:**
```bash
# Optionally update ORB_TAG in .env, then:
docker compose pull
docker compose up -d
```
`server` has a `40s` `stop_grace_period` so active recordings flush cleanly on restart.

**Quick backup of PostgreSQL:**
```bash
docker compose exec -T postgres pg_dump -U orb orb > orb-backup.sql
```
