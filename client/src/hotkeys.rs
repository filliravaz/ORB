use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use crate::config::HotkeyConfig;
use crate::state::SharedHudState;

/// Win32 `ERROR_HOTKEY_ALREADY_REGISTERED` (1409).
pub const WIN32_ERR_HOTKEY_ALREADY_REGISTERED: u32 = 1409;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum HotkeyAction {
    ToggleInteract = 1,
    CallForHelp = 2,
    AckAlert = 3,
    ToggleHud = 4,
    ToggleSettings = 5,
}

/// A global hotkey that the OS refused to register (e.g. claimed by another app).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HotkeyRegFailure {
    pub action: HotkeyAction,
    pub key: String,
    pub code: u32,
}

impl HotkeyRegFailure {
    pub fn describe(&self) -> String {
        if self.code == WIN32_ERR_HOTKEY_ALREADY_REGISTERED {
            crate::i18n::t_fmt("hotkey.reg_in_use", &[self.action.label(), &self.key])
        } else {
            crate::i18n::t_fmt(
                "hotkey.reg_failed",
                &[self.action.label(), &self.key, &self.code.to_string()],
            )
        }
    }
}

impl HotkeyAction {
    pub fn label(self) -> &'static str {
        match self {
            Self::ToggleInteract => crate::i18n::t("hotkey.toggle_interact"),
            Self::CallForHelp => crate::i18n::t("hotkey.call_for_help"),
            Self::AckAlert => crate::i18n::t("hotkey.ack_alert"),
            Self::ToggleHud => crate::i18n::t("hotkey.toggle_hud"),
            Self::ToggleSettings => crate::i18n::t("hotkey.settings"),
        }
    }
}

/// Portable hotkey representation, independent of Win32 virtual keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct HotkeySpec {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub key: HotkeyKey,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HotkeyKey {
    /// Function keys F1–F24 (Win32 `VK_F1..=VK_F24`).
    F(u8),
    /// Numpad digits NUMPAD0–NUMPAD9 (Win32 `VK_NUMPAD0..=VK_NUMPAD9`).
    Numpad(u8),
    /// ASCII alphanumeric key `'A'..='Z'` or `'0'..='9'`.
    Char(char),
}

/// Parse `CTRL+SHIFT+F12` / `F13` / `NUMPAD5` / `J` into a [`HotkeySpec`].
///
/// Supports `F1`–`F24`, `NUMPAD0`–`NUMPAD9` (or `NUM0`–`NUM9`), and ASCII
/// alphanumeric keys with optional `CTRL`, `ALT`, `SHIFT` modifiers.
/// Rejects out-of-range function keys (`F0`, `F25`), empty key parts (`CTRL+`),
/// and non-alphanumeric single characters.
pub fn parse_hotkey(spec: &str) -> Option<HotkeySpec> {
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut key_part = "";

    for token in spec.split('+') {
        let token = token.trim();
        if token.is_empty() {
            return None;
        }
        match token.to_ascii_uppercase().as_str() {
            "CTRL" | "CONTROL" => ctrl = true,
            "ALT" => alt = true,
            "SHIFT" => shift = true,
            _ => {
                if !key_part.is_empty() {
                    return None; // two non-modifier tokens
                }
                key_part = token;
            }
        }
    }

    if key_part.is_empty() {
        return None;
    }

    let upper = key_part.to_ascii_uppercase();
    let key = if let Some(rest) = upper.strip_prefix('F').filter(|r| !r.is_empty()) {
        let n: u8 = rest.parse().ok()?;
        if !(1..=24).contains(&n) {
            return None;
        }
        HotkeyKey::F(n)
    } else if let Some(rest) = upper
        .strip_prefix("NUMPAD")
        .or_else(|| upper.strip_prefix("NUM"))
        .filter(|r| !r.is_empty())
    {
        let n: u8 = rest.parse().ok()?;
        if n > 9 {
            return None;
        }
        HotkeyKey::Numpad(n)
    } else if upper.chars().count() == 1 {
        let c = upper.chars().next()?;
        if !c.is_ascii_alphanumeric() {
            return None;
        }
        HotkeyKey::Char(c)
    } else {
        return None;
    };

    Some(HotkeySpec {
        ctrl,
        alt,
        shift,
        key,
    })
}

