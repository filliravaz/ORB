use eframe::egui;

use crate::config::HotkeyConfig;
use crate::hotkeys::{self, HotkeyAction};
use crate::i18n::{self, t, t_fmt};
use crate::state::LinkStatus;
use crate::store::db::{SECRET_RELAY_TOKEN, SECRET_SC_PASSPHRASE};
use crate::store::settings::{
    self, GeneralGroup, HotkeyGroup, OVERLAY_MIN_H, OVERLAY_MIN_W, OverlayGroup, TelemetryGroup,
};

use super::OrbHudApp;
use super::theme::{
    BG, BORDER, BORDER_STRONG, DANGER, DANGER_SOFT, DIVIDER, ELEVATED, KNOB_OFF, KNOB_ON, MUTED,
    OK, OK_SOFT, PRIMARY, PRIMARY_BORDER, PRIMARY_SOFT, SURFACE, SURFACE_WELL, TOGGLE_OFF, TXT,
    TXT_SECONDARY, WARN, WARN_SOFT, draw_orb_icon,
};

const BLACKLIST_FIELDS: &[&str] = &[
    "fuel",
    "annunciators",
    "ammo",
    "contracts",
    "crime_stat",
    "location",
    "uec",
];
const BLACKLIST_CATEGORIES: &[&str] = &["position", "status", "events", "comms"];

/// Sidebar navigation section of the Client Control Center.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum NavSection {
    #[default]
    Overview,
    Connection,
    Overlay,
    Hotkeys,
    Telemetry,
}

/// Connection fields as last read from (or written to) the store.
/// A draft field equal to its snapshot has not been edited by the user, so
/// saves leave the DB value alone and refreshes may adopt external changes.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ConnectionSnapshot {
    pub sc_grpc_addr: String,
    pub server_grpc_addr: String,
    pub mock_sc: bool,
}

impl ConnectionSnapshot {
    fn from_general(general: &GeneralGroup) -> Self {
        Self {
            sc_grpc_addr: general.sc_grpc_addr.clone(),
            server_grpc_addr: general.server_grpc_addr.clone(),
            mock_sc: general.mock_sc,
        }
    }
}

/// Editable draft state persisted across frames.
#[derive(Debug, Default)]
pub struct ClientUiState {
    pub section: NavSection,
    pub token: String,
    pub show_token: bool,
    pub sc_passphrase: String,
    pub sc_grpc_addr: String,
    pub server_grpc_addr: String,
    pub mock_sc: bool,
    pub connection_snapshot: ConnectionSnapshot,
    pub last_db_mtime: Option<std::time::SystemTime>,
    pub connection_notice: Option<(String, bool)>,
    pub hotkeys: [String; 5],
    pub hotkey_error: Option<String>,
    pub hotkey_saved: bool,
    pub capture: Option<usize>,
    /// Win32 VK codes that were already held when capture started (for edge
    /// detection of virtual / Parsec / Stream Deck / F13–F24 / Numpad keys).
    #[cfg(windows)]
    pub capture_vk_down: std::collections::HashSet<u16>,
    pub overlay_x: i32,
    pub overlay_y: i32,
    pub overlay_w: u32,
    pub overlay_h: u32,
    pub overlay_resizable: bool,
    pub overlay_debug: bool,
    pub overlay_opacity: f32,
    pub overlay_compact: bool,
    pub overlay_auto_show: bool,
    pub disabled_fields: Vec<String>,
    pub disabled_categories: Vec<String>,
    pub update_status: std::sync::Arc<std::sync::Mutex<crate::updater::UpdateStatus>>,
    pub pending_uri: Option<crate::uri_link::PendingConnect>,
    pub pending_uri_checked_at: Option<std::time::Instant>,
    pub initialized: bool,
}

impl ClientUiState {
    fn from_store(
        general: &GeneralGroup,
        hotkeys: &HotkeyGroup,
        overlay: &OverlayGroup,
        telemetry: &TelemetryGroup,
    ) -> Self {
        Self {
            section: NavSection::Overview,
            token: String::new(),
            show_token: false,
            sc_passphrase: String::new(),
            sc_grpc_addr: general.sc_grpc_addr.clone(),
            server_grpc_addr: general.server_grpc_addr.clone(),
            mock_sc: general.mock_sc,
            connection_snapshot: ConnectionSnapshot::from_general(general),
            last_db_mtime: None,
            connection_notice: None,
            hotkeys: [
                hotkeys.toggle_hud.clone(),
                hotkeys.toggle_interact.clone(),
                hotkeys.call_for_help.clone(),
                hotkeys.ack_alert.clone(),
                hotkeys.toggle_settings.clone(),
            ],
            hotkey_error: None,
            hotkey_saved: false,
            capture: None,
            #[cfg(windows)]
            capture_vk_down: std::collections::HashSet::new(),
            overlay_x: overlay.x,
            overlay_y: overlay.y,
            overlay_w: overlay.w,
            overlay_h: overlay.h,
            overlay_resizable: overlay.resizable,
            overlay_debug: overlay.debug_line,
            overlay_opacity: overlay.opacity,
            overlay_compact: overlay.compact,
            overlay_auto_show: overlay.auto_show_on_alert,
            disabled_fields: telemetry.disabled_fields.clone(),
            disabled_categories: telemetry.disabled_categories.clone(),
            update_status: std::sync::Arc::new(std::sync::Mutex::new(
                crate::updater::UpdateStatus::Idle,
            )),
            pending_uri: None,
            pending_uri_checked_at: None,
            initialized: true,
        }
    }

    /// Adopt connection fields changed in the store by another process (e.g. an
    /// `orb://connect` link), leaving any field the user edited untouched.
    fn refresh_connection_from_db(&mut self, general: &GeneralGroup) {
        if self.sc_grpc_addr == self.connection_snapshot.sc_grpc_addr {
            self.sc_grpc_addr = general.sc_grpc_addr.clone();
        }
        if self.server_grpc_addr == self.connection_snapshot.server_grpc_addr {
            self.server_grpc_addr = general.server_grpc_addr.clone();
        }
        if self.mock_sc == self.connection_snapshot.mock_sc {
            self.mock_sc = general.mock_sc;
        }
        self.connection_snapshot = ConnectionSnapshot::from_general(general);
    }

    /// Write the server address only when the user changed it since the last
    /// DB read; otherwise keep the fresh DB value (e.g. one set by an `orb://`
    /// link while this window was open). Adopts the result back into the draft.
    fn merge_server_addr(&mut self, general: &mut GeneralGroup) {
        if self.server_grpc_addr != self.connection_snapshot.server_grpc_addr {
            general.server_grpc_addr = self.server_grpc_addr.trim().to_string();
        }
        self.server_grpc_addr = general.server_grpc_addr.clone();
        self.connection_snapshot.server_grpc_addr = general.server_grpc_addr.clone();
    }

    /// Same merge for the Star Citizen endpoint and mock toggle.
    fn merge_sc_endpoints(&mut self, general: &mut GeneralGroup) {
        if self.sc_grpc_addr != self.connection_snapshot.sc_grpc_addr {
            general.sc_grpc_addr = self.sc_grpc_addr.trim().to_string();
        }
        self.sc_grpc_addr = general.sc_grpc_addr.clone();
        self.connection_snapshot.sc_grpc_addr = general.sc_grpc_addr.clone();

        if self.mock_sc != self.connection_snapshot.mock_sc {
            general.mock_sc = self.mock_sc;
        }
        self.mock_sc = general.mock_sc;
        self.connection_snapshot.mock_sc = general.mock_sc;
    }
}

