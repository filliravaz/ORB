use std::collections::VecDeque;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use crate::proto::orb::relay::v1::{AlertKind, FleetAlert, TelemetryCategory, TelemetryProfile};

/// How long an alert stays visible on the locked HUD after the pilot acknowledges it.
pub const ACK_HIDE_DELAY: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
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
    #[cfg_attr(windows, allow(dead_code))]
    pub crime_stat: u32,
    pub location: String,
    pub contract_title: String,
}

/// `alert_id` of the pilot's own call for help while it is not sent. The server never saw it.
const LOCAL_HELP_ID: &str = "local-help";

#[derive(Debug, Clone)]
pub struct AlertItem {
    pub alert_id: String,
    pub sender: String,
    pub kind: AlertKind,
    pub message: String,
    pub acked_by: Vec<String>,
    /// When the local pilot acknowledged this alert (used to auto-hide it on the locked HUD).
    pub self_acked_at: Option<Instant>,
    #[cfg_attr(windows, allow(dead_code))]
    pub received_at: Instant,
}

impl AlertItem {
    pub fn is_visible(&self, interactive: bool, now: Instant) -> bool {
        interactive
            || self
                .self_acked_at
                .is_none_or(|t| now.saturating_duration_since(t) < ACK_HIDE_DELAY)
    }

    pub fn ack_badge(&self) -> Option<String> {
        if self.acked_by.is_empty() {
            return None;
        }
        if self.self_acked_at.is_some() {
            Some(format!("✓ {}", self.acked_by.len()))
        } else {
            Some(format!("ACK {}", self.acked_by.len()))
        }
    }
}

impl From<FleetAlert> for AlertItem {
    fn from(a: FleetAlert) -> Self {
        Self {
            alert_id: a.alert_id,
            sender: a.sender,
            kind: AlertKind::try_from(a.kind).unwrap_or(AlertKind::Comms),
            message: a.message,
            acked_by: a.acked_by,
            self_acked_at: None,
            received_at: Instant::now(),
        }
    }
}

pub const CLIENT_VERSION: &str = env!("ORB_VERSION");
pub const CLIENT_RELEASES_URL: &str = "https://github.com/filliravaz/ORB/releases";

