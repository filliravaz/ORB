mod config;
mod hotkeys;
mod i18n;
mod proto;
mod relay_client;
mod fetcher;
mod state;
mod store;
mod throttler;
mod tray;
mod ui;
mod win32_overlay;

use std::sync::{Arc, Mutex, RwLock};

use eframe::egui;
use tokio::sync::{mpsc, watch};

use crate::config::ClientConfig;
use crate::hotkeys::HotkeyAction;
use crate::store::Store;
use crate::ui::theme;
use crate::ui::OrbHudApp;
use crate::proto::orb::relay::v1::{
    AlertKind, ClientPacket, FleetComms, TelemetryProfile, client_packet,
};
use crate::state::{AlertItem, AppSurface, HudState, SharedHudState, SharedTelemetryProfile, now_ms};
use crate::throttler::TelemetryThrottler;

fn main() -> eframe::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    // S2: the SQLite store is the source of truth; the TOML is migrated once.
    let store = match Store::open() {
        Ok(s) => Arc::new(Mutex::new(s)),
        Err(err) => {
            tracing::error!("Failed to open store: {err}");
            Arc::new(Mutex::new(Store::open_at(&store::db::exe_dir().join("orb.db")).unwrap()))
        }
    };
    {
        let guard = store.lock().unwrap();
        match store::migrate_from_toml(&guard) {
            Ok(true) => tracing::info!("Migrated orb-client.toml into the store"),
            Ok(false) => {}
            Err(err) => tracing::warn!("Store migration failed: {err}"),
        }
    }
    let config = ClientConfig::bootstrap(&store.lock().unwrap());

    // S8: the live telemetry profile. Seeded with the local default + the
    // bootstrap callsign; the relay loop overwrites it as the server pushes
    // profiles, and the throttler / UI / hotkeys all read from this one Arc.
    let mut prof = TelemetryProfile::client_default();
    prof.callsign = config.callsign.clone();
    let profile: SharedTelemetryProfile = Arc::new(RwLock::new(prof));

    // S13: start on the Client UI surface so a window is visible on launch.
    let hud_state: SharedHudState = Arc::new(Mutex::new(HudState {
        surface: AppSurface::ClientUi,
        ..Default::default()
    }));

    let (relay_tx, relay_rx) = mpsc::channel::<ClientPacket>(128);
    let (passphrase_tx, passphrase_rx) = mpsc::unbounded_channel::<String>();
    let (egui_ctx_tx, egui_ctx_rx) = watch::channel::<Option<egui::Context>>(None);
    // Effective relay bearer: seeded from the bootstrap config (env ORB_TOKEN >
    // store secret); the Account card pushes pasted tokens / "" here to force a
    // relay reconnect.
    let (relay_token_tx, relay_token_rx) = watch::channel(config.auth_token.clone());
    let (hotkey_tx, mut hotkey_rx) = mpsc::unbounded_channel::<HotkeyAction>();

    // Lightweight Tokio runtime for gRPC streams & hotkey dispatch
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("failed to build Tokio runtime");

    // 1. Spawn local Star Citizen gRPC reader + 5 Hz / 1 Hz throttler
    {
        let throttler = TelemetryThrottler::new(
            Arc::clone(&profile),
            Arc::clone(&hud_state),
            relay_tx.clone(),
        );
        rt.spawn(fetcher::sc_stream::run_sc_telemetry_loop(
            config.sc_grpc_addr.clone(),
            config.sc_passphrase.clone(),
            config.mock_sc,
            Arc::clone(&hud_state),
            throttler,
            egui_ctx_rx.clone(),
            passphrase_rx,
        ));
    }

    // 2. Spawn remote ORB Relay gRPC-over-TLS bidirectional stream
    rt.spawn(relay_client::run_relay_loop(
        config.clone(),
        Arc::clone(&hud_state),
        Arc::clone(&profile),
        relay_rx,
        egui_ctx_rx.clone(),
        relay_token_rx,
    ));

    // 3. Spawn global Win32 hotkey listener + handler task
    let hotkey_handle = hotkeys::spawn_hotkey_listener(config.hotkeys.clone(), hotkey_tx);
    {
        let hud_state = Arc::clone(&hud_state);
        let relay_tx = relay_tx.clone();
        let egui_ctx_rx = egui_ctx_rx.clone();
        let profile = Arc::clone(&profile);
        rt.spawn(async move {
            while let Some(action) = hotkey_rx.recv().await {
                let ts = now_ms();
                match action {
                    HotkeyAction::ToggleInteract => {
                        let mut guard = hud_state.lock().unwrap();
                        guard.interactive = !guard.interactive;
                        drop(guard);
                        // Re-run the overlay's min-size enforcement immediately so
                        // locking/unlocking never leaves a sub-min window.
                        if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
                            ctx.request_repaint();
                        }
                    }
                    HotkeyAction::ToggleHud => {
                        let mut guard = hud_state.lock().unwrap();
                        guard.visible = !guard.visible;
                    }
                    HotkeyAction::ToggleSettings => {
                        let mut guard = hud_state.lock().unwrap();
                        guard.surface = match guard.surface {
                            AppSurface::Overlay => AppSurface::ClientUi,
                            AppSurface::ClientUi => AppSurface::Overlay,
                        };
                    }
                    HotkeyAction::CallForHelp => {
                        let ship = {
                            let mut guard = hud_state.lock().unwrap();
                            let ship = guard.telemetry.ship_name.clone();
                            guard.push_alert(AlertItem {
                                alert_id: format!("local-{ts}"),
                                sender: profile.read().unwrap().callsign.clone(),
                                kind: AlertKind::Help,
                                message: i18n::t("common.comms_help").to_string(),
                                acked_by: Vec::new(),
                                received_at: std::time::Instant::now(),
                            });
                            ship
                        };
                        // COMMS is a telemetry category: skip the relay send when blacklisted.
                        if !profile.read().unwrap().is_comms_disabled() {
                            let _ = relay_tx.try_send(ClientPacket {
                                timestamp_ms: ts,
                                payload: Some(client_packet::Payload::Comms(FleetComms {
                                    kind: AlertKind::Help as i32,
                                    message: i18n::t("common.comms_help").to_string(),
                                    target_alert_id: String::new(),
                                    ship_name: ship,
                                })),
                            });
                        }
                    }
                    HotkeyAction::AckAlert => {
                        let callsign = profile.read().unwrap().callsign.clone();
                        let maybe_ack = {
                            let mut guard = hud_state.lock().unwrap();
                            if let Some(alert_id) = guard.latest_unacked_alert_id(&callsign) {
                                guard.mark_acked(&alert_id, &callsign);
                                Some((alert_id, guard.telemetry.ship_name.clone()))
                            } else {
                                None
                            }
                        };
                        // COMMS is a telemetry category: skip the relay send when blacklisted.
                        if let Some((alert_id, ship)) = maybe_ack
                            && !profile.read().unwrap().is_comms_disabled()
                        {
                            let _ = relay_tx.try_send(ClientPacket {
                                timestamp_ms: ts,
                                payload: Some(client_packet::Payload::Comms(FleetComms {
                                    kind: AlertKind::Ack as i32,
                                    message: i18n::t("common.comms_ack").to_string(),
                                    target_alert_id: alert_id,
                                    ship_name: ship,
                                })),
                            });
                        }
                    }
                }
                if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
                    ctx.request_repaint();
                }
            }
        });
    }

    let native_options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title(i18n::t("window.title_settings"))
            .with_inner_size([720.0, 480.0])
            .with_position([24.0, 24.0])
            .with_decorations(true)
            // Always transparent: the Overlay surface relies on undrawn egui
            // areas being see-through. The Client UI paints its own opaque
            // background (see ui::client) so it still looks like a normal window.
            .with_transparent(true)
            .with_always_on_top()
            .with_mouse_passthrough(false)
            .with_taskbar(false),
        ..Default::default()
    };

    eframe::run_native(
        i18n::t("window.title_hud"),
        native_options,
        Box::new(move |cc| {
            // S11: apply the SC HUD theme once, before the first frame.
            cc.egui_ctx.set_visuals(theme::visuals());
            theme::apply_style(&cc.egui_ctx);
            Ok(Box::new(OrbHudApp::new(
                config,
                hud_state,
                profile,
                relay_tx,
                passphrase_tx,
                egui_ctx_tx,
                relay_token_tx,
                store,
                hotkey_handle,
            )))
        }),
    )
}
