//! ORB desktop client theme — unified with the web dashboard's precision
//! obsidian palette (`web/src/index.css`).

use eframe::egui;

// ---------------------------------------------------------------------------
// Colour tokens
// ---------------------------------------------------------------------------

/// Root window canvas (`--orb-bg`: #0c0d10).
pub const BG: egui::Color32 = egui::Color32::from_rgb(12, 13, 16);
/// Sidebar rail & card surface (`--orb-surface`: #12141a).
pub const SURFACE: egui::Color32 = egui::Color32::from_rgb(18, 20, 26);
/// Inset well / input background (`--orb-surface-well`: #0e1015).
pub const SURFACE_WELL: egui::Color32 = egui::Color32::from_rgb(14, 16, 21);
/// Elevated controls / hover surface (`--orb-surface-elevated`: #171a22).
pub const ELEVATED: egui::Color32 = egui::Color32::from_rgb(23, 26, 34);

/// Subtle hairline border (`rgba(255,255,255,0.08)`).
pub const BORDER: egui::Color32 = egui::Color32::from_rgb(33, 37, 46);
/// Stronger border for focused/active surfaces (`rgba(255,255,255,0.14)`).
pub const BORDER_STRONG: egui::Color32 = egui::Color32::from_rgb(50, 56, 70);
/// Ultra-subtle divider line inside cards.
pub const DIVIDER: egui::Color32 = egui::Color32::from_rgb(27, 30, 38);

/// Primary cyan accent (`--orb-cyan`: #38bdf8).
pub const PRIMARY: egui::Color32 = egui::Color32::from_rgb(56, 189, 248);
/// Muted cyan tint for subtle active backgrounds.
pub const PRIMARY_SOFT: egui::Color32 = egui::Color32::from_rgba_premultiplied(6, 21, 27, 28);
/// Soft cyan border for active pills/buttons.
pub const PRIMARY_BORDER: egui::Color32 = egui::Color32::from_rgba_premultiplied(20, 68, 89, 92);

/// Semantic status colours (`web/src/index.css`).
pub const OK: egui::Color32 = egui::Color32::from_rgb(52, 211, 153);      // emerald #34d399
pub const OK_SOFT: egui::Color32 = egui::Color32::from_rgba_premultiplied(5, 22, 16, 26);
pub const WARN: egui::Color32 = egui::Color32::from_rgb(245, 158, 11);    // amber #f59e0b
pub const WARN_SOFT: egui::Color32 = egui::Color32::from_rgba_premultiplied(27, 17, 1, 28);
pub const DANGER: egui::Color32 = egui::Color32::from_rgb(239, 68, 68);   // crimson #ef4444
pub const DANGER_SOFT: egui::Color32 = egui::Color32::from_rgba_premultiplied(26, 7, 7, 28);

/// 3-tier typography hierarchy.
pub const TXT: egui::Color32 = egui::Color32::from_rgb(241, 245, 249);          // slate-100
pub const TXT_SECONDARY: egui::Color32 = egui::Color32::from_rgb(148, 163, 184); // slate-400
pub const MUTED: egui::Color32 = egui::Color32::from_rgb(100, 116, 139);         // slate-500

/// Toggle track & knob colours.
pub const TOGGLE_OFF: egui::Color32 = egui::Color32::from_rgb(36, 41, 52);
pub const KNOB_ON: egui::Color32 = egui::Color32::from_rgb(8, 22, 33);
pub const KNOB_OFF: egui::Color32 = egui::Color32::from_rgb(148, 163, 184);

/// Compute overlay fill from the user's configured opacity (`0.35..=1.0`).
#[allow(dead_code)]
pub fn overlay_fill(opacity: f32, interactive: bool) -> egui::Color32 {
    let base = opacity.clamp(0.35, 1.0);
    let effective = if interactive {
        base.max(0.84)
    } else {
        base * 0.88
    };
    let a = (effective * 255.0).round() as u8;
    egui::Color32::from_rgba_unmultiplied(12, 14, 19, a)
}

/// Overlay border colour — subtle hairline when locked, crisp cyan when interactive.
#[cfg_attr(windows, allow(dead_code))]
pub fn overlay_border(interactive: bool) -> egui::Color32 {
    if interactive {
        PRIMARY_BORDER
    } else {
        egui::Color32::from_rgba_unmultiplied(255, 255, 255, 28)
    }
}

// ---------------------------------------------------------------------------
// Visuals / style
// ---------------------------------------------------------------------------

