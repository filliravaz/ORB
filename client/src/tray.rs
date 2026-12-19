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

/// Shared state the tray message handler needs. Heap-allocated and passed to
/// the subclass proc as `dwRefData`.
#[cfg(windows)]
struct TrayData {
    hud_state: SharedHudState,
    exit_flag: Arc<AtomicBool>,
    ctx: egui::Context,
}

/// Opaque handle kept by the app so the tray is registered exactly once.
pub struct TrayHandle {
    _hwnd: isize,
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
        use windows_sys::Win32::UI::WindowsAndMessaging::{IDI_APPLICATION, LoadIconW};

        unsafe {
            let data = Box::into_raw(Box::new(TrayData {
                hud_state,
                exit_flag,
                ctx,
            }));

            let hicon = LoadIconW(std::ptr::null_mut(), IDI_APPLICATION);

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
                drop(Box::from_raw(data));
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
                drop(Box::from_raw(data));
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
                let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
                nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
                nid.hWnd = hwnd;
                nid.uID = 1;
                Shell_NotifyIconW(NIM_DELETE, &nid);
                RemoveWindowSubclass(hwnd, Some(tray_proc), 0);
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