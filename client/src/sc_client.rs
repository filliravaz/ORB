use std::time::Duration;

use eframe::egui;
use sc_telemetry_client::{ConnectionStatus, PASSPHRASE_HINT, Passphrase, stream};
use sc_telemetry_proto::v1::{
    ActorContract, ActorCrewRole, ActorFrame, ActorLocation, ActorLocomotionState, ActorState,
    ActorVitals, ContractDetails, ContractObjective, FrameHeader, GameFrame, GameState, Gauge,
    LocationName, TelemetryStreamResponse, VehicleFlight, VehicleFlightInstruments,
    VehicleFlightState, VehicleFrame, VehicleMasterMode, VehicleMasterModeState, VehicleShields,
    VehicleState, VehicleType,
};
use tokio::sync::{mpsc, watch};

use crate::state::{LinkStatus, SharedHudState, now_ms};
use crate::throttler::TelemetryThrottler;

pub async fn run_sc_telemetry_loop(
    sc_addr: String,
    initial_passphrase: Option<String>,
    mock_sc: bool,
    hud_state: SharedHudState,
    mut throttler: TelemetryThrottler,
    mut egui_ctx_rx: watch::Receiver<Option<egui::Context>>,
    mut passphrase_rx: mpsc::UnboundedReceiver<String>,
) {
    let mut egui_ctx_bound = false;
    if let Some(ctx) = egui_ctx_rx.borrow().clone() {
        throttler.set_egui_ctx(ctx);
        egui_ctx_bound = true;
    }

    if mock_sc {
        run_mock_telemetry(hud_state, throttler, egui_ctx_rx).await;
        return;
    }

    let mut current_passphrase = match initial_passphrase.as_deref() {
        Some(raw) => match Passphrase::parse(raw) {
            Ok(parsed) => parsed,
            Err(err) => {
                set_auth_error(&hud_state, &egui_ctx_rx, Some(err.to_string()));
                None
            }
        },
        None => None,
    };

    let mut after_rejection = false;

    loop {
        let (senders, mut receivers) = stream::channels();
        let task = stream::spawn(
            stream::Dial {
                addr: sc_addr.clone(),
                passphrase: current_passphrase.clone(),
                after_rejection,
                fast_until: None,
            },
            senders,
        );

        let mut was_unauthenticated = false;

        loop {
            tokio::select! {
                res = egui_ctx_rx.changed(), if !egui_ctx_bound => {
                    if res.is_ok() {
                        if let Some(ctx) = egui_ctx_rx.borrow_and_update().clone() {
                            throttler.set_egui_ctx(ctx);
                            egui_ctx_bound = true;
                        }
                    } else {
                        egui_ctx_bound = true;
                    }
                }
                res = receivers.status.changed() => {
                    if res.is_err() {
                        break;
                    }
                    let status = receivers.status.borrow_and_update().clone();
                    match status {
                        ConnectionStatus::Disconnected { last_error: None } => {
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
                        }
                        ConnectionStatus::Disconnected { last_error: Some(err) } => {
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Error(err));
                        }
                        ConnectionStatus::Connecting => {
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connecting);
                        }
                        ConnectionStatus::Connected => {
                            was_unauthenticated = false;
                            set_auth_error(&hud_state, &egui_ctx_rx, None);
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connected);
                        }
                        ConnectionStatus::Unauthenticated => {
                            was_unauthenticated = true;
                            set_auth_error(&hud_state, &egui_ctx_rx, Some(PASSPHRASE_HINT.to_string()));
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Unauthenticated);
                        }
                        ConnectionStatus::Stale => {
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Error("stale stream".to_string()));
                        }
                    }
                }
                res = receivers.frames.changed() => {
                    if res.is_err() {
                        break;
                    }
                    let maybe_frame = receivers.frames.borrow_and_update().clone();
                    if let Some(frame) = maybe_frame {
                        throttler.ingest(frame).await;
                    }
                }
                maybe_raw = passphrase_rx.recv() => {
                    let Some(raw) = maybe_raw else {
                        task.abort();
                        return;
                    };
                    match Passphrase::parse(&raw) {
                        Ok(parsed) => {
                            current_passphrase = parsed;
                            after_rejection = was_unauthenticated;
                            set_auth_error(&hud_state, &egui_ctx_rx, None);
                            task.abort();
                            break;
                        }
                        Err(err) => {
                            set_auth_error(&hud_state, &egui_ctx_rx, Some(err.to_string()));
                        }
                    }
                }
            }
        }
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
            header: Some(FrameHeader {
                sequence: tick,
                game_time_unix_ms: now_ms() as i64,
            }),
            game: Some(GameFrame {
                state: GameState::InGame as i32,
                menu_open: false,
                game_mode: "SC_Default".to_string(),
                debug: None,
            }),
            vehicle: Some(VehicleFrame {
                state: Some(VehicleState {
                    name: "Drake Cutlass Black".to_string(),
                    class_name: "DRAK_Cutlass_Black".to_string(),
                    manufacturer: "Drake Interplanetary".to_string(),
                    r#type: VehicleType::Spaceship as i32,
                    lights_enabled: true,
                    health: Some(0.965),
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
                            quantum_fuel: Some(0.64),
                            g_meter: None,
                            boost: None,
                            altitude: Some(1420.0 + 35.0 * phase.cos()),
                            radar_altitude: 410.0,
                            vertical_speed_indicator: 2.5 * phase.sin(),
                            atmospheric_density: 0.12,
                            heading: (142.0 + phase * 3.0) % 360.0,
                        }),
                    }),
                    doors: None,
                    annunciators: None,
                    power: None,
                    quantum_travel: None,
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
                    operator_mode: None,
                    location: Some(ActorLocation {
                        hierarchy: vec![
                            LocationName {
                                id: "Stanton".to_string(),
                                display_name: "Stanton".to_string(),
                            },
                            LocationName {
                                id: "Crusader".to_string(),
                                display_name: "Crusader".to_string(),
                            },
                            LocationName {
                                id: "Yela".to_string(),
                                display_name: "Yela".to_string(),
                            },
                        ],
                        jurisdiction: Some(LocationName {
                            id: "Crusader".to_string(),
                            display_name: "Crusader".to_string(),
                        }),
                        armistice_zone: false,
                    }),
                    tracked_contract: Some(ActorContract {
                        revision: 1,
                        details: if tick == 1 {
                            Some(ContractDetails {
                                contract_id: "mock-bounty-01".to_string(),
                                title: "VHRT Group Warrant".to_string(),
                                giver_name: "Crusader Security".to_string(),
                                current_objective: Some(ContractObjective {
                                    text: "Neutralize targets around Yela".to_string(),
                                }),
                                objectives_completed: 1,
                                objectives_total: 3,
                                ends_at_unix_ms: None,
                            })
                        } else {
                            None
                        },
                    }),
                    crime_stat: 0,
                    player_name: "MockPilot".to_string(),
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

