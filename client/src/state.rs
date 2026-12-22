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
    #[allow(dead_code)]
    pub surface: AppSurface,
    pub telemetry: TelemetryView,
    pub alerts: VecDeque<AlertItem>,
    pub last_notice: Option<String>,
    pub draft_message: String,
    pub sc_passphrase_draft: String,
    /// S9 consent flow: the pushed TelemetryProfile awaiting a pilot
    /// decision. Single slot — a strictly newer revision replaces it; the
    /// active profile only swaps when the pilot approves.
    pub pending_profile: Option<TelemetryProfile>,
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
            pending_profile: None,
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

/// S9 consent flow: which surface should show the profile-consent prompt.
///
/// - A pending profile while the SC link is up → the in-game [`AppSurface::Overlay`].
/// - A pending profile while the SC link is down (or any other state) → the
///   decorated [`AppSurface::ClientUi`].
/// - Nothing pending → the default surface; callers only act on the result
///   when a prompt is actually pending.
///
/// The two surfaces currently inline this rule as their render conditions;
/// this is the canonical, testable expression of it.
#[allow(dead_code)]
pub fn consent_prompt_surface(pending: Option<&TelemetryProfile>, sc: &LinkStatus) -> AppSurface {
    match pending {
        Some(_) if matches!(sc, LinkStatus::Connected) => AppSurface::Overlay,
        Some(_) => AppSurface::ClientUi,
        None => AppSurface::default(),
    }
}

/// Human-readable diff between the active profile and a pending one, shown
/// in the consent prompt: rates, disabled categories, disabled fields and
/// callsign. Empty when the two profiles are identical.
pub fn profile_diff(old: &TelemetryProfile, new: &TelemetryProfile) -> String {
    let mut parts: Vec<String> = Vec::new();

    if old.position_hz != new.position_hz || old.status_hz != new.status_hz {
        parts.push(crate::i18n::t_fmt(
            "consent.diff_rates",
            &[&rates_label(old), &rates_label(new)],
        ));
    }

    let mut old_cats = old.disabled_categories.clone();
    let mut new_cats = new.disabled_categories.clone();
    old_cats.sort_unstable();
    new_cats.sort_unstable();
    if old_cats != new_cats {
        parts.push(crate::i18n::t_fmt(
            "consent.diff_categories",
            &[&category_list(&new_cats)],
        ));
    }

    let mut old_fields = old.disabled_fields.clone();
    let mut new_fields = new.disabled_fields.clone();
    old_fields.sort();
    new_fields.sort();
    if old_fields != new_fields {
        parts.push(crate::i18n::t_fmt(
            "consent.diff_fields",
            &[&new_fields.join(", ")],
        ));
    }

    if old.callsign != new.callsign {
        parts.push(crate::i18n::t_fmt(
            "consent.diff_callsign",
            &[&old.callsign, &new.callsign],
        ));
    }

    parts.join(" · ")
}

fn rates_label(p: &TelemetryProfile) -> String {
    format!("{} Hz / {} Hz", p.position_hz, p.status_hz)
}

fn category_list(cats: &[i32]) -> String {
    cats.iter()
        .map(|c| {
            TelemetryCategory::try_from(*c)
                .map(|c| format!("{c:?}"))
                .unwrap_or_else(|_| c.to_string())
        })
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(rev: u64) -> TelemetryProfile {
        TelemetryProfile {
            revision: rev,
            position_hz: 5.0,
            status_hz: 1.0,
            disabled_fields: Vec::new(),
            disabled_categories: Vec::new(),
            callsign: String::new(),
        }
    }

    #[test]
    fn consent_prompt_surface_selection() {
        let pending = profile(2);
        // Pending + SC up => the overlay carries the prompt.
        assert_eq!(
            consent_prompt_surface(Some(&pending), &LinkStatus::Connected),
            AppSurface::Overlay
        );
        // Pending + any other SC state => the Client UI carries it.
        assert_eq!(
            consent_prompt_surface(Some(&pending), &LinkStatus::Disconnected),
            AppSurface::ClientUi
        );
        assert_eq!(
            consent_prompt_surface(Some(&pending), &LinkStatus::Connecting),
            AppSurface::ClientUi
        );
        // Nothing pending => default surface (callers only act when pending).
        assert_eq!(
            consent_prompt_surface(None, &LinkStatus::Connected),
            AppSurface::default()
        );
    }

    #[test]
    fn profile_diff_identical_is_empty() {
        let a = profile(1);
        let b = profile(1);
        assert_eq!(profile_diff(&a, &b), "");
    }

    #[test]
    fn profile_diff_reports_rates_categories_fields_callsign() {
        let old = profile(1);
        let mut new = profile(2);
        new.position_hz = 2.0;
        new.status_hz = 0.5;
        new.disabled_categories = vec![TelemetryCategory::Comms as i32];
        new.disabled_fields = vec!["fuel".to_string()];
        new.callsign = "Vega".to_string();

        let d = profile_diff(&old, &new);
        assert!(d.contains("2 Hz / 0.5 Hz"), "rates missing: {d}");
        assert!(d.contains("Comms"), "categories missing: {d}");
        assert!(d.contains("fuel"), "fields missing: {d}");
        assert!(d.contains("Vega"), "callsign missing: {d}");
    }

    #[test]
    fn profile_diff_ignores_category_order() {
        let mut old = profile(1);
        old.disabled_categories = vec![
            TelemetryCategory::Comms as i32,
            TelemetryCategory::Events as i32,
        ];
        let mut new = profile(2);
        new.disabled_categories = vec![
            TelemetryCategory::Events as i32,
            TelemetryCategory::Comms as i32,
        ];
        assert_eq!(profile_diff(&old, &new), "");
    }
}
