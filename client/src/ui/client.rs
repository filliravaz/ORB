use eframe::egui;

use crate::config::HotkeyConfig;
use crate::hotkeys::{self, HotkeyAction};
use crate::i18n::{self, t, t_fmt};
use crate::state::LinkStatus;
use crate::store::db::SECRET_RELAY_TOKEN;
use crate::store::settings::{
    self, GeneralGroup, HotkeyGroup, OverlayGroup, TelemetryGroup,
};

use super::OrbHudApp;

// ---------------------------------------------------------------------------
// Palette — Pathfinder-style smooth dark navy (from .agents/ui-mock.html)
// ---------------------------------------------------------------------------

/// Surface / window backdrop (opaque so the transparent OS window reads as a
/// normal dark window).
const BG: egui::Color32 = egui::Color32::from_rgb(0x0d, 0x1a, 0x23);
/// Card body (one step lighter than the surface).
const CARD: egui::Color32 = egui::Color32::from_rgb(0x0f, 0x20, 0x29);
/// Thin card / input border.
const BORDER: egui::Color32 = egui::Color32::from_rgb(0x1c, 0x35, 0x41);
/// Softer border used for inner subsection rules (premultiplied rgba .5).
const BORDER_SOFT: egui::Color32 = egui::Color32::from_rgba_premultiplied(14, 27, 33, 128);
/// Teal accent.
const ACCENT: egui::Color32 = egui::Color32::from_rgb(0x3f, 0xc9, 0xe8);
/// Dimmed teal used for secondary button borders (premultiplied rgba .35).
const ACCENT_DIM: egui::Color32 = egui::Color32::from_rgba_premultiplied(22, 70, 81, 89);
/// Primary text.
const TXT: egui::Color32 = egui::Color32::from_rgb(0xc9, 0xdc, 0xe6);
/// Muted text / keys.
const MUTED: egui::Color32 = egui::Color32::from_rgb(0x6f, 0x8c, 0x99);
/// Dimmest text / hints.
const DIM: egui::Color32 = egui::Color32::from_rgb(0x48, 0x62, 0x6d);
const GREEN: egui::Color32 = egui::Color32::from_rgb(0x39, 0xd9, 0x7e);
const AMBER: egui::Color32 = egui::Color32::from_rgb(0xe8, 0xa3, 0x3d);
const RED: egui::Color32 = egui::Color32::from_rgb(0xff, 0x5c, 0x5c);
/// Text-edit / input background.
const INPUT_BG: egui::Color32 = egui::Color32::from_rgb(0x08, 0x13, 0x1a);
/// Toggle track when off.
const TOGGLE_OFF: egui::Color32 = egui::Color32::from_rgb(0x12, 0x30, 0x3d);
/// Toggle knob when on (dark, sits on the teal track).
const KNOB_ON: egui::Color32 = egui::Color32::from_rgb(0x04, 0x22, 0x2b);

/// Blacklist catalogue shown in the Telemetry panel.
///
/// Toggled-off entries are *not sent* to the server; local HUD rendering is
/// unaffected (S8 applies them on the send path only).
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

/// Which tab of the Client UI is showing. UI-only; not persisted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum UiTab {
    #[default]
    Status,
    Settings,
}

/// Editable draft state for the Client UI. Lives across frames so typing and
/// validation survive repaints.
#[derive(Debug, Default)]
pub struct ClientUiState {
    pub callsign: String,
    /// Draft relay token pasted by the user; saved (encrypted) on Save.
    pub token: String,
    pub hotkeys: [String; 5],
    pub hotkey_error: Option<String>,
    pub hotkey_saved: bool,
    /// Index of the binding currently awaiting a key press (None = not capturing).
    /// Only one row can be capturing at a time.
    pub capture: Option<usize>,
    pub overlay_x: i32,
    pub overlay_y: i32,
    pub overlay_w: u32,
    pub overlay_h: u32,
    pub overlay_resizable: bool,
    pub overlay_debug: bool,
    pub disabled_fields: Vec<String>,
    pub disabled_categories: Vec<String>,
    pub account_notice: Option<String>,
    pub initialized: bool,
    /// Active tab (STATUS / SETTINGS).
    pub tab: UiTab,
    /// Simple/Advanced segmented pill in the header (false = Advanced).
    pub simple: bool,
}

