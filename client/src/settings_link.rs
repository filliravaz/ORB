//! Connects the Windows settings window to the running overlay process.
//!
//! The settings window is a child process (`--settings`), so the two share no
//! memory. They exchange JSON lines over the child's stdin and stdout: the
//! overlay sends a [`LiveState`] whenever it changes, the window sends back
//! [`UiCommand`]s. Saved settings still travel through the database.

use std::io::{BufRead, BufReader, Read, Write};
use std::process::Child;
use std::sync::mpsc::{Receiver, Sender, channel};

use eframe::egui;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::proto::orb::relay::v1::{ClientPacket, TelemetryProfile, client_packet};
use crate::state::{HudState, LinkStatus, SharedHudState, SharedTelemetryProfile};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct LiveState {
    sc_status: LinkStatus,
    sc_auth_error: Option<String>,
    relay_status: LinkStatus,
    server_version: Option<String>,
    online_pilots: u32,
    visible: bool,
    interactive: bool,
    server_profile: TelemetryProfile,
    pending_profile: Option<TelemetryProfile>,
    #[serde(default)]
    failed_hotkeys: Vec<crate::hotkeys::HotkeyRegFailure>,
}

impl LiveState {
    fn of(g: &HudState) -> Self {
        Self {
            sc_status: g.sc_status.clone(),
            sc_auth_error: g.sc_auth_error.clone(),
            relay_status: g.relay_status.clone(),
            server_version: g.server_version.clone(),
            online_pilots: g.online_pilots,
            visible: g.visible,
            interactive: g.interactive,
            server_profile: g.server_profile.clone(),
            pending_profile: g.pending_profile.clone(),
            failed_hotkeys: g.failed_hotkeys.clone(),
        }
    }

    fn apply_to(self, g: &mut HudState) {
        g.sc_status = self.sc_status;
        g.sc_auth_error = self.sc_auth_error;
        g.relay_status = self.relay_status;
        g.server_version = self.server_version;
        g.online_pilots = self.online_pilots;
        g.visible = self.visible;
        g.interactive = self.interactive;
        g.server_profile = self.server_profile;
        g.pending_profile = self.pending_profile;
        g.failed_hotkeys = self.failed_hotkeys;
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum UiCommand {
    Overlay { visible: bool, interactive: bool },
    DecideProfile { revision: u64, approved: bool },
    /// Temporarily suspend/resume global hotkey registration while `--settings`
    /// is recording a new keybind so currently-bound keys aren't swallowed.
    MuteHotkeys(bool),
}

/// Reads JSON lines on a thread until the other process closes the pipe.
fn read_lines<T: DeserializeOwned + Send + 'static>(
    from: impl Read + Send + 'static,
    on_message: impl Fn() + Send + 'static,
) -> Receiver<T> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        for line in BufReader::new(from).lines().map_while(Result::ok) {
            if let Ok(msg) = serde_json::from_str(&line) {
                if tx.send(msg).is_err() {
                    break;
                }
                on_message();
            }
        }
    });
    rx
}

/// Writes on a thread, so a window that stopped reading cannot freeze the overlay.
fn write_lines<T: Serialize + Send + 'static>(mut to: impl Write + Send + 'static) -> Sender<T> {
    let (tx, rx) = channel::<T>();
    std::thread::spawn(move || {
        for msg in rx {
            let Ok(mut line) = serde_json::to_vec(&msg) else { continue };
            line.push(b'\n');
            if to.write_all(&line).and_then(|()| to.flush()).is_err() {
                break;
            }
        }
    });
    tx
}

/// The overlay's end of the link.
pub struct OverlayEnd {
    state_tx: Sender<LiveState>,
    commands: Receiver<UiCommand>,
    last_sent: Option<LiveState>,
}

impl OverlayEnd {
    /// `child` must have been spawned with piped stdin and stdout.
    pub fn new(child: &mut Child) -> Option<Self> {
        Some(Self::over(child.stdout.take()?, child.stdin.take()?))
    }

    fn over(from: impl Read + Send + 'static, to: impl Write + Send + 'static) -> Self {
        Self {
            state_tx: write_lines(to),
            commands: read_lines(from, || {}),
            last_sent: None,
        }
    }

    pub fn next_command(&self) -> Option<UiCommand> {
        self.commands.try_recv().ok()
    }

    pub fn publish(&mut self, hud: &SharedHudState) {
        let state = LiveState::of(&hud.lock().unwrap());
        if self.last_sent.as_ref() != Some(&state) {
            let _ = self.state_tx.send(state.clone());
            self.last_sent = Some(state);
        }
    }
}

/// The settings window's end of the link.
pub struct WindowEnd {
    states: Receiver<LiveState>,
    command_tx: Sender<UiCommand>,
    /// Packets the UI meant for the relay; only profile decisions are forwarded.
    outbound: tokio::sync::mpsc::Receiver<ClientPacket>,
    /// `(visible, interactive)` as the overlay process last knew it.
    overlay: Option<(bool, bool)>,
    /// Last hotkey mute state sent to the overlay process.
    hotkeys_muted: bool,
}

