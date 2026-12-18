use std::collections::HashMap;
use std::time::{Duration, Instant};

use eframe::egui;
use sc_telemetry_client::ContractLatch;
use sc_telemetry_proto::v1::{
    ActorCrewRole, ActorLocomotionState, QuantumTravelState, TelemetryStreamResponse,
    VehicleMasterMode, countermeasures::CountermeasureType, game_event::GameEventType,
    vehicle_annunciator::AnnunciatorState,
};
use tokio::sync::mpsc;

use crate::proto::orb::relay::v1::{
    ActorHealthState, AmmoLevel, AmmoState, AnnunciatorLevel, AnnunciatorStates, ClientPacket,
    Direction3, DiscreteEvent, DiscreteEventKind, FuelState, InjurySeverity, PositionUpdate,
    ShipHealthState, StatusUpdate, Vec3, client_packet,
};
use crate::state::{SharedHudState, TelemetryView, now_ms};

const FAST_INTERVAL: Duration = Duration::from_millis(200); // 5 Hz position
const SLOW_INTERVAL: Duration = Duration::from_millis(1000); // 1 Hz status

pub struct TelemetryThrottler {
    callsign: String,
    hud_state: SharedHudState,
    egui_ctx: Option<egui::Context>,
    relay_tx: mpsc::Sender<ClientPacket>,
    last_fast_send: Instant,
    last_slow_send: Instant,
    last_ship_name: String,
    last_ship_class: String,
    last_crime_stat: Option<u32>,
    contract_latch: ContractLatch,
    cached_slow: SlowFields,
}

#[derive(Default, Clone)]
struct SlowFields {
    ship_name: String,
    ship_class: String,
    locomotion: String,
    crew_role: String,
    hydrogen_fuel: f32,
    quantum_fuel: f32,
    boost_reserves: f32,
    uec_balance: i64,
    actor_health: f32,
    actor_oxygen: f32,
    crime_stat: u32,
    player_name: String,
    location: String,
    jurisdiction: String,
    armistice_zone: bool,
    contract_title: String,
    contract_objective: String,
    decoy_count: u32,
    noise_count: u32,
}

impl TelemetryThrottler {
    pub fn new(
        callsign: String,
        hud_state: SharedHudState,
        relay_tx: mpsc::Sender<ClientPacket>,
    ) -> Self {
        let now = Instant::now();
        Self {
            callsign,
            hud_state,
            egui_ctx: None,
            relay_tx,
            last_fast_send: now - FAST_INTERVAL,
            last_slow_send: now - SLOW_INTERVAL,
            last_ship_name: String::new(),
            last_ship_class: String::new(),
            last_crime_stat: None,
            contract_latch: ContractLatch::default(),
            cached_slow: SlowFields::default(),
        }
    }

    pub fn set_egui_ctx(&mut self, ctx: egui::Context) {
        self.egui_ctx = Some(ctx);
    }