impl ClientUiState {
    fn from_store(
        general: &GeneralGroup,
        hotkeys: &HotkeyGroup,
        overlay: &OverlayGroup,
        telemetry: &TelemetryGroup,
    ) -> Self {
        Self {
            callsign: general.callsign.clone(),
            token: String::new(),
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
            overlay_x: overlay.x,
            overlay_y: overlay.y,
            overlay_w: overlay.w,
            overlay_h: overlay.h,
            overlay_resizable: overlay.resizable,
            overlay_debug: overlay.debug_line,
            disabled_fields: telemetry.disabled_fields.clone(),
            disabled_categories: telemetry.disabled_categories.clone(),
            account_notice: None,
            initialized: true,
            tab: UiTab::Status,
            simple: false,
        }
    }
}

/// Client UI surface: account, hotkeys, telemetry profile and overlay options.
///
/// The native window is always created transparent (so the Overlay surface can
/// be see-through), which means this surface must paint its own opaque
/// background or the OS window would show through as black.
pub fn show(ctx: &egui::Context, app: &mut OrbHudApp) {
    // Seed the drafts from the store once.
    if !app.ui.initialized {
        let guard = app.store.lock().unwrap();
        let general = settings::get_general(&guard).unwrap_or_default();
        let hotkeys = settings::get_hotkeys(&guard).unwrap_or_default();
        let overlay = settings::get_overlay(&guard).unwrap_or_default();
        let telemetry = settings::get_telemetry(&guard).unwrap_or_default();
        drop(guard);
        app.ui = ClientUiState::from_store(&general, &hotkeys, &overlay, &telemetry);
    }

    // Footer pinned to the bottom of the window.
    egui::TopBottomPanel::bottom("orb_client_footer")
        .frame(
            egui::Frame::new()
                .fill(BG)
                .stroke(egui::Stroke::new(1.0_f32, BORDER))
                .inner_margin(egui::Margin::symmetric(8, 8)),
        )
        .show(ctx, |ui| {
            ui.horizontal_centered(|ui| {
                kbd_hint(ui, &app.config.hotkeys.toggle_settings, t("client.hint_settings"));
                ui.add_space(24.0);
                kbd_hint(ui, &app.config.hotkeys.toggle_hud, t("client.hint_hud"));
                ui.add_space(24.0);
                kbd_hint(ui, &app.config.hotkeys.call_for_help, t("client.hint_help"));
            });
        });

    // Opaque backdrop for the whole client surface.
    egui::CentralPanel::default()
        .frame(egui::Frame::NONE.fill(BG))
        .show(ctx, |ui| {
            // Header bar: ORB + Simple/Advanced pill + window glyphs.
            let hdr = egui::Frame::new()
                .fill(BG)
                .inner_margin(egui::Margin::symmetric(12, 8))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            egui::RichText::new("ORB")
                                .color(ACCENT)
                                .size(14.0)
                                .strong(),
                        );
                        segmented(ui, app);
                        ui.with_layout(
                            egui::Layout::right_to_left(egui::Align::Center),
                            |ui| {
                                ui.label(
                                    egui::RichText::new("? — ▢ ✕")
                                        .color(MUTED)
                                        .size(11.0),
                                );
                            },
                        );
                    });
                })
                .response;
            ui.painter()
                .hline(hdr.rect.x_range(), hdr.rect.max.y, egui::Stroke::new(1.0_f32, BORDER));

            // Tab bar: STATUS | SETTINGS with a teal underline on the active tab.
            let tabs = egui::Frame::new()
                .fill(BG)
                .inner_margin(egui::Margin::ZERO)
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        let w = ui.available_width() / 2.0;
                        tab_button(ui, app, t("client.tab_status"), UiTab::Status, w);
                        tab_button(ui, app, t("client.tab_settings"), UiTab::Settings, w);
                    });
                })
                .response;
            ui.painter()
                .hline(tabs.rect.x_range(), tabs.rect.max.y, egui::Stroke::new(1.0_f32, BORDER));

            // Tab body.
            egui::ScrollArea::vertical()
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    ui.add_space(10.0);
                    match app.ui.tab {
                        UiTab::Status => status_tab(ui, app),
                        UiTab::Settings => settings_tab(ui, app),
                    }
                    ui.add_space(10.0);
                });
        });
}

// ---------------------------------------------------------------------------
// Header / tabs / footer chrome
// ---------------------------------------------------------------------------

/// Simple/Advanced segmented pill. Clicking a segment selects it.
fn segmented(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let outer = egui::Frame::new()
        .stroke(egui::Stroke::new(1.0_f32, BORDER))
        .corner_radius(6.0)
        .inner_margin(egui::Margin::ZERO);
    outer.show(ui, |ui| {
        ui.horizontal(|ui| {
            segment(ui, app, t("client.simple"), app.ui.simple, true);
            segment(ui, app, t("client.advanced"), !app.ui.simple, false);
        });
    });
}

