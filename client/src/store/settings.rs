//! Typed, serde-JSON settings groups persisted in the `settings` table.
//!
//! Each group is one row keyed by its group name (`hotkeys`, `general`,
//! `overlay`, `telemetry`). Values are JSON produced/consumed by the tiny
//! [`Json`] helper below — the crate tree has no `serde_json`, and the sprint
//! forbids adding one, so the encoder/decoder lives here.

use crate::store::db::Store;
use crate::store::db::StoreError;

// ---------------------------------------------------------------------------
// Minimal JSON
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Json::Bool(b) => Some(*b),
            _ => None,
        }
    }
    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Json::Int(i) => Some(*i),
            Json::Float(f) if f.fract() == 0.0 => Some(*f as i64),
            _ => None,
        }
    }
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Json::Float(f) => Some(*f),
            Json::Int(i) => Some(*i as f64),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_arr(&self) -> Option<&[Json]> {
        match self {
            Json::Arr(a) => Some(a),
            _ => None,
        }
    }
    pub fn str_or(&self, key: &str, default: &str) -> String {
        self.get(key).and_then(Json::as_str).unwrap_or(default).to_string()
    }
    pub fn bool_or(&self, key: &str, default: bool) -> bool {
        self.get(key).and_then(Json::as_bool).unwrap_or(default)
    }
    pub fn i64_or(&self, key: &str, default: i64) -> i64 {
        self.get(key).and_then(Json::as_i64).unwrap_or(default)
    }
    pub fn f64_or(&self, key: &str, default: f64) -> f64 {
        self.get(key).and_then(Json::as_f64).unwrap_or(default)
    }
    pub fn str_arr(&self, key: &str) -> Vec<String> {
        self.get(key)
            .and_then(Json::as_arr)
            .map(|a| a.iter().filter_map(Json::as_str).map(str::to_string).collect())
            .unwrap_or_default()
    }

    fn write(&self, out: &mut String) {
        match self {
            Json::Bool(true) => out.push_str("true"),
            Json::Bool(false) => out.push_str("false"),
            Json::Int(i) => out.push_str(&i.to_string()),
            Json::Float(f) => out.push_str(&f.to_string()),
            Json::Str(s) => write_json_str(out, s),
            Json::Arr(items) => {
                out.push('[');
                for (i, it) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    it.write(out);
                }
                out.push(']');
            }
            Json::Obj(entries) => {
                out.push('{');
                for (i, (k, v)) in entries.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write_json_str(out, k);
                    out.push(':');
                    v.write(out);
                }
                out.push('}');
            }
        }
    }
}

impl std::fmt::Display for Json {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut s = String::new();
        self.write(&mut s);
        f.write_str(&s)
    }
}

