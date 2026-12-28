use std::time::Duration;

use eframe::egui;
use tokio::sync::{mpsc, watch};
use tokio_stream::wrappers::ReceiverStream;
use tonic::Request;
use tonic::metadata::MetadataValue;
use tonic::transport::{Certificate, Channel, ClientTlsConfig};

use crate::config::ClientConfig;
use crate::proto::orb::relay::v1::{
    ClientPacket, ServerPacket, client_packet, relay_service_client::RelayServiceClient,
    server_packet,
};
use crate::state::{AlertItem, LinkStatus, SharedHudState, SharedTelemetryProfile, profile_diff};

/// Pause after another PC took over this account. Reconnecting at once would make the two
/// PCs throw each other out in a loop. Saving a token ends the pause.
const REPLACED_PAUSE: Duration = Duration::from_secs(300);

/// Waits out the pause, and then until the game runs here: an idle PC must not
/// throw out the one that is being played on.
async fn wait_after_replaced(
    hud_state: &SharedHudState,
    auth_token_rx: &mut watch::Receiver<String>,
    pause: Duration,
) {
    let game_runs = async {
        tokio::time::sleep(pause).await;
        while hud_state.lock().unwrap().sc_status != LinkStatus::Connected {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    };
    tokio::select! {
        _ = game_runs => {}
        Ok(()) = auth_token_rx.changed() => {}
    }
}

pub async fn run_relay_loop(
    config: ClientConfig,
    hud_state: SharedHudState,
    profile: SharedTelemetryProfile,
    mut outbound_rx: mpsc::Receiver<ClientPacket>,
    egui_ctx_rx: watch::Receiver<Option<egui::Context>>,
    mut auth_token_rx: watch::Receiver<String>,
    mut relay_addr_rx: watch::Receiver<String>,
) {
    let mut backoff = Duration::from_secs(1);
    let max_backoff = Duration::from_secs(30);
    let mut token_rx_open = true;
    let mut addr_rx_open = true;
    // Highest telemetry-profile revision seen so far; monotonic across
    // reconnects so a re-pushed profile is only prompted when it is newer.
    let mut last_rev: u64 = 0;
    // Profile decisions queued while offline: they must reach the server
    // exactly once, so they are replayed after the next successful connect
    // instead of being drained like stale telemetry.
    let mut stashed_decisions: Vec<ClientPacket> = Vec::new();

    // ORB_TOKEN precedence: `config.auth_token` is the effective token resolved
    // at bootstrap (env ORB_TOKEN > store secret) and seeds the watch channel.
    // The watch carries the EFFECTIVE token for the live session: a UI paste
    // overrides the env token for this session; on restart, bootstrap restores
    // env precedence. The bearer is re-read from the watch on every (re)connect
    // so a change that arrived while backing off is never missed.

    loop {
        let mut replaced = false;
        let mut reconnect_now = false;
        let server_grpc_addr = relay_addr_rx.borrow_and_update().clone();
        set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connecting);

        match connect_channel(&config, &server_grpc_addr).await {
            Ok(channel) => {
                let auth_token = auth_token_rx.borrow_and_update().clone();
                let mut client = RelayServiceClient::new(channel);
                let (stream_tx, stream_rx) = mpsc::channel::<ClientPacket>(128);

                let mut req = Request::new(ReceiverStream::new(stream_rx));
                if !auth_token.is_empty()
                    && let Ok(val) = MetadataValue::try_from(format!("Bearer {auth_token}"))
                {
                    req.metadata_mut().insert("authorization", val);
                }

                match client.stream_relay(req).await {
                    Ok(response) => {
                        backoff = Duration::from_secs(1);
                        set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connected);

                        // Replay decisions stashed while offline: they were
                        // never sent, so this is their first and only attempt.
                        let mut replayed = 0;
                        while replayed < stashed_decisions.len() {
                            if stream_tx.send(stashed_decisions[replayed].clone())
                                .await
                                .is_err()
                            {
                                break;
                            }
                            replayed += 1;
                        }
                        stashed_decisions.drain(..replayed);

                        let mut inbound = response.into_inner();

                        loop {
                            tokio::select! {
                                maybe_pkt = outbound_rx.recv() => {
                                    match maybe_pkt {
                                        Some(pkt) => {
                                            if stream_tx.send(pkt).await.is_err() {
                                                break;
                                            }
                                        }
                                        None => return, // App shutting down
                                    }
                                }
                                maybe_in = inbound.message() => {
                                    match maybe_in {
                                        Ok(Some(pkt)) => {
                                            handle_server_packet(
                                                pkt,
                                                &hud_state,
                                                &profile,
                                                &egui_ctx_rx,
                                                &mut last_rev,
                                            );
                                        }
                                        Ok(None) => {
                                            tracing::warn!("Relay stream closed by server");
                                            break;
                                        }
                                        Err(err) => {
                                            tracing::warn!("Relay stream error: {err}");
                                            replaced = err.code() == tonic::Code::Aborted;
                                            set_status(
                                                &hud_state,
                                                &egui_ctx_rx,
                                                relay_err_status(&err),
                                            );
                                            break;
                                        }
                                    }
                                }
                                res = auth_token_rx.changed(), if token_rx_open => {
                                    // The UI saved a new (or empty) relay token:
                                    // break so the outer loop reconnects; the
                                    // fresh bearer is read at connect time.
                                    if res.is_ok() {
                                        reconnect_now = true;
                                        break;
                                    }
                                    token_rx_open = false;
                                }
                                res = relay_addr_rx.changed(), if addr_rx_open => {
                                    if res.is_ok() {
                                        reconnect_now = true;
                                        break;
                                    }
                                    addr_rx_open = false;
                                }
                            }
                        }
                    }
                    Err(err) => {
                        tracing::warn!("Relay Connect RPC failed: {err}");
                        set_status(&hud_state, &egui_ctx_rx, relay_err_status(&err));
                    }
                }
            }
            Err(err) => {
                tracing::debug!("Relay TLS/channel connect failed: {err}");
                set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
            }
        }

        if reconnect_now {
            backoff = Duration::from_secs(1);
        } else if replaced {
            wait_after_replaced(&hud_state, &mut auth_token_rx, REPLACED_PAUSE).await;
        } else {
            tokio::select! {
                _ = tokio::time::sleep(backoff) => {
                    backoff = (backoff * 2).min(max_backoff);
                }
                res = auth_token_rx.changed(), if token_rx_open => {
                    if res.is_ok() {
                        backoff = Duration::from_secs(1);
                    } else {
                        token_rx_open = false;
                    }
                }
                res = relay_addr_rx.changed(), if addr_rx_open => {
                    if res.is_ok() {
                        backoff = Duration::from_secs(1);
                    } else {
                        addr_rx_open = false;
                    }
                }
            }
        }

        // Drain stale telemetry while offline so we don't burst old frames on
        // reconnect — but keep any profile decisions: they must reach the
        // server exactly once, so they are replayed after the next connect.
        while let Ok(pkt) = outbound_rx.try_recv() {
            if matches!(pkt.payload, Some(client_packet::Payload::Decision(_))) {
                stashed_decisions.push(pkt);
            }
        }
    }
}