/// Validate a full binding set: every entry must parse and no two actions may
/// share the same combination. Returns the conflicting action names.
pub fn validate(bindings: &[(HotkeyAction, &str)]) -> Result<(), String> {
    let mut seen: Vec<(HotkeySpec, HotkeyAction)> = Vec::new();

    for (action, spec) in bindings {
        let parsed = parse_hotkey(spec).ok_or_else(|| {
            crate::i18n::t_fmt("hotkey.invalid_binding", &[spec, action.label()])
        })?;
        if let Some((_, other)) = seen.iter().find(|(s, _)| s == &parsed) {
            return Err(crate::i18n::t_fmt(
                "hotkey.conflict",
                &[spec, other.label(), action.label()],
            ));
        }
        seen.push((parsed, *action));
    }

    Ok(())
}

/// Returns `true` if `spec` is an unmodified function key (`F1`..`F12`), which
/// overlaps with Star Citizen's default F-key bindings. Extended keys
/// (`F13`..`F24`) do not overlap with Star Citizen defaults.
pub fn is_bare_f_key(spec: &str) -> bool {
    matches!(
        parse_hotkey(spec),
        Some(HotkeySpec {
            ctrl: false,
            alt: false,
            shift: false,
            key: HotkeyKey::F(1..=12),
        })
    )
}

/// Returns `true` if any binding in `cfg` uses an unmodified F-key (such as
/// the default F8–F11 bindings) that overlaps with Star Citizen's defaults.
pub fn has_sc_f_key_overlap(cfg: &HotkeyConfig) -> bool {
    [
        cfg.toggle_hud.as_str(),
        cfg.toggle_interact.as_str(),
        cfg.call_for_help.as_str(),
        cfg.ack_alert.as_str(),
        cfg.toggle_settings.as_str(),
    ]
    .into_iter()
    .any(is_bare_f_key)
}

/// If `captured` parses and equals another entry's parsed spec, return that
/// entry's action. `skip` is the index of the row being edited.
pub fn find_conflict(captured: &str, bindings: &[(HotkeyAction, &str)], skip: usize) -> Option<HotkeyAction> {
    let parsed = parse_hotkey(captured)?;
    bindings.iter().enumerate()
        .filter(|(i, _)| *i != skip)
        .find_map(|(_, (action, spec))| (parse_hotkey(spec)? == parsed).then_some(*action))
}

/// Messages pushed from the UI into the live hotkey listener.
#[cfg_attr(not(windows), allow(dead_code))]
enum HotkeyMsg {
    Config(HotkeyConfig),
    Mute(bool),
}

/// Handle used by the UI to push new bindings into the live listener.
#[derive(Clone)]
pub struct HotkeyHandle {
    tx: mpsc::UnboundedSender<HotkeyMsg>,
}

impl HotkeyHandle {
    pub fn apply(&self, cfg: HotkeyConfig) {
        let _ = self.tx.send(HotkeyMsg::Config(cfg));
    }

    /// Suspend/resume global hotkey registration. The UI mutes while a binding
    /// row is capturing so the next key press isn't swallowed by an old binding.
    pub fn set_muted(&self, muted: bool) {
        let _ = self.tx.send(HotkeyMsg::Mute(muted));
    }

    /// Inert handle used by Windows `--settings`, which delegates hotkeys to the daemon.
    #[cfg(windows)]
    pub fn noop() -> Self {
        let (tx, _rx) = mpsc::unbounded_channel();
        Self { tx }
    }
}

/// Spawn the Win32 hotkey thread. Returns a handle the UI uses to push new
/// bindings; the thread re-registers all hotkeys on every update and records
/// any OS registration failures into `hud_state.failed_hotkeys`.
pub fn spawn_hotkey_listener(
    cfg: HotkeyConfig,
    tx: mpsc::UnboundedSender<HotkeyAction>,
    hud_state: SharedHudState,
) -> HotkeyHandle {
    let (cfg_tx, cfg_rx) = mpsc::unbounded_channel::<HotkeyMsg>();

    #[cfg(windows)]
    {
        std::thread::Builder::new()
            .name("orb-hotkeys".to_string())
            .spawn(move || run_win32_hotkeys(cfg, tx, cfg_rx, hud_state))
            .expect("failed to spawn hotkey thread");
    }
    #[cfg(not(windows))]
    {
        let _ = (cfg, tx, cfg_rx, hud_state);
    }

    HotkeyHandle { tx: cfg_tx }
}

