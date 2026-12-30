#![cfg_attr(windows, windows_subsystem = "windows")]

mod config;
mod hotkeys;
mod i18n;
mod proto;
mod relay_client;
#[cfg(windows)]
mod settings_link;
mod fetcher;
mod state;
mod store;
mod throttler;
mod tray;
mod ui;
mod updater;
mod uri_link;
mod win32_hud;
mod win32_overlay;

use std::sync::{Arc, Mutex, RwLock};
use std::sync::atomic::Ordering;

use eframe::egui;
use tokio::sync::{mpsc, watch};

use crate::config::ClientConfig;
use crate::hotkeys::HotkeyAction;
use crate::proto::orb::relay::v1::{
    AlertKind, ClientPacket, FleetComms, TelemetryProfile, client_packet,
};
use crate::state::{HudState, SharedHudState, SharedTelemetryProfile, now_ms};
use crate::store::Store;
use crate::throttler::TelemetryThrottler;
use crate::tray::TrayCommands;
use crate::ui::OrbHudApp;
use crate::ui::theme;

fn main() -> eframe::Result<()> {
    let debug_mode = std::env::args().any(|a| a == "--debug");
    let settings_only = std::env::args().any(|a| a == "--settings");
    let open_settings_on_start = std::env::args().any(|a| a == "--open-settings");
    let incoming_uri = uri_link::find_uri_arg(std::env::args());
    if debug_mode {
        win32_overlay::alloc_debug_console();
        tracing_subscriber::fmt()
            .with_env_filter(
                tracing_subscriber::EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
            )
            .init();
        tracing::info!("ORB debug console enabled (--debug)");
    }

    // Keep the per-user `orb://` protocol handler registered for one-click setup.
    uri_link::register_protocol_handler();

    // S2: the SQLite store is the source of truth; the TOML is migrated once.
    let store = match Store::open() {
        Ok(s) => Arc::new(Mutex::new(s)),
        Err(err) => {
            tracing::error!("Failed to open store: {err}");
            Arc::new(Mutex::new(Store::open_at(&store::db::exe_dir().join("orb.db")).unwrap()))
        }
    };

    // If invoked via an `orb://connect?...` URI, stage it as a pending entry
    // in SQLite so the Control Center prompts the pilot for confirmation
    // before replacing the active relay address and token.
    let uri_staged = if let Some(raw_uri) = incoming_uri {
        match uri_link::parse_connect_uri(&raw_uri) {
            Ok(link) => match uri_link::stage_pending_connect(&store.lock().unwrap(), &link) {
                Ok(()) => {
                    tracing::info!("Staged pending orb://connect confirmation");
                    true
                }
                Err(err) => {
                    tracing::error!("Failed to stage orb:// URI: {err}");
                    false
                }
            },
            Err(err) => {
                tracing::warn!("Ignored invalid orb:// URI: {err}");
                false
            }
        }
    } else {
        false
    };

    // The `--settings` window is a child of the running instance, so it always starts.
    // When invoked via `orb://` while a daemon is already running, the store write
    // above triggers the daemon to open/focus the Control Center with the prompt.
    #[cfg(windows)]
    if !settings_only && !win32_hud::claim_single_instance() {
        return Ok(());
    }
    {
        let guard = store.lock().unwrap();
        match store::migrate_from_toml(&guard) {
            Ok(true) => tracing::info!("Migrated orb-client.toml into the store"),
            Ok(false) => {}
            Err(err) => tracing::warn!("Store migration failed: {err}"),
        }
    }
    let config = ClientConfig::bootstrap(&store.lock().unwrap());
    // Apply the saved locale before creating any window so titles match the
    // daemon's lookup title and the UI language from the first frame.
    let lang = store::settings::get_general(&store.lock().unwrap())
        .map(|g| g.lang)
        .unwrap_or_default();
    i18n::set_locale(if lang == "it" {
        i18n::Locale::It
    } else {
        i18n::Locale::En
    });

    // Live telemetry profile seeded with local defaults + bootstrap callsign.
    let mut prof = TelemetryProfile::client_default();
    prof.callsign = config.callsign.clone();
    let profile: SharedTelemetryProfile = Arc::new(RwLock::new(prof.clone()));

    // Start with both surfaces in a known visible state: Control Center opens
    // normally on launch; the HUD overlay is mounted as its own independent
    // viewport and starts visible (locked/click-through).
    let hud_state: SharedHudState = Arc::new(Mutex::new(HudState {
        visible: true,
        interactive: false,
        server_profile: prof,
        ..Default::default()
    }));
    // Apply persisted local blacklist overrides right away so the throttler
    // reflects the user's saved Settings choices immediately on launch.
    let saved = store::settings::get_telemetry(&store.lock().unwrap()).unwrap_or_default();
    state::set_local_blacklist(&hud_state, &profile, saved.disabled_fields, saved.disabled_categories);

    let tray_commands = Arc::new(TrayCommands::default());

    let (relay_tx, relay_rx) = mpsc::channel::<ClientPacket>(128);
    let (passphrase_tx, passphrase_rx) = mpsc::unbounded_channel::<String>();
    let (egui_ctx_tx, egui_ctx_rx) = watch::channel::<Option<egui::Context>>(None);
    let (relay_token_tx, relay_token_rx) = watch::channel(config.auth_token.clone());
    let (relay_addr_tx, relay_addr_rx) = watch::channel(config.server_grpc_addr.clone());
    let (sc_target_tx, sc_target_rx) = watch::channel((config.sc_grpc_addr.clone(), config.mock_sc));
    let (hotkey_tx, hotkey_rx) = mpsc::unbounded_channel::<HotkeyAction>();

    // Minimal single-worker Tokio runtime for the two lightweight gRPC streams.
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("failed to build Tokio runtime");

    // On Windows, default launch runs the ultra-lightweight native Win32
    // daemon + GDI layered HUD (0 OpenGL contexts, <20 MB RAM). Opening the
    // Control Center spawns `orb-client.exe --settings` on demand so GPU RAM
    // is completely freed when the settings window closes.
    #[cfg(windows)]
    if !settings_only {
        let open_settings_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let throttler = TelemetryThrottler::new(
            Arc::clone(&profile),
            Arc::clone(&hud_state),
            relay_tx.clone(),
        );
        rt.spawn(fetcher::sc_stream::run_sc_telemetry_loop(
            sc_target_rx,
            config.sc_passphrase.clone(),
            Arc::clone(&hud_state),
            throttler,
            egui_ctx_rx.clone(),
            passphrase_rx,
        ));
        rt.spawn(relay_client::run_relay_loop(
            config.clone(),
            Arc::clone(&hud_state),
            Arc::clone(&profile),
            relay_rx,
            egui_ctx_rx.clone(),
            relay_token_rx,
            relay_addr_rx,
        ));

        let hotkey_handle = hotkeys::spawn_hotkey_listener(
            config.hotkeys.clone(),
            hotkey_tx,
            Arc::clone(&hud_state),
        );
        spawn_hotkey_handler(
            &rt,
            hotkey_rx,
            Arc::clone(&hud_state),
            relay_tx.clone(),
            Arc::clone(&profile),
            Arc::clone(&open_settings_flag),
            None,
        );

        let open_settings_on_start =
            open_settings_on_start || uri_staged || config.auth_token.is_empty();

        win32_hud::run(
            config,
            hud_state,
            profile,
            store,
            hotkey_handle,
            relay_tx,
            relay_token_tx,
            relay_addr_tx,
            sc_target_tx,
            passphrase_tx,
            open_settings_flag,
            open_settings_on_start,
        );
        return Ok(());
    }
    let _ = (settings_only, open_settings_on_start, uri_staged);

    // On Windows `--settings`, the background daemon already owns the SC reader,
    // relay stream, and global hotkeys.
    #[cfg(windows)]
    let hotkey_handle = {
        let _ = (passphrase_rx, relay_token_rx, relay_addr_rx, sc_target_rx, sc_target_tx, hotkey_tx, hotkey_rx);
        hotkeys::HotkeyHandle::noop()
    };

    #[cfg(not(windows))]
    let hotkey_handle = {
        let _keep_tx = sc_target_tx;
        // 1. Local Star Citizen gRPC reader + throttler
        let throttler = TelemetryThrottler::new(
            Arc::clone(&profile),
            Arc::clone(&hud_state),
            relay_tx.clone(),
        );
        rt.spawn(fetcher::sc_stream::run_sc_telemetry_loop(
            sc_target_rx,
            config.sc_passphrase.clone(),
            Arc::clone(&hud_state),
            throttler,
            egui_ctx_rx.clone(),
            passphrase_rx,
        ));

        // 2. Remote ORB Relay gRPC-over-TLS bidirectional stream
        rt.spawn(relay_client::run_relay_loop(
            config.clone(),
            Arc::clone(&hud_state),
            Arc::clone(&profile),
            relay_rx,
            egui_ctx_rx.clone(),
            relay_token_rx,
            relay_addr_rx,
        ));

        // 3. Global hotkey listener + handler task
        let handle = hotkeys::spawn_hotkey_listener(
            config.hotkeys.clone(),
            hotkey_tx,
            Arc::clone(&hud_state),
        );
        spawn_hotkey_handler(
            &rt,
            hotkey_rx,
            Arc::clone(&hud_state),
            relay_tx.clone(),
            Arc::clone(&profile),
            Arc::clone(&tray_commands.show_client),
            Some(egui_ctx_rx.clone()),
        );
        handle
    };

    // On Windows `--settings`, run a single opaque Control Center window that
    // exits cleanly when closed. On Linux/non-Windows, keep the root host tiny
    // and hidden since `update()` spawns the Control Center as its own viewport.
    #[cfg(windows)]
    let mut viewport = egui::ViewportBuilder::default()
        .with_title(i18n::t("window.title_settings"))
        .with_inner_size([900.0, 620.0])
        .with_min_inner_size([740.0, 500.0])
        .with_decorations(true)
        .with_transparent(false)
        .with_taskbar(true);

    #[cfg(not(windows))]
    let mut viewport = egui::ViewportBuilder::default()
        .with_title("ORB")
        .with_inner_size([1.0, 1.0])
        .with_position([-10000.0, -10000.0])
        .with_decorations(false)
        .with_transparent(true)
        .with_taskbar(false)
        .with_visible(false);

    if let Some(icon) = win32_overlay::load_window_icon() {
        viewport = viewport.with_icon(Arc::new(icon));
    }

    let native_options = eframe::NativeOptions {
        viewport,
        ..Default::default()
    };

    eframe::run_native(
        i18n::t("window.title_settings"),
        native_options,
        Box::new(move |cc| {
            cc.egui_ctx.set_visuals(theme::visuals());
            theme::apply_style(&cc.egui_ctx);
            #[cfg(windows)]
            let link = settings_link::WindowEnd::new(cc.egui_ctx.clone(), relay_rx);
            #[cfg_attr(not(windows), allow(unused_mut))]
            let mut app = OrbHudApp::new(
                config,
                hud_state,
                profile,
                relay_tx,
                passphrase_tx,
                egui_ctx_tx,
                relay_token_tx,
                relay_addr_tx,
                store,
                hotkey_handle,
                tray_commands,
                debug_mode,
            );
            #[cfg(windows)]
            {
                app.overlay_link = Some(link);
            }
            Ok(Box::new(app))
        }),
    )
}