/// Main Control Center surface rendered in the opaque root window.
pub fn show(ctx: &egui::Context, app: &mut OrbHudApp) {
    if !app.ui.initialized {
        let guard = app.store.lock().unwrap();
        let general = settings::get_general(&guard).unwrap_or_default();
        let hotkeys = settings::get_hotkeys(&guard).unwrap_or_default();
        let overlay = settings::get_overlay(&guard).unwrap_or_default();
        let telemetry = settings::get_telemetry(&guard).unwrap_or_default();
        drop(guard);
        app.ui = ClientUiState::from_store(&general, &hotkeys, &overlay, &telemetry);
        app.ui.last_db_mtime = crate::store::db::db_mtime();
    } else {
        // Pick up connection settings written by another process (the daemon
        // hot-reloads the same DB via mtime; this window has its own store
        // connection and must refresh its drafts too).
        let mtime = crate::store::db::db_mtime();
        if mtime != app.ui.last_db_mtime {
            let general = settings::get_general(&app.store.lock().unwrap()).ok();
            if let Some(general) = general {
                app.ui.last_db_mtime = mtime;
                app.ui.refresh_connection_from_db(&general);
            }
        }
        ctx.request_repaint_after(std::time::Duration::from_millis(500));
    }

    // Left sidebar navigation rail.
    egui::SidePanel::left("orb_sidebar")
        .resizable(false)
        .exact_width(196.0)
        .frame(
            egui::Frame::new()
                .fill(SURFACE)
                .inner_margin(egui::Margin::symmetric(12, 14)),
        )
        .show(ctx, |ui| {
            // Paint crisp right hairline border.
            let max_x = ui.max_rect().max.x + 12.0;
            let y_range = ui.max_rect().y_range();
            ui.painter().vline(
                max_x,
                (y_range.min - 14.0)..=(y_range.max + 14.0),
                egui::Stroke::new(1.0_f32, BORDER),
            );

            // Brand mark + wordmark.
            ui.horizontal(|ui| {
                draw_orb_icon(ui, app.icon_texture.as_ref(), 28.0);
                ui.vertical(|ui| {
                    ui.spacing_mut().item_spacing.y = 0.0;
                    ui.label(
                        egui::RichText::new("ORB")
                            .color(TXT)
                            .size(15.0)
                            .strong(),
                    );
                    ui.label(
                        egui::RichText::new(t("client.brand_sub"))
                            .color(MUTED)
                            .size(10.5),
                    );
                });
            });

            ui.add_space(18.0);

            // Nav entries.
            let items = [
                (NavSection::Overview, t("client.nav_overview")),
                (NavSection::Connection, t("client.nav_connection")),
                (NavSection::Overlay, t("client.nav_overlay")),
                (NavSection::Hotkeys, t("client.nav_hotkeys")),
                (NavSection::Telemetry, t("client.nav_telemetry")),
            ];
            for (sec, label) in items {
                nav_item(ui, &mut app.ui.section, sec, label);
                ui.add_space(2.0);
            }

            // Bottom pinned live link summary + quick controls.
            ui.with_layout(egui::Layout::bottom_up(egui::Align::LEFT), |ui| {
                ui.spacing_mut().item_spacing.y = 8.0;

                // Subtle action row: Quit ORB.
                if ui
                    .add_sized(
                        egui::vec2(ui.available_width(), 28.0),
                        egui::Button::new(
                            egui::RichText::new(t("tray.exit")).size(12.0).color(MUTED),
                        )
                        .fill(egui::Color32::TRANSPARENT)
                        .stroke(egui::Stroke::new(1.0_f32, BORDER))
                        .corner_radius(6.0),
                    )
                    .clicked()
                {
                    app.request_quit(ctx);
                }

                // Quick Show/Hide HUD toggle button.
                let (visible, sc_status, relay_status, online_pilots) = {
                    let g = app.hud_state.lock().unwrap();
                    (g.visible, g.sc_status.clone(), g.relay_status.clone(), g.online_pilots)
                };
                let hud_label = if visible {
                    t("tray.hide_overlay")
                } else {
                    t("tray.show_overlay")
                };
                if ui
                    .add_sized(
                        egui::vec2(ui.available_width(), 30.0),
                        egui::Button::new(
                            egui::RichText::new(hud_label)
                                .size(12.0)
                                .color(if visible { PRIMARY } else { TXT }),
                        )
                        .fill(if visible { PRIMARY_SOFT } else { ELEVATED })
                        .stroke(egui::Stroke::new(
                            1.0_f32,
                            if visible { PRIMARY_BORDER } else { BORDER },
                        ))
                        .corner_radius(6.0),
                    )
                    .clicked()
                {
                    app.hud_state.lock().unwrap().visible = !visible;
                }

                // Live status summary well.
                egui::Frame::new()
                    .fill(SURFACE_WELL)
                    .stroke(egui::Stroke::new(1.0_f32, BORDER))
                    .corner_radius(8.0)
                    .inner_margin(egui::Margin::symmetric(10, 9))
                    .show(ui, |ui| {
                        ui.set_min_width(ui.available_width());
                        status_dot_row(ui, "Star Citizen", &sc_status);
                        ui.add_space(4.0);
                        status_dot_row(ui, "ORB Relay", &relay_status);
                        ui.add_space(4.0);
                        ui.horizontal(|ui| {
                            ui.label(egui::RichText::new(t("client.nav_fleet")).size(11.0).color(MUTED));
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                ui.label(
                                    egui::RichText::new(online_pilots.to_string())
                                        .monospace()
                                        .size(11.0)
                                        .color(TXT),
                                );
                            });
                        });
                    });
            });
        });

    // Refresh pending orb:// confirmation entry periodically so an already-open
    // Control Center window picks up a newly clicked orb:// link promptly.
    let should_poll_uri = app
        .ui
        .pending_uri_checked_at
        .is_none_or(|t| t.elapsed() >= std::time::Duration::from_millis(500));
    if should_poll_uri && refresh_pending_uri(app) {
        // Only a newly staged/replaced pending link steals focus; repeated
        // polls of the same pending identity stay quiet.
        app.bring_client_to_foreground(ctx);
    }

    // Main content pane.
    if app.ui.section != NavSection::Hotkeys && app.ui.capture.is_some() {
        set_capture(app, None);
    }
    egui::CentralPanel::default()
        .frame(egui::Frame::new().fill(BG).inner_margin(egui::Margin::symmetric(24, 20)))
        .show(ctx, |ui| {
            ui.set_max_width(700.0);
            // Keep the pending orb:// confirmation visible on every tab and
            // pinned above the scroll area so it cannot be hidden by the
            // active section or its scroll position.
            pending_uri_confirm_card(ui, app);
            egui::ScrollArea::vertical()
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    ui.set_max_width(700.0);
                    match app.ui.section {
                        NavSection::Overview => overview_section(ui, app),
                        NavSection::Connection => connection_section(ui, app),
                        NavSection::Overlay => overlay_section(ui, app),
                        NavSection::Hotkeys => hotkeys_section(ui, app),
                        NavSection::Telemetry => telemetry_section(ui, app),
                    }
                    ui.add_space(16.0);
                });
        });
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

/// Reload the pending `orb://` confirmation entry from the store and reset the
/// periodic poll timer. Returns `true` only when a new or replacement pending
/// identity appeared since the previous poll.
fn refresh_pending_uri(app: &mut OrbHudApp) -> bool {
    let next = {
        let guard = app.store.lock().unwrap();
        crate::uri_link::load_pending_connect(&guard)
    };
    let is_new = crate::uri_link::is_new_pending(
        app.ui.pending_uri.as_ref().map(|p| p.created_at_ms),
        next.as_ref().map(|p| p.created_at_ms),
    );
    app.ui.pending_uri = next;
    app.ui.pending_uri_checked_at = Some(std::time::Instant::now());
    is_new
}

fn pending_uri_confirm_card(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let Some(pending) = app.ui.pending_uri.clone() else {
        return;
    };
    let current_server = if app.config.server_grpc_addr.trim().is_empty() {
        "—".to_string()
    } else {
        app.config.server_grpc_addr.clone()
    };
    section_card_tinted(ui, WARN_SOFT, WARN, t("client.card_uri_confirm"), |ui| {
        ui.label(
            egui::RichText::new(t("client.uri_confirm_body"))
                .size(12.5)
                .color(TXT),
        );
        ui.add_space(4.0);
        ui.label(
            egui::RichText::new(t_fmt(
                "client.uri_confirm_server",
                &[&current_server, &pending.server],
            ))
            .monospace()
            .size(11.5)
            .color(TXT_SECONDARY),
        );
        ui.label(
            egui::RichText::new(t_fmt("client.uri_confirm_token", &[&pending.token_masked]))
                .monospace()
                .size(11.5)
                .color(TXT_SECONDARY),
        );
        ui.add_space(6.0);
        ui.horizontal(|ui| {
            if action_btn(ui, t("consent.approve"), true) {
                let res = {
                    let guard = app.store.lock().unwrap();
                    crate::uri_link::approve_pending_connect(&guard, pending.created_at_ms)
                };
                match res {
                    Ok(Some(link)) => apply_approved_connect(app, link),
                    Ok(None) => {
                        // The displayed entry was replaced or expired: reload the
                        // current state instead of applying an unseen link.
                        let _ = refresh_pending_uri(app);
                        app.ui.connection_notice =
                            Some((t("client.uri_confirm_stale").into(), false));
                    }
                    Err(err) => {
                        app.ui.connection_notice = Some((err, false));
                    }
                }
            }
            if action_btn(ui, t("client.cancel"), false) {
                {
                    let guard = app.store.lock().unwrap();
                    crate::uri_link::cancel_pending_connect(&guard, pending.created_at_ms);
                }
                let _ = refresh_pending_uri(app);
            }
        });
    });
    ui.add_space(12.0);
}

