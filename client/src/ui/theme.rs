//! S11 theme — Star Citizen HUD palette.
//!
//! Single source of truth for every colour and style token used by the two UI
//! surfaces ([`super::overlay`] and [`super::client`]). Values come from
//! `.agents/ui-mock.html` (Pathfinder-style smooth dark navy); the overlay
//! converges to them.

use eframe::egui;

// ---------------------------------------------------------------------------
// Colour tokens
// ---------------------------------------------------------------------------

/// Teal accent (mock `--cyan`).
pub const PRIMARY: egui::Color32 = egui::Color32::from_rgb(63, 201, 232);
/// Teal accent at α80 — locked-mode panel border.
/// Premultiplied form of rgba(63,201,232,80) (egui's gamma-space LUT).
pub const PRIMARY_DIM: egui::Color32 = egui::Color32::from_rgba_premultiplied(33, 119, 138, 80);
/// Teal accent at α140 — resize grip.
/// Premultiplied form of rgba(63,201,232,140).
pub const PRIMARY_GLOW: egui::Color32 = egui::Color32::from_rgba_premultiplied(46, 153, 178, 140);
/// Danger red (mock `--red`).
pub const DANGER: egui::Color32 = egui::Color32::from_rgb(255, 92, 92);
/// OK green (mock `--green`).
pub const OK: egui::Color32 = egui::Color32::from_rgb(57, 217, 126);
/// Warn amber (mock `--amber`).
pub const WARN: egui::Color32 = egui::Color32::from_rgb(232, 163, 61);
/// Primary text (mock `--txt`).
pub const TXT: egui::Color32 = egui::Color32::from_rgb(201, 220, 230);
/// Secondary text (hull / telemetry lines).
pub const TXT_SECONDARY: egui::Color32 = egui::Color32::from_rgb(186, 200, 216);
/// Muted text / keys (mock `--muted`).
pub const MUTED: egui::Color32 = egui::Color32::from_rgb(111, 140, 153);
/// Dimmest text / hints (mock `--dim`).
pub const DIM: egui::Color32 = egui::Color32::from_rgb(72, 98, 109);
/// Overlay panel fill while interactive.
/// Premultiplied form of rgba(10,14,22,225).
pub const PANEL: egui::Color32 = egui::Color32::from_rgba_premultiplied(9, 13, 20, 225);
/// Overlay panel fill while locked (click-through).
/// Premultiplied form of rgba(10,14,22,175).
pub const PANEL_LOCKED: egui::Color32 = egui::Color32::from_rgba_premultiplied(7, 10, 17, 175);
/// Window backdrop (mock `--bg` family).
pub const BG: egui::Color32 = egui::Color32::from_rgb(13, 26, 35);
/// Card body (mock `--card2`).
pub const CARD: egui::Color32 = egui::Color32::from_rgb(15, 32, 41);
/// Card / input border (mock `--border`).
pub const BORDER: egui::Color32 = egui::Color32::from_rgb(28, 53, 65);
/// Softer border for inner subsection rules (premultiplied rgba .5).
pub const BORDER_SOFT: egui::Color32 = egui::Color32::from_rgba_premultiplied(14, 27, 33, 128);
/// Dimmed teal for secondary button borders (premultiplied rgba .35).
pub const ACCENT_DIM: egui::Color32 = egui::Color32::from_rgba_premultiplied(22, 70, 81, 89);
/// Text-edit / input background (mock input bg).
pub const INPUT_BG: egui::Color32 = egui::Color32::from_rgb(8, 19, 26);
/// Toggle track when off.
pub const TOGGLE_OFF: egui::Color32 = egui::Color32::from_rgb(18, 48, 61);
/// Toggle knob when on (dark, sits on the teal track).
pub const KNOB_ON: egui::Color32 = egui::Color32::from_rgb(4, 34, 43);

// ---------------------------------------------------------------------------
// Visuals / style
// ---------------------------------------------------------------------------

/// The SC HUD visuals: dark base, teal accents, Pathfinder panel fills.
///
/// Applied once at window creation (see `main.rs`); both surfaces share it.
pub fn visuals() -> egui::Visuals {
    let mut v = egui::Visuals::dark();
    v.panel_fill = PANEL;
    v.window_fill = BG;
    v.window_stroke = egui::Stroke::new(1.0_f32, BORDER);
    v.extreme_bg_color = INPUT_BG;
    v.faint_bg_color = CARD;
    v.code_bg_color = INPUT_BG;
    v.warn_fg_color = WARN;
    v.error_fg_color = DANGER;
    v.hyperlink_color = PRIMARY;
    v.widgets.noninteractive.fg_stroke = egui::Stroke::new(1.0_f32, TXT);
    v.widgets.noninteractive.corner_radius = egui::CornerRadius::same(3);
    v.widgets.inactive.bg_fill = egui::Color32::TRANSPARENT;
    v.widgets.inactive.bg_stroke = egui::Stroke::new(1.0_f32, BORDER);
    v.widgets.inactive.fg_stroke = egui::Stroke::new(1.0_f32, TXT);
    v.widgets.hovered.bg_fill = egui::Color32::from_rgba_unmultiplied(63, 201, 232, 24);
    v.widgets.hovered.fg_stroke = egui::Stroke::new(1.0_f32, egui::Color32::WHITE);
    v.widgets.active.bg_fill = egui::Color32::from_rgba_unmultiplied(63, 201, 232, 48);
    v.widgets.active.fg_stroke = egui::Stroke::new(1.0_f32, PRIMARY);
    v.selection.bg_fill = egui::Color32::from_rgba_unmultiplied(63, 201, 232, 90);
    v.selection.stroke = egui::Stroke::new(1.0_f32, PRIMARY);
    v.window_corner_radius = egui::CornerRadius::same(4);
    v.menu_corner_radius = egui::CornerRadius::same(4);
    v
}

/// Spacing / text-style tweaks, applied once alongside [`visuals`].
pub fn apply_style(ctx: &egui::Context) {
    let mut style = ctx.style().as_ref().clone();
    style.spacing.item_spacing = egui::vec2(6.0, 2.0);
    style.spacing.window_margin = egui::Margin::same(8);
    style.spacing.button_padding = egui::vec2(6.0, 2.0);
    style
        .text_styles
        .insert(egui::TextStyle::Body, egui::FontId::proportional(12.0));
    style
        .text_styles
        .insert(egui::TextStyle::Small, egui::FontId::proportional(10.0));
    style
        .text_styles
        .insert(egui::TextStyle::Monospace, egui::FontId::monospace(11.0));
    style
        .text_styles
        .insert(egui::TextStyle::Button, egui::FontId::proportional(11.0));
    ctx.set_style(style);
}