#[cfg(windows)]
fn run_win32_hotkeys(
    cfg: HotkeyConfig,
    tx: mpsc::UnboundedSender<HotkeyAction>,
    mut cfg_rx: mpsc::UnboundedReceiver<HotkeyMsg>,
    hud_state: SharedHudState,
) {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_NOREPEAT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MsgWaitForMultipleObjectsEx, PeekMessageW, MSG, PM_REMOVE, QS_ALLINPUT, WM_HOTKEY,
    };

    let mut current = cfg;
    let mut muted = false;
    let mut registered: Vec<(HotkeyAction, u32, u32)> = Vec::new();

    let register = |current: &HotkeyConfig,
                    registered: &mut Vec<(HotkeyAction, u32, u32)>| {
        let mut failed: Vec<HotkeyRegFailure> = Vec::new();
        for (action, key_str) in bindings_of(current) {
            if let Some((mods, vk)) = to_win32(key_str) {
                // SAFETY: RegisterHotKey with NULL HWND registers thread-level hotkeys.
                let ok = unsafe { RegisterHotKey(std::ptr::null_mut(), action as i32, mods | MOD_NOREPEAT, vk) };
                if ok == 0 {
                    let err = unsafe { GetLastError() };
                    tracing::warn!(
                        "Failed to register global hotkey '{key_str}' (vk=0x{vk:02X}, mods=0x{mods:X}) for {action:?} (Win32 error {err})"
                    );
                    failed.push(HotkeyRegFailure {
                        action,
                        key: key_str.to_string(),
                        code: err,
                    });
                } else {
                    tracing::info!("Registered global hotkey '{key_str}' for {action:?}");
                    registered.push((action, mods | MOD_NOREPEAT, vk));
                }
            } else {
                tracing::warn!("Invalid hotkey syntax '{key_str}'");
            }
        }
        hud_state.lock().unwrap().failed_hotkeys = failed;
    };

    let unregister_all = |registered: &mut Vec<(HotkeyAction, u32, u32)>| {
        for (action, _, _) in registered.drain(..) {
            unsafe {
                UnregisterHotKey(std::ptr::null_mut(), action as i32);
            }
        }
    };

    register(&current, &mut registered);

    let mut msg: MSG = unsafe { std::mem::zeroed() };
    loop {
        // Wait for input or a 100 ms tick; the tick drains pending re-configs.
        // No handles => pure message wait, so idle CPU stays at ~0%.
        unsafe {
            MsgWaitForMultipleObjectsEx(
                0,
                std::ptr::null(),
                100,
                QS_ALLINPUT,
                0,
            )
        };

        let mut next = current.clone();
        let mut changed = false;
        let mut new_mute = muted;
        while let Ok(m) = cfg_rx.try_recv() {
            match m {
                HotkeyMsg::Config(c) => { next = c; changed = true; }
                HotkeyMsg::Mute(v)   => { new_mute = v; }
            }
        }
        if changed {
            current = next;                 // ALWAYS keep latest config, even while muted
            if !muted {
                unregister_all(&mut registered);
                register(&current, &mut registered);
            }
        }
        if new_mute != muted {              // act only on real transitions => no register spam
            muted = new_mute;
            if muted {
                unregister_all(&mut registered);
            } else {
                register(&current, &mut registered);   // re-registers CURRENT config
            }
        }

        while unsafe { PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) } != 0 {
            if msg.message == WM_HOTKEY {
                let action = match msg.wParam as i32 {
                    1 => Some(HotkeyAction::ToggleInteract),
                    2 => Some(HotkeyAction::CallForHelp),
                    3 => Some(HotkeyAction::AckAlert),
                    4 => Some(HotkeyAction::ToggleHud),
                    5 => Some(HotkeyAction::ToggleSettings),
                    _ => None,
                };
                if let Some(act) = action {
                    let _ = tx.send(act);
                }
            }
        }
    }
}