fn overview_section(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let (sc_status, relay_status, server_version, online_pilots, visible, interactive, pending, failed_hotkeys) = {
        let g = app.hud_state.lock().unwrap();
        (
            g.sc_status.clone(),
            g.relay_status.clone(),
            g.server_version.clone(),
            g.online_pilots,
            g.visible,
            g.interactive,
            g.pending_profile.clone(),
            g.failed_hotkeys.clone(),
        )
    };
    let (pos_hz, status_hz, callsign, rev) = {
        let p = app.profile.read().unwrap();
        (p.position_hz, p.status_hz, p.callsign.clone(), p.revision)
    };

    page_header(ui, t("client.nav_overview"), t("client.overview_desc"));

    if hotkeys::has_sc_f_key_overlap(&app.config.hotkeys) {
        section_card_tinted(ui, DANGER_SOFT, DANGER, t("client.warn_hotkeys_title"), |ui| {
            ui.label(
                egui::RichText::new(t("client.warn_hotkeys_body"))
                    .size(12.5)
                    .color(TXT),
            );
            ui.add_space(6.0);
            if action_btn(ui, t("client.warn_hotkeys_btn"), true) {
                app.ui.section = NavSection::Hotkeys;
            }
        });
        ui.add_space(12.0);
    }

    if !failed_hotkeys.is_empty() {
        section_card_tinted(ui, DANGER_SOFT, DANGER, t("hotkey.reg_title"), |ui| {
            ui.label(
                egui::RichText::new(t("hotkey.reg_hint"))
                    .size(12.5)
                    .color(TXT),
            );
            ui.add_space(4.0);
            for fail in &failed_hotkeys {
                ui.label(
                    egui::RichText::new(format!("• {}", fail.describe()))
                        .monospace()
                        .size(11.5)
                        .color(DANGER),
                );
            }
            ui.add_space(6.0);
            if action_btn(ui, t("client.warn_hotkeys_btn"), true) {
                app.ui.section = NavSection::Hotkeys;
            }
        });
        ui.add_space(12.0);
    }

    let has_token = !app.config.auth_token.trim().is_empty()
        || app.store.lock().unwrap().has_secret(SECRET_RELAY_TOKEN);
    if !has_token || matches!(relay_status, LinkStatus::Unauthenticated) {
        section_card_tinted(ui, WARN_SOFT, WARN, t("client.warn_relay_title"), |ui| {
            ui.label(
                egui::RichText::new(t("client.warn_relay_body"))
                    .size(12.5)
                    .color(TXT),
            );
            ui.add_space(6.0);
            if action_btn(ui, t("client.btn_configure_conn"), true) {
                app.ui.section = NavSection::Connection;
            }
        });
        ui.add_space(12.0);
    }

    if let Some(sv) = server_version.as_deref()
        && crate::state::is_version_mismatch(crate::state::CLIENT_VERSION, sv)
    {
        let update_state = app.ui.update_status.lock().unwrap().clone();
        section_card_tinted(ui, WARN_SOFT, WARN, t("client.update_title"), |ui| {
            ui.label(
                egui::RichText::new(t_fmt(
                    "client.update_body",
                    &[crate::state::CLIENT_VERSION, sv],
                ))
                .size(12.5)
                .color(TXT),
            );
            ui.add_space(6.0);
            match update_state {
                crate::updater::UpdateStatus::Idle => {
                    ui.horizontal(|ui| {
                        let btn = t_fmt("client.update_btn", &[sv]);
                        if action_btn(ui, &btn, true) {
                            crate::updater::start_update(
                                sv.to_string(),
                                std::sync::Arc::clone(&app.ui.update_status),
                                ui.ctx().clone(),
                            );
                        }
                        ui.add_space(6.0);
                        ui.hyperlink_to(
                            t("client.update_manual"),
                            crate::state::CLIENT_RELEASES_URL,
                        );
                    });
                }
                crate::updater::UpdateStatus::Working(msg) => {
                    ui.horizontal(|ui| {
                        ui.spinner();
                        ui.label(egui::RichText::new(msg).size(12.0).color(TXT_SECONDARY));
                    });
                }
                crate::updater::UpdateStatus::ReadyToRestart => {
                    ui.horizontal(|ui| {
                        ui.spinner();
                        ui.label(
                            egui::RichText::new(t("client.update_restarting"))
                                .size(12.0)
                                .color(OK),
                        );
                    });
                }
                crate::updater::UpdateStatus::Failed(err) => {
                    ui.label(egui::RichText::new(err).size(12.0).color(DANGER));
                    ui.add_space(4.0);
                    ui.horizontal(|ui| {
                        if action_btn(ui, t("client.update_retry"), true) {
                            crate::updater::start_update(
                                sv.to_string(),
                                std::sync::Arc::clone(&app.ui.update_status),
                                ui.ctx().clone(),
                            );
                        }
                        ui.add_space(6.0);
                        ui.hyperlink_to(
                            t("client.update_manual"),
                            crate::state::CLIENT_RELEASES_URL,
                        );
                    });
                }
            }
        });
        ui.add_space(12.0);
    }

    // Pending telemetry profile consent banner (always surfaced on Overview).
    if let Some(pending) = pending {
        section_card_tinted(ui, WARN_SOFT, WARN, t("client.card_consent"), |ui| {
            ui.label(
                egui::RichText::new(t_fmt("consent.title", &[&pending.revision.to_string()]))
                    .size(13.0)
                    .color(TXT),
            );
            let active = app.hud_state.lock().unwrap().server_profile.clone();
            let diff = crate::state::profile_diff(&active, &pending);
            if !diff.is_empty() {
                ui.add_space(2.0);
                ui.label(
                    egui::RichText::new(diff)
                        .monospace()
                        .size(11.5)
                        .color(TXT_SECONDARY),
                );
            }
            ui.add_space(6.0);
            ui.horizontal(|ui| {
                if action_btn(ui, t("consent.approve"), true) {
                    app.send_profile_decision(true);
                }
                if action_btn(ui, t("consent.deny"), false) {
                    app.send_profile_decision(false);
                }
            });
        });
        ui.add_space(12.0);
    }

    // Connection status summary card.
    section_card(ui, t("client.card_connection"), |ui| {
        info_row(ui, t("client.kv_sc_grpc"), |ui| status_pill(ui, &sc_status));
        row_divider(ui);
        info_row(ui, t("client.kv_relay_tls"), |ui| status_pill(ui, &relay_status));
        row_divider(ui);
        info_row(ui, t("client.nav_fleet"), |ui| {
            ui.label(
                egui::RichText::new(t_fmt("client.pilots_online", &[&online_pilots.to_string()]))
                    .monospace()
                    .size(12.5)
                    .color(TXT),
            );
        });
        row_divider(ui);
        info_row(ui, t("client.kv_callsign"), |ui| {
            let text = if callsign.is_empty() { "—" } else { &callsign };
            ui.label(egui::RichText::new(text).monospace().size(12.5).color(TXT));
        });
        row_divider(ui);
        info_row(ui, t("client.kv_rates"), |ui| {
            ui.label(
                egui::RichText::new(format!(
                    "{} Hz / {} Hz  ·  rev {}",
                    pos_hz, status_hz, rev
                ))
                .monospace()
                .size(12.0)
                .color(TXT_SECONDARY),
            );
        });
    });

    ui.add_space(12.0);

    // Quick actions card.
    section_card(ui, t("client.card_quick_actions"), |ui| {
        ui.horizontal_wrapped(|ui| {
            let hud_text = if visible {
                t("tray.hide_overlay")
            } else {
                t("tray.show_overlay")
            };
            if action_btn(ui, hud_text, !visible) {
                app.hud_state.lock().unwrap().visible = !visible;
            }
            let lock_text = if interactive {
                t("tray.lock_overlay")
            } else {
                t("tray.unlock_overlay")
            };
            if action_btn(ui, lock_text, false) {
                let mut g = app.hud_state.lock().unwrap();
                g.interactive = !g.interactive;
                if g.interactive {
                    g.visible = true;
                }
            }
            if action_btn(ui, t("tray.reset_overlay"), false) {
                app.reset_overlay_position();
            }
            if action_btn(ui, t("client.btn_configure_conn"), false) {
                app.ui.section = NavSection::Connection;
            }
            if matches!(relay_status, LinkStatus::Connected)
                && let Some(web_url) = relay_web_url(&app.config.server_grpc_addr)
                && action_btn(ui, t("client.btn_open_web"), false)
            {
                ui.ctx().open_url(egui::OpenUrl::new_tab(web_url));
            }
        });
        ui.add_space(8.0);
        ui.horizontal_wrapped(|ui| {
            keycap_hint(ui, &app.config.hotkeys.toggle_hud, t("client.hint_hud"));
            ui.add_space(12.0);
            keycap_hint(ui, &app.config.hotkeys.toggle_interact, t("hotkey.toggle_interact"));
            ui.add_space(12.0);
            keycap_hint(ui, &app.config.hotkeys.toggle_settings, t("client.hint_settings"));
        });
    });

    if app.debug_mode {
        ui.add_space(12.0);
        section_card(ui, "Debug", |ui| {
            ui.label(
                egui::RichText::new("Running with --debug console attached.")
                    .monospace()
                    .size(11.5)
                    .color(WARN),
            );
        });
    }
}

fn connection_section(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let logged_in = app.store.lock().unwrap().has_secret(SECRET_RELAY_TOKEN);
    let has_sc_pass = app.store.lock().unwrap().has_secret(SECRET_SC_PASSPHRASE);

    page_header(ui, t("client.nav_connection"), t("client.connection_desc"));

    // Relay account & token card.
    section_card(ui, t("client.card_account"), |ui| {
        form_row(ui, t("client.kv_relay_token"), |ui| {
            ui.horizontal(|ui| {
                input_box(ui, &mut app.ui.token, 290.0, t("client.hint_token"), !app.ui.show_token);
                let eye = if app.ui.show_token {
                    t("client.hide")
                } else {
                    t("client.show")
                };
                if action_btn(ui, eye, false) {
                    app.ui.show_token = !app.ui.show_token;
                }
            });
        });
        row_divider(ui);
        form_row(ui, t("client.kv_server_addr"), |ui| {
            ui.vertical(|ui| {
                input_box(ui, &mut app.ui.server_grpc_addr, 340.0, "https://127.0.0.1:5001", false);
                if !app.ui.server_grpc_addr.trim().is_empty()
                    && !app.ui.server_grpc_addr.trim().starts_with("https://")
                    && !app.ui.server_grpc_addr.trim().starts_with("wss://")
                {
                    ui.label(
                        egui::RichText::new("⚠ Non-TLS relay URL — use https:// or wss:// for TLS.")
                            .size(11.0)
                            .color(WARN),
                    );
                }
            });
        });
        row_divider(ui);
        form_row(ui, t("client.kv_callsign"), |ui| {
            let callsign = app.profile.read().unwrap().callsign.clone();
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new(if callsign.is_empty() { "—" } else { &callsign })
                        .monospace()
                        .size(12.5)
                        .color(TXT),
                );
                ui.label(
                    egui::RichText::new(t("client.read_only"))
                        .size(11.0)
                        .color(MUTED),
                );
            });
        });
        ui.add_space(8.0);
        ui.horizontal(|ui| {
            if action_btn(ui, t("client.save"), true) {
                save_connection(app);
            }
            if action_btn(ui, t("client.log_out"), false) {
                log_out(app);
            }
            ui.add_space(6.0);
            if logged_in {
                badge(ui, t("client.pill_token_stored"), OK, OK_SOFT);
            } else {
                badge(ui, t("client.pill_no_token"), MUTED, ELEVATED);
            }
        });

        let relay_status = app.hud_state.lock().unwrap().relay_status.clone();
        match relay_status {
            LinkStatus::Unauthenticated => {
                ui.add_space(6.0);
                ui.label(egui::RichText::new(t("client.relay_rejected")).size(12.0).color(DANGER));
            }
            LinkStatus::Error(msg) => {
                ui.add_space(6.0);
                ui.label(
                    egui::RichText::new(t_fmt("client.relay_error", &[&msg]))
                        .size(12.0)
                        .color(DANGER),
                );
            }
            _ => {}
        }
    });

    ui.add_space(12.0);

    // Star Citizen local telemetry link.
    section_card(ui, t("client.card_sc_link"), |ui| {
        form_row(ui, t("client.kv_sc_addr"), |ui| {
            input_box(ui, &mut app.ui.sc_grpc_addr, 260.0, "127.0.0.1:2942", false);
        });
        row_divider(ui);
        form_row(ui, t("client.kv_sc_passphrase"), |ui| {
            ui.horizontal(|ui| {
                input_box(ui, &mut app.ui.sc_passphrase, 240.0, t("overlay.hint_passphrase"), true);
                if action_btn(ui, t("overlay.btn_link"), false)
                    && !app.ui.sc_passphrase.trim().is_empty()
                {
                    let pass = app.ui.sc_passphrase.trim().to_string();
                    {
                        let g = app.store.lock().unwrap();
                        let _ = g.secret_set(SECRET_SC_PASSPHRASE, pass.as_bytes());
                    }
                    let _ = app.passphrase_tx.send(pass);
                    app.ui.sc_passphrase.clear();
                    app.ui.connection_notice = Some((t("client.notice_sc_pass_sent").into(), true));
                }
                if has_sc_pass {
                    badge(ui, t("client.pill_stored"), OK, OK_SOFT);
                }
            });
        });
        row_divider(ui);
        form_row(ui, t("client.kv_mock_sc"), |ui| {
            let cur = app.ui.mock_sc;
            let next = toggle_switch(ui, "mock_sc", cur);
            if next != cur {
                app.ui.mock_sc = next;
            }
            ui.label(
                egui::RichText::new(t("client.mock_sc_hint"))
                    .size(11.5)
                    .color(MUTED),
            );
        });
        ui.add_space(6.0);
        if action_btn(ui, t("client.save_endpoints"), false) {
            save_endpoints(app);
        }
    });

    if let Some((msg, ok)) = app.ui.connection_notice.clone() {
        ui.add_space(8.0);
        ui.label(
            egui::RichText::new(msg)
                .size(12.0)
                .color(if ok { OK } else { WARN }),
        );
    }

    ui.add_space(12.0);

    // Language card.
    section_card(ui, t("client.kv_language"), |ui| {
        ui.horizontal(|ui| {
            lang_segment(ui, app, "English", i18n::Locale::En);
            lang_segment(ui, app, "Italiano", i18n::Locale::It);
        });
    });
}

