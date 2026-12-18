use std::time::Duration;

use eframe::egui;
use tokio::sync::watch;

use crate::proto::sc::game::telemetry::v1::{
    ActorCrewRole, ActorFrame, ActorLocomotionState, ActorState, ActorVitals, Gauge,
    TelemetryStreamRequest, TelemetryStreamResponse, VehicleFlight, VehicleFlightInstruments,
    VehicleFlightState, VehicleFrame, VehicleMasterMode, VehicleMasterModeState, VehicleShields,
    VehicleState, VehicleType, game_telemetry_service_client::GameTelemetryServiceClient,
};
use crate::state::{LinkStatus, SharedHudState};
use crate::throttler::TelemetryThrottler;

pub async fn run_sc_telemetry_loop(
    sc_addr: String,
    mock_sc: bool,
    hud_state: SharedHudState,
    mut throttler: TelemetryThrottler,
    mut egui_ctx_rx: watch::Receiver<Option<egui::Context>>,
) {
    // Wait briefly for egui Context if available
    if egui_ctx_rx.borrow().is_none() {
        let _ = egui_ctx_rx.changed().await;
    }
    if let Some(ctx) = egui_ctx_rx.borrow().clone() {
        throttler.set_egui_ctx(ctx);
    }

    if mock_sc {
        run_mock_telemetry(hud_state, throttler, egui_ctx_rx).await;
        return;
    }

    let mut backoff = Duration::from_millis(500);
    let max_backoff = Duration::from_secs(15);

    loop {
        set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connecting);
        match GameTelemetryServiceClient::connect(sc_addr.clone()).await {
            Ok(mut client) => {
                match client.telemetry_stream(TelemetryStreamRequest {}).await {
                    Ok(response) => {
                        backoff = Duration::from_millis(500);
                        set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connected);
                        let mut stream = response.into_inner();
                        loop {
                            match stream.message().await {
                                Ok(Some(frame)) => {
                                    throttler.ingest(frame).await;
                                }
                                Ok(None) => {
                                    tracing::warn!("SC telemetry stream closed by game");
                                    break;
                                }
                                Err(err) => {
                                    tracing::warn!("SC telemetry stream error: {err}");
                                    set_status(
                                        &hud_state,
                                        &egui_ctx_rx,
                                        LinkStatus::Error(err.message().to_string()),
                                    );
                                    break;
                                }
                            }
                        }
                    }
                    Err(err) => {
                        tracing::debug!("SC TelemetryStream RPC failed: {err}");
                        set_status(
                            &hud_state,
                            &egui_ctx_rx,
                            LinkStatus::Error(err.message().to_string()),
                        );
                    }
                }
            }
            Err(err) => {
                tracing::debug!("Failed to connect to SC gRPC at {sc_addr}: {err}");
                set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
            }
        }

        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(max_backoff);
    }
}

async fn run_mock_telemetry(
    hud_state: SharedHudState,
    mut throttler: TelemetryThrottler,
    egui_ctx_rx: watch::Receiver<Option<egui::Context>>,
) {
    set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connected);
    let mut tick: u64 = 0;
    let mut interval = tokio::time::interval(Duration::from_millis(40)); // 25 Hz simulated SC stream
    loop {
        interval.tick().await;
        tick = tick.wrapping_add(1);
        let phase = (tick as f32) * 0.05;
        let frame = TelemetryStreamResponse {
            vehicle: Some(VehicleFrame {
                state: Some(VehicleState {
                    name: "DRAKE_Cutlass_Black".to_string(),
                    class_name: "Medium Fighter / Freight".to_string(),
                    manufacturer: "DRAK".to_string(),
                    r#type: VehicleType::Spaceship as i32,
                    lights_enabled: true,
                    health: 96.5,
                    shields: Some(VehicleShields {
                        level: 0.88 + 0.06 * phase.sin(),
                        faces: vec![0.92, 0.85, 0.90, 0.84],
                    }),
                    master_mode: Some(VehicleMasterModeState {
                        mode: VehicleMasterMode::Scm as i32,
                        spooled: false,
                    }),
                    flight: Some(VehicleFlight {
                        state: Some(VehicleFlightState {
                            is_landed: false,
                            gear: None,
                            vtol: None,
                            transformation: None,
                        }),
                        settings: None,
                        instruments: Some(VehicleFlightInstruments {
                            speed: 215.0 + 18.0 * phase.sin(),
                            hydrogen_fuel: 0.82,
                            quantum_fuel: 0.64,
                            g_meter: None,
                            boost: None,
                            altitude: 1420.0 + 35.0 * phase.cos(),
                            radar_altitude: 410.0,
                            vertical_speed_indicator: 2.5 * phase.sin(),
                            atmospheric_density: 0.12,
                            heading: (142.0 + phase * 3.0) % 360.0,
                        }),
                    }),
                    doors: None,
                    annunciators: None,
                    power: None,
                }),
            }),
            actor: Some(ActorFrame {
                vitals: Some(ActorVitals {
                    health: Some(Gauge {
                        current: 100.0,
                        max: 100.0,
                    }),
                    oxygen: Some(Gauge {
                        current: 99.0,
                        max: 100.0,
                    }),
                    hunger: None,
                    thirst: None,
                    body_temperature: None,
                    heart_rate: 76.0,
                    gravity: 1.0,
                    pressure: 1.0,
                    intoxication_level: 0,
                }),
                state: Some(ActorState {
                    locomotion: ActorLocomotionState::Seated as i32,
                    crew_role: ActorCrewRole::Pilot as i32,
                    seat_name: "PilotSeat".to_string(),
                    uec_balance: 425_000,
                }),
                environment: None,
            }),
            weapons: None,
            events: None,
            force_feedback: None,
            turret: None,
        };
        throttler.ingest(frame).await;
    }
}

fn set_status(
    hud_state: &SharedHudState,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
    status: LinkStatus,
) {
    {
        let mut guard = hud_state.lock().unwrap();
        if guard.sc_status == status {
            return;
        }
        guard.sc_status = status;
    }
    if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
        ctx.request_repaint();
    }
}
