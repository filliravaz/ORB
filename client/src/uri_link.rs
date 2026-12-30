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

/// Whether a pending entry created at `created_at_ms` has outlived the TTL.
fn is_pending_expired(created_at_ms: u64) -> bool {
    now_ms().saturating_sub(created_at_ms) > PENDING_URI_TTL_MS
}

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

/// Whether `next` is a pending entry identity that differs from `previous`
/// (a newly staged or replacement link). Clearing a pending entry is not a new
/// prompt, and repeated polls of the same `created_at_ms` must not re-trigger it.
pub fn is_new_pending(previous: Option<u64>, next: Option<u64>) -> bool {
    next.is_some() && next != previous
}

#[derive(Debug, Serialize, Deserialize)]
struct PendingUriMeta {
    server: String,
    created_at_ms: u64,
}

/// Maximum visible prefix length: fits the `orb_live_` token prefix.
const MASK_PREFIX_MAX: usize = 9;
/// Maximum visible suffix length.
const MASK_SUFFIX_MAX: usize = 4;
/// Minimum number of characters that must stay hidden behind the ellipsis.
const MASK_HIDDEN_MIN: usize = 4;
/// Placeholder used for tokens too short to show both ends safely.
const MASK_FULL: &str = "••••••••";

/// Mask a relay token for safe display in the confirmation card.
///
/// Long tokens show up to the first 9 characters (the `orb_live_` prefix) and
/// the last 4 characters around an ellipsis. Shorter tokens shrink the visible
/// prefix so at least four middle characters stay hidden; tokens of 10
/// characters or fewer are fully masked.
pub fn mask_token(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    let len = chars.len();
    if len <= 10 {
        return MASK_FULL.to_string();
    }
    let prefix_len = MASK_PREFIX_MAX.min(len - MASK_SUFFIX_MAX - MASK_HIDDEN_MIN);
    let suffix_start = len - MASK_SUFFIX_MAX;
    let prefix: String = chars[..prefix_len].iter().collect();
    let suffix: String = chars[suffix_start..].iter().collect();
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
    if is_pending_expired(meta.created_at_ms) {
        cancel_pending_connect(store, meta.created_at_ms);
        return None;
    }
    let token_bytes = store.secret_get(SECRET_PENDING_RELAY_TOKEN).ok()??;
    let token = String::from_utf8(token_bytes).ok()?;
    if token.is_empty() {
        cancel_pending_connect(store, meta.created_at_ms);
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
///
/// `expected_created_at_ms` identifies the pending entry shown in the
/// confirmation card. Returns `Ok(None)` without touching active settings when
/// no entry is pending, when a newer entry has replaced the displayed one, or
/// when the entry has expired (an expired matching entry is discarded).
pub fn approve_pending_connect(
    store: &Store,
    expected_created_at_ms: u64,
) -> Result<Option<ConnectLink>, String> {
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
    if meta.created_at_ms != expected_created_at_ms {
        return Ok(None);
    }
    if is_pending_expired(meta.created_at_ms) {
        cancel_pending_connect(store, expected_created_at_ms);
        return Ok(None);
    }
    let Some(token_bytes) = store
        .secret_get(SECRET_PENDING_RELAY_TOKEN)
        .map_err(|e| format!("Failed to read pending token: {e}"))?
    else {
        cancel_pending_connect(store, expected_created_at_ms);
        return Ok(None);
    };
    let token = String::from_utf8(token_bytes)
        .map_err(|_| "Pending token is not valid UTF-8".to_string())?;
    if token.is_empty() {
        cancel_pending_connect(store, expected_created_at_ms);
        return Ok(None);
    }
    let link = ConnectLink {
        server: meta.server,
        token,
    };
    apply_connect_uri(store, &link)?;
    cancel_pending_connect(store, expected_created_at_ms);
    Ok(Some(link))
}

/// Discard the pending `orb://` confirmation entry only if it matches the
/// displayed `created_at_ms`, leaving any newer unseen entry staged. Returns
/// `true` when the matching entry was cleared.
pub fn cancel_pending_connect(store: &Store, expected_created_at_ms: u64) -> bool {
    let Ok(Some(raw)) = store.settings_get(GROUP_PENDING_URI) else {
        return false;
    };
    if raw.is_empty() {
        return false;
    }
    let Ok(meta) = serde_json::from_str::<PendingUriMeta>(&raw) else {
        return false;
    };
    if meta.created_at_ms != expected_created_at_ms {
        return false;
    }
    clear_pending_connect(store);
    true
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
    fn detects_only_new_or_replaced_pending_identities() {
        assert!(!is_new_pending(None, None));
        assert!(is_new_pending(None, Some(100)));
        assert!(!is_new_pending(Some(100), Some(100)));
        assert!(is_new_pending(Some(100), Some(200)));
        assert!(!is_new_pending(Some(100), None));
        // Re-staging after a clear is a new prompt again.
        assert!(is_new_pending(None, Some(100)));
    }

    #[test]
    fn mask_token_fully_masks_short_tokens() {
        for token in [
            "",
            "a",
            "ab",
            "abc",
            "abcd",
            "abcde",
            "abcdef",
            "abcdefgh",
            "abcdefghi",
            "abcdefghij",
        ] {
            let masked = mask_token(token);
            assert_eq!(masked, MASK_FULL, "token {token:?}");
            assert_ne!(masked, token, "token {token:?}");
        }
    }

    #[test]
    fn mask_token_hides_the_middle_around_lengths_11_to_13() {
        let cases = [
            ("abcdefghijk", "abc…hijk", "defg"),
            ("abcdefghijkl", "abcd…ijkl", "efgh"),
            ("abcdefghijklm", "abcde…jklm", "fghi"),
            ("abcdefghijklmn", "abcdef…klmn", "ghij"),
            ("abcdefghijklmno", "abcdefg…lmno", "hijk"),
            ("abcdefghijklmnop", "abcdefgh…mnop", "ijkl"),
            ("abcdefghijklmnopq", "abcdefghi…nopq", "jklm"),
        ];
        for (token, expected, hidden) in cases {
            let masked = mask_token(token);
            assert_eq!(masked, expected);
            assert_ne!(masked, token);
            assert!(!masked.contains(hidden), "{masked} leaked {hidden}");
        }
    }

    #[test]
    fn mask_token_keeps_real_token_prefix_and_suffix() {
        let cases = [
            ("orb_live_secret_xyz9", "orb_live_…xyz9", "secret_"),
            (
                "orb_live_first_token_1111",
                "orb_live_…1111",
                "first_token_",
            ),
        ];
        for (token, expected, hidden) in cases {
            let masked = mask_token(token);
            assert_eq!(masked, expected);
            assert_ne!(masked, token);
            assert!(!masked.contains(hidden), "{masked} leaked {hidden}");
        }
    }

    #[test]
    fn mask_token_never_returns_the_original_token() {
        let alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        for len in 0..=alphabet.chars().count() {
            let token: String = alphabet.chars().take(len).collect();
            let masked = mask_token(&token);
            assert_ne!(masked, token, "length {len}");
            if len <= 10 {
                assert_eq!(masked, MASK_FULL, "length {len}");
            } else {
                let chars: Vec<char> = token.chars().collect();
                let prefix_len = MASK_PREFIX_MAX.min(len - MASK_SUFFIX_MAX - MASK_HIDDEN_MIN);
                let hidden: String = chars[prefix_len..len - MASK_SUFFIX_MAX].iter().collect();
                assert!(hidden.chars().count() >= MASK_HIDDEN_MIN, "length {len}");
                assert!(!masked.contains(&hidden), "length {len} leaked {hidden:?}");
            }
        }
    }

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

    fn temp_store(name: &str) -> (Store, std::path::PathBuf) {
        let db_path = std::env::temp_dir().join(format!(
            "orb-uri-link-test-{name}-{}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&db_path);
        let store = Store::open_at(&db_path).unwrap();
        (store, db_path)
    }

    fn set_pending_created_at_ms(store: &Store, created_at_ms: u64) {
        let raw = store.settings_get(GROUP_PENDING_URI).unwrap().unwrap();
        let mut meta: PendingUriMeta = serde_json::from_str(&raw).unwrap();
        meta.created_at_ms = created_at_ms;
        store
            .settings_set(GROUP_PENDING_URI, &serde_json::to_string(&meta).unwrap())
            .unwrap();
    }

    #[test]
    fn pending_connect_stage_replace_approve_and_cancel() {
        let (store, db_path) = temp_store("lifecycle");
        let base = now_ms();

        // Staging must NOT touch active settings.
        let first = ConnectLink {
            server: "https://first.example.org/grpc".into(),
            token: "orb_live_first_token_1111".into(),
        };
        stage_pending_connect(&store, &first).unwrap();
        set_pending_created_at_ms(&store, base.saturating_sub(5_000));
        assert!(store.secret_get(SECRET_RELAY_TOKEN).unwrap().is_none());
        let p1 = load_pending_connect(&store).unwrap();
        assert_eq!(p1.server, first.server);
        assert_eq!(p1.token_masked, "orb_live_…1111");
        assert_eq!(p1.created_at_ms, base.saturating_sub(5_000));

        // A newer pending link replaces the previous one.
        let second = ConnectLink {
            server: "https://orb.example.org/grpc".into(),
            token: "orb_live_secret_xyz9".into(),
        };
        stage_pending_connect(&store, &second).unwrap();
        set_pending_created_at_ms(&store, base.saturating_sub(1_000));
        let p2 = load_pending_connect(&store).unwrap();
        assert_eq!(p2.server, second.server);
        assert_eq!(p2.token_masked, "orb_live_…xyz9");

        // Approving with the stale identity is rejected and leaves the newer entry intact.
        assert!(
            approve_pending_connect(&store, p1.created_at_ms)
                .unwrap()
                .is_none()
        );
        assert!(store.secret_get(SECRET_RELAY_TOKEN).unwrap().is_none());
        assert_eq!(
            settings::get_general(&store).unwrap().server_grpc_addr,
            "https://127.0.0.1:5001"
        );
        assert_eq!(
            load_pending_connect(&store).unwrap().created_at_ms,
            p2.created_at_ms
        );

        // Approve promotes the matching pending entry -> active and clears pending.
        let approved = approve_pending_connect(&store, p2.created_at_ms)
            .unwrap()
            .unwrap();
        assert_eq!(approved, second);
        assert!(load_pending_connect(&store).is_none());
        let general = settings::get_general(&store).unwrap();
        assert_eq!(general.server_grpc_addr, "https://orb.example.org/grpc");
        let saved_token = store.secret_get(SECRET_RELAY_TOKEN).unwrap().unwrap();
        assert_eq!(String::from_utf8(saved_token).unwrap(), "orb_live_secret_xyz9");

        // Cancel discards matching pending without overwriting active settings.
        stage_pending_connect(&store, &first).unwrap();
        set_pending_created_at_ms(&store, base.saturating_sub(500));
        let p3 = load_pending_connect(&store).unwrap();
        assert!(cancel_pending_connect(&store, p3.created_at_ms));
        assert!(load_pending_connect(&store).is_none());
        assert_eq!(
            settings::get_general(&store).unwrap().server_grpc_addr,
            "https://orb.example.org/grpc"
        );

        drop(store);
        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn approve_rejects_expired_pending() {
        let (store, db_path) = temp_store("expired");
        let link = ConnectLink {
            server: "https://expired.example.org/grpc".into(),
            token: "orb_live_expired_token".into(),
        };
        stage_pending_connect(&store, &link).unwrap();
        let expired_at = now_ms().saturating_sub(PENDING_URI_TTL_MS + 1_000);
        set_pending_created_at_ms(&store, expired_at);

        // The identity matches, but the TTL re-check rejects and clears the entry.
        assert!(
            approve_pending_connect(&store, expired_at)
                .unwrap()
                .is_none()
        );
        assert!(
            store
                .settings_get(GROUP_PENDING_URI)
                .unwrap()
                .unwrap_or_default()
                .is_empty()
        );
        assert!(store.secret_get(SECRET_PENDING_RELAY_TOKEN).unwrap().is_none());
        assert!(store.secret_get(SECRET_RELAY_TOKEN).unwrap().is_none());
        assert_eq!(
            settings::get_general(&store).unwrap().server_grpc_addr,
            "https://127.0.0.1:5001"
        );

        drop(store);
        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn approve_rejects_mismatched_created_at_ms() {
        let (store, db_path) = temp_store("mismatch");
        let link = ConnectLink {
            server: "https://current.example.org/grpc".into(),
            token: "orb_live_current_token".into(),
        };
        stage_pending_connect(&store, &link).unwrap();
        let created_at = now_ms().saturating_sub(1_000);
        set_pending_created_at_ms(&store, created_at);

        let rejected = approve_pending_connect(&store, created_at + 1).unwrap();
        assert!(rejected.is_none());
        // The unseen pending entry is preserved and active settings are untouched.
        let pending = load_pending_connect(&store).unwrap();
        assert_eq!(pending.created_at_ms, created_at);
        assert_eq!(pending.server, link.server);
        assert!(store.secret_get(SECRET_RELAY_TOKEN).unwrap().is_none());
        assert_eq!(
            settings::get_general(&store).unwrap().server_grpc_addr,
            "https://127.0.0.1:5001"
        );

        drop(store);
        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn cancel_only_clears_matching_pending() {
        let (store, db_path) = temp_store("cancel");
        assert!(!cancel_pending_connect(&store, 1));

        let first = ConnectLink {
            server: "https://first.example.org/grpc".into(),
            token: "orb_live_first_token_1111".into(),
        };
        let second = ConnectLink {
            server: "https://second.example.org/grpc".into(),
            token: "orb_live_second_token_2222".into(),
        };
        stage_pending_connect(&store, &first).unwrap();
        let old_at = now_ms().saturating_sub(5_000);
        set_pending_created_at_ms(&store, old_at);
        stage_pending_connect(&store, &second).unwrap();
        let new_at = now_ms().saturating_sub(1_000);
        set_pending_created_at_ms(&store, new_at);
        assert_ne!(old_at, new_at);

        // Cancel scoped to the card the user saw must not discard the newer link.
        assert!(!cancel_pending_connect(&store, old_at));
        let pending = load_pending_connect(&store).unwrap();
        assert_eq!(pending.created_at_ms, new_at);
        assert_eq!(pending.server, second.server);

        // Cancel matching the current pending clears it.
        assert!(cancel_pending_connect(&store, new_at));
        assert!(load_pending_connect(&store).is_none());
        assert!(store.secret_get(SECRET_PENDING_RELAY_TOKEN).unwrap().is_none());

        drop(store);
        let _ = std::fs::remove_file(&db_path);
    }
}