fn overlay_section(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let (visible, interactive) = {
        let g = app.hud_state.lock().unwrap();
        (g.visible, g.interactive)
    };

    page_header(ui, t("client.nav_overlay"), t("client.overlay_desc"));

    section_card(ui, t("client.card_overlay"), |ui| {
        form_row(ui, t("client.kv_overlay_visible"), |ui| {
            let next = toggle_switch(ui, "ov_visible", visible);
            if next != visible {
                app.hud_state.lock().unwrap().visible = next;
            }
        });
        row_divider(ui);
        form_row(ui, t("client.kv_overlay_interact"), |ui| {
            let next = toggle_switch(ui, "ov_interact", interactive);
            if next != interactive {
                let mut g = app.hud_state.lock().unwrap();
                g.interactive = next;
                if next {
                    g.visible = true;
                }
            }
            ui.label(
                egui::RichText::new(t("client.interact_hint"))
                    .size(11.5)
                    .color(MUTED),
            );
        });
        row_divider(ui);
        form_row(ui, t("client.kv_opacity"), |ui| {
            let mut op = app.ui.overlay_opacity;
            let slider = egui::Slider::new(&mut op, 0.35..=1.0)
                .show_value(false)
                .fixed_decimals(2);
            if ui.add_sized(egui::vec2(200.0, 20.0), slider).changed() {
                app.ui.overlay_opacity = op;
                app.overlay.opacity = op;
                persist_overlay(app);
            }
            ui.label(
                egui::RichText::new(format!("{:.0}%", app.ui.overlay_opacity * 100.0))
                    .monospace()
                    .size(12.0)
                    .color(TXT),
            );
        });
        row_divider(ui);
        form_row(ui, t("client.kv_layout_mode"), |ui| {
            mode_segment(ui, app, t("client.mode_standard"), false);
            mode_segment(ui, app, t("client.mode_compact"), true);
        });
        row_divider(ui);
        form_row(ui, t("client.sub_debug"), |ui| {
            let next = toggle_switch(ui, "ov_debug", app.ui.overlay_debug);
            if next != app.ui.overlay_debug {
                app.ui.overlay_debug = next;
                app.overlay.debug_line = next;
                persist_overlay(app);
            }
            ui.label(
                egui::RichText::new(t("client.debug_hint"))
                    .size(11.5)
                    .color(MUTED),
            );
        });
        row_divider(ui);
        form_row(ui, "Auto-show on alert", |ui| {
            let next = toggle_switch(ui, "ov_auto_show", app.ui.overlay_auto_show);
            if next != app.ui.overlay_auto_show {
                app.ui.overlay_auto_show = next;
                app.overlay.auto_show_on_alert = next;
                persist_overlay(app);
            }
            ui.label(
                egui::RichText::new("Reveal hidden overlay when a fleet message arrives until ACK'd")
                    .size(11.5)
                    .color(MUTED),
            );
        });
    });

    ui.add_space(12.0);

    section_card(ui, t("client.sub_geometry"), |ui| {
        form_row(ui, t("client.kv_position"), |ui| {
            ui.label(
                egui::RichText::new(format!("X {}  ·  Y {}", app.overlay.x, app.overlay.y))
                    .monospace()
                    .size(12.0)
                    .color(TXT),
            );
        });
        row_divider(ui);
        form_row(ui, t("client.kv_size"), |ui| {
            ui.label(
                egui::RichText::new(format!(
                    "{} × {} px  (min {} × {})",
                    app.overlay.w, app.overlay.h, OVERLAY_MIN_W, OVERLAY_MIN_H
                ))
                .monospace()
                .size(12.0)
                .color(TXT_SECONDARY),
            );
        });
        ui.add_space(8.0);
        if action_btn(ui, t("tray.reset_overlay"), false) {
            app.reset_overlay_position();
        }
    });
}

fn hotkeys_section(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let failed_hotkeys = app.hud_state.lock().unwrap().failed_hotkeys.clone();
    page_header(ui, t("client.nav_hotkeys"), t("client.hotkeys_desc"));

    if !failed_hotkeys.is_empty() {
        section_card_tinted(ui, DANGER_SOFT, DANGER, t("hotkey.reg_title"), |ui| {
            ui.label(
                egui::RichText::new(t("hotkey.reg_hint"))
                    .size(12.5)
                    .color(TXT),
            );
            ui.add_space(4.0);
            for fail in &failed_hotkeys {
                ui.label(
                    egui::RichText::new(format!("• {}", fail.describe()))
                        .monospace()
                        .size(11.5)
                        .color(DANGER),
                );
            }
        });
        ui.add_space(12.0);
    }

    if app.ui.hotkeys.iter().any(|k| hotkeys::is_bare_f_key(k)) {
        section_card_tinted(ui, DANGER_SOFT, DANGER, t("client.warn_hotkeys_title"), |ui| {
            ui.label(
                egui::RichText::new(t("client.warn_hotkeys_body"))
                    .size(12.5)
                    .color(TXT),
            );
        });
        ui.add_space(12.0);
    }

    section_card(ui, t("client.sub_bindings"), |ui| {
        poll_hotkey_capture(ui, app);
        let labels = [
            (HotkeyAction::ToggleHud, t("hotkey.toggle_hud"), 0),
            (HotkeyAction::ToggleInteract, t("hotkey.toggle_interact"), 1),
            (HotkeyAction::CallForHelp, t("hotkey.call_for_help"), 2),
            (HotkeyAction::AckAlert, t("hotkey.ack_alert"), 3),
            (HotkeyAction::ToggleSettings, t("hotkey.settings"), 4),
        ];

        for (i, (action, label, idx)) in labels.iter().enumerate() {
            if i > 0 {
                row_divider(ui);
            }
            let capturing = app.ui.capture == Some(*idx);
            let reg_failed = failed_hotkeys.iter().any(|f| f.action == *action);
            ui.horizontal(|ui| {
                ui.add_sized(
                    egui::vec2(210.0, 28.0),
                    egui::Label::new(egui::RichText::new(*label).size(13.0).color(TXT)),
                );
                let text = if capturing {
                    t("client.press_key")
                } else {
                    &app.ui.hotkeys[*idx]
                };
                egui::Frame::new()
                    .fill(SURFACE_WELL)
                    .stroke(egui::Stroke::new(
                        1.0_f32,
                        if capturing {
                            PRIMARY
                        } else if reg_failed {
                            DANGER
                        } else {
                            BORDER
                        },
                    ))
                    .corner_radius(6.0)
                    .inner_margin(egui::Margin::symmetric(10, 5))
                    .show(ui, |ui| {
                        ui.set_min_width(150.0);
                        ui.label(
                            egui::RichText::new(text)
                                .monospace()
                                .size(12.0)
                                .color(if capturing { PRIMARY } else { TXT }),
                        );
                    });
                ui.add_space(6.0);
                let btn_label = if capturing {
                    t("client.cancel")
                } else {
                    t("client.record")
                };
                if action_btn(ui, btn_label, capturing) {
                    set_capture(app, if capturing { None } else { Some(*idx) });
                }
                if reg_failed && !capturing {
                    ui.add_space(6.0);
                    badge(ui, t("hotkey.pill_in_use"), DANGER, DANGER_SOFT);
                }
            });
        }

        if let Some(err) = app.ui.hotkey_error.clone() {
            ui.add_space(8.0);
            ui.label(egui::RichText::new(err).size(12.0).color(DANGER));
        } else if app.ui.hotkey_saved {
            ui.add_space(8.0);
            ui.label(egui::RichText::new(t("client.saved")).size(12.0).color(OK));
        }

        ui.add_space(10.0);
        ui.horizontal(|ui| {
            if action_btn(ui, t("client.save"), true) {
                set_capture(app, None);
                save_hotkeys(app);
            }
            if action_btn(ui, t("client.reset_defaults"), false) {
                set_capture(app, None);
                let d = HotkeyGroup::defaults();
                app.ui.hotkeys = [
                    d.toggle_hud,
                    d.toggle_interact,
                    d.call_for_help,
                    d.ack_alert,
                    d.toggle_settings,
                ];
                app.ui.hotkey_error = None;
                app.ui.hotkey_saved = false;
                let _ = save_hotkeys(app);
            }
        });
    });
}

fn telemetry_section(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let (rev, pos_hz, status_hz) = {
        let p = app.profile.read().unwrap();
        (p.revision, p.position_hz, p.status_hz)
    };

    page_header(ui, t("client.nav_telemetry"), t("client.telemetry_desc"));

    section_card(ui, t("client.sub_profile"), |ui| {
        info_row(ui, t("client.kv_source"), |ui| {
            ui.label(
                egui::RichText::new(t_fmt("client.source_rev", &[&rev.to_string()]))
                    .monospace()
                    .size(12.0)
                    .color(TXT),
            );
        });
        row_divider(ui);
        info_row(ui, t("client.kv_rates"), |ui| {
            ui.label(
                egui::RichText::new(t_fmt(
                    "client.rates",
                    &[&pos_hz.to_string(), &status_hz.to_string()],
                ))
                .monospace()
                .size(12.0)
                .color(TXT),
            );
            ui.label(
                egui::RichText::new(t("client.read_only"))
                    .size(11.0)
                    .color(MUTED),
            );
        });
    });

    ui.add_space(12.0);

    section_card(ui, t("client.sub_blacklist"), |ui| {
        ui.label(
            egui::RichText::new(t("client.blacklist_hint"))
                .size(12.0)
                .color(MUTED),
        );
        ui.add_space(8.0);
        let mut changed = false;

        ui.label(egui::RichText::new(t("client.group_fields")).size(11.5).strong().color(TXT_SECONDARY));
        ui.add_space(4.0);
        ui.horizontal_wrapped(|ui| {
            for field in BLACKLIST_FIELDS {
                let on = !app.ui.disabled_fields.iter().any(|f| f == field);
                let next = toggle_chip(ui, field, on);
                if next != on {
                    set_flag(&mut app.ui.disabled_fields, field, !next);
                    changed = true;
                }
            }
        });

        ui.add_space(10.0);
        ui.label(
            egui::RichText::new(t("client.group_categories"))
                .size(11.5)
                .strong()
                .color(TXT_SECONDARY),
        );
        ui.add_space(4.0);
        ui.horizontal_wrapped(|ui| {
            for cat in BLACKLIST_CATEGORIES {
                let on = !app.ui.disabled_categories.iter().any(|c| c == cat);
                let next = toggle_chip(ui, cat, on);
                if next != on {
                    set_flag(&mut app.ui.disabled_categories, cat, !next);
                    changed = true;
                }
            }
        });

        if changed {
            {
                let g = app.store.lock().unwrap();
                let mut tel = settings::get_telemetry(&g).unwrap_or_default();
                tel.disabled_fields = app.ui.disabled_fields.clone();
                tel.disabled_categories = app.ui.disabled_categories.clone();
                let _ = settings::set_telemetry(&g, &tel);
            }
            // Apply immediately to the live throttler profile.
            app.sync_blacklist_to_live_profile();
        }
    });
}

// ---------------------------------------------------------------------------
// Reusable UI primitives
// ---------------------------------------------------------------------------

