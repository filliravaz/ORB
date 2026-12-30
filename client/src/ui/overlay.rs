use eframe::egui;

use crate::i18n::{t, t_fmt};
use crate::proto::orb::relay::v1::AlertKind;
use crate::state::LinkStatus;
use crate::store::settings;
use crate::win32_overlay;

use super::OrbHudApp;
use super::theme::{
    self, DANGER, DANGER_SOFT, DIVIDER, ELEVATED, MUTED, OK, OK_SOFT, PRIMARY, PRIMARY_SOFT,
    SURFACE_WELL, TXT, TXT_SECONDARY, WARN, WARN_SOFT, draw_orb_icon, gauge_color,
};

/// In-game Tactical HUD overlay rendered inside its own transparent viewport.
pub fn show(ctx: &egui::Context, app: &mut OrbHudApp) {
    let (
        interactive,
        sc_status,
        sc_auth_error,
        relay_status,
        online_pilots,
        shard_status,
        telemetry,
        alerts,
        last_notice,
        pending_profile,
    ) = {
        let guard = app.hud_state.lock().unwrap();
        (
            guard.interactive,
            guard.sc_status.clone(),
            guard.sc_auth_error.clone(),
            guard.relay_status.clone(),
            guard.online_pilots,
            guard.shard_status.clone(),
            guard.telemetry.clone(),
            guard.visible_alerts(guard.interactive, if app.overlay.compact { 3 } else { 5 }),
            guard.last_notice.clone(),
            guard.pending_profile.clone(),
        )
    };

    let active_profile = app.hud_state.lock().unwrap().server_profile.clone();
    let compact = app.overlay.compact;
    let panel_fill = if interactive {
        egui::Color32::from_rgb(16, 19, 25)
    } else {
        egui::Color32::from_rgb(12, 14, 19)
    };
    let border_col = theme::overlay_border(interactive);

    let has_below_telemetry = !alerts.is_empty()
        || last_notice.is_some()
        || interactive
        || app.overlay.debug_line;
    let margin_y: i8 = if compact { 8 } else { 10 };

    let frame_style = egui::Frame::NONE
        .fill(panel_fill)
        .stroke(egui::Stroke::new(1.0_f32, border_col))
        .corner_radius(10.0)
        .inner_margin(egui::Margin::symmetric(12, margin_y));

    egui::CentralPanel::default()
        .frame(egui::Frame::NONE.fill(win32_overlay::OVERLAY_COLOR_KEY))
        .show(ctx, |ui| {
            let panel_rect = ui.max_rect();

            let inner_resp = frame_style.show(ui, |ui| {
                // Keep width filling the window; height auto-fits content
                // so neither locked nor interactive mode ever clips or wastes space.
                ui.set_min_width(ui.available_width());
                // Header / drag bar.
                let header_resp = ui.horizontal(|ui| {
                    draw_orb_icon(ui, app.icon_texture.as_ref(), 18.0);
                    ui.label(egui::RichText::new("ORB").size(12.0).strong().color(TXT));

                    ui.add_space(4.0);
                    link_dot(ui, "SC", &sc_status);
                    ui.add_space(2.0);
                    link_dot(ui, "RLY", &relay_status);

                    ui.add_space(4.0);
                    ui.label(
                        egui::RichText::new(format!("{online_pilots}"))
                            .monospace()
                            .size(10.5)
                            .color(TXT_SECONDARY),
                    );

                    if !shard_status.current_label.is_empty() {
                        ui.add_space(4.0);
                        let wrong = !shard_status.target_label.is_empty() && !shard_status.on_target;
                        let on_op = !shard_status.target_label.is_empty() && shard_status.on_target;
                        let (fg, bg) = if wrong {
                            (DANGER, DANGER_SOFT)
                        } else if on_op {
                            (OK, OK_SOFT)
                        } else {
                            (PRIMARY, PRIMARY_SOFT)
                        };
                        let text = if on_op {
                            format!("SHD {} OK", shard_status.current_label)
                        } else {
                            format!("SHD {}", shard_status.current_label)
                        };
                        pill_chip(ui, &text, fg, bg);
                    }

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let (mode_text, mode_col, mode_bg) = if interactive {
                            (
                                t_fmt("overlay.mode_interact", &[&app.config.hotkeys.toggle_interact]),
                                WARN,
                                WARN_SOFT,
                            )
                        } else {
                            (
                                t_fmt("overlay.mode_locked", &[&app.config.hotkeys.toggle_interact]),
                                MUTED,
                                egui::Color32::from_rgba_unmultiplied(255, 255, 255, 12),
                            )
                        };
                        pill_chip(ui, &mode_text, mode_col, mode_bg);
                    });
                });

                // Dragging header moves the overlay window while interactive.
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
                        persist_geometry(ctx, app, false);
                    }
                }

                hud_divider(ui);

                // Compact reminder when client settings need attention.
                if crate::hotkeys::has_sc_f_key_overlap(&app.config.hotkeys) {
                    egui::Frame::new()
                        .fill(DANGER_SOFT)
                        .stroke(egui::Stroke::new(1.0_f32, DANGER.gamma_multiply(0.75)))
                        .corner_radius(5.0)
                        .inner_margin(egui::Margin::symmetric(8, 3))
                        .show(ui, |ui| {
                            ui.set_min_width(ui.available_width());
                            ui.horizontal(|ui| {
                                ui.add(
                                    egui::Label::new(
                                        egui::RichText::new(format!("! {}", t("overlay.warn_hotkeys_body")))
                                            .size(10.5)
                                            .color(DANGER),
                                    )
                                    .truncate(),
                                );
                                if interactive {
                                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                        if hud_btn(ui, t("client.tab_settings"), DANGER) {
                                            app.ui.section = super::client::NavSection::Hotkeys;
                                            app.show_client_window();
                                        }
                                    });
                                }
                            });
                        });
                    ui.add_space(4.0);
                }

                // Reminder to set up relay connection if not configured yet.
                if app.config.auth_token.trim().is_empty()
                    || matches!(relay_status, LinkStatus::Unauthenticated)
                {
                    egui::Frame::new()
                        .fill(WARN_SOFT)
                        .stroke(egui::Stroke::new(1.0_f32, WARN.gamma_multiply(0.75)))
                        .corner_radius(6.0)
                        .inner_margin(egui::Margin::symmetric(8, 6))
                        .show(ui, |ui| {
                            ui.set_min_width(ui.available_width());
                            ui.label(
                                egui::RichText::new(format!("! {}", t("overlay.warn_relay_title")))
                                    .size(11.0)
                                    .strong()
                                    .color(WARN),
                            );
                            ui.label(
                                egui::RichText::new(t_fmt(
                                    "overlay.warn_relay_body",
                                    &[&app.config.hotkeys.toggle_settings],
                                ))
                                .size(10.5)
                                .color(TXT),
                            );
                            if interactive {
                                ui.add_space(3.0);
                                if hud_btn(ui, t("overlay.btn_open_settings"), WARN) {
                                    app.ui.section = super::client::NavSection::Connection;
                                    app.show_client_window();
                                }
                            }
                        });
                    ui.add_space(4.0);
                }

                // Wrong-shard warning when an admin marked an operation shard.
                if !shard_status.target_label.is_empty() && !shard_status.on_target {
                    let target_desc = if shard_status.target_region.is_empty() {
                        shard_status.target_label.clone()
                    } else {
                        format!("{} ({})", shard_status.target_label, shard_status.target_region)
                    };
                    egui::Frame::new()
                        .fill(DANGER_SOFT)
                        .stroke(egui::Stroke::new(1.0_f32, DANGER.gamma_multiply(0.8)))
                        .corner_radius(6.0)
                        .inner_margin(egui::Margin::symmetric(8, 6))
                        .show(ui, |ui| {
                            ui.set_min_width(ui.available_width());
                            ui.label(
                                egui::RichText::new(format!(
                                    "! {}",
                                    t_fmt("overlay.wrong_shard_title", &[&target_desc])
                                ))
                                .size(11.0)
                                .strong()
                                .color(DANGER),
                            );
                            let body = if shard_status.join_callsigns.is_empty() {
                                t_fmt("overlay.wrong_shard_hint", &[&target_desc])
                            } else {
                                t_fmt("overlay.wrong_shard_join", &[&shard_status.join_callsigns.join(", ")])
                            };
                            ui.label(
                                egui::RichText::new(body)
                                    .size(10.5)
                                    .color(TXT),
                            );
                        });
                    ui.add_space(4.0);
                }

                // S9 consent prompt when SC is connected.
                if sc_status == LinkStatus::Connected
                    && let Some(pending) = pending_profile
                {
                    egui::Frame::new()
                        .fill(WARN_SOFT)
                        .stroke(egui::Stroke::new(1.0_f32, WARN.gamma_multiply(0.5)))
                        .corner_radius(6.0)
                        .inner_margin(egui::Margin::symmetric(8, 6))
                        .show(ui, |ui| {
                            ui.set_min_width(ui.available_width());
                            ui.label(
                                egui::RichText::new(t_fmt(
                                    "consent.title",
                                    &[&pending.revision.to_string()],
                                ))
                                .size(11.0)
                                .strong()
                                .color(WARN),
                            );
                            let diff = crate::state::profile_diff(&active_profile, &pending);
                            if !diff.is_empty() {
                                ui.label(
                                    egui::RichText::new(diff)
                                        .monospace()
                                        .size(10.5)
                                        .color(TXT_SECONDARY),
                                );
                            }
                            if interactive {
                                ui.add_space(4.0);
                                ui.horizontal(|ui| {
                                    if hud_btn(ui, t("consent.approve"), PRIMARY) {
                                        app.send_profile_decision(true);
                                    }
                                    if hud_btn(ui, t("consent.deny"), MUTED) {
                                        app.send_profile_decision(false);
                                    }
                                });
                            } else {
                                ui.label(
                                    egui::RichText::new(t_fmt(
                                        "consent.hint",
                                        &[&app.config.hotkeys.toggle_interact],
                                    ))
                                    .size(10.5)
                                    .color(TXT_SECONDARY),
                                );
                            }
                        });
                    ui.add_space(4.0);
                }

                // SC passphrase prompt.
                if sc_status == LinkStatus::Unauthenticated {
                    ui.label(
                        egui::RichText::new(
                            sc_auth_error
                                .as_deref()
                                .unwrap_or(t("overlay.passphrase_required")),
                        )
                        .size(11.0)
                        .color(WARN),
                    );
                    if !interactive {
                        ui.label(
                            egui::RichText::new(t_fmt(
                                "overlay.passphrase_hint",
                                &[&app.config.hotkeys.toggle_interact],
                            ))
                            .size(10.5)
                            .color(MUTED),
                        );
                    }
                    if has_below_telemetry {
                        hud_divider(ui);
                    }
                } else if sc_status == LinkStatus::Connected {
                    let hp_frac = (telemetry.health / 100.0).clamp(0.0, 1.0);
                    ui.horizontal(|ui| {
                        let label = if !telemetry.location.is_empty() {
                            telemetry.location.as_str()
                        } else {
                            "On Foot"
                        };
                        ui.label(egui::RichText::new(label).size(11.5).color(TXT));
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            stat_pair(ui, "HP", &format!("{:.0}%", telemetry.health), gauge_color(hp_frac));
                        });
                    });
                    if has_below_telemetry {
                        hud_divider(ui);
                    }
                }

                // Telemetry instrument block.
                if !telemetry.ship_name.is_empty() {
                    ui.horizontal(|ui| {
                        ui.label(
                            egui::RichText::new(&telemetry.ship_name)
                                .strong()
                                .size(12.5)
                                .color(TXT),
                        );
                        if !telemetry.master_mode.is_empty() {
                            pill_chip(ui, &telemetry.master_mode, PRIMARY, PRIMARY_SOFT);
                        }
                        if telemetry.crime_stat > 0 {
                            let cs = t_fmt("overlay.crime_stat", &[&telemetry.crime_stat.to_string()]);
                            pill_chip(ui, &cs, DANGER, DANGER_SOFT);
                        }
                    });

                    ui.add_space(4.0);

                    let hull_frac = (telemetry.health / 100.0).clamp(0.0, 1.0);
                    let shld_frac = telemetry.shield_level.clamp(0.0, 1.0);

                    if compact {
                        ui.horizontal(|ui| {
                            stat_pair(ui, "HULL", &format!("{:.0}%", telemetry.health), gauge_color(hull_frac));
                            ui.add_space(6.0);
                            stat_pair(ui, "SHLD", &format!("{:.0}%", shld_frac * 100.0), gauge_color(shld_frac));
                            ui.add_space(6.0);
                            stat_pair(ui, "SPD", &format!("{:.0}", telemetry.speed), TXT);
                            ui.add_space(6.0);
                            stat_pair(ui, "ALT", &format!("{:.0}m", telemetry.altitude), TXT_SECONDARY);
                        });
                    } else {
                        ui.columns(2, |cols| {
                            gauge_bar(&mut cols[0], "HULL", hull_frac);
                            gauge_bar(&mut cols[1], "SHLD", shld_frac);
                        });
                        ui.add_space(4.0);
                        ui.horizontal(|ui| {
                            stat_pair(ui, "SPD", &format!("{:.0} m/s", telemetry.speed), TXT);
                            ui.add_space(12.0);
                            stat_pair(ui, "ALT", &format!("{:.0} m", telemetry.altitude), TXT_SECONDARY);
                        });
                    }

                    if !compact && (!telemetry.location.is_empty() || !telemetry.contract_title.is_empty()) {
                        let mut parts = Vec::new();
                        if !telemetry.location.is_empty() {
                            parts.push(telemetry.location.as_str());
                        }
                        if !telemetry.contract_title.is_empty() {
                            parts.push(telemetry.contract_title.as_str());
                        }
                        ui.add_space(2.0);
                        ui.label(
                            egui::RichText::new(parts.join("  ·  "))
                                .size(11.0)
                                .color(MUTED),
                        );
                    }
                    if has_below_telemetry {
                        hud_divider(ui);
                    }
                } else if sc_status == LinkStatus::Connected {
                    let hp_frac = (telemetry.health / 100.0).clamp(0.0, 1.0);
                    ui.horizontal(|ui| {
                        let label = if !telemetry.location.is_empty() {
                            telemetry.location.as_str()
                        } else {
                            "On Foot"
                        };
                        ui.label(egui::RichText::new(label).size(11.5).color(TXT));
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            stat_pair(ui, "HP", &format!("{:.0}%", telemetry.health), gauge_color(hp_frac));
                        });
                    });
                    if has_below_telemetry {
                        hud_divider(ui);
                    }
                }

                if let Some(notice) = &last_notice {
                    ui.label(egui::RichText::new(notice).size(11.0).color(MUTED));
                }

                // Fleet alert feed.
                if !alerts.is_empty() {
                    if !interactive && alerts.iter().any(|a| a.self_acked_at.is_some()) {
                        ctx.request_repaint_after(std::time::Duration::from_secs(1));
                    }
                    for alert in &alerts {
                        let (tag, tag_color, tag_bg) = match alert.kind {
                            AlertKind::Help | AlertKind::Sos => (t("overlay.tag_sos"), DANGER, DANGER_SOFT),
                            AlertKind::Ack => (t("overlay.tag_ack"), OK, OK_SOFT),
                            AlertKind::Contract => (t("overlay.tag_ctr"), WARN, WARN_SOFT),
                            _ => (t("overlay.tag_msg"), PRIMARY, PRIMARY_SOFT),
                        };
                        let age_s = alert.received_at.elapsed().as_secs();
                        let self_acked = alert.self_acked_at.is_some();
                        let border = if self_acked {
                            OK.gamma_multiply(0.45)
                        } else {
                            egui::Color32::from_rgba_unmultiplied(255, 255, 255, 16)
                        };

                        egui::Frame::new()
                            .fill(egui::Color32::from_rgba_unmultiplied(255, 255, 255, 7))
                            .stroke(egui::Stroke::new(1.0_f32, border))
                            .corner_radius(6.0)
                            .inner_margin(egui::Margin::symmetric(7, 4))
                            .show(ui, |ui| {
                                ui.set_min_width(ui.available_width());
                                ui.horizontal_wrapped(|ui| {
                                    pill_chip(ui, tag, tag_color, tag_bg);
                                    ui.label(
                                        egui::RichText::new(&alert.sender)
                                            .size(11.0)
                                            .strong()
                                            .color(if self_acked { TXT_SECONDARY } else { TXT }),
                                    );
                                    ui.label(
                                        egui::RichText::new(&alert.message)
                                            .size(11.0)
                                            .color(if self_acked { MUTED } else { TXT_SECONDARY }),
                                    );
                                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                        ui.label(
                                            egui::RichText::new(format!("{age_s}s"))
                                                .monospace()
                                                .size(10.0)
                                                .color(MUTED),
                                        );
                                        if let Some(badge) = alert.ack_badge() {
                                            let (bc, bg) = if self_acked {
                                                (OK, OK_SOFT)
                                            } else {
                                                (TXT_SECONDARY, PRIMARY_SOFT)
                                            };
                                            pill_chip(ui, &badge, bc, bg);
                                        }
                                    });
                                });
                            });
                        ui.add_space(3.0);
                    }
                }

                // Interactive drawer only shows a top divider if something was above it.
                if interactive {
                    if telemetry.ship_name.is_empty() && alerts.is_empty() && last_notice.is_none() {
                        hud_divider(ui);
                    } else if !alerts.is_empty() || last_notice.is_some() {
                        hud_divider(ui);
                    }
                    ui.horizontal(|ui| {
                        let help_label = t_fmt("overlay.btn_help", &[&app.config.hotkeys.call_for_help]);
                        if hud_btn(ui, &help_label, DANGER) {
                            crate::relay_client::call_for_help(
                                &app.hud_state,
                                &app.profile,
                                &app.relay_tx,
                            );
                        }
                        let ack_label = t_fmt("overlay.btn_ack", &[&app.config.hotkeys.ack_alert]);
                        let callsign = app.profile.read().unwrap().callsign.clone();
                        if hud_btn(ui, &ack_label, OK)
                            && let Some(alert_id) = app
                                .hud_state
                                .lock()
                                .unwrap()
                                .latest_unacked_alert_id(&callsign)
                        {
                            app.send_comms(
                                AlertKind::Ack,
                                t("common.comms_ack").to_string(),
                                alert_id,
                                telemetry.ship_name.clone(),
                            );
                        }
                        let hide_label = t_fmt("overlay.btn_hide", &[&app.config.hotkeys.toggle_hud]);
                        if hud_btn(ui, &hide_label, MUTED) {
                            app.hud_state.lock().unwrap().visible = false;
                        }
                    });

                    if sc_status == LinkStatus::Unauthenticated
                        || sc_status == LinkStatus::Disconnected
                    {
                        ui.add_space(5.0);
                        ui.horizontal(|ui| {
                            let mut pass = app.hud_state.lock().unwrap().sc_passphrase_draft.clone();
                            let resp = hud_input(ui, &mut pass, 210.0, t("overlay.hint_passphrase"), true);
                            let submit = hud_btn(ui, t("overlay.btn_link"), PRIMARY)
                                || (resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)));
                            if submit && !pass.trim().is_empty() {
                                let _ = app.passphrase_tx.send(pass.trim().to_string());
                                pass.clear();
                            }
                            app.hud_state.lock().unwrap().sc_passphrase_draft = pass;
                        });
                    }

                    if !app.hud_state.lock().unwrap().free_text_restricted {
                        ui.add_space(5.0);
                        ui.horizontal(|ui| {
                            let mut draft = app.hud_state.lock().unwrap().draft_message.clone();
                            let resp = hud_input(ui, &mut draft, 230.0, t("overlay.hint_message"), false);
                            let send_pressed = hud_btn(ui, t("overlay.btn_send"), PRIMARY)
                                || (resp.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)));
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
                }

                // Live debug line (wired to Settings → Overlay → Debug).
                if app.overlay.debug_line {
                    hud_divider(ui);
                    ui.label(
                        egui::RichText::new(format!(
                            "DBG  {}×{} @ ({},{})  op:{:.0}%  alerts:{}  mode:{}",
                            app.overlay.w,
                            app.overlay.h,
                            app.overlay.x,
                            app.overlay.y,
                            app.overlay.opacity * 100.0,
                            alerts.len(),
                            if compact { "compact" } else { "std" }
                        ))
                        .monospace()
                        .size(10.0)
                        .color(MUTED),
                    );
                }
            });

            // Auto-fit window height tightly to the rendered HUD card when not
            // manually dragging/resizing. Zero clipping, zero empty gap below!
            if !app.overlay_dragging {
                let desired_h = inner_resp.response.rect.height().ceil().max(80.0);
                let current_h = panel_rect.height();
                if (current_h - desired_h).abs() > 2.0 {
                    let cur_w = panel_rect.width().max(320.0);
                    ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize(
                        [cur_w, desired_h].into(),
                    ));
                }
            }
        });
}