fn write_json_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Recursive-descent JSON parser.
pub fn json_parse(input: &str) -> Result<Json, String> {
    let mut p = Parser { b: input.as_bytes(), i: 0 };
    p.skip_ws();
    let v = p.value()?;
    p.skip_ws();
    if p.i != p.b.len() {
        return Err(format!("trailing characters at byte {}", p.i));
    }
    Ok(v)
}

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }
    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }
    fn expect(&mut self, c: u8) -> Result<(), String> {
        if self.peek() == Some(c) {
            self.i += 1;
            Ok(())
        } else {
            Err(format!("expected '{}' at byte {}", c as char, self.i))
        }
    }
    fn value(&mut self) -> Result<Json, String> {
        match self.peek() {
            Some(b'{') => self.object(),
            Some(b'[') => self.array(),
            Some(b'"') => Ok(Json::Str(self.string()?)),
            Some(b't') => {
                self.lit("true")?;
                Ok(Json::Bool(true))
            }
            Some(b'f') => {
                self.lit("false")?;
                Ok(Json::Bool(false))
            }
            Some(b'n') => {
                self.lit("null")?;
                Ok(Json::Bool(false))
            }
            Some(c) if c == b'-' || c.is_ascii_digit() => self.number(),
            _ => Err(format!("unexpected byte at {}", self.i)),
        }
    }
    fn lit(&mut self, s: &str) -> Result<(), String> {
        if self.b[self.i..].starts_with(s.as_bytes()) {
            self.i += s.len();
            Ok(())
        } else {
            Err(format!("expected '{s}' at byte {}", self.i))
        }
    }
    fn string(&mut self) -> Result<String, String> {
        self.expect(b'"')?;
        let mut out = String::new();
        loop {
            let c = self.peek().ok_or("unterminated string")?;
            self.i += 1;
            match c {
                b'"' => break,
                b'\\' => {
                    let e = self.peek().ok_or("unterminated escape")?;
                    self.i += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000C}'),
                        b'u' => {
                            if self.i + 4 > self.b.len() {
                                return Err("bad \\u escape".into());
                            }
                            let hex = std::str::from_utf8(&self.b[self.i..self.i + 4])
                                .map_err(|_| "bad \\u escape")?;
                            let cp = u32::from_str_radix(hex, 16).map_err(|_| "bad \\u escape")?;
                            self.i += 4;
                            out.push(char::from_u32(cp).unwrap_or('\u{fffd}'));
                        }
                        _ => return Err("bad escape".into()),
                    }
                }
                c if c < 0x80 => out.push(c as char),
                _ => {
                    // UTF-8 continuation bytes: copy verbatim.
                    out.push(c as char);
                }
            }
        }
        Ok(out)
    }
    fn number(&mut self) -> Result<Json, String> {
        let start = self.i;
        if self.peek() == Some(b'-') {
            self.i += 1;
        }
        while matches!(self.peek(), Some(c) if c.is_ascii_digit()) {
            self.i += 1;
        }
        let mut is_float = false;
        if self.peek() == Some(b'.') {
            is_float = true;
            self.i += 1;
            while matches!(self.peek(), Some(c) if c.is_ascii_digit()) {
                self.i += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            is_float = true;
            self.i += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.i += 1;
            }
            while matches!(self.peek(), Some(c) if c.is_ascii_digit()) {
                self.i += 1;
            }
        }
        let text = std::str::from_utf8(&self.b[start..self.i]).map_err(|_| "bad number")?;
        if is_float {
            text.parse::<f64>().map(Json::Float).map_err(|_| "bad number".into())
        } else {
            text.parse::<i64>().map(Json::Int).map_err(|_| "bad number".into())
        }
    }
    fn array(&mut self) -> Result<Json, String> {
        self.expect(b'[')?;
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.i += 1;
            return Ok(Json::Arr(items));
        }
        loop {
            self.skip_ws();
            items.push(self.value()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b']') => {
                    self.i += 1;
                    break;
                }
                _ => return Err(format!("expected ',' or ']' at {}", self.i)),
            }
        }
        Ok(Json::Arr(items))
    }
    fn object(&mut self) -> Result<Json, String> {
        self.expect(b'{')?;
        let mut entries = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.i += 1;
            return Ok(Json::Obj(entries));
        }
        loop {
            self.skip_ws();
            let k = self.string()?;
            self.skip_ws();
            self.expect(b':')?;
            self.skip_ws();
            let v = self.value()?;
            entries.push((k, v));
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.i += 1,
                Some(b'}') => {
                    self.i += 1;
                    break;
                }
                _ => return Err(format!("expected ',' or '}}' at {}", self.i)),
            }
        }
        Ok(Json::Obj(entries))
    }
}

// ---------------------------------------------------------------------------
// Settings groups
// ---------------------------------------------------------------------------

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
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HotkeyGroup {
    pub toggle_hud: String,
    pub toggle_interact: String,
    pub call_for_help: String,
    pub ack_alert: String,
    pub toggle_settings: String,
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

    fn to_json(&self) -> Json {
        Json::Obj(vec![
            ("toggle_hud".into(), Json::Str(self.toggle_hud.clone())),
            ("toggle_interact".into(), Json::Str(self.toggle_interact.clone())),
            ("call_for_help".into(), Json::Str(self.call_for_help.clone())),
            ("ack_alert".into(), Json::Str(self.ack_alert.clone())),
            ("toggle_settings".into(), Json::Str(self.toggle_settings.clone())),
        ])
    }

    fn from_json(v: &Json) -> Self {
        Self {
            toggle_hud: v.str_or("toggle_hud", "F8"),
            toggle_interact: v.str_or("toggle_interact", "F9"),
            call_for_help: v.str_or("call_for_help", "F10"),
            ack_alert: v.str_or("ack_alert", "F11"),
            toggle_settings: v.str_or("toggle_settings", "CTRL+SHIFT+F12"),
        }
    }
}