fn page_header(ui: &mut egui::Ui, title: &str, subtitle: &str) {
    ui.label(egui::RichText::new(title).size(20.0).strong().color(TXT));
    ui.add_space(2.0);
    ui.label(egui::RichText::new(subtitle).size(12.5).color(MUTED));
    ui.add_space(14.0);
}

fn nav_item(ui: &mut egui::Ui, current: &mut NavSection, target: NavSection, label: &str) {
    let active = *current == target;
    let width = ui.available_width();
    let (rect, resp) = ui.allocate_exact_size(egui::vec2(width, 32.0), egui::Sense::click());
    if active {
        ui.painter().rect_filled(rect, 6.0, PRIMARY_SOFT);
        ui.painter()
            .rect_stroke(rect, 6.0, egui::Stroke::new(1.0_f32, PRIMARY_BORDER), egui::StrokeKind::Inside);
    } else if resp.hovered() {
        ui.painter().rect_filled(rect, 6.0, ELEVATED);
    }
    let color = if active {
        PRIMARY
    } else if resp.hovered() {
        TXT
    } else {
        TXT_SECONDARY
    };
    ui.painter().text(
        egui::pos2(rect.min.x + 12.0, rect.center().y),
        egui::Align2::LEFT_CENTER,
        label,
        egui::FontId::proportional(13.0),
        color,
    );
    if resp.clicked() {
        *current = target;
    }
}

fn section_card(ui: &mut egui::Ui, title: &str, body: impl FnOnce(&mut egui::Ui)) {
    egui::Frame::new()
        .fill(SURFACE)
        .stroke(egui::Stroke::new(1.0_f32, BORDER))
        .corner_radius(10.0)
        .inner_margin(egui::Margin::symmetric(16, 14))
        .show(ui, |ui| {
            ui.set_min_width(ui.available_width());
            ui.label(egui::RichText::new(title).size(13.0).strong().color(TXT));
            ui.add_space(10.0);
            body(ui);
        });
}

fn section_card_tinted(
    ui: &mut egui::Ui,
    fill: egui::Color32,
    border: egui::Color32,
    title: &str,
    body: impl FnOnce(&mut egui::Ui),
) {
    egui::Frame::new()
        .fill(fill)
        .stroke(egui::Stroke::new(1.0_f32, border))
        .corner_radius(10.0)
        .inner_margin(egui::Margin::symmetric(16, 14))
        .show(ui, |ui| {
            ui.set_min_width(ui.available_width());
            ui.label(egui::RichText::new(title).size(13.0).strong().color(border));
            ui.add_space(8.0);
            body(ui);
        });
}

fn row_divider(ui: &mut egui::Ui) {
    ui.add_space(6.0);
    let rect = ui.available_rect_before_wrap();
    ui.painter()
        .hline(rect.x_range(), rect.min.y, egui::Stroke::new(1.0_f32, DIVIDER));
    ui.add_space(7.0);
}

fn info_row(ui: &mut egui::Ui, key: &str, add: impl FnOnce(&mut egui::Ui)) {
    ui.horizontal(|ui| {
        ui.add_sized(
            egui::vec2(160.0, 22.0),
            egui::Label::new(egui::RichText::new(key).size(12.5).color(TXT_SECONDARY)),
        );
        add(ui);
    });
}

fn form_row(ui: &mut egui::Ui, key: &str, add: impl FnOnce(&mut egui::Ui)) {
    ui.horizontal(|ui| {
        ui.add_sized(
            egui::vec2(160.0, 26.0),
            egui::Label::new(egui::RichText::new(key).size(12.5).color(TXT_SECONDARY)),
        );
        add(ui);
    });
}

fn status_dot_row(ui: &mut egui::Ui, name: &str, status: &LinkStatus) {
    let color = status_color(status);
    ui.horizontal(|ui| {
        let (dot_rect, _) = ui.allocate_exact_size(egui::vec2(8.0, 8.0), egui::Sense::hover());
        ui.painter().circle_filled(dot_rect.center(), 3.5, color);
        ui.label(egui::RichText::new(name).size(11.5).color(TXT_SECONDARY));
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            ui.label(egui::RichText::new(status.label()).monospace().size(10.5).color(color));
        });
    });
}

fn status_color(status: &LinkStatus) -> egui::Color32 {
    match status {
        LinkStatus::Connected => OK,
        LinkStatus::Connecting | LinkStatus::Unauthenticated => WARN,
        LinkStatus::Disconnected => MUTED,
        LinkStatus::Error(_) => DANGER,
    }
}

fn status_pill(ui: &mut egui::Ui, status: &LinkStatus) {
    let (fg, bg) = match status {
        LinkStatus::Connected => (OK, OK_SOFT),
        LinkStatus::Connecting | LinkStatus::Unauthenticated => (WARN, WARN_SOFT),
        LinkStatus::Disconnected => (MUTED, ELEVATED),
        LinkStatus::Error(_) => (DANGER, DANGER_SOFT),
    };
    badge(ui, status.label(), fg, bg);
}

fn badge(ui: &mut egui::Ui, text: &str, fg: egui::Color32, bg: egui::Color32) {
    egui::Frame::new()
        .fill(bg)
        .stroke(egui::Stroke::new(1.0_f32, fg.gamma_multiply(0.45)))
        .corner_radius(10.0)
        .inner_margin(egui::Margin::symmetric(9, 2))
        .show(ui, |ui| {
            ui.label(egui::RichText::new(text).monospace().size(10.5).strong().color(fg));
        });
}

fn action_btn(ui: &mut egui::Ui, text: &str, primary: bool) -> bool {
    let btn = egui::Button::new(
        egui::RichText::new(text)
            .size(12.0)
            .strong()
            .color(if primary { PRIMARY } else { TXT }),
    )
    .fill(if primary { PRIMARY_SOFT } else { ELEVATED })
    .stroke(egui::Stroke::new(
        1.0_f32,
        if primary { PRIMARY_BORDER } else { BORDER_STRONG },
    ))
    .corner_radius(6.0);
    ui.add(btn).clicked()
}

fn keycap_hint(ui: &mut egui::Ui, key: &str, label: &str) {
    ui.horizontal(|ui| {
        egui::Frame::new()
            .fill(SURFACE_WELL)
            .stroke(egui::Stroke::new(1.0_f32, BORDER_STRONG))
            .corner_radius(4.0)
            .inner_margin(egui::Margin::symmetric(6, 2))
            .show(ui, |ui| {
                ui.label(egui::RichText::new(key).monospace().size(10.5).color(TXT));
            });
        ui.label(egui::RichText::new(label).size(11.5).color(MUTED));
    });
}

fn input_box(ui: &mut egui::Ui, val: &mut String, width: f32, hint: &str, masked: bool) {
    egui::Frame::new()
        .fill(SURFACE_WELL)
        .stroke(egui::Stroke::new(1.0_f32, BORDER_STRONG))
        .corner_radius(6.0)
        .inner_margin(egui::Margin::symmetric(9, 5))
        .show(ui, |ui| {
            let output = egui::TextEdit::singleline(val)
                .frame(false)
                .font(egui::FontId::monospace(12.0))
                .text_color(TXT)
                .password(masked)
                .hint_text(egui::RichText::new(hint).color(MUTED))
                .desired_width(width)
                .show(ui);

            let text_id = output.response.id;
            let sel_range = output
                .cursor_range
                .map(|r| r.as_sorted_char_range());

            output.response.context_menu(|ui| {
                let can_copy = !masked && !val.is_empty();

                if ui
                    .add_enabled(can_copy, egui::Button::new(t("client.ctx_cut")))
                    .clicked()
                {
                    let (copied, new_cursor) = cut_selection(val, sel_range.clone());
                    ui.ctx().copy_text(copied);
                    set_text_edit_cursor(ui.ctx(), text_id, new_cursor, new_cursor);
                    ui.close_menu();
                }

                if ui
                    .add_enabled(can_copy, egui::Button::new(t("client.ctx_copy")))
                    .clicked()
                {
                    let copied = copy_selection(val, sel_range.clone());
                    ui.ctx().copy_text(copied);
                    ui.close_menu();
                }

                if ui.button(t("client.ctx_paste")).clicked() {
                    if let Some(clip) = read_os_clipboard_text() {
                        let new_cursor = paste_into(val, sel_range.clone(), &clip);
                        set_text_edit_cursor(ui.ctx(), text_id, new_cursor, new_cursor);
                    }
                    ui.close_menu();
                }

                ui.separator();

                if ui
                    .add_enabled(!val.is_empty(), egui::Button::new(t("client.ctx_select_all")))
                    .clicked()
                {
                    let len = val.chars().count();
                    set_text_edit_cursor(ui.ctx(), text_id, 0, len);
                    ui.ctx().memory_mut(|m| m.request_focus(text_id));
                    ui.close_menu();
                }
            });
        });
}

fn char_to_byte_idx(s: &str, char_idx: usize) -> usize {
    s.char_indices()
        .nth(char_idx)
        .map_or(s.len(), |(b, _)| b)
}

fn copy_selection(val: &str, sel: Option<std::ops::Range<usize>>) -> String {
    match sel {
        Some(r) if r.start < r.end => {
            let a = char_to_byte_idx(val, r.start);
            let b = char_to_byte_idx(val, r.end);
            val[a..b].to_string()
        }
        _ => val.to_string(),
    }
}

fn cut_selection(val: &mut String, sel: Option<std::ops::Range<usize>>) -> (String, usize) {
    match sel {
        Some(r) if r.start < r.end => {
            let a = char_to_byte_idx(val, r.start);
            let b = char_to_byte_idx(val, r.end);
            let cut = val[a..b].to_string();
            val.replace_range(a..b, "");
            (cut, r.start)
        }
        _ => {
            let cut = std::mem::take(val);
            (cut, 0)
        }
    }
}

fn paste_into(val: &mut String, sel: Option<std::ops::Range<usize>>, clip: &str) -> usize {
    let clean: String = clip.chars().filter(|&c| c != '\r' && c != '\n').collect();
    let inserted_chars = clean.chars().count();
    match sel {
        Some(r) => {
            let a = char_to_byte_idx(val, r.start);
            let b = char_to_byte_idx(val, r.end);
            val.replace_range(a..b, &clean);
            r.start + inserted_chars
        }
        None => {
            val.push_str(&clean);
            val.chars().count()
        }
    }
}

fn set_text_edit_cursor(ctx: &egui::Context, id: egui::Id, primary: usize, secondary: usize) {
    if let Some(mut state) = egui::TextEdit::load_state(ctx, id) {
        state.cursor.set_char_range(Some(egui::text::CCursorRange::two(
            egui::text::CCursor::new(secondary),
            egui::text::CCursor::new(primary),
        )));
        state.store(ctx, id);
    }
}