    pub async fn ingest(&mut self, frame: TelemetryStreamResponse) {
        let now = Instant::now();
        let ts = now_ms();

        // 1. Immediate discrete events from EventsFrame
        if let Some(events_frame) = &frame.events {
            for ev in &events_frame.events {
                let kind = match GameEventType::try_from(ev.r#type)
                    .unwrap_or(GameEventType::Unspecified)
                {
                    GameEventType::ActorSpawn => DiscreteEventKind::ActorSpawn,
                    GameEventType::ActorDead => DiscreteEventKind::ActorDead,
                    GameEventType::ActorEnterSeat => DiscreteEventKind::EnterSeat,
                    GameEventType::ActorLeaveSeat => DiscreteEventKind::LeaveSeat,
                    GameEventType::ActorRespawn => DiscreteEventKind::ActorRespawn,
                    GameEventType::ActorDowned => DiscreteEventKind::ActorDowned,
                    GameEventType::Unspecified => DiscreteEventKind::Unspecified,
                };
                if kind != DiscreteEventKind::Unspecified {
                    let pkt = ClientPacket {
                        timestamp_ms: ts,
                        payload: Some(client_packet::Payload::Event(DiscreteEvent {
                            kind: kind as i32,
                            detail: self.last_ship_name.clone(),
                        })),
                    };
                    let _ = self.relay_tx.try_send(pkt);
                }
            }
        }

        // 2. Check immediate ship change
        if let Some(vehicle_state) = frame.vehicle.as_ref().and_then(|v| v.state.as_ref()) {
            if (vehicle_state.name != self.last_ship_name
                || vehicle_state.class_name != self.last_ship_class)
                && !vehicle_state.name.is_empty()
            {
                self.last_ship_name = vehicle_state.name.clone();
                self.last_ship_class = vehicle_state.class_name.clone();
                let pkt = ClientPacket {
                    timestamp_ms: ts,
                    payload: Some(client_packet::Payload::Event(DiscreteEvent {
                        kind: DiscreteEventKind::ShipChanged as i32,
                        detail: format!("{} ({})", vehicle_state.name, vehicle_state.class_name),
                    })),
                };
                let _ = self.relay_tx.try_send(pkt);
            }
        }

        // 3. Check immediate CrimeStat change
        if let Some(actor_state) = frame.actor.as_ref().and_then(|a| a.state.as_ref()) {
            let cs = actor_state.crime_stat;
            if self.last_crime_stat != Some(cs) {
                let had_prev = self.last_crime_stat.is_some();
                self.last_crime_stat = Some(cs);
                self.cached_slow.crime_stat = cs;
                if had_prev || cs > 0 {
                    let pkt = ClientPacket {
                        timestamp_ms: ts,
                        payload: Some(client_packet::Payload::Event(DiscreteEvent {
                            kind: DiscreteEventKind::CrimestatChanged as i32,
                            detail: format!("CS {cs}"),
                        })),
                    };
                    let _ = self.relay_tx.try_send(pkt);
                }
            }
        }

        // 4. Track contract updates via SDK ContractLatch
        if self.contract_latch.absorb(&frame) {
            let (title, objective) = match self.contract_latch.current() {
                Some(tracked) => match tracked.details.as_deref() {
                    Some(details) => (
                        details.title.clone(),
                        details
                            .current_objective
                            .as_ref()
                            .map(|o| o.text.clone())
                            .unwrap_or_default(),
                    ),
                    None => (self.cached_slow.contract_title.clone(), String::new()),
                },
                None => (String::new(), String::new()),
            };
            self.cached_slow.contract_title = title.clone();
            self.cached_slow.contract_objective = objective.clone();

            let detail = if title.is_empty() {
                "Cleared".to_string()
            } else if objective.is_empty() {
                title
            } else {
                format!("{title} — {objective}")
            };
            let pkt = ClientPacket {
                timestamp_ms: ts,
                payload: Some(client_packet::Payload::Event(DiscreteEvent {
                    kind: DiscreteEventKind::ContractUpdated as i32,
                    detail,
                })),
            };
            let _ = self.relay_tx.try_send(pkt);
        }

        // 5. Extract vehicle snapshot values shared by HUD & 5Hz/1Hz packets
        let mut hull = 0.0_f32;
        let mut shield_level = 0.0_f32;
        let mut shield_faces = Vec::new();
        let mut master_mode = "---".to_string();
        let mut qdrv_spooled = false;
        let mut is_landed = false;
        let mut speed = 0.0_f32;
        let mut altitude = 0.0_f32;
        let mut radar_altitude = 0.0_f32;
        let mut heading = 0.0_f32;
        let mut qt_state_str = String::new();
        let mut qt_destination = String::new();
        let mut qt_eta_str = String::new();
        let mut annunciators: Option<AnnunciatorStates> = None;

        if let Some(vs) = frame.vehicle.as_ref().and_then(|v| v.state.as_ref()) {
            hull = vs.health.map(|h| h * 100.0).unwrap_or(0.0);
            if let Some(shields) = &vs.shields {
                shield_level = shields.level;
                shield_faces = shields.faces.clone();
            }
            if let Some(mm) = &vs.master_mode {
                master_mode = match VehicleMasterMode::try_from(mm.mode) {
                    Ok(VehicleMasterMode::Navigation) => "NAV",
                    Ok(VehicleMasterMode::Scm) => "SCM",
                    Ok(VehicleMasterMode::Stealth) => "STL",
                    _ => "---",
                }
                .to_string();
                qdrv_spooled = mm.spooled;
            }
            if let Some(flight) = &vs.flight {
                if let Some(st) = &flight.state {
                    is_landed = st.is_landed;
                }
                if let Some(inst) = &flight.instruments {
                    speed = inst.speed;
                    altitude = inst.altitude.unwrap_or(0.0);
                    radar_altitude = inst.radar_altitude;
                    heading = inst.heading;
                }
            }
            if let Some(qt) = &vs.quantum_travel {
                qt_state_str = match QuantumTravelState::try_from(qt.state) {
                    Ok(QuantumTravelState::Off) => "OFF",
                    Ok(QuantumTravelState::Idle) => "IDLE",
                    Ok(QuantumTravelState::Aligning) => "ALIGNING",
                    Ok(QuantumTravelState::Traveling) => "TRAVELING",
                    Ok(QuantumTravelState::Cooldown) => "COOLDOWN",
                    _ => "",
                }
                .to_string();
                if let Some(dest) = &qt.destination {
                    qt_destination = if !dest.display_name.is_empty() {
                        dest.display_name.clone()
                    } else {
                        dest.id.clone()
                    };
                }
                if let Some(eta) = qt.eta_seconds {
                    qt_eta_str = format!("{eta:.1}");
                }
            }
            if let Some(ann) = &vs.annunciators {
                let radr = map_annunciator(ann.radr);
                let misl = map_annunciator(ann.misl);
                annunciators = Some(AnnunciatorStates {
                    radar_lock: is_alert_level(radr),
                    missile_lock: matches!(
                        misl,
                        AnnunciatorLevel::MinorOn | AnnunciatorLevel::MinorFlashing
                    ),
                    missile_incoming: matches!(
                        misl,
                        AnnunciatorLevel::MajorOn | AnnunciatorLevel::MajorFlashing
                    ),
                    pwr: map_annunciator(ann.pwr) as i32,
                    wpn: map_annunciator(ann.wpn) as i32,
                    thr: map_annunciator(ann.thr) as i32,
                    shld: map_annunciator(ann.shld) as i32,
                    cool: map_annunciator(ann.cool) as i32,
                    qdrv: map_annunciator(ann.qdrv) as i32,
                    radr: radr as i32,
                    prox: map_annunciator(ann.prox) as i32,
                    hit: map_annunciator(ann.hit) as i32,
                    misl: misl as i32,
                });
            }
        }

        // 6. Send StatusUpdate at 1 Hz (health, ship health, annunciators, ammo, fuel, metadata)
        if now.duration_since(self.last_slow_send) >= SLOW_INTERVAL {
            self.last_slow_send = now;

            if let Some(vs) = frame.vehicle.as_ref().and_then(|v| v.state.as_ref()) {
                self.cached_slow.ship_name = vs.name.clone();
                self.cached_slow.ship_class = vs.class_name.clone();
                if let Some(inst) = vs.flight.as_ref().and_then(|f| f.instruments.as_ref()) {
                    self.cached_slow.hydrogen_fuel = inst.hydrogen_fuel;
                    self.cached_slow.quantum_fuel = inst.quantum_fuel.unwrap_or(0.0);
                    if let Some(boost) = &inst.boost {
                        self.cached_slow.boost_reserves = boost.reserves;
                    }
                }
            }
            if let Some(weapons) = &frame.weapons {
                let mut decoys = 0u32;
                let mut noise = 0u32;
                for cm in &weapons.countermeasures {
                    match CountermeasureType::try_from(cm.r#type) {
                        Ok(CountermeasureType::Decoy) => decoys = cm.amount,
                        Ok(CountermeasureType::Noise) => noise = cm.amount,
                        _ => {}
                    }
                }
                self.cached_slow.decoy_count = decoys;
                self.cached_slow.noise_count = noise;
            }
            if let Some(actor) = &frame.actor {
                if let Some(st) = &actor.state {
                    self.cached_slow.locomotion =
                        match ActorLocomotionState::try_from(st.locomotion) {
                            Ok(ActorLocomotionState::OnFoot) => "ON_FOOT",
                            Ok(ActorLocomotionState::Eva) => "EVA",
                            Ok(ActorLocomotionState::Seated) => "SEATED",
                            _ => "UNKNOWN",
                        }
                        .to_string();
                    self.cached_slow.crew_role = match ActorCrewRole::try_from(st.crew_role) {
                        Ok(ActorCrewRole::Pilot) => "PILOT",
                        Ok(ActorCrewRole::Gunner) => "GUNNER",
                        Ok(ActorCrewRole::Crew) => "CREW",
                        _ => "NONE",
                    }
                    .to_string();
                    self.cached_slow.uec_balance = st.uec_balance;
                    self.cached_slow.crime_stat = st.crime_stat;
                    self.cached_slow.player_name = st.player_name.clone();

                    if let Some(loc) = &st.location {
                        self.cached_slow.location = loc
                            .hierarchy
                            .iter()
                            .map(|n| {
                                if !n.display_name.is_empty() {
                                    n.display_name.as_str()
                                } else {
                                    n.id.as_str()
                                }
                            })
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join(" > ");
                        self.cached_slow.jurisdiction = loc
                            .jurisdiction
                            .as_ref()
                            .map(|j| {
                                if !j.display_name.is_empty() {
                                    j.display_name.clone()
                                } else {
                                    j.id.clone()
                                }
                            })
                            .unwrap_or_default();
                        self.cached_slow.armistice_zone = loc.armistice_zone;
                    } else {
                        self.cached_slow.location.clear();
                        self.cached_slow.jurisdiction.clear();
                        self.cached_slow.armistice_zone = false;
                    }
                }
                if let Some(v) = &actor.vitals {
                    if let Some(h) = &v.health {
                        self.cached_slow.actor_health = h.current;
                    }
                    if let Some(o) = &v.oxygen {
                        self.cached_slow.actor_oxygen = o.current;
                    }
                }
            }

            let mut extra = HashMap::new();
            if !self.cached_slow.jurisdiction.is_empty() {
                extra.insert(
                    "jurisdiction".to_string(),
                    self.cached_slow.jurisdiction.clone(),
                );
            }
            if self.cached_slow.armistice_zone {
                extra.insert("armistice_zone".to_string(), "true".to_string());
            }
            if !self.cached_slow.player_name.is_empty() {
                extra.insert(
                    "player_name".to_string(),
                    self.cached_slow.player_name.clone(),
                );
            }
            if !self.cached_slow.contract_title.is_empty() {
                extra.insert(
                    "contract_title".to_string(),
                    self.cached_slow.contract_title.clone(),
                );
            }
            if !self.cached_slow.contract_objective.is_empty() {
                extra.insert(
                    "contract_objective".to_string(),
                    self.cached_slow.contract_objective.clone(),
                );
            }
            if !qt_state_str.is_empty() {
                extra.insert("qt_state".to_string(), qt_state_str);
            }
            if !qt_destination.is_empty() {
                extra.insert("qt_destination".to_string(), qt_destination.clone());
            }
            if !qt_eta_str.is_empty() {
                extra.insert("qt_eta_s".to_string(), qt_eta_str);
            }

            let status = StatusUpdate {
                callsign: self.callsign.clone(),
                ship_name: self.cached_slow.ship_name.clone(),
                ship_class: self.cached_slow.ship_class.clone(),
                master_mode: master_mode.clone(),
                qdrv_spooled,
                locomotion: self.cached_slow.locomotion.clone(),
                crew_role: self.cached_slow.crew_role.clone(),
                crime_stat: self.cached_slow.crime_stat,
                location: self.cached_slow.location.clone(),
                uec_balance: self.cached_slow.uec_balance,
                actor_health: Some(ActorHealthState {
                    health: self.cached_slow.actor_health,
                    oxygen: self.cached_slow.actor_oxygen,
                    head: InjurySeverity::None as i32,
                    torso: InjurySeverity::None as i32,
                    left_arm: InjurySeverity::None as i32,
                    right_arm: InjurySeverity::None as i32,
                    left_leg: InjurySeverity::None as i32,
                    right_leg: InjurySeverity::None as i32,
                }),
                ship_health: Some(ShipHealthState {
                    hull,
                    armor: 0.0,
                    shield_level,
                    shield_faces,
                }),
                annunciators,
                ammo: Some(AmmoState {
                    overall: AmmoLevel::Unspecified as i32,
                    guns: AmmoLevel::Unspecified as i32,
                    missiles: AmmoLevel::Unspecified as i32,
                    torpedoes: AmmoLevel::Unspecified as i32,
                    bombs: AmmoLevel::Unspecified as i32,
                    decoy_count: self.cached_slow.decoy_count,
                    noise_count: self.cached_slow.noise_count,
                }),
                fuel: Some(FuelState {
                    hydrogen: self.cached_slow.hydrogen_fuel,
                    quantum: self.cached_slow.quantum_fuel,
                    boost_reserves: self.cached_slow.boost_reserves,
                }),
                extra,
            };

            let status_pkt = ClientPacket {
                timestamp_ms: ts,
                payload: Some(client_packet::Payload::Status(status)),
            };
            let _ = self.relay_tx.try_send(status_pkt);
        }

        // 7. Downsample position telemetry & HUD repaint to 5 Hz (200ms)
        if now.duration_since(self.last_fast_send) < FAST_INTERVAL {
            return;
        }
        self.last_fast_send = now;

        let view = TelemetryView {
            ship_name: self.cached_slow.ship_name.clone(),
            ship_class: self.cached_slow.ship_class.clone(),
            master_mode,
            speed,
            altitude,
            heading,
            health: hull,
            shield_level,
            hydrogen_fuel: self.cached_slow.hydrogen_fuel,
            quantum_fuel: self.cached_slow.quantum_fuel,
            is_landed,
            qdrv_spooled,
            crew_role: self.cached_slow.crew_role.clone(),
            crime_stat: self.cached_slow.crime_stat,
            location: self.cached_slow.location.clone(),
            contract_title: self.cached_slow.contract_title.clone(),
            qt_destination,
        };

        {
            let mut guard = self.hud_state.lock().unwrap();
            guard.telemetry = view;
        }
        if let Some(ctx) = &self.egui_ctx {
            ctx.request_repaint();
        }

        let heading_rad = heading.to_radians();
        let position = PositionUpdate {
            callsign: self.callsign.clone(),
            coords: Some(Vec3 {
                x: 0.0,
                y: 0.0,
                z: 0.0,
            }),
            reference_frame: self.cached_slow.location.clone(),
            aim_direction: Some(Direction3 {
                x: heading_rad.sin(),
                y: heading_rad.cos(),
                z: 0.0,
                heading_deg: heading,
                pitch_deg: 0.0,
                roll_deg: 0.0,
            }),
            altitude,
            radar_altitude,
            speed,
            is_landed,
        };

        let pos_pkt = ClientPacket {
            timestamp_ms: ts,
            payload: Some(client_packet::Payload::Position(position)),
        };
        let _ = self.relay_tx.try_send(pos_pkt);
    }
}

fn map_annunciator(raw: i32) -> AnnunciatorLevel {
    match AnnunciatorState::try_from(raw) {
        Ok(AnnunciatorState::Nominal) => AnnunciatorLevel::Nominal,
        Ok(AnnunciatorState::Off) => AnnunciatorLevel::Off,
        Ok(AnnunciatorState::MinorFlashing) => AnnunciatorLevel::MinorFlashing,
        Ok(AnnunciatorState::MinorOn) => AnnunciatorLevel::MinorOn,
        Ok(AnnunciatorState::MajorFlashing) => AnnunciatorLevel::MajorFlashing,
        Ok(AnnunciatorState::MajorOn) => AnnunciatorLevel::MajorOn,
        _ => AnnunciatorLevel::Unspecified,
    }
}

fn is_alert_level(level: AnnunciatorLevel) -> bool {
    matches!(
        level,
        AnnunciatorLevel::MinorOn
            | AnnunciatorLevel::MinorFlashing
            | AnnunciatorLevel::MajorOn
            | AnnunciatorLevel::MajorFlashing
    )
}