/// Non-secret account / connection settings, persisted as the `general` group.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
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

impl GeneralGroup {
    pub fn defaults() -> Self {
        Self {
            callsign: "Pilot".into(),
            sc_grpc_addr: "127.0.0.1:2942".into(),
            server_grpc_addr: "https://127.0.0.1:8443".into(),
            tls_ca_cert_path: None,
            tls_domain_name: None,
            mock_sc: false,
            lang: "en".into(),
        }
    }

    fn to_json(&self) -> Json {
        let mut entries = vec![
            ("callsign".into(), Json::Str(self.callsign.clone())),
            ("sc_grpc_addr".into(), Json::Str(self.sc_grpc_addr.clone())),
            ("server_grpc_addr".into(), Json::Str(self.server_grpc_addr.clone())),
            ("mock_sc".into(), Json::Bool(self.mock_sc)),
            ("lang".into(), Json::Str(self.lang.clone())),
        ];
        if let Some(p) = &self.tls_ca_cert_path {
            entries.push(("tls_ca_cert_path".into(), Json::Str(p.clone())));
        }
        if let Some(d) = &self.tls_domain_name {
            entries.push(("tls_domain_name".into(), Json::Str(d.clone())));
        }
        Json::Obj(entries)
    }

    fn from_json(v: &Json) -> Self {
        Self {
            callsign: v.str_or("callsign", "Pilot"),
            sc_grpc_addr: v.str_or("sc_grpc_addr", "127.0.0.1:2942"),
            server_grpc_addr: v.str_or("server_grpc_addr", "https://127.0.0.1:8443"),
            tls_ca_cert_path: v.get("tls_ca_cert_path").and_then(Json::as_str).map(str::to_string),
            tls_domain_name: v.get("tls_domain_name").and_then(Json::as_str).map(str::to_string),
            mock_sc: v.bool_or("mock_sc", false),
            lang: v.str_or("lang", "en"),
        }
    }
}

/// Minimum persisted overlay panel opacity.
pub const OVERLAY_OPACITY_MIN: f32 = 0.35;

/// Overlay window options, persisted as the `overlay` group.
#[derive(Debug, Clone, PartialEq)]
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
        }
    }

    fn to_json(&self) -> Json {
        Json::Obj(vec![
            ("resizable".into(), Json::Bool(self.resizable)),
            ("x".into(), Json::Int(self.x as i64)),
            ("y".into(), Json::Int(self.y as i64)),
            ("w".into(), Json::Int(self.w as i64)),
            ("h".into(), Json::Int(self.h as i64)),
            ("interact_h".into(), Json::Int(self.interact_h as i64)),
            ("debug_line".into(), Json::Bool(self.debug_line)),
            ("opacity".into(), Json::Float(self.opacity.clamp(OVERLAY_OPACITY_MIN, 1.0) as f64)),
            ("compact".into(), Json::Bool(self.compact)),
        ])
    }

    fn from_json(v: &Json) -> Self {
        Self {
            resizable: v.bool_or("resizable", true),
            x: v.i64_or("x", 24) as i32,
            y: v.i64_or("y", 24) as i32,
            w: v.i64_or("w", 392).max(1) as u32,
            h: v.i64_or("h", 170).max(1) as u32,
            interact_h: v.i64_or("interact_h", 300).max(220) as u32,
            debug_line: v.bool_or("debug_line", false),
            opacity: (v.f64_or("opacity", 0.90) as f32).clamp(OVERLAY_OPACITY_MIN, 1.0),
            compact: v.bool_or("compact", false),
        }
    }
}