fn read_os_clipboard_text() -> Option<String> {
    arboard::Clipboard::new().ok()?.get_text().ok()
}

fn toggle_switch(ui: &mut egui::Ui, _id: impl std::hash::Hash, on: bool) -> bool {
    let (rect, resp) = ui.allocate_exact_size(egui::vec2(38.0, 20.0), egui::Sense::click());
    let mut state = on;
    if resp.clicked() {
        state = !state;
    }
    let p = ui.painter();
    let track = if state { PRIMARY } else { TOGGLE_OFF };
    p.rect(
        rect,
        10.0,
        track,
        egui::Stroke::new(1.0_f32, if state { PRIMARY } else { BORDER_STRONG }),
        egui::StrokeKind::Inside,
    );
    let r = 7.0;
    let cx = if state {
        rect.max.x - 10.0
    } else {
        rect.min.x + 10.0
    };
    p.circle_filled(
        egui::pos2(cx, rect.center().y),
        r,
        if state { KNOB_ON } else { KNOB_OFF },
    );
    state
}

fn toggle_chip(ui: &mut egui::Ui, label: &str, on: bool) -> bool {
    let resp = ui.add(
        egui::Button::new(
            egui::RichText::new(label)
                .monospace()
                .size(11.5)
                .color(if on { PRIMARY } else { MUTED }),
        )
        .fill(if on { PRIMARY_SOFT } else { SURFACE_WELL })
        .stroke(egui::Stroke::new(1.0_f32, if on { PRIMARY_BORDER } else { BORDER }))
        .corner_radius(12.0),
    );
    if resp.clicked() { !on } else { on }
}

fn lang_segment(ui: &mut egui::Ui, app: &mut OrbHudApp, label: &str, locale: i18n::Locale) {
    let active = i18n::locale() == locale;
    if action_btn(ui, label, active) && !active {
        let g = app.store.lock().unwrap();
        let mut general = settings::get_general(&g).unwrap_or_default();
        general.lang = if locale == i18n::Locale::It { "it" } else { "en" }.to_string();
        let _ = settings::set_general(&g, &general);
        drop(g);
        i18n::set_locale(locale);
        ui.ctx()
            .send_viewport_cmd(egui::ViewportCommand::Title(t("window.title_settings").to_owned()));
        app.refresh_tray_locale();
        ui.ctx().request_repaint();
    }
}

fn mode_segment(ui: &mut egui::Ui, app: &mut OrbHudApp, label: &str, compact: bool) {
    let active = app.ui.overlay_compact == compact;
    if action_btn(ui, label, active) && !active {
        app.ui.overlay_compact = compact;
        app.overlay.compact = compact;
        persist_overlay(app);
    }
}

// ---------------------------------------------------------------------------
// Actions / persistence
// ---------------------------------------------------------------------------

fn apply_approved_connect(app: &mut OrbHudApp, link: crate::uri_link::ConnectLink) {
    app.apply_relay_addr(link.server.clone());
    app.ui.server_grpc_addr = link.server.clone();
    app.ui.connection_snapshot.server_grpc_addr = link.server;
    app.ui.last_db_mtime = crate::store::db::db_mtime();
    app.config.auth_token = link.token.clone();
    app.ui.token.clear();
    let _ = app.relay_token_tx.send(link.token);
    app.ui.pending_uri = None;
    app.ui.connection_notice = Some((t("client.uri_confirm_applied").into(), true));
}

fn save_connection(app: &mut OrbHudApp) {
    let token = app.ui.token.trim().to_string();
    if token.is_empty() {
        app.ui.connection_notice = Some((t("client.notice_token_empty").into(), false));
        return;
    }
    let server_addr = {
        let g = app.store.lock().unwrap();
        let _ = g.secret_set(SECRET_RELAY_TOKEN, token.as_bytes());
        let mut general = settings::get_general(&g).unwrap_or_default();
        app.ui.merge_server_addr(&mut general);
        let _ = settings::set_general(&g, &general);
        general.server_grpc_addr
    };
    app.config.auth_token = token.clone();
    app.apply_relay_addr(server_addr);
    app.ui.token.clear();
    let _ = app.relay_token_tx.send(token);
    app.ui.connection_notice = Some((t("client.notice_saved").into(), true));
}

fn save_endpoints(app: &mut OrbHudApp) {
    let general = {
        let g = app.store.lock().unwrap();
        let mut general = settings::get_general(&g).unwrap_or_default();
        app.ui.merge_server_addr(&mut general);
        app.ui.merge_sc_endpoints(&mut general);
        let _ = settings::set_general(&g, &general);
        general
    };
    app.config.sc_grpc_addr = general.sc_grpc_addr;
    app.apply_relay_addr(general.server_grpc_addr);
    app.config.mock_sc = general.mock_sc;
    app.ui.connection_notice = Some((t("client.notice_endpoints_saved").into(), true));
}

fn log_out(app: &mut OrbHudApp) {
    let g = app.store.lock().unwrap();
    let _ = g.secret_delete(SECRET_RELAY_TOKEN);
    drop(g);
    app.config.auth_token.clear();
    app.ui.token.clear();
    let _ = app.relay_token_tx.send(String::new());
    app.ui.connection_notice = Some((t("client.notice_logged_out").into(), true));
}

fn save_hotkeys(app: &mut OrbHudApp) -> bool {
    let h = &app.ui.hotkeys;
    let bindings = [
        (HotkeyAction::ToggleHud, h[0].as_str()),
        (HotkeyAction::ToggleInteract, h[1].as_str()),
        (HotkeyAction::CallForHelp, h[2].as_str()),
        (HotkeyAction::AckAlert, h[3].as_str()),
        (HotkeyAction::ToggleSettings, h[4].as_str()),
    ];

    match hotkeys::validate(&bindings) {
        Ok(()) => {
            let group = HotkeyGroup {
                toggle_hud: h[0].clone(),
                toggle_interact: h[1].clone(),
                call_for_help: h[2].clone(),
                ack_alert: h[3].clone(),
                toggle_settings: h[4].clone(),
            };
            {
                let guard = app.store.lock().unwrap();
                let _ = settings::set_hotkeys(&guard, &group);
            }
            app.config.hotkeys = HotkeyConfig::from_group(&group);
            app.hotkeys.apply(app.config.hotkeys.clone());
            app.ui.hotkey_error = None;
            app.ui.hotkey_saved = true;
            true
        }
        Err(err) => {
            app.ui.hotkey_error = Some(err);
            app.ui.hotkey_saved = false;
            false
        }
    }
}

fn egui_key_to_binding(key: egui::Key) -> Option<String> {
    let name = key.name();
    let single_alnum =
        name.chars().count() == 1 && name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric());
    let fkey = name
        .strip_prefix('F')
        .and_then(|r| r.parse::<u8>().ok())
        .is_some_and(|n| (1..=24).contains(&n));
    if single_alnum || fkey {
        Some(name.to_string())
    } else {
        None
    }
}

fn format_combo(modifiers: &egui::Modifiers, key: &str) -> String {
    let mut s = String::new();
    if modifiers.ctrl {
        s.push_str("CTRL+");
    }
    if modifiers.alt {
        s.push_str("ALT+");
    }
    if modifiers.shift {
        s.push_str("SHIFT+");
    }
    s.push_str(key);
    s
}

/// Bindable Win32 virtual-key ranges polled as a fallback during hotkey capture
/// so virtual sources (Stream Deck, AutoHotkey, Parsec) and non-US keyboard
/// layouts always capture the exact VK that `RegisterHotKey` listens for.
#[cfg(windows)]
fn tracked_capture_vks() -> impl Iterator<Item = u16> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        VK_ESCAPE, VK_F1, VK_F24, VK_NUMPAD0, VK_NUMPAD9,
    };
    std::iter::once(VK_ESCAPE)
        .chain(VK_F1..=VK_F24)
        .chain(VK_NUMPAD0..=VK_NUMPAD9)
        .chain(0x30u16..=0x39u16) // '0'..='9'
        .chain(0x41u16..=0x5Au16) // 'A'..='Z'
}

#[cfg(windows)]
fn win32_vk_to_binding(vk: u16) -> Option<String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        VK_F1, VK_F24, VK_NUMPAD0, VK_NUMPAD9,
    };
    if (VK_F1..=VK_F24).contains(&vk) {
        Some(format!("F{}", vk - VK_F1 + 1))
    } else if (VK_NUMPAD0..=VK_NUMPAD9).contains(&vk) {
        Some(format!("NUMPAD{}", vk - VK_NUMPAD0))
    } else if (0x30..=0x39).contains(&vk) || (0x41..=0x5A).contains(&vk) {
        Some((vk as u8 as char).to_string())
    } else {
        None
    }
}

#[cfg(windows)]
fn snapshot_capture_vks(down: &mut std::collections::HashSet<u16>) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SHIFT,
    };
    down.clear();
    // Clear latched low-bit state on modifiers as well so prior taps don't bleed in.
    for mod_vk in [VK_CONTROL, VK_MENU, VK_SHIFT] {
        let _ = unsafe { GetAsyncKeyState(mod_vk as i32) };
    }
    for vk in tracked_capture_vks() {
        let state = unsafe { GetAsyncKeyState(vk as i32) };
        if (state & (0x8000u16 as i16)) != 0 {
            down.insert(vk);
        }
    }
}

/// Poll Win32 VK state for a newly pressed key (including fast virtual taps
/// from Stream Deck / Parsec that set the latched low bit `0x0001`).
/// Returns `Some(None)` if Escape was pressed (cancel), or `Some(Some((key, mods)))`.
#[cfg(windows)]
fn poll_win32_vk_capture(
    down: &mut std::collections::HashSet<u16>,
) -> Option<Option<(String, egui::Modifiers)>> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_CONTROL, VK_ESCAPE, VK_MENU, VK_SHIFT,
    };

    let mut triggered: Option<(u16, bool)> = None;
    for vk in tracked_capture_vks() {
        let state = unsafe { GetAsyncKeyState(vk as i32) };
        let is_down = (state & (0x8000u16 as i16)) != 0;
        let latched = (state & 0x0001) != 0;
        let was_down = down.contains(&vk);

        if is_down {
            down.insert(vk);
        } else {
            down.remove(&vk);
        }

        if triggered.is_none() && !was_down && (is_down || latched) {
            triggered = Some((vk, is_down));
        }
    }

    let (vk, still_down) = triggered?;
    if vk == VK_ESCAPE {
        return Some(None);
    }
    let key_str = win32_vk_to_binding(vk)?;

    let mod_active = |mod_vk: u16| -> bool {
        let state = unsafe { GetAsyncKeyState(mod_vk as i32) };
        let is_down = (state & (0x8000u16 as i16)) != 0;
        let latched = (state & 0x0001) != 0;
        // If the key is already released (instant virtual tap), also accept latched modifiers.
        is_down || (!still_down && latched)
    };
    let modifiers = egui::Modifiers {
        ctrl: mod_active(VK_CONTROL),
        alt: mod_active(VK_MENU),
        shift: mod_active(VK_SHIFT),
        ..Default::default()
    };
    Some(Some((key_str, modifiers)))
}

