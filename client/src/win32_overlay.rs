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
