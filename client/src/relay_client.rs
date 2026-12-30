use std::time::Duration;

use eframe::egui;
use futures_util::{SinkExt, StreamExt};
use prost::Message as _;
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{mpsc, watch};
use tokio_stream::wrappers::ReceiverStream;
use tokio_tungstenite::tungstenite::{
    Error as WsError, Message as WsMessage, client::IntoClientRequest,
    http::{HeaderValue, StatusCode as HttpStatusCode, header::AUTHORIZATION},
};
use tonic::Request;
use tonic::metadata::MetadataValue;
use tonic::transport::{Certificate, Channel, ClientTlsConfig};

use crate::config::ClientConfig;
use crate::i18n::t;
use crate::proto::orb::relay::v1::{
    AlertKind, ClientPacket, FleetComms, ServerPacket, client_packet, relay_service_client::RelayServiceClient,
    server_packet,
};
use crate::state::{
    AlertItem, CLIENT_VERSION, LinkStatus, SharedHudState, SharedTelemetryProfile, now_ms,
    profile_diff,
};

/// Pause after another PC took over this account. Reconnecting at once would make the two
/// PCs throw each other out in a loop. Saving a token ends the pause.
const REPLACED_PAUSE: Duration = Duration::from_secs(300);

/// Custom WebSocket close codes matching `RelayWebSocketHandler` on `orb-server`.
const WS_CLOSE_UNAUTHENTICATED: u16 = 4001;
const WS_CLOSE_REPLACED: u16 = 4009;
/// Keeps WebSocket connections alive through Cloudflare's ~100 s idle timeout.
const WS_PING_INTERVAL: Duration = Duration::from_secs(25);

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

/// A call for help older than this is not sent any more. The `common.help_queued` text names it.
const HELP_MAX_AGE_MS: u64 = 5 * 60 * 1000;

/// Sends the pilot's call for help, or recalls it if the pilot already has an active SOS.
pub fn call_for_help(
    hud_state: &SharedHudState,
    profile: &SharedTelemetryProfile,
    relay_tx: &mpsc::Sender<ClientPacket>,
) {
    let (comms_off, callsign) = {
        let p = profile.read().unwrap();
        (p.is_comms_disabled(), p.callsign.clone())
    };
    let mut hud = hud_state.lock().unwrap();
    if comms_off {
        hud.set_local_help(Some(t("common.help_comms_off")));
        return;
    }
    hud.set_local_help(None);
    let (target_alert_id, message) = if let Some(sos_id) = hud.active_own_sos_id(&callsign) {
        hud.remove_alert(&sos_id);
        (sos_id, "SOS recalled".to_string())
    } else {
        (String::new(), t("common.comms_help").to_string())
    };
    let pkt = ClientPacket {
        timestamp_ms: now_ms(),
        payload: Some(client_packet::Payload::Comms(FleetComms {
            kind: AlertKind::Help as i32,
            message,
            target_alert_id,
            ship_name: hud.telemetry.ship_name.clone(),
        })),
    };
    if relay_tx.try_send(pkt).is_err() {
        hud.set_local_help(Some(t("common.help_not_sent")));
    }
}

fn is_help(pkt: &ClientPacket) -> bool {
    matches!(&pkt.payload, Some(client_packet::Payload::Comms(c)) if c.kind == AlertKind::Help as i32)
}

fn is_decision(pkt: &ClientPacket) -> bool {
    matches!(pkt.payload, Some(client_packet::Payload::Decision(_)))
}

/// Packets that must outlive a lost connection. They were never sent, so the next
/// connection sends them once. Everything else is dropped: it would be stale.
struct Unsent {
    hud_state: SharedHudState,
    profile: SharedTelemetryProfile,
    egui_ctx_rx: watch::Receiver<Option<egui::Context>>,
    decisions: Vec<ClientPacket>,
    /// Only the latest call: repeated presses must not pile up.
    help: Option<ClientPacket>,
}

impl Unsent {
    fn keep(&mut self, pkt: ClientPacket) {
        if is_decision(&pkt) {
            self.decisions.push(pkt);
        } else if is_help(&pkt) {
            self.help = Some(pkt);
            self.show_help(Some(t("common.help_queued")));
        }
    }