fn segment(ui: &mut egui::Ui, app: &mut OrbHudApp, label: &str, active: bool, selects_simple: bool) {
    let color = if active { KNOB_ON } else { MUTED };
    let galley = ui.fonts(|f| {
        f.layout_no_wrap(label.to_string(), egui::FontId::proportional(10.0), color)
    });
    let size = egui::vec2(galley.rect.width() + 20.0, 18.0);
    let (rect, resp) = ui.allocate_exact_size(size, egui::Sense::click());
    if active {
        ui.painter().rect_filled(rect, 4.0, ACCENT);
    }
    ui.painter().galley(
        rect.center() - egui::vec2(galley.rect.width() / 2.0, galley.rect.height() / 2.0),
        galley,
        color,
    );
    if resp.clicked() {
        app.ui.simple = selects_simple;
    }
}

/// EN/IT language segment button: persists `general.lang`, switches the live
/// locale and repaints so every surface re-renders in the new language.
fn lang_button(ui: &mut egui::Ui, app: &mut OrbHudApp, label: &str, locale: i18n::Locale) {
    let active = i18n::locale() == locale;
    let color = if active { KNOB_ON } else { MUTED };
    let galley = ui.fonts(|f| {
        f.layout_no_wrap(label.to_string(), egui::FontId::proportional(10.0), color)
    });
    let size = egui::vec2(galley.rect.width() + 16.0, 18.0);
    let (rect, resp) = ui.allocate_exact_size(size, egui::Sense::click());
    if active {
        ui.painter().rect_filled(rect, 4.0, ACCENT);
    }
    ui.painter().galley(
        rect.center() - egui::vec2(galley.rect.width() / 2.0, galley.rect.height() / 2.0),
        galley,
        color,
    );
    if resp.clicked() && !active {
        let g = app.store.lock().unwrap();
        let mut general = settings::get_general(&g).unwrap_or_default();
        general.lang = if locale == i18n::Locale::It { "it" } else { "en" }.to_string();
        let _ = settings::set_general(&g, &general);
        drop(g);
        i18n::set_locale(locale);
        ui.ctx().request_repaint();
    }
}

fn tab_button(ui: &mut egui::Ui, app: &mut OrbHudApp, label: &str, tab: UiTab, w: f32) {
    let (rect, resp) = ui.allocate_exact_size(egui::vec2(w, 30.0), egui::Sense::click());
    let active = app.ui.tab == tab;
    let color = if active { ACCENT } else { MUTED };
    let galley = ui.fonts(|f| {
        f.layout_no_wrap(label.to_string(), egui::FontId::proportional(11.0), color)
    });
    ui.painter().galley(
        rect.center() - egui::vec2(galley.rect.width() / 2.0, galley.rect.height() / 2.0),
        galley,
        color,
    );
    if active {
        ui.painter()
            .hline(rect.x_range(), rect.max.y - 1.0, egui::Stroke::new(2.0_f32, ACCENT));
    }
    if resp.clicked() {
        app.ui.tab = tab;
    }
}

/// A `Ctrl+F12`-style key chip followed by its action label.
fn kbd_hint(ui: &mut egui::Ui, key: &str, label: &str) {
    ui.horizontal(|ui| {
        let chip = egui::Frame::new()
            .stroke(egui::Stroke::new(1.0_f32, DIM))
            .corner_radius(4.0)
            .inner_margin(egui::Margin::symmetric(5, 0));
        chip.show(ui, |ui| {
            ui.label(egui::RichText::new(key).monospace().size(9.0).color(MUTED));
        });
        ui.label(egui::RichText::new(format!(" {label}")).size(10.0).color(MUTED));
    });
}

// ---------------------------------------------------------------------------
// Shared card / row / pill / toggle primitives
// ---------------------------------------------------------------------------

/// A rounded card with a teal uppercase header and an optional right-aligned
/// tag (e.g. DEBUG / TBD).
fn card(
    ui: &mut egui::Ui,
    app: &mut OrbHudApp,
    title: &str,
    tag: Option<(&str, egui::Color32)>,
    body: impl FnOnce(&mut egui::Ui, &mut OrbHudApp),
) {
    let frame = egui::Frame::new()
        .fill(CARD)
        .stroke(egui::Stroke::new(1.0_f32, BORDER))
        .corner_radius(8.0)
        .inner_margin(egui::Margin::symmetric(12, 8))
        .outer_margin(egui::Margin::symmetric(12, 5));
    frame.show(ui, |ui| {
        // Stretch the card to the full available width so every card is the
        // same width. egui frames otherwise shrink to their content, which is
        // why the cards used to come out different widths.
        ui.set_min_width(ui.max_rect().width());
        ui.horizontal(|ui| {
            ui.label(
                egui::RichText::new(title.to_uppercase())
                    .color(ACCENT)
                    .size(10.0)
                    .strong(),
            );
            if let Some((tag, color)) = tag {
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.label(egui::RichText::new(tag).color(color).size(10.0));
                });
            }
        });
        ui.add_space(6.0);
        body(ui, app);
    });
}

