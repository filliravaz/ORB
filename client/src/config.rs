//! Bootstrap layer: first-run defaults + env overrides.
//!
//! Since S2 the SQLite store is the source of truth for persisted client
//! state. This module no longer reads or writes `orb-client.toml`; it only
//! resolves the effective [`ClientConfig`] with precedence **env > DB >
//! defaults**.

use crate::store::db::{Store, SECRET_RELAY_TOKEN, SECRET_SC_PASSPHRASE};
use crate::store::settings::{self, GeneralGroup, HotkeyGroup};

#[derive(Debug, Clone, PartialEq, Eq)]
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

impl HotkeyConfig {
    pub fn from_group(g: &HotkeyGroup) -> Self {
        Self {
            toggle_interact: g.toggle_interact.clone(),
            call_for_help: g.call_for_help.clone(),
            ack_alert: g.ack_alert.clone(),
            toggle_hud: g.toggle_hud.clone(),
            toggle_settings: g.toggle_settings.clone(),
        }
    }
}

impl Default for HotkeyConfig {
    fn default() -> Self {
        Self::from_group(&HotkeyGroup::defaults())
    }
}

#[derive(Debug, Clone)]
pub struct ClientConfig {
    /// Local Star Citizen gRPC endpoint (default: 127.0.0.1:2942)
    pub sc_grpc_addr: String,
    /// Remote ORB Relay gRPC-over-TLS endpoint (e.g. https://orb.example.com:8443)
    pub server_grpc_addr: String,
    /// Bearer token for remote relay authentication (encrypted in the store)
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
    /// Star Citizen telemetry passphrase (encrypted in the store)
    pub sc_passphrase: Option<String>,
}

impl Default for ClientConfig {
    fn default() -> Self {
        let g = GeneralGroup::defaults();
        Self {
            sc_grpc_addr: g.sc_grpc_addr,
            server_grpc_addr: g.server_grpc_addr,
            auth_token: String::new(),
            callsign: g.callsign,
            tls_ca_cert_path: g.tls_ca_cert_path,
            tls_domain_name: g.tls_domain_name,
            mock_sc: g.mock_sc,
            hotkeys: HotkeyConfig::default(),
            sc_passphrase: None,
        }
    }
}

impl ClientConfig {
    /// Resolve the effective config: defaults ← DB ← env.
    pub fn bootstrap(store: &Store) -> Self {
        let general = settings::get_general(store).unwrap_or_default();
        let hotkeys = settings::get_hotkeys(store).unwrap_or_default();

        let mut cfg = Self {
            sc_grpc_addr: general.sc_grpc_addr,
            server_grpc_addr: general.server_grpc_addr,
            auth_token: String::new(),
            callsign: general.callsign,
            tls_ca_cert_path: general.tls_ca_cert_path,
            tls_domain_name: general.tls_domain_name,
            mock_sc: general.mock_sc,
            hotkeys: HotkeyConfig::from_group(&hotkeys),
            sc_passphrase: None,
        };

        // Secrets (encrypted in the DB).
        if let Ok(Some(token)) = store.secret_get(SECRET_RELAY_TOKEN) {
            cfg.auth_token = String::from_utf8_lossy(&token).into_owned();
        }
        if let Ok(Some(pass)) = store.secret_get(SECRET_SC_PASSPHRASE) {
            let s = String::from_utf8_lossy(&pass).into_owned();
            if !s.is_empty() {
                cfg.sc_passphrase = Some(s);
            }
        }

        cfg.apply_env();
        cfg
    }

    /// Env overrides win over everything else.
    fn apply_env(&mut self) {
        if let Ok(v) = std::env::var("ORB_SC_ADDR") {
            self.sc_grpc_addr = v;
        }
        if let Ok(v) = std::env::var("ORB_SC_PASSPHRASE") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                self.sc_passphrase = Some(trimmed.to_string());
            }
        }
        if let Ok(v) = std::env::var("ORB_SERVER_ADDR") {
            self.server_grpc_addr = v;
        }
        if let Ok(v) = std::env::var("ORB_TOKEN") {
            self.auth_token = v;
        }
        if let Ok(v) = std::env::var("ORB_CALLSIGN") {
            self.callsign = v;
        }
        if std::env::var("ORB_MOCK_SC").is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            || std::env::args().any(|a| a == "--mock")
        {
            self.mock_sc = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(name: &str) -> Store {
        let mut p = std::env::temp_dir();
        p.push(format!("orb-config-{}-{}.db", name, std::process::id()));
        let _ = std::fs::remove_file(&p);
        Store::open_at(&p).unwrap()
    }

    #[test]
    fn defaults_when_store_empty() {
        let s = temp_store("defaults");
        let cfg = ClientConfig::bootstrap(&s);
        assert_eq!(cfg.sc_grpc_addr, "127.0.0.1:2942");
        assert_eq!(cfg.server_grpc_addr, "https://127.0.0.1:8443");
        assert_eq!(cfg.callsign, "Pilot");
        assert_eq!(cfg.hotkeys.toggle_hud, "F8");
        assert!(cfg.auth_token.is_empty());
    }

    #[test]
    fn db_value_is_used() {
        let s = temp_store("db");
        let g = GeneralGroup {
            callsign: "Ripley".into(),
            ..GeneralGroup::defaults()
        };
        settings::set_general(&s, &g).unwrap();
        s.secret_set(SECRET_RELAY_TOKEN, b"tok-db").unwrap();
        let cfg = ClientConfig::bootstrap(&s);
        assert_eq!(cfg.callsign, "Ripley");
        assert_eq!(cfg.auth_token, "tok-db");
    }

    #[test]
    fn env_override_wins_over_db() {
        let s = temp_store("env");
        let g = GeneralGroup {
            callsign: "Ripley".into(),
            ..GeneralGroup::defaults()
        };
        settings::set_general(&s, &g).unwrap();

        // SAFETY: single-threaded test, env is process-global.
        unsafe { std::env::set_var("ORB_CALLSIGN", "Vega") };
        let cfg = ClientConfig::bootstrap(&s);
        unsafe { std::env::remove_var("ORB_CALLSIGN") };

        assert_eq!(cfg.callsign, "Vega");
        // DB value still intact for the next run.
        assert_eq!(settings::get_general(&s).unwrap().callsign, "Ripley");
    }

    #[test]
    fn env_passphrase_overrides_db() {
        let s = temp_store("pass");
        s.secret_set(SECRET_SC_PASSPHRASE, b"from-db").unwrap();

        unsafe { std::env::set_var("ORB_SC_PASSPHRASE", "from-env") };
        let cfg = ClientConfig::bootstrap(&s);
        unsafe { std::env::remove_var("ORB_SC_PASSPHRASE") };

        assert_eq!(cfg.sc_passphrase.as_deref(), Some("from-env"));
    }
}