#[cfg(windows)]
fn bindings_of(cfg: &HotkeyConfig) -> [(HotkeyAction, &str); 5] {
    [
        (HotkeyAction::ToggleInteract, &cfg.toggle_interact),
        (HotkeyAction::CallForHelp, &cfg.call_for_help),
        (HotkeyAction::AckAlert, &cfg.ack_alert),
        (HotkeyAction::ToggleHud, &cfg.toggle_hud),
        (HotkeyAction::ToggleSettings, &cfg.toggle_settings),
    ]
}

#[cfg(windows)]
fn to_win32(spec: &str) -> Option<(u32, u32)> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        MOD_ALT, MOD_CONTROL, MOD_SHIFT, VK_F1, VK_NUMPAD0,
    };

    let s = parse_hotkey(spec)?;
    let mut mods = 0u32;
    if s.ctrl {
        mods |= MOD_CONTROL;
    }
    if s.alt {
        mods |= MOD_ALT;
    }
    if s.shift {
        mods |= MOD_SHIFT;
    }
    let vk = match s.key {
        // Win32 VK_F1 (0x70) through VK_F24 (0x87) are contiguous.
        HotkeyKey::F(n @ 1..=24) => VK_F1 as u32 + (n as u32 - 1),
        // Win32 VK_NUMPAD0 (0x60) through VK_NUMPAD9 (0x69) are contiguous.
        HotkeyKey::Numpad(n @ 0..=9) => VK_NUMPAD0 as u32 + n as u32,
        HotkeyKey::Char(c) => c as u32,
        HotkeyKey::F(_) | HotkeyKey::Numpad(_) => return None,
    };
    Some((mods, vk))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_simple() {
        let s = parse_hotkey("F9").unwrap();
        assert_eq!(s, HotkeySpec { ctrl: false, alt: false, shift: false, key: HotkeyKey::F(9) });
        // Bare 'F' must still parse as the letter F, not a malformed F-key.
        assert_eq!(
            parse_hotkey("F").unwrap(),
            HotkeySpec { ctrl: false, alt: false, shift: false, key: HotkeyKey::Char('F') }
        );
        assert_eq!(
            parse_hotkey("CTRL+F").unwrap(),
            HotkeySpec { ctrl: true, alt: false, shift: false, key: HotkeyKey::Char('F') }
        );
    }

    #[test]
    fn parse_with_modifiers() {
        let s = parse_hotkey("ctrl+shift+j").unwrap();
        assert!(s.ctrl && s.shift && !s.alt);
        assert_eq!(s.key, HotkeyKey::Char('J'));
    }

    #[test]
    fn parse_extended_f_keys_and_numpad() {
        assert_eq!(
            parse_hotkey("F13").unwrap(),
            HotkeySpec { ctrl: false, alt: false, shift: false, key: HotkeyKey::F(13) }
        );
        assert_eq!(
            parse_hotkey("CTRL+SHIFT+F24").unwrap(),
            HotkeySpec { ctrl: true, alt: false, shift: true, key: HotkeyKey::F(24) }
        );
        assert_eq!(
            parse_hotkey("NUMPAD5").unwrap(),
            HotkeySpec { ctrl: false, alt: false, shift: false, key: HotkeyKey::Numpad(5) }
        );
        assert_eq!(
            parse_hotkey("ALT+NUM0").unwrap(),
            HotkeySpec { ctrl: false, alt: true, shift: false, key: HotkeyKey::Numpad(0) }
        );
    }

    #[cfg(windows)]
    #[test]
    fn to_win32_maps_f13_to_f24_and_numpad() {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            MOD_CONTROL, MOD_SHIFT, VK_F13, VK_F24, VK_NUMPAD0, VK_NUMPAD9,
        };
        assert_eq!(to_win32("F13"), Some((0, VK_F13 as u32)));
        assert_eq!(
            to_win32("CTRL+SHIFT+F24"),
            Some((MOD_CONTROL | MOD_SHIFT, VK_F24 as u32))
        );
        assert_eq!(to_win32("NUMPAD0"), Some((0, VK_NUMPAD0 as u32)));
        assert_eq!(to_win32("NUMPAD9"), Some((0, VK_NUMPAD9 as u32)));
    }

    #[test]
    fn parse_rejects_bad() {
        assert!(parse_hotkey("F25").is_none());
        assert!(parse_hotkey("NUMPAD10").is_none());
        assert!(parse_hotkey("CTRL+").is_none());
        assert!(parse_hotkey("").is_none());
        assert!(parse_hotkey("F0").is_none());
        assert!(parse_hotkey("CTRL+F9+F10").is_none());
        assert!(parse_hotkey("F9+F10").is_none());
    }

    #[test]
    fn validate_ok() {
        let cfg = HotkeyConfig::default();
        assert!(validate(&[
            (HotkeyAction::ToggleHud, &cfg.toggle_hud),
            (HotkeyAction::ToggleInteract, &cfg.toggle_interact),
            (HotkeyAction::CallForHelp, &cfg.call_for_help),
            (HotkeyAction::AckAlert, &cfg.ack_alert),
            (HotkeyAction::ToggleSettings, &cfg.toggle_settings),
        ])
        .is_ok());
    }

    #[test]
    fn validate_rejects_duplicate_naming_conflict() {
        let err = validate(&[
            (HotkeyAction::ToggleHud, "F8"),
            (HotkeyAction::CallForHelp, "F8"),
        ])
        .unwrap_err();
        assert!(err.contains(crate::i18n::t("hotkey.toggle_hud")), "{err}");
        assert!(err.contains(crate::i18n::t("hotkey.call_for_help")), "{err}");
    }

    #[test]
    fn validate_rejects_invalid_syntax() {
        let err = validate(&[(HotkeyAction::ToggleHud, "F25")]).unwrap_err();
        assert!(err.contains(crate::i18n::t("hotkey.toggle_hud")), "{err}");
        assert!(validate(&[(HotkeyAction::ToggleHud, "CTRL+")]).is_err());
    }

    #[test]
    fn find_conflict_detects_duplicate() {
        let bindings = [
            (HotkeyAction::ToggleHud, "F8"),
            (HotkeyAction::CallForHelp, "F9"),
        ];
        assert_eq!(find_conflict("F8", &bindings, 1), Some(HotkeyAction::ToggleHud));
    }

    #[test]
    fn find_conflict_none_when_unique() {
        let bindings = [
            (HotkeyAction::ToggleHud, "F8"),
            (HotkeyAction::CallForHelp, "F9"),
        ];
        assert_eq!(find_conflict("F10", &bindings, 1), None);
    }

    #[test]
    fn find_conflict_skip_excludes_edited_row() {
        let bindings = [
            (HotkeyAction::ToggleHud, "F8"),
            (HotkeyAction::CallForHelp, "F9"),
        ];
        // Editing row 0 with the spec it already holds is not a conflict.
        assert_eq!(find_conflict("F8", &bindings, 0), None);
    }

    #[test]
    fn find_conflict_invalid_captured_is_none() {
        let bindings = [(HotkeyAction::ToggleHud, "F8")];
        assert_eq!(find_conflict("F25", &bindings, 0), None);
    }

    #[test]
    fn default_hotkeys_trigger_sc_f_key_overlap_warning() {
        let defaults = HotkeyConfig::default();
        assert!(has_sc_f_key_overlap(&defaults));

        // Extended F13–F24 do not overlap with Star Citizen's F1–F12 defaults.
        assert!(!is_bare_f_key("F13"));
        assert!(!is_bare_f_key("F24"));
        assert!(is_bare_f_key("F12"));

        let safe = HotkeyConfig {
            toggle_hud: "F13".into(),
            toggle_interact: "F14".into(),
            call_for_help: "F15".into(),
            ack_alert: "F16".into(),
            toggle_settings: "CTRL+SHIFT+F12".into(),
        };
        assert!(!has_sc_f_key_overlap(&safe));
    }

    #[test]
    fn reg_failure_describes_in_use_vs_generic_error() {
        let in_use = HotkeyRegFailure {
            action: HotkeyAction::ToggleInteract,
            key: "F9".into(),
            code: WIN32_ERR_HOTKEY_ALREADY_REGISTERED,
        };
        assert!(in_use.describe().contains("F9"));

        let other = HotkeyRegFailure {
            action: HotkeyAction::ToggleInteract,
            key: "F9".into(),
            code: 5,
        };
        assert!(other.describe().contains("5"));
    }
}