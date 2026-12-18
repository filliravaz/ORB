use eframe::egui;
use tokio::sync::{mpsc, watch};

use crate::config::ClientConfig;
use crate::proto::orb::relay::v1::{AlertKind, ClientPacket, FleetComms, client_packet};
use crate::state::{LinkStatus, SharedHudState, now_ms};
use crate::win32_overlay;

pub struct OrbHudApp {
    config: ClientConfig,
    hud_state: SharedHudState,
    relay_tx: mpsc::Sender<ClientPacket>,
    passphrase_tx: mpsc::UnboundedSender<String>,
    egui_ctx_tx: watch::Sender<Option<egui::Context>>,
    hwnd: Option<isize>,
    last_click_through: Option<bool>,
    ctx_sent: bool,
}

impl OrbHudApp {
    pub fn new(
        config: ClientConfig,
        hud_state: SharedHudState,
        relay_tx: mpsc::Sender<ClientPacket>,
        passphrase_tx: mpsc::UnboundedSender<String>,
        egui_ctx_tx: watch::Sender<Option<egui::Context>>,
    ) -> Self {
        Self {
            config,
            hud_state,
            relay_tx,
            passphrase_tx,
            egui_ctx_tx,
            hwnd: None,
            last_click_through: None,
            ctx_sent: false,
        }
    }

    fn send_comms(&self, kind: AlertKind, message: String, target_alert_id: String, ship_name: String) {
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
}

impl eframe::App for OrbHudApp {
    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        [0.0, 0.0, 0.0, 0.0]
    }

    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        if !self.ctx_sent {
            let _ = self.egui_ctx_tx.send(Some(ctx.clone()));
            self.ctx_sent = true;
        }
        if self.hwnd.is_none() {
            self.hwnd = win32_overlay::extract_hwnd(frame);
        }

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
            let guard = self.hud_state.lock().unwrap();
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

        let click_through = !interactive || !visible;
        if self.last_click_through != Some(click_through) {
            if let Some(hwnd) = self.hwnd {
                win32_overlay::apply_overlay_styles(hwnd, click_through);
            }
            ctx.send_viewport_cmd(egui::ViewportCommand::MousePassthrough(click_through));
            self.last_click_through = Some(click_through);
        }

        if !visible {
            return;
        }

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
                frame_style.show(ui, |ui| {
                    // Header bar
                    ui.horizontal(|ui| {
                        ui.strong(
                            egui::RichText::new("ORB")
                                .color(egui::Color32::from_rgb(56, 189, 248))
                                .size(14.0),
                        );
                        status_pill(ui, "SC", &sc_status);
                        status_pill(ui, "RELAY", &relay_status);

                        ui.label(
                            egui::RichText::new(format!("FLEET: {online_pilots}"))
                                .size(11.0)
                                .color(egui::Color32::from_rgb(148, 163, 184)),
                        );

                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            let mode_text = if interactive {
                                format!("[{}] INTERACT", self.config.hotkeys.toggle_interact)
                            } else {
                                format!("[{}] LOCKED", self.config.hotkeys.toggle_interact)
                            };
                            let mode_color = if interactive {
                                egui::Color32::from_rgb(251, 146, 60)
                            } else {
                                egui::Color32::from_rgb(100, 116, 139)
                            };
                            ui.label(egui::RichText::new(mode_text).size(10.5).color(mode_color));
                        });
                    });

                    ui.separator();