async fn connect_channel(
    config: &ClientConfig,
    server_grpc_addr: &str,
) -> Result<Channel, Box<dyn std::error::Error + Send + Sync>> {
    let mut endpoint = Channel::from_shared(server_grpc_addr.to_string())?
        .connect_timeout(Duration::from_secs(5))
        .tcp_keepalive(Some(Duration::from_secs(30)));

    if server_grpc_addr.starts_with("https://") {
        let mut tls = ClientTlsConfig::new().with_webpki_roots();
        if let Some(ca_path) = &config.tls_ca_cert_path
            && let Ok(pem) = std::fs::read(ca_path)
        {
            tls = tls.ca_certificate(Certificate::from_pem(pem));
        }
        if let Some(domain) = &config.tls_domain_name {
            tls = tls.domain_name(domain.clone());
        }
        endpoint = endpoint.tls_config(tls)?;
    }

    Ok(endpoint.connect().await?)
}

/// Map a relay RPC failure to a link status: a bad / expired / revoked token is
/// surfaced as [`LinkStatus::Unauthenticated`] so the UI can prompt for a new
/// token instead of showing a generic error pill.
fn relay_err_status(err: &tonic::Status) -> LinkStatus {
    if err.code() == tonic::Code::Unauthenticated {
        LinkStatus::Unauthenticated
    } else {
        LinkStatus::Error(err.message().to_string())
    }
}