/// An inner subsection: optional thin top rule, a muted uppercase title and
/// the body. `first` suppresses the rule for the first subsection.
fn subsection(
    ui: &mut egui::Ui,
    app: &mut OrbHudApp,
    first: bool,
    title: &str,
    body: impl FnOnce(&mut egui::Ui, &mut OrbHudApp),
) {
    if !first {
        ui.add_space(8.0);
        // Span the rule across the full width of the card (the whole content
        // area), not just the width of the content above it.
        ui.painter().hline(
            ui.max_rect().x_range(),
            ui.cursor().min.y,
            egui::Stroke::new(1.0_f32, BORDER_SOFT),
        );
        ui.add_space(8.0);
    }
    if !title.is_empty() {
        ui.label(
            egui::RichText::new(title.to_uppercase())
                .color(MUTED)
                .size(10.0),
        );
        ui.add_space(6.0);
    }
    body(ui, app);
}

/// A key/value row: a fixed 120px muted key followed by the value widget.
fn kv_row(ui: &mut egui::Ui, key: &str, add: impl FnOnce(&mut egui::Ui)) {
    ui.horizontal(|ui| {
        ui.add_sized(
            egui::vec2(120.0, ui.text_style_height(&egui::TextStyle::Body)),
            egui::Label::new(egui::RichText::new(key).color(MUTED).size(11.0)),
        );
        add(ui);
    });
}

/// A small rounded status pill with a colored border and label.
fn pill(ui: &mut egui::Ui, text: &str, color: egui::Color32) {
    let galley = ui.fonts(|f| {
        f.layout_no_wrap(text.to_string(), egui::FontId::proportional(9.0), color)
    });
    let size = egui::vec2(galley.rect.width() + 14.0, galley.rect.height() + 4.0);
    let (rect, _) = ui.allocate_exact_size(size, egui::Sense::hover());
    ui.painter().rect_stroke(
        rect,
        rect.height() / 2.0,
        egui::Stroke::new(1.0_f32, color),
        egui::StrokeKind::Inside,
    );
    ui.painter().galley(
        rect.min + egui::vec2(7.0, (rect.height() - galley.rect.height()) / 2.0),
        galley,
        color,
    );
}

/// Map a link status to a colored pill. The text comes from
/// [`LinkStatus::label`] so both surfaces share one translated copy.
fn status_pill(ui: &mut egui::Ui, status: &LinkStatus) {
    let color = match status {
        LinkStatus::Connected => GREEN,
        LinkStatus::Connecting => AMBER,
        LinkStatus::Disconnected => MUTED,
        LinkStatus::Unauthenticated => AMBER,
        LinkStatus::Error(_) => RED,
    };
    pill(ui, status.label(), color);
}

/// A pill-style toggle switch (34x18). Returns the new state.
fn toggle_switch(ui: &mut egui::Ui, id: impl std::hash::Hash, on: bool) -> bool {
    let (rect, resp) =
        ui.allocate_exact_size(egui::vec2(34.0, 18.0), egui::Sense::click());
    let mut on = on;
    if resp.clicked() {
        on = !on;
    }
    let _ = id; // id is implicit via allocate_exact_size's auto-id
    let p = ui.painter();
    let track = if on { ACCENT } else { TOGGLE_OFF };
    p.rect(
        rect,
        rect.height() / 2.0,
        track,
        egui::Stroke::new(1.0_f32, BORDER),
        egui::StrokeKind::Inside,
    );
    let knob_d = 12.0;
    let knob_x = if on {
        rect.max.x - 2.0 - knob_d
    } else {
        rect.min.x + 2.0
    };
    let knob = egui::Rect::from_min_size(
        egui::pos2(knob_x, rect.min.y + (rect.height() - knob_d) / 2.0),
        egui::vec2(knob_d, knob_d),
    );
    p.circle_filled(knob.center(), knob_d / 2.0, if on { KNOB_ON } else { MUTED });
    on
}

