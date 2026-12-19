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
    ShipHealthState, StatusUpdate, TelemetryCategory, Vec3, client_packet,
};
use crate::state::{SharedHudState, SharedTelemetryProfile, TelemetryView, now_ms};

const FAST_INTERVAL: Duration = Duration::from_millis(200); // 5 Hz position (HUD fallback cadence)
const SLOW_INTERVAL: Duration = Duration::from_millis(1000); // 1 Hz status (unused once profile-driven)

pub struct TelemetryThrottler {
    profile: SharedTelemetryProfile,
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
        profile: SharedTelemetryProfile,
        hud_state: SharedHudState,
        relay_tx: mpsc::Sender<ClientPacket>,
    ) -> Self {
        let now = Instant::now();
        Self {
            profile,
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

        // Snapshot the active server profile under one short read lock, then
        // work on owned locals so the lock is never held across awaits or sends.
        let (pos_hz, status_hz, disabled_categories, disabled_fields, profile_callsign) = {
            let p = self.profile.read().unwrap();
            (
                p.position_hz,
                p.status_hz,
                p.disabled_categories.clone(),
                p.disabled_fields.clone(),
                p.callsign.clone(),
            )
        };
        let cat_disabled = |cat: TelemetryCategory| disabled_categories.contains(&(cat as i32));
        let field_off = |name: &str| disabled_fields.iter().any(|f| f == name);

        // 1. Immediate discrete events from EventsFrame
        if !cat_disabled(TelemetryCategory::Events)
            && let Some(events_frame) = &frame.events
        {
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
        if let Some(vehicle_state) = frame.vehicle.as_ref().and_then(|v| v.state.as_ref())
            && (vehicle_state.name != self.last_ship_name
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

        // 6. Send StatusUpdate at the profile's status_hz (1 Hz by default).
        // A blacklisted STATUS category skips the send entirely and leaves
        // last_slow_send untouched so the next enabled frame still fires.
        let status_interval =
            (status_hz > 0.0).then(|| Duration::from_secs_f32(1.0 / status_hz));
        if let Some(si) = status_interval
            && now.duration_since(self.last_slow_send) >= si
            && !cat_disabled(TelemetryCategory::Status)
        {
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

            // Blacklisted CONTRACTS fields are dropped from the extra map.
            if field_off("contracts") {
                extra.remove("contract_title");
                extra.remove("contract_objective");
            }

            let status = StatusUpdate {
                callsign: profile_callsign.clone(),
                ship_name: self.cached_slow.ship_name.clone(),
                ship_class: self.cached_slow.ship_class.clone(),
                master_mode: master_mode.clone(),
                qdrv_spooled,
                locomotion: self.cached_slow.locomotion.clone(),
                crew_role: self.cached_slow.crew_role.clone(),
                crime_stat: if field_off("crime_stat") {
                    0
                } else {
                    self.cached_slow.crime_stat
                },
                location: if field_off("location") {
                    String::new()
                } else {
                    self.cached_slow.location.clone()
                },
                uec_balance: if field_off("uec") {
                    0
                } else {
                    self.cached_slow.uec_balance
                },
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
                annunciators: if field_off("annunciators") {
                    None
                } else {
                    annunciators
                },
                ammo: if field_off("ammo") {
                    None
                } else {
                    Some(AmmoState {
                        overall: AmmoLevel::Unspecified as i32,
                        guns: AmmoLevel::Unspecified as i32,
                        missiles: AmmoLevel::Unspecified as i32,
                        torpedoes: AmmoLevel::Unspecified as i32,
                        bombs: AmmoLevel::Unspecified as i32,
                        decoy_count: self.cached_slow.decoy_count,
                        noise_count: self.cached_slow.noise_count,
                    })
                },
                fuel: if field_off("fuel") {
                    None
                } else {
                    Some(FuelState {
                        hydrogen: self.cached_slow.hydrogen_fuel,
                        quantum: self.cached_slow.quantum_fuel,
                        boost_reserves: self.cached_slow.boost_reserves,
                    })
                },
                extra,
            };

            let status_pkt = ClientPacket {
                timestamp_ms: ts,
                payload: Some(client_packet::Payload::Status(status)),
            };
            let _ = self.relay_tx.try_send(status_pkt);
        }

        // 7. Downsample position telemetry & HUD repaint to the profile's
        // position_hz. pos_hz <= 0 disables position sends but keeps the HUD on
        // the fallback cadence; a blacklisted POSITION category likewise skips
        // only the send while the HUD view keeps updating.
        let pos_interval = if pos_hz > 0.0 {
            Duration::from_secs_f32(1.0 / pos_hz)
        } else {
            FAST_INTERVAL
        };
        if now.duration_since(self.last_fast_send) < pos_interval {
            return;
        }
        self.last_fast_send = now;

        let view = TelemetryView {
            ship_name: self.cached_slow.ship_name.clone(),
            master_mode,
            speed,
            altitude,
            health: hull,
            shield_level,
            crime_stat: self.cached_slow.crime_stat,
            location: self.cached_slow.location.clone(),
            contract_title: self.cached_slow.contract_title.clone(),
        };

        {
            let mut guard = self.hud_state.lock().unwrap();
            guard.telemetry = view;
        }
        if let Some(ctx) = &self.egui_ctx {
            ctx.request_repaint();
        }

        if pos_hz <= 0.0 || cat_disabled(TelemetryCategory::Position) {
            return;
        }

        let heading_rad = heading.to_radians();
        let position = PositionUpdate {
            callsign: profile_callsign.clone(),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::orb::relay::v1::TelemetryProfile;
    use crate::state::HudState;
    use sc_telemetry_proto::v1::{
        ActorCrewRole, ActorFrame, ActorLocomotionState, ActorState, FrameHeader, GameFrame,
        GameState, VehicleAnnunciator, VehicleFlight, VehicleFlightInstruments, VehicleFlightState,
        VehicleFrame, VehicleMasterMode, VehicleMasterModeState, VehicleShields, VehicleState,
        VehicleType,
    };
    use std::sync::{Arc, Mutex, RwLock};
    use tokio::sync::mpsc;

    /// A synthetic in-game frame: one ship + one seated pilot, no events.
    fn synth_frame() -> TelemetryStreamResponse {
        TelemetryStreamResponse {
            header: Some(FrameHeader {
                sequence: 0,
                game_time_unix_ms: 0,
            }),
            game: Some(GameFrame {
                state: GameState::InGame as i32,
                menu_open: false,
                game_mode: String::new(),
                debug: None,
            }),
            vehicle: Some(VehicleFrame {
                state: Some(VehicleState {
                    name: "TestShip".to_string(),
                    class_name: "TST".to_string(),
                    manufacturer: String::new(),
                    r#type: VehicleType::Spaceship as i32,
                    lights_enabled: false,
                    health: Some(1.0),
                    shields: Some(VehicleShields {
                        level: 0.5,
                        faces: vec![0.5; 4],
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
                            speed: 100.0,
                            hydrogen_fuel: 0.5,
                            quantum_fuel: Some(0.5),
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
                    uec_balance: 100,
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

    /// Same as [`synth_frame`] but with a full annunciator panel so the Status
    /// payload carries `annunciators: Some(..)`.
    fn synth_frame_annunciators() -> TelemetryStreamResponse {
        let mut frame = synth_frame();
        if let Some(vs) = frame
            .vehicle
            .as_mut()
            .and_then(|v| v.state.as_mut())
        {
            vs.annunciators = Some(VehicleAnnunciator {
                pwr: AnnunciatorState::Nominal as i32,
                wpn: AnnunciatorState::Nominal as i32,
                thr: AnnunciatorState::Nominal as i32,
                shld: AnnunciatorState::Nominal as i32,
                cool: AnnunciatorState::Nominal as i32,
                qdrv: AnnunciatorState::Nominal as i32,
                radr: AnnunciatorState::Nominal as i32,
                prox: AnnunciatorState::Nominal as i32,
                hit: AnnunciatorState::Nominal as i32,
                misl: AnnunciatorState::Nominal as i32,
            });
        }
        frame
    }

    fn profile(profile: TelemetryProfile) -> SharedTelemetryProfile {
        Arc::new(RwLock::new(profile))
    }

    /// Feed synthetic frames into the throttler for `dur`, then drain the relay
    /// channel into a vector.
    async fn run_for(
        throttler: &mut TelemetryThrottler,
        rx: &mut mpsc::Receiver<ClientPacket>,
        dur: Duration,
    ) -> Vec<ClientPacket> {
        let start = Instant::now();
        while start.elapsed() < dur {
            throttler.ingest(synth_frame()).await;
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let mut packets = Vec::new();
        while let Ok(pkt) = rx.try_recv() {
            packets.push(pkt);
        }
        packets
    }

    fn count_positions(packets: &[ClientPacket]) -> usize {
        packets
            .iter()
            .filter(|p| matches!(p.payload, Some(client_packet::Payload::Position(_))))
            .count()
    }

    // (a) position_hz = 1 => at most ~4 Position packets over 3 s.
    #[tokio::test]
    async fn position_hz_one_caps_position_packets() {
        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(512);
        let mut prof = TelemetryProfile::client_default();
        prof.position_hz = 1.0;
        let mut throttler = TelemetryThrottler::new(profile(prof), hud_state, relay_tx);

        let packets = run_for(&mut throttler, &mut relay_rx, Duration::from_secs(3)).await;
        let positions = count_positions(&packets);
        assert!(
            positions <= 4,
            "expected <= 4 Position packets at 1 Hz over 3 s, got {positions}"
        );
    }

    // (b) disabled STATUS => zero Status, at least one Position over 2 s.
    #[tokio::test]
    async fn disabled_status_suppresses_status_only() {
        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(512);
        let mut prof = TelemetryProfile::client_default();
        prof.disabled_categories = vec![TelemetryCategory::Status as i32];
        let mut throttler = TelemetryThrottler::new(profile(prof), hud_state, relay_tx);

        let packets = run_for(&mut throttler, &mut relay_rx, Duration::from_secs(2)).await;
        let status = packets
            .iter()
            .filter(|p| matches!(p.payload, Some(client_packet::Payload::Status(_))))
            .count();
        let position = packets
            .iter()
            .filter(|p| matches!(p.payload, Some(client_packet::Payload::Position(_))))
            .count();
        assert_eq!(status, 0, "STATUS disabled but {status} Status packets sent");
        assert!(position >= 1, "expected at least one Position packet");
    }

    // (c) disabled_fields = ["fuel"] => StatusUpdate.fuel is None, annunciators kept.
    #[tokio::test]
    async fn disabled_fuel_field_drops_fuel_keeps_annunciators() {
        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(512);
        let mut prof = TelemetryProfile::client_default();
        prof.disabled_fields = vec!["fuel".to_string()];
        let mut throttler = TelemetryThrottler::new(profile(prof), hud_state, relay_tx);

        // One frame is enough: the first ingest fires the 1 Hz status immediately.
        throttler.ingest(synth_frame_annunciators()).await;
        let status = {
            let mut found = None;
            while let Ok(pkt) = relay_rx.try_recv() {
                if let Some(client_packet::Payload::Status(s)) = pkt.payload {
                    found = Some(s);
                    break;
                }
            }
            found.expect("expected a Status packet")
        };
        assert!(status.fuel.is_none(), "fuel should be dropped");
        assert!(
            status.annunciators.is_some(),
            "annunciators should be kept"
        );
    }

    // (d) client_default => both Position and Status appear over 2 s.
    #[tokio::test]
    async fn client_default_emits_position_and_status() {
        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(512);
        let mut throttler =
            TelemetryThrottler::new(profile(TelemetryProfile::client_default()), hud_state, relay_tx);

        let packets = run_for(&mut throttler, &mut relay_rx, Duration::from_secs(2)).await;
        let status = packets
            .iter()
            .filter(|p| matches!(p.payload, Some(client_packet::Payload::Status(_))))
            .count();
        let position = packets
            .iter()
            .filter(|p| matches!(p.payload, Some(client_packet::Payload::Position(_))))
            .count();
        assert!(status >= 1, "expected at least one Status packet");
        assert!(position >= 1, "expected at least one Position packet");
    }
}