fn spawn_hotkey_handler(
    rt: &tokio::runtime::Runtime,
    mut hotkey_rx: mpsc::UnboundedReceiver<HotkeyAction>,
    hud_state: SharedHudState,
    relay_tx: mpsc::Sender<ClientPacket>,
    profile: SharedTelemetryProfile,
    open_settings_flag: Arc<std::sync::atomic::AtomicBool>,
    egui_ctx_rx: Option<watch::Receiver<Option<egui::Context>>>,
) {
    rt.spawn(async move {
        while let Some(action) = hotkey_rx.recv().await {
            let ts = now_ms();
            match action {
                HotkeyAction::ToggleInteract => {
                    let mut guard = hud_state.lock().unwrap();
                    guard.interactive = !guard.interactive;
                    if guard.interactive {
                        guard.visible = true;
                    }
                }
                HotkeyAction::ToggleHud => {
                    let mut guard = hud_state.lock().unwrap();
                    guard.visible = !guard.visible;
                }
                HotkeyAction::ToggleSettings => {
                    open_settings_flag.store(true, Ordering::Relaxed);
                }
                HotkeyAction::CallForHelp => {
                    relay_client::call_for_help(&hud_state, &profile, &relay_tx);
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
            if let Some(rx) = &egui_ctx_rx
                && let Some(ctx) = rx.borrow().as_ref()
            {
                ctx.request_repaint();
            }
        }
    });
}