fn set_capture(app: &mut OrbHudApp, idx: Option<usize>) {
    app.ui.capture = idx;
    app.hotkeys.set_muted(idx.is_some());
    #[cfg(windows)]
    if idx.is_some() {
        snapshot_capture_vks(&mut app.ui.capture_vk_down);
    } else {
        app.ui.capture_vk_down.clear();
    }
}

fn poll_hotkey_capture(ui: &egui::Ui, app: &mut OrbHudApp) {
    let Some(idx) = app.ui.capture else {
        return;
    };
    ui.ctx().request_repaint();

    // 1. Check egui key events first (preserves exact WM_KEYDOWN modifier snapshot).
    //    Falls back to `physical_key` when the logical `key` is non-alphanumeric
    //    (e.g. non-US keyboard layouts or SHIFT+digit symbols over Parsec).
    let egui_press = ui.input(|i| {
        i.events.iter().find_map(|e| match e {
            egui::Event::Key {
                key,
                physical_key,
                pressed: true,
                modifiers,
                ..
            } => {
                if *key == egui::Key::Escape || *physical_key == Some(egui::Key::Escape) {
                    return Some(None);
                }
                let bound = egui_key_to_binding(*key)
                    .or_else(|| physical_key.and_then(egui_key_to_binding))?;
                Some(Some((bound, *modifiers)))
            }
            _ => None,
        })
    });

    // 2. On Windows, also poll Win32 VK state when focused. This distinguishes
    //    NUMPAD0..9 from top-row digits and catches virtual key injections
    //    (Stream Deck, Parsec, F13–F24) even when winit/egui drops them.
    #[cfg(windows)]
    let win32_press = if ui.input(|i| i.focused) {
        poll_win32_vk_capture(&mut app.ui.capture_vk_down)
    } else {
        None
    };

    #[cfg(windows)]
    let captured = match (win32_press, egui_press) {
        // Cancel if either path observed Escape.
        (Some(None), _) | (_, Some(None)) => {
            set_capture(app, None);
            return;
        }
        // Prefer Win32 VK name (matches RegisterHotKey on AZERTY/QWERTZ/Numpad/F13–F24)
        // combined with egui's exact WM_KEYDOWN modifier snapshot when both fired.
        (Some(Some((wk, _))), Some(Some((_, em)))) => Some((wk, em)),
        (None, Some(Some(pair))) => Some(pair),
        (Some(Some(pair)), None) => Some(pair),
        (None, None) => None,
    };

    #[cfg(not(windows))]
    let captured = match egui_press {
        Some(None) => {
            set_capture(app, None);
            return;
        }
        Some(Some(pair)) => Some(pair),
        None => None,
    };

    let Some((key_str, modifiers)) = captured else {
        return;
    };

    let combo = format_combo(&modifiers, &key_str);
    app.ui.hotkeys[idx] = combo.clone();
    set_capture(app, None);
    app.ui.hotkey_saved = false;
    let actions = [
        HotkeyAction::ToggleHud,
        HotkeyAction::ToggleInteract,
        HotkeyAction::CallForHelp,
        HotkeyAction::AckAlert,
        HotkeyAction::ToggleSettings,
    ];
    let bindings = [
        (actions[0], app.ui.hotkeys[0].as_str()),
        (actions[1], app.ui.hotkeys[1].as_str()),
        (actions[2], app.ui.hotkeys[2].as_str()),
        (actions[3], app.ui.hotkeys[3].as_str()),
        (actions[4], app.ui.hotkeys[4].as_str()),
    ];
    app.ui.hotkey_error = hotkeys::find_conflict(&combo, &bindings, idx).map(|other| {
        t_fmt("hotkey.conflict", &[&combo, other.label(), actions[idx].label()])
    });
}

/// Derive the web dashboard URL from the configured relay endpoint.
/// Converts `wss://`/`ws://` to `https://`/`http://`, strips relay-specific
/// path suffixes (`/grpc`, `/ws/relay`, `/orb.relay.v1.RelayService`) and the
/// default direct gRPC port (`:5001`), and rejects non-HTTP(S) schemes.
fn relay_web_url(relay_addr: &str) -> Option<String> {
    let trimmed = relay_addr.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }

    let (scheme, rest) = [
        ("https://", "https://"),
        ("http://", "http://"),
        ("wss://", "https://"),
        ("ws://", "http://"),
    ]
    .into_iter()
    .find_map(|(prefix, mapped)| strip_prefix_ascii_ci(trimmed, prefix).map(|r| (mapped, r)))?;

    let without_query = rest.split(['?', '#']).next().unwrap_or("");
    let (authority, raw_path) = match without_query.find('/') {
        Some(idx) => (&without_query[..idx], &without_query[idx..]),
        None => (without_query, ""),
    };
    if authority.is_empty() {
        return None;
    }

    let mut path = raw_path.trim_end_matches('/');
    let lower_path = path.to_ascii_lowercase();
    if let Some(idx) = lower_path.find("/orb.relay.v1.relayservice") {
        path = path[..idx].trim_end_matches('/');
    } else if lower_path.ends_with("/ws/relay") {
        path = path[..path.len() - "/ws/relay".len()].trim_end_matches('/');
    } else if lower_path.ends_with("/grpc") {
        path = path[..path.len() - "/grpc".len()].trim_end_matches('/');
    }

    // Direct gRPC deployments expose `:5001` for gRPC only; the web dashboard
    // sits on the standard port of the same host.
    let authority = if path.is_empty() && authority.ends_with(":5001") {
        &authority[..authority.len() - ":5001".len()]
    } else {
        authority
    };
    if authority.is_empty() {
        return None;
    }

    Some(format!("{scheme}{authority}{path}"))
}

fn strip_prefix_ascii_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let bytes = s.as_bytes();
    let pbytes = prefix.as_bytes();
    if bytes.len() >= pbytes.len() && bytes[..pbytes.len()].eq_ignore_ascii_case(pbytes) {
        Some(&s[pbytes.len()..])
    } else {
        None
    }
}

fn set_flag(list: &mut Vec<String>, item: &str, present: bool) {
    if present {
        if !list.iter().any(|s| s == item) {
            list.push(item.to_string());
        }
    } else {
        list.retain(|s| s != item);
    }
}