fn hud_divider(ui: &mut egui::Ui) {
    ui.add_space(4.0);
    let rect = ui.available_rect_before_wrap();
    ui.painter()
        .hline(rect.x_range(), rect.min.y, egui::Stroke::new(1.0_f32, DIVIDER));
    ui.add_space(5.0);
}

fn link_dot(ui: &mut egui::Ui, label: &str, status: &LinkStatus) {
    let color = match status {
        LinkStatus::Connected => OK,
        LinkStatus::Connecting | LinkStatus::Unauthenticated => WARN,
        LinkStatus::Disconnected => MUTED,
        LinkStatus::Error(_) => DANGER,
    };
    let (r, _) = ui.allocate_exact_size(egui::vec2(7.0, 7.0), egui::Sense::hover());
    ui.painter().circle_filled(r.center(), 3.0, color);
    ui.label(egui::RichText::new(label).monospace().size(10.0).color(TXT_SECONDARY));
}

fn pill_chip(ui: &mut egui::Ui, text: &str, fg: egui::Color32, bg: egui::Color32) {
    egui::Frame::new()
        .fill(bg)
        .corner_radius(6.0)
        .inner_margin(egui::Margin::symmetric(6, 1))
        .show(ui, |ui| {
            ui.label(egui::RichText::new(text).monospace().size(10.0).strong().color(fg));
        });
}

