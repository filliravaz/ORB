//! Persistent client state: a single SQLite DB is the source of truth for
//! settings and secrets. `orb-client.toml` is only a bootstrap input (see
//! [`migrate_from_toml`]) and is never read or written again afterwards.

pub mod crypto;
pub mod db;
pub mod settings;

pub use db::{Store, StoreError};

use std::path::PathBuf;

use serde::Deserialize;

use crate::store::db::{SECRET_RELAY_TOKEN, SECRET_SC_PASSPHRASE};
use crate::store::settings::{GeneralGroup, HotkeyGroup, OverlayGroup, TelemetryGroup};

/// Legacy `orb-client.toml` shape, read once during migration.
#[derive(Debug, Deserialize, Default)]
struct LegacyToml {
    sc_grpc_addr: Option<String>,
    server_grpc_addr: Option<String>,
    auth_token: Option<String>,
    sc_passphrase: Option<String>,
    callsign: Option<String>,
    tls_ca_cert_path: Option<String>,
    tls_domain_name: Option<String>,
    mock_sc: Option<bool>,
    hotkeys: Option<LegacyHotkeys>,
}

#[derive(Debug, Deserialize, Default)]
struct LegacyHotkeys {
    toggle_hud: Option<String>,
    toggle_interact: Option<String>,
    call_for_help: Option<String>,
    ack_alert: Option<String>,
    toggle_settings: Option<String>,
}

/// Candidate locations for a legacy `orb-client.toml`.
fn legacy_toml_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            out.push(dir.join("orb-client.toml"));
        }
    }
    out.push(PathBuf::from("orb-client.toml"));
    out
}

/// One-shot migration of a legacy `orb-client.toml` into the DB.
///
/// Runs only when the DB has no settings and no secrets yet. On success the
/// TOML is renamed to `orb-client.toml.migrated` so it stays recoverable but
/// is never read again. Returns `true` when an import happened.
pub fn migrate_from_toml(store: &Store) -> Result<bool, StoreError> {
    migrate_from_candidates(store, &legacy_toml_candidates())
}

/// Core migration logic over an explicit candidate list (testable without
/// touching the process working directory).
fn migrate_from_candidates(store: &Store, candidates: &[PathBuf]) -> Result<bool, StoreError> {
    if store.migrated_from_toml() || !store.is_empty()? {
        return Ok(false);
    }

    let Some(path) = candidates.iter().find(|p| p.exists()) else {
        return Ok(false);
    };

    let raw = std::fs::read_to_string(&path)?;
    let legacy: LegacyToml = toml::from_str(&raw).unwrap_or_default();

    let mut general = GeneralGroup::defaults();
    if let Some(v) = legacy.sc_grpc_addr {
        general.sc_grpc_addr = v;
    }
    if let Some(v) = legacy.server_grpc_addr {
        general.server_grpc_addr = v;
    }
    if let Some(v) = legacy.callsign {
        general.callsign = v;
    }
    if let Some(v) = legacy.tls_ca_cert_path {
        general.tls_ca_cert_path = Some(v);
    }
    if let Some(v) = legacy.tls_domain_name {
        general.tls_domain_name = Some(v);
    }
    if let Some(v) = legacy.mock_sc {
        general.mock_sc = v;
    }
    settings::set_general(store, &general)?;

    let mut hotkeys = HotkeyGroup::defaults();
    if let Some(h) = legacy.hotkeys {
        if let Some(v) = h.toggle_hud {
            hotkeys.toggle_hud = v;
        }
        if let Some(v) = h.toggle_interact {
            hotkeys.toggle_interact = v;
        }
        if let Some(v) = h.call_for_help {
            hotkeys.call_for_help = v;
        }
        if let Some(v) = h.ack_alert {
            hotkeys.ack_alert = v;
        }
        if let Some(v) = h.toggle_settings {
            hotkeys.toggle_settings = v;
        }
    }
    settings::set_hotkeys(store, &hotkeys)?;

    // Seed the remaining groups so the DB is never "empty" again.
    settings::set_overlay(store, &OverlayGroup::defaults())?;
    settings::set_telemetry(store, &TelemetryGroup::defaults())?;

    if let Some(token) = legacy.auth_token.filter(|t| !t.trim().is_empty()) {
        store.secret_set(SECRET_RELAY_TOKEN, token.as_bytes())?;
    }
    if let Some(pass) = legacy.sc_passphrase.filter(|p| !p.trim().is_empty()) {
        store.secret_set(SECRET_SC_PASSPHRASE, pass.as_bytes())?;
    }

    store.set_migrated_from_toml()?;

    let migrated = path.with_extension("toml.migrated");
    let _ = std::fs::rename(&path, &migrated);

    Ok(true)
}

