//! Windows system-tray icon for the ORB client.
//!
//! Uses `Shell_NotifyIconW` from windows-sys (already a dependency) plus a
//! window subclass on the eframe HWND to receive tray messages. Left-click
//! toggles between the Overlay and ClientUi surfaces; the right-click menu
//! offers "Show overlay" and "Exit".

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use eframe::egui;

use crate::state::{AppSurface, SharedHudState};

/// Custom window message used to deliver tray events to the window subclass.
#[cfg(windows)]
const WM_TRAYICON: u32 = 0x8001; // WM_APP + 1

#[cfg(windows)]
const MENU_SHOW_OVERLAY: usize = 1;
#[cfg(windows)]
const MENU_EXIT: usize = 2;

/// ORB tray icon, embedded from the repo's brand asset (ICO with 16..256 px).
#[cfg(windows)]
const ORB_ICON_ICO: &[u8] = include_bytes!("../../assets/orb-icon.ico");

/// Shared state the tray message handler needs. Heap-allocated and passed to
/// the subclass proc as `dwRefData`.
#[cfg(windows)]
struct TrayData {
    hud_state: SharedHudState,
    exit_flag: Arc<AtomicBool>,
    ctx: egui::Context,
    hicon: windows_sys::Win32::UI::WindowsAndMessaging::HICON,
}

/// Opaque handle kept by the app so the tray is registered exactly once.
pub struct TrayHandle {
    _hwnd: isize,
}

/// Parse the first ICONDIRENTRY of an ICO directory and return its DIB bytes.
///
/// Build 26300's `CreateIconFromResourceEx` returns NULL for a whole ICO
/// directory but succeeds on raw DIB bytes, so the tray falls back to this
/// single-entry slice. Returns `None` if the directory is malformed.
#[cfg(windows)]
fn first_entry_dib(ico: &[u8]) -> Option<&[u8]> {
    // ICONDIR: reserved(2) type(2) count(2); each ICONDIRENTRY is 16 bytes and
    // the first one starts at offset 6. dwBytesInRes is at entry+8 (file 14),
    // dwImageOffset at entry+12 (file 18).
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

/// Resolve the ORB tray icon, in order:
/// 1. whole ICO directory via `CreateIconFromResourceEx` (multi-size, healthy boxes);
/// 2. first-entry DIB bytes via `CreateIconFromResourceEx` (build 26300);
/// 3. `IDI_APPLICATION` fallback.
#[cfg(windows)]
unsafe fn resolve_orb_icon() -> windows_sys::Win32::UI::WindowsAndMessaging::HICON {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, IDI_APPLICATION, LoadIconW,
    };

    // (a) Whole directory — works on healthy boxes.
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
        return hicon;
    }

    // (b) First-entry DIB — works on build 26300 where the directory is NULL.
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
            return hicon;
        }
    }

    // (c) Fallback.
    unsafe { LoadIconW(std::ptr::null_mut(), IDI_APPLICATION) }
}

/// Register the tray icon and subclass `hwnd` to receive tray messages.
/// Returns `None` if registration fails (the app then runs without a tray).
pub fn register(
    hwnd: isize,
    hud_state: SharedHudState,
    exit_flag: Arc<AtomicBool>,
    ctx: egui::Context,
) -> Option<TrayHandle> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::{
            NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW, SetWindowSubclass,
            Shell_NotifyIconW,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon;

        unsafe {
            let hicon = resolve_orb_icon();

            let data = Box::into_raw(Box::new(TrayData {
                hud_state,
                exit_flag,
                ctx,
                hicon,
            }));

            let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
            nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
            nid.hWnd = hwnd as windows_sys::Win32::Foundation::HWND;
            nid.uID = 1;
            nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
            nid.uCallbackMessage = WM_TRAYICON;
            nid.hIcon = hicon;
            for (i, c) in crate::i18n::t("tray.tooltip")
                .encode_utf16()
                .chain(std::iter::once(0))
                .enumerate()
            {
                if i < nid.szTip.len() {
                    nid.szTip[i] = c;
                }
            }

            if Shell_NotifyIconW(NIM_ADD, &nid) == 0 {
                let data = Box::from_raw(data);
                DestroyIcon(data.hicon);
                drop(data);
                return None;
            }

            if SetWindowSubclass(
                nid.hWnd,
                Some(tray_proc),
                0,
                data as usize,
            ) == 0
            {
                Shell_NotifyIconW(NIM_DELETE, &nid);
                let data = Box::from_raw(data);
                DestroyIcon(data.hicon);
                drop(data);
                return None;
            }

            Some(TrayHandle { _hwnd: hwnd })
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd, hud_state, exit_flag, ctx);
        None
    }
}

