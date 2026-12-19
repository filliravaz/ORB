use eframe::egui;

use super::OrbHudApp;

/// Client UI surface: settings / login panel. S1 ships a placeholder with the
/// section headers; real content lands in S3/S6/S9/S10.
///
/// The native window is always created transparent (so the Overlay surface can
/// be see-through), which means this surface must paint its own opaque
/// background or the OS window would show through as black.
pub fn show(ctx: &egui::Context, _app: &OrbHudApp) {
    // Dark navy (#0d1a23) opaque backdrop for the whole client area.
    let backdrop = egui::Color32::from_rgb(0x0d, 0x1a, 0x23);
    egui::CentralPanel::default()
        .frame(
            egui::Frame::NONE
                .fill(backdrop)
                .inner_margin(egui::Margin::same(12)),
        )
        .show(ctx, |ui| {
            ui.heading("ORB — Settings");
            ui.separator();
            for section in ["Account", "Hotkeys", "Telemetry", "Overlay"] {
                ui.group(|ui| {
                    ui.strong(section);
                    ui.label("placeholder");
                });
            }
        });
}