pub fn is_version_mismatch(local: &str, remote: &str) -> bool {
    fn norm(s: &str) -> &str {
        let t = s.trim();
        t.strip_prefix(['v', 'V']).unwrap_or(t)
    }
    let (a, b) = (norm(local), norm(remote));
    if a.is_empty() || b.is_empty() || a == "dev" || b == "dev" {
        return false;
    }
    a != b
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShardStatusView {
    pub current_label: String,
    pub current_region: String,
    pub target_label: String,
    pub target_region: String,
    pub on_target: bool,
    pub join_callsigns: Vec<String>,
}

pub struct HudState {
    pub sc_status: LinkStatus,
    pub sc_auth_error: Option<String>,
    pub relay_status: LinkStatus,
    pub server_version: Option<String>,
    pub online_pilots: u32,
    pub shard_status: ShardStatusView,
    pub interactive: bool,
    pub visible: bool,
    pub telemetry: TelemetryView,
    pub alerts: VecDeque<AlertItem>,
    pub last_notice: Option<String>,
    #[cfg_attr(windows, allow(dead_code))]
    pub draft_message: String,
    #[cfg_attr(windows, allow(dead_code))]
    pub sc_passphrase_draft: String,
    /// S9 consent flow: the pushed TelemetryProfile awaiting a pilot
    /// decision. Single slot — a strictly newer revision replaces it; the
    /// active profile only swaps when the pilot approves.
    pub pending_profile: Option<TelemetryProfile>,
    /// The server profile in force, without the pilot's own switches.
    pub server_profile: TelemetryProfile,
    /// Fields and categories the pilot switched off. No server profile can switch them back on.
    pub local_disabled_fields: Vec<String>,
    pub local_disabled_categories: Vec<String>,
    /// Global hotkeys that failed OS registration (e.g. Win32 error 1409 — already in use).
    pub failed_hotkeys: Vec<crate::hotkeys::HotkeyRegFailure>,
    /// True when the server restricts free-text comms to telemetry viewers/admins
    /// and this pilot is not a viewer. Help/SOS and ACK remain enabled.
    pub free_text_restricted: bool,
}

impl Default for HudState {
    fn default() -> Self {
        Self {
            sc_status: LinkStatus::Disconnected,
            sc_auth_error: None,
            relay_status: LinkStatus::Disconnected,
            server_version: None,
            online_pilots: 0,
            shard_status: ShardStatusView::default(),
            interactive: false,
            visible: true,
            telemetry: TelemetryView::default(),
            alerts: VecDeque::with_capacity(32),
            last_notice: None,
            draft_message: String::new(),
            sc_passphrase_draft: String::new(),
            pending_profile: None,
            server_profile: TelemetryProfile::client_default(),
            local_disabled_fields: Vec::new(),
            local_disabled_categories: Vec::new(),
            failed_hotkeys: Vec::new(),
            free_text_restricted: false,
        }
    }
}

pub type SharedHudState = Arc<Mutex<HudState>>;

/// Server-authored telemetry profile shared between the relay loop (writer) and
/// the throttler / UI (readers). See [`TelemetryProfile`] for the semantics.
pub type SharedTelemetryProfile = Arc<RwLock<TelemetryProfile>>;

impl TelemetryProfile {
    /// Local fallback used before the server pushes its first profile:
    /// 5 Hz position and 5 Hz status cadence, nothing blacklisted and
    /// no server callsign yet.
    pub fn client_default() -> Self {
        Self {
            revision: 0,
            position_hz: 5.0,
            status_hz: 5.0,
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

/// Applies the pilot's own switches on top of the server profile.
pub fn set_local_blacklist(
    hud_state: &SharedHudState,
    profile: &SharedTelemetryProfile,
    fields: Vec<String>,
    categories: Vec<String>,
) {
    let effective = {
        let mut g = hud_state.lock().unwrap();
        g.local_disabled_fields = fields;
        g.local_disabled_categories = categories;
        g.effective_profile()
    };
    *profile.write().unwrap() = effective;
}

/// Settles the pending profile. Returns its revision, or `None` when nothing is pending.
pub fn decide_profile(
    hud_state: &SharedHudState,
    profile: &SharedTelemetryProfile,
    approved: bool,
) -> Option<u64> {
    let (revision, effective) = {
        let mut g = hud_state.lock().unwrap();
        let pending = g.pending_profile.take()?;
        let revision = pending.revision;
        if approved {
            g.server_profile = pending;
        }
        (revision, g.effective_profile())
    };
    *profile.write().unwrap() = effective;
    Some(revision)
}

impl HudState {
    /// What may be sent: the server profile minus everything the pilot switched off.
    pub fn effective_profile(&self) -> TelemetryProfile {
        let mut p = self.server_profile.clone();
        for field in &self.local_disabled_fields {
            if !p.disabled_fields.contains(field) {
                p.disabled_fields.push(field.clone());
            }
        }
        for name in &self.local_disabled_categories {
            let category = match name.as_str() {
                "position" => TelemetryCategory::Position,
                "status" => TelemetryCategory::Status,
                "events" => TelemetryCategory::Events,
                "comms" => TelemetryCategory::Comms,
                _ => continue,
            } as i32;
            if !p.disabled_categories.contains(&category) {
                p.disabled_categories.push(category);
            }
        }
        p
    }

    pub fn push_alert(&mut self, alert: AlertItem) {
        if self.alerts.len() >= 25 {
            self.alerts.pop_back();
        }
        self.alerts.push_front(alert);
    }

    /// Shows why the pilot's last call for help is not sent, or clears that entry.
    pub fn set_local_help(&mut self, message: Option<&str>) {
        self.alerts.retain(|a| a.alert_id != LOCAL_HELP_ID);
        if let Some(message) = message {
            self.push_alert(AlertItem {
                alert_id: LOCAL_HELP_ID.to_string(),
                sender: self.server_profile.callsign.clone(),
                kind: AlertKind::Help,
                message: message.to_string(),
                acked_by: Vec::new(),
                self_acked_at: None,
                received_at: Instant::now(),
            });
        }
    }

    pub fn mark_acked(&mut self, alert_id: &str, pilot: &str) {
        let is_self = !self.server_profile.callsign.is_empty()
            && pilot == self.server_profile.callsign;
        if let Some(item) = self.alerts.iter_mut().find(|a| a.alert_id == alert_id) {
            if !item.acked_by.iter().any(|p| p == pilot) {
                item.acked_by.push(pilot.to_string());
            }
            if is_self {
                item.self_acked_at.get_or_insert_with(Instant::now);
            }
        }
    }

    pub fn visible_alerts(&self, interactive: bool, limit: usize) -> Vec<AlertItem> {
        let now = Instant::now();
        self.alerts
            .iter()
            .filter(|a| a.is_visible(interactive, now))
            .take(limit)
            .cloned()
            .collect()
    }

    pub fn latest_unacked_alert_id(&self, self_callsign: &str) -> Option<String> {
        self.alerts
            .iter()
            .find(|a| {
                a.alert_id != LOCAL_HELP_ID && !a.acked_by.iter().any(|p| p == self_callsign)
            })
            .map(|a| a.alert_id.clone())
    }

    pub fn active_own_sos_id(&self, self_callsign: &str) -> Option<String> {
        if self_callsign.is_empty() {
            return None;
        }
        self.alerts
            .iter()
            .find(|a| {
                a.alert_id != LOCAL_HELP_ID
                    && matches!(a.kind, AlertKind::Help | AlertKind::Sos)
                    && a.sender == self_callsign
            })
            .map(|a| a.alert_id.clone())
    }

    pub fn remove_alert(&mut self, alert_id: &str) {
        self.alerts.retain(|a| a.alert_id != alert_id);
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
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
            status_hz: 5.0,
            disabled_fields: Vec::new(),
            disabled_categories: Vec::new(),
            callsign: String::new(),
        }
    }

    #[test]
    fn approving_a_profile_keeps_the_pilots_own_switches() {
        let hud: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let active: SharedTelemetryProfile = Arc::new(RwLock::new(profile(0)));
        set_local_blacklist(&hud, &active, vec!["location".into()], vec!["events".into()]);

        let mut pushed = profile(2);
        pushed.disabled_fields = vec!["fuel".into()];
        hud.lock().unwrap().pending_profile = Some(pushed);
        assert_eq!(decide_profile(&hud, &active, true), Some(2));

        let p = active.read().unwrap().clone();
        assert_eq!(p.revision, 2);
        assert_eq!(p.disabled_fields, ["fuel", "location"]);
        assert_eq!(p.disabled_categories, [TelemetryCategory::Events as i32]);

        // Changing a switch later must not drop what the server asked for either.
        set_local_blacklist(&hud, &active, Vec::new(), Vec::new());
        assert_eq!(active.read().unwrap().disabled_fields, ["fuel"]);
        assert_eq!(decide_profile(&hud, &active, true), None);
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

    #[test]
    fn acked_alerts_auto_hide_when_locked_and_reappear_when_interactive() {
        let mut hud = HudState::default();
        hud.server_profile.callsign = "Vega".into();
        hud.push_alert(AlertItem {
            alert_id: "a1".into(),
            sender: "Boss".into(),
            kind: AlertKind::Comms,
            message: "Hold".into(),
            acked_by: Vec::new(),
            self_acked_at: None,
            received_at: Instant::now(),
        });

        // Ack by another pilot keeps alert visible and shows count without self-check.
        hud.mark_acked("a1", "Nova");
        let item = &hud.alerts[0];
        assert!(item.self_acked_at.is_none());
        assert_eq!(item.ack_badge().as_deref(), Some("ACK 1"));
        assert!(item.is_visible(false, Instant::now() + ACK_HIDE_DELAY * 10));

        // Self-ack marks self_acked_at, shows checkmark + total count, hides after delay when locked.
        hud.mark_acked("a1", "Vega");
        let item = &hud.alerts[0];
        let acked_at = item.self_acked_at.expect("self_acked_at must be set");
        assert_eq!(item.ack_badge().as_deref(), Some("✓ 2"));
        assert!(item.is_visible(false, acked_at + ACK_HIDE_DELAY - Duration::from_secs(1)));
        assert!(!item.is_visible(false, acked_at + ACK_HIDE_DELAY));
        assert!(item.is_visible(true, acked_at + ACK_HIDE_DELAY));
    }
}
