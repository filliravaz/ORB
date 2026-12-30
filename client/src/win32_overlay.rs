use eframe::egui;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

/// Embedded ORB brand icon (multi-size 32-bpp BGRA ICO).
pub const ORB_ICON_ICO: &[u8] = include_bytes!("../../assets/orb-icon.ico");

/// Unique native window title used for the secondary HUD overlay viewport so
/// Win32 style helpers can locate its HWND independently of the control center.
#[cfg_attr(windows, allow(dead_code))]
pub const OVERLAY_WINDOW_TITLE: &str = "ORB Tactical Overlay";

#[cfg_attr(windows, allow(dead_code))]
pub fn extract_hwnd(frame: &eframe::Frame) -> Option<isize> {
    let handle = frame.window_handle().ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(h) => Some(h.hwnd.get()),
        _ => None,
    }
}

/// Allocate a console window on Windows when `--debug` is passed.
#[cfg(windows)]
pub fn alloc_debug_console() {
    use windows_sys::Win32::System::Console::{AllocConsole, AttachConsole, ATTACH_PARENT_PROCESS};
    unsafe {
        if AttachConsole(ATTACH_PARENT_PROCESS) == 0 {
            let _ = AllocConsole();
        }
    }
}

#[cfg(not(windows))]
pub fn alloc_debug_console() {}

/// Locate a top-level Win32 window by its exact title.
#[cfg(windows)]
pub fn find_window_by_title(title: &str) -> Option<isize> {
    use windows_sys::Win32::UI::WindowsAndMessaging::FindWindowW;

    let wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let hwnd = unsafe { FindWindowW(std::ptr::null(), wide.as_ptr()) };
    if hwnd.is_null() {
        None
    } else {
        Some(hwnd as isize)
    }
}

#[cfg(not(windows))]
pub fn find_window_by_title(_title: &str) -> Option<isize> {
    None
}

/// Check whether a cached Win32 HWND is still valid.
#[cfg(windows)]
#[allow(dead_code)]
pub fn is_window_valid(hwnd: isize) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::IsWindow;
    unsafe { IsWindow(hwnd as windows_sys::Win32::Foundation::HWND) != 0 }
}

#[cfg(not(windows))]
pub fn is_window_valid(_hwnd: isize) -> bool {
    false
}

/// Restore and bring a normal window (the Client Control Center) to the front.
/// Attaches to the current foreground thread so `SetForegroundWindow` is
/// permitted even when a fullscreen/borderless game owns focus.
#[cfg(windows)]
pub fn show_and_focus_window(hwnd: isize) {
    use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsIconic,
        SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOW,
    };

    let hwnd_ptr = hwnd as windows_sys::Win32::Foundation::HWND;
    unsafe {
        if IsIconic(hwnd_ptr) != 0 {
            ShowWindow(hwnd_ptr, SW_RESTORE);
        } else {
            ShowWindow(hwnd_ptr, SW_SHOW);
        }
        let fg = GetForegroundWindow();
        let fg_tid = if fg.is_null() {
            0
        } else {
            GetWindowThreadProcessId(fg, std::ptr::null_mut())
        };
        let cur_tid = GetCurrentThreadId();
        let attached =
            fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, 1) != 0;
        BringWindowToTop(hwnd_ptr);
        SetForegroundWindow(hwnd_ptr);
        if attached {
            AttachThreadInput(cur_tid, fg_tid, 0);
        }
    }
}

#[cfg(not(windows))]
pub fn show_and_focus_window(_hwnd: isize) {}

/// Mark the tiny off-screen root host window as a tool window so it never
/// appears in Alt-Tab or the taskbar while keeping the event loop alive.
#[cfg(windows)]
#[allow(dead_code)]
pub fn hide_from_alt_tab(hwnd: isize) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };

    let hwnd_ptr = hwnd as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let mut ex_style = GetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE);
        ex_style |= WS_EX_TOOLWINDOW as isize;
        ex_style &= !(WS_EX_APPWINDOW as isize);
        SetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE, ex_style);
    }
}

#[cfg(not(windows))]
pub fn hide_from_alt_tab(_hwnd: isize) {}