fn set_auth_error(
    hud_state: &SharedHudState,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
    err: Option<String>,
) {
    {
        let mut guard = hud_state.lock().unwrap();
        if guard.sc_auth_error == err {
            return;
        }
        guard.sc_auth_error = err;
    }
    if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
        ctx.request_repaint();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::orb::relay::v1::{ClientPacket, client_packet};
    use crate::state::HudState;
    use sc_telemetry_mock::{MockServer, sample_frames};
    use std::sync::{Arc, Mutex};

    #[tokio::test]
    async fn streams_from_sdk_mock_server_with_passphrase() {
        let mock = MockServer::builder()
            .frames(sample_frames(15))
            .passphrase("orb-test-passphrase")
            .start()
            .await;

        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(32);
        let (_ctx_tx, ctx_rx) = watch::channel(None);
        let (pass_tx, pass_rx) = mpsc::unbounded_channel();

        let throttler = TelemetryThrottler::new(
            "TestPilot".to_string(),
            Arc::clone(&hud_state),
            relay_tx,
        );

        let handle = tokio::spawn(run_sc_telemetry_loop(
            mock.addr().to_string(),
            Some("orb-test-passphrase".to_string()),
            false,
            Arc::clone(&hud_state),
            throttler,
            ctx_rx,
            pass_rx,
        ));

        let pkt = tokio::time::timeout(Duration::from_secs(5), relay_rx.recv())
            .await
            .expect("timed out waiting for throttled telemetry packet")
            .expect("relay channel closed");

        assert!(matches!(
            pkt.payload,
            Some(client_packet::Payload::Position(_) | client_packet::Payload::Status(_))
        ));
        assert_eq!(hud_state.lock().unwrap().sc_status, LinkStatus::Connected);

        drop(pass_tx);
        handle.abort();
    }

    #[tokio::test]
    async fn handles_unauthenticated_and_reconnects_with_new_passphrase() {
        let mock = MockServer::builder()
            .frames(sample_frames(20))
            .passphrase("correct-secret")
            .start()
            .await;

        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(32);
        let (_ctx_tx, ctx_rx) = watch::channel(None);
        let (pass_tx, pass_rx) = mpsc::unbounded_channel();

        let throttler = TelemetryThrottler::new(
            "TestPilot".to_string(),
            Arc::clone(&hud_state),
            relay_tx,
        );

        let handle = tokio::spawn(run_sc_telemetry_loop(
            mock.addr().to_string(),
            Some("wrong-secret".to_string()),
            false,
            Arc::clone(&hud_state),
            throttler,
            ctx_rx,
            pass_rx,
        ));

        // Wait until status transitions to Unauthenticated
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if hud_state.lock().unwrap().sc_status == LinkStatus::Unauthenticated {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("timed out waiting for Unauthenticated status");

        // Supply the right passphrase at runtime and verify recovery
        pass_tx.send("correct-secret".to_string()).unwrap();

        let pkt = tokio::time::timeout(Duration::from_secs(5), relay_rx.recv())
            .await
            .expect("timed out waiting for telemetry after passphrase update")
            .expect("relay channel closed");

        assert!(matches!(
            pkt.payload,
            Some(client_packet::Payload::Position(_) | client_packet::Payload::Status(_))
        ));
        assert_eq!(hud_state.lock().unwrap().sc_status, LinkStatus::Connected);

        drop(pass_tx);
        handle.abort();
    }
}