impl WindowEnd {
    pub fn new(ctx: egui::Context, outbound: tokio::sync::mpsc::Receiver<ClientPacket>) -> Self {
        Self::over(std::io::stdin(), std::io::stdout(), move || ctx.request_repaint(), outbound)
    }

    fn over(
        from: impl Read + Send + 'static,
        to: impl Write + Send + 'static,
        on_message: impl Fn() + Send + 'static,
        outbound: tokio::sync::mpsc::Receiver<ClientPacket>,
    ) -> Self {
        Self {
            states: read_lines(from, on_message),
            command_tx: write_lines(to),
            outbound,
            overlay: None,
            hotkeys_muted: false,
        }
    }

    /// Ask the overlay process to suspend/resume global hotkeys (e.g. during
    /// hotkey recording). Only emits a command when the state changes.
    pub fn set_hotkeys_muted(&mut self, muted: bool) {
        if self.hotkeys_muted != muted {
            self.hotkeys_muted = muted;
            let _ = self.command_tx.send(UiCommand::MuteHotkeys(muted));
        }
    }

    /// Before drawing: take over what the overlay process reported.
    pub fn receive(&mut self, hud: &SharedHudState, profile: &SharedTelemetryProfile) {
        let Some(state) = self.states.try_iter().last() else { return };
        self.overlay = Some((state.visible, state.interactive));
        let effective = {
            let mut g = hud.lock().unwrap();
            state.apply_to(&mut g);
            g.effective_profile()
        };
        *profile.write().unwrap() = effective;
    }

    /// After drawing: pass on what the user changed.
    pub fn send_changes(&mut self, hud: &SharedHudState) {
        let now = {
            let g = hud.lock().unwrap();
            (g.visible, g.interactive)
        };
        if self.overlay.is_some_and(|known| known != now) {
            self.overlay = Some(now);
            let _ = self.command_tx.send(UiCommand::Overlay { visible: now.0, interactive: now.1 });
        }
        while let Ok(pkt) = self.outbound.try_recv() {
            if let Some(client_packet::Payload::Decision(d)) = pkt.payload {
                let _ = self.command_tx.send(UiCommand::DecideProfile {
                    revision: d.revision,
                    approved: d.approved,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::orb::relay::v1::ProfileDecision;
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Arc, Mutex, RwLock};
    use std::time::Duration;

    fn wait_for<T>(mut f: impl FnMut() -> Option<T>) -> T {
        for _ in 0..200 {
            if let Some(v) = f() {
                return v;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("timed out");
    }

    #[test]
    fn window_mirrors_the_overlay_and_sends_changes_back() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let a = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (b, _) = listener.accept().unwrap();

        let daemon_hud: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        {
            let mut g = daemon_hud.lock().unwrap();
            g.relay_status = LinkStatus::Error("no route".into());
            g.online_pilots = 7;
            g.pending_profile = Some(TelemetryProfile { revision: 4, position_hz: 2.0, ..TelemetryProfile::client_default() });
            g.failed_hotkeys = vec![crate::hotkeys::HotkeyRegFailure {
                action: crate::hotkeys::HotkeyAction::ToggleInteract,
                key: "F9".into(),
                code: crate::hotkeys::WIN32_ERR_HOTKEY_ALREADY_REGISTERED,
            }];
        }
        let mut overlay = OverlayEnd::over(a.try_clone().unwrap(), a);
        overlay.publish(&daemon_hud);

        let hud: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let profile: SharedTelemetryProfile = Arc::new(RwLock::new(TelemetryProfile::client_default()));
        let (relay_tx, relay_rx) = tokio::sync::mpsc::channel(4);
        let mut window = WindowEnd::over(b.try_clone().unwrap(), b, || {}, relay_rx);
        // Nothing known yet: the window must not push its own defaults to the overlay.
        window.send_changes(&hud);
        wait_for(|| {
            window.receive(&hud, &profile);
            (hud.lock().unwrap().online_pilots == 7).then_some(())
        });
        assert_eq!(hud.lock().unwrap().relay_status, LinkStatus::Error("no route".into()));
        assert_eq!(hud.lock().unwrap().pending_profile.as_ref().unwrap().revision, 4);
        assert_eq!(hud.lock().unwrap().failed_hotkeys.len(), 1);
        assert_eq!(hud.lock().unwrap().failed_hotkeys[0].key, "F9");

        hud.lock().unwrap().visible = false;
        relay_tx
            .try_send(ClientPacket {
                timestamp_ms: 1,
                payload: Some(client_packet::Payload::Decision(ProfileDecision { revision: 4, approved: true })),
            })
            .unwrap();
        window.send_changes(&hud);
        assert_eq!(
            wait_for(|| overlay.next_command()),
            UiCommand::Overlay { visible: false, interactive: false }
        );
        assert_eq!(
            wait_for(|| overlay.next_command()),
            UiCommand::DecideProfile { revision: 4, approved: true }
        );

        // Hotkey mute state transitions propagate once per change.
        window.set_hotkeys_muted(true);
        window.set_hotkeys_muted(true);
        assert_eq!(
            wait_for(|| overlay.next_command()),
            UiCommand::MuteHotkeys(true)
        );
        window.set_hotkeys_muted(false);
        assert_eq!(
            wait_for(|| overlay.next_command()),
            UiCommand::MuteHotkeys(false)
        );
    }
}
