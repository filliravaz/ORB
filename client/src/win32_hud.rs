//! Ultra-lightweight native Win32 daemon & layered HUD overlay.
//!
//! Runs with ZERO OpenGL / `eframe` contexts (~10-18 MB RAM, ~0% idle CPU).
//! Renders the tactical HUD onto a 32-bpp BGRA DIB with true per-pixel alpha
//! via `UpdateLayeredWindow`, hosts the Windows system tray icon, handles
//! global hotkeys, and spawns `orb-client.exe --settings` on demand so GPU
//! memory is completely freed whenever the Control Center is closed.

#[cfg(windows)]
mod imp {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex};
    use std::time::{Instant, SystemTime};

    use tokio::sync::{mpsc, watch};
    use windows_sys::Win32::Foundation::{
        COLORREF, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, GetLastError, HINSTANCE, HWND, LPARAM,
        LRESULT, POINT, RECT, SIZE, WPARAM,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        AC_SRC_ALPHA, AC_SRC_OVER, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION,
        CreateCompatibleDC, CreateDIBSection, CreateFontW, CreatePen, CreateSolidBrush,
        DIB_RGB_COLORS, DeleteDC, DeleteObject, DrawTextW, Ellipse, FW_BOLD, FW_NORMAL,
        FW_SEMIBOLD, FillRect, HFONT, HGDIOBJ, PS_SOLID, SelectObject, SetBkMode, SetTextColor,
        TRANSPARENT,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::{
        AttachThreadInput, CreateMutexW, GetCurrentThreadId,
    };
    use windows_sys::Win32::UI::Shell::{
        NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
        Shell_NotifyIconW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        AppendMenuW, BringWindowToTop, CreatePopupMenu, CreateWindowExW, DefWindowProcW,
        DestroyIcon, DestroyMenu, DestroyWindow, DispatchMessageW, FindWindowW, GetCursorPos,
        GetForegroundWindow, GetMessageW, GetWindowLongPtrW, GetWindowRect,
        GetWindowThreadProcessId, GWL_EXSTYLE, HWND_TOPMOST, IDC_ARROW, LoadCursorW, MSG,
        PostMessageW,
        PostQuitMessage,
        RegisterClassW, RegisterWindowMessageW, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, SetCursor, SetForegroundWindow, SetTimer,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, TPM_RIGHTBUTTON, TrackPopupMenu,
        TranslateMessage, ULW_ALPHA, UpdateLayeredWindow, WM_CHAR, WM_CLOSE, WM_COMMAND,
        WM_DESTROY, WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_RBUTTONUP,
        WM_SETCURSOR, WM_TIMER, WNDCLASSW, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
        WS_EX_TRANSPARENT, WS_POPUP,
    };

    use crate::config::ClientConfig;
    use crate::hotkeys::{self, HotkeyHandle};
    use crate::i18n::{self, t, t_fmt};
    use crate::proto::orb::relay::v1::{
        AlertKind, ClientPacket, FleetComms, ProfileDecision, client_packet,
    };
    use crate::settings_link::{OverlayEnd, UiCommand};
    use crate::state::{
        LinkStatus, SharedHudState, SharedTelemetryProfile, decide_profile, now_ms,
        set_local_blacklist,
    };
    use crate::store::Store;
    use crate::store::settings::{self, OVERLAY_OPACITY_MIN, OverlayGroup};
    use crate::tray;
    use crate::win32_overlay;

    const OVERLAY_CLASS: &str = "OrbWin32OverlayClass";
    const WM_TRAYICON: u32 = 0x8001;
    const WM_DPICHANGED: u32 = 0x02E0;
    const TIMER_TICK: usize = 1;

    const MENU_OPEN_CLIENT: usize = 1;
    const MENU_TOGGLE_OVERLAY: usize = 2;
    const MENU_TOGGLE_LOCK: usize = 3;
    const MENU_RESET_OVERLAY: usize = 4;
    const MENU_EXIT: usize = 5;

    #[derive(Clone, Copy)]
    struct ButtonHit {
        rect: (i32, i32, i32, i32),
        action: BtnAction,
    }

    #[derive(Clone, Copy)]
    enum BtnAction {
        Help,
        Ack,
        Hide,
        Settings,
        ChatInput,
        SendChat,
    }

    /// Dedicated exit code returned by `--settings` when the user clicks "Quit ORB".
    pub const EXIT_QUIT_ALL: i32 = 42;

    struct DaemonState {
        hud_state: SharedHudState,
        profile: SharedTelemetryProfile,
        store: Arc<Mutex<Store>>,
        /// The effective config: `db` with the env overrides on top.
        config: ClientConfig,
        /// What the DB held at the last read.
        db: ClientConfig,
        hotkeys: HotkeyHandle,
        relay_tx: mpsc::Sender<ClientPacket>,
        relay_token_tx: watch::Sender<String>,
        relay_addr_tx: watch::Sender<String>,
        sc_target_tx: watch::Sender<(String, bool)>,
        passphrase_tx: mpsc::UnboundedSender<String>,
        overlay: OverlayGroup,
        hwnd: HWND,
        hicon: windows_sys::Win32::UI::WindowsAndMessaging::HICON,
        hicon_owned: bool,
        taskbar_created_msg: u32,
        dpi_scale: f32,
        last_interactive: bool,
        last_visible: bool,
        prev_foreground: HWND,
        last_render_hash: Option<u64>,
        last_db_mtime: Option<SystemTime>,
        last_pending_uri_ms: Option<u64>,
        last_render: Instant,
        buttons: Vec<ButtonHit>,
        dragging: bool,
        drag_offset: (i32, i32),
        chat_draft: String,
        chat_focused: bool,
        settings_child: Option<std::process::Child>,
        settings_link: Option<OverlayEnd>,
        icon_rgba: Option<(u32, u32, Vec<u8>)>,
        font_ui: HFONT,
        font_ui_sm: HFONT,
        font_ui_bold: HFONT,
        font_mono: HFONT,
        font_mono_sm: HFONT,
        open_settings_flag: Arc<AtomicBool>,
    }

    static mut STATE_PTR: *mut DaemonState = std::ptr::null_mut();

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    const fn rgb(r: u8, g: u8, b: u8) -> COLORREF {
        (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
    }

    unsafe fn make_font(name: &str, px: i32, weight: i32) -> HFONT {
        let wide = to_wide(name);
        unsafe {
            CreateFontW(
                -px,
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                0,
                0,
                0,
                4, // CLEARTYPE/ANTIALIASED
                0,
                wide.as_ptr(),
            )
        }
    }

    /// Returns `false` when ORB already runs in this Windows session, and asks it to open its settings.
    pub fn claim_single_instance() -> bool {
        let first = claim_mutex("Local\\OrbClientSingleInstance");
        if !first {
            unsafe {
                let hwnd = FindWindowW(to_wide(OVERLAY_CLASS).as_ptr(), std::ptr::null());
                if !hwnd.is_null() {
                    // Same as a click on the tray icon.
                    PostMessageW(hwnd, WM_TRAYICON, 0, WM_LBUTTONUP as LPARAM);
                }
            }
        }
        first
    }

    /// The handle is never closed: Windows frees the name when the process ends.
    fn claim_mutex(name: &str) -> bool {
        let err = unsafe {
            CreateMutexW(std::ptr::null(), 0, to_wide(name).as_ptr());
            GetLastError()
        };
        // Access denied: the running instance was started as administrator.
        !matches!(err, ERROR_ALREADY_EXISTS | ERROR_ACCESS_DENIED)
    }

    fn reload_settings(st: &mut DaemonState) {
        let g = st.store.lock().unwrap();
        if let Ok(ov) = settings::get_overlay(&g) {
            st.overlay = ov;
        }
        if let Ok(general) = settings::get_general(&g) {
            i18n::set_locale(if general.lang == "it" {
                i18n::Locale::It
            } else {
                i18n::Locale::En
            });
        }
        if let Ok(t) = settings::get_telemetry(&g) {
            set_local_blacklist(&st.hud_state, &st.profile, t.disabled_fields, t.disabled_categories);
        }
        let old_db = st.db.clone();
        st.db.load_db(&g);
        let old = st.config.clone();
        st.config.apply_saved_changes(&old_db, &st.db);
        if st.config.server_grpc_addr != old.server_grpc_addr {
            let _ = st.relay_addr_tx.send(st.config.server_grpc_addr.clone());
        }
        if st.config.sc_grpc_addr != old.sc_grpc_addr || st.config.mock_sc != old.mock_sc {
            let _ = st.sc_target_tx.send((st.config.sc_grpc_addr.clone(), st.config.mock_sc));
        }
        if st.config.hotkeys != old.hotkeys {
            st.hotkeys.apply(st.config.hotkeys.clone());
        }
        if st.config.auth_token != old.auth_token {
            let _ = st.relay_token_tx.send(st.config.auth_token.clone());
        }
        if st.config.sc_passphrase != old.sc_passphrase
            && let Some(p) = st.config.sc_passphrase.clone()
        {
            let _ = st.passphrase_tx.send(p);
        }
        let pending_uri_ms = crate::uri_link::load_pending_connect(&g).map(|p| p.created_at_ms);
        let open_for_uri =
            crate::uri_link::is_new_pending(st.last_pending_uri_ms, pending_uri_ms);
        st.last_pending_uri_ms = pending_uri_ms;
        drop(g);
        st.last_render_hash = None;
        unsafe { refresh_tray_tooltip(st.hwnd) };
        if open_for_uri {
            spawn_settings_window(st);
        }
    }

    unsafe fn refresh_tray_tooltip(hwnd: HWND) {
        let mut nid: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
        nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        nid.hWnd = hwnd;
        nid.uID = 1;
        nid.uFlags = NIF_TIP;
        tray::fill_tooltip(&mut nid.szTip);
        unsafe { Shell_NotifyIconW(NIM_MODIFY, &nid) };
    }

    unsafe fn add_tray_icon(hwnd: HWND, hicon: windows_sys::Win32::UI::WindowsAndMessaging::HICON) {
        let mut nid: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
        nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        nid.hWnd = hwnd;
        nid.uID = 1;
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        nid.uCallbackMessage = WM_TRAYICON;
        nid.hIcon = hicon;
        tray::fill_tooltip(&mut nid.szTip);
        unsafe { Shell_NotifyIconW(NIM_ADD, &nid) };
    }

    unsafe fn remove_tray_icon(hwnd: HWND) {
        let mut nid: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
        nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        nid.hWnd = hwnd;
        nid.uID = 1;
        unsafe { Shell_NotifyIconW(NIM_DELETE, &nid) };
    }

    fn spawn_settings_window(st: &mut DaemonState) {
        // Reap finished child first.
        if let Some(child) = st.settings_child.as_mut() {
            match child.try_wait() {
                Ok(None) => {
                    // Already running — bring it to front by title.
                    if let Some(hwnd) =
                        win32_overlay::find_window_by_title(t("window.title_settings"))
                    {
                        win32_overlay::show_and_focus_window(hwnd);
                    }
                    return;
                }
                _ => {
                    st.settings_child = None;
                }
            }
        }
        if let Ok(exe) = std::env::current_exe() {
            let mut cmd = std::process::Command::new(exe);
            cmd.arg("--settings");
            cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped());
            if let Ok(mut child) = cmd.spawn() {
                st.settings_link = OverlayEnd::new(&mut child);
                st.settings_child = Some(child);
            }
        }
    }

    /// Runs what the settings window asked for and shows it the current state.
    fn sync_settings_window(st: &mut DaemonState) {
        let Some(link) = st.settings_link.as_mut() else { return };
        while let Some(cmd) = link.next_command() {
            match cmd {
                UiCommand::Overlay { visible, interactive } => {
                    let mut g = st.hud_state.lock().unwrap();
                    g.visible = visible;
                    g.interactive = interactive;
                    if !interactive {
                        st.chat_focused = false;
                    }
                }
                UiCommand::DecideProfile { revision, approved } => {
                    // A newer profile may have arrived while the pilot was still reading this one.
                    let still_pending = st
                        .hud_state
                        .lock()
                        .unwrap()
                        .pending_profile
                        .as_ref()
                        .is_some_and(|p| p.revision == revision);
                    if still_pending && decide_profile(&st.hud_state, &st.profile, approved).is_some() {
                        let _ = st.relay_tx.try_send(ClientPacket {
                            timestamp_ms: now_ms(),
                            payload: Some(client_packet::Payload::Decision(ProfileDecision {
                                revision,
                                approved,
                            })),
                        });
                    }
                }
                UiCommand::MuteHotkeys(muted) => {
                    st.hotkeys.set_muted(muted);
                }
            }
        }
        link.publish(&st.hud_state);
    }

    /// Reliably transfer foreground focus even when a fullscreen/borderless game owns focus.
    unsafe fn focus_window(target: HWND) {
        let fg = unsafe { GetForegroundWindow() };
        let fg_tid = if fg.is_null() {
            0
        } else {
            unsafe { GetWindowThreadProcessId(fg, std::ptr::null_mut()) }
        };
        let cur_tid = unsafe { GetCurrentThreadId() };
        let attached = fg_tid != 0 && fg_tid != cur_tid
            && unsafe { AttachThreadInput(cur_tid, fg_tid, 1) } != 0;
        unsafe {
            BringWindowToTop(target);
            SetForegroundWindow(target);
        }
        if attached {
            unsafe { AttachThreadInput(cur_tid, fg_tid, 0) };
        }
    }

    fn apply_click_through(hwnd: HWND, click_through: bool) {
        unsafe {
            let mut ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            ex |= (WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TOOLWINDOW) as isize;
            if click_through {
                ex |= WS_EX_TRANSPARENT as isize;
            } else {
                ex &= !(WS_EX_TRANSPARENT as isize);
            }
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }

    fn send_comms(st: &DaemonState, kind: AlertKind, msg: String, target_id: String, ship: String) {
        if st.profile.read().unwrap().is_comms_disabled() {
            return;
        }
        let _ = st.relay_tx.try_send(ClientPacket {
            timestamp_ms: now_ms(),
            payload: Some(client_packet::Payload::Comms(FleetComms {
                kind: kind as i32,
                message: msg,
                target_alert_id: target_id,
                ship_name: ship,
            })),
        });
    }

    fn status_rgb(s: &LinkStatus) -> (u8, u8, u8) {
        match s {
            LinkStatus::Connected => (52, 211, 153),
            LinkStatus::Connecting | LinkStatus::Unauthenticated => (245, 158, 11),
            LinkStatus::Disconnected => (100, 116, 139),
            LinkStatus::Error(_) => (239, 68, 68),
        }
    }

    fn gauge_rgb(frac: f32) -> (u8, u8, u8) {
        if frac >= 0.55 {
            (52, 211, 153)
        } else if frac >= 0.25 {
            (245, 158, 11)
        } else {
            (239, 68, 68)
        }
    }

    /// Paint a rounded rectangle + optional text + gauges straight into a
    /// premultiplied 32-bpp BGRA DIB and push via `UpdateLayeredWindow`.
    unsafe fn render_overlay(st: &mut DaemonState) {
        let (visible, interactive, free_text_restricted, sc_status, relay_status, online_pilots, shard_status, telemetry, alerts, notice) = {
            let g = st.hud_state.lock().unwrap();
            (
                g.visible,
                g.interactive,
                g.free_text_restricted,
                g.sc_status.clone(),
                g.relay_status.clone(),
                g.online_pilots,
                g.shard_status.clone(),
                g.telemetry.clone(),
                g.visible_alerts(g.interactive, if st.overlay.compact { 2 } else { 4 }),
                // The settings window is where a pushed profile is approved, so point there.
                g.pending_profile
                    .as_ref()
                    .map(|p| t_fmt("consent.title", &[&p.revision.to_string()]))
                    .or_else(|| g.last_notice.clone()),
            )
        };

        if free_text_restricted {
            st.chat_focused = false;
        }

        let effective_visible =
            visible || (st.overlay.auto_show_on_alert && !alerts.is_empty());

        if !effective_visible {
            if st.last_visible {
                unsafe { ShowWindow(st.hwnd, SW_HIDE) };
                st.last_visible = false;
            }
            return;
        }

        if !st.last_visible {
            unsafe { ShowWindow(st.hwnd, SW_SHOWNOACTIVATE) };
            st.last_visible = true;
        }

        if st.last_interactive != interactive {
            apply_click_through(st.hwnd, !interactive);
            if interactive {
                let fg = unsafe { GetForegroundWindow() };
                if !fg.is_null() && fg != st.hwnd {
                    st.prev_foreground = fg;
                }
                unsafe { focus_window(st.hwnd) };
            } else if !st.prev_foreground.is_null() {
                unsafe { focus_window(st.prev_foreground) };
                st.prev_foreground = std::ptr::null_mut();
            }
            st.last_interactive = interactive;
            st.last_render_hash = None;
        }

        let show_hotkey_warn = hotkeys::has_sc_f_key_overlap(&st.config.hotkeys);
        let show_relay_warn = st.config.auth_token.trim().is_empty()
            || matches!(relay_status, LinkStatus::Unauthenticated);
        let show_wrong_shard = !shard_status.target_label.is_empty() && !shard_status.on_target;

        let mut hasher = DefaultHasher::new();
        visible.hash(&mut hasher);
        interactive.hash(&mut hasher);
        free_text_restricted.hash(&mut hasher);
        show_hotkey_warn.hash(&mut hasher);
        show_relay_warn.hash(&mut hasher);
        show_wrong_shard.hash(&mut hasher);
        shard_status.current_label.hash(&mut hasher);
        shard_status.current_region.hash(&mut hasher);
        shard_status.target_label.hash(&mut hasher);
        shard_status.target_region.hash(&mut hasher);
        shard_status.on_target.hash(&mut hasher);
        shard_status.join_callsigns.hash(&mut hasher);
        st.config.hotkeys.toggle_hud.hash(&mut hasher);
        st.config.hotkeys.toggle_interact.hash(&mut hasher);
        st.config.hotkeys.call_for_help.hash(&mut hasher);
        st.config.hotkeys.ack_alert.hash(&mut hasher);
        st.config.hotkeys.toggle_settings.hash(&mut hasher);
        format!("{sc_status:?}").hash(&mut hasher);
        format!("{relay_status:?}").hash(&mut hasher);
        online_pilots.hash(&mut hasher);
        telemetry.ship_name.hash(&mut hasher);
        telemetry.master_mode.hash(&mut hasher);
        telemetry.health.to_bits().hash(&mut hasher);
        telemetry.shield_level.to_bits().hash(&mut hasher);
        telemetry.speed.to_bits().hash(&mut hasher);
        telemetry.altitude.to_bits().hash(&mut hasher);
        telemetry.location.hash(&mut hasher);
        telemetry.contract_title.hash(&mut hasher);
        for a in &alerts {
            a.alert_id.hash(&mut hasher);
            a.acked_by.len().hash(&mut hasher);
            a.self_acked_at.is_some().hash(&mut hasher);
            a.sender.hash(&mut hasher);
            a.message.hash(&mut hasher);
        }
        notice.hash(&mut hasher);
        st.overlay.w.hash(&mut hasher);
        st.overlay.opacity.to_bits().hash(&mut hasher);
        st.overlay.compact.hash(&mut hasher);
        st.overlay.debug_line.hash(&mut hasher);
        if st.overlay.debug_line {
            st.overlay.x.hash(&mut hasher);
            st.overlay.y.hash(&mut hasher);
        }
        st.chat_draft.hash(&mut hasher);
        st.chat_focused.hash(&mut hasher);
        let render_hash = hasher.finish();
        if st.last_render_hash == Some(render_hash) {
            return;
        }

        let scale = st.dpi_scale.max(1.0);
        let s = |v: i32| -> i32 { (v as f32 * scale).round() as i32 };
        let compact = st.overlay.compact;
        let w: i32 = s(st.overlay.w.clamp(340, 620) as i32);
        let pad: i32 = s(12);

        // Calculate exact content height dynamically in physical DPI pixels.
        let mut h: i32 = s(10 + 22 + 8); // top pad + header + divider
        if show_hotkey_warn {
            h += s(26);
        }
        if show_relay_warn {
            h += s(40);
        }
        if show_wrong_shard {
            h += s(40);
        }
        if !telemetry.ship_name.is_empty() {
            h += s(22); // ship name row
            if compact {
                h += s(20); // compact single stat line
            } else {
                h += s(26 + 22); // gauge bars + SPD/ALT
                if !telemetry.location.is_empty() || !telemetry.contract_title.is_empty() {
                    h += s(20);
                }
            }
        } else {
            h += s(22);
        }
        if notice.is_some() {
            h += s(22);
        }
        if !alerts.is_empty() {
            h += s(10) + alerts.len() as i32 * s(24);
        }
        if interactive {
            h += if free_text_restricted {
                s(12 + 30) // divider + buttons row
            } else {
                s(12 + 30 + 30) // divider + buttons row + chat input row
            };
        }
        if st.overlay.debug_line {
            h += s(20);
        }
        h += s(10); // bottom pad

        st.buttons.clear();

        unsafe {
            let hdc_mem = CreateCompatibleDC(std::ptr::null_mut());
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h, // top-down
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    biSizeImage: 0,
                    biXPelsPerMeter: 0,
                    biYPelsPerMeter: 0,
                    biClrUsed: 0,
                    biClrImportant: 0,
                },
                bmiColors: [std::mem::zeroed(); 1],
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let hbmp = CreateDIBSection(hdc_mem, &bmi, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
            if hbmp.is_null() || bits.is_null() {
                DeleteDC(hdc_mem);
                return;
            }
            let old_bmp = SelectObject(hdc_mem, hbmp as HGDIOBJ);
            let pixels = std::slice::from_raw_parts_mut(bits as *mut u8, (w * h * 4) as usize);
            pixels.fill(0);

            // Fill crisp rounded panel directly in the RGBA buffer (true per-pixel alpha!).
            let panel_alpha = (st.overlay.opacity.clamp(OVERLAY_OPACITY_MIN, 1.0) * 238.0).round() as u8;
            let (bg_r, bg_g, bg_b) = if interactive { (16u8, 19u8, 25u8) } else { (12u8, 14u8, 19u8) };
            let (br_r, br_g, br_b, br_a) = if interactive {
                (56u8, 189u8, 248u8, 150u8)
            } else {
                (255u8, 255u8, 255u8, 36u8)
            };
            paint_rounded_panel(pixels, w, h, 10.0 * scale, (bg_r, bg_g, bg_b, panel_alpha), (br_r, br_g, br_b, br_a));

            // Blit embedded ORB icon in header at native DPI resolution.
            if let Some((iw, ih, ref rgba)) = st.icon_rgba {
                blit_icon(pixels, w, h, rgba, iw, ih, pad, s(11), s(18), s(18));
            }

            SetBkMode(hdc_mem, TRANSPARENT as i32);

            let draw_text = |text: &str, x: i32, y: i32, rw: i32, rh: i32, font: HFONT, col: COLORREF| {
                SelectObject(hdc_mem, font as HGDIOBJ);
                SetTextColor(hdc_mem, col);
                let wide = to_wide(text);
                let mut rc = RECT { left: x, top: y, right: x + rw, bottom: y + rh };
                DrawTextW(
                    hdc_mem,
                    wide.as_ptr(),
                    -1,
                    &mut rc,
                    0x0000_0020 | 0x0000_0004 | 0x0000_0800 | 0x0000_8000, // SINGLELINE | VCENTER | NOPREFIX | END_ELLIPSIS
                );
            };

            let fill_rect_solid = |x: i32, y: i32, rw: i32, rh: i32, col: COLORREF| {
                let brush = CreateSolidBrush(col);
                let rc = RECT { left: x, top: y, right: x + rw, bottom: y + rh };
                FillRect(hdc_mem, &rc, brush);
                DeleteObject(brush as HGDIOBJ);
            };

            let fill_circle = |cx: i32, cy: i32, r: i32, col: COLORREF| {
                let brush = CreateSolidBrush(col);
                let pen = CreatePen(PS_SOLID, 0, col);
                let old_b = SelectObject(hdc_mem, brush as HGDIOBJ);
                let old_p = SelectObject(hdc_mem, pen as HGDIOBJ);
                Ellipse(hdc_mem, cx - r, cy - r, cx + r, cy + r);
                SelectObject(hdc_mem, old_b);
                SelectObject(hdc_mem, old_p);
                DeleteObject(brush as HGDIOBJ);
                DeleteObject(pen as HGDIOBJ);
            };

            // Header row.
            let mut y = s(10);
            draw_text("ORB", pad + s(24), y, s(42), s(20), st.font_ui_bold, rgb(241, 245, 249));
            let (sr, sg, sb) = status_rgb(&sc_status);
            fill_circle(pad + s(66), y + s(10), s(3).max(2), rgb(sr, sg, sb));
            draw_text("SC", pad + s(73), y, s(24), s(20), st.font_mono_sm, rgb(148, 163, 184));
            let (rr, rg, rb) = status_rgb(&relay_status);
            fill_circle(pad + s(99), y + s(10), s(3).max(2), rgb(rr, rg, rb));
            draw_text("RLY", pad + s(106), y, s(30), s(20), st.font_mono_sm, rgb(148, 163, 184));
            draw_text(&format!("{online_pilots}"), pad + s(137), y, s(26), s(20), st.font_mono_sm, rgb(148, 163, 184));

            if !shard_status.current_label.is_empty() {
                let shd_txt = if !shard_status.target_label.is_empty() && shard_status.on_target {
                    format!("SHD {} OK", shard_status.current_label)
                } else {
                    format!("SHD {}", shard_status.current_label)
                };
                let (sc_r, sc_g, sc_b, sf_r, sf_g, sf_b) = if show_wrong_shard {
                    (252u8, 165u8, 165u8, 58u8, 18u8, 22u8)
                } else if !shard_status.target_label.is_empty() && shard_status.on_target {
                    (52u8, 211u8, 153u8, 14u8, 46u8, 36u8)
                } else {
                    (56u8, 189u8, 248u8, 14u8, 42u8, 60u8)
                };
                let sw = s((shd_txt.len() as i32 * 6 + 12).clamp(44, 78));
                let sx = pad + s(162);
                stamp_round_box(pixels, w, h, sx, y + s(2), sw, s(16), 5.0 * scale, (sf_r, sf_g, sf_b, 220), (sc_r, sc_g, sc_b, 150));
                draw_text(&shd_txt, sx + s(6), y + s(2), sw - s(8), s(16), st.font_mono_sm, rgb(sc_r, sc_g, sc_b));
            }

            // Mode badge on right.
            let mode_txt = if interactive {
                t_fmt("overlay.mode_interact", &[&st.config.hotkeys.toggle_interact])
            } else {
                t_fmt("overlay.mode_locked", &[&st.config.hotkeys.toggle_interact])
            };
            let badge_w = s((mode_txt.len() as i32 * 7 + 16).min(156));
            let bx = w - pad - badge_w;
            let (bc_r, bc_g, bc_b) = if interactive { (245u8, 158u8, 11u8) } else { (100u8, 116u8, 139u8) };
            let (bf_r, bf_g, bf_b, bf_a) = if interactive { (48u8, 32u8, 10u8, 200u8) } else { (28u8, 32u8, 42u8, 190u8) };
            stamp_round_box(pixels, w, h, bx, y + s(1), badge_w, s(18), 6.0 * scale, (bf_r, bf_g, bf_b, bf_a), (bc_r, bc_g, bc_b, 140));
            draw_text(&mode_txt, bx + s(8), y + s(1), badge_w - s(12), s(18), st.font_mono_sm, rgb(bc_r, bc_g, bc_b));

            // Divider.
            y += s(25);
            fill_rect_solid(pad, y, w - pad * 2, s(1).max(1), rgb(32, 37, 48));
            y += s(7);

            // Compact single-line reminder when client settings need attention.
            if show_hotkey_warn {
                let bh = s(21);
                stamp_round_box(
                    pixels,
                    w,
                    h,
                    pad,
                    y,
                    w - pad * 2,
                    bh,
                    5.0 * scale,
                    (58, 18, 22, 235),
                    (239, 68, 68, 190),
                );
                let line = format!("! {}", t("overlay.warn_hotkeys_body"));
                draw_text(&line, pad + s(8), y + s(3), w - pad * 2 - s(16), s(15), st.font_ui_sm, rgb(252, 165, 165));
                if interactive {
                    st.buttons.push(ButtonHit {
                        rect: (pad, y, w - pad, y + bh),
                        action: BtnAction::Settings,
                    });
                }
                y += s(26);
            }

            if show_relay_warn {
                let bh = s(34);
                stamp_round_box(
                    pixels,
                    w,
                    h,
                    pad,
                    y,
                    w - pad * 2,
                    bh,
                    6.0 * scale,
                    (52, 34, 10, 235),
                    (245, 158, 11, 200),
                );
                let title = format!("! {}", t("overlay.warn_relay_title"));
                let body = t_fmt("overlay.warn_relay_body", &[&st.config.hotkeys.toggle_settings]);
                draw_text(&title, pad + s(8), y + s(2), w - pad * 2 - s(16), s(15), st.font_ui_bold, rgb(253, 224, 71));
                draw_text(&body, pad + s(8), y + s(16), w - pad * 2 - s(16), s(15), st.font_ui_sm, rgb(241, 245, 249));
                if interactive {
                    st.buttons.push(ButtonHit {
                        rect: (pad, y, w - pad, y + bh),
                        action: BtnAction::Settings,
                    });
                }
                y += s(40);
            }

            if show_wrong_shard {
                let bh = s(34);
                stamp_round_box(
                    pixels,
                    w,
                    h,
                    pad,
                    y,
                    w - pad * 2,
                    bh,
                    6.0 * scale,
                    (58, 18, 22, 235),
                    (239, 68, 68, 210),
                );
                let target_desc = if shard_status.target_region.is_empty() {
                    shard_status.target_label.clone()
                } else {
                    format!("{} ({})", shard_status.target_label, shard_status.target_region)
                };
                let title = format!("! {}", t_fmt("overlay.wrong_shard_title", &[&target_desc]));
                let body = if shard_status.join_callsigns.is_empty() {
                    t_fmt("overlay.wrong_shard_hint", &[&target_desc])
                } else {
                    t_fmt("overlay.wrong_shard_join", &[&shard_status.join_callsigns.join(", ")])
                };
                draw_text(&title, pad + s(8), y + s(2), w - pad * 2 - s(16), s(15), st.font_ui_bold, rgb(252, 165, 165));
                draw_text(&body, pad + s(8), y + s(16), w - pad * 2 - s(16), s(15), st.font_ui_sm, rgb(241, 245, 249));
                y += s(40);
            }

            // Telemetry section.
            if !telemetry.ship_name.is_empty() {
                draw_text(&telemetry.ship_name, pad, y, w - pad * 2 - s(70), s(20), st.font_ui_bold, rgb(241, 245, 249));
                if !telemetry.master_mode.is_empty() {
                    let mw = s((telemetry.master_mode.len() as i32 * 7 + 14).max(40));
                    let mx = w - pad - mw;
                    stamp_round_box(pixels, w, h, mx, y + s(1), mw, s(17), 5.0 * scale, (14, 42, 60, 220), (56, 189, 248, 150));
                    draw_text(&telemetry.master_mode, mx + s(7), y + s(1), mw - s(10), s(17), st.font_mono_sm, rgb(56, 189, 248));
                }
                y += s(23);

                let hull_f = (telemetry.health / 100.0).clamp(0.0, 1.0);
                let shld_f = telemetry.shield_level.clamp(0.0, 1.0);

                if compact {
                    let (hr, hg, hb) = gauge_rgb(hull_f);
                    let (qr, qg, qb) = gauge_rgb(shld_f);
                    draw_text(&format!("HULL {:.0}%", telemetry.health), pad, y, s(82), s(18), st.font_mono_sm, rgb(hr, hg, hb));
                    draw_text(&format!("SHLD {:.0}%", shld_f * 100.0), pad + s(84), y, s(82), s(18), st.font_mono_sm, rgb(qr, qg, qb));
                    draw_text(&format!("SPD {:.0}", telemetry.speed), pad + s(170), y, s(76), s(18), st.font_mono_sm, rgb(241, 245, 249));
                    draw_text(&format!("ALT {:.0}m", telemetry.altitude), pad + s(248), y, s(90), s(18), st.font_mono_sm, rgb(148, 163, 184));
                    y += s(20);
                } else {
                    let half = (w - pad * 2 - s(12)) / 2;
                    for (idx, (label, frac)) in [("HULL", hull_f), ("SHLD", shld_f)].iter().enumerate() {
                        let gx = pad + idx as i32 * (half + s(12));
                        let (gr, gg, gb) = gauge_rgb(*frac);
                        draw_text(label, gx, y, s(50), s(14), st.font_ui_sm, rgb(100, 116, 139));
                        draw_text(&format!("{:.0}%", frac * 100.0), gx + half - s(38), y, s(38), s(14), st.font_mono_sm, rgb(gr, gg, gb));
                        stamp_round_box(pixels, w, h, gx, y + s(17), half, s(5), 2.5 * scale, (28, 33, 44, 230), (0, 0, 0, 0));
                        let fw = ((half as f32) * frac.clamp(0.0, 1.0)).round() as i32;
                        if fw > 2 {
                            stamp_round_box(pixels, w, h, gx, y + s(17), fw, s(5), 2.5 * scale, (gr, gg, gb, 255), (0, 0, 0, 0));
                        }
                    }
                    y += s(27);

                    draw_text("SPD", pad, y, s(28), s(18), st.font_ui_sm, rgb(100, 116, 139));
                    draw_text(&format!("{:.0} m/s", telemetry.speed), pad + s(30), y, s(95), s(18), st.font_mono, rgb(241, 245, 249));
                    draw_text("ALT", pad + s(135), y, s(28), s(18), st.font_ui_sm, rgb(100, 116, 139));
                    draw_text(&format!("{:.0} m", telemetry.altitude), pad + s(165), y, s(100), s(18), st.font_mono, rgb(148, 163, 184));
                    y += s(21);

                    if !telemetry.location.is_empty() || !telemetry.contract_title.is_empty() {
                        let mut parts = Vec::new();
                        if !telemetry.location.is_empty() {
                            parts.push(telemetry.location.as_str());
                        }
                        if !telemetry.contract_title.is_empty() {
                            parts.push(telemetry.contract_title.as_str());
                        }
                        draw_text(&parts.join("  ·  "), pad, y, w - pad * 2, s(18), st.font_ui_sm, rgb(100, 116, 139));
                        y += s(20);
                    }
                }
            } else if sc_status == LinkStatus::Connected {
                let label = if !telemetry.location.is_empty() {
                    telemetry.location.as_str()
                } else {
                    "On Foot"
                };
                draw_text(label, pad, y, w - pad * 2 - s(70), s(18), st.font_ui_sm, rgb(226, 232, 240));
                let hp_f = (telemetry.health / 100.0).clamp(0.0, 1.0);
                let (hr, hg, hb) = gauge_rgb(hp_f);
                draw_text(
                    &format!("HP {:.0}%", telemetry.health),
                    w - pad - s(64),
                    y,
                    s(64),
                    s(18),
                    st.font_mono_sm,
                    rgb(hr, hg, hb),
                );
                y += s(22);
            } else {
                draw_text(
                    if sc_status == LinkStatus::Unauthenticated {
                        t("overlay.passphrase_required")
                    } else {
                        "Waiting for Star Citizen telemetry..."
                    },
                    pad,
                    y,
                    w - pad * 2,
                    s(18),
                    st.font_ui_sm,
                    rgb(148, 163, 184),
                );
                y += s(22);
            }

            if let Some(ref msg) = notice {
                draw_text(msg, pad, y, w - pad * 2, s(18), st.font_ui_sm, rgb(100, 116, 139));
                y += s(22);
            }

            // Alerts.
            if !alerts.is_empty() {
                y += s(3);
                fill_rect_solid(pad, y, w - pad * 2, s(1).max(1), rgb(32, 37, 48));
                y += s(6);
                for a in &alerts {
                    let (tag, tr, tg, tb) = match a.kind {
                        AlertKind::Help | AlertKind::Sos => (t("overlay.tag_sos"), 239u8, 68u8, 68u8),
                        AlertKind::Ack => (t("overlay.tag_ack"), 52u8, 211u8, 153u8),
                        AlertKind::Contract => (t("overlay.tag_ctr"), 245u8, 158u8, 11u8),
                        _ => (t("overlay.tag_msg"), 56u8, 189u8, 248u8),
                    };
                    let self_acked = a.self_acked_at.is_some();
                    let (br, bg, bb, ba) = if self_acked {
                        (52u8, 211u8, 153u8, 130u8)
                    } else {
                        (tr, tg, tb, 90u8)
                    };
                    let text_col = if self_acked { rgb(148, 163, 184) } else { rgb(226, 232, 240) };
                    let badge = a.ack_badge();
                    let badge_w = if badge.is_some() { s(52) } else { 0 };
                    let line = format!("[{tag}] {}: {}", a.sender, a.message);
                    stamp_round_box(pixels, w, h, pad, y, w - pad * 2, s(20), 5.0 * scale, (24, 28, 36, 200), (br, bg, bb, ba));
                    draw_text(&line, pad + s(7), y, w - pad * 2 - s(14) - badge_w, s(20), st.font_ui_sm, text_col);
                    if let Some(badge) = badge {
                        let badge_col = if self_acked { rgb(52, 211, 153) } else { rgb(148, 163, 184) };
                        draw_text(&badge, w - pad - badge_w, y, badge_w - s(4), s(20), st.font_mono_sm, badge_col);
                    }
                    y += s(24);
                }
            }

            // Interactive action buttons row.
            if interactive {
                y += s(4);
                fill_rect_solid(pad, y, w - pad * 2, s(1).max(1), rgb(32, 37, 48));
                y += s(8);
                let gap = s(6);
                let total_w = w - pad * 2;
                let bw = (total_w - gap * 3) / 4;
                let bh = s(24);
                let items = [
                    (t_fmt("overlay.btn_help", &[&st.config.hotkeys.call_for_help]), (239u8, 68u8, 68u8), BtnAction::Help),
                    (t_fmt("overlay.btn_ack", &[&st.config.hotkeys.ack_alert]), (52u8, 211u8, 153u8), BtnAction::Ack),
                    (t_fmt("overlay.btn_hide", &[&st.config.hotkeys.toggle_hud]), (148u8, 163u8, 184u8), BtnAction::Hide),
                    (t("client.tab_settings").to_string(), (56u8, 189u8, 248u8), BtnAction::Settings),
                ];
                for (i, (label, (cr, cg, cb), action)) in items.iter().enumerate() {
                    let bx = pad + i as i32 * (bw + gap);
                    stamp_round_box(pixels, w, h, bx, y, bw, bh, 5.0 * scale, (14, 16, 21, 235), (*cr, *cg, *cb, 150));
                    draw_text(label, bx + s(6), y, bw - s(8), bh, st.font_mono_sm, rgb(*cr, *cg, *cb));
                    st.buttons.push(ButtonHit {
                        rect: (bx, y, bx + bw, y + bh),
                        action: *action,
                    });
                }
                y += s(28);

                // Fleet chat input box + SEND button (hidden when restricted to viewers only).
                if !free_text_restricted {
                    let send_w = s(64);
                    let input_w = total_w - send_w - gap;
                    let input_h = s(24);
                    let (ib_r, ib_g, ib_b, ib_a) = if st.chat_focused {
                        (56u8, 189u8, 248u8, 210u8)
                    } else {
                        (50u8, 56u8, 70u8, 180u8)
                    };
                    stamp_round_box(pixels, w, h, pad, y, input_w, input_h, 5.0 * scale, (14, 16, 21, 240), (ib_r, ib_g, ib_b, ib_a));
                    let display = if st.chat_draft.is_empty() && !st.chat_focused {
                        t("overlay.hint_message").to_string()
                    } else if st.chat_focused {
                        format!("{}|", st.chat_draft)
                    } else {
                        st.chat_draft.clone()
                    };
                    let text_col = if st.chat_draft.is_empty() && !st.chat_focused {
                        rgb(100, 116, 139)
                    } else {
                        rgb(241, 245, 249)
                    };
                    draw_text(&display, pad + s(8), y, input_w - s(14), input_h, st.font_mono_sm, text_col);
                    st.buttons.push(ButtonHit {
                        rect: (pad, y, pad + input_w, y + input_h),
                        action: BtnAction::ChatInput,
                    });

                    let sx = pad + input_w + gap;
                    stamp_round_box(pixels, w, h, sx, y, send_w, input_h, 5.0 * scale, (14, 42, 60, 235), (56, 189, 248, 165));
                    draw_text(t("overlay.btn_send"), sx + s(8), y, send_w - s(12), input_h, st.font_mono_sm, rgb(56, 189, 248));
                    st.buttons.push(ButtonHit {
                        rect: (sx, y, sx + send_w, y + input_h),
                        action: BtnAction::SendChat,
                    });
                    y += s(28);
                }
            }

            if st.overlay.debug_line {
                let dbg = format!("DBG  {w}x{h} @ ({},{})  dpi:{:.0}%  op:{:.0}%", st.overlay.x, st.overlay.y, scale * 100.0, st.overlay.opacity * 100.0);
                draw_text(&dbg, pad, y, w - pad * 2, s(16), st.font_mono_sm, rgb(100, 116, 139));
            }

            // Re-stamp crisp alpha on GDI-drawn pixels (GDI text leaves alpha=0 on some pixels!).
            fix_gdi_alpha(pixels, w, h, panel_alpha);

            let pt_src = POINT { x: 0, y: 0 };
            let pt_dst = POINT { x: st.overlay.x, y: st.overlay.y };
            let size = SIZE { cx: w, cy: h };
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            UpdateLayeredWindow(
                st.hwnd,
                std::ptr::null_mut(),
                &pt_dst,
                &size,
                hdc_mem,
                &pt_src,
                0,
                &blend,
                ULW_ALPHA,
            );

            SelectObject(hdc_mem, old_bmp);
            DeleteObject(hbmp as HGDIOBJ);
            DeleteDC(hdc_mem);
            st.last_render = Instant::now();
            st.last_render_hash = Some(render_hash);
        }
    }

    /// GDI `DrawTextW` / `Ellipse` writes 0 into the alpha byte on RGB pixels it
    /// touches. Any pixel whose RGB changed from the panel background gets full
    /// opaque alpha (`255`) so text and dots render sharp inside the layered DIB.
    fn fix_gdi_alpha(pixels: &mut [u8], w: i32, h: i32, _panel_alpha: u8) {
        let len = (w * h) as usize;
        for i in 0..len {
            let p = &mut pixels[i * 4..i * 4 + 4];
            if p[3] == 0 && (p[0] | p[1] | p[2]) != 0 {
                p[3] = 255;
            }
        }
    }

    /// Premultiplied alpha rounded panel fill + 1px hairline border.
    fn paint_rounded_panel(
        pixels: &mut [u8],
        w: i32,
        h: i32,
        r: f32,
        fill: (u8, u8, u8, u8),
        border: (u8, u8, u8, u8),
    ) {
        stamp_round_box(pixels, w, h, 0, 0, w, h, r, fill, border);
    }

    #[allow(clippy::too_many_arguments)]
    fn stamp_round_box(
        pixels: &mut [u8],
        buf_w: i32,
        buf_h: i32,
        x0: i32,
        y0: i32,
        rw: i32,
        rh: i32,
        r: f32,
        fill: (u8, u8, u8, u8),
        border: (u8, u8, u8, u8),
    ) {
        let x1 = (x0 + rw).min(buf_w);
        let y1 = (y0 + rh).min(buf_h);
        let sx = x0.max(0);
        let sy = y0.max(0);
        let hw = rw as f32 * 0.5;
        let hh = rh as f32 * 0.5;
        let cx = x0 as f32 + hw;
        let cy = y0 as f32 + hh;
        let rr = r.min(hw).min(hh);

        for y in sy..y1 {
            for x in sx..x1 {
                let dx = (x as f32 + 0.5 - cx).abs() - (hw - rr);
                let dy = (y as f32 + 0.5 - cy).abs() - (hh - rr);
                let dist = (dx.max(0.0).powi(2) + dy.max(0.0).powi(2)).sqrt() + dx.max(dy).min(0.0) - rr;
                if dist <= 0.5 {
                    let coverage = (0.5 - dist).clamp(0.0, 1.0);
                    let is_border = border.3 > 0 && dist > -1.15;
                    let (sr, sg, sb, sa) = if is_border { border } else { fill };
                    let a = (sa as f32 / 255.0) * coverage;
                    let idx = ((y * buf_w + x) * 4) as usize;
                    let dst = &mut pixels[idx..idx + 4];
                    let da = dst[3] as f32 / 255.0;
                    let oa = a + da * (1.0 - a);
                    if oa > 0.0001 {
                        dst[0] = (sb as f32 * a + dst[0] as f32 * (1.0 - a)).round().min(255.0) as u8;
                        dst[1] = (sg as f32 * a + dst[1] as f32 * (1.0 - a)).round().min(255.0) as u8;
                        dst[2] = (sr as f32 * a + dst[2] as f32 * (1.0 - a)).round().min(255.0) as u8;
                        dst[3] = (oa * 255.0).round().min(255.0) as u8;
                    }
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn blit_icon(
        dst: &mut [u8],
        dw: i32,
        dh: i32,
        src: &[u8],
        sw: u32,
        sh: u32,
        dx0: i32,
        dy0: i32,
        tw: i32,
        th: i32,
    ) {
        for y in 0..th {
            let sy = ((y as f32 / th as f32) * sh as f32) as usize;
            let dy = dy0 + y;
            if dy < 0 || dy >= dh {
                continue;
            }
            for x in 0..tw {
                let sx = ((x as f32 / tw as f32) * sw as f32) as usize;
                let dx = dx0 + x;
                if dx < 0 || dx >= dw {
                    continue;
                }
                let si = (sy * sw as usize + sx) * 4;
                if si + 3 >= src.len() {
                    continue;
                }
                let a = src[si + 3] as f32 / 255.0;
                if a <= 0.01 {
                    continue;
                }
                let di = ((dy * dw + dx) * 4) as usize;
                dst[di] = (src[si + 2] as f32 * a + dst[di] as f32 * (1.0 - a)).min(255.0) as u8;
                dst[di + 1] = (src[si + 1] as f32 * a + dst[di + 1] as f32 * (1.0 - a)).min(255.0) as u8;
                dst[di + 2] = (src[si] as f32 * a + dst[di + 2] as f32 * (1.0 - a)).min(255.0) as u8;
                dst[di + 3] = 255;
            }
        }
    }

    unsafe fn show_tray_menu(hwnd: HWND, st: &DaemonState) {
        let (visible, interactive) = {
            let g = st.hud_state.lock().unwrap();
            (g.visible, g.interactive)
        };
        unsafe {
            let menu = CreatePopupMenu();
            if menu.is_null() {
                return;
            }
            let open_s = to_wide(t("tray.open_client"));
            let tog_ov = to_wide(if visible { t("tray.hide_overlay") } else { t("tray.show_overlay") });
            let tog_lk = to_wide(if interactive { t("tray.lock_overlay") } else { t("tray.unlock_overlay") });
            let rst = to_wide(t("tray.reset_overlay"));
            let exit = to_wide(t("tray.exit"));

            AppendMenuW(menu, 0, MENU_OPEN_CLIENT, open_s.as_ptr());
            AppendMenuW(menu, 0x0800, 0, std::ptr::null()); // MF_SEPARATOR
            AppendMenuW(menu, 0, MENU_TOGGLE_OVERLAY, tog_ov.as_ptr());
            AppendMenuW(menu, 0, MENU_TOGGLE_LOCK, tog_lk.as_ptr());
            AppendMenuW(menu, 0, MENU_RESET_OVERLAY, rst.as_ptr());
            AppendMenuW(menu, 0x0800, 0, std::ptr::null());
            AppendMenuW(menu, 0, MENU_EXIT, exit.as_ptr());

            let mut pt = POINT { x: 0, y: 0 };
            GetCursorPos(&mut pt);
            SetForegroundWindow(hwnd);
            TrackPopupMenu(menu, TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, std::ptr::null());
            DestroyMenu(menu);
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let st_ptr = unsafe { STATE_PTR };
        if st_ptr.is_null() {
            return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) };
        }
        let st = unsafe { &mut *st_ptr };

        if st.taskbar_created_msg != 0 && msg == st.taskbar_created_msg {
            unsafe { add_tray_icon(hwnd, st.hicon) };
            return 0;
        }

        match msg {
            WM_TIMER if wparam == TIMER_TICK => {
                // Check if the `--settings` child exited with EXIT_QUIT_ALL (42).
                if let Some(child) = st.settings_child.as_mut()
                    && let Ok(Some(status)) = child.try_wait()
                {
                    st.settings_child = None;
                    st.settings_link = None;
                    // Ensure global hotkeys are never left muted if the
                    // settings window was closed mid-capture.
                    st.hotkeys.set_muted(false);
                    if status.code() == Some(EXIT_QUIT_ALL) {
                        unsafe {
                            remove_tray_icon(hwnd);
                            DestroyWindow(hwnd);
                            PostQuitMessage(0);
                        }
                        return 0;
                    }
                }
                // Reload SQLite settings automatically whenever --settings saves changes.
                let cur_mtime = crate::store::db::db_mtime();
                if cur_mtime != st.last_db_mtime {
                    st.last_db_mtime = cur_mtime;
                    reload_settings(st);
                }
                // Check if hotkey requested opening settings.
                if st.open_settings_flag.swap(false, std::sync::atomic::Ordering::Relaxed) {
                    spawn_settings_window(st);
                }
                sync_settings_window(st);
                unsafe { render_overlay(st) };
                0
            }
            WM_TRAYICON => {
                match lparam as u32 {
                    WM_LBUTTONUP => spawn_settings_window(st),
                    WM_RBUTTONUP => unsafe { show_tray_menu(hwnd, st) },
                    _ => {}
                }
                0
            }
            WM_COMMAND => {
                match wparam & 0xFFFF {
                    MENU_OPEN_CLIENT => spawn_settings_window(st),
                    MENU_TOGGLE_OVERLAY => {
                        let mut g = st.hud_state.lock().unwrap();
                        g.visible = !g.visible;
                        drop(g);
                        unsafe { render_overlay(st) };
                    }
                    MENU_TOGGLE_LOCK => {
                        let mut g = st.hud_state.lock().unwrap();
                        g.interactive = !g.interactive;
                        if g.interactive {
                            g.visible = true;
                        } else {
                            st.chat_focused = false;
                        }
                        drop(g);
                        unsafe { render_overlay(st) };
                    }
                    MENU_RESET_OVERLAY => {
                        let (wl, wt, _, _) = win32_overlay::primary_work_area();
                        st.overlay.x = wl + 24;
                        st.overlay.y = wt + 24;
                        let g = st.store.lock().unwrap();
                        let _ = settings::set_overlay(&g, &st.overlay);
                        drop(g);
                        st.hud_state.lock().unwrap().visible = true;
                        st.last_render_hash = None;
                        unsafe { render_overlay(st) };
                    }
                    MENU_EXIT => {
                        unsafe {
                            if let Some(mut c) = st.settings_child.take() {
                                let _ = c.kill();
                            }
                            remove_tray_icon(hwnd);
                            DestroyWindow(hwnd);
                            PostQuitMessage(0);
                        }
                    }
                    _ => {}
                }
                0
            }
            WM_LBUTTONDOWN => {
                let mx = (lparam & 0xFFFF) as i16 as i32;
                let my = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if let Some(hit) = st.buttons.iter().find(|b| {
                    mx >= b.rect.0 && mx <= b.rect.2 && my >= b.rect.1 && my <= b.rect.3
                }) {
                    let action = hit.action;
                    let ship = st.hud_state.lock().unwrap().telemetry.ship_name.clone();
                    match action {
                        BtnAction::Help => crate::relay_client::call_for_help(&st.hud_state, &st.profile, &st.relay_tx),
                        BtnAction::Ack => {
                            let callsign = st.profile.read().unwrap().callsign.clone();
                            let id = st.hud_state.lock().unwrap().latest_unacked_alert_id(&callsign);
                            if let Some(alert_id) = id {
                                st.hud_state.lock().unwrap().mark_acked(&alert_id, &callsign);
                                send_comms(st, AlertKind::Ack, t("common.comms_ack").into(), alert_id, ship);
                            }
                        }
                        BtnAction::Hide => {
                            st.chat_focused = false;
                            st.hud_state.lock().unwrap().visible = false;
                            unsafe { render_overlay(st) };
                        }
                        BtnAction::Settings => spawn_settings_window(st),
                        BtnAction::ChatInput => {
                            if !st.hud_state.lock().unwrap().free_text_restricted {
                                st.chat_focused = true;
                                unsafe { SetForegroundWindow(hwnd) };
                                unsafe { render_overlay(st) };
                            }
                        }
                        BtnAction::SendChat => {
                            let restricted = st.hud_state.lock().unwrap().free_text_restricted;
                            if !restricted {
                                let msg = st.chat_draft.trim().to_string();
                                if !msg.is_empty() {
                                    st.chat_draft.clear();
                                    send_comms(st, AlertKind::Comms, msg, String::new(), ship);
                                }
                            }
                            st.chat_focused = false;
                            unsafe { render_overlay(st) };
                        }
                    }
                } else {
                    if st.chat_focused {
                        st.chat_focused = false;
                        unsafe { render_overlay(st) };
                    }
                    st.dragging = true;
                    st.drag_offset = (mx, my);
                }
                0
            }
            WM_CHAR => {
                if st.chat_focused {
                    let code = wparam as u32;
                    match code {
                        0x08 => {
                            st.chat_draft.pop();
                            unsafe { render_overlay(st) };
                        }
                        0x0D => {
                            let (restricted, ship) = {
                                let g = st.hud_state.lock().unwrap();
                                (g.free_text_restricted, g.telemetry.ship_name.clone())
                            };
                            if !restricted {
                                let msg = st.chat_draft.trim().to_string();
                                if !msg.is_empty() {
                                    st.chat_draft.clear();
                                    send_comms(st, AlertKind::Comms, msg, String::new(), ship);
                                }
                            }
                            st.chat_focused = false;
                            unsafe { render_overlay(st) };
                        }
                        0x1B => {
                            st.chat_focused = false;
                            unsafe { render_overlay(st) };
                        }
                        c if c >= 0x20 => {
                            if let Some(ch) = char::from_u32(c)
                                && st.chat_draft.len() < 180
                            {
                                st.chat_draft.push(ch);
                                unsafe { render_overlay(st) };
                            }
                        }
                        _ => {}
                    }
                }
                0
            }
            WM_KEYDOWN => {
                if st.chat_focused && wparam == 0x1B {
                    st.chat_focused = false;
                    unsafe { render_overlay(st) };
                }
                0
            }
            WM_MOUSEMOVE => {
                if st.dragging {
                    let mut pt = POINT { x: 0, y: 0 };
                    unsafe { GetCursorPos(&mut pt) };
                    st.overlay.x = pt.x - st.drag_offset.0;
                    st.overlay.y = pt.y - st.drag_offset.1;
                    unsafe {
                        SetWindowPos(
                            hwnd,
                            HWND_TOPMOST,
                            st.overlay.x,
                            st.overlay.y,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOACTIVATE,
                        );
                    }
                }
                0
            }
            WM_LBUTTONUP => {
                if st.dragging {
                    st.dragging = false;
                    let mut rc: RECT = unsafe { std::mem::zeroed() };
                    if unsafe { GetWindowRect(hwnd, &mut rc) } != 0 {
                        let work = win32_overlay::monitor_work_area_for((rc.left, rc.top, rc.right, rc.bottom));
                        let clamped = win32_overlay::clamp_to_work_area((rc.left, rc.top, rc.right, rc.bottom), work);
                        st.overlay.x = clamped.0;
                        st.overlay.y = clamped.1;
                        if clamped.0 != rc.left || clamped.1 != rc.top {
                            unsafe {
                                SetWindowPos(
                                    hwnd,
                                    HWND_TOPMOST,
                                    clamped.0,
                                    clamped.1,
                                    0,
                                    0,
                                    SWP_NOSIZE | SWP_NOACTIVATE,
                                );
                            }
                        }
                        let g = st.store.lock().unwrap();
                        let _ = settings::set_overlay(&g, &st.overlay);
                        st.last_render_hash = None;
                    }
                }
                0
            }
            WM_DPICHANGED => {
                let new_dpi = ((wparam >> 16) & 0xFFFF) as u32;
                if new_dpi > 0 {
                    st.dpi_scale = new_dpi as f32 / 96.0;
                    let sf = |px: i32| -> i32 { (px as f32 * st.dpi_scale).round() as i32 };
                    unsafe {
                        DeleteObject(st.font_ui as HGDIOBJ);
                        DeleteObject(st.font_ui_sm as HGDIOBJ);
                        DeleteObject(st.font_ui_bold as HGDIOBJ);
                        DeleteObject(st.font_mono as HGDIOBJ);
                        DeleteObject(st.font_mono_sm as HGDIOBJ);
                        st.font_ui = make_font("Segoe UI", sf(13), FW_NORMAL as i32);
                        st.font_ui_sm = make_font("Segoe UI", sf(11), FW_NORMAL as i32);
                        st.font_ui_bold = make_font("Segoe UI", sf(13), FW_SEMIBOLD as i32);
                        st.font_mono = make_font("Consolas", sf(12), FW_BOLD as i32);
                        st.font_mono_sm = make_font("Consolas", sf(11), FW_NORMAL as i32);
                    }
                }
                if lparam != 0 {
                    let suggested = unsafe { &*(lparam as *const RECT) };
                    st.overlay.x = suggested.left;
                    st.overlay.y = suggested.top;
                }
                st.last_render_hash = None;
                unsafe { render_overlay(st) };
                0
            }
            WM_SETCURSOR => {
                unsafe { SetCursor(LoadCursorW(std::ptr::null_mut(), IDC_ARROW)) };
                1
            }
            WM_CLOSE | WM_DESTROY => {
                unsafe {
                    if let Some(mut c) = st.settings_child.take() {
                        let _ = c.kill();
                    }
                    remove_tray_icon(hwnd);
                    PostQuitMessage(0);
                }
                0
            }
            _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn run(
        config: ClientConfig,
        hud_state: SharedHudState,
        profile: SharedTelemetryProfile,
        store: Arc<Mutex<Store>>,
        hotkeys: HotkeyHandle,
        relay_tx: mpsc::Sender<ClientPacket>,
        relay_token_tx: watch::Sender<String>,
        relay_addr_tx: watch::Sender<String>,
        sc_target_tx: watch::Sender<(String, bool)>,
        passphrase_tx: mpsc::UnboundedSender<String>,
        open_settings_flag: Arc<AtomicBool>,
        open_settings_on_start: bool,
    ) {
        let mut overlay = settings::get_overlay(&store.lock().unwrap()).unwrap_or_default();
        let initial_rect = (
            overlay.x,
            overlay.y,
            overlay.x + overlay.w.max(340) as i32,
            overlay.y + 200,
        );
        let work = win32_overlay::monitor_work_area_for(initial_rect);
        let clamped = win32_overlay::clamp_to_work_area(initial_rect, work);
        overlay.x = clamped.0;
        overlay.y = clamped.1;
        let lang = settings::get_general(&store.lock().unwrap())
            .map(|g| g.lang)
            .unwrap_or_default();
        i18n::set_locale(if lang == "it" { i18n::Locale::It } else { i18n::Locale::En });

        let mut db = ClientConfig::default();
        db.load_db(&store.lock().unwrap());

        let icon_rgba = win32_overlay::load_window_icon().map(|i| (i.width, i.height, i.rgba));

        unsafe {
            // Enable Per-Monitor DPI Awareness v2 so the layered DIB renders at
            // crisp native physical resolution (never stretched/blurry!).
            use windows_sys::Win32::UI::HiDpi::{
                DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, GetDpiForWindow,
                SetProcessDpiAwarenessContext,
            };
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

            let hinst: HINSTANCE = GetModuleHandleW(std::ptr::null());
            let class_name = to_wide(OVERLAY_CLASS);
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinst,
                hIcon: std::ptr::null_mut(),
                hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: class_name.as_ptr(),
            };
            RegisterClassW(&wc);

            let hwnd = CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT,
                class_name.as_ptr(),
                to_wide("ORB Overlay").as_ptr(),
                WS_POPUP,
                overlay.x,
                overlay.y,
                overlay.w.max(340) as i32,
                200,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinst,
                std::ptr::null(),
            );
            if hwnd.is_null() {
                return;
            }

            let dpi = GetDpiForWindow(hwnd);
            let dpi_scale = if dpi > 0 { dpi as f32 / 96.0 } else { 1.0 };
            let sf = |px: i32| -> i32 { (px as f32 * dpi_scale).round() as i32 };

            let (hicon, hicon_owned) = tray::resolve_orb_icon();
            add_tray_icon(hwnd, hicon);
            let tc_msg = RegisterWindowMessageW(to_wide("TaskbarCreated").as_ptr());

            let initial_pending_uri_ms = {
                let g = store.lock().unwrap();
                crate::uri_link::load_pending_connect(&g).map(|p| p.created_at_ms)
            };

            let state = Box::new(DaemonState {
                hud_state,
                profile,
                store,
                config,
                db,
                hotkeys,
                relay_tx,
                relay_token_tx,
                relay_addr_tx,
                sc_target_tx,
                passphrase_tx,
                overlay,
                hwnd,
                hicon,
                hicon_owned,
                taskbar_created_msg: tc_msg,
                dpi_scale,
                last_interactive: false,
                last_visible: false,
                prev_foreground: std::ptr::null_mut(),
                last_render_hash: None,
                last_db_mtime: crate::store::db::db_mtime(),
                last_pending_uri_ms: initial_pending_uri_ms,
                last_render: Instant::now(),
                buttons: Vec::new(),
                dragging: false,
                drag_offset: (0, 0),
                chat_draft: String::new(),
                chat_focused: false,
                settings_child: None,
                settings_link: None,
                icon_rgba,
                font_ui: make_font("Segoe UI", sf(13), FW_NORMAL as i32),
                font_ui_sm: make_font("Segoe UI", sf(11), FW_NORMAL as i32),
                font_ui_bold: make_font("Segoe UI", sf(13), FW_SEMIBOLD as i32),
                font_mono: make_font("Consolas", sf(12), FW_BOLD as i32),
                font_mono_sm: make_font("Consolas", sf(11), FW_NORMAL as i32),
                open_settings_flag,
            });
            STATE_PTR = Box::into_raw(state);

            render_overlay(&mut *STATE_PTR);
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            SetTimer(hwnd, TIMER_TICK, 250, None);

            if open_settings_on_start {
                spawn_settings_window(&mut *STATE_PTR);
            }

            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            if !STATE_PTR.is_null() {
                let boxed = Box::from_raw(STATE_PTR);
                STATE_PTR = std::ptr::null_mut();
                DeleteObject(boxed.font_ui as HGDIOBJ);
                DeleteObject(boxed.font_ui_sm as HGDIOBJ);
                DeleteObject(boxed.font_ui_bold as HGDIOBJ);
                DeleteObject(boxed.font_mono as HGDIOBJ);
                DeleteObject(boxed.font_mono_sm as HGDIOBJ);
                if boxed.hicon_owned {
                    DestroyIcon(boxed.hicon);
                }
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn second_claim_of_the_same_name_fails() {
            let name = format!("Local\\OrbClientTest{}", std::process::id());
            assert!(claim_mutex(&name));
            assert!(!claim_mutex(&name));
        }
    }
}

#[cfg(windows)]
pub use imp::{claim_single_instance, run};
