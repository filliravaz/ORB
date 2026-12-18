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
* **Anti-Cheat Safe Overlay:** Uses a standard external borderless window with Win32 flags (`WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT`) and a hotkey to toggle mouse interaction. No DirectX/Vulkan hooking (requires Star Citizen in *Borderless Windowed* mode).
* **Data Flow & Throttling:** Reads the local Star Citizen gRPC stream (`127.0.0.1:2942`, authenticated with the in-game telemetry passphrase), downsamples continuous telemetry (HP, shields, speed, altitude) to **5 Hz**, updates slower state at **1 Hz**, and sends discrete events (crimestat, ship changes, contracts, life/seat events) immediately on-change. Includes auto-reconnect (exponential backoff) and token-based authentication to the remote relay.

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