/// Hide a window cleanly (used when closing the Control Center to the tray).
#[allow(dead_code)]
#[cfg(windows)]
pub fn hide_window(hwnd: isize) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};

    let hwnd_ptr = hwnd as windows_sys::Win32::Foundation::HWND;
    unsafe {
        ShowWindow(hwnd_ptr, SW_HIDE);
    }
}

#[allow(dead_code)]
#[cfg(not(windows))]
pub fn hide_window(_hwnd: isize) {}

/// Color-key background used exclusively by the HUD overlay viewport (`#010001`).
/// Windows punches this exact pixel value out to 100% transparent via
/// `LWA_COLORKEY`, avoiding WGL/GL alpha-framebuffer issues across GPU drivers.
#[cfg_attr(windows, allow(dead_code))]
pub const OVERLAY_COLOR_KEY: egui::Color32 = egui::Color32::from_rgb(1, 0, 1);

/// Apply topmost, tool-window, layered color-key + opacity, and optional
/// click-through styles ONLY to the dedicated HUD overlay HWND.
#[cfg(windows)]
#[allow(dead_code)]
pub fn apply_overlay_styles(hwnd: isize, click_through: bool, opacity: f32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetLayeredWindowAttributes, SetWindowLongPtrW, SetWindowPos,
        GWL_EXSTYLE, HWND_TOPMOST, LWA_ALPHA, LWA_COLORKEY, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    };

    let hwnd_ptr = hwnd as windows_sys::Win32::Foundation::HWND;
    let alpha = (opacity.clamp(0.35, 1.0) * 255.0).round() as u8;
    // Win32 COLORREF is 0x00BBGGRR -> RGB(1, 0, 1) == 0x00010001.
    const COLORREF_KEY: u32 = 0x0001_0001;

    unsafe {
        let mut ex_style = GetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE);
        ex_style |= (WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TOOLWINDOW) as isize;
        if click_through {
            ex_style |= WS_EX_TRANSPARENT as isize;
        } else {
            ex_style &= !(WS_EX_TRANSPARENT as isize);
        }
        SetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE, ex_style);
        SetLayeredWindowAttributes(hwnd_ptr, COLORREF_KEY, alpha, LWA_COLORKEY | LWA_ALPHA);
        SetWindowPos(
            hwnd_ptr,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
    }
}

#[cfg(not(windows))]
pub fn apply_overlay_styles(_hwnd: isize, _click_through: bool, _opacity: f32) {}

/// Outer window rectangle in physical screen pixels `(left, top, right, bottom)`.
#[cfg(windows)]
#[allow(dead_code)]
pub fn window_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

    let hwnd_ptr = hwnd as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let mut r = std::mem::zeroed();
        if GetWindowRect(hwnd_ptr, &mut r) != 0 {
            Some((r.left, r.top, r.right, r.bottom))
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
pub fn window_rect(_hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    None
}

/// Primary monitor work area `(left, top, right, bottom)`.
#[cfg(windows)]
pub fn primary_work_area() -> (i32, i32, i32, i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETWORKAREA};

    let ok = unsafe {
        let mut r: windows_sys::Win32::Foundation::RECT = std::mem::zeroed();
        let ok = SystemParametersInfoW(SPI_GETWORKAREA, 0, std::ptr::addr_of_mut!(r).cast(), 0);
        if ok != 0 {
            Some((r.left, r.top, r.right, r.bottom))
        } else {
            None
        }
    };
    ok.unwrap_or((0, 0, 1920, 1080))
}

#[cfg(not(windows))]
pub fn primary_work_area() -> (i32, i32, i32, i32) {
    (0, 0, 1920, 1080)
}

/// Work area of the monitor nearest to `rect`, enabling proper multi-monitor
/// dragging without snapping back to the primary display.
#[cfg(windows)]
pub fn monitor_work_area_for(rect: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromRect, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };

    let r = RECT {
        left: rect.0,
        top: rect.1,
        right: rect.2,
        bottom: rect.3,
    };
    unsafe {
        let hmon = MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return primary_work_area();
        }
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hmon, &mut info) != 0 {
            let w = info.rcWork;
            (w.left, w.top, w.right, w.bottom)
        } else {
            primary_work_area()
        }
    }
}

