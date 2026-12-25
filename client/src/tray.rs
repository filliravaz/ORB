//! Windows system-tray icon for the ORB client.
//!
//! Uses `Shell_NotifyIconW` plus a window subclass on the Control Center HWND
//! to receive tray messages. Left-click restores and focuses the Control Center;
//! right-click opens a full control menu (Show/Hide Overlay, Unlock/Lock,
//! Open Control Center, Reset Position, Quit).

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
#[cfg(windows)]
use std::sync::atomic::Ordering;

use eframe::egui;

use crate::state::SharedHudState;
#[cfg(windows)]
use crate::win32_overlay::ORB_ICON_ICO;

/// Custom window message used to deliver tray events to the window subclass.
#[cfg(windows)]
#[allow(dead_code)]
const WM_TRAYICON: u32 = 0x8001; // WM_APP + 1

#[cfg(windows)]
#[allow(dead_code)]
const MENU_OPEN_CLIENT: usize = 1;
#[cfg(windows)]
#[allow(dead_code)]
const MENU_TOGGLE_OVERLAY: usize = 2;
#[cfg(windows)]
#[allow(dead_code)]
const MENU_TOGGLE_LOCK: usize = 3;
#[cfg(windows)]
#[allow(dead_code)]
const MENU_RESET_OVERLAY: usize = 4;
#[cfg(windows)]
#[allow(dead_code)]
const MENU_EXIT: usize = 5;

/// Lock-free flags set by the tray window proc and drained on the egui thread.
#[derive(Default)]
#[cfg_attr(windows, allow(dead_code))]
pub struct TrayCommands {
    pub show_client: Arc<AtomicBool>,
    pub toggle_overlay: AtomicBool,
    pub toggle_lock: AtomicBool,
    pub reset_overlay: AtomicBool,
    pub exit: AtomicBool,
}

/// Shared state the tray message handler needs. Heap-allocated and passed to
/// the subclass proc as `dwRefData`.
#[cfg(windows)]
#[allow(dead_code)]
struct TrayData {
    hud_state: SharedHudState,
    commands: Arc<TrayCommands>,
    ctx: egui::Context,
    hicon: windows_sys::Win32::UI::WindowsAndMessaging::HICON,
    taskbar_created_msg: u32,
}

/// Opaque handle kept by the app so the tray is registered exactly once.
pub struct TrayHandle {
    hwnd: isize,
}

impl TrayHandle {
    /// Explicitly remove the tray icon immediately (used right before exit).
    #[cfg_attr(windows, allow(dead_code))]
    pub fn remove(&self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::Shell::{NIM_DELETE, NOTIFYICONDATAW, Shell_NotifyIconW};
            unsafe {
                let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
                nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
                nid.hWnd = self.hwnd as windows_sys::Win32::Foundation::HWND;
                nid.uID = 1;
                Shell_NotifyIconW(NIM_DELETE, &nid);
            }
        }
    }

    /// Refresh the tray tooltip text after a locale change.
    pub fn refresh_tooltip(&self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::Shell::{NIF_TIP, NIM_MODIFY, NOTIFYICONDATAW, Shell_NotifyIconW};
            unsafe {
                let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
                nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
                nid.hWnd = self.hwnd as windows_sys::Win32::Foundation::HWND;
                nid.uID = 1;
                nid.uFlags = NIF_TIP;
                fill_tooltip(&mut nid.szTip);
                Shell_NotifyIconW(NIM_MODIFY, &nid);
            }
        }
        #[cfg(not(windows))]
        {
            let _ = self.hwnd;
        }
    }
}

#[cfg(windows)]
pub(crate) fn fill_tooltip(buf: &mut [u16]) {
    for slot in buf.iter_mut() {
        *slot = 0;
    }
    for (i, c) in crate::i18n::t("tray.tooltip")
        .encode_utf16()
        .chain(std::iter::once(0))
        .enumerate()
    {
        if i < buf.len() {
            buf[i] = c;
        }
    }
}

/// Parse the first ICONDIRENTRY of an ICO directory and return its DIB bytes.
#[cfg(windows)]
fn first_entry_dib(ico: &[u8]) -> Option<&[u8]> {
    if ico.len() < 6 {
        return None;
    }
    let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    if count == 0 || ico.len() < 6 + 16 {
        return None;
    }
    let bytes_in_res = u32::from_le_bytes([ico[14], ico[15], ico[16], ico[17]]) as usize;
    let image_offset = u32::from_le_bytes([ico[18], ico[19], ico[20], ico[21]]) as usize;
    let end = image_offset.checked_add(bytes_in_res)?;
    if end > ico.len() {
        return None;
    }
    Some(&ico[image_offset..end])
}

