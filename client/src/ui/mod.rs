pub mod client;
#[cfg(not(windows))]
pub mod overlay;
pub mod theme;

use std::sync::{Arc, Mutex};
use std::sync::atomic::Ordering;

use eframe::egui;
use tokio::sync::{mpsc, watch};

use crate::config::ClientConfig;
use crate::hotkeys::HotkeyHandle;
use crate::proto::orb::relay::v1::{
    AlertKind, ClientPacket, FleetComms, ProfileDecision, client_packet,
};
use crate::state::{
    SharedHudState, SharedTelemetryProfile, decide_profile, now_ms, set_local_blacklist,
};
use crate::store::Store;
use crate::store::settings::{self, OVERLAY_MIN_H, OVERLAY_MIN_W, OverlayGroup};
use crate::tray::{self, TrayCommands};
use crate::win32_overlay;

/// Dedicated secondary viewport ID for the Client Control Center.
#[cfg_attr(windows, allow(dead_code))]
pub const CLIENT_VIEWPORT_ID_STR: &str = "orb_control_center";
/// Dedicated secondary viewport ID for the transparent tactical HUD overlay.
#[cfg_attr(windows, allow(dead_code))]
pub const OVERLAY_VIEWPORT_ID_STR: &str = "orb_tactical_overlay";

/// The single eframe application managing three independent OS viewports:
/// 1. Root viewport: tiny off-screen tray & event-loop host (always alive).
/// 2. Control Center viewport: opaque, decorated window (taskbar visible).
/// 3. Overlay viewport: layered colorkey, borderless, topmost HUD.
pub struct OrbHudApp {
    pub config: ClientConfig,
    pub hud_state: SharedHudState,
    pub profile: SharedTelemetryProfile,
    pub store: Arc<Mutex<Store>>,
    pub hotkeys: HotkeyHandle,
    pub ui: client::ClientUiState,
    pub overlay: OverlayGroup,
    #[cfg_attr(windows, allow(dead_code))]
    pub overlay_dragging: bool,
    pub debug_mode: bool,
    /// One-shot flag to reposition the overlay viewport on the next frame.
    pending_overlay_reset: bool,
    /// Whether the Control Center window is currently open.
    client_visible: bool,
    /// One-shot flag to focus the Control Center window on the next frame.
    #[cfg_attr(windows, allow(dead_code))]
    pending_client_focus: bool,
    /// True once the user explicitly quits from the tray or sidebar.
    quitting: bool,
    relay_tx: mpsc::Sender<ClientPacket>,
    passphrase_tx: mpsc::UnboundedSender<String>,
    egui_ctx_tx: watch::Sender<Option<egui::Context>>,
    relay_token_tx: watch::Sender<String>,
    relay_addr_tx: watch::Sender<String>,
    #[cfg_attr(windows, allow(dead_code))]
    root_hwnd: Option<isize>,
    #[cfg_attr(windows, allow(dead_code))]
    client_hwnd: Option<isize>,
    #[cfg_attr(windows, allow(dead_code))]
    overlay_hwnd: Option<isize>,
    #[cfg_attr(windows, allow(dead_code))]
    last_overlay_click_through: Option<bool>,
    #[cfg_attr(windows, allow(dead_code))]
    last_overlay_opacity_bits: u32,
    ctx_sent: bool,
    tray: Option<tray::TrayHandle>,
    #[cfg_attr(windows, allow(dead_code))]
    tray_commands: Arc<TrayCommands>,
    client_icon: Option<Arc<egui::IconData>>,
    pub icon_texture: Option<egui::TextureHandle>,
    /// Live state of the overlay process, which owns the relay and the HUD on Windows.
    #[cfg(windows)]
    pub overlay_link: Option<crate::settings_link::WindowEnd>,
}

impl OrbHudApp {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        config: ClientConfig,
        hud_state: SharedHudState,
        profile: SharedTelemetryProfile,
        relay_tx: mpsc::Sender<ClientPacket>,
        passphrase_tx: mpsc::UnboundedSender<String>,
        egui_ctx_tx: watch::Sender<Option<egui::Context>>,
        relay_token_tx: watch::Sender<String>,
        relay_addr_tx: watch::Sender<String>,
        store: Arc<Mutex<Store>>,
        hotkeys: HotkeyHandle,
        tray_commands: Arc<TrayCommands>,
        debug_mode: bool,
    ) -> Self {
        // Self-heal stored overlay geometry if an earlier DPI bug persisted an
        // oversized or off-screen window.
        let mut overlay = settings::get_overlay(&store.lock().unwrap()).unwrap_or_default();
        let d = OverlayGroup::defaults();
        let mut healed = false;
        if overlay.w < OVERLAY_MIN_W || overlay.h < OVERLAY_MIN_H {
            overlay.w = overlay.w.max(OVERLAY_MIN_W);
            overlay.h = overlay.h.max(OVERLAY_MIN_H);
            healed = true;
        }
        if overlay.w > 960 || overlay.h > 720 {
            overlay.w = d.w;
            overlay.h = d.h;
            healed = true;
        }
        if overlay.interact_h < overlay.h.max(240) || overlay.interact_h > 800 {
            overlay.interact_h = overlay.h.clamp(300, 720);
            healed = true;
        }
        if healed {
            let _ = settings::set_overlay(&store.lock().unwrap(), &overlay);
        }

        let lang = settings::get_general(&store.lock().unwrap())
            .map(|g| g.lang)
            .unwrap_or_default();
        crate::i18n::set_locale(if lang == "it" {
            crate::i18n::Locale::It
        } else {
            crate::i18n::Locale::En
        });

        Self {
            config,
            hud_state,
            profile,
            store,
            hotkeys,
            relay_tx,
            passphrase_tx,
            egui_ctx_tx,
            relay_token_tx,
            relay_addr_tx,
            root_hwnd: None,
            client_hwnd: None,
            overlay_hwnd: None,
            last_overlay_click_through: None,
            last_overlay_opacity_bits: 0,
            ctx_sent: false,
            tray: None,
            tray_commands,
            client_icon: win32_overlay::load_window_icon().map(Arc::new),
            icon_texture: None,
            ui: client::ClientUiState::default(),
            overlay,
            overlay_dragging: false,
            debug_mode,
            pending_overlay_reset: false,
            client_visible: true,
            pending_client_focus: true,
            quitting: false,
            #[cfg(windows)]
            overlay_link: None,
        }
    }

    #[cfg_attr(windows, allow(dead_code))]
    pub fn send_comms(
        &self,
        kind: AlertKind,
        message: String,
        target_alert_id: String,
        ship_name: String,
    ) {
        if self.profile.read().unwrap().is_comms_disabled() {
            return;
        }
        let pkt = ClientPacket {
            timestamp_ms: now_ms(),
            payload: Some(client_packet::Payload::Comms(FleetComms {
                kind: kind as i32,
                message,
                target_alert_id,
                ship_name,
            })),
        };
        let _ = self.relay_tx.try_send(pkt);
    }

    /// Adopt a new effective relay address and notify the relay loop so it
    /// reconnects to it. On Windows the settings window has no relay loop of
    /// its own (the daemon reloads the store and updates its own watch channel),
    /// so the send is a harmless no-op there.
    pub fn apply_relay_addr(&mut self, addr: String) {
        let changed = self.config.server_grpc_addr != addr;
        self.config.server_grpc_addr = addr;
        if changed {
            let _ = self.relay_addr_tx.send(self.config.server_grpc_addr.clone());
        }
    }

    pub fn send_profile_decision(&mut self, approved: bool) {
        let Some(revision) = decide_profile(&self.hud_state, &self.profile, approved) else {
            return;
        };
        let pkt = ClientPacket {
            timestamp_ms: now_ms(),
            payload: Some(client_packet::Payload::Decision(ProfileDecision {
                revision,
                approved,
            })),
        };
        let _ = self.relay_tx.try_send(pkt);
    }

    /// Push local telemetry blacklist toggles immediately into the live profile
    /// read by `TelemetryThrottler`.
    pub fn sync_blacklist_to_live_profile(&self) {
        set_local_blacklist(
            &self.hud_state,
            &self.profile,
            self.ui.disabled_fields.clone(),
            self.ui.disabled_categories.clone(),
        );
    }

    /// Reset overlay geometry onto the primary monitor's top-left safe area and
    /// make it visible.
    pub fn reset_overlay_position(&mut self) {
        let d = OverlayGroup::defaults();
        let (wl, wt, wr, wb) = win32_overlay::primary_work_area();
        let x = wl + 24;
        let y = wt + 24;
        let w = d.w.min((wr - wl).max(OVERLAY_MIN_W as i32) as u32);
        let h = d.h.min((wb - wt).max(OVERLAY_MIN_H as i32) as u32);

        self.overlay.x = x;
        self.overlay.y = y;
        self.overlay.w = w;
        self.overlay.h = h;
        self.ui.overlay_x = x;
        self.ui.overlay_y = y;
        self.ui.overlay_w = w;
        self.ui.overlay_h = h;
        self.pending_overlay_reset = true;

        {
            let guard = self.store.lock().unwrap();
            let _ = settings::set_overlay(&guard, &self.overlay);
        }
        self.hud_state.lock().unwrap().visible = true;
    }

    /// Update the OS tray tooltip text after changing language.
    pub fn refresh_tray_locale(&self) {
        if let Some(tray) = &self.tray {
            tray.refresh_tooltip();
        }
    }

    /// Request graceful app shutdown (from tray Exit or sidebar Quit).
    pub fn request_quit(&mut self, _ctx: &egui::Context) {
        self.quitting = true;
        self.client_visible = false;
        self.hud_state.lock().unwrap().visible = false;
    }

    /// Close the Control Center to the system tray (keeping relay + overlay alive).
    #[cfg_attr(windows, allow(dead_code))]
    pub fn hide_client_to_tray(&mut self) {
        self.client_visible = false;
        self.client_hwnd = None;
    }

    /// Show and bring the Control Center to the foreground.
    #[cfg_attr(windows, allow(dead_code))]
    pub fn show_client_window(&mut self) {
        self.client_visible = true;
        self.pending_client_focus = true;
    }

    /// Bring the Control Center to the foreground. On Windows the `--settings`
    /// process owns it as the root eframe window; elsewhere it is the secondary
    /// Control Center viewport, which must also be shown and focused.
    pub fn bring_client_to_foreground(&mut self, ctx: &egui::Context) {
        #[cfg(windows)]
        {
            ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
            let hwnd = self
                .root_hwnd
                .filter(|&h| win32_overlay::is_window_valid(h))
                .or_else(|| {
                    win32_overlay::find_window_by_title(crate::i18n::t("window.title_settings"))
                });
            if let Some(hwnd) = hwnd {
                win32_overlay::show_and_focus_window(hwnd);
            }
        }
        #[cfg(not(windows))]
        {
            self.show_client_window();
            ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
        }
        ctx.request_repaint();
    }

    #[cfg_attr(windows, allow(dead_code))]
    fn drain_tray_commands(&mut self, ctx: &egui::Context) {
        if self.tray_commands.exit.swap(false, Ordering::Relaxed) {
            self.request_quit(ctx);
            return;
        }
        if self.tray_commands.show_client.swap(false, Ordering::Relaxed) {
            self.show_client_window();
        }
        if self.tray_commands.toggle_overlay.swap(false, Ordering::Relaxed) {
            let mut g = self.hud_state.lock().unwrap();
            g.visible = !g.visible;
            drop(g);
            self.overlay_hwnd = None;
            self.last_overlay_click_through = None;
        }
        if self.tray_commands.toggle_lock.swap(false, Ordering::Relaxed) {
            let mut g = self.hud_state.lock().unwrap();
            g.interactive = !g.interactive;
            if g.interactive {
                g.visible = true;
            }
        }
        if self.tray_commands.reset_overlay.swap(false, Ordering::Relaxed) {
            self.reset_overlay_position();
        }
    }
}

impl eframe::App for OrbHudApp {
    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        // Clear to the exact overlay color-key (#010001) so resize frames never
        // flash black behind the rounded HUD. Control Center paints opaque BG.
        [1.0 / 255.0, 0.0, 1.0 / 255.0, 1.0]
    }

    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        // (a) Publish egui context once for background tasks & upload brand icon texture.
        if !self.ctx_sent {
            let _ = self.egui_ctx_tx.send(Some(ctx.clone()));
            self.ctx_sent = true;
        }
        if self.icon_texture.is_none()
            && let Some(icon) = &self.client_icon
        {
            let image = egui::ColorImage::from_rgba_unmultiplied(
                [icon.width as usize, icon.height as usize],
                &icon.rgba,
            );
            self.icon_texture = Some(ctx.load_texture(
                "orb_brand_icon",
                image,
                egui::TextureOptions::LINEAR,
            ));
        }

        // If the auto-updater staged a new binary, quit cleanly regardless of
        // which Control Center tab is currently open so the helper can swap it.
        if matches!(
            *self.ui.update_status.lock().unwrap(),
            crate::updater::UpdateStatus::ReadyToRestart
        ) {
            self.request_quit(ctx);
        }

        // On Windows, the egui app runs only as the on-demand `--settings`
        // Control Center process (the native Win32 daemon owns the tray + HUD).
        // Exit code 42 signals the parent daemon to shut down completely.
        #[cfg(windows)]
        {
            if self.quitting {
                ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                std::process::exit(42);
            }
            if self.root_hwnd.is_none_or(|h| !win32_overlay::is_window_valid(h)) {
                self.root_hwnd = win32_overlay::extract_hwnd(_frame);
            }
            if let Some(link) = &mut self.overlay_link {
                link.receive(&self.hud_state, &self.profile);
            }
            client::show(ctx, self);
            if let Some(link) = &mut self.overlay_link {
                link.set_hotkeys_muted(self.ui.capture.is_some());
                link.send_changes(&self.hud_state);
            }
        }

        // On Linux / non-Windows, keep the multi-viewport egui app directly.
        #[cfg(not(windows))]
        {
            let frame = _frame;
            // (b) Capture root host HWND once (for the tray message loop).
        if self.root_hwnd.is_none() {
            self.root_hwnd = win32_overlay::extract_hwnd(frame);
            if let Some(hwnd) = self.root_hwnd {
                win32_overlay::hide_from_alt_tab(hwnd);
                self.tray = tray::register(
                    hwnd,
                    Arc::clone(&self.hud_state),
                    Arc::clone(&self.tray_commands),
                    ctx.clone(),
                );
            }
        }

        // (c) Drain tray icon commands before rendering.
        self.drain_tray_commands(ctx);
        if self.quitting {
            if let Some(tray) = self.tray.take() {
                tray.remove();
            }
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            std::process::exit(0);
        }

        // (d) Render the Client Control Center as an independent viewport so
        // closing it never freezes the root event loop, hotkeys, or overlay.
        if self.client_visible {
            let client_id = egui::ViewportId::from_hash_of(CLIENT_VIEWPORT_ID_STR);
            let title = crate::i18n::t("window.title_settings").to_owned();
            let mut builder = egui::ViewportBuilder::default()
                .with_title(title.clone())
                .with_inner_size([900.0, 620.0])
                .with_min_inner_size([740.0, 500.0])
                .with_decorations(true)
                .with_transparent(false)
                .with_taskbar(true);
            if let Some(icon) = &self.client_icon {
                builder = builder.with_icon(Arc::clone(icon));
            }

            ctx.show_viewport_immediate(client_id, builder, |c_ctx, _class| {
                // Closing the Control Center hides it to the tray (when tray exists);
                // otherwise quits cleanly (e.g. Linux without tray).
                if c_ctx.input(|i| i.viewport().close_requested()) && !self.quitting {
                    c_ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
                    if self.tray.is_some() {
                        self.hide_client_to_tray();
                    } else {
                        self.request_quit(ctx);
                    }
                    return;
                }

                if self.client_hwnd.is_none_or(|h| !win32_overlay::is_window_valid(h)) {
                    self.client_hwnd = win32_overlay::find_window_by_title(&title);
                }
                if self.pending_client_focus {
                    self.pending_client_focus = false;
                    c_ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                    if let Some(hwnd) = self.client_hwnd {
                        win32_overlay::show_and_focus_window(hwnd);
                    }
                }

                client::show(c_ctx, self);
            });
            if self.quitting {
                if let Some(tray) = self.tray.take() {
                    tray.remove();
                }
                ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                std::process::exit(0);
            }
        }

        // (f) Render the Tactical HUD Overlay in its own independent viewport.
        let (visible, interactive) = {
            let g = self.hud_state.lock().unwrap();
            let auto_show =
                self.overlay.auto_show_on_alert && !g.visible_alerts(g.interactive, 1).is_empty();
            (g.visible || auto_show, g.interactive)
        };

        if visible {
            let click_through = !interactive;
            // Overlay auto-fits its height tightly to content in overlay::show;
            // only seed the initial width and a clean starting height here.
            let target_w = self.overlay.w.max(OVERLAY_MIN_W) as f32;
            let target_h = if interactive {
                268.0
            } else {
                self.overlay.h.max(OVERLAY_MIN_H) as f32
            };

            let overlay_id = egui::ViewportId::from_hash_of(OVERLAY_VIEWPORT_ID_STR);
            let builder = egui::ViewportBuilder::default()
                .with_title(win32_overlay::OVERLAY_WINDOW_TITLE)
                .with_decorations(false)
                .with_transparent(false)
                .with_always_on_top()
                .with_taskbar(false)
                .with_inner_size([target_w, target_h])
                .with_min_inner_size([OVERLAY_MIN_W as f32, OVERLAY_MIN_H as f32])
                .with_position([self.overlay.x as f32, self.overlay.y as f32])
                .with_mouse_passthrough(click_through);

            ctx.show_viewport_immediate(overlay_id, builder, |ov_ctx, _class| {
                // Alt+F4 on the overlay hides it instead of exiting the app.
                if ov_ctx.input(|i| i.viewport().close_requested()) {
                    ov_ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
                    self.hud_state.lock().unwrap().visible = false;
                    return;
                }

                // Locate and cache the overlay's own Win32 HWND.
                if self.overlay_hwnd.is_none_or(|h| !win32_overlay::is_window_valid(h)) {
                    self.overlay_hwnd =
                        win32_overlay::find_window_by_title(win32_overlay::OVERLAY_WINDOW_TITLE);
                    self.last_overlay_click_through = None;
                }

                // Apply overlay-only Win32 layered colorkey + opacity + click-through
                // strictly when state changes. (Height auto-fits inside overlay::show.)
                let opacity_bits = self.overlay.opacity.to_bits();
                let mode_changed = self.last_overlay_click_through != Some(click_through);
                if mode_changed || self.last_overlay_opacity_bits != opacity_bits {
                    if let Some(hwnd) = self.overlay_hwnd {
                        win32_overlay::apply_overlay_styles(
                            hwnd,
                            click_through,
                            self.overlay.opacity,
                        );
                    }
                    self.last_overlay_click_through = Some(click_through);
                    self.last_overlay_opacity_bits = opacity_bits;
                }

                // Apply one-shot reset position/size command.
                if self.pending_overlay_reset {
                    self.pending_overlay_reset = false;
                    ov_ctx.send_viewport_cmd(egui::ViewportCommand::OuterPosition([
                        self.overlay.x as f32,
                        self.overlay.y as f32,
                    ]
                    .into()));
                    ov_ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize(
                        [target_w, target_h].into(),
                    ));
                }

                // Keep the overlay within its current monitor (multi-monitor &
                // DPI safe: convert physical Win32 pixels to logical points).
                if !self.overlay_dragging
                    && let Some(hwnd) = self.overlay_hwnd
                    && let Some(rect) = win32_overlay::window_rect(hwnd)
                {
                    let work = win32_overlay::monitor_work_area_for(rect);
                    let clamped = win32_overlay::clamp_to_work_area(rect, work);
                    if clamped != rect {
                        let ppp = ov_ctx.pixels_per_point().max(1.0);
                        ov_ctx.send_viewport_cmd(egui::ViewportCommand::OuterPosition([
                            clamped.0 as f32 / ppp,
                            clamped.1 as f32 / ppp,
                        ]
                        .into()));
                    }
                }

                overlay::show(ov_ctx, self);

                // Only schedule a periodic tick if the debug line is enabled
                // (avoids spinning CPU when idle!).
                if self.overlay.debug_line {
                    ov_ctx.request_repaint_after(std::time::Duration::from_millis(500));
                }
            });
        } else {
            self.overlay_hwnd = None;
            self.last_overlay_click_through = None;
        }
        }
    }
}
