use std::time::Duration;

use eframe::egui;
use sc_telemetry_proto::v1::{
    ActorContract, ActorCrewRole, ActorFrame, ActorLocation, ActorLocomotionState, ActorState,
    ActorVitals, ContractDetails, ContractObjective, FrameHeader, GameDebugInfo, GameFrame,
    GameState, Gauge, LocationName, ServerPerformance, TelemetryStreamResponse, VehicleFlight,
    VehicleFlightInstruments, VehicleFlightState, VehicleFrame, VehicleMasterMode,
    VehicleMasterModeState, VehicleShields, VehicleState, VehicleType,
};
use tokio::sync::watch;

use crate::fetcher::set_status;
use crate::state::{LinkStatus, SharedHudState, now_ms};
use crate::throttler::TelemetryThrottler;

pub(crate) async fn run_mock_telemetry(
    hud_state: SharedHudState,
    throttler: &mut TelemetryThrottler,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
    sc_target_rx: &mut watch::Receiver<(String, bool)>,
) {
    set_status(&hud_state, egui_ctx_rx, LinkStatus::Connected);
    let mut tick: u64 = 0;
    let mut sc_target_open = true;
    let mut interval = tokio::time::interval(Duration::from_millis(40)); // 25 Hz simulated SC stream
    loop {
        tokio::select! {
            res = sc_target_rx.changed(), if sc_target_open => {
                if res.is_err() {
                    sc_target_open = false;
                    continue;
                }
                if !sc_target_rx.borrow().1 {
                    return;
                }
            }
            _ = interval.tick() => {}
        }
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
                debug: Some(GameDebugInfo {
                    fps: 60.0,
                    frame_time_ms: 16.6,
                    main_thread_ms: 8.2,
                    render_thread_ms: 6.4,
                    gpu_ms: Some(11.0),
                    vram: None,
                    network: None,
                    server: Some(ServerPerformance {
                        fps: 28.5,
                        min_frame_time_ms: 32.0,
                        max_frame_time_ms: 41.0,
                        hitch_count: 0,
                    }),
                    universe_time_unix_ms: now_ms() as i64,
                    shard_id: Some("pub_euw1b_1001".to_string()),
                    shard_name: Some("EU-001".to_string()),
                }),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fetcher::{BoxFuture, TelemetrySource};
    use crate::proto::orb::relay::v1::{ClientPacket, DiscreteEventKind, TelemetryProfile, client_packet};
    use crate::state::HudState;
    use sc_telemetry_proto::v1::{EventsFrame, GameEvent, game_event::GameEventType};
    use std::sync::{Arc, Mutex, RwLock};
    use tokio::sync::mpsc;

    /// A [`TelemetrySource`] that yields a fixed list of frames, then ends.
    struct SyntheticSource {
        frames: std::vec::IntoIter<TelemetryStreamResponse>,
    }

    impl SyntheticSource {
        fn new(frames: Vec<TelemetryStreamResponse>) -> Self {
            Self {
                frames: frames.into_iter(),
            }
        }
    }

    impl TelemetrySource for SyntheticSource {
        fn next_frame(&mut self) -> BoxFuture<'_, Option<TelemetryStreamResponse>> {
            Box::pin(async move { self.frames.next() })
        }
    }

    /// Frame A: a ship with known health/shields/instruments and a seated pilot.
    fn frame_a() -> TelemetryStreamResponse {
        TelemetryStreamResponse {
            header: None,
            game: None,
            vehicle: Some(VehicleFrame {
                state: Some(VehicleState {
                    name: "SynthShip".to_string(),
                    class_name: "SYN".to_string(),
                    manufacturer: String::new(),
                    r#type: VehicleType::Spaceship as i32,
                    lights_enabled: false,
                    health: Some(1.0),
                    shields: Some(VehicleShields {
                        level: 0.5,
                        faces: vec![0.5, 0.5, 0.5, 0.5],
                    }),
                    master_mode: None,
                    flight: Some(VehicleFlight {
                        state: None,
                        settings: None,
                        instruments: Some(VehicleFlightInstruments {
                            speed: 100.0,
                            hydrogen_fuel: 0.0,
                            quantum_fuel: None,
                            g_meter: None,
                            boost: None,
                            altitude: Some(500.0),
                            radar_altitude: 0.0,
                            vertical_speed_indicator: 0.0,
                            atmospheric_density: 0.0,
                            heading: 90.0,
                        }),
                    }),
                    doors: None,
                    annunciators: None,
                    power: None,
                    quantum_travel: None,
                }),
            }),
            actor: Some(ActorFrame {
                vitals: None,
                state: Some(ActorState {
                    locomotion: ActorLocomotionState::Seated as i32,
                    crew_role: ActorCrewRole::Pilot as i32,
                    seat_name: String::new(),
                    uec_balance: 0,
                    operator_mode: None,
                    location: None,
                    tracked_contract: None,
                    crime_stat: 0,
                    player_name: "Synth".to_string(),
                }),
                environment: None,
            }),
            weapons: None,
            events: None,
            force_feedback: None,
            turret: None,
        }
    }

    /// Frame B: same ship, faster.
    fn frame_b() -> TelemetryStreamResponse {
        let mut frame = frame_a();
        if let Some(inst) = frame
            .vehicle
            .as_mut()
            .and_then(|v| v.state.as_mut())
            .and_then(|s| s.flight.as_mut())
            .and_then(|f| f.instruments.as_mut())
        {
            inst.speed = 120.0;
        }
        frame
    }

    /// Frame C: a single ActorDead event, no vehicle/actor payload.
    fn frame_c() -> TelemetryStreamResponse {
        TelemetryStreamResponse {
            header: None,
            game: None,
            vehicle: None,
            actor: None,
            weapons: None,
            events: Some(EventsFrame {
                events: vec![GameEvent {
                    r#type: GameEventType::ActorDead as i32,
                }],
            }),
            force_feedback: None,
            turret: None,
        }
    }

    #[tokio::test]
    async fn synthetic_frames_drive_throttler_status_position_and_events() {
        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(32);

        let mut prof = TelemetryProfile::client_default();
        prof.callsign = "TestPilot".to_string();
        let mut throttler = TelemetryThrottler::new(
            Arc::new(RwLock::new(prof)),
            Arc::clone(&hud_state),
            relay_tx,
        );

        // Frames A, B, C, then 10 more back-to-back to exercise throttling.
        let mut frames = vec![frame_a(), frame_b(), frame_c()];
        frames.extend(std::iter::repeat_with(frame_a).take(10));

        let mut source = SyntheticSource::new(frames);
        while let Some(frame) = source.next_frame().await {
            throttler.ingest(frame).await;
        }

        let mut packets = Vec::new();
        while let Ok(pkt) = relay_rx.try_recv() {
            packets.push(pkt);
        }

        let status: Vec<_> = packets
            .iter()
            .filter_map(|p| match &p.payload {
                Some(client_packet::Payload::Status(s)) => Some(s),
                _ => None,
            })
            .collect();
        let position: Vec<_> = packets
            .iter()
            .filter_map(|p| match &p.payload {
                Some(client_packet::Payload::Position(p)) => Some(p),
                _ => None,
            })
            .collect();
        let events: Vec<_> = packets
            .iter()
            .filter_map(|p| match &p.payload {
                Some(client_packet::Payload::Event(e)) => Some(e),
                _ => None,
            })
            .collect();

        // (1) Status carries the callsign, ship name, hull and shield level.
        assert!(!status.is_empty(), "expected at least one Status packet");
        let s = &status[0];
        assert_eq!(s.callsign, "TestPilot");
        assert_eq!(s.ship_name, "SynthShip");
        let ship_health = s.ship_health.as_ref().expect("ship_health");
        assert_eq!(ship_health.hull, 100.0);
        assert_eq!(ship_health.shield_level, 50.0);

        // (2) Position carries speed, altitude and heading from frame A.
        assert!(!position.is_empty(), "expected at least one Position packet");
        let p = &position[0];
        assert_eq!(p.speed, 100.0);
        assert_eq!(p.altitude, 500.0);
        let aim = p.aim_direction.as_ref().expect("aim_direction");
        assert_eq!(aim.heading_deg, 90.0);

        // (3) Exactly one ActorDead event from frame C.
        assert_eq!(
            events
                .iter()
                .filter(|e| e.kind == DiscreteEventKind::ActorDead as i32)
                .count(),
            1,
            "expected exactly one ActorDead event"
        );

        // (4) Throttling: 13 back-to-back frames yield at most 2 Position and 1 Status.
        assert!(position.len() <= 2, "too many Position packets: {}", position.len());
        assert_eq!(status.len(), 1, "expected exactly one Status packet");

        // (5) The HUD view picked up the synthetic ship name.
        assert_eq!(hud_state.lock().unwrap().telemetry.ship_name, "SynthShip");
    }
}