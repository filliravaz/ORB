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
    Direction3, DiscreteEvent, DiscreteEventKind, FuelState, PositionUpdate,
    ShipHealthState, StatusUpdate, TelemetryCategory, Vec3, client_packet,
};
use crate::state::{SharedHudState, SharedTelemetryProfile, TelemetryView, now_ms};

const FAST_INTERVAL: Duration = Duration::from_millis(200); // 5 Hz position (HUD fallback cadence)

/// Time between two sends; `None` when the rate is 0, which turns the category off.
fn send_interval(hz: f32) -> Option<Duration> {
    // The floor keeps a tiny rate from overflowing `Duration`.
    (hz > 0.0).then(|| Duration::from_secs_f32(1.0 / hz.max(0.01)))
}

/// The game's 0..1 ratios as the 0..100 the relay protocol uses.
fn percent(ratio: f32) -> f32 {
    ratio * 100.0
}

const SLOW_INTERVAL: Duration = Duration::from_millis(200); // 5 Hz status (unused once profile-driven)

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
    quantum_fuel: Option<f32>,
    boost_reserves: f32,
    uec_balance: i64,
    /// `None` until the game reports vitals: 0 would read as a dying pilot.
    actor_health: Option<f32>,
    actor_oxygen: f32,
    heart_rate: Option<f32>,
    body_temperature: Option<f32>,
    gravity: Option<f32>,
    external_temperature: Option<f32>,
    breathable_atmosphere: Option<bool>,
    crime_stat: u32,
    player_name: String,
    location: String,
    jurisdiction: String,
    armistice_zone: bool,
    contract_title: String,
    contract_objective: String,
    decoy_count: u32,
    noise_count: u32,
    shard_id: String,
    shard_name: String,
    server_fps: Option<f32>,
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
            if !cat_disabled(TelemetryCategory::Events) {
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
                if (had_prev || cs > 0)
                    && !cat_disabled(TelemetryCategory::Events)
                    && !field_off("crime_stat")
                {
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
            if !cat_disabled(TelemetryCategory::Events) && !field_off("contracts") {
                let pkt = ClientPacket {
                    timestamp_ms: ts,
                    payload: Some(client_packet::Payload::Event(DiscreteEvent {
                        kind: DiscreteEventKind::ContractUpdated as i32,
                        detail,
                    })),
                };
                let _ = self.relay_tx.try_send(pkt);
            }
        }

        // 5. Extract vehicle snapshot values shared by HUD & 5Hz/1Hz packets
        let mut hull: Option<f32> = None;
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
            hull = vs.health.map(percent);
            if let Some(shields) = &vs.shields {
                shield_level = shields.level;
                shield_faces = shields.faces.clone();
            }
            if let Some(mm) = &vs.master_mode {
                let mode = VehicleMasterMode::try_from(mm.mode);
                master_mode = match mode {
                    Ok(VehicleMasterMode::Navigation) => "NAV",
                    Ok(VehicleMasterMode::Scm) => "SCM",
                    Ok(VehicleMasterMode::Stealth) => "STL",
                    _ => "---",
                }
                .to_string();
                // mm.spooled means the current master mode is active (including SCM), not QT.
                qdrv_spooled = matches!(mode, Ok(VehicleMasterMode::Navigation)) && mm.spooled;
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

        // 6. Send StatusUpdate at the profile's status_hz (5 Hz by default).
        // A blacklisted STATUS category skips the send entirely and leaves
        // last_slow_send untouched so the next enabled frame still fires.
        if let Some(si) = send_interval(status_hz)
            && now.duration_since(self.last_slow_send) >= si
            && !cat_disabled(TelemetryCategory::Status)
        {
            self.last_slow_send = now;

            if let Some(debug) = frame.game.as_ref().and_then(|g| g.debug.as_ref()) {
                self.cached_slow.shard_id = debug.shard_id.clone().unwrap_or_default();
                self.cached_slow.shard_name = debug.shard_name.clone().unwrap_or_default();
                self.cached_slow.server_fps = debug
                    .server
                    .as_ref()
                    .map(|s| s.fps)
                    .filter(|fps| fps.is_finite() && *fps > 0.0);
            } else if frame.game.is_some() {
                self.cached_slow.shard_id.clear();
                self.cached_slow.shard_name.clear();
                self.cached_slow.server_fps = None;
            }

            if let Some(vs) = frame.vehicle.as_ref().and_then(|v| v.state.as_ref()) {
                self.cached_slow.ship_name = vs.name.clone();
                self.cached_slow.ship_class = vs.class_name.clone();
                if let Some(inst) = vs.flight.as_ref().and_then(|f| f.instruments.as_ref()) {
                    self.cached_slow.hydrogen_fuel = inst.hydrogen_fuel;
                    self.cached_slow.quantum_fuel = inst.quantum_fuel;
                    if let Some(boost) = &inst.boost {
                        self.cached_slow.boost_reserves = boost.reserves;
                    }
                }
            } else {
                self.cached_slow.ship_name.clear();
                self.cached_slow.ship_class.clear();
                self.cached_slow.hydrogen_fuel = 0.0;
                self.cached_slow.quantum_fuel = None;
                self.cached_slow.boost_reserves = 0.0;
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
            } else if frame.vehicle.is_none() {
                self.cached_slow.decoy_count = 0;
                self.cached_slow.noise_count = 0;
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
                    if let Some(h) = v.health.as_ref().filter(|h| h.max > 0.0) {
                        self.cached_slow.actor_health = Some(percent(h.current / h.max));
                    }
                    if let Some(o) = v.oxygen.as_ref().filter(|o| o.max > 0.0) {
                        self.cached_slow.actor_oxygen = percent(o.current / o.max);
                    }
                    self.cached_slow.heart_rate = (v.heart_rate > 0.0).then_some(v.heart_rate);
                    self.cached_slow.body_temperature = v
                        .body_temperature
                        .as_ref()
                        .map(|t| t.current)
                        .filter(|t| t.is_finite() && *t > 0.0);
                    self.cached_slow.gravity = v.gravity.is_finite().then_some(v.gravity);
                }
                if let Some(env) = &actor.environment {
                    self.cached_slow.external_temperature =
                        env.external_temperature.is_finite().then_some(env.external_temperature);
                    self.cached_slow.breathable_atmosphere = Some(env.breathable_atmosphere);
                }
            }

            let mut extra = HashMap::new();
            if let Some(hr) = self.cached_slow.heart_rate {
                extra.insert("heart_rate".to_string(), format!("{hr:.0} bpm"));
            }
            if let Some(bt) = self.cached_slow.body_temperature {
                extra.insert("body_temperature".to_string(), format!("{bt:.1} °C"));
            }
            if let Some(g) = self.cached_slow.gravity {
                extra.insert("gravity".to_string(), format!("{g:.2} G"));
            }
            if let Some(et) = self.cached_slow.external_temperature {
                extra.insert("external_temperature".to_string(), format!("{et:.1} °C"));
            }
            if let Some(b) = self.cached_slow.breathable_atmosphere {
                extra.insert("breathable_atmosphere".to_string(), b.to_string());
            }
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
            if let Some(sfps) = self.cached_slow.server_fps {
                extra.insert("server_fps".to_string(), format!("{sfps:.1}"));
            }

            add_condition_extras(&mut extra, &frame, !field_off("ammo"));

            // Blacklisted CONTRACTS fields are dropped from the extra map.
            if field_off("contracts") {
                extra.remove("contract_title");
                extra.remove("contract_objective");
            }
            if field_off("location") {
                extra.remove("jurisdiction");
                extra.remove("armistice_zone");
                extra.remove("qt_destination");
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
                actor_health: self.cached_slow.actor_health.map(|health| ActorHealthState {
                    health,
                    oxygen: self.cached_slow.actor_oxygen,
                    // The game reports no injuries: unset, as "none" would read as healthy.
                    head: None,
                    torso: None,
                    left_arm: None,
                    right_arm: None,
                    left_leg: None,
                    right_leg: None,
                }),
                // Absent on foot, and when the game has no health for this ship.
                ship_health: hull.map(|hull| ShipHealthState {
                    hull,
                    armor: None, // not reported by the game
                    shield_level: percent(shield_level),
                    shield_faces: shield_faces.into_iter().map(percent).collect(),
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
                        hydrogen: percent(self.cached_slow.hydrogen_fuel),
                        quantum: self.cached_slow.quantum_fuel.map(percent),
                        boost_reserves: percent(self.cached_slow.boost_reserves),
                    })
                },
                shard_id: self.cached_slow.shard_id.clone(),
                shard_name: self.cached_slow.shard_name.clone(),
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
        let pos_interval = send_interval(pos_hz).unwrap_or(FAST_INTERVAL);
        if now.duration_since(self.last_fast_send) < pos_interval {
            return;
        }
        self.last_fast_send = now;

        let has_vehicle = frame.vehicle.as_ref().and_then(|v| v.state.as_ref()).is_some();
        let view = TelemetryView {
            ship_name: if has_vehicle {
                self.cached_slow.ship_name.clone()
            } else {
                String::new()
            },
            master_mode,
            speed,
            altitude,
            health: if has_vehicle {
                hull.unwrap_or(0.0)
            } else {
                self.cached_slow.actor_health.unwrap_or(0.0)
            },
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
            reference_frame: if field_off("location") {
                String::new()
            } else {
                self.cached_slow.location.clone()
            },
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

/// Pilot condition, G-force and weapon readiness, as text for the status `extra` map.
fn add_condition_extras(
    extra: &mut HashMap<String, String>,
    frame: &TelemetryStreamResponse,
    weapons: bool,
) {
    let mut add = |key: &str, value: String| {
        extra.insert(key.to_string(), value);
    };
    if let Some(v) = frame.actor.as_ref().and_then(|a| a.vitals.as_ref()) {
        for (key, gauge) in [("hunger", &v.hunger), ("thirst", &v.thirst)] {
            if let Some(g) = gauge.as_ref().filter(|g| g.max > 0.0 && g.current.is_finite()) {
                add(key, format!("{:.0}%", percent(g.current / g.max)));
            }
        }
        match v.intoxication_level {
            1 => add("intoxication", "Mild".to_string()),
            2 => add("intoxication", "Intoxicated".to_string()),
            3 => add("intoxication", "Overdosed".to_string()),
            _ => {}
        }
    }
    if let Some(g) = frame
        .vehicle
        .as_ref()
        .and_then(|v| v.state.as_ref()?.flight.as_ref()?.instruments.as_ref()?.g_meter.as_ref())
        .filter(|g| g.current.is_finite() && g.max.is_finite())
    {
        add("g_force", format!("{:.1} G (peak {:.1} G)", g.current, g.max));
    }
    if let Some(w) = frame.weapons.as_ref().filter(|w| weapons && !w.weapons.is_empty()) {
        let ready = w.weapons.iter().filter(|w| w.ready_to_fire).count();
        add("weapons_ready", format!("{ready} of {}", w.weapons.len()));
    }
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

    /// Everything the throttler sends for one frame under this profile.
    async fn packets_for(prof: TelemetryProfile, frame: TelemetryStreamResponse) -> Vec<ClientPacket> {
        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(64);
        let mut throttler = TelemetryThrottler::new(profile(prof), hud_state, relay_tx);
        throttler.ingest(frame).await;
        let mut packets = Vec::new();
        while let Ok(pkt) = relay_rx.try_recv() {
            packets.push(pkt);
        }
        packets
    }

    fn status_of(packets: &[ClientPacket]) -> &StatusUpdate {
        packets
            .iter()
            .find_map(|p| match &p.payload {
                Some(client_packet::Payload::Status(s)) => Some(s),
                _ => None,
            })
            .expect("a Status packet")
    }

    #[tokio::test]
    async fn game_ratios_are_sent_as_percent_and_missing_values_are_left_out() {
        let packets = packets_for(TelemetryProfile::client_default(), synth_frame()).await;
        let status = status_of(&packets);
        let ship = status.ship_health.as_ref().unwrap();
        assert_eq!((ship.hull, ship.shield_level), (100.0, 50.0));
        assert_eq!(ship.shield_faces, vec![50.0; 4]);
        let fuel = status.fuel.as_ref().unwrap();
        assert_eq!((fuel.hydrogen, fuel.quantum), (50.0, Some(50.0)));
        assert!(status.actor_health.is_none(), "no vitals must not read as 0 health");

        let mut on_foot = synth_frame();
        on_foot.vehicle = None;
        let packets = packets_for(TelemetryProfile::client_default(), on_foot).await;
        assert!(status_of(&packets).ship_health.is_none(), "no ship must not read as 0 hull");
    }

    #[tokio::test]
    async fn pilot_condition_g_force_and_weapons_are_sent_as_extras() {
        use sc_telemetry_proto::v1::{ActorVitals, Gauge, WeaponState, WeaponsFrame};
        let plain = packets_for(TelemetryProfile::client_default(), synth_frame()).await;
        for key in ["hunger", "thirst", "intoxication", "g_force", "weapons_ready"] {
            assert!(!status_of(&plain).extra.contains_key(key), "{key} without data");
        }

        let mut frame = synth_frame();
        frame.actor.as_mut().unwrap().vitals = Some(ActorVitals {
            hunger: Some(Gauge { current: 40.0, max: 50.0 }),
            thirst: Some(Gauge { current: 0.0, max: 0.0 }),
            intoxication_level: 1,
            ..Default::default()
        });
        let vehicle = frame.vehicle.as_mut().unwrap().state.as_mut().unwrap();
        vehicle.flight.as_mut().unwrap().instruments.as_mut().unwrap().g_meter =
            Some(Gauge { current: 1.24, max: 6.0 });
        frame.weapons = Some(WeaponsFrame {
            weapons: vec![
                WeaponState { ready_to_fire: true, ..Default::default() },
                WeaponState::default(),
            ],
            ..Default::default()
        });
        let packets = packets_for(TelemetryProfile::client_default(), frame.clone()).await;
        let extra = &status_of(&packets).extra;
        assert_eq!(extra["hunger"], "80%");
        assert!(!extra.contains_key("thirst"), "a gauge without a maximum is unknown");
        assert_eq!(extra["intoxication"], "Mild");
        assert_eq!(extra["g_force"], "1.2 G (peak 6.0 G)");
        assert_eq!(extra["weapons_ready"], "1 of 2");

        let mut prof = TelemetryProfile::client_default();
        prof.disabled_fields = vec!["ammo".to_string()];
        let packets = packets_for(prof, frame).await;
        assert!(!status_of(&packets).extra.contains_key("weapons_ready"));
    }

    #[tokio::test]
    async fn disabled_location_and_events_are_not_sent_in_any_packet() {
        use sc_telemetry_proto::v1::{ActorLocation, LocationName};
        let mut frame = synth_frame();
        let actor = frame.actor.as_mut().unwrap().state.as_mut().unwrap();
        actor.crime_stat = 3;
        actor.location = Some(ActorLocation {
            hierarchy: vec![LocationName { display_name: "Secret Base".into(), ..Default::default() }],
            ..Default::default()
        });
        let shared = packets_for(TelemetryProfile::client_default(), frame.clone()).await;
        assert!(format!("{shared:?}").contains("Secret Base"));
        assert!(format!("{shared:?}").contains("CS 3"));

        let mut prof = TelemetryProfile::client_default();
        prof.disabled_fields = vec!["location".into()];
        prof.disabled_categories = vec![TelemetryCategory::Events as i32];
        let private = packets_for(prof, frame).await;
        assert!(!format!("{private:?}").contains("Secret Base"));
        assert!(!private.iter().any(|p| matches!(p.payload, Some(client_packet::Payload::Event(_)))));
    }

    // (d) client_default => both Position and Status appear at ~5 Hz over 2 s.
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
        assert!(status >= 5, "expected ~5 Hz Status packets over 2 s, got {status}");
        assert!(position >= 5, "expected ~5 Hz Position packets over 2 s, got {position}");
    }

    #[tokio::test]
    async fn debug_shard_and_server_fps_forwarded_when_present() {
        use sc_telemetry_proto::v1::{GameDebugInfo, ServerPerformance};

        let mut frame = synth_frame();
        frame.game.as_mut().unwrap().debug = Some(GameDebugInfo {
            fps: 60.0,
            frame_time_ms: 16.6,
            main_thread_ms: 8.0,
            render_thread_ms: 7.0,
            gpu_ms: None,
            vram: None,
            network: None,
            server: Some(ServerPerformance {
                fps: 29.4,
                min_frame_time_ms: 30.0,
                max_frame_time_ms: 42.0,
                hitch_count: 1,
            }),
            universe_time_unix_ms: 0,
            shard_id: Some("pub_euw1b_1001".to_string()),
            shard_name: Some("EU-001".to_string()),
        });

        let packets = packets_for(TelemetryProfile::client_default(), frame).await;
        let status = status_of(&packets);
        assert_eq!(status.shard_id, "pub_euw1b_1001");
        assert_eq!(status.shard_name, "EU-001");
        assert_eq!(status.extra.get("server_fps").map(String::as_str), Some("29.4"));
    }
}
