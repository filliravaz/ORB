//! Typed settings groups persisted as JSON in the `settings` table, one row per
//! group (`hotkeys`, `general`, `overlay`, `telemetry`). Fields missing from an
//! older row read as their default.

use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::store::db::Store;
use crate::store::db::StoreError;

pub const GROUP_HOTKEYS: &str = "hotkeys";
pub const GROUP_GENERAL: &str = "general";
pub const GROUP_OVERLAY: &str = "overlay";
pub const GROUP_TELEMETRY: &str = "telemetry";

/// Minimum overlay window width in pixels. Enforced by the viewport's
/// `MinInnerSize`, by the resize grip and by the Client UI label.
pub const OVERLAY_MIN_W: u32 = 320;
/// Minimum overlay window height in pixels (see [`OVERLAY_MIN_W`]).
pub const OVERLAY_MIN_H: u32 = 160;

/// Global hotkey bindings, persisted as the `hotkeys` group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct HotkeyGroup {
    pub toggle_hud: String,
    pub toggle_interact: String,
    pub call_for_help: String,
    pub ack_alert: String,
    pub toggle_settings: String,
}

impl Default for HotkeyGroup {
    fn default() -> Self {
        Self::defaults()
    }
}

impl HotkeyGroup {
    pub fn defaults() -> Self {
        Self {
            toggle_hud: "F8".into(),
            toggle_interact: "F9".into(),
            call_for_help: "F10".into(),
            ack_alert: "F11".into(),
            toggle_settings: "CTRL+SHIFT+F12".into(),
        }
    }
}

/// Non-secret account / connection settings, persisted as the `general` group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct GeneralGroup {
    pub callsign: String,
    pub sc_grpc_addr: String,
    pub server_grpc_addr: String,
    pub tls_ca_cert_path: Option<String>,
    pub tls_domain_name: Option<String>,
    pub mock_sc: bool,
    /// UI language: "en" or "it" (S14 i18n). Legacy rows without it read "en".
    pub lang: String,
}

impl Default for GeneralGroup {
    fn default() -> Self {
        Self::defaults()
    }
}

impl GeneralGroup {
    pub fn defaults() -> Self {
        Self {
            callsign: "Pilot".into(),
            sc_grpc_addr: "127.0.0.1:2942".into(),
            server_grpc_addr: "https://127.0.0.1:5001".into(),
            tls_ca_cert_path: None,
            tls_domain_name: None,
            mock_sc: false,
            lang: "en".into(),
        }
    }
}

/// Minimum persisted overlay panel opacity.
pub const OVERLAY_OPACITY_MIN: f32 = 0.35;

/// Overlay window options, persisted as the `overlay` group.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct OverlayGroup {
    pub resizable: bool,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    /// Height used automatically when the overlay is unlocked (interactive).
    pub interact_h: u32,
    pub debug_line: bool,
    /// Panel background opacity in `0.35..=1.0`.
    pub opacity: f32,
    /// Compact single-strip HUD mode.
    pub compact: bool,
    /// Temporarily show the hidden overlay when an unacked fleet alert arrives.
    pub auto_show_on_alert: bool,
}

impl Default for OverlayGroup {
    fn default() -> Self {
        Self::defaults()
    }
}

impl OverlayGroup {
    pub fn defaults() -> Self {
        Self {
            resizable: true,
            x: 24,
            y: 24,
            w: 392,
            h: 170,
            interact_h: 300,
            debug_line: false,
            opacity: 0.90,
            compact: false,
            auto_show_on_alert: true,
        }
    }
}

/// The pilot's own send blacklist, persisted as the `telemetry` group.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TelemetryGroup {
    pub disabled_fields: Vec<String>,
    pub disabled_categories: Vec<String>,
}

impl Default for TelemetryGroup {
    fn default() -> Self {
        Self::defaults()
    }
}

impl TelemetryGroup {
    pub fn defaults() -> Self {
        Self {
            disabled_fields: Vec::new(),
            disabled_categories: Vec::new(),
        }
    }
}

// ---------------------------------------------------------------------------
// Accessors
// ---------------------------------------------------------------------------

fn load<T: DeserializeOwned + Default>(store: &Store, group: &str) -> Result<T, StoreError> {
    let raw = store.settings_get(group)?;
    Ok(raw.and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default())
}

fn save<T: Serialize>(store: &Store, group: &str, value: &T) -> Result<(), StoreError> {
    let json = serde_json::to_string(value).expect("settings groups are plain data");
    store.settings_set(group, &json)
}

pub fn get_hotkeys(store: &Store) -> Result<HotkeyGroup, StoreError> {
    load(store, GROUP_HOTKEYS)
}
pub fn set_hotkeys(store: &Store, g: &HotkeyGroup) -> Result<(), StoreError> {
    save(store, GROUP_HOTKEYS, g)
}

pub fn get_general(store: &Store) -> Result<GeneralGroup, StoreError> {
    load(store, GROUP_GENERAL)
}
pub fn set_general(store: &Store, g: &GeneralGroup) -> Result<(), StoreError> {
    save(store, GROUP_GENERAL, g)
}

