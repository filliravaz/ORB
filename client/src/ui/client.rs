use eframe::egui;

use super::OrbHudApp;

/// Client UI surface: settings / login panel. S1 ships a placeholder with the
/// section headers; real content lands in S3/S6/S9/S10.
pub fn show(ctx: &egui::Context, _app: &OrbHudApp) {
    egui::CentralPanel::default().show(ctx, |ui| {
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