                    // Telemetry passphrase prompt when unauthenticated
                    if sc_status == LinkStatus::Unauthenticated {
                        ui.label(
                            egui::RichText::new(
                                sc_auth_error
                                    .as_deref()
                                    .unwrap_or("SC telemetry passphrase required"),
                            )
                            .size(10.5)
                            .color(egui::Color32::from_rgb(251, 146, 60)),
                        );
                        if !interactive {
                            ui.label(
                                egui::RichText::new(format!(
                                    "Press [{}] to paste passphrase from SC Options",
                                    self.config.hotkeys.toggle_interact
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
                                    egui::RichText::new(format!("CS {}", telemetry.crime_stat))
                                        .strong()
                                        .size(11.0)
                                        .color(egui::Color32::from_rgb(248, 113, 113)),
                                );
                            }
                        });
                        ui.horizontal(|ui| {
                            ui.label(
                                egui::RichText::new(format!(
                                    "HULL {:.0}%  SHLD {:.0}%  SPD {:.0} m/s  ALT {:.0} m",
                                    telemetry.health,
                                    telemetry.shield_level * 100.0,
                                    telemetry.speed,
                                    telemetry.altitude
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
                        let help_label = format!("[{}] HELP", self.config.hotkeys.call_for_help);
                        if ui
                            .button(
                                egui::RichText::new(help_label)
                                    .size(11.0)
                                    .color(egui::Color32::from_rgb(248, 113, 113)),
                            )
                            .clicked()
                        {
                            self.send_comms(
                                AlertKind::Help,
                                "Requesting immediate assistance!".to_string(),
                                String::new(),
                                telemetry.ship_name.clone(),
                            );
                        }

                        let ack_label = format!("[{}] ACK", self.config.hotkeys.ack_alert);
                        if ui
                            .button(
                                egui::RichText::new(ack_label)
                                    .size(11.0)
                                    .color(egui::Color32::from_rgb(74, 222, 128)),
                            )
                            .clicked()
                            && let Some(alert_id) = self
                                .hud_state
                                .lock()
                                .unwrap()
                                .latest_unacked_alert_id(&self.config.callsign)
                        {
                            self.send_comms(
                                AlertKind::Ack,
                                "Copy / En route".to_string(),
                                alert_id,
                                telemetry.ship_name.clone(),
                            );
                        }

                        ui.label(
                            egui::RichText::new(format!("[{}] HIDE", self.config.hotkeys.toggle_hud))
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
                                    ("SOS", egui::Color32::from_rgb(248, 113, 113))
                                }
                                AlertKind::Ack => ("ACK", egui::Color32::from_rgb(74, 222, 128)),
                                AlertKind::Contract => {
                                    ("CTR", egui::Color32::from_rgb(250, 204, 21))
                                }
                                _ => ("MSG", egui::Color32::from_rgb(56, 189, 248)),
                            };
                            let age_s = alert.received_at.elapsed().as_secs();
                            let ack_suffix = if alert.acked_by.is_empty() {
                                String::new()
                            } else {
                                format!(" [ACK: {}]", alert.acked_by.join(", "))
                            };

                            ui.horizontal_wrapped(|ui| {
                                ui.label(
                                    egui::RichText::new(format!("[{tag}]"))
                                        .strong()
                                        .size(11.0)
                                        .color(tag_color),
                                );
                                ui.label(
                                    egui::RichText::new(format!(
                                        "{}: {} ({}s){}",
                                        alert.sender, alert.message, age_s, ack_suffix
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
                                    let guard = self.hud_state.lock().unwrap();
                                    guard.sc_passphrase_draft.clone()
                                };
                                let resp = ui.add(
                                    egui::TextEdit::singleline(&mut pass)
                                        .password(true)
                                        .hint_text("SC telemetry passphrase...")
                                        .desired_width(220.0),
                                );
                                let submit = ui.button("LINK SC").clicked()
                                    || (resp.lost_focus()
                                        && ui.input(|i| i.key_pressed(egui::Key::Enter)));
                                if submit && !pass.trim().is_empty() {
                                    let _ = self.passphrase_tx.send(pass.trim().to_string());
                                    pass.clear();
                                }
                                self.hud_state.lock().unwrap().sc_passphrase_draft = pass;
                            });
                        }

                        ui.add_space(4.0);
                        ui.horizontal(|ui| {
                            let mut draft = {
                                let guard = self.hud_state.lock().unwrap();
                                guard.draft_message.clone()
                            };
                            let resp = ui.add(
                                egui::TextEdit::singleline(&mut draft)
                                    .hint_text("Fleet message...")
                                    .desired_width(240.0),
                            );
                            let send_pressed = ui.button("SEND").clicked()
                                || (resp.lost_focus()
                                    && ui.input(|i| i.key_pressed(egui::Key::Enter)));

                            if send_pressed && !draft.trim().is_empty() {
                                let msg = draft.trim().to_string();
                                draft.clear();
                                self.send_comms(
                                    AlertKind::Comms,
                                    msg,
                                    String::new(),
                                    telemetry.ship_name.clone(),
                                );
                            }
                            self.hud_state.lock().unwrap().draft_message = draft;
                        });
                    }
                });
            });
    }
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
        egui::RichText::new(format!("{name}:{}", status.label()))
            .size(10.5)
            .color(color),
    );
}