fn persist_overlay(app: &mut OrbHudApp) {
    let guard = app.store.lock().unwrap();
    let mut o = settings::get_overlay(&guard).unwrap_or_default();
    o.resizable = app.ui.overlay_resizable;
    o.debug_line = app.ui.overlay_debug;
    o.opacity = app.ui.overlay_opacity.clamp(0.35, 1.0);
    o.compact = app.ui.overlay_compact;
    o.auto_show_on_alert = app.ui.overlay_auto_show;
    o.x = app.overlay.x;
    o.y = app.overlay.y;
    o.w = app.overlay.w.max(OVERLAY_MIN_W);
    o.h = app.overlay.h.max(OVERLAY_MIN_H);
    let _ = settings::set_overlay(&guard, &o);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex, RwLock};
    use tokio::sync::{mpsc, watch};

    fn temp_store(name: &str) -> (crate::store::db::Store, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "orb-client-ui-{}-{}.db",
            name,
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        (crate::store::db::Store::open_at(&path).unwrap(), path)
    }

    fn ui_from_general(general: &GeneralGroup) -> ClientUiState {
        ClientUiState::from_store(
            general,
            &HotkeyGroup::defaults(),
            &OverlayGroup::defaults(),
            &TelemetryGroup::defaults(),
        )
    }

    fn test_app_with_watches() -> (
        OrbHudApp,
        watch::Receiver<String>,
        watch::Receiver<String>,
        std::path::PathBuf,
    ) {
        let (store, path) = temp_store("watches");
        let config = crate::config::ClientConfig::default();
        let (relay_tx, _relay_rx) = mpsc::channel(8);
        let (passphrase_tx, _pass_rx) = mpsc::unbounded_channel();
        let (ctx_tx, _ctx_rx) = watch::channel(None::<egui::Context>);
        let (token_tx, token_rx) = watch::channel(config.auth_token.clone());
        let (addr_tx, addr_rx) = watch::channel(config.server_grpc_addr.clone());
        let (action_tx, _action_rx) = mpsc::unbounded_channel();
        let hud_state = Arc::new(Mutex::new(crate::state::HudState::default()));
        let app = OrbHudApp::new(
            config,
            Arc::clone(&hud_state),
            Arc::new(RwLock::new(
                crate::proto::orb::relay::v1::TelemetryProfile::client_default(),
            )),
            relay_tx,
            passphrase_tx,
            ctx_tx,
            token_tx,
            addr_tx,
            Arc::new(Mutex::new(store)),
            crate::hotkeys::spawn_hotkey_listener(
                crate::config::HotkeyConfig::default(),
                action_tx,
                hud_state,
            ),
            Arc::new(crate::tray::TrayCommands::default()),
            false,
        );
        (app, token_rx, addr_rx, path)
    }

    #[test]
    fn refresh_pending_uri_signals_only_new_identities_and_keeps_section() {
        let (mut app, _token_rx, _addr_rx, path) = test_app_with_watches();
        let general = settings::get_general(&app.store.lock().unwrap()).unwrap();
        app.ui = ui_from_general(&general);
        app.ui.section = NavSection::Telemetry;

        assert!(!refresh_pending_uri(&mut app));
        assert!(app.ui.pending_uri.is_none());

        let first = crate::uri_link::ConnectLink {
            server: "https://first.example.org/grpc".into(),
            token: "orb_live_first_token_1111".into(),
        };
        crate::uri_link::stage_pending_connect(&app.store.lock().unwrap(), &first).unwrap();
        assert!(refresh_pending_uri(&mut app));
        assert_eq!(app.ui.pending_uri.as_ref().unwrap().server, first.server);
        // The card is rendered globally, so the active tab is left untouched.
        assert_eq!(app.ui.section, NavSection::Telemetry);

        // Repeated polls for the same pending identity must not steal focus.
        assert!(!refresh_pending_uri(&mut app));
        assert!(!refresh_pending_uri(&mut app));

        // A replacement link has a new identity and triggers again.
        std::thread::sleep(std::time::Duration::from_millis(5));
        let second = crate::uri_link::ConnectLink {
            server: "https://second.example.org/grpc".into(),
            token: "orb_live_second_token_2222".into(),
        };
        crate::uri_link::stage_pending_connect(&app.store.lock().unwrap(), &second).unwrap();
        assert!(refresh_pending_uri(&mut app));
        assert_eq!(app.ui.pending_uri.as_ref().unwrap().server, second.server);
        assert_eq!(app.ui.section, NavSection::Telemetry);

        // Clearing the pending entry is not a new prompt.
        crate::uri_link::clear_pending_connect(&app.store.lock().unwrap());
        assert!(!refresh_pending_uri(&mut app));
        assert!(app.ui.pending_uri.is_none());

        drop(app);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn save_connection_sends_new_relay_address() {
        let (mut app, token_rx, addr_rx, path) = test_app_with_watches();
        let general = settings::get_general(&app.store.lock().unwrap()).unwrap();
        app.ui = ui_from_general(&general);
        app.ui.token = "orb_live_token".into();
        app.ui.server_grpc_addr = "https://new.example.org/grpc".into();

        save_connection(&mut app);

        assert_eq!(app.config.server_grpc_addr, "https://new.example.org/grpc");
        assert_eq!(*addr_rx.borrow(), "https://new.example.org/grpc");
        assert_eq!(*token_rx.borrow(), "orb_live_token");
        let saved = settings::get_general(&app.store.lock().unwrap()).unwrap();
        assert_eq!(saved.server_grpc_addr, "https://new.example.org/grpc");
        drop(app);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn save_endpoints_sends_new_relay_address() {
        let (mut app, _token_rx, addr_rx, path) = test_app_with_watches();
        let general = settings::get_general(&app.store.lock().unwrap()).unwrap();
        app.ui = ui_from_general(&general);
        app.ui.server_grpc_addr = "https://endpoints.example.org/grpc".into();
        app.ui.sc_grpc_addr = "127.0.0.1:3942".into();

        save_endpoints(&mut app);

        assert_eq!(app.config.server_grpc_addr, "https://endpoints.example.org/grpc");
        assert_eq!(*addr_rx.borrow(), "https://endpoints.example.org/grpc");
        assert_eq!(app.config.sc_grpc_addr, "127.0.0.1:3942");
        drop(app);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn approved_connect_link_sends_new_server_address_and_token() {
        let (mut app, token_rx, addr_rx, path) = test_app_with_watches();
        let general = settings::get_general(&app.store.lock().unwrap()).unwrap();
        app.ui = ui_from_general(&general);

        apply_approved_connect(
            &mut app,
            crate::uri_link::ConnectLink {
                server: "https://approved.example.org/grpc".into(),
                token: "orb_live_approved".into(),
            },
        );

        assert_eq!(app.config.server_grpc_addr, "https://approved.example.org/grpc");
        assert_eq!(app.ui.server_grpc_addr, "https://approved.example.org/grpc");
        assert_eq!(
            app.ui.connection_snapshot.server_grpc_addr,
            "https://approved.example.org/grpc"
        );
        assert_eq!(app.config.auth_token, "orb_live_approved");
        assert_eq!(*addr_rx.borrow(), "https://approved.example.org/grpc");
        assert_eq!(*token_rx.borrow(), "orb_live_approved");
        drop(app);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn saving_endpoints_preserves_externally_applied_server_address() {
        let (store, path) = temp_store("preserve-uri");
        let initial = GeneralGroup {
            server_grpc_addr: "https://old.example.org/grpc".into(),
            ..GeneralGroup::defaults()
        };
        settings::set_general(&store, &initial).unwrap();
        let mut ui = ui_from_general(&initial);

        // An orb:// link updates the DB while the settings window stays open.
        let link = crate::uri_link::ConnectLink {
            server: "https://new.example.org/grpc".into(),
            token: "orb_live_new".into(),
        };
        crate::uri_link::apply_connect_uri(&store, &link).unwrap();

        // The user only changes the SC endpoint and clicks "Save endpoints".
        ui.sc_grpc_addr = "127.0.0.1:3942".into();
        ui.mock_sc = true;
        let mut general = settings::get_general(&store).unwrap();
        ui.merge_server_addr(&mut general);
        ui.merge_sc_endpoints(&mut general);
        settings::set_general(&store, &general).unwrap();

        let saved = settings::get_general(&store).unwrap();
        assert_eq!(saved.server_grpc_addr, "https://new.example.org/grpc");
        assert_eq!(saved.sc_grpc_addr, "127.0.0.1:3942");
        assert!(saved.mock_sc);
        assert_eq!(ui.server_grpc_addr, "https://new.example.org/grpc");
        assert_eq!(
            ui.connection_snapshot.server_grpc_addr,
            "https://new.example.org/grpc"
        );
        drop(store);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn edited_server_address_wins_over_external_value() {
        let general = GeneralGroup::defaults();
        let mut ui = ui_from_general(&general);
        ui.server_grpc_addr = "https://typed.example.org/grpc".into();

        let mut fresh = general.clone();
        fresh.server_grpc_addr = "https://uri.example.org/grpc".into();
        ui.merge_server_addr(&mut fresh);

        assert_eq!(fresh.server_grpc_addr, "https://typed.example.org/grpc");
        assert_eq!(ui.server_grpc_addr, "https://typed.example.org/grpc");
    }

    #[test]
    fn refresh_adopts_external_changes_without_clobbering_edited_fields() {
        let general = GeneralGroup::defaults();
        let mut ui = ui_from_general(&general);
        ui.server_grpc_addr = "https://draft.example.org/grpc".into();

        let fresh = GeneralGroup {
            sc_grpc_addr: "127.0.0.1:3942".into(),
            server_grpc_addr: "https://uri.example.org/grpc".into(),
            mock_sc: true,
            ..general
        };
        ui.refresh_connection_from_db(&fresh);

        // Untouched fields follow the DB; the edited server draft is kept.
        assert_eq!(ui.sc_grpc_addr, "127.0.0.1:3942");
        assert!(ui.mock_sc);
        assert_eq!(ui.server_grpc_addr, "https://draft.example.org/grpc");
        assert_eq!(
            ui.connection_snapshot.server_grpc_addr,
            "https://uri.example.org/grpc"
        );

        // Saving the draft then persists the user's edit.
        let mut saved = fresh;
        ui.merge_server_addr(&mut saved);
        assert_eq!(saved.server_grpc_addr, "https://draft.example.org/grpc");
    }

    #[test]
    fn combo_format_round_trips_through_parser() {
        let mods = egui::Modifiers {
            ctrl: true,
            shift: true,
            ..Default::default()
        };
        let combo = format_combo(&mods, "F12");
        assert_eq!(combo, "CTRL+SHIFT+F12");
        let spec = crate::hotkeys::parse_hotkey(&combo).unwrap();
        assert!(spec.ctrl && spec.shift && !spec.alt);
        assert_eq!(spec.key, crate::hotkeys::HotkeyKey::F(12));
    }

    #[test]
    fn combo_no_modifiers() {
        let mods = egui::Modifiers::default();
        assert_eq!(format_combo(&mods, "J"), "J");
    }

    #[test]
    fn key_mapping_accepts_bindable_keys() {
        assert_eq!(egui_key_to_binding(egui::Key::F12).as_deref(), Some("F12"));
        assert_eq!(egui_key_to_binding(egui::Key::F13).as_deref(), Some("F13"));
        assert_eq!(egui_key_to_binding(egui::Key::F24).as_deref(), Some("F24"));
        assert_eq!(egui_key_to_binding(egui::Key::F1).as_deref(), Some("F1"));
        assert_eq!(egui_key_to_binding(egui::Key::J).as_deref(), Some("J"));
        assert_eq!(egui_key_to_binding(egui::Key::Num7).as_deref(), Some("7"));
    }

    #[test]
    fn key_mapping_rejects_unbindable_keys() {
        assert_eq!(egui_key_to_binding(egui::Key::F25), None);
        assert_eq!(egui_key_to_binding(egui::Key::ArrowUp), None);
        assert_eq!(egui_key_to_binding(egui::Key::Space), None);
        assert_eq!(egui_key_to_binding(egui::Key::Enter), None);
    }

    #[cfg(windows)]
    #[test]
    fn win32_vk_to_binding_maps_extended_f_keys_and_numpad() {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            VK_F13, VK_F24, VK_NUMPAD0, VK_NUMPAD9,
        };
        assert_eq!(win32_vk_to_binding(VK_F13).as_deref(), Some("F13"));
        assert_eq!(win32_vk_to_binding(VK_F24).as_deref(), Some("F24"));
        assert_eq!(win32_vk_to_binding(VK_NUMPAD0).as_deref(), Some("NUMPAD0"));
        assert_eq!(win32_vk_to_binding(VK_NUMPAD9).as_deref(), Some("NUMPAD9"));
        assert_eq!(win32_vk_to_binding(b'H' as u16).as_deref(), Some("H"));
        assert_eq!(win32_vk_to_binding(b'5' as u16).as_deref(), Some("5"));
    }

    #[test]
    fn relay_web_url_derives_dashboard_origin_from_relay_endpoints() {
        assert_eq!(
            relay_web_url("https://orb.example.org/grpc").as_deref(),
            Some("https://orb.example.org")
        );
        assert_eq!(
            relay_web_url("https://orb.example.org:8443/grpc/").as_deref(),
            Some("https://orb.example.org:8443")
        );
        assert_eq!(
            relay_web_url("https://orb.example.org/orb/grpc").as_deref(),
            Some("https://orb.example.org/orb")
        );
        assert_eq!(
            relay_web_url("wss://orb.example.org/ws/relay").as_deref(),
            Some("https://orb.example.org")
        );
        assert_eq!(
            relay_web_url("ws://127.0.0.1:8080/ws/relay").as_deref(),
            Some("http://127.0.0.1:8080")
        );
        assert_eq!(
            relay_web_url("https://orb.example.org:5001").as_deref(),
            Some("https://orb.example.org")
        );
        assert_eq!(relay_web_url(""), None);
        assert_eq!(relay_web_url("file:///etc/passwd"), None);
        assert_eq!(relay_web_url("javascript:alert(1)"), None);
        assert_eq!(relay_web_url("https://"), None);
    }

    #[test]
    fn context_menu_copy_cut_paste_helpers_handle_selection_and_newlines() {
        let mut s = "https://orb.example.org/grpc".to_string();
        assert_eq!(copy_selection(&s, None), "https://orb.example.org/grpc");
        assert_eq!(copy_selection(&s, Some(8..11)), "orb");

        let (cut, cursor) = cut_selection(&mut s, Some(23..28));
        assert_eq!(cut, "/grpc");
        assert_eq!(cursor, 23);
        assert_eq!(s, "https://orb.example.org");

        let next = paste_into(&mut s, Some(23..23), "/ws/relay\r\n");
        assert_eq!(s, "https://orb.example.org/ws/relay");
        assert_eq!(next, 32);
    }
}
