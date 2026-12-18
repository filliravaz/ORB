use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HotkeyConfig {
    /// Toggle mouse interaction (click-through vs interactive)
    pub toggle_interact: String,
    /// Send a fleet-wide Call For Help / SOS alert
    pub call_for_help: String,
    /// Acknowledge the latest active fleet alert
    pub ack_alert: String,
    /// Show/hide the HUD overlay
    pub toggle_hud: String,
    /// Toggle between the HUD overlay and the settings client UI
    pub toggle_settings: String,
}

impl Default for HotkeyConfig {
    fn default() -> Self {
        Self {
            toggle_interact: "F9".to_string(),
            call_for_help: "F10".to_string(),
            ack_alert: "F11".to_string(),
            toggle_hud: "F8".to_string(),
            toggle_settings: "CTRL+SHIFT+F12".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClientConfig {
    /// Local Star Citizen gRPC endpoint (default: 127.0.0.1:2942)
    pub sc_grpc_addr: String,
    /// Remote ORB Relay gRPC-over-TLS endpoint (e.g. https://orb.example.com:8443)
    pub server_grpc_addr: String,
    /// Bearer token for remote relay authentication
    pub auth_token: String,
    /// Pilot callsign displayed in fleet alerts
    pub callsign: String,
    /// Optional path to a custom TLS CA certificate (.pem)
    pub tls_ca_cert_path: Option<String>,
    /// Optional TLS domain name override
    pub tls_domain_name: Option<String>,
    /// Run with simulated Star Citizen telemetry when the game is not running
    pub mock_sc: bool,
    pub hotkeys: HotkeyConfig,
    /// Star Citizen telemetry passphrase (loaded from ORB_SC_PASSPHRASE or HUD input;
    /// never persisted to orb-client.toml in plaintext).
    #[serde(skip)]
    pub sc_passphrase: Option<String>,
}

impl Default for ClientConfig {
    fn default() -> Self {
        Self {
            sc_grpc_addr: "127.0.0.1:2942".to_string(),
            server_grpc_addr: "https://127.0.0.1:8443".to_string(),
            auth_token: String::new(),
            callsign: "Pilot".to_string(),
            tls_ca_cert_path: None,
            tls_domain_name: None,
            mock_sc: false,
            hotkeys: HotkeyConfig::default(),
            sc_passphrase: None,
        }
    }
}

impl ClientConfig {
    pub fn load_or_create() -> Self {
        let path = Self::config_path();
        let mut cfg = if path.exists() {
            match std::fs::read_to_string(&path) {
                Ok(raw) => toml::from_str(&raw).unwrap_or_default(),
                Err(_) => Self::default(),
            }
        } else {
            let default_cfg = Self::default();
            if let Ok(serialized) = toml::to_string_pretty(&default_cfg) {
                let _ = std::fs::write(&path, serialized);
            }
            default_cfg
        };

        if let Ok(v) = std::env::var("ORB_SC_ADDR") {
            cfg.sc_grpc_addr = v;
        }
        if let Ok(v) = std::env::var("ORB_SC_PASSPHRASE") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                cfg.sc_passphrase = Some(trimmed.to_string());
            }
        }
        if let Ok(v) = std::env::var("ORB_SERVER_ADDR") {
            cfg.server_grpc_addr = v;
        }
        if let Ok(v) = std::env::var("ORB_TOKEN") {
            cfg.auth_token = v;
        }
        if let Ok(v) = std::env::var("ORB_CALLSIGN") {
            cfg.callsign = v;
        }
        if std::env::var("ORB_MOCK_SC").is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            || std::env::args().any(|a| a == "--mock")
        {
            cfg.mock_sc = true;
        }

        cfg
    }

    fn config_path() -> PathBuf {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("orb-client.toml")))
            .filter(|p| p.exists())
            .unwrap_or_else(|| PathBuf::from("orb-client.toml"))
    }
}