/// A bordered button: primary = teal border + teal text on card bg.
fn btn(ui: &mut egui::Ui, text: &str, primary: bool) -> bool {
    let mut b = egui::Button::new(
        egui::RichText::new(text)
            .size(10.5)
            .color(if primary { ACCENT } else { TXT }),
    )
    .corner_radius(6.0)
    .frame(true);
    if primary {
        b = b.fill(CARD).stroke(egui::Stroke::new(1.0_f32, ACCENT));
    } else {
        b = b
            .fill(egui::Color32::TRANSPARENT)
            .stroke(egui::Stroke::new(1.0_f32, ACCENT_DIM));
    }
    ui.add(b).clicked()
}

/// A monospace single-line text edit styled to the palette.
fn text_edit(ui: &mut egui::Ui, s: &mut String, width: f32, hint: &str) {
    let frame = egui::Frame::new()
        .fill(INPUT_BG)
        .stroke(egui::Stroke::new(1.0_f32, BORDER))
        .corner_radius(6.0)
        .inner_margin(egui::Margin::symmetric(8, 3));
    frame.show(ui, |ui| {
        ui.add_sized(
            egui::vec2(width, ui.text_style_height(&egui::TextStyle::Body) + 6.0),
            egui::TextEdit::singleline(s)
                .frame(false)
                .font(egui::FontId::monospace(11.0))
                .text_color(TXT)
                .hint_text(hint),
        );
    });
}

/// A monospace single-line password edit styled to the palette (masks input).
fn password_edit(ui: &mut egui::Ui, s: &mut String, width: f32, hint: &str) {
    let frame = egui::Frame::new()
        .fill(INPUT_BG)
        .stroke(egui::Stroke::new(1.0_f32, BORDER))
        .corner_radius(6.0)
        .inner_margin(egui::Margin::symmetric(8, 3));
    frame.show(ui, |ui| {
        ui.add_sized(
            egui::vec2(width, ui.text_style_height(&egui::TextStyle::Body) + 6.0),
            egui::TextEdit::singleline(s)
                .frame(false)
                .font(egui::FontId::monospace(11.0))
                .text_color(TXT)
                .password(true)
                .hint_text(hint),
        );
    });
}

/// A read-only field styled like [`text_edit`] but not editable — used to
/// display a hotkey binding.
fn read_only_field(ui: &mut egui::Ui, text: &str, width: f32, color: egui::Color32) {
    let frame = egui::Frame::new()
        .fill(INPUT_BG)
        .stroke(egui::Stroke::new(1.0_f32, BORDER))
        .corner_radius(6.0)
        .inner_margin(egui::Margin::symmetric(8, 3));
    frame.show(ui, |ui| {
        ui.add_sized(
            egui::vec2(width, ui.text_style_height(&egui::TextStyle::Body) + 6.0),
            egui::Label::new(egui::RichText::new(text).monospace().size(11.0).color(color)),
        );
    });
}

// ---------------------------------------------------------------------------
// STATUS tab
// ---------------------------------------------------------------------------

fn status_tab(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let (sc_status, relay_status) = {
        let g = app.hud_state.lock().unwrap();
        (g.sc_status.clone(), g.relay_status.clone())
    };
    let (pos_hz, status_hz) = {
        let g = app.store.lock().unwrap();
        let t = settings::get_telemetry(&g).unwrap_or_default();
        (t.position_hz, t.status_hz)
    };

    // Connection
    card(ui, app, t("client.card_connection"), Some((t("client.tag_debug"), DIM)), |ui, _app| {
        subsection(ui, _app, true, "", |ui, _app| {
            kv_row(ui, t("client.kv_sc_grpc"), |ui| status_pill(ui, &sc_status));
            kv_row(ui, t("client.kv_relay_tls"), |ui| status_pill(ui, &relay_status));
            kv_row(ui, t("client.kv_rtt"), |ui| {
                ui.label(egui::RichText::new("—").monospace().color(DIM).size(11.0));
            });
        });
    });

    // Client service
    card(ui, app, t("client.card_client_service"), Some((t("client.tag_debug"), DIM)), |ui, _app| {
        subsection(ui, _app, true, "", |ui, _app| {
            kv_row(ui, t("client.kv_fetcher"), |ui| match sc_status {
                LinkStatus::Connected => pill(ui, t("client.pill_ok"), GREEN),
                _ => pill(ui, t("client.pill_off"), MUTED),
            });
            kv_row(ui, t("client.kv_throttler"), |ui| {
                ui.label(
                    egui::RichText::new(t_fmt(
                        "client.rates",
                        &[&pos_hz.to_string(), &status_hz.to_string()],
                    ))
                    .monospace()
                    .color(TXT)
                    .size(11.0),
                );
            });
            kv_row(ui, t("client.kv_store"), |ui| pill(ui, t("client.pill_ok"), GREEN));
        });
    });

    // Fleet
    card(ui, app, t("client.card_fleet"), Some((t("client.tag_tbd"), DIM)), |ui, _app| {
        ui.label(
            egui::RichText::new(t("client.fleet_hint"))
                .color(DIM)
                .size(10.5),
        );
    });
}

