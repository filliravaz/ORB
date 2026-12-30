//! Custom `orb://` URI protocol handler for one-click relay setup
//! (`orb://connect?server=<url>&token=<token>`).
//!
//! On Windows, `register_protocol_handler()` writes per-user registry keys under
//! `HKCU\Software\Classes\orb` (no administrator privileges required) so clicking
//! an `orb://` link in the browser launches `orb-client.exe "%1"`.

use serde::{Deserialize, Serialize};

use crate::state::now_ms;
use crate::store::db::{SECRET_PENDING_RELAY_TOKEN, SECRET_RELAY_TOKEN, Store};
use crate::store::settings;

const GROUP_PENDING_URI: &str = "pending_uri_connect";
/// Pending `orb://` confirmation entries expire after 15 minutes.
const PENDING_URI_TTL_MS: u64 = 15 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectLink {
    pub server: String,
    pub token: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingConnect {
    pub server: String,
    pub token_masked: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Serialize, Deserialize)]
struct PendingUriMeta {
    server: String,
    created_at_ms: u64,
}

/// Mask a relay token for safe display in the confirmation card.
pub fn mask_token(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= 10 {
        return "••••••••".to_string();
    }
    let prefix: String = chars.iter().take(9).collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}…{suffix}")
}

/// Extract the first `orb://...` argument from CLI args, if any.
pub fn find_uri_arg(args: impl IntoIterator<Item = String>) -> Option<String> {
    args.into_iter().skip(1).find(|a| {
        a.as_bytes()
            .get(..6)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"orb://"))
    })
}

/// Parse and validate an `orb://connect?server=...&token=...` URI.
pub fn parse_connect_uri(raw: &str) -> Result<ConnectLink, String> {
    let trimmed = raw.trim();
    let rest = if trimmed
        .as_bytes()
        .get(..6)
        .is_some_and(|b| b.eq_ignore_ascii_case(b"orb://"))
    {
        &trimmed[6..]
    } else {
        return Err("URI must start with orb://".to_string());
    };

    let (action, query) = rest
        .split_once('?')
        .ok_or_else(|| "Missing query parameters in orb:// URI".to_string())?;

    let action = action.trim_end_matches('/');
    if !action.eq_ignore_ascii_case("connect") {
        return Err(format!("Unsupported orb:// action '{action}'"));
    }

    let mut server: Option<String> = None;
    let mut token: Option<String> = None;

    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let Some((k, v)) = pair.split_once('=') else {
            continue;
        };
        let val = percent_decode(v)?;
        match k.to_ascii_lowercase().as_str() {
            "server" | "relay" => server = Some(val),
            "token" => token = Some(val),
            _ => {}
        }
    }

    let server = server
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing 'server' parameter".to_string())?;
    let token = token
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .ok_or_else(|| "Missing 'token' parameter".to_string())?;

    validate_server_url(&server)?;
    validate_token(&token)?;

    Ok(ConnectLink { server, token })
}

fn validate_server_url(server: &str) -> Result<(), String> {
    if server.len() > 512 || server.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid server URL".into());
    }
    let lower = server.to_ascii_lowercase();
    let allowed = lower.starts_with("https://")
        || lower.starts_with("wss://")
        || lower.starts_with("http://localhost")
        || lower.starts_with("http://127.0.0.1")
        || lower.starts_with("ws://localhost")
        || lower.starts_with("ws://127.0.0.1");
    if !allowed {
        return Err("Server URL must use https:// or wss://".into());
    }
    Ok(())
}

fn validate_token(token: &str) -> Result<(), String> {
    if token.len() > 512 || token.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid relay token".into());
    }
    Ok(())
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Truncated percent-encoding".into());
            }
            let hi = hex_val(bytes[i + 1]).ok_or_else(|| "Invalid percent-encoding".to_string())?;
            let lo = hex_val(bytes[i + 2]).ok_or_else(|| "Invalid percent-encoding".to_string())?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "URI parameter is not valid UTF-8".to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Stage a validated [`ConnectLink`] as a pending confirmation entry in SQLite.
