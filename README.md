<p align="center">
  <img src="assets/orb-logo.png" alt="ORB — Operational Relay Board" width="240" />
</p>

# ORB — Operational Relay Board

A lightweight, self-hosted Star Citizen telemetry system split into a Rust desktop client, a .NET 10 relay server, and a web-based Fleetview dashboard.

**[Download the latest desktop client (Windows & Linux)](https://github.com/filliravaz/ORB/releases)** — grab the `orb-client-*-windows-x64.zip` or `orb-client-*-linux-x64.tar.gz` archive from the newest release.

> **Pre-release status:** Core telemetry relay, auth, desktop overlay/client, and the **Flat fleet view** are functional. The **3D Map / Starmap view** and **Detailed POI view** (along with the `sc-map-builder` asset pipeline) are currently a **work in progress**, pending full 3D position data to be available in the Star Citizen Telemetry.

---

## Features & Architecture

### 1. Desktop Client & Overlay (`client/`)
* **Stack:** Rust with `sc-telemetry-client` / `sc-telemetry-proto` (from `cig-oss/starcitizen-sdk`), `tonic` (gRPC), and `egui` (immediate-mode GUI) — no Tauri or WebView.
* **Low overhead:** Targets ~15–30 MB RAM and near-0% idle CPU using event-driven rendering.
* **Anti-cheat-safe overlay:** External borderless Win32 window (`WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT`) with a toggleable interaction hotkey. No DirectX/Vulkan hooking (requires Star Citizen in *Borderless Windowed* mode). Draggable/resizable with persisted geometry.
* **Local storage & auth:** SQLite store (`%APPDATA%\orb\orb.db`) with encrypted secrets (relay token, SC telemetry passphrase). Environment overrides (`ORB_TOKEN`, `ORB_SERVER_ADDR`, `ORB_MOCK_SC`, etc.) work for headless/CI runs. Relay tokens are issued by the web dashboard and pasted into the client's Account section.
* **Telemetry throttling & profiles:** Reads the local Star Citizen gRPC stream (`127.0.0.1:2942`), downsamples continuous data (default **5 Hz** position / **1 Hz** status), and forwards discrete events immediately on change. Supports server-pushed per-pilot **TelemetryProfile** rules (rates, field/category blacklist, callsign) with explicit user consent.
* **UX:** Status/Settings UI with rebindable global hotkeys, EN/IT localization, and a Windows system tray icon.

### 2. Backend Relay Server (`server/`)
* **Stack:** .NET 10 (ASP.NET Core) + PostgreSQL (EF Core with migrations).
* **Protocols:**
  * *Star Citizen → Client:* Local gRPC (20–30 Hz).
  * *Client → Server:* Bidirectional gRPC over TLS (`/orb.relay.v1.RelayService/StreamRelay`) authenticated with Bearer relay tokens.
  * *Server → Browser:* WebSockets for live fleet updates (`/ws/fleet`) and admin replay playback (`/ws/recordings/{id}/replay`).
* **Authentication:** Discord OAuth2 with guild/role verification enabled by default, plus an optional pluggable **External OAuth2 / OIDC** provider (Keycloak, Authentik, Authelia, GitHub, etc.).
* **Recording:** Async chunked telemetry recording with background post-session GZip compression and crash recovery.

### 3. Fleetview Web Dashboard (`web/`)
* **Stack:** React, TypeScript, Vite.
* **Ready / Active views:** Flat fleet grid, squad roles, automated alerts, pilot inspector, contract/share splitting, recording drawer & replay scrubber, relay token manager, and admin user management.
* **Work in progress:** The **3D Starmap / Map view** and **Detailed POI view** (including terrain/atmosphere rendering and local `map-assets/` loading) are under active development and not yet feature-complete.

### 4. Developer Tools (`tools/`)
* `tools/fake-telemetry.mjs` — Zero-dependency Node.js script that logs in simulated pilots via `/api/dev/login` and streams fake telemetry over gRPC for local UI testing.
* `tools/sc-map-builder/` — CLI for preparing `map-assets/` packs used by the WIP map and detailed POI views (see [tools/sc-map-builder/README.md](tools/sc-map-builder/README.md)).

---

## Quick Start (Local Development)

### Backend (`server/`)
Copy the example environment file and configure your OAuth provider credentials:

```bash
cp server/.env.example server/.env
docker compose -f server/docker-compose.yml --env-file server/.env up --build
```

This file is for development: the web container is not included, and PostgreSQL is only reachable from this machine.

The server listens on HTTP `:8080` and gRPC `:5001`, with PostgreSQL on `:5432`.

### Web Dashboard (`web/`)
```bash
cd web
npm install
npm run dev
```

By default, the dev frontend runs at `http://localhost:5173`.

### Optional: Fake Telemetry Feeder
With the backend running in Development mode:

```bash
node tools/fake-telemetry.mjs
```

### Desktop Client (`client/`)
Building needs `protoc` on `PATH` (or its location in the `PROTOC` environment variable), because the Star Citizen SDK crate compiles `.proto` files: `winget install Google.Protobuf` on Windows, `sudo apt install protobuf-compiler` on Debian/Ubuntu.

```bash
cd client
cargo run --release
```

---

## Self-Hosting (Docker)

```bash
cp .env.example .env   # then fill it in
docker compose up -d
```

Set at least these values in `.env`:

* `POSTGRES_PASSWORD` — required. An install that ran with the old default must keep `orb_dev_password` here until the password is changed inside PostgreSQL.
* `Auth__FrontendBaseUrl` — the address people open in the browser. Live updates only work from there.
* `Auth__Discord__ClientId`, `ClientSecret`, `RedirectUri` and `Auth__Discord__GuildId` — the server refuses to start in Production when Discord login has no guild. `Auth__Discord__AdminRoleId` decides who is an admin.
* `Auth__External__VerifiedRoleValue` — only with External login: the server refuses to start in Production without it, unless `Auth__External__AllowAnyAccount=true` lets in every account of that provider.
* `Auth__MaxDaysSinceLogin` — optional, default `30`: client tokens stop working when the pilot has not signed in to the dashboard for that many days. `0` turns this off.

Put a TLS proxy in front of port 80 and forward every path: it serves both the dashboard and the desktop clients. The client ignores the path of the address it is given and calls `/orb.relay.v1.RelayService/` directly, so a proxy that only forwards selected paths needs both that one and `/grpc/`.

Port 5001 is only open on the machine itself. To expose it with a certificate instead, see `.env.example` and set `Server__PublicGrpcAddress` (e.g. `:5001`), or the dashboard keeps showing pilots the `/grpc` address.

---

## Repository Structure

```text
ORB/
├── assets/          # Brand logos & icons (all rights reserved)
├── client/          # Rust desktop app (tonic + egui) -> Release .exe
├── LICENSES/        # Vendored Star Citizen SDK license & notice
├── proto/           # Shared .proto definitions (client <-> server)
├── server/          # .NET 10 backend (gRPC TLS / WebSockets / PostgreSQL / Recording)
├── tools/           # Dev scripts (fake-telemetry.mjs) & sc-map-builder CLI (WIP)
└── web/             # Fleetview dashboard (React + Vite)
```

---

## License

* **Source Code:** Licensed under the **GNU Affero General Public License v3.0 (AGPLv3)** — see [LICENSE](LICENSE) — with an explicit **Section 7 Linking Exception** for the Star Citizen SDK crates; see [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md).
* **Star Citizen SDK Crates:** `sc-telemetry-client`, `sc-telemetry-proto`, and `sc-telemetry-mock` are copyright Cloud Imperium Games and remain governed by the **Star Citizen Developer Terms and Licence** — see [LICENSES/STAR-CITIZEN-SDK-LICENSE.txt](LICENSES/STAR-CITIZEN-SDK-LICENSE.txt) and [LICENSES/STAR-CITIZEN-SDK-NOTICE.txt](LICENSES/STAR-CITIZEN-SDK-NOTICE.txt).
* **Name & Logo:** The **ORB** / **Operational Relay Board** name, logo, and all associated brand assets (including files in `assets/` and `web/public/`) are **not** included under the AGPLv3 license. **All rights are reserved.**
* **Unofficial Project:** ORB is an independent, unofficial community project and is neither endorsed nor supported by Roberts Space Industries or Cloud Imperium Games.
