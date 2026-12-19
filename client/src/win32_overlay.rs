use raw_window_handle::{HasWindowHandle, RawWindowHandle};

pub fn extract_hwnd(frame: &eframe::Frame) -> Option<isize> {
    let handle = frame.window_handle().ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(h) => Some(h.hwnd.get()),
        _ => None,
    }
}

#[cfg(windows)]
pub fn apply_overlay_styles(hwnd: isize, click_through: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetWindowLongPtrW, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SetWindowLongPtrW, SetWindowPos, WS_EX_LAYERED, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    };

    let hwnd_ptr = hwnd as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let mut ex_style = GetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE);
        ex_style |= (WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TOOLWINDOW) as isize;
        if click_through {
            ex_style |= WS_EX_TRANSPARENT as isize;
        } else {
            ex_style &= !(WS_EX_TRANSPARENT as isize);
        }
        SetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE, ex_style);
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
pub fn apply_overlay_styles(_hwnd: isize, _click_through: bool) {}

/// Outer window rectangle in physical screen pixels `(left, top, right, bottom)`.
#[cfg(windows)]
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

/// Work area (the desktop minus the taskbar) as `(left, top, right, bottom)`.
#[cfg(windows)]
pub fn work_area() -> (i32, i32, i32, i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SPI_GETWORKAREA, SystemParametersInfoW};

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

/// Keep a window rect inside the work area, preserving its size where possible.
///
/// Pure arithmetic, so it is available on every platform.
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

#[cfg(not(windows))]
pub fn window_rect(_hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    None
}

/// Force the window's outer size in physical pixels, leaving position and Z-order alone.
#[cfg(windows)]
pub fn set_window_size(hwnd: isize, w_px: i32, h_px: i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER, SetWindowPos,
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

#[cfg(not(windows))]
pub fn set_window_size(_hwnd: isize, _w_px: i32, _h_px: i32) {}

#[cfg(not(windows))]
pub fn work_area() -> (i32, i32, i32, i32) {
    (0, 0, 1920, 1080)
}
