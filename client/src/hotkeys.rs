use tokio::sync::mpsc;

use crate::config::HotkeyConfig;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeyAction {
    ToggleInteract = 1,
    CallForHelp = 2,
    AckAlert = 3,
    ToggleHud = 4,
    ToggleSettings = 5,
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
    F(u8),
    Char(char),
}

/// Parse `CTRL+SHIFT+F12` / `F9` / `J` into a [`HotkeySpec`].
///
/// Rejects unknown function keys (`F13`), empty key parts (`CTRL+`) and
/// non-alphanumeric single characters.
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
        if !(1..=12).contains(&n) {
            return None;
        }
        HotkeyKey::F(n)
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

/// Returns `true` if `spec` is an unmodified function key (F1..F12), which
/// overlaps with Star Citizen's default F-key bindings.
pub fn is_bare_f_key(spec: &str) -> bool {
    matches!(
        parse_hotkey(spec),
        Some(HotkeySpec {
            ctrl: false,
            alt: false,
            shift: false,
            key: HotkeyKey::F(_),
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
/// bindings; the thread re-registers all hotkeys on every update.
pub fn spawn_hotkey_listener(
    cfg: HotkeyConfig,
    tx: mpsc::UnboundedSender<HotkeyAction>,
) -> HotkeyHandle {
    let (cfg_tx, cfg_rx) = mpsc::unbounded_channel::<HotkeyMsg>();

    #[cfg(windows)]
    {
        std::thread::Builder::new()
            .name("orb-hotkeys".to_string())
            .spawn(move || run_win32_hotkeys(cfg, tx, cfg_rx))
            .expect("failed to spawn hotkey thread");
    }
    #[cfg(not(windows))]
    {
        let _ = (cfg, tx, cfg_rx);
    }

    HotkeyHandle { tx: cfg_tx }
}

#[cfg(windows)]
fn run_win32_hotkeys(
    cfg: HotkeyConfig,
    tx: mpsc::UnboundedSender<HotkeyAction>,
    mut cfg_rx: mpsc::UnboundedReceiver<HotkeyMsg>,
) {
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
        for (action, key_str) in bindings_of(current) {
            if let Some((mods, vk)) = to_win32(key_str) {
                // SAFETY: RegisterHotKey with NULL HWND registers thread-level hotkeys.
                let ok = unsafe { RegisterHotKey(std::ptr::null_mut(), action as i32, mods | MOD_NOREPEAT, vk) };
                if ok == 0 {
                    tracing::warn!("Failed to register global hotkey '{key_str}' for {action:?}");
                } else {
                    tracing::info!("Registered global hotkey '{key_str}' for {action:?}");
                    registered.push((action, mods | MOD_NOREPEAT, vk));
                }
            } else {
                tracing::warn!("Invalid hotkey syntax '{key_str}'");
            }
        }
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
        MOD_ALT, MOD_CONTROL, MOD_SHIFT, VK_F1, VK_F10, VK_F11, VK_F12, VK_F2, VK_F3, VK_F4,
        VK_F5, VK_F6, VK_F7, VK_F8, VK_F9,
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
        HotkeyKey::F(1) => VK_F1 as u32,
        HotkeyKey::F(2) => VK_F2 as u32,
        HotkeyKey::F(3) => VK_F3 as u32,
        HotkeyKey::F(4) => VK_F4 as u32,
        HotkeyKey::F(5) => VK_F5 as u32,
        HotkeyKey::F(6) => VK_F6 as u32,
        HotkeyKey::F(7) => VK_F7 as u32,
        HotkeyKey::F(8) => VK_F8 as u32,
        HotkeyKey::F(9) => VK_F9 as u32,
        HotkeyKey::F(10) => VK_F10 as u32,
        HotkeyKey::F(11) => VK_F11 as u32,
        HotkeyKey::F(12) => VK_F12 as u32,
        HotkeyKey::Char(c) => c as u32,
        HotkeyKey::F(_) => return None,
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
    }

    #[test]
    fn parse_with_modifiers() {
        let s = parse_hotkey("ctrl+shift+j").unwrap();
        assert!(s.ctrl && s.shift && !s.alt);
        assert_eq!(s.key, HotkeyKey::Char('J'));
    }

    #[test]
    fn parse_rejects_bad() {
        assert!(parse_hotkey("F13").is_none());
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
        let err = validate(&[(HotkeyAction::ToggleHud, "F13")]).unwrap_err();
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
        assert_eq!(find_conflict("F13", &bindings, 0), None);
    }

    #[test]
    fn default_hotkeys_trigger_sc_f_key_overlap_warning() {
        let defaults = HotkeyConfig::default();
        assert!(has_sc_f_key_overlap(&defaults));

        let safe = HotkeyConfig {
            toggle_hud: "CTRL+SHIFT+H".into(),
            toggle_interact: "CTRL+SHIFT+I".into(),
            call_for_help: "CTRL+SHIFT+K".into(),
            ack_alert: "CTRL+SHIFT+A".into(),
            toggle_settings: "CTRL+SHIFT+F12".into(),
        };
        assert!(!has_sc_f_key_overlap(&safe));
    }
}