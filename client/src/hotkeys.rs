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

pub fn spawn_hotkey_listener(
    cfg: HotkeyConfig,
    tx: mpsc::UnboundedSender<HotkeyAction>,
) {
    #[cfg(windows)]
    {
        std::thread::Builder::new()
            .name("orb-hotkeys".to_string())
            .spawn(move || run_win32_hotkeys(cfg, tx))
            .expect("failed to spawn hotkey thread");
    }
    #[cfg(not(windows))]
    {
        let _ = (cfg, tx);
    }
}

#[cfg(windows)]
fn run_win32_hotkeys(cfg: HotkeyConfig, tx: mpsc::UnboundedSender<HotkeyAction>) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        MOD_NOREPEAT, RegisterHotKey, UnregisterHotKey,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

    let bindings = [
        (HotkeyAction::ToggleInteract, &cfg.toggle_interact),
        (HotkeyAction::CallForHelp, &cfg.call_for_help),
        (HotkeyAction::AckAlert, &cfg.ack_alert),
        (HotkeyAction::ToggleHud, &cfg.toggle_hud),
        (HotkeyAction::ToggleSettings, &cfg.toggle_settings),
    ];

    for (action, key_str) in bindings {
        if let Some((mods, vk)) = parse_hotkey(key_str) {
            // SAFETY: RegisterHotKey with NULL HWND registers thread-level hotkeys.
            let ok = unsafe { RegisterHotKey(std::ptr::null_mut(), action as i32, mods | MOD_NOREPEAT, vk) };
            if ok == 0 {
                tracing::warn!("Failed to register global hotkey '{key_str}' for {action:?}");
            } else {
                tracing::info!("Registered global hotkey '{key_str}' for {action:?}");
            }
        } else {
            tracing::warn!("Invalid hotkey syntax '{key_str}'");
        }
    }

    let mut msg: MSG = unsafe { std::mem::zeroed() };
    loop {
        // Blocks in kernel until WM_HOTKEY arrives (0% idle CPU).
        let ret = unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) };
        if ret <= 0 {
            break;
        }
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

    for (action, _) in bindings {
        unsafe {
            UnregisterHotKey(std::ptr::null_mut(), action as i32);
        }
    }
}

#[cfg(windows)]
fn parse_hotkey(spec: &str) -> Option<(u32, u32)> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        MOD_ALT, MOD_CONTROL, MOD_SHIFT, VK_F1, VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8,
        VK_F9, VK_F10, VK_F11, VK_F12,
    };

    let mut mods = 0u32;
    let mut key_part = "";
    for token in spec.split('+').map(str::trim) {
        match token.to_ascii_uppercase().as_str() {
            "CTRL" | "CONTROL" => mods |= MOD_CONTROL,
            "ALT" => mods |= MOD_ALT,
            "SHIFT" => mods |= MOD_SHIFT,
            _ => key_part = token,
        }
    }

    let upper = key_part.to_ascii_uppercase();
    let vk: u32 = match upper.as_str() {
        "F1" => VK_F1 as u32,
        "F2" => VK_F2 as u32,
        "F3" => VK_F3 as u32,
        "F4" => VK_F4 as u32,
        "F5" => VK_F5 as u32,
        "F6" => VK_F6 as u32,
        "F7" => VK_F7 as u32,
        "F8" => VK_F8 as u32,
        "F9" => VK_F9 as u32,
        "F10" => VK_F10 as u32,
        "F11" => VK_F11 as u32,
        "F12" => VK_F12 as u32,
        s if s.len() == 1 => {
            let b = s.as_bytes()[0];
            if b.is_ascii_alphanumeric() {
                b as u32
            } else {
                return None;
            }
        }
        _ => return None,
    };

    Some((mods, vk))
}