fn stat_pair(ui: &mut egui::Ui, label: &str, value: &str, color: egui::Color32) {
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 4.0;
        ui.label(egui::RichText::new(label).size(10.0).color(MUTED));
        ui.label(egui::RichText::new(value).monospace().size(11.5).strong().color(color));
    });
}

fn gauge_bar(ui: &mut egui::Ui, label: &str, fraction: f32) {
    let col = gauge_color(fraction);
    ui.vertical(|ui| {
        ui.spacing_mut().item_spacing.y = 2.0;
        ui.horizontal(|ui| {
            ui.label(egui::RichText::new(label).size(10.0).color(MUTED));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(
                    egui::RichText::new(format!("{:.0}%", fraction * 100.0))
                        .monospace()
                        .size(10.5)
                        .color(col),
                );
            });
        });
        let (rect, _) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 5.0), egui::Sense::hover());
        ui.painter().rect_filled(rect, 3.0, ELEVATED);
        let fill_w = rect.width() * fraction.clamp(0.0, 1.0);
        if fill_w > 0.5 {
            let fill = egui::Rect::from_min_size(rect.min, egui::vec2(fill_w, rect.height()));
            ui.painter().rect_filled(fill, 3.0, col);
        }
    });
}

fn hud_btn(ui: &mut egui::Ui, text: &str, accent: egui::Color32) -> bool {
    ui.add(
        egui::Button::new(egui::RichText::new(text).monospace().size(10.5).color(accent))
            .fill(SURFACE_WELL)
            .stroke(egui::Stroke::new(1.0_f32, accent.gamma_multiply(0.45)))
            .corner_radius(5.0),
    )
    .clicked()
}