// ---------------------------------------------------------------------------
// SETTINGS tab
// ---------------------------------------------------------------------------

fn settings_tab(ui: &mut egui::Ui, app: &mut OrbHudApp) {
    let logged_in = {
        let g = app.store.lock().unwrap();
        g.has_secret(SECRET_RELAY_TOKEN)
    };
    let (rev, pos_hz, status_hz) = {
        let g = app.store.lock().unwrap();
        let t = settings::get_telemetry(&g).unwrap_or_default();
        (t.profile_rev, t.position_hz, t.status_hz)
    };

    // Account & session
    card(ui, app, t("client.card_account"), None, |ui, app| {
        subsection(ui, app, true, t("client.sub_session"), |ui, app| {
            kv_row(ui, t("client.kv_relay_token"), |ui| {
                password_edit(ui, &mut app.ui.token, 220.0, t("client.hint_token"));
            });
            kv_row(ui, t("client.kv_callsign"), |ui| {
                text_edit(ui, &mut app.ui.callsign, 140.0, t("client.hint_callsign"));
            });
            kv_row(ui, t("client.kv_language"), |ui| {
                lang_button(ui, app, "EN", i18n::Locale::En);
                lang_button(ui, app, "IT", i18n::Locale::It);
            });
            ui.horizontal(|ui| {
                if btn(ui, t("client.save"), true) {
                    save_account(app);
                }
                if btn(ui, t("client.log_out"), false) {
                    log_out(app);
                }
                if logged_in {
                    pill(ui, t("client.pill_token_stored"), GREEN);
                } else {
                    pill(ui, t("client.pill_no_token"), MUTED);
                }
            });
            // Notice area: inline save/logout feedback, then any relay auth
            // failure so a wrong token is never a silent "ERR" pill.
            if let Some(msg) = app.ui.account_notice.clone() {
                ui.label(egui::RichText::new(msg).size(10.0).color(MUTED));
            }
            let relay_status = app.hud_state.lock().unwrap().relay_status.clone();
            match relay_status {
                LinkStatus::Unauthenticated => {
                    ui.label(
                        egui::RichText::new(t("client.relay_rejected"))
                            .size(10.0)
                            .color(RED),
                    );
                }
                LinkStatus::Error(msg) => {
                    ui.label(
                        egui::RichText::new(t_fmt("client.relay_error", &[&msg]))
                            .size(10.0)
                            .color(RED),
                    );
                }
                _ => {}
            }
        });
    });

    // Hotkeys & input
    card(ui, app, t("client.card_hotkeys"), None, |ui, app| {
        subsection(ui, app, true, t("client.sub_bindings"), |ui, app| {
            poll_hotkey_capture(ui, app);
            let labels = [
                (t("hotkey.toggle_hud"), 0),
                (t("hotkey.toggle_interact"), 1),
                (t("hotkey.call_for_help"), 2),
                (t("hotkey.ack_alert"), 3),
                (t("hotkey.settings"), 4),
            ];
            for (label, idx) in labels {
                kv_row(ui, label, |ui| {
                    let capturing = app.ui.capture == Some(idx);
                    if capturing {
                        read_only_field(ui, t("client.press_key"), 140.0, ACCENT);
                    } else {
                        read_only_field(ui, &app.ui.hotkeys[idx], 140.0, TXT);
                    }
                    if btn(ui, t("client.record"), false) {
                        // Toggle this row's capture; only one row captures at a time.
                        set_capture(app, if capturing { None } else { Some(idx) });
                    }
                });
            }

            if let Some(err) = app.ui.hotkey_error.clone() {
                ui.label(egui::RichText::new(err).size(10.5).color(RED));
            } else if app.ui.hotkey_saved {
                ui.label(egui::RichText::new(t("client.saved")).size(10.5).color(GREEN));
            }

            ui.horizontal(|ui| {
                if btn(ui, t("client.save"), false) {
                    save_hotkeys(app);
                }
                if btn(ui, t("client.reset_defaults"), false) {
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
    });

    // Telemetry & profile
    card(ui, app, t("client.card_telemetry"), None, |ui, app| {
        subsection(ui, app, true, t("client.sub_profile"), |ui, _app| {
            kv_row(ui, t("client.kv_source"), |ui| {
                ui.label(
                    egui::RichText::new(t_fmt("client.source_rev", &[&rev.to_string()]))
                        .color(MUTED)
                        .size(11.0),
                );
            });
            kv_row(ui, t("client.kv_rates"), |ui| {
                ui.label(
                    egui::RichText::new(t_fmt(
                        "client.rates",
                        &[&pos_hz.to_string(), &status_hz.to_string()],
                    ))
                    .monospace()
                    .color(TXT)
                    .size(11.0),
                );
                ui.label(
                    egui::RichText::new(t("client.read_only"))
                        .color(DIM)
                        .size(10.0),
                );
            });
        });
        subsection(ui, app, false, t("client.sub_blacklist"), |ui, app| {
            let mut changed = false;
            ui.horizontal_wrapped(|ui| {
                for field in BLACKLIST_FIELDS {
                    let on = !app.ui.disabled_fields.iter().any(|f| f == field);
                    let new_on = toggle_switch(ui, ("field", *field), on);
                    ui.label(egui::RichText::new(*field).color(MUTED).size(10.5));
                    if new_on != on {
                        set_flag(&mut app.ui.disabled_fields, field, !new_on);
                        changed = true;
                    }
                    ui.add_space(8.0);
                }
                for cat in BLACKLIST_CATEGORIES {
                    let on = !app.ui.disabled_categories.iter().any(|c| c == cat);
                    let new_on = toggle_switch(ui, ("cat", *cat), on);
                    ui.label(egui::RichText::new(*cat).color(MUTED).size(10.5));
                    if new_on != on {
                        set_flag(&mut app.ui.disabled_categories, cat, !new_on);
                        changed = true;
                    }
                    ui.add_space(8.0);
                }
            });
            ui.label(
                egui::RichText::new(t("client.blacklist_hint"))
                    .color(DIM)
                    .size(10.0),
            );
            if changed {
                let g = app.store.lock().unwrap();
                let mut t = settings::get_telemetry(&g).unwrap_or_default();
                t.disabled_fields = app.ui.disabled_fields.clone();
                t.disabled_categories = app.ui.disabled_categories.clone();
                let _ = settings::set_telemetry(&g, &t);
            }
        });
    });

    // Overlay & display
    card(ui, app, t("client.card_overlay"), None, |ui, app| {
        subsection(ui, app, true, t("client.sub_geometry"), |ui, app| {
            ui.horizontal(|ui| {
                let resizable = app.ui.overlay_resizable;
                let new = toggle_switch(ui, "resizable", resizable);
                if new != resizable {
                    app.ui.overlay_resizable = new;
                    persist_overlay(app);
                }
                ui.label(egui::RichText::new(t("client.resizable")).color(MUTED).size(10.5));
                ui.label(
                    egui::RichText::new(t("client.geometry_hint"))
                        .color(DIM)
                        .size(10.0),
                );
            });
        });
        subsection(ui, app, false, t("client.sub_debug"), |ui, app| {
            ui.horizontal(|ui| {
                let debug = app.ui.overlay_debug;
                let new = toggle_switch(ui, "debug", debug);
                if new != debug {
                    app.ui.overlay_debug = new;
                    persist_overlay(app);
                }
                ui.label(
                    egui::RichText::new(t("client.debug_hint"))
                        .color(MUTED)
                        .size(10.5),
                );
            });
        });
    });
}

/// Save the pasted relay token + callsign: encrypt the token into the store,
/// persist the callsign, update the live config, and push the new bearer to the
/// relay loop so it reconnects with it.
fn save_account(app: &mut OrbHudApp) {
    let token = app.ui.token.trim().to_string();
    if token.is_empty() {
        app.ui.account_notice = Some(t("client.notice_token_empty").into());
        return;
    }
    let callsign = app.ui.callsign.trim().to_string();

    {
        let g = app.store.lock().unwrap();
        let _ = g.secret_set(SECRET_RELAY_TOKEN, token.as_bytes());
        let mut general = settings::get_general(&g).unwrap_or_default();
        general.callsign = callsign.clone();
        let _ = settings::set_general(&g, &general);
    }
    app.config.auth_token = token.clone();
    app.config.callsign = callsign.clone();
    app.ui.callsign = callsign;
    let _ = app.relay_token_tx.send(token);
    app.ui.account_notice = Some(t("client.notice_saved").into());
}

/// Drop the stored relay token and clear the live bearer; the relay loop
/// reconnects without an authorization header.
fn log_out(app: &mut OrbHudApp) {
    let g = app.store.lock().unwrap();
    let _ = g.secret_delete(SECRET_RELAY_TOKEN);
    drop(g);
    app.config.auth_token.clear();
    let _ = app.relay_token_tx.send(String::new());
    app.ui.account_notice = Some(t("client.notice_logged_out").into());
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

/// Map a pressed egui key to the portable binding syntax accepted by
/// [`crate::hotkeys::parse_hotkey`]: `F1`–`F12`, `A`–`Z`, `0`–`9`.
///
/// Returns `None` for keys that can't be bound (arrows, punctuation, …) so the
/// caller can ignore them and stay in capture mode.
fn egui_key_to_binding(key: egui::Key) -> Option<String> {
    // `Key::name()` yields "A".."Z", "0".."9" and "F1".."F35"; everything else
    // is a multi-char name or a single non-alphanumeric symbol.
    let name = key.name();
    let single_alnum =
        name.chars().count() == 1 && name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric());
    let fkey = name
        .strip_prefix('F')
        .and_then(|r| r.parse::<u8>().ok())
        .is_some_and(|n| (1..=12).contains(&n));
    if single_alnum || fkey {
        Some(name.to_string())
    } else {
        None
    }
}

/// Build a binding string like `CTRL+SHIFT+F12` from held modifiers + key.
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

/// Enter/leave capture mode for binding row `idx` (None = not capturing) and
/// mute/unmute the global hotkey listener so the captured press isn't swallowed.
fn set_capture(app: &mut OrbHudApp, idx: Option<usize>) {
    app.ui.capture = idx;
    app.hotkeys.set_muted(idx.is_some());
}

/// If a binding is in capture mode, consume the next key press and store it as
/// that row's new binding. Esc (or clicking Record again) cancels. Modifier
/// keys never emit `Event::Key` in egui, so the first press event is the real
/// key; its `modifiers` carry the held CTRL/ALT/SHIFT.
fn poll_hotkey_capture(ui: &egui::Ui, app: &mut OrbHudApp) {
    let Some(idx) = app.ui.capture else {
        return;
    };
    // Keep repainting while capturing so the UI stays live without mouse input.
    ui.ctx().request_repaint();

    let press = ui.input(|i| {
        i.events.iter().find_map(|e| match e {
            egui::Event::Key {
                key,
                pressed: true,
                modifiers,
                ..
            } => Some((*key, *modifiers)),
            _ => None,
        })
    });
    let Some((key, modifiers)) = press else {
        return;
    };

    if key == egui::Key::Escape {
        set_capture(app, None);
        return;
    }
    if let Some(key_str) = egui_key_to_binding(key) {
        let combo = format_combo(&modifiers, &key_str);
        app.ui.hotkeys[idx] = combo.clone();
        set_capture(app, None);
        app.ui.hotkey_saved = false;
        let actions = [HotkeyAction::ToggleHud, HotkeyAction::ToggleInteract,
                       HotkeyAction::CallForHelp, HotkeyAction::AckAlert, HotkeyAction::ToggleSettings];
        let bindings = [(actions[0], app.ui.hotkeys[0].as_str()), (actions[1], app.ui.hotkeys[1].as_str()),
                        (actions[2], app.ui.hotkeys[2].as_str()), (actions[3], app.ui.hotkeys[3].as_str()),
                        (actions[4], app.ui.hotkeys[4].as_str())];
        app.ui.hotkey_error = hotkeys::find_conflict(&combo, &bindings, idx).map(|other| {
            t_fmt("hotkey.conflict", &[&combo, other.label(), actions[idx].label()])
        });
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
    o.x = app.ui.overlay_x;
    o.y = app.ui.overlay_y;
    o.w = app.ui.overlay_w.max(1);
    o.h = app.ui.overlay_h.max(1);
    let _ = settings::set_overlay(&guard, &o);
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(egui_key_to_binding(egui::Key::F1).as_deref(), Some("F1"));
        assert_eq!(egui_key_to_binding(egui::Key::J).as_deref(), Some("J"));
        assert_eq!(egui_key_to_binding(egui::Key::Num7).as_deref(), Some("7"));
    }

    #[test]
    fn key_mapping_rejects_unbindable_keys() {
        assert_eq!(egui_key_to_binding(egui::Key::F13), None); // beyond F12
        assert_eq!(egui_key_to_binding(egui::Key::ArrowUp), None);
        assert_eq!(egui_key_to_binding(egui::Key::Space), None);
        assert_eq!(egui_key_to_binding(egui::Key::Enter), None);
    }
}