/// Resolve the ORB tray icon, falling back safely across Windows builds.
/// Returns `(hicon, owned)` where `owned` is `false` for the shared system fallback.
#[cfg(windows)]
pub(crate) unsafe fn resolve_orb_icon() -> (windows_sys::Win32::UI::WindowsAndMessaging::HICON, bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, IDI_APPLICATION, LoadIconW,
    };

    let hicon = unsafe {
        CreateIconFromResourceEx(
            ORB_ICON_ICO.as_ptr(),
            ORB_ICON_ICO.len() as u32,
            1,
            0x030000,
            0,
            0,
            0,
        )
    };
    if !hicon.is_null() {
        return (hicon, true);
    }

    if let Some(dib) = first_entry_dib(ORB_ICON_ICO) {
        let hicon = unsafe {
            CreateIconFromResourceEx(
                dib.as_ptr(),
                dib.len() as u32,
                1,
                0x030000,
                0,
                0,
                0,
            )
        };
        if !hicon.is_null() {
            return (hicon, true);
        }
    }

    (unsafe { LoadIconW(std::ptr::null_mut(), IDI_APPLICATION) }, false)
}

#[cfg(windows)]
#[allow(dead_code)]
unsafe fn add_notify_icon(
    hwnd: windows_sys::Win32::Foundation::HWND,
    hicon: windows_sys::Win32::UI::WindowsAndMessaging::HICON,
) -> bool {
    use windows_sys::Win32::UI::Shell::{
        NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NOTIFYICONDATAW, Shell_NotifyIconW,
    };
    unsafe {
        let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
        nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        nid.hWnd = hwnd;
        nid.uID = 1;
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        nid.uCallbackMessage = WM_TRAYICON;
        nid.hIcon = hicon;
        fill_tooltip(&mut nid.szTip);
        Shell_NotifyIconW(NIM_ADD, &nid) != 0
    }
}

/// Register the tray icon and subclass `hwnd` to receive tray messages.
#[cfg_attr(windows, allow(dead_code))]
pub fn register(
    hwnd: isize,
    hud_state: SharedHudState,
    commands: Arc<TrayCommands>,
    ctx: egui::Context,
) -> Option<TrayHandle> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::{NIM_DELETE, NOTIFYICONDATAW, SetWindowSubclass, Shell_NotifyIconW};
        use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, RegisterWindowMessageW};

        unsafe {
            let (hicon, _hicon_owned) = resolve_orb_icon();
            let tc_name: Vec<u16> = "TaskbarCreated"
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let taskbar_created_msg = RegisterWindowMessageW(tc_name.as_ptr());

            let hwnd_ptr = hwnd as windows_sys::Win32::Foundation::HWND;
            let data = Box::into_raw(Box::new(TrayData {
                hud_state,
                commands,
                ctx,
                hicon,
                taskbar_created_msg,
            }));

            if !add_notify_icon(hwnd_ptr, hicon) {
                let data = Box::from_raw(data);
                DestroyIcon(data.hicon);
                drop(data);
                return None;
            }

            if SetWindowSubclass(hwnd_ptr, Some(tray_proc), 0, data as usize) == 0 {
                let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
                nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
                nid.hWnd = hwnd_ptr;
                nid.uID = 1;
                Shell_NotifyIconW(NIM_DELETE, &nid);
                let data = Box::from_raw(data);
                DestroyIcon(data.hicon);
                drop(data);
                return None;
            }

            Some(TrayHandle { hwnd })
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd, hud_state, commands, ctx);
        None
    }
}

#[cfg(windows)]
#[allow(dead_code)]
unsafe extern "system" fn tray_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: usize,
    lparam: isize,
    _u_id_subclass: usize,
    dw_ref_data: usize,
) -> isize {
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        WM_COMMAND, WM_DESTROY, WM_LBUTTONUP, WM_RBUTTONUP,
    };

    unsafe {
        let data = &*(dw_ref_data as *const TrayData);

        // Re-register automatically if explorer.exe restarts.
        if data.taskbar_created_msg != 0 && msg == data.taskbar_created_msg {
            let _ = add_notify_icon(hwnd, data.hicon);
            return 0;
        }

        match msg {
            WM_TRAYICON => {
                match lparam as u32 {
                    WM_LBUTTONUP => {
                        // Always restore & focus the Control Center reliably.
                        data.commands.show_client.store(true, Ordering::Relaxed);
                        data.ctx.request_repaint();
                    }
                    WM_RBUTTONUP => {
                        show_menu(hwnd, &data.hud_state);
                    }
                    _ => {}
                }
                0
            }
            WM_COMMAND => {
                let item = wparam & 0xFFFF;
                match item {
                    MENU_OPEN_CLIENT => {
                        data.commands.show_client.store(true, Ordering::Relaxed);
                        data.ctx.request_repaint();
                    }
                    MENU_TOGGLE_OVERLAY => {
                        data.commands.toggle_overlay.store(true, Ordering::Relaxed);
                        data.ctx.request_repaint();
                    }
                    MENU_TOGGLE_LOCK => {
                        data.commands.toggle_lock.store(true, Ordering::Relaxed);
                        data.ctx.request_repaint();
                    }
                    MENU_RESET_OVERLAY => {
                        data.commands.reset_overlay.store(true, Ordering::Relaxed);
                        data.ctx.request_repaint();
                    }
                    MENU_EXIT => {
                        data.commands.exit.store(true, Ordering::Relaxed);
                        data.ctx.request_repaint();
                    }
                    _ => {}
                }
                0
            }
            WM_DESTROY => {
                use windows_sys::Win32::UI::Shell::{NIM_DELETE, NOTIFYICONDATAW, Shell_NotifyIconW};
                use windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon;
                let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
                nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
                nid.hWnd = hwnd;
                nid.uID = 1;
                Shell_NotifyIconW(NIM_DELETE, &nid);
                RemoveWindowSubclass(hwnd, Some(tray_proc), 0);
                DestroyIcon(data.hicon);
                drop(Box::from_raw(dw_ref_data as *mut TrayData));
                DefSubclassProc(hwnd, msg, wparam, lparam)
            }
            _ => DefSubclassProc(hwnd, msg, wparam, lparam),
        }
    }
}