#[cfg(not(windows))]
pub fn monitor_work_area_for(_rect: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
    primary_work_area()
}

/// Keep a window rect inside the given monitor work area, preserving its size.
pub fn clamp_to_work_area(
    r: (i32, i32, i32, i32),
    w: (i32, i32, i32, i32),
) -> (i32, i32, i32, i32) {
    let (left, top, right, bottom) = r;
    let (wl, wt, wr, wb) = w;
    let width = (right - left).max(0);
    let height = (bottom - top).max(0);
    let max_left = (wr - wl).saturating_sub(width).max(wl);
    let max_top = (wb - wt).saturating_sub(height).max(wt);
    let left = left.clamp(wl, max_left);
    let top = top.clamp(wt, max_top);
    (left, top, left + width, top + height)
}

/// Force the window's outer size in physical pixels, leaving position and Z-order alone.
#[allow(dead_code)]
#[cfg(windows)]
pub fn set_window_size(hwnd: isize, w_px: i32, h_px: i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER,
    };

    let hwnd_ptr = hwnd as windows_sys::Win32::Foundation::HWND;
    unsafe {
        SetWindowPos(
            hwnd_ptr,
            std::ptr::null_mut(),
            0,
            0,
            w_px,
            h_px,
            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
}

#[allow(dead_code)]
#[cfg(not(windows))]
pub fn set_window_size(_hwnd: isize, _w_px: i32, _h_px: i32) {}

/// Decode a 32-bpp BGRA bottom-up DIB entry from `ORB_ICON_ICO` into an
/// `egui::IconData` for the native window titlebar and taskbar button.
pub fn load_window_icon() -> Option<egui::IconData> {
    let ico = ORB_ICON_ICO;
    if ico.len() < 6 {
        return None;
    }
    let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    if count == 0 || ico.len() < 6 + count * 16 {
        return None;
    }

    // Prefer 48x48, else 32x32, else the first entry.
    let mut best_idx = 0usize;
    for target in [48u8, 32u8] {
        if let Some(idx) = (0..count).find(|&i| ico[6 + 16 * i] == target) {
            best_idx = idx;
            break;
        }
    }

    let entry = &ico[6 + 16 * best_idx..6 + 16 * (best_idx + 1)];
    let size = u32::from_le_bytes([entry[8], entry[9], entry[10], entry[11]]) as usize;
    let offset = u32::from_le_bytes([entry[12], entry[13], entry[14], entry[15]]) as usize;
    let dib = ico.get(offset..offset.checked_add(size)?)?;
    if dib.len() < 40 {
        return None;
    }

    let bi_size = u32::from_le_bytes([dib[0], dib[1], dib[2], dib[3]]) as usize;
    let width = i32::from_le_bytes([dib[4], dib[5], dib[6], dib[7]]).unsigned_abs();
    let height_dbl = i32::from_le_bytes([dib[8], dib[9], dib[10], dib[11]]).unsigned_abs();
    let bit_count = u16::from_le_bytes([dib[14], dib[15]]);
    if bit_count != 32 || width == 0 || height_dbl < 2 {
        return None;
    }
    // ICO DIB stores height as 2x (XOR color mask + AND mask).
    let height = height_dbl / 2;
    let pixel_bytes = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
    let pixels = dib.get(bi_size..bi_size.checked_add(pixel_bytes)?)?;

    // Bottom-up BGRA -> top-down RGBA.
    let mut rgba = vec![0u8; pixel_bytes];
    let row_bytes = width as usize * 4;
    for y in 0..height as usize {
        let src_row = (height as usize - 1 - y) * row_bytes;
        let dst_row = y * row_bytes;
        for x in 0..width as usize {
            let s = src_row + x * 4;
            let d = dst_row + x * 4;
            rgba[d] = pixels[s + 2];     // R
            rgba[d + 1] = pixels[s + 1]; // G
            rgba[d + 2] = pixels[s];     // B
            rgba[d + 3] = pixels[s + 3]; // A
        }
    }

    Some(egui::IconData {
        rgba,
        width,
        height,
    })
}