fn handle_server_packet(
    pkt: ServerPacket,
    hud_state: &SharedHudState,
    profile: &SharedTelemetryProfile,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
    last_rev: &mut u64,
) {
    {
        let mut guard = hud_state.lock().unwrap();
        match pkt.payload {
            Some(server_packet::Payload::Alert(alert)) => {
                guard.push_alert(AlertItem::from(alert));
            }
            Some(server_packet::Payload::Ack(ack)) => {
                guard.mark_acked(&ack.alert_id, &ack.acked_by);
            }
            Some(server_packet::Payload::Summary(summary)) => {
                guard.online_pilots = summary.online_pilots;
            }
            Some(server_packet::Payload::Notice(notice)) => {
                guard.last_notice = Some(format!("[{}] {}", notice.level, notice.message));
            }
            // S9 consent flow: a pushed profile is NOT applied here — it is
            // stashed as the pending prompt (single slot; a strictly newer
            // revision replaces it, an older one is ignored). The active
            // profile only swaps when the pilot approves
            // (OrbHudApp::send_profile_decision).
            Some(server_packet::Payload::Profile(p)) => {
                // The callsign is the account's; it is not the pilot's to approve.
                // A rename does not raise the revision.
                guard.server_profile.callsign = p.callsign.clone();
                if let Some(pending) = &mut guard.pending_profile {
                    pending.callsign = p.callsign.clone();
                }
                if p.revision > *last_rev {
                    *last_rev = p.revision;
                    if profile_diff(&guard.server_profile, &p).is_empty() {
                        guard.server_profile.revision = p.revision;
                        guard.pending_profile = None;
                    } else {
                        guard.pending_profile = Some(p);
                    }
                }
                let effective = guard.effective_profile();
                drop(guard);
                *profile.write().unwrap() = effective;
            }
            None => {}
        }
    }
    if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
        ctx.request_repaint();
    }
}

