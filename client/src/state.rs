use std::collections::VecDeque;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;

use crate::proto::orb::relay::v1::{AlertKind, FleetAlert, TelemetryCategory, TelemetryProfile};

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
            Self::Disconnected => crate::i18n::t("status.offline"),
            Self::Connecting => crate::i18n::t("status.connecting"),
            Self::Connected => crate::i18n::t("status.online"),
            Self::Unauthenticated => crate::i18n::t("status.auth"),
            Self::Error(_) => crate::i18n::t("status.err"),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct TelemetryView {
    pub ship_name: String,
    pub master_mode: String,
    pub speed: f32,
    pub altitude: f32,
    pub health: f32,
    pub shield_level: f32,
    pub crime_stat: u32,
    pub location: String,
    pub contract_title: String,
}

#[derive(Debug, Clone)]
pub struct AlertItem {
    pub alert_id: String,
    pub sender: String,
    pub kind: AlertKind,
    pub message: String,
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

/// Server-authored telemetry profile shared between the relay loop (writer) and
/// the throttler / UI (readers). See [`TelemetryProfile`] for the semantics.
pub type SharedTelemetryProfile = Arc<RwLock<TelemetryProfile>>;

impl TelemetryProfile {
    /// Local fallback used before the server pushes its first profile: the
    /// historical 5 Hz position / 1 Hz status cadence, nothing blacklisted and
    /// no server callsign yet.
    pub fn client_default() -> Self {
        Self {
            revision: 0,
            position_hz: 5.0,
            status_hz: 1.0,
            disabled_fields: Vec::new(),
            disabled_categories: Vec::new(),
            callsign: String::new(),
        }
    }

    /// True when the COMMS category is blacklisted (fleet comms are suppressed).
    pub fn is_comms_disabled(&self) -> bool {
        self.disabled_categories
            .contains(&(TelemetryCategory::Comms as i32))
    }
}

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
