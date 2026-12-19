use eframe::egui;

use crate::i18n::{t, t_fmt};
use crate::proto::orb::relay::v1::AlertKind;
use crate::state::LinkStatus;
use crate::store::settings;
use crate::win32_overlay;

use super::OrbHudApp;

/// Size of the bottom-right resize grip, in points.
const GRIP: f32 = 14.0;
/// Gap between the grip and the window's bottom-right corner, in points.
const GRIP_MARGIN: f32 = 4.0;

/// Overlay UI surface: the in-game HUD. Moved verbatim from the old `hud.rs`
/// so behaviour is byte-identical when the Client UI is closed.
pub fn show(ctx: &egui::Context, app: &mut OrbHudApp) {
    let (
        visible,
        interactive,
        sc_status,
        sc_auth_error,
        relay_status,
        online_pilots,
        telemetry,
        alerts,
        last_notice,
    ) = {
        let guard = app.hud_state.lock().unwrap();
        (
            guard.visible,
            guard.interactive,
            guard.sc_status.clone(),
            guard.sc_auth_error.clone(),
            guard.relay_status.clone(),
            guard.online_pilots,
            guard.telemetry.clone(),
            guard.alerts.iter().take(6).cloned().collect::<Vec<_>>(),
            guard.last_notice.clone(),
        )
    };

    let _ = visible;

    let panel_fill = if interactive {
        egui::Color32::from_rgba_unmultiplied(12, 18, 28, 225)
    } else {
        egui::Color32::from_rgba_unmultiplied(10, 15, 24, 175)
    };

    let frame_style = egui::Frame::NONE
        .fill(panel_fill)
        .stroke(egui::Stroke::new(
            1.0_f32,
            if interactive {
                egui::Color32::from_rgb(56, 189, 248)
            } else {
                egui::Color32::from_rgba_unmultiplied(56, 189, 248, 80)
            },
        ))
        .corner_radius(6.0)
        .inner_margin(egui::Margin::same(10));

    egui::CentralPanel::default()
        .frame(egui::Frame::NONE)
        .show(ctx, |ui| {
            // The CentralPanel fills the window and the teal frame is drawn on
            // top of it, so the CentralPanel rect *is* the visible panel's rect.
            // Anchor the resize grip to its bottom-right corner (not the OS
            // window rect) so it always sits on the teal-bordered panel.
            let panel_rect = ui.max_rect();
            frame_style.show(ui, |ui| {
                // Header bar
                let header_resp = ui.horizontal(|ui| {
                    ui.strong(
                        egui::RichText::new("ORB")
                            .color(egui::Color32::from_rgb(56, 189, 248))
                            .size(14.0),
                    );
                    status_pill(ui, "SC", &sc_status);
                    status_pill(ui, "RELAY", &relay_status);

                    ui.label(
                        egui::RichText::new(t_fmt("overlay.fleet", &[&online_pilots.to_string()]))
                            .size(11.0)
                            .color(egui::Color32::from_rgb(148, 163, 184)),
                    );

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let mode_text = if interactive {
                            t_fmt("overlay.mode_interact", &[&app.config.hotkeys.toggle_interact])
                        } else {
                            t_fmt("overlay.mode_locked", &[&app.config.hotkeys.toggle_interact])
                        };
                        let mode_color = if interactive {
                            egui::Color32::from_rgb(251, 146, 60)
                        } else {
                            egui::Color32::from_rgb(100, 116, 139)
                        };
                        ui.label(egui::RichText::new(mode_text).size(10.5).color(mode_color));
                    });
                });

                // Drag support: while the overlay is interactive (not
                // click-through), dragging the header bar moves the window.
                if interactive {
                    let drag = ui.interact(
                        header_resp.response.rect,
                        ui.id().with("overlay_header_drag"),
                        egui::Sense::drag(),
                    );
                    if drag.drag_started() {
                        app.overlay_dragging = true;
                        ctx.send_viewport_cmd(egui::ViewportCommand::StartDrag);
                    }
                    if drag.drag_stopped() {
                        app.overlay_dragging = false;
                        persist_geometry(app);
                    }
                }

                ui.separator();

                // Telemetry passphrase prompt when unauthenticated
                if sc_status == LinkStatus::Unauthenticated {
                    ui.label(
                        egui::RichText::new(
                            sc_auth_error
                                .as_deref()
                                .unwrap_or(t("overlay.passphrase_required")),
                        )
                        .size(10.5)
                        .color(egui::Color32::from_rgb(251, 146, 60)),
                    );
                    if !interactive {
                        ui.label(
                            egui::RichText::new(t_fmt(
                                "overlay.passphrase_hint",
                                &[&app.config.hotkeys.toggle_interact],
                            ))
                            .size(10.5)
                            .color(egui::Color32::from_rgb(148, 163, 184)),
                        );
                    }
                    ui.separator();
                }

                // Telemetry strip
                if !telemetry.ship_name.is_empty() {
                    ui.horizontal(|ui| {
                        ui.label(
                            egui::RichText::new(&telemetry.ship_name)
                                .strong()
                                .size(12.0)
                                .color(egui::Color32::from_rgb(226, 232, 240)),
                        );
                        if !telemetry.master_mode.is_empty() {
                            ui.label(
                                egui::RichText::new(format!("[{}]", telemetry.master_mode))
                                    .size(11.0)
                                    .color(egui::Color32::from_rgb(56, 189, 248)),
                            );
                        }
                        if telemetry.crime_stat > 0 {
                            ui.label(
                                egui::RichText::new(t_fmt(
                                    "overlay.crime_stat",
                                    &[&telemetry.crime_stat.to_string()],
                                ))
                                .strong()
                                .size(11.0)
                                .color(egui::Color32::from_rgb(248, 113, 113)),
                            );
                        }
                    });
                    ui.horizontal(|ui| {
                        ui.label(
                            egui::RichText::new(t_fmt(
                                "overlay.hull_line",
                                &[
                                    &format!("{:.0}", telemetry.health),
                                    &format!("{:.0}", telemetry.shield_level * 100.0),
                                    &format!("{:.0}", telemetry.speed),
                                    &format!("{:.0}", telemetry.altitude),
                                ],
                            ))
                            .size(11.0)
                            .color(egui::Color32::from_rgb(186, 200, 216)),
                        );
                    });
                    if !telemetry.location.is_empty() || !telemetry.contract_title.is_empty() {
                        let mut parts = Vec::new();
                        if !telemetry.location.is_empty() {
                            parts.push(telemetry.location.as_str());
                        }
                        if !telemetry.contract_title.is_empty() {
                            parts.push(telemetry.contract_title.as_str());
                        }
                        ui.label(
                            egui::RichText::new(parts.join("  |  "))
                                .size(10.5)
                                .color(egui::Color32::from_rgb(148, 163, 184)),
                        );
                    }
                    ui.separator();
                }

                // Hotkey / Action bar
                ui.horizontal(|ui| {
                    let help_label = t_fmt("overlay.btn_help", &[&app.config.hotkeys.call_for_help]);
                    if ui
                        .button(
                            egui::RichText::new(help_label)
                                .size(11.0)
                                .color(egui::Color32::from_rgb(248, 113, 113)),
                        )
                        .clicked()
                    {
                        app.send_comms(
                            AlertKind::Help,
                            t("common.comms_help").to_string(),
                            String::new(),
                            telemetry.ship_name.clone(),
                        );
                    }

                    let ack_label = t_fmt("overlay.btn_ack", &[&app.config.hotkeys.ack_alert]);
                    if ui
                        .button(
                            egui::RichText::new(ack_label)
                                .size(11.0)
                                .color(egui::Color32::from_rgb(74, 222, 128)),
                        )
                        .clicked()
                        && let Some(alert_id) = app
                            .hud_state
                            .lock()
                            .unwrap()
                            .latest_unacked_alert_id(&app.config.callsign)
                    {
                        app.send_comms(
                            AlertKind::Ack,
                            t("common.comms_ack").to_string(),
                            alert_id,
                            telemetry.ship_name.clone(),
                        );
                    }

                    ui.label(
                        egui::RichText::new(t_fmt(
                            "overlay.btn_hide",
                            &[&app.config.hotkeys.toggle_hud],
                        ))
                        .size(10.5)
                        .color(egui::Color32::from_rgb(100, 116, 139)),
                    );
                });

                // Fleet Alerts Feed
                if !alerts.is_empty() {
                    ui.add_space(4.0);
                    for alert in &alerts {
                        let (tag, tag_color) = match alert.kind {
                            AlertKind::Help | AlertKind::Sos => {
                                (t("overlay.tag_sos"), egui::Color32::from_rgb(248, 113, 113))
                            }
                            AlertKind::Ack => (t("overlay.tag_ack"), egui::Color32::from_rgb(74, 222, 128)),
                            AlertKind::Contract => {
                                (t("overlay.tag_ctr"), egui::Color32::from_rgb(250, 204, 21))
                            }
                            _ => (t("overlay.tag_msg"), egui::Color32::from_rgb(56, 189, 248)),
                        };
                        let age_s = alert.received_at.elapsed().as_secs();
                        let ack_suffix = if alert.acked_by.is_empty() {
                            String::new()
                        } else {
                            t_fmt("overlay.ack_suffix", &[&alert.acked_by.join(", ")])
                        };

                        ui.horizontal_wrapped(|ui| {
                            ui.label(
                                egui::RichText::new(format!("[{tag}]"))
                                    .strong()
                                    .size(11.0)
                                    .color(tag_color),
                            );
                            ui.label(
                                egui::RichText::new(t_fmt(
                                    "overlay.alert_line",
                                    &[&alert.sender, &alert.message, &age_s.to_string(), &ack_suffix],
                                ))
                                .size(11.0)
                                .color(egui::Color32::from_rgb(226, 232, 240)),
                            );
                        });
                    }
                } else if let Some(notice) = &last_notice {
                    ui.add_space(4.0);
                    ui.label(
                        egui::RichText::new(notice)
                            .size(10.5)
                            .color(egui::Color32::from_rgb(148, 163, 184)),
                    );
                }

                // Interactive Comms & Passphrase Input
                if interactive {
                    if sc_status == LinkStatus::Unauthenticated
                        || sc_status == LinkStatus::Disconnected
                    {
                        ui.add_space(4.0);
                        ui.horizontal(|ui| {
                            let mut pass = {
                                let guard = app.hud_state.lock().unwrap();
                                guard.sc_passphrase_draft.clone()
                            };
                            let resp = ui.add(
                                egui::TextEdit::singleline(&mut pass)
                                    .password(true)
                                    .hint_text(t("overlay.hint_passphrase"))
                                    .desired_width(220.0),
                            );
                            let submit = ui.button(t("overlay.btn_link")).clicked()
                                || (resp.lost_focus()
                                    && ui.input(|i| i.key_pressed(egui::Key::Enter)));
                            if submit && !pass.trim().is_empty() {
                                let _ = app.passphrase_tx.send(pass.trim().to_string());
                                pass.clear();
                            }
                            app.hud_state.lock().unwrap().sc_passphrase_draft = pass;
                        });
                    }

                    ui.add_space(4.0);
                    ui.horizontal(|ui| {
                        let mut draft = {
                            let guard = app.hud_state.lock().unwrap();
                            guard.draft_message.clone()
                        };
                        let resp = ui.add(
                            egui::TextEdit::singleline(&mut draft)
                                .hint_text(t("overlay.hint_message"))
                                .desired_width(240.0),
                        );
                        let send_pressed = ui.button(t("overlay.btn_send")).clicked()
                            || (resp.lost_focus()
                                && ui.input(|i| i.key_pressed(egui::Key::Enter)));

                        if send_pressed && !draft.trim().is_empty() {
                            let msg = draft.trim().to_string();
                            draft.clear();
                            app.send_comms(
                                AlertKind::Comms,
                                msg,
                                String::new(),
                                telemetry.ship_name.clone(),
                            );
                        }
                        app.hud_state.lock().unwrap().draft_message = draft;
                    });
                }

                // Bottom-right resize grip. Only while the overlay is both
                // interactive and resizable; dragging it resizes south-east.
                if interactive && app.overlay.resizable {
                    let grip_rect = egui::Rect::from_min_size(
                        panel_rect.max - egui::vec2(GRIP + GRIP_MARGIN, GRIP + GRIP_MARGIN),
                        egui::vec2(GRIP, GRIP),
                    );
                    let grip = ui.interact(
                        grip_rect,
                        ui.id().with("overlay_resize_grip"),
                        egui::Sense::drag(),
                    );
                    if grip.drag_started() {
                        app.overlay_dragging = true;
                        ctx.send_viewport_cmd(egui::ViewportCommand::BeginResize(
                            egui::ResizeDirection::SouthEast,
                        ));
                    }
                    if grip.drag_stopped() {
                        app.overlay_dragging = false;
                        persist_geometry(app);
                    }
                    ui.painter().add(egui::Shape::line(
                        vec![
                            egui::pos2(grip_rect.max.x - 3.0, grip_rect.min.y + 3.0),
                            egui::pos2(grip_rect.min.x + 3.0, grip_rect.max.y - 3.0),
                            egui::pos2(grip_rect.max.x - 7.0, grip_rect.max.y - 3.0),
                            egui::pos2(grip_rect.min.x + 3.0, grip_rect.min.y + 7.0),
                        ],
                        egui::Stroke::new(
                            1.0_f32,
                            egui::Color32::from_rgba_unmultiplied(56, 189, 248, 140),
                        ),
                    ));
                }
            });
        });
}