pub fn visuals() -> egui::Visuals {
    let mut v = egui::Visuals::dark();
    v.panel_fill = BG;
    v.window_fill = SURFACE;
    v.window_stroke = egui::Stroke::new(1.0_f32, BORDER);
    v.extreme_bg_color = SURFACE_WELL;
    v.faint_bg_color = ELEVATED;
    v.code_bg_color = SURFACE_WELL;
    v.warn_fg_color = WARN;
    v.error_fg_color = DANGER;
    v.hyperlink_color = PRIMARY;

    v.widgets.noninteractive.bg_fill = SURFACE;
    v.widgets.noninteractive.weak_bg_fill = SURFACE;
    v.widgets.noninteractive.bg_stroke = egui::Stroke::new(1.0_f32, BORDER);
    v.widgets.noninteractive.fg_stroke = egui::Stroke::new(1.0_f32, TXT);
    v.widgets.noninteractive.corner_radius = egui::CornerRadius::same(8);

    v.widgets.inactive.bg_fill = ELEVATED;
    v.widgets.inactive.weak_bg_fill = ELEVATED;
    v.widgets.inactive.bg_stroke = egui::Stroke::new(1.0_f32, BORDER);
    v.widgets.inactive.fg_stroke = egui::Stroke::new(1.0_f32, TXT);
    v.widgets.inactive.corner_radius = egui::CornerRadius::same(6);

    v.widgets.hovered.bg_fill = egui::Color32::from_rgb(31, 36, 47);
    v.widgets.hovered.weak_bg_fill = egui::Color32::from_rgb(31, 36, 47);
    v.widgets.hovered.bg_stroke = egui::Stroke::new(1.0_f32, BORDER_STRONG);
    v.widgets.hovered.fg_stroke = egui::Stroke::new(1.0_f32, egui::Color32::WHITE);
    v.widgets.hovered.corner_radius = egui::CornerRadius::same(6);

    v.widgets.active.bg_fill = PRIMARY_SOFT;
    v.widgets.active.weak_bg_fill = PRIMARY_SOFT;
    v.widgets.active.bg_stroke = egui::Stroke::new(1.0_f32, PRIMARY_BORDER);
    v.widgets.active.fg_stroke = egui::Stroke::new(1.0_f32, PRIMARY);
    v.widgets.active.corner_radius = egui::CornerRadius::same(6);

    v.selection.bg_fill = PRIMARY_SOFT;
    v.selection.stroke = egui::Stroke::new(1.0_f32, PRIMARY);
    v.window_corner_radius = egui::CornerRadius::same(10);
    v.menu_corner_radius = egui::CornerRadius::same(8);
    v
}

pub fn apply_style(ctx: &egui::Context) {
    let mut style = ctx.style().as_ref().clone();
    style.spacing.item_spacing = egui::vec2(8.0, 6.0);
    style.spacing.window_margin = egui::Margin::same(12);
    style.spacing.button_padding = egui::vec2(10.0, 5.0);
    style.spacing.scroll.bar_width = 6.0;
    style.spacing.scroll.floating = true;

    style
        .text_styles
        .insert(egui::TextStyle::Heading, egui::FontId::proportional(17.0));
    style
        .text_styles
        .insert(egui::TextStyle::Body, egui::FontId::proportional(13.0));
    style
        .text_styles
        .insert(egui::TextStyle::Button, egui::FontId::proportional(12.5));
    style
        .text_styles
        .insert(egui::TextStyle::Small, egui::FontId::proportional(11.0));
    style
        .text_styles
        .insert(egui::TextStyle::Monospace, egui::FontId::monospace(12.0));

    ctx.set_style(style);
}

/// Render the real embedded ORB brand icon (`/assets/orb-icon.ico`) if loaded,
/// falling back to the geometric mark.
pub fn draw_orb_icon(
    ui: &mut egui::Ui,
    texture: Option<&egui::TextureHandle>,
    size: f32,
) {
    if let Some(tex) = texture {
        ui.add(
            egui::Image::new(tex)
                .fit_to_exact_size(egui::vec2(size, size))
                .corner_radius((size * 0.2).clamp(2.0, 6.0)),
        );
    } else {
        let (rect, _) = ui.allocate_exact_size(egui::vec2(size, size), egui::Sense::hover());
        paint_orb_mark(ui, rect.center(), size * 0.37);
    }
}

/// Draw the crisp geometric ORB emblem (fallback when texture isn't ready).
pub fn paint_orb_mark(ui: &egui::Ui, center: egui::Pos2, radius: f32) {
    let p = ui.painter();
    p.circle_stroke(
        center,
        radius,
        egui::Stroke::new(1.5_f32, PRIMARY_BORDER),
    );
    p.circle_filled(center, radius * 0.42, PRIMARY);
    // Subtle orbital dot on the ring.
    let angle = -0.65_f32;
    let orbit = egui::pos2(center.x + radius * angle.cos(), center.y + radius * angle.sin());
    p.circle_filled(orbit, (radius * 0.18).max(1.5), TXT);
}

/// Return semantic colour for a health/shield percentage (`0.0..=1.0`).
#[cfg_attr(windows, allow(dead_code))]
pub fn gauge_color(fraction: f32) -> egui::Color32 {
    if fraction >= 0.55 {
        OK
    } else if fraction >= 0.25 {
        WARN
    } else {
        DANGER
    }
}