fn set_status(
    hud_state: &SharedHudState,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
    status: LinkStatus,
) {
    {
        let mut guard = hud_state.lock().unwrap();
        if guard.relay_status == status {
            return;
        }
        guard.relay_status = status;
    }
    if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
        ctx.request_repaint();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::orb::relay::v1::ClientPacket;
    use crate::state::HudState;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, RwLock};

    // A TCP server that accepts and immediately closes each connection: the
    // relay's stream_relay fails, so the loop reconnects — letting us count
    // connection attempts across a token change.
    #[tokio::test]
    async fn reconnects_after_relay_token_change() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accepts = Arc::new(AtomicUsize::new(0));

        let accepts_bg = Arc::clone(&accepts);
        tokio::spawn(async move {
            // Accept and immediately close each connection (dropping _sock);
            // the relay's stream then fails and it reconnects.
            while let Ok((_sock, _peer)) = listener.accept().await {
                accepts_bg.fetch_add(1, Ordering::SeqCst);
            }
        });

        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (outbound_tx, outbound_rx) = mpsc::channel::<ClientPacket>(8);
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let (token_tx, token_rx) = watch::channel(String::new());

        let config = ClientConfig {
            server_grpc_addr: format!("http://{addr}"),
            ..ClientConfig::default()
        };

        let (_addr_tx, addr_rx) = watch::channel(config.server_grpc_addr.clone());
        let handle = tokio::spawn(run_relay_loop(
            config,
            Arc::clone(&hud_state),
            Arc::new(RwLock::new(TelemetryProfile::client_default())),
            outbound_rx,
            ctx_rx,
            token_rx,
            addr_rx,
        ));

        // Wait for the first connection attempt.
        tokio::time::timeout(Duration::from_secs(5), async {
            while accepts.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("timed out waiting for the first relay connection");

        let before = accepts.load(Ordering::SeqCst);

        // Change the token: the relay must reconnect (with the new bearer).
        token_tx.send("new-token".to_string()).unwrap();

        tokio::time::timeout(Duration::from_secs(15), async {
            while accepts.load(Ordering::SeqCst) <= before {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("timed out waiting for a reconnect after the token change");

        drop(outbound_tx);
        handle.abort();
    }

    #[tokio::test]
    async fn reconnects_after_relay_addr_change() {
        let listener1 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr1 = listener1.local_addr().unwrap();
        let listener2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr2 = listener2.local_addr().unwrap();
        let accepts2 = Arc::new(AtomicUsize::new(0));

        tokio::spawn(async move {
            while let Ok((_sock, _peer)) = listener1.accept().await {}
        });
        let accepts2_bg = Arc::clone(&accepts2);
        tokio::spawn(async move {
            while let Ok((_sock, _peer)) = listener2.accept().await {
                accepts2_bg.fetch_add(1, Ordering::SeqCst);
            }
        });

        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (outbound_tx, outbound_rx) = mpsc::channel::<ClientPacket>(8);
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let (_token_tx, token_rx) = watch::channel(String::new());
        let config = ClientConfig {
            server_grpc_addr: format!("http://{addr1}"),
            ..ClientConfig::default()
        };
        let (addr_tx, addr_rx) = watch::channel(config.server_grpc_addr.clone());
        let handle = tokio::spawn(run_relay_loop(
            config,
            Arc::clone(&hud_state),
            Arc::new(RwLock::new(TelemetryProfile::client_default())),
            outbound_rx,
            ctx_rx,
            token_rx,
            addr_rx,
        ));

        addr_tx.send(format!("http://{addr2}")).unwrap();

        tokio::time::timeout(Duration::from_secs(15), async {
            while accepts2.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("timed out waiting for reconnect to new relay address");

        drop(addr_tx);
        drop(outbound_tx);
        handle.abort();
    }

    // ---------------------------------------------------------------------
    // S9 consent flow: pending-profile state machine + exactly-once decisions
    // ---------------------------------------------------------------------

    use crate::config::{ClientConfig, HotkeyConfig};
    use crate::hotkeys::{self, HotkeyAction};
    use crate::proto::orb::relay::v1::TelemetryProfile;
    use crate::store::Store;
    use crate::ui::OrbHudApp;
    use std::sync::atomic::AtomicU64;

    static DB_SEQ: AtomicU64 = AtomicU64::new(0);

    /// A real OrbHudApp wired to fresh temp state, plus the handles the tests
    /// assert on: the shared HUD state, the active profile and the relay
    /// outbound receiver (where Decision packets land).
    fn test_app() -> (
        OrbHudApp,
        SharedHudState,
        SharedTelemetryProfile,
        mpsc::Receiver<ClientPacket>,
    ) {
        let mut p = std::env::temp_dir();
        p.push(format!(
            "orb-consent-{}-{}.db",
            std::process::id(),
            DB_SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_file(&p);
        let store = Arc::new(Mutex::new(Store::open_at(&p).unwrap()));
        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let profile: SharedTelemetryProfile =
            Arc::new(RwLock::new(TelemetryProfile::client_default()));
        let (relay_tx, relay_rx) = mpsc::channel::<ClientPacket>(16);
        let (passphrase_tx, _pass_rx) = mpsc::unbounded_channel::<String>();
        let (ctx_tx, _ctx_rx) = watch::channel(None::<egui::Context>);
        let (token_tx, _token_rx) = watch::channel(String::new());
        let (action_tx, _action_rx) = mpsc::unbounded_channel::<HotkeyAction>();
        let app = OrbHudApp::new(
            ClientConfig::default(),
            Arc::clone(&hud_state),
            Arc::clone(&profile),
            relay_tx,
            passphrase_tx,
            ctx_tx,
            token_tx,
            store,
            hotkeys::spawn_hotkey_listener(HotkeyConfig::default(), action_tx),
            Arc::new(crate::tray::TrayCommands::default()),
            false,
        );
        (app, hud_state, profile, relay_rx)
    }

    /// Push a server profile packet through the real relay handler.
    fn push_profile(
        hud: &SharedHudState,
        profile: &SharedTelemetryProfile,
        ctx_rx: &watch::Receiver<Option<egui::Context>>,
        last_rev: &mut u64,
        rev: u64,
    ) {
        handle_server_packet(
            ServerPacket {
                timestamp_ms: 1,
                payload: Some(server_packet::Payload::Profile(TelemetryProfile {
                    revision: rev,
                    position_hz: 2.0,
                    status_hz: 0.5,
                    disabled_fields: vec!["fuel".to_string()],
                    disabled_categories: Vec::new(),
                    callsign: "Vega".to_string(),
                })),
            },
            hud,
            profile,
            ctx_rx,
            last_rev,
        );
    }

    #[test]
    fn pending_profile_state_machine() {
        let (mut app, hud, profile, mut relay_rx) = test_app();
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let mut last_rev = 0;

        // Push rev 2: pending = rev 2, active profile unchanged.
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 2);
        assert_eq!(
            hud.lock().unwrap().pending_profile.as_ref().map(|p| p.revision),
            Some(2)
        );
        assert_eq!(profile.read().unwrap().revision, 0, "active must not swap yet");

        // Push rev 3 before any decision: pending = rev 3 (single slot).
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 3);
        assert_eq!(
            hud.lock().unwrap().pending_profile.as_ref().map(|p| p.revision),
            Some(3)
        );

        // An older revision is ignored.
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 1);
        assert_eq!(
            hud.lock().unwrap().pending_profile.as_ref().map(|p| p.revision),
            Some(3)
        );

        // Approve: exactly one Decision(approved=true), active swapped, pending cleared.
        app.send_profile_decision(true);
        match relay_rx.try_recv().unwrap().payload {
            Some(client_packet::Payload::Decision(d)) => {
                assert_eq!(d.revision, 3);
                assert!(d.approved);
            }
            other => panic!("expected Decision, got {other:?}"),
        }
        assert_eq!(profile.read().unwrap().revision, 3, "approve must swap active");
        assert!(hud.lock().unwrap().pending_profile.is_none());

        // A second click is a no-op (slot already taken).
        app.send_profile_decision(true);
        assert!(relay_rx.try_recv().is_err(), "second click must not re-send");
    }

    #[test]
    fn deny_keeps_active_and_sends_once() {
        let (mut app, hud, profile, mut relay_rx) = test_app();
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let mut last_rev = 0;
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 2);

        app.send_profile_decision(false);
        match relay_rx.try_recv().unwrap().payload {
            Some(client_packet::Payload::Decision(d)) => {
                assert_eq!(d.revision, 2);
                assert!(!d.approved);
            }
            other => panic!("expected Decision, got {other:?}"),
        }
        assert_eq!(profile.read().unwrap().revision, 0, "deny must keep active");
        assert!(hud.lock().unwrap().pending_profile.is_none());
        assert!(relay_rx.try_recv().is_err(), "deny must send exactly once");
    }

    #[test]
    fn unchanged_profile_is_taken_over_without_a_prompt() {
        let (_app, hud, profile, _rx) = test_app();
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let mut last_rev = 0;
        let pushed = TelemetryProfile {
            revision: 1,
            callsign: "Vega".into(),
            ..TelemetryProfile::client_default()
        };
        let pkt = ServerPacket { timestamp_ms: 1, payload: Some(server_packet::Payload::Profile(pushed)) };
        handle_server_packet(pkt, &hud, &profile, &ctx_rx, &mut last_rev);
        assert!(hud.lock().unwrap().pending_profile.is_none());
        assert_eq!(profile.read().unwrap().callsign, "Vega");
    }

    #[test]
    fn rename_applies_without_a_new_revision() {
        let (mut app, hud, profile, _rx) = test_app();
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let mut last_rev = 0;
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 2);

        let renamed = TelemetryProfile {
            revision: 2,
            callsign: "Nova".into(),
            ..TelemetryProfile::client_default()
        };
        let pkt = ServerPacket { timestamp_ms: 1, payload: Some(server_packet::Payload::Profile(renamed)) };
        handle_server_packet(pkt, &hud, &profile, &ctx_rx, &mut last_rev);
        assert_eq!(profile.read().unwrap().callsign, "Nova");

        // Approving the profile that was already waiting must not bring the old name back.
        app.send_profile_decision(true);
        assert_eq!(profile.read().unwrap().revision, 2);
        assert_eq!(profile.read().unwrap().callsign, "Nova");
    }

    #[tokio::test]
    async fn replaced_client_stays_away_until_the_game_runs_here() {
        let hud: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (token_tx, mut token_rx) = watch::channel(String::new());
        let short = Duration::from_millis(1);
        let limit = Duration::from_secs(5);

        let idle = tokio::time::timeout(
            Duration::from_millis(200),
            wait_after_replaced(&hud, &mut token_rx, short),
        );
        assert!(idle.await.is_err(), "an idle PC must keep waiting");

        token_tx.send("new".into()).unwrap();
        tokio::time::timeout(limit, wait_after_replaced(&hud, &mut token_rx, short))
            .await
            .expect("a new token ends the wait");

        hud.lock().unwrap().sc_status = LinkStatus::Connected;
        tokio::time::timeout(limit, wait_after_replaced(&hud, &mut token_rx, short))
            .await
            .expect("a running game ends the wait");
    }

    #[test]
    fn re_push_same_revision_does_not_re_prompt() {
        let (_app, hud, profile, _rx) = test_app();
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let mut last_rev = 0;
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 2);
        // Same revision re-pushed (e.g. reconnect): ignored, no re-prompt.
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 2);
        assert_eq!(
            hud.lock().unwrap().pending_profile.as_ref().map(|p| p.revision),
            Some(2)
        );
        assert_eq!(last_rev, 2);
    }

    #[test]
    fn newer_undecided_revision_replaces_pending() {
        // Reconnect re-push of a newer, still-undecided revision prompts again.
        let (_app, hud, profile, _rx) = test_app();
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let mut last_rev = 0;
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 2);
        push_profile(&hud, &profile, &ctx_rx, &mut last_rev, 3);
        assert_eq!(
            hud.lock().unwrap().pending_profile.as_ref().map(|p| p.revision),
            Some(3)
        );
    }
}
