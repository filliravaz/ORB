//! SQLite-backed store: the source of truth for persisted client state.
//!
//! One DB file holds three tables:
//! - `meta`     — `schema_version`, the random 32-byte `salt`, `migrated_from_toml`
//! - `settings` — non-sensitive settings, serde-JSON per group (`hotkeys`, `general`, `overlay`, `telemetry`)
//! - `secrets`  — encrypted blobs (`relay_token`, `sc_passphrase`)
//!
//! The DB lives at `%APPDATA%\orb\orb.db`, falling back to the executable
//! directory when `%APPDATA%` is unavailable.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{Connection, params};

use crate::store::crypto::{self, KEY_LEN};

pub const SCHEMA_VERSION: i64 = 1;
pub const META_SALT: &str = "salt";
pub const META_SCHEMA_VERSION: &str = "schema_version";
pub const META_MIGRATED_FROM_TOML: &str = "migrated_from_toml";

pub const SECRET_RELAY_TOKEN: &str = "relay_token";
pub const SECRET_PENDING_RELAY_TOKEN: &str = "pending_relay_token";
pub const SECRET_SC_PASSPHRASE: &str = "sc_passphrase";

#[derive(Debug)]
pub enum StoreError {
    Io(std::io::Error),
    Db(rusqlite::Error),
    Crypto(crypto::CryptoError),
    Salt,
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(e) => write!(f, "io error: {e}"),
            Self::Db(e) => write!(f, "sqlite error: {e}"),
            Self::Crypto(e) => write!(f, "crypto error: {e}"),
            Self::Salt => write!(f, "invalid stored salt"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<std::io::Error> for StoreError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}
impl From<rusqlite::Error> for StoreError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Db(e)
    }
}
impl From<crypto::CryptoError> for StoreError {
    fn from(e: crypto::CryptoError) -> Self {
        Self::Crypto(e)
    }
}

/// The client store. Cheap to share: all access goes through a mutex.
type SecretRow = (Vec<u8>, Vec<u8>);

#[derive(Debug)]
pub struct Store {
    conn: Mutex<Connection>,
    key: [u8; KEY_LEN],
}

impl Store {
    /// Open (or create) the store at the default location.
    pub fn open() -> Result<Self, StoreError> {
        Self::open_at(&default_db_path())
    }

