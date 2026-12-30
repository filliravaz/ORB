<p align="center">
  <img src="assets/orb-logo.png" alt="ORB — Operational Relay Board" width="200" />
</p>

# ORB — Operational Relay Board

A live fleet dashboard and desktop overlay for Star Citizen organizations, self-hosted on your own server.

**[Download desktop client (Windows & Linux)](https://github.com/filliravaz/ORB/releases)** — grab `orb-client-*-windows-x64.zip` or `orb-client-*-linux-x64.tar.gz`.

**[Production Quickstart](QUICKSTART.md)** — full `.env` reference, reverse proxy/TLS setup, and map data extraction.

> **Pre-release:** The desktop client/overlay, relay, auth, and **Flat fleet view** work today. The **3D Starmap / Map view** and **Detailed POI view** are still in progress, waiting on full 3D position data in Star Citizen Telemetry.

---

## Features

- **Live fleet overview** — See your org or squad update in real time on the Flat fleet grid, with squad roles, automated alerts, and a pilot inspector.
- **Anti-cheat-safe overlay** — A borderless, click-through overlay that floats over Star Citizen (*Borderless Windowed* mode) with no game hooking. Drag and resize it, toggle mouse interaction with a hotkey, and your layout is saved automatically.
- **Light on your PC** — Native desktop client with no embedded browser. Targets ~15–30 MB RAM and near-0% idle CPU.
- **Contract & share splitting** — Divide contract payouts across crew members directly in the dashboard.
- **Session recording & replay** — Record operations on the server and scrub through them later from the replay drawer (admin access).
- **You control what you share** — Relay tokens are issued and revoked from the web dashboard, secrets are encrypted locally, and server-pushed telemetry profiles (update rates, field/category blacklists, callsign) require explicit pilot consent.
- **Private to your org** — Self-hosted with Discord guild and role verification by default, or plug in your own SSO provider (Keycloak, Authentik, Authelia, GitHub, etc.). Admin user management is built in.
- **Everyday desktop polish** — Rebindable global hotkeys, Windows system tray icon, and English / Italian localization.

### Work in progress
- **3D Starmap / Map view** and **Detailed POI view** (terrain, atmosphere, and local `map-assets/` packs), pending full 3D position data from Star Citizen Telemetry.

---

## Technical Details

### Architecture

```text
Star Citizen (local gRPC, 127.0.0.1:2942, 20–30 Hz)
  └─▶ client/   Rust + egui desktop app & overlay (SQLite, encrypted secrets)
        └─▶ bidirectional gRPC over TLS (/orb.relay.v1.RelayService/StreamRelay)
              └─▶ server/   .NET 10 + PostgreSQL (auth, throttling, recording)
                    └─▶ WebSockets (/ws/fleet, /ws/recordings/{id}/replay)
                          └─▶ web/   React + TypeScript + Vite dashboard
```

| Component | Stack | Role |
| --- | --- | --- |
| `client/` | Rust, `sc-telemetry-client` / `sc-telemetry-proto`, `tonic`, `egui` | Reads local Star Citizen telemetry, downsamples continuous data (default 5 Hz position, 1 Hz status; discrete events sent immediately), and renders the overlay without Tauri or WebView. |
| `server/` | .NET 10 (ASP.NET Core), PostgreSQL, EF Core | Authenticates Bearer relay tokens, handles Discord and external OAuth2/OIDC login, records async chunked telemetry with background GZip compression and crash recovery, and broadcasts live WebSocket updates. |
| `web/` | React, TypeScript, Vite | Fleetview dashboard (flat fleet grid, roles, alerts, inspector, contract splitting, recording/replay, token manager, admin panel). |
| `tools/` | Node.js, Rust CLI | `fake-telemetry.mjs` simulates pilots for local testing; `sc-map-builder/` builds `map-assets/` packs for the WIP map views ([docs](tools/sc-map-builder/README.md)). |

**Desktop client internals:**
- Overlay uses an external borderless Win32 window (`WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT`) with no DirectX or Vulkan hooking.
- Local SQLite database at `%APPDATA%\orb\orb.db` stores encrypted relay tokens and the Star Citizen telemetry passphrase.
- Environment overrides (`ORB_TOKEN`, `ORB_SERVER_ADDR`, `ORB_MOCK_SC`, etc.) support headless and CI runs.
- Event-driven rendering keeps idle CPU near 0%.

### Local Development

**1. Relay server**
```bash
cp server/.env.example server/.env
docker compose -f server/docker-compose.yml --env-file server/.env up --build
```
Listens on HTTP `:8080`, gRPC `:5001`, and local PostgreSQL `:5432`. Development only — does not start the web container.

**2. Web dashboard**
```bash
cd web
npm install
npm run dev
```
Runs at `http://localhost:5173`.

**3. Simulated telemetry (optional)**

With the server running in Development mode, logs in simulated pilots via `/api/dev/login` and streams fake telemetry over gRPC (zero dependencies):
```bash
node tools/fake-telemetry.mjs
```

**4. Desktop client**

Requires `protoc` on `PATH` (or via `PROTOC`) to compile the Star Citizen SDK `.proto` files: `winget install Google.Protobuf` on Windows, `sudo apt install protobuf-compiler` on Debian/Ubuntu.
```bash
cd client
cargo run --release
```

### Self-Hosting (Docker)

```bash
cp .env.example .env   # fill in required values
docker compose up -d
```

Pulls prebuilt GHCR images (`orb-server`, `orb-web`) with `postgres:17-alpine`. For the full `.env` reference, reverse proxy/TLS setup, and game data extraction for the map views, see **[QUICKSTART.md](QUICKSTART.md)**.

| Variable | Notes |
| --- | --- |
| `POSTGRES_PASSWORD` | Required. Installs created with the old default must keep `orb_dev_password` until changed inside PostgreSQL. |
| `Auth__FrontendBaseUrl` | Browser origin for the dashboard. Live WebSocket updates are only accepted from this origin. |
| `Auth__Discord__*` | `ClientId`, `ClientSecret`, `RedirectUri`, and `GuildId`. Production refuses to start when Discord login has no guild. `AdminRoleId` grants admin access. |
| `Auth__External__VerifiedRoleValue` | Required in Production when External OAuth2/OIDC login is enabled, unless `Auth__External__AllowAnyAccount=true`. |
| `Auth__MaxDaysSinceLogin` | Optional, default `30`. Client tokens stop working if the pilot has not signed in to the dashboard for that many days (`0` disables). |

**TLS & gRPC routing:** Put a TLS reverse proxy in front of port `80` and forward every path to the web container. The desktop client calls `/orb.relay.v1.RelayService/` directly (ignoring any path on the configured address), so a proxy with an explicit path allowlist must forward both `/orb.relay.v1.RelayService/` and `/grpc/`.

Port `5001` is bound to `127.0.0.1` by default. To expose gRPC directly with your own certificate instead, put a `.pfx` in `./certs`, set `ORB_GRPC_BIND=0.0.0.0`, configure the TLS settings in `.env`, and set `Server__PublicGrpcAddress` (e.g. `:5001`).

### Repository Layout

```text
ORB/
├── assets/              # Brand logos and icons (all rights reserved)
├── client/              # Rust desktop app and overlay (tonic + egui)
├── LICENSES/            # Vendored Star Citizen SDK license and notice
├── proto/               # Shared .proto definitions (client <-> server)
├── server/              # .NET 10 relay server, EF Core, recording
├── tools/               # fake-telemetry.mjs and sc-map-builder CLI (WIP)
├── web/                 # Fleetview dashboard (React + Vite)
├── .env.example         # Self-hosting configuration template
└── docker-compose.yml   # Production GHCR deployment
```

---

## License

- **Source code:** [GNU Affero General Public License v3.0 (AGPLv3)](LICENSE) with a **Section 7 Linking Exception** for the Star Citizen SDK crates ([LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md)).
- **Star Citizen SDK crates:** `sc-telemetry-client`, `sc-telemetry-proto`, and `sc-telemetry-mock` are copyright Cloud Imperium Games and remain under the Star Citizen Developer Terms and Licence ([license](LICENSES/STAR-CITIZEN-SDK-LICENSE.txt), [notice](LICENSES/STAR-CITIZEN-SDK-NOTICE.txt)).
- **Third-party libraries:** their licenses ship as `THIRD-PARTY-NOTICES.txt` in the client archives and the server image ([server list](server/THIRD-PARTY-NOTICES.txt)), and at `/third-party-licenses.txt` on the dashboard. The solar-time calibration data comes from [VerseTime](https://github.com/dydrmr/VerseTime) (GPL-3.0).
- **Brand assets:** The **ORB** / **Operational Relay Board** name, logo, and associated assets (including `assets/` and `web/public/`) are excluded from AGPLv3. **All rights reserved.**
- **Affiliation:** Independent, unofficial community project. Not endorsed or supported by Roberts Space Industries or Cloud Imperium Games.