fn hud_input(
    ui: &mut egui::Ui,
    val: &mut String,
    width: f32,
    hint: &str,
    masked: bool,
) -> egui::Response {
    egui::Frame::new()
        .fill(SURFACE_WELL)
        .stroke(egui::Stroke::new(1.0_f32, theme::BORDER_STRONG))
        .corner_radius(5.0)
        .inner_margin(egui::Margin::symmetric(7, 3))
        .show(ui, |ui| {
            ui.add_sized(
                egui::vec2(width, 16.0),
                egui::TextEdit::singleline(val)
                    .frame(false)
                    .font(egui::FontId::monospace(11.0))
                    .text_color(TXT)
                    .password(masked)
                    .hint_text(egui::RichText::new(hint).color(MUTED)),
            )
        })
        .inner
}

fn persist_geometry(ctx: &egui::Context, app: &mut OrbHudApp, resized: bool) {
    let ppp = ctx.pixels_per_point().max(1.0);
    // Use egui logical points consistently so DPI scaling (>100%) never
    // multiplies window dimensions on every drag/resize.
    let (x, y, w, h) = if let Some(outer) = ctx.input(|i| i.viewport().outer_rect) {
        (
            outer.min.x.round() as i32,
            outer.min.y.round() as i32,
            outer.width().round().max(1.0) as u32,
            outer.height().round().max(1.0) as u32,
        )
    } else if let Some(hwnd) = app.overlay_hwnd
        && let Some((px, py, pr, pb)) = win32_overlay::window_rect(hwnd)
    {
        (
            (px as f32 / ppp).round() as i32,
            (py as f32 / ppp).round() as i32,
            ((pr - px) as f32 / ppp).round().max(1.0) as u32,
            ((pb - py) as f32 / ppp).round().max(1.0) as u32,
        )
    } else {
        return;
    };

    app.overlay.x = x;
    app.overlay.y = y;
    app.ui.overlay_x = x;
    app.ui.overlay_y = y;

    // Only update stored height when the user actually dragged the resize grip,
    // keeping locked (`h`) and interactive (`interact_h`) heights independent.
    if resized {
        let interactive = app.hud_state.lock().unwrap().interactive;
        app.overlay.w = w;
        app.ui.overlay_w = w;
        if interactive {
            app.overlay.interact_h = h.max(240);
        } else {
            app.overlay.h = h;
            app.ui.overlay_h = h;
        }
    }

    let guard = app.store.lock().unwrap();
    let mut o = settings::get_overlay(&guard).unwrap_or_default();
    o.x = x;
    o.y = y;
    o.w = app.overlay.w;
    o.h = app.overlay.h;
    o.interact_h = app.overlay.interact_h;
    let _ = settings::set_overlay(&guard, &o);
}
