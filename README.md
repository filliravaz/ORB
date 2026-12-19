<p align="center">
  <img src="assets/orb-logo.png" alt="ORB — Operational Relay Board" width="240" />
</p>

# ORB — Operational Relay Board

A lightweight Star Citizen telemetry system split into two parts:

* **In-game Client & HUD:** Ultra-lightweight desktop app that reads local telemetry and displays a minimal overlay for fleet-wide communications and alerts.
* **Remote Backend & Fleetview:** A restricted web dashboard for fleet management, ship tracking, crimestat monitoring, and automated contract/share splitting, featuring a Discord login system, allowing only users with a defined role on a server access.

---

## 1. Client Architecture (Desktop)

* **Stack:** **Rust** with `sc-telemetry-client` / `sc-telemetry-proto` (from `cig-oss/starcitizen-sdk`), `tonic` (gRPC), and `egui` (immediate-mode GUI) — no Tauri or WebView.
* **Performance:** Targets **15–30 MB RAM** and near-0% idle CPU. Uses event-driven rendering (redrawing only when new data arrives instead of a fixed 60/144 FPS loop).
* **Anti-Cheat Safe Overlay:** Uses a standard external borderless window with Win32 flags (`WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT`) and a hotkey to toggle mouse interaction. No DirectX/Vulkan hooking (requires Star Citizen in *Borderless Windowed* mode). The overlay is draggable by its header and resizable from a bottom-right grip; geometry persists across restarts.
* **Local state:** a SQLite store (`%APPDATA%\orb\orb.db`) is the source of truth for settings and secrets; secrets (relay token, SC passphrase) are encrypted at rest. Env overrides (`ORB_TOKEN`, `ORB_SERVER_ADDR`, `ORB_MOCK_SC`, …) win for CI/headless runs.
* **Login:** no browser OAuth in the client — the WebUI issues a relay token, which is pasted into the Client UI (Account card) and stored encrypted in SQLite; the relay reconnects on save.
* **Data Flow & Throttling:** Reads the local Star Citizen gRPC stream (`127.0.0.1:2942`, authenticated with the in-game telemetry passphrase), downsamples continuous telemetry to the server-driven rate (default **5 Hz** position / **1 Hz** status), and sends discrete events (crimestat, ship changes, contracts, life/seat events) immediately on-change. The server can push a per-pilot **TelemetryProfile** (rates + field/category blacklist + callsign); the client asks for consent before applying it. Includes auto-reconnect (exponential backoff) and Bearer relay-token authentication to the remote relay.
* **Client UI & i18n:** a decorated settings window (Status / Settings tabs, with an Account card) with rebindable global hotkeys, EN/IT localisation, and a Windows tray icon (left-click toggles overlay/settings, right-click menu offers Show overlay / Exit).

---

## 2. Backend & Web Dashboard (Fleetview)

* **Protocols:**
  * *Star Citizen → Client:* Local gRPC (20–30 Hz).
  * *Client → Remote Server:* Bidirectional gRPC over TLS (`5 Hz` `PositionUpdate` + `1 Hz` `StatusUpdate` + immediate discrete events & fleet comms), authenticated with frontend-issued Bearer relay tokens.
  * *Remote Server → Browser:* **WebSockets** (`/ws/fleet` live feed and `/ws/recordings/{id}/replay` playback for Admin users) streaming JSON snapshots and deltas.
* **Stack:** **.NET 10 (ASP.NET Core)** + **PostgreSQL (EF Core)**, pluggable OAuth2 authentication (Discord login + guild role verification by default), and async chunked telemetry recording with background post-session GZip compression.
* **UI Plan:** A 3D full Star Citizen Universe map (similar to [loot-verse.com/map](https://loot-verse.com/map/?game=live)) for fleet tracking, ship status, crimestat monitoring, replay scrubbing, and contract/share splitting.

---

## 3. Repository Structure

```text
ORB/
├── assets/         # Brand logos & icons (all rights reserved)
├── proto/          # .proto definitions (client <-> server)
├── client/         # Rust desktop app (tonic + egui) -> Release .exe
├── server/         # .NET 10 backend (gRPC TLS / WebSockets / PostgreSQL / Recording) -> Docker
└── web/            # Fleetview dashboard -> Docker / Static
```

---

## License

* **Source Code:** Licensed under the **GNU Affero General Public License v3.0 (AGPLv3)** — see [LICENSE](LICENSE) for details — with an explicit **Section 7 Linking Exception** for the Star Citizen SDK crates; see [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md).
* **Star Citizen SDK Crates:** `sc-telemetry-client`, `sc-telemetry-proto`, and `sc-telemetry-mock` are copyright Cloud Imperium Games and remain governed by the **Star Citizen Developer Terms and Licence** — see [LICENSES/STAR-CITIZEN-SDK-LICENSE.txt](LICENSES/STAR-CITIZEN-SDK-LICENSE.txt) and [LICENSES/STAR-CITIZEN-SDK-NOTICE.txt](LICENSES/STAR-CITIZEN-SDK-NOTICE.txt).
* **Name & Logo:** The **ORB** / **Operational Relay Board** name, logo, and all associated brand assets (including files in `assets/` and `web/public/`) are **not** included under the AGPLv3 license. **All rights are reserved.**
* **Unofficial Project:** ORB is an independent, unofficial community project and is neither endorsed nor supported by Roberts Space Industries or Cloud Imperium Games.