#[cfg(windows)]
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
        match msg {
            WM_TRAYICON => {
                let data = &*(dw_ref_data as *const TrayData);
                match lparam as u32 {
                    WM_LBUTTONUP => {
                        // Left-click: toggle between Overlay and ClientUi.
                        let mut guard = data.hud_state.lock().unwrap();
                        guard.surface = match guard.surface {
                            AppSurface::Overlay => AppSurface::ClientUi,
                            AppSurface::ClientUi => AppSurface::Overlay,
                        };
                        drop(guard);
                        data.ctx.request_repaint();
                    }
                    WM_RBUTTONUP => {
                        show_menu(hwnd);
                    }
                    _ => {}
                }
                0
            }
            WM_COMMAND => {
                let item = wparam & 0xFFFF;
                let data = &*(dw_ref_data as *const TrayData);
                match item {
                    MENU_SHOW_OVERLAY => {
                        let mut guard = data.hud_state.lock().unwrap();
                        guard.surface = AppSurface::Overlay;
                        drop(guard);
                        data.ctx.request_repaint();
                    }
                    MENU_EXIT => {
                        data.exit_flag.store(true, Ordering::Relaxed);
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
                let data = &*(dw_ref_data as *const TrayData);
                DestroyIcon(data.hicon);
                drop(Box::from_raw(dw_ref_data as *mut TrayData));
                DefSubclassProc(hwnd, msg, wparam, lparam)
            }
            _ => DefSubclassProc(hwnd, msg, wparam, lparam),
        }
    }
}

#[cfg(windows)]
unsafe fn show_menu(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        AppendMenuW, CreatePopupMenu, DestroyMenu, GetCursorPos, MF_STRING, SetForegroundWindow,
        TPM_RIGHTBUTTON, TrackPopupMenu,
    };
    unsafe {
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }
        let show = crate::i18n::t("tray.show_overlay")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>();
        let exit = crate::i18n::t("tray.exit")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>();
        AppendMenuW(menu, MF_STRING, MENU_SHOW_OVERLAY, show.as_ptr());
        AppendMenuW(menu, MF_STRING, MENU_EXIT, exit.as_ptr());
        let mut pos = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pos);
        // Required so the menu dismisses when the user clicks elsewhere.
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
        // ICO magic: reserved = 0, type = 1 (icon).
        assert!(ORB_ICON_ICO.starts_with(&[0, 0, 1, 0]));

        // 7 entries covering 16..256 px, in ascending order.
        let count = u16::from_le_bytes([ORB_ICON_ICO[4], ORB_ICON_ICO[5]]) as usize;
        assert_eq!(count, 7);
        let sizes: Vec<u32> = (0..count)
            .map(|i| {
                let w = ORB_ICON_ICO[6 + 16 * i];
                if w == 0 {
                    256
                } else {
                    w as u32
                }
            })
            .collect();
        assert_eq!(sizes, vec![16, 24, 32, 48, 64, 128, 256]);

        // Runtime path (b): the first-entry DIB bytes must load via
        // CreateIconFromResourceEx on any box, including build 26300 where the
        // whole ICO directory returns NULL. This is the hard assertion.
        let dib = first_entry_dib(ORB_ICON_ICO).expect("first ICO entry DIB");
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
        assert!(
            !hicon.is_null(),
            "CreateIconFromResourceEx failed on first-entry DIB"
        );
        unsafe { DestroyIcon(hicon) };

        // Runtime path (a): the whole-directory call is best-effort — it works
        // on healthy boxes and returns NULL on build 26300 — so no hard assert.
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

        // Hard assertion: the embedded bytes load as a real icon via Win32.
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