/// Resolve the legacy TOML path used by tests.
#[cfg(test)]
fn legacy_toml_path(dir: &std::path::Path) -> PathBuf {
    dir.join("orb-client.toml")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn temp_store(name: &str) -> Store {
        let mut p = std::env::temp_dir();
        p.push(format!("orb-migrate-{}-{}.db", name, std::process::id()));
        let _ = std::fs::remove_file(&p);
        Store::open_at(&p).unwrap()
    }

    #[test]
    fn migration_is_one_shot() {
        let store = temp_store("once");
        // No candidate TOML exists → nothing to import.
        assert!(!migrate_from_candidates(&store, &[]).unwrap());
        assert!(!store.migrated_from_toml());

        // Simulate an already-migrated DB.
        store.set_migrated_from_toml().unwrap();
        assert!(!migrate_from_candidates(&store, &[]).unwrap());
    }

    #[test]
    fn migration_skipped_when_db_not_empty() {
        let store = temp_store("notempty");
        settings::set_general(&store, &GeneralGroup::defaults()).unwrap();
        assert!(!migrate_from_candidates(&store, &[]).unwrap());
        assert!(!store.migrated_from_toml());
    }

    #[test]
    fn migration_imports_and_renames() {
        let dir = std::env::temp_dir().join(format!("orb-migrate-import-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let toml_path = dir.join("orb-client.toml");
        std::fs::write(
            &toml_path,
            "callsign = \"Ripley\"\nauth_token = \"tok\"\nsc_passphrase = \"pw\"\n",
        )
        .unwrap();

        let store = temp_store("import");
        assert!(migrate_from_candidates(&store, &[toml_path.clone()]).unwrap());

        // Source renamed, never read again.
        assert!(!toml_path.exists());
        assert!(toml_path.with_extension("toml.migrated").exists());

        // Values landed in the DB.
        assert_eq!(settings::get_general(&store).unwrap().callsign, "Ripley");
        assert_eq!(store.secret_get(SECRET_RELAY_TOKEN).unwrap().unwrap(), b"tok");
        assert_eq!(store.secret_get(SECRET_SC_PASSPHRASE).unwrap().unwrap(), b"pw");
        assert!(store.migrated_from_toml());

        // Second run is a no-op even with the file back in place.
        std::fs::write(&toml_path, "callsign = \"Vega\"\n").unwrap();
        assert!(!migrate_from_candidates(&store, &[toml_path]).unwrap());
        assert_eq!(settings::get_general(&store).unwrap().callsign, "Ripley");
    }

    #[test]
    fn legacy_toml_parses() {
        let raw = r#"
sc_grpc_addr = "127.0.0.1:2942"
server_grpc_addr = "https://orb.example.com:8443"
auth_token = "tok"
callsign = "Ripley"
mock_sc = false

[hotkeys]
toggle_interact = "F9"
call_for_help = "F10"
ack_alert = "F11"
toggle_hud = "F8"
toggle_settings = "CTRL+SHIFT+F12"
"#;
        let legacy: LegacyToml = toml::from_str(raw).unwrap();
        assert_eq!(legacy.callsign.as_deref(), Some("Ripley"));
        assert_eq!(legacy.auth_token.as_deref(), Some("tok"));
        assert_eq!(
            legacy.hotkeys.unwrap().toggle_settings.as_deref(),
            Some("CTRL+SHIFT+F12")
        );
    }

    #[test]
    fn legacy_path_helper() {
        assert_eq!(
            legacy_toml_path(Path::new("C:/x")),
            PathBuf::from("C:/x/orb-client.toml")
        );
    }
}