    /// Open (or create) the store at an explicit path. Also used by tests.
    pub fn open_at(path: &Path) -> Result<Self, StoreError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let mut store = Self {
            conn: Mutex::new(conn),
            key: [0u8; KEY_LEN],
        };
        store.init()?;
        Ok(store)
    }

    fn init(&mut self) -> Result<(), StoreError> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, ciphertext BLOB NOT NULL, nonce BLOB NOT NULL);",
        )?;

        // Ensure a random salt exists; the key is derived from it once.
        let salt: Vec<u8> = match Self::meta_get_raw(&conn, META_SALT)? {
            Some(hex) => decode_hex(&hex).ok_or(StoreError::Salt)?,
            None => {
                let salt = ring::rand::generate::<[u8; 32]>(&ring::rand::SystemRandom::new())
                    .map_err(|_| StoreError::Salt)?
                    .expose()
                    .to_vec();
                Self::meta_set_raw(&conn, META_SALT, &encode_hex(&salt))?;
                salt
            }
        };

        Self::meta_set_raw(
            &conn,
            META_SCHEMA_VERSION,
            &SCHEMA_VERSION.to_string(),
        )?;

        let ikm = crypto::machine_ikm();
        drop(conn);
        self.key = crypto::derive_key(&salt, &ikm);
        self.reencrypt_secrets_from(&crypto::derive_key(&salt, &crypto::fallback_ikm()))
    }

    /// Clients up to 0.1.0 never found the machine GUID on Windows and used the fallback key.
    /// Moves their secrets to the real key, so nobody has to paste a token again.
    fn reencrypt_secrets_from(&self, old_key: &[u8; KEY_LEN]) -> Result<(), StoreError> {
        for name in [SECRET_RELAY_TOKEN, SECRET_SC_PASSPHRASE] {
            if let Some((ct, nonce)) = self.secret_get_raw(name)?
                && crypto::decrypt(&self.key, &ct, &nonce).is_err()
                && let Ok(plain) = crypto::decrypt(old_key, &ct, &nonce)
            {
                self.secret_set(name, &plain)?;
            }
        }
        Ok(())
    }

    // ---- meta ----

    fn meta_get_raw(conn: &Connection, key: &str) -> Result<Option<String>, StoreError> {
        let mut stmt = conn.prepare("SELECT value FROM meta WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        Ok(rows.next()?.and_then(|r| r.get::<_, Option<String>>(0).ok()).flatten())
    }

    fn meta_set_raw(conn: &Connection, key: &str, value: &str) -> Result<(), StoreError> {
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn meta_get(&self, key: &str) -> Result<Option<String>, StoreError> {
        let conn = self.conn.lock().unwrap();
        Self::meta_get_raw(&conn, key)
    }

    pub fn meta_set(&self, key: &str, value: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().unwrap();
        Self::meta_set_raw(&conn, key, value)
    }

    pub fn migrated_from_toml(&self) -> bool {
        self.meta_get(META_MIGRATED_FROM_TOML)
            .ok()
            .flatten()
            .as_deref()
            == Some("1")
    }

    pub fn set_migrated_from_toml(&self) -> Result<(), StoreError> {
        self.meta_set(META_MIGRATED_FROM_TOML, "1")
    }

    /// True when no settings and no secrets have been persisted yet.
    pub fn is_empty(&self) -> Result<bool, StoreError> {
        let conn = self.conn.lock().unwrap();
        let n_settings: i64 =
            conn.query_row("SELECT COUNT(*) FROM settings", [], |r| r.get(0))?;
        let n_secrets: i64 =
            conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0))?;
        Ok(n_settings == 0 && n_secrets == 0)
    }

    // ---- settings (plaintext) ----

    pub fn settings_get(&self, key: &str) -> Result<Option<String>, StoreError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        Ok(rows
            .next()?
            .and_then(|r| r.get::<_, Option<String>>(0).ok())
            .flatten())
    }

    pub fn settings_set(&self, key: &str, value: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    // ---- secrets (encrypted) ----

    fn secret_get_raw(&self, name: &str) -> Result<Option<SecretRow>, StoreError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT ciphertext, nonce FROM secrets WHERE name = ?1")?;
        let mut rows = stmt.query(params![name])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        Ok(Some((row.get(0)?, row.get(1)?)))
    }

    pub fn secret_get(&self, name: &str) -> Result<Option<Vec<u8>>, StoreError> {
        match self.secret_get_raw(name)? {
            Some((ct, nonce)) => Ok(Some(crypto::decrypt(&self.key, &ct, &nonce)?)),
            None => Ok(None),
        }
    }

    pub fn secret_set(&self, name: &str, plaintext: &[u8]) -> Result<(), StoreError> {
        let (ct, nonce) = crypto::encrypt(&self.key, plaintext)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO secrets (name, ciphertext, nonce) VALUES (?1, ?2, ?3)
             ON CONFLICT(name) DO UPDATE SET ciphertext = excluded.ciphertext, nonce = excluded.nonce",
            params![name, ct, nonce],
        )?;
        Ok(())
    }

    pub fn secret_delete(&self, name: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM secrets WHERE name = ?1", params![name])?;
        Ok(())
    }

    pub fn has_secret(&self, name: &str) -> bool {
        self.secret_get(name)
            .map(|v| v.map(|b| !b.is_empty()).unwrap_or(false))
            .unwrap_or(false)
    }
}

/// Platform-appropriate data directory for `orb.db`, falling back to `exe_dir`.
/// - Windows: `%APPDATA%\orb\orb.db`
/// - Linux/Unix: `$XDG_DATA_HOME/orb/orb.db` or `$HOME/.local/share/orb/orb.db`
pub fn default_db_path() -> PathBuf {
    #[cfg(windows)]
    if let Ok(appdata) = std::env::var("APPDATA") {
        let mut p = PathBuf::from(appdata);
        p.push("orb");
        p.push("orb.db");
        return p;
    }
    #[cfg(not(windows))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
            && !xdg.trim().is_empty()
        {
            let mut p = PathBuf::from(xdg);
            p.push("orb");
            p.push("orb.db");
            return p;
        }
        if let Ok(home) = std::env::var("HOME")
            && !home.trim().is_empty()
        {
            let mut p = PathBuf::from(home);
            p.push(".local");
            p.push("share");
            p.push("orb");
            p.push("orb.db");
            return p;
        }
    }
    exe_dir().join("orb.db")
}

pub fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Last modification time of the default DB file, used to notice settings
/// written by another process (e.g. an `orb://` link or the settings window).
pub fn db_mtime() -> Option<std::time::SystemTime> {
    std::fs::metadata(default_db_path())
        .ok()
        .and_then(|m| m.modified().ok())
}

pub fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

pub fn decode_hex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(s.len() / 2);
    let mut i = 0;
    while i < b.len() {
        let hi = (b[i] as char).to_digit(16)?;
        let lo = (b[i + 1] as char).to_digit(16)?;
        out.push((hi * 16 + lo) as u8);
        i += 2;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(name: &str) -> Store {
        let mut p = std::env::temp_dir();
        p.push(format!("orb-test-{}-{}.db", name, std::process::id()));
        let _ = std::fs::remove_file(&p);
        Store::open_at(&p).unwrap()
    }

    #[test]
    fn creates_db_and_meta() {
        let s = temp_store("meta");
        assert_eq!(s.meta_get(META_SCHEMA_VERSION).unwrap(), Some(SCHEMA_VERSION.to_string()));
        assert!(s.meta_get(META_SALT).unwrap().is_some());
        assert!(!s.migrated_from_toml());
        assert!(s.is_empty().unwrap());
    }

    #[test]
    fn settings_round_trip() {
        let s = temp_store("settings");
        s.settings_set("general", "{\"callsign\":\"Ripley\"}").unwrap();
        assert_eq!(
            s.settings_get("general").unwrap().as_deref(),
            Some("{\"callsign\":\"Ripley\"}")
        );
        s.settings_set("general", "{\"callsign\":\"Vega\"}").unwrap();
        assert_eq!(
            s.settings_get("general").unwrap().as_deref(),
            Some("{\"callsign\":\"Vega\"}")
        );
    }

    #[test]
    fn secrets_round_trip_and_delete() {
        let s = temp_store("secrets");
        s.secret_set(SECRET_RELAY_TOKEN, b"tok-123").unwrap();
        assert_eq!(s.secret_get(SECRET_RELAY_TOKEN).unwrap().unwrap(), b"tok-123");
        assert!(s.has_secret(SECRET_RELAY_TOKEN));
        s.secret_delete(SECRET_RELAY_TOKEN).unwrap();
        assert!(s.secret_get(SECRET_RELAY_TOKEN).unwrap().is_none());
        assert!(!s.has_secret(SECRET_RELAY_TOKEN));
    }

    #[test]
    fn secrets_of_the_fallback_key_are_moved_to_the_machine_key() {
        let mut s = temp_store("rekey");
        let real_key = s.key;
        s.key = [7u8; KEY_LEN];
        s.secret_set(SECRET_RELAY_TOKEN, b"tok-old").unwrap();
        s.key = real_key;
        assert!(s.secret_get(SECRET_RELAY_TOKEN).is_err());

        s.reencrypt_secrets_from(&[7u8; KEY_LEN]).unwrap();
        assert_eq!(s.secret_get(SECRET_RELAY_TOKEN).unwrap().unwrap(), b"tok-old");
    }

    #[test]
    fn hex_round_trip() {
        let bytes: Vec<u8> = (0..=255u8).collect();
        let hex = encode_hex(&bytes);
        assert_eq!(decode_hex(&hex).unwrap(), bytes);
        assert_eq!(decode_hex("abc"), None);
    }
}