    /// Runs `wait` while emptying the channel: a full one would reject a call for help.
    async fn keep_during<T>(
        &mut self,
        outbound_rx: &mut mpsc::Receiver<ClientPacket>,
        wait: impl Future<Output = T>,
    ) -> T {
        tokio::pin!(wait);
        loop {
            tokio::select! {
                out = &mut wait => return out,
                Some(pkt) = outbound_rx.recv() => self.keep(pkt),
            }
        }
    }

    async fn replay(&mut self, stream_tx: &mpsc::Sender<ClientPacket>) {
        while let Some(pkt) = self.decisions.first() {
            if stream_tx.send(pkt.clone()).await.is_err() {
                return;
            }
            self.decisions.remove(0);
        }
        let Some(pkt) = self.help.take() else { return };
        if self.profile.read().unwrap().is_comms_disabled() {
            self.show_help(Some(t("common.help_comms_off")));
        } else if now_ms().saturating_sub(pkt.timestamp_ms) > HELP_MAX_AGE_MS {
            self.show_help(Some(t("common.help_not_sent")));
        } else if let Err(err) = stream_tx.send(pkt).await {
            self.help = Some(err.0);
        } else {
            self.show_help(None);
        }
    }

    fn show_help(&self, message: Option<&str>) {
        self.hud_state.lock().unwrap().set_local_help(message);
        if let Some(ctx) = self.egui_ctx_rx.borrow().as_ref() {
            ctx.request_repaint();
        }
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
    let mut unsent = Unsent {
        hud_state: hud_state.clone(),
        profile: profile.clone(),
        egui_ctx_rx: egui_ctx_rx.clone(),
        decisions: Vec::new(),
        help: None,
    };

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

        if let Some(ws_url) = ws_relay_url(&server_grpc_addr) {
            let auth_token = auth_token_rx.borrow_and_update().clone();
            match unsent
                .keep_during(&mut outbound_rx, connect_ws(&ws_url, &auth_token))
                .await
            {
                Ok((ws_stream, server_version)) => {
                    backoff = Duration::from_secs(1);
                    set_server_version(&hud_state, &egui_ctx_rx, server_version);
                    set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connected);

                    let (mut ws_tx, mut ws_rx) = ws_stream.split();
                    let (stream_tx, mut stream_rx) = mpsc::channel::<ClientPacket>(128);
                    unsent.replay(&stream_tx).await;

                    let writer = tokio::spawn(async move {
                        let mut ping = tokio::time::interval(WS_PING_INTERVAL);
                        ping.tick().await;
                        loop {
                            tokio::select! {
                                maybe_pkt = stream_rx.recv() => match maybe_pkt {
                                    Some(pkt) => {
                                        if ws_tx.send(WsMessage::Binary(pkt.encode_to_vec().into())).await.is_err() {
                                            break;
                                        }
                                    }
                                    None => {
                                        let _ = ws_tx.close().await;
                                        break;
                                    }
                                },
                                _ = ping.tick() => {
                                    if ws_tx.send(WsMessage::Ping(Vec::new().into())).await.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                    });

                    loop {
                        tokio::select! {
                            maybe_pkt = outbound_rx.recv() => {
                                match maybe_pkt {
                                    Some(pkt) => match stream_tx.try_send(pkt) {
                                        Ok(()) => {}
                                        Err(TrySendError::Full(pkt))
                                            if !is_help(&pkt) && !is_decision(&pkt) => {}
                                        Err(err) => {
                                            unsent.keep(err.into_inner());
                                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
                                            break;
                                        }
                                    },
                                    None => {
                                        drop(stream_tx);
                                        let _ = writer.await;
                                        return;
                                    }
                                }
                            }
                            maybe_in = ws_rx.next() => {
                                match maybe_in {
                                    Some(Ok(WsMessage::Binary(bytes))) => {
                                        match ServerPacket::decode(bytes.as_ref()) {
                                            Ok(pkt) => handle_server_packet(
                                                pkt,
                                                &hud_state,
                                                &profile,
                                                &egui_ctx_rx,
                                                &mut last_rev,
                                            ),
                                            Err(err) => {
                                                tracing::warn!("Invalid protobuf on WS relay: {err}");
                                                set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
                                                break;
                                            }
                                        }
                                    }
                                    Some(Ok(WsMessage::Ping(_) | WsMessage::Pong(_) | WsMessage::Text(_) | WsMessage::Frame(_))) => {}
                                    Some(Ok(WsMessage::Close(frame))) => {
                                        let code = frame.as_ref().map(|f| u16::from(f.code));
                                        let reason = frame.as_ref().map(|f| f.reason.to_string()).unwrap_or_default();
                                        if code == Some(WS_CLOSE_REPLACED) {
                                            replaced = true;
                                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Error(reason));
                                        } else if code == Some(WS_CLOSE_UNAUTHENTICATED) {
                                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Unauthenticated);
                                        } else {
                                            tracing::warn!("WS relay closed by server ({code:?}): {reason}");
                                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
                                        }
                                        break;
                                    }
                                    Some(Err(err)) => {
                                        tracing::warn!("WS relay error: {err}");
                                        set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
                                        break;
                                    }
                                    None => {
                                        tracing::warn!("WS relay stream ended");
                                        set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
                                        break;
                                    }
                                }
                            }
                            res = auth_token_rx.changed(), if token_rx_open => {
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

                    drop(stream_tx);
                    writer.abort();
                }
                Err(WsConnectError::Unauthenticated) => {
                    tracing::warn!("WS relay rejected token (401)");
                    set_status(&hud_state, &egui_ctx_rx, LinkStatus::Unauthenticated);
                }
                Err(WsConnectError::Other(err)) => {
                    tracing::debug!("WS relay connect failed: {err}");
                    set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
                }
            }
        } else {
            let connect = connect_channel(&config, &server_grpc_addr);
            match unsent.keep_during(&mut outbound_rx, connect).await {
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
                    if let Ok(val) = MetadataValue::try_from(CLIENT_VERSION) {
                        req.metadata_mut().insert("x-orb-version", val);
                    }

                    match unsent.keep_during(&mut outbound_rx, client.stream_relay(req)).await {
                        Ok(response) => {
                            backoff = Duration::from_secs(1);
                            let server_version = response
                                .metadata()
                                .get("x-orb-version")
                                .and_then(|v| v.to_str().ok())
                                .map(|s| s.to_string());
                            set_server_version(&hud_state, &egui_ctx_rx, server_version);
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connected);

                            unsent.replay(&stream_tx).await;

                            let mut inbound = response.into_inner();

                            loop {
                                tokio::select! {
                                    maybe_pkt = outbound_rx.recv() => {
                                        match maybe_pkt {
                                            Some(pkt) => match stream_tx.try_send(pkt) {
                                                Ok(()) => {}
                                                // The server stopped reading: telemetry can be
                                                // dropped, the rest needs a new connection.
                                                Err(TrySendError::Full(pkt))
                                                    if !is_help(&pkt) && !is_decision(&pkt) => {}
                                                Err(err) => {
                                                    unsent.keep(err.into_inner());
                                                    set_status(
                                                        &hud_state,
                                                        &egui_ctx_rx,
                                                        LinkStatus::Disconnected,
                                                    );
                                                    break;
                                                }
                                            },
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
                                                set_status(
                                                    &hud_state,
                                                    &egui_ctx_rx,
                                                    LinkStatus::Disconnected,
                                                );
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
        }

        if reconnect_now {
            backoff = Duration::from_secs(1);
        } else if replaced {
            let pause = wait_after_replaced(&hud_state, &mut auth_token_rx, REPLACED_PAUSE);
            unsent.keep_during(&mut outbound_rx, pause).await;
        } else {
            // Small jitter avoids a thundering herd when a CDN edge drops all pilots at once.
            let jitter = Duration::from_millis(now_ms() % 500);
            let wait = async {
                tokio::select! {
                    _ = tokio::time::sleep(backoff + jitter) => {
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
            };
            unsent.keep_during(&mut outbound_rx, wait).await;
        }
    }
}

/// Returns the WebSocket URL if `addr` targets the WebSocket relay (`ws://`, `wss://`,
/// or an `http(s)://` URL whose path contains `/ws/`). Returns `None` for gRPC URLs.
fn ws_relay_url(addr: &str) -> Option<String> {
    let trimmed = addr.trim().trim_end_matches('/');
    if trimmed.starts_with("wss://") || trimmed.starts_with("ws://") {
        return Some(trimmed.to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("https://")
        && rest.contains("/ws/")
    {
        return Some(format!("wss://{rest}"));
    }
    if let Some(rest) = trimmed.strip_prefix("http://")
        && rest.contains("/ws/")
    {
        return Some(format!("ws://{rest}"));
    }
    None
}

enum WsConnectError {
    Unauthenticated,
    Other(String),
}

// shortcut: wss:// uses webpki-roots only; add a custom rustls ClientConfig if custom CA certs are needed for WS.
async fn connect_ws(
    ws_url: &str,
    auth_token: &str,
) -> Result<
    (
        tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
        Option<String>,
    ),
    WsConnectError,
> {
    let mut req = ws_url
        .into_client_request()
        .map_err(|e| WsConnectError::Other(e.to_string()))?;
    if !auth_token.is_empty()
        && let Ok(val) = HeaderValue::from_str(&format!("Bearer {auth_token}"))
    {
        req.headers_mut().insert(AUTHORIZATION, val);
    }
    if let Ok(val) = HeaderValue::from_str(CLIENT_VERSION) {
        req.headers_mut().insert("x-orb-version", val);
    }

    match tokio::time::timeout(
        Duration::from_secs(5),
        tokio_tungstenite::connect_async(req),
    )
    .await
    {
        Ok(Ok((stream, resp))) => {
            let server_version = resp
                .headers()
                .get("x-orb-version")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            Ok((stream, server_version))
        }
        Ok(Err(WsError::Http(resp))) if resp.status() == HttpStatusCode::UNAUTHORIZED => {
            Err(WsConnectError::Unauthenticated)
        }
        Ok(Err(err)) => Err(WsConnectError::Other(err.to_string())),
        Err(_) => Err(WsConnectError::Other("connect timed out".into())),
    }
}

fn set_server_version(
    hud_state: &SharedHudState,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
    version: Option<String>,
) {
    {
        let mut guard = hud_state.lock().unwrap();
        if guard.server_version == version {
            return;
        }
        guard.server_version = version;
    }
    if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
        ctx.request_repaint();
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
            Some(server_packet::Payload::ShardStatus(s)) => {
                guard.shard_status = crate::state::ShardStatusView {
                    current_label: s.current_shard_label,
                    current_region: s.current_shard_region,
                    target_label: s.target_shard_label,
                    target_region: s.target_shard_region,
                    on_target: s.on_target_shard,
                    join_callsigns: s.join_callsigns,
                };
            }
            Some(server_packet::Payload::CommsPolicy(p)) => {
                guard.free_text_restricted = p.free_text_restricted;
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
        if guard.relay_status != LinkStatus::Connected {
            guard.free_text_restricted = false;
        }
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

    #[tokio::test]
    async fn help_called_offline_is_kept_while_telemetry_floods_the_channel() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);

        let hud: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let profile = Arc::new(RwLock::new(TelemetryProfile::client_default()));
        let (outbound_tx, outbound_rx) = mpsc::channel::<ClientPacket>(4);
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let (_token_tx, token_rx) = watch::channel(String::new());
        let config = ClientConfig {
            server_grpc_addr: format!("http://{addr}"),
            ..ClientConfig::default()
        };
        let (_addr_tx, addr_rx) = watch::channel(config.server_grpc_addr.clone());
        let handle = tokio::spawn(run_relay_loop(
            config,
            Arc::clone(&hud),
            Arc::clone(&profile),
            outbound_rx,
            ctx_rx,
            token_rx,
            addr_rx,
        ));

        // 40 packets in 0.8 s: more than the channel holds during the first backoff.
        for _ in 0..40 {
            let _ = outbound_tx.try_send(ClientPacket::default());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        call_for_help(&hud, &profile, &outbound_tx);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(outbound_tx.capacity(), 4, "the loop must take the call at once");
        assert_eq!(hud.lock().unwrap().alerts.len(), 1, "the pilot must see it is not sent");
        handle.abort();
    }

    #[tokio::test]
    async fn unsent_help_goes_out_once_after_reconnect() {
        let hud: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let profile: SharedTelemetryProfile =
            Arc::new(RwLock::new(TelemetryProfile::client_default()));
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let mut unsent = Unsent {
            hud_state: Arc::clone(&hud),
            profile: Arc::clone(&profile),
            egui_ctx_rx: ctx_rx,
            decisions: Vec::new(),
            help: None,
        };
        let (tx, mut rx) = mpsc::channel::<ClientPacket>(8);
        let mut help = || {
            call_for_help(&hud, &profile, &tx);
            rx.try_recv().unwrap()
        };
        let (stream_tx, mut stream_rx) = mpsc::channel::<ClientPacket>(8);

        // Two presses: one entry on screen, one call sent, and the entry goes away.
        unsent.keep(help());
        let last = help();
        unsent.keep(last.clone());
        unsent.keep(ClientPacket::default());
        assert_eq!(hud.lock().unwrap().alerts.len(), 1);
        assert_eq!(hud.lock().unwrap().latest_unacked_alert_id("Vega"), None);
        unsent.replay(&stream_tx).await;
        assert_eq!(stream_rx.try_recv().unwrap(), last);
        assert!(stream_rx.try_recv().is_err());
        assert!(hud.lock().unwrap().alerts.is_empty());

        // Too old: not sent, and the pilot can still see that.
        let mut old = help();
        old.timestamp_ms -= HELP_MAX_AGE_MS + 1000;
        unsent.keep(old);
        unsent.replay(&stream_tx).await;
        assert!(stream_rx.try_recv().is_err());
        assert_eq!(hud.lock().unwrap().alerts.len(), 1);

        // Comms switched off while it waited: never sent.
        unsent.keep(help());
        profile.write().unwrap().disabled_categories =
            vec![crate::proto::orb::relay::v1::TelemetryCategory::Comms as i32];
        unsent.replay(&stream_tx).await;
        assert!(stream_rx.try_recv().is_err());
        assert!(unsent.help.is_none());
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
        let (addr_tx, _addr_rx) = watch::channel(String::new());
        let (action_tx, _action_rx) = mpsc::unbounded_channel::<HotkeyAction>();
        let app = OrbHudApp::new(
            ClientConfig::default(),
            Arc::clone(&hud_state),
            Arc::clone(&profile),
            relay_tx,
            passphrase_tx,
            ctx_tx,
            token_tx,
            addr_tx,
            store,
            hotkeys::spawn_hotkey_listener(
                HotkeyConfig::default(),
                action_tx,
                Arc::clone(&hud_state),
            ),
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

    #[test]
    fn ws_relay_url_detects_ws_and_http_ws_paths() {
        assert_eq!(
            ws_relay_url("wss://orb.example.com/ws/relay/").as_deref(),
            Some("wss://orb.example.com/ws/relay")
        );
        assert_eq!(
            ws_relay_url("ws://127.0.0.1:8080/ws/relay").as_deref(),
            Some("ws://127.0.0.1:8080/ws/relay")
        );
        assert_eq!(
            ws_relay_url("https://orb.example.com/ws/relay").as_deref(),
            Some("wss://orb.example.com/ws/relay")
        );
        assert_eq!(
            ws_relay_url("http://127.0.0.1:8080/ws/relay").as_deref(),
            Some("ws://127.0.0.1:8080/ws/relay")
        );
        assert_eq!(ws_relay_url("https://orb.example.com/grpc"), None);
        assert_eq!(ws_relay_url("https://127.0.0.1:5001"), None);
    }

    #[test]
    fn version_mismatch_ignores_dev_and_leading_v() {
        use crate::state::is_version_mismatch;
        assert!(!is_version_mismatch("dev", "v0.1-alpha.7"));
        assert!(!is_version_mismatch("v0.1-alpha.7", "dev"));
        assert!(!is_version_mismatch("v0.1-alpha.7", "0.1-alpha.7"));
        assert!(is_version_mismatch("v0.1-alpha.7", "v0.1-alpha.8"));
    }

    #[test]
    fn second_call_for_help_recalls_active_own_sos() {
        let hud: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let mut prof = TelemetryProfile::client_default();
        prof.callsign = "Vega".into();
        let profile: SharedTelemetryProfile = Arc::new(RwLock::new(prof));
        let (tx, mut rx) = mpsc::channel::<ClientPacket>(8);

        // 1st press sends SOS
        call_for_help(&hud, &profile, &tx);
        let first = rx.try_recv().unwrap();
        let Some(client_packet::Payload::Comms(c1)) = first.payload else {
            panic!("expected comms");
        };
        assert_eq!(c1.target_alert_id, "");

        // Simulate server echo back into HUD
        hud.lock().unwrap().push_alert(AlertItem {
            alert_id: "sos-123".into(),
            sender: "Vega".into(),
            kind: AlertKind::Help,
            message: c1.message,
            acked_by: Vec::new(),
            self_acked_at: None,
            received_at: std::time::Instant::now(),
        });

        // 2nd press recalls that SOS and clears it from local HUD
        call_for_help(&hud, &profile, &tx);
        let second = rx.try_recv().unwrap();
        let Some(client_packet::Payload::Comms(c2)) = second.payload else {
            panic!("expected comms");
        };
        assert_eq!(c2.target_alert_id, "sos-123");
        assert!(hud.lock().unwrap().alerts.is_empty());
    }

    #[tokio::test]
    async fn ws_relay_streams_protobuf_and_handles_custom_close_code() {
        use tokio_tungstenite::tungstenite::protocol::CloseFrame;
        use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let got_auth = Arc::new(Mutex::new(String::new()));
        let got_auth_bg = Arc::clone(&got_auth);
        let (received_tx, mut received_rx) = mpsc::channel::<ClientPacket>(4);

        tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_hdr_async(
                sock,
                move |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
                      mut resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
                    if let Some(h) = req.headers().get(AUTHORIZATION) {
                        *got_auth_bg.lock().unwrap() = h.to_str().unwrap_or_default().to_string();
                    }
                    resp.headers_mut()
                        .insert("x-orb-version", HeaderValue::from_static("v0.1-alpha.9"));
                    Ok(resp)
                },
            )
            .await
            .unwrap();

            // Push initial profile packet
            let profile_pkt = ServerPacket {
                timestamp_ms: 1,
                payload: Some(server_packet::Payload::Profile(TelemetryProfile {
                    revision: 1,
                    callsign: "Vega".into(),
                    ..TelemetryProfile::client_default()
                })),
            };
            ws.send(WsMessage::Binary(profile_pkt.encode_to_vec().into()))
                .await
                .unwrap();

            // Wait for a ClientPacket from the client
            if let Some(Ok(WsMessage::Binary(bytes))) = ws.next().await {
                let pkt = ClientPacket::decode(bytes.as_ref()).unwrap();
                let _ = received_tx.send(pkt).await;
            }

            // Close with 4001 (unauthenticated/expired) so the client surfaces Unauthenticated
            let _ = ws
                .close(Some(CloseFrame {
                    code: CloseCode::from(WS_CLOSE_UNAUTHENTICATED),
                    reason: "expired".into(),
                }))
                .await;
        });

        let hud: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let profile: SharedTelemetryProfile =
            Arc::new(RwLock::new(TelemetryProfile::client_default()));
        let (outbound_tx, outbound_rx) = mpsc::channel::<ClientPacket>(8);
        let (_ctx_tx, ctx_rx) = watch::channel(None::<egui::Context>);
        let (_token_tx, token_rx) = watch::channel("orb_live_test".to_string());
        let config = ClientConfig {
            server_grpc_addr: format!("http://{addr}/ws/relay"),
            ..ClientConfig::default()
        };
        let (_addr_tx, addr_rx) = watch::channel(config.server_grpc_addr.clone());

        let handle = tokio::spawn(run_relay_loop(
            config,
            Arc::clone(&hud),
            Arc::clone(&profile),
            outbound_rx,
            ctx_rx,
            token_rx,
            addr_rx,
        ));

        // Wait until profile arrives from the WS server
        tokio::time::timeout(Duration::from_secs(5), async {
            while profile.read().unwrap().callsign != "Vega" {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("timed out waiting for profile over WS");

        assert_eq!(got_auth.lock().unwrap().as_str(), "Bearer orb_live_test");
        assert_eq!(
            hud.lock().unwrap().server_version.as_deref(),
            Some("v0.1-alpha.9")
        );

        call_for_help(&hud, &profile, &outbound_tx);
        let got = tokio::time::timeout(Duration::from_secs(5), received_rx.recv())
            .await
            .expect("timed out waiting for ClientPacket")
            .unwrap();
        assert!(is_help(&got));

        tokio::time::timeout(Duration::from_secs(5), async {
            while hud.lock().unwrap().relay_status != LinkStatus::Unauthenticated {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("timed out waiting for Unauthenticated status on 4001 close");

        drop(outbound_tx);
        handle.abort();
    }
}