pub fn get_overlay(store: &Store) -> Result<OverlayGroup, StoreError> {
    let mut g: OverlayGroup = load(store, GROUP_OVERLAY)?;
    g.opacity = g.opacity.clamp(OVERLAY_OPACITY_MIN, 1.0);
    g.interact_h = g.interact_h.max(220);
    Ok(g)
}
pub fn set_overlay(store: &Store, g: &OverlayGroup) -> Result<(), StoreError> {
    save(store, GROUP_OVERLAY, g)
}

pub fn get_telemetry(store: &Store) -> Result<TelemetryGroup, StoreError> {
    load(store, GROUP_TELEMETRY)
}
pub fn set_telemetry(store: &Store, g: &TelemetryGroup) -> Result<(), StoreError> {
    save(store, GROUP_TELEMETRY, g)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(name: &str) -> Store {
        let mut p = std::env::temp_dir();
        p.push(format!("orb-settings-{}-{}.db", name, std::process::id()));
        let _ = std::fs::remove_file(&p);
        Store::open_at(&p).unwrap()
    }

    #[test]
    fn hotkeys_round_trip() {
        let s = temp_store("hotkeys");
        let g = HotkeyGroup {
            toggle_hud: "F7".into(),
            toggle_interact: "CTRL+J".into(),
            call_for_help: "F10".into(),
            ack_alert: "F11".into(),
            toggle_settings: "CTRL+SHIFT+F12".into(),
        };
        set_hotkeys(&s, &g).unwrap();
        assert_eq!(get_hotkeys(&s).unwrap(), g);
    }

    #[test]
    fn general_round_trip() {
        let s = temp_store("general");
        let g = GeneralGroup {
            callsign: "Ripley".into(),
            sc_grpc_addr: "127.0.0.1:2942".into(),
            server_grpc_addr: "https://orb.example.com:8443".into(),
            tls_ca_cert_path: Some(r"C:\Users\Niccolò\ca.pem".into()),
            tls_domain_name: None,
            mock_sc: true,
            lang: "en".into(),
        };
        set_general(&s, &g).unwrap();
        assert_eq!(get_general(&s).unwrap(), g);
    }

    #[test]
    fn general_round_trip_lang_it() {
        let s = temp_store("general-lang");
        let g = GeneralGroup {
            lang: "it".into(),
            ..GeneralGroup::defaults()
        };
        set_general(&s, &g).unwrap();
        assert_eq!(get_general(&s).unwrap().lang, "it");
    }

    #[test]
    fn general_legacy_row_without_lang_defaults_to_en() {
        let s = temp_store("general-legacy");
        s.settings_set(GROUP_GENERAL, r#"{"callsign":"Ripley","mock_sc":false}"#)
            .unwrap();
        assert_eq!(get_general(&s).unwrap().lang, "en");
    }

    #[test]
    fn overlay_round_trip() {
        let s = temp_store("overlay");
        let g = OverlayGroup {
            resizable: false,
            x: -10,
            y: 900,
            w: 640,
            h: 480,
            interact_h: 520,
            debug_line: true,
            opacity: 0.75,
            compact: true,
            auto_show_on_alert: false,
        };
        set_overlay(&s, &g).unwrap();
        assert_eq!(get_overlay(&s).unwrap(), g);
    }

    #[test]
    fn telemetry_round_trip() {
        let s = temp_store("telemetry");
        let g = TelemetryGroup {
            disabled_fields: vec!["fuel".into(), "annunciators".into()],
            disabled_categories: vec!["events".into()],
        };
        set_telemetry(&s, &g).unwrap();
        assert_eq!(get_telemetry(&s).unwrap(), g);
    }

    #[test]
    fn telemetry_row_of_an_older_client_still_reads() {
        let s = temp_store("telemetry-legacy");
        s.settings_set(
            GROUP_TELEMETRY,
            r#"{"profile_rev":3,"position_hz":2.0,"status_hz":0.5,"disabled_fields":["fuel"],"disabled_categories":["events"]}"#,
        )
        .unwrap();
        let g = get_telemetry(&s).unwrap();
        assert_eq!(g.disabled_fields, ["fuel"]);
        assert_eq!(g.disabled_categories, ["events"]);
    }

    #[test]
    fn missing_group_falls_back_to_defaults() {
        let s = temp_store("missing");
        assert_eq!(get_hotkeys(&s).unwrap(), HotkeyGroup::defaults());
        assert_eq!(get_general(&s).unwrap(), GeneralGroup::defaults());
        assert_eq!(get_overlay(&s).unwrap(), OverlayGroup::defaults());
        assert_eq!(get_telemetry(&s).unwrap(), TelemetryGroup::defaults());
    }

    #[test]
    fn corrupt_json_falls_back_to_defaults() {
        let s = temp_store("corrupt");
        s.settings_set(GROUP_HOTKEYS, "{not json").unwrap();
        assert_eq!(get_hotkeys(&s).unwrap(), HotkeyGroup::defaults());
    }
}