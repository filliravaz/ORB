use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use crate::proto::orb::relay::v1::{AlertKind, FleetAlert};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkStatus {
    Disconnected,
    Connecting,
    Connected,
    Unauthenticated,
    Error(String),
}

impl LinkStatus {
    pub fn label(&self) -> &str {
        match self {
            Self::Disconnected => "OFFLINE",
            Self::Connecting => "CONNECTING",
            Self::Connected => "ONLINE",
            Self::Unauthenticated => "AUTH",
            Self::Error(_) => "ERR",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct TelemetryView {
    pub ship_name: String,
    pub ship_class: String,
    pub master_mode: String,
    pub speed: f32,
    pub altitude: f32,
    pub heading: f32,
    pub health: f32,
    pub shield_level: f32,
    pub hydrogen_fuel: f32,
    pub quantum_fuel: f32,
    pub is_landed: bool,
    pub qdrv_spooled: bool,
    pub crew_role: String,
    pub crime_stat: u32,
    pub location: String,
    pub contract_title: String,
    pub qt_destination: String,
}

#[derive(Debug, Clone)]
pub struct AlertItem {
    pub alert_id: String,
    pub sender: String,
    pub kind: AlertKind,
    pub message: String,
    pub ship_name: String,
    pub acked_by: Vec<String>,
    pub received_at: Instant,
}

impl From<FleetAlert> for AlertItem {
    fn from(a: FleetAlert) -> Self {
        Self {
            alert_id: a.alert_id,
            sender: a.sender,
            kind: AlertKind::try_from(a.kind).unwrap_or(AlertKind::Comms),
            message: a.message,
            ship_name: a.ship_name,
            acked_by: a.acked_by,
            received_at: Instant::now(),
        }
    }
}

/// Which UI surface the single window is currently rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AppSurface {
    /// The transparent, click-through in-game HUD overlay.
    #[default]
    Overlay,
    /// The decorated settings / client window.
    ClientUi,
}

pub struct HudState {
    pub sc_status: LinkStatus,
    pub sc_auth_error: Option<String>,
    pub relay_status: LinkStatus,
    pub online_pilots: u32,
    pub interactive: bool,
    pub visible: bool,
    pub surface: AppSurface,
    pub telemetry: TelemetryView,
    pub alerts: VecDeque<AlertItem>,
    pub last_notice: Option<String>,
    pub draft_message: String,
    pub sc_passphrase_draft: String,
}

impl Default for HudState {
    fn default() -> Self {
        Self {
            sc_status: LinkStatus::Disconnected,
            sc_auth_error: None,
            relay_status: LinkStatus::Disconnected,
            online_pilots: 0,
            interactive: false,
            visible: true,
            surface: AppSurface::default(),
            telemetry: TelemetryView::default(),
            alerts: VecDeque::with_capacity(32),
            last_notice: None,
            draft_message: String::new(),
            sc_passphrase_draft: String::new(),
        }
    }
}

pub type SharedHudState = Arc<Mutex<HudState>>;

impl HudState {
    pub fn push_alert(&mut self, alert: AlertItem) {
        if self.alerts.len() >= 25 {
            self.alerts.pop_back();
        }
        self.alerts.push_front(alert);
    }

    pub fn mark_acked(&mut self, alert_id: &str, pilot: &str) {
        if let Some(item) = self.alerts.iter_mut().find(|a| a.alert_id == alert_id)
            && !item.acked_by.iter().any(|p| p == pilot)
        {
            item.acked_by.push(pilot.to_string());
        }
    }

    pub fn latest_unacked_alert_id(&self, self_callsign: &str) -> Option<String> {
        self.alerts
            .iter()
            .find(|a| !a.acked_by.iter().any(|p| p == self_callsign))
            .map(|a| a.alert_id.clone())
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