#[cfg(windows)]
#[allow(dead_code)]
unsafe fn show_menu(
    hwnd: windows_sys::Win32::Foundation::HWND,
    hud_state: &SharedHudState,
) {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        AppendMenuW, CreatePopupMenu, DestroyMenu, GetCursorPos, MF_SEPARATOR, MF_STRING,
        SetForegroundWindow, TPM_RIGHTBUTTON, TrackPopupMenu,
    };

    let (visible, interactive) = {
        let g = hud_state.lock().unwrap();
        (g.visible, g.interactive)
    };

    let to_wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };

    unsafe {
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }

        let open_client = to_wide(crate::i18n::t("tray.open_client"));
        let toggle_overlay = to_wide(if visible {
            crate::i18n::t("tray.hide_overlay")
        } else {
            crate::i18n::t("tray.show_overlay")
        });
        let toggle_lock = to_wide(if interactive {
            crate::i18n::t("tray.lock_overlay")
        } else {
            crate::i18n::t("tray.unlock_overlay")
        });
        let reset_overlay = to_wide(crate::i18n::t("tray.reset_overlay"));
        let exit = to_wide(crate::i18n::t("tray.exit"));

        AppendMenuW(menu, MF_STRING, MENU_OPEN_CLIENT, open_client.as_ptr());
        AppendMenuW(menu, MF_SEPARATOR, 0, std::ptr::null());
        AppendMenuW(menu, MF_STRING, MENU_TOGGLE_OVERLAY, toggle_overlay.as_ptr());
        AppendMenuW(menu, MF_STRING, MENU_TOGGLE_LOCK, toggle_lock.as_ptr());
        AppendMenuW(menu, MF_STRING, MENU_RESET_OVERLAY, reset_overlay.as_ptr());
        AppendMenuW(menu, MF_SEPARATOR, 0, std::ptr::null());
        AppendMenuW(menu, MF_STRING, MENU_EXIT, exit.as_ptr());

        let mut pos = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pos);
        SetForegroundWindow(hwnd);
        TrackPopupMenu(menu, TPM_RIGHTBUTTON, pos.x, pos.y, 0, hwnd, std::ptr::null());
        DestroyMenu(menu);
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::{ORB_ICON_ICO, first_entry_dib};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, DestroyIcon, LR_LOADFROMFILE, LoadImageW,
    };

    #[test]
    fn orb_icon_ico_is_valid_and_loads() {
        assert!(ORB_ICON_ICO.starts_with(&[0, 0, 1, 0]));
        let count = u16::from_le_bytes([ORB_ICON_ICO[4], ORB_ICON_ICO[5]]) as usize;
        assert_eq!(count, 7);
        let sizes: Vec<u32> = (0..count)
            .map(|i| {
                let w = ORB_ICON_ICO[6 + 16 * i];
                if w == 0 { 256 } else { w as u32 }
            })
            .collect();
        assert_eq!(sizes, vec![16, 24, 32, 48, 64, 128, 256]);

        let dib = first_entry_dib(ORB_ICON_ICO).expect("first ICO entry DIB");
        let hicon = unsafe {
            CreateIconFromResourceEx(dib.as_ptr(), dib.len() as u32, 1, 0x030000, 0, 0, 0)
        };
        assert!(!hicon.is_null(), "CreateIconFromResourceEx failed on first-entry DIB");
        unsafe { DestroyIcon(hicon) };

        let whole = unsafe {
            CreateIconFromResourceEx(
                ORB_ICON_ICO.as_ptr(),
                ORB_ICON_ICO.len() as u32,
                1,
                0x030000,
                0,
                0,
                0,
            )
        };
        if !whole.is_null() {
            unsafe { DestroyIcon(whole) };
        }

        let path = std::env::temp_dir().join("orb-tray-icon-test.ico");
        std::fs::write(&path, ORB_ICON_ICO).unwrap();
        let wide: Vec<u16> = path
            .to_str()
            .unwrap()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let loaded =
            unsafe { LoadImageW(std::ptr::null_mut(), wide.as_ptr(), 1, 0, 0, LR_LOADFROMFILE) };
        assert!(!loaded.is_null());
        unsafe { DestroyIcon(loaded) };
        let _ = std::fs::remove_file(&path);
    }
}
