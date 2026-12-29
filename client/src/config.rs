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
    /// Remote ORB Relay gRPC-over-TLS endpoint (e.g. https://orb.example.com/grpc)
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
        Self::resolve(store, |name| std::env::var(name).ok())
    }

    fn resolve(store: &Store, env: impl Fn(&str) -> Option<String>) -> Self {
        let mut cfg = Self::default();
        cfg.load_db(store);
        cfg.apply_env(env);
        cfg
    }

    /// Takes over what the DB holds. A value that cannot be read stays as it was.
    pub fn load_db(&mut self, store: &Store) {
        if let Ok(general) = settings::get_general(store) {
            self.sc_grpc_addr = general.sc_grpc_addr;
            self.server_grpc_addr = general.server_grpc_addr;
            self.callsign = general.callsign;
            self.tls_ca_cert_path = general.tls_ca_cert_path;
            self.tls_domain_name = general.tls_domain_name;
            self.mock_sc = general.mock_sc;
        }
        if let Ok(hotkeys) = settings::get_hotkeys(store) {
            self.hotkeys = HotkeyConfig::from_group(&hotkeys);
        }

        // Secrets (encrypted in the DB).
        let text = |b: Vec<u8>| String::from_utf8_lossy(&b).into_owned();
        if let Ok(token) = store.secret_get(SECRET_RELAY_TOKEN) {
            self.auth_token = token.map(text).unwrap_or_default();
        }
        if let Ok(pass) = store.secret_get(SECRET_SC_PASSPHRASE) {
            self.sc_passphrase = pass.map(text).filter(|p| !p.is_empty());
        }
    }

    /// Applies what was saved between two DB reads. Only a value that changed in the DB counts:
    /// one that merely differs from `self` is hidden by an env override, which must stay.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn apply_saved_changes(&mut self, old: &Self, new: &Self) {
        fn take<T: PartialEq + Clone>(current: &mut T, old: &T, new: &T) {
            if old != new {
                *current = new.clone();
            }
        }
        take(&mut self.server_grpc_addr, &old.server_grpc_addr, &new.server_grpc_addr);
        take(&mut self.sc_grpc_addr, &old.sc_grpc_addr, &new.sc_grpc_addr);
        take(&mut self.mock_sc, &old.mock_sc, &new.mock_sc);
        take(&mut self.hotkeys, &old.hotkeys, &new.hotkeys);
        take(&mut self.auth_token, &old.auth_token, &new.auth_token);
        take(&mut self.sc_passphrase, &old.sc_passphrase, &new.sc_passphrase);
    }

    /// Env overrides win over everything else.
    fn apply_env(&mut self, env: impl Fn(&str) -> Option<String>) {
        if let Some(v) = env("ORB_SC_ADDR") {
            self.sc_grpc_addr = v;
        }
        if let Some(v) = env("ORB_SC_PASSPHRASE") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                self.sc_passphrase = Some(trimmed.to_string());
            }
        }
        if let Some(v) = env("ORB_SERVER_ADDR") {
            self.server_grpc_addr = v;
        }
        if let Some(v) = env("ORB_TOKEN") {
            self.auth_token = v;
        }
        if let Some(v) = env("ORB_CALLSIGN") {
            self.callsign = v;
        }
        if env("ORB_MOCK_SC").is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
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

    /// Stands in for the process environment, which parallel tests share.
    fn env<'a>(vars: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        |name| vars.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string())
    }

    #[test]
    fn defaults_when_store_empty() {
        let s = temp_store("defaults");
        let cfg = ClientConfig::resolve(&s, env(&[]));
        assert_eq!(cfg.sc_grpc_addr, "127.0.0.1:2942");
        assert_eq!(cfg.server_grpc_addr, "https://127.0.0.1:5001");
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
        let cfg = ClientConfig::resolve(&s, env(&[]));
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

        let cfg = ClientConfig::resolve(&s, env(&[("ORB_CALLSIGN", "Vega")]));

        assert_eq!(cfg.callsign, "Vega");
        // DB value still intact for the next run.
        assert_eq!(settings::get_general(&s).unwrap().callsign, "Ripley");
    }

    #[test]
    fn env_passphrase_overrides_db() {
        let s = temp_store("pass");
        s.secret_set(SECRET_SC_PASSPHRASE, b"from-db").unwrap();

        let cfg = ClientConfig::resolve(&s, env(&[("ORB_SC_PASSPHRASE", "from-env")]));

        assert_eq!(cfg.sc_passphrase.as_deref(), Some("from-env"));
    }

    #[test]
    fn env_override_survives_a_reload_until_the_db_value_changes() {
        let s = temp_store("reload");
        s.secret_set(SECRET_RELAY_TOKEN, b"tok-db").unwrap();
        let mut cfg = ClientConfig::resolve(
            &s,
            env(&[("ORB_TOKEN", "tok-env"), ("ORB_SERVER_ADDR", "https://env"), ("ORB_MOCK_SC", "1")]),
        );
        let mut db = ClientConfig::default();
        db.load_db(&s);

        // Dragging the overlay writes to the DB too, but not to these values.
        settings::set_overlay(&s, &settings::OverlayGroup { x: 99, ..Default::default() }).unwrap();
        let old = db.clone();
        db.load_db(&s);
        cfg.apply_saved_changes(&old, &db);
        assert_eq!(cfg.auth_token, "tok-env");
        assert_eq!(cfg.server_grpc_addr, "https://env");
        assert!(cfg.mock_sc);

        // A token pasted in the settings window wins for this session.
        s.secret_set(SECRET_RELAY_TOKEN, b"tok-pasted").unwrap();
        let old = db.clone();
        db.load_db(&s);
        cfg.apply_saved_changes(&old, &db);
        assert_eq!(cfg.auth_token, "tok-pasted");
        assert_eq!(cfg.server_grpc_addr, "https://env");
    }

    #[test]
    fn failed_db_read_keeps_the_token() {
        let p = std::env::temp_dir().join(format!("orb-config-broken-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        let s = Store::open_at(&p).unwrap();
        s.secret_set(SECRET_RELAY_TOKEN, b"tok-db").unwrap();
        let mut db = ClientConfig::default();
        db.load_db(&s);

        rusqlite::Connection::open(&p).unwrap().execute_batch("DROP TABLE secrets").unwrap();
        db.load_db(&s);
        assert_eq!(db.auth_token, "tok-db");
    }
}