/// Does NOT modify the active relay address or token; any previous pending link
/// is replaced.
pub fn stage_pending_connect(store: &Store, link: &ConnectLink) -> Result<(), String> {
    store
        .secret_set(SECRET_PENDING_RELAY_TOKEN, link.token.as_bytes())
        .map_err(|e| format!("Failed to store pending relay token: {e}"))?;
    let meta = PendingUriMeta {
        server: link.server.clone(),
        created_at_ms: now_ms(),
    };
    let json = serde_json::to_string(&meta)
        .map_err(|e| format!("Failed to serialize pending URI: {e}"))?;
    store
        .settings_set(GROUP_PENDING_URI, &json)
        .map_err(|e| format!("Failed to store pending URI: {e}"))?;
    Ok(())
}

/// Load the currently pending `orb://` confirmation entry, if present and not expired.
pub fn load_pending_connect(store: &Store) -> Option<PendingConnect> {
    let raw = store.settings_get(GROUP_PENDING_URI).ok()??;
    if raw.is_empty() {
        return None;
    }
    let meta: PendingUriMeta = serde_json::from_str(&raw).ok()?;
    if now_ms().saturating_sub(meta.created_at_ms) > PENDING_URI_TTL_MS {
        clear_pending_connect(store);
        return None;
    }
    let token_bytes = store.secret_get(SECRET_PENDING_RELAY_TOKEN).ok()??;
    let token = String::from_utf8(token_bytes).ok()?;
    if token.is_empty() {
        clear_pending_connect(store);
        return None;
    }
    Some(PendingConnect {
        server: meta.server,
        token_masked: mask_token(&token),
        created_at_ms: meta.created_at_ms,
    })
}

/// Persist a validated [`ConnectLink`] as the active relay address and token.
pub fn apply_connect_uri(store: &Store, link: &ConnectLink) -> Result<(), String> {
    store
        .secret_set(SECRET_RELAY_TOKEN, link.token.as_bytes())
        .map_err(|e| format!("Failed to store relay token: {e}"))?;
    let mut general = settings::get_general(store).unwrap_or_default();
    general.server_grpc_addr = link.server.clone();
    settings::set_general(store, &general)
        .map_err(|e| format!("Failed to store relay address: {e}"))?;
    Ok(())
}

/// Promote the pending `orb://` entry to the active relay address + token and
/// clear the pending entry.
pub fn approve_pending_connect(store: &Store) -> Result<Option<ConnectLink>, String> {
    let Some(raw) = store
        .settings_get(GROUP_PENDING_URI)
        .map_err(|e| format!("Failed to read pending URI: {e}"))?
    else {
        return Ok(None);
    };
    if raw.is_empty() {
        return Ok(None);
    }
    let meta: PendingUriMeta = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid pending URI metadata: {e}"))?;
    let Some(token_bytes) = store
        .secret_get(SECRET_PENDING_RELAY_TOKEN)
        .map_err(|e| format!("Failed to read pending token: {e}"))?
    else {
        clear_pending_connect(store);
        return Ok(None);
    };
    let token = String::from_utf8(token_bytes)
        .map_err(|_| "Pending token is not valid UTF-8".to_string())?;
    let link = ConnectLink {
        server: meta.server,
        token,
    };
    apply_connect_uri(store, &link)?;
    clear_pending_connect(store);
    Ok(Some(link))
}

/// Discard any pending `orb://` confirmation entry without modifying active settings.
pub fn clear_pending_connect(store: &Store) {
    let _ = store.secret_delete(SECRET_PENDING_RELAY_TOKEN);
    let _ = store.settings_set(GROUP_PENDING_URI, "");
}

/// Register the `orb://` protocol handler under `HKCU\Software\Classes\orb`
/// (per-user, no elevation needed). Safe to call on every startup so moving or
/// updating `orb-client.exe` keeps the command path current.
#[cfg(windows)]
pub fn register_protocol_handler() {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_WRITE, REG_SZ, RegCloseKey, RegCreateKeyExW, RegSetValueExW,
    };

    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let command = format!("\"{}\" \"%1\"", exe.display());

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn set_reg_sz(subkey: &str, name: Option<&str>, value: &str) -> bool {
        let mut hkey: HKEY = std::ptr::null_mut();
        let subkey_w = wide(subkey);
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey_w.as_ptr(),
                0,
                std::ptr::null(),
                0,
                KEY_WRITE,
                std::ptr::null(),
                &mut hkey,
                std::ptr::null_mut(),
            )
        };
        if status != 0 {
            return false;
        }
        let name_w = name.map(wide);
        let val_w = wide(value);
        let ok = unsafe {
            RegSetValueExW(
                hkey,
                name_w.as_ref().map_or(std::ptr::null(), |v| v.as_ptr()),
                0,
                REG_SZ,
                val_w.as_ptr() as *const u8,
                (val_w.len() * 2) as u32,
            ) == 0
        };
        unsafe {
            RegCloseKey(hkey);
        }
        ok
    }

    let ok = set_reg_sz("Software\\Classes\\orb", None, "URL:ORB Protocol")
        && set_reg_sz("Software\\Classes\\orb", Some("URL Protocol"), "")
        && set_reg_sz("Software\\Classes\\orb\\shell\\open\\command", None, &command);
    if !ok {
        tracing::warn!("Failed to register orb:// URI protocol handler in HKCU");
    }
}

#[cfg(not(windows))]
pub fn register_protocol_handler() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_valid_connect_uri() {
        let uri = "orb://connect?server=https%3A%2F%2Forb.example.org%2Fgrpc&token=orb_live_abc123";
        let link = parse_connect_uri(uri).unwrap();
        assert_eq!(link.server, "https://orb.example.org/grpc");
        assert_eq!(link.token, "orb_live_abc123");
    }

    #[test]
    fn parse_accepts_trailing_slash_and_localhost() {
        let uri = "ORB://connect/?server=http%3A%2F%2Flocalhost%3A5001&token=orb_live_dev";
        let link = parse_connect_uri(uri).unwrap();
        assert_eq!(link.server, "http://localhost:5001");
        assert_eq!(link.token, "orb_live_dev");
    }

    #[test]
    fn parse_rejects_unsafe_or_malformed_uris() {
        assert!(parse_connect_uri("https://orb.example.org").is_err());
        assert!(parse_connect_uri("orb://other?server=https://a&token=b").is_err());
        assert!(parse_connect_uri("orb://connect?server=file:///etc/passwd&token=abc").is_err());
        assert!(parse_connect_uri("orb://connect?server=http://evil.com&token=abc").is_err());
        assert!(parse_connect_uri("orb://connect?server=https://orb.example.org").is_err());
        assert!(parse_connect_uri("orb://connect?server=https://orb.example.org&token=").is_err());
        // Non-ASCII strings whose byte length >= 6 with a multi-byte char crossing byte 6 must not panic.
        assert!(parse_connect_uri("aààà").is_err());
        assert_eq!(find_uri_arg(["orb-client".into(), "aààà".into()]), None);
    }

    #[test]
    fn pending_connect_stage_replace_approve_and_cancel() {
        let db_path = std::env::temp_dir().join(format!(
            "orb-uri-link-test-{}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&db_path);
        let store = Store::open_at(&db_path).unwrap();

        // Staging must NOT touch active settings.
        let first = ConnectLink {
            server: "https://first.example.org/grpc".into(),
            token: "orb_live_first_token_1111".into(),
        };
        stage_pending_connect(&store, &first).unwrap();
        assert!(store.secret_get(SECRET_RELAY_TOKEN).unwrap().is_none());
        let p1 = load_pending_connect(&store).unwrap();
        assert_eq!(p1.server, first.server);
        assert_eq!(p1.token_masked, "orb_live_…1111");

        // A newer pending link replaces the previous one.
        let second = ConnectLink {
            server: "https://orb.example.org/grpc".into(),
            token: "orb_live_secret_xyz9".into(),
        };
        stage_pending_connect(&store, &second).unwrap();
        let p2 = load_pending_connect(&store).unwrap();
        assert_eq!(p2.server, second.server);
        assert_eq!(p2.token_masked, "orb_live_…xyz9");

        // Approve promotes pending -> active and clears pending.
        let approved = approve_pending_connect(&store).unwrap().unwrap();
        assert_eq!(approved, second);
        assert!(load_pending_connect(&store).is_none());
        let general = settings::get_general(&store).unwrap();
        assert_eq!(general.server_grpc_addr, "https://orb.example.org/grpc");
        let saved_token = store.secret_get(SECRET_RELAY_TOKEN).unwrap().unwrap();
        assert_eq!(String::from_utf8(saved_token).unwrap(), "orb_live_secret_xyz9");

        // Cancel discards pending without overwriting active settings.
        stage_pending_connect(&store, &first).unwrap();
        clear_pending_connect(&store);
        assert!(load_pending_connect(&store).is_none());
        assert_eq!(
            settings::get_general(&store).unwrap().server_grpc_addr,
            "https://orb.example.org/grpc"
        );

        drop(store);
        let _ = std::fs::remove_file(&db_path);
    }
}