/// Read the window's current geometry back from Win32, mirror it into the
/// Client UI drafts and persist it, so a drag/resize survives a restart.
fn persist_geometry(app: &mut OrbHudApp) {
    let Some(hwnd) = app.hwnd else {
        return;
    };
    let Some((x, y, right, bottom)) = win32_overlay::window_rect(hwnd) else {
        return;
    };
    let w = (right - x).max(1) as u32;
    let h = (bottom - y).max(1) as u32;

    app.ui.overlay_x = x;
    app.ui.overlay_y = y;
    app.ui.overlay_w = w;
    app.ui.overlay_h = h;

    let guard = app.store.lock().unwrap();
    let mut o = settings::get_overlay(&guard).unwrap_or_default();
    o.x = x;
    o.y = y;
    o.w = w;
    o.h = h;
    let _ = settings::set_overlay(&guard, &o);
}

fn status_pill(ui: &mut egui::Ui, name: &str, status: &LinkStatus) {
    let color = match status {
        LinkStatus::Connected => egui::Color32::from_rgb(74, 222, 128),
        LinkStatus::Connecting => egui::Color32::from_rgb(250, 204, 21),
        LinkStatus::Disconnected => egui::Color32::from_rgb(148, 163, 184),
        LinkStatus::Unauthenticated => egui::Color32::from_rgb(251, 146, 60),
        LinkStatus::Error(_) => egui::Color32::from_rgb(248, 113, 113),
    };
    ui.label(
        egui::RichText::new(t_fmt("overlay.status_fmt", &[name, status.label()]))
            .size(10.5)
            .color(color),
    );
}