/// Telemetry profile mirror + blacklist, persisted as the `telemetry` group.
///
/// `profile_rev` / rates are read-only mirrors of what the server last sent;
/// the blacklist toggles are the only writable part until S8 applies them.
#[derive(Debug, Clone, PartialEq)]
pub struct TelemetryGroup {
    pub profile_rev: u32,
    pub position_hz: f32,
    pub status_hz: f32,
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
            profile_rev: 0,
            position_hz: 5.0,
            status_hz: 1.0,
            disabled_fields: Vec::new(),
            disabled_categories: Vec::new(),
        }
    }

    fn to_json(&self) -> Json {
        Json::Obj(vec![
            ("profile_rev".into(), Json::Int(self.profile_rev as i64)),
            ("position_hz".into(), Json::Float(self.position_hz as f64)),
            ("status_hz".into(), Json::Float(self.status_hz as f64)),
            (
                "disabled_fields".into(),
                Json::Arr(self.disabled_fields.iter().map(|s| Json::Str(s.clone())).collect()),
            ),
            (
                "disabled_categories".into(),
                Json::Arr(
                    self.disabled_categories
                        .iter()
                        .map(|s| Json::Str(s.clone()))
                        .collect(),
                ),
            ),
        ])
    }

    fn from_json(v: &Json) -> Self {
        Self {
            profile_rev: v.i64_or("profile_rev", 0).max(0) as u32,
            position_hz: v.f64_or("position_hz", 5.0) as f32,
            status_hz: v.f64_or("status_hz", 1.0) as f32,
            disabled_fields: v.str_arr("disabled_fields"),
            disabled_categories: v.str_arr("disabled_categories"),
        }
    }
}

// ---------------------------------------------------------------------------
// Accessors
// ---------------------------------------------------------------------------

fn load<T>(store: &Store, group: &str, fallback: T, parse: fn(&Json) -> T) -> Result<T, StoreError> {
    match store.settings_get(group)? {
        Some(raw) => match json_parse(&raw) {
            Ok(v) => Ok(parse(&v)),
            Err(_) => Ok(fallback),
        },
        None => Ok(fallback),
    }
}

pub fn get_hotkeys(store: &Store) -> Result<HotkeyGroup, StoreError> {
    load(store, GROUP_HOTKEYS, HotkeyGroup::defaults(), HotkeyGroup::from_json)
}
pub fn set_hotkeys(store: &Store, g: &HotkeyGroup) -> Result<(), StoreError> {
    store.settings_set(GROUP_HOTKEYS, &g.to_json().to_string())
}

pub fn get_general(store: &Store) -> Result<GeneralGroup, StoreError> {
    load(store, GROUP_GENERAL, GeneralGroup::defaults(), GeneralGroup::from_json)
}
pub fn set_general(store: &Store, g: &GeneralGroup) -> Result<(), StoreError> {
    store.settings_set(GROUP_GENERAL, &g.to_json().to_string())
}

pub fn get_overlay(store: &Store) -> Result<OverlayGroup, StoreError> {
    load(store, GROUP_OVERLAY, OverlayGroup::defaults(), OverlayGroup::from_json)
}
pub fn set_overlay(store: &Store, g: &OverlayGroup) -> Result<(), StoreError> {
    store.settings_set(GROUP_OVERLAY, &g.to_json().to_string())
}

pub fn get_telemetry(store: &Store) -> Result<TelemetryGroup, StoreError> {
    load(store, GROUP_TELEMETRY, TelemetryGroup::defaults(), TelemetryGroup::from_json)
}
pub fn set_telemetry(store: &Store, g: &TelemetryGroup) -> Result<(), StoreError> {
    store.settings_set(GROUP_TELEMETRY, &g.to_json().to_string())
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
    fn json_round_trip() {
        let v = Json::Obj(vec![
            ("s".into(), Json::Str("a\"b\\c\nd".into())),
            ("b".into(), Json::Bool(true)),
            ("i".into(), Json::Int(-7)),
            ("f".into(), Json::Float(1.5)),
            ("a".into(), Json::Arr(vec![Json::Str("x".into())])),
        ]);
        let parsed = json_parse(&v.to_string()).unwrap();
        assert_eq!(parsed, v);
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
            tls_ca_cert_path: Some("ca.pem".into()),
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
        };
        set_overlay(&s, &g).unwrap();
        assert_eq!(get_overlay(&s).unwrap(), g);
    }

    #[test]
    fn telemetry_round_trip() {
        let s = temp_store("telemetry");
        let g = TelemetryGroup {
            profile_rev: 3,
            position_hz: 2.0,
            status_hz: 0.5,
            disabled_fields: vec!["fuel".into(), "annunciators".into()],
            disabled_categories: vec!["events".into()],
        };
        set_telemetry(&s, &g).unwrap();
        assert_eq!(get_telemetry(&s).unwrap(), g);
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