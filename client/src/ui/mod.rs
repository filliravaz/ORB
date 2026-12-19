pub mod client;
pub mod overlay;
pub mod theme;

use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};

use eframe::egui;
use tokio::sync::{mpsc, watch};

use crate::config::ClientConfig;
use crate::hotkeys::HotkeyHandle;
use crate::proto::orb::relay::v1::{
    AlertKind, ClientPacket, FleetComms, ProfileDecision, client_packet,
};
use crate::state::{AppSurface, SharedHudState, SharedTelemetryProfile, now_ms};
use crate::store::Store;
use crate::store::settings;
use crate::store::settings::{OverlayGroup, OVERLAY_MIN_H, OVERLAY_MIN_W};
use crate::tray;
use crate::win32_overlay;

/// The single eframe application. Owns the shared HUD state and dispatches each
/// frame to whichever [`AppSurface`] is currently active.
pub struct OrbHudApp {
    pub config: ClientConfig,
    pub hud_state: SharedHudState,
    /// Server-authored telemetry profile (rates, blacklist, callsign).
    pub profile: SharedTelemetryProfile,
    pub store: Arc<Mutex<Store>>,
    pub hotkeys: HotkeyHandle,
    pub ui: client::ClientUiState,
    /// Persisted overlay geometry / options, seeded from the store on start.
    pub overlay: OverlayGroup,
    /// True while a header drag or corner resize is in flight; the per-frame
    /// work-area clamp stands down so it cannot fight the OS drag loop.
    pub overlay_dragging: bool,
    /// One-shot flag so the min-size diagnostic prints only on the first fire.
    min_diag_done: bool,
    relay_tx: mpsc::Sender<ClientPacket>,
    passphrase_tx: mpsc::UnboundedSender<String>,
    egui_ctx_tx: watch::Sender<Option<egui::Context>>,
    /// Carries the EFFECTIVE relay bearer to the relay loop; the Account card
    /// sends a pasted token (or "" on log out) here to force a reconnect.
    relay_token_tx: watch::Sender<String>,
    hwnd: Option<isize>,
    last_click_through: Option<bool>,
    ctx_sent: bool,
    last_surface: Option<AppSurface>,
    tray: Option<tray::TrayHandle>,
    tray_exit: Arc<AtomicBool>,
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
        store: Arc<Mutex<Store>>,
        hotkeys: HotkeyHandle,
    ) -> Self {
        // Restore the last overlay geometry / options from the DB, clamping the
        // size up to the minimum so a too-small stored row (e.g. persisted by an
        // earlier buggy run) can never shrink the window. Self-heal the row.
        let mut overlay = settings::get_overlay(&store.lock().unwrap()).unwrap_or_default();
        if overlay.w < OVERLAY_MIN_W || overlay.h < OVERLAY_MIN_H {
            overlay.w = overlay.w.max(OVERLAY_MIN_W);
            overlay.h = overlay.h.max(OVERLAY_MIN_H);
            let _ = settings::set_overlay(&store.lock().unwrap(), &overlay);
        }
        // S14: seed the UI locale from the persisted general.lang before any
        // surface renders. Unknown/legacy values fall back to English.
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
            hwnd: None,
            last_click_through: None,
            ctx_sent: false,
            last_surface: None,
            tray: None,
            tray_exit: Arc::new(AtomicBool::new(false)),
            ui: client::ClientUiState::default(),
            overlay,
            overlay_dragging: false,
            min_diag_done: false,
        }
    }

    pub fn send_comms(
        &self,
        kind: AlertKind,
        message: String,
        target_alert_id: String,
        ship_name: String,
    ) {
        // COMMS is a telemetry category: when blacklisted, fleet comms are not
        // sent at all (enforced here and in the hotkey task, not the throttler).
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

    /// S9 consent flow: answer the pending telemetry-profile prompt.
    ///
    /// Approving swaps the active profile; denying touches nothing. Either
    /// way the pending slot is *taken*, so the Decision packet is sent
    /// exactly once per prompt and a second click is a no-op.
    pub fn send_profile_decision(&mut self, approved: bool) {
        let Some(pending) = self.hud_state.lock().unwrap().pending_profile.take() else {
            return;
        };
        if approved {
            *self.profile.write().unwrap() = pending.clone();
        }
        let pkt = ClientPacket {
            timestamp_ms: now_ms(),
            payload: Some(client_packet::Payload::Decision(ProfileDecision {
                revision: pending.revision,
                approved,
            })),
        };
        let _ = self.relay_tx.try_send(pkt);
    }
}

impl eframe::App for OrbHudApp {
    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        [0.0, 0.0, 0.0, 0.0]
    }

    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        // (a) Publish the egui context once so background tasks can request repaints.
        if !self.ctx_sent {
            let _ = self.egui_ctx_tx.send(Some(ctx.clone()));
            self.ctx_sent = true;
        }

        // (b) Capture the Win32 HWND once for style / passthrough tweaks and
        // to host the system-tray icon (S13).
        if self.hwnd.is_none() {
            self.hwnd = win32_overlay::extract_hwnd(frame);
            if let Some(hwnd) = self.hwnd {
                self.tray = tray::register(
                    hwnd,
                    Arc::clone(&self.hud_state),
                    Arc::clone(&self.tray_exit),
                    ctx.clone(),
                );
            }
        }

        // (b2) Tray "Exit" => close the eframe run.
        if self.tray_exit.swap(false, Ordering::Relaxed) {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }

        // (c) Which surface is active this frame?
        let surface = self.hud_state.lock().unwrap().surface;

        // (d) Surface change => resize / re-decorate / retitle the window.
        if self.last_surface != Some(surface) {
            match surface {
                AppSurface::Overlay => {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Decorations(false));
                    ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize([
                        self.overlay.w.max(OVERLAY_MIN_W) as f32,
                        self.overlay.h.max(OVERLAY_MIN_H) as f32,
                    ]
                    .into()));
                    ctx.send_viewport_cmd(egui::ViewportCommand::OuterPosition([
                        self.overlay.x as f32,
                        self.overlay.y as f32,
                    ]
                    .into()));
                    ctx.send_viewport_cmd(egui::ViewportCommand::MinInnerSize([
                        OVERLAY_MIN_W as f32,
                        OVERLAY_MIN_H as f32,
                    ]
                    .into()));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Title(
                        crate::i18n::t("window.title_hud").to_owned(),
                    ));
                }
                AppSurface::ClientUi => {
                    ctx.send_viewport_cmd(egui::ViewportCommand::Decorations(true));
                    ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize([720.0, 480.0].into()));
                    ctx.send_viewport_cmd(egui::ViewportCommand::Title(
                        crate::i18n::t("window.title_settings").to_owned(),
                    ));
                }
            }
            self.last_surface = Some(surface);
        }

        // (e) Click-through. The settings window always takes input; the overlay
        // only does while it is both visible and in interactive mode, and never
        // while resizing is disabled (a frozen HUD must not eat mouse clicks).
        let (visible, interactive) = {
            let guard = self.hud_state.lock().unwrap();
            (guard.visible, guard.interactive)
        };
        let click_through = match surface {
            AppSurface::ClientUi => false,
            AppSurface::Overlay => !interactive || !visible || !self.overlay.resizable,
        };
        if self.last_click_through != Some(click_through) {
            if let Some(hwnd) = self.hwnd {
                win32_overlay::apply_overlay_styles(hwnd, click_through);
            }
            ctx.send_viewport_cmd(egui::ViewportCommand::MousePassthrough(click_through));
            self.last_click_through = Some(click_through);
        }

        // (e2) Keep the overlay on-screen. Skipped while a drag/resize is in
        // flight so the clamp cannot fight the OS drag loop; the frame after it
        // stops still clamps once, which is what pulls a dragged window back.
        if surface == AppSurface::Overlay
            && visible
            && !self.overlay_dragging
            && let Some(hwnd) = self.hwnd
            && let Some(rect) = win32_overlay::window_rect(hwnd)
        {
            let clamped = win32_overlay::clamp_to_work_area(rect, win32_overlay::work_area());
            if clamped != rect {
                ctx.send_viewport_cmd(egui::ViewportCommand::OuterPosition([
                    clamped.0 as f32,
                    clamped.1 as f32,
                ]
                .into()));
            }
            // Enforce the minimum size even if MinInnerSize was lost. The window
            // rect is in physical pixels, so scale the point-based minimum by the
            // current pixels-per-point before comparing; send InnerSize back in
            // points so the two guards stay unit-consistent on DPI-scaled displays.
            let ppp = ctx.pixels_per_point();
            let min_w_px = (OVERLAY_MIN_W as f32 * ppp).ceil() as i32;
            let min_h_px = (OVERLAY_MIN_H as f32 * ppp).ceil() as i32;
            let w = rect.2 - rect.0;
            let h = rect.3 - rect.1;
            if w < min_w_px || h < min_h_px {
                // egui's ViewportCommand path is not always honoured by the
                // winit backend, so force the OS window size directly too.
                win32_overlay::set_window_size(hwnd, w.max(min_w_px), h.max(min_h_px));
                ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize([
                    (w.max(min_w_px) as f32) / ppp,
                    (h.max(min_h_px) as f32) / ppp,
                ]
                .into()));
                // Keep repainting so the guard keeps enforcing even while the
                // overlay is locked (click-through) and would otherwise go idle.
                ctx.request_repaint();
                if !self.min_diag_done {
                    self.min_diag_done = true;
                    eprintln!(
                        "[orb] min-guard rect={rect:?} ppp={ppp} min_w_px={min_w_px} min_h_px={min_h_px}"
                    );
                }
            }
        }

        // Keep the overlay repainting every frame so the min-size guard above
        // re-fires even while the overlay is locked (click-through) and egui
        // would otherwise go idle.
        if surface == AppSurface::Overlay && visible {
            ctx.request_repaint();
        }

        // (f) Dispatch to the active surface.
        match surface {
            AppSurface::Overlay => {
                if visible {
                    overlay::show(ctx, self);
                }
            }
            AppSurface::ClientUi => client::show(ctx, self),
        }
    }
}