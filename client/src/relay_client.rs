use std::time::Duration;

use eframe::egui;
use tokio::sync::{mpsc, watch};
use tokio_stream::wrappers::ReceiverStream;
use tonic::Request;
use tonic::metadata::MetadataValue;
use tonic::transport::{Certificate, Channel, ClientTlsConfig};

use crate::config::ClientConfig;
use crate::proto::orb::relay::v1::{
    ClientPacket, ServerPacket, relay_service_client::RelayServiceClient, server_packet,
};
use crate::state::{AlertItem, LinkStatus, SharedHudState};

pub async fn run_relay_loop(
    config: ClientConfig,
    hud_state: SharedHudState,
    mut outbound_rx: mpsc::Receiver<ClientPacket>,
    egui_ctx_rx: watch::Receiver<Option<egui::Context>>,
) {
    let mut backoff = Duration::from_secs(1);
    let max_backoff = Duration::from_secs(30);

    loop {
        set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connecting);

        match connect_channel(&config).await {
            Ok(channel) => {
                let mut client = RelayServiceClient::new(channel);
                let (stream_tx, stream_rx) = mpsc::channel::<ClientPacket>(128);

                let mut req = Request::new(ReceiverStream::new(stream_rx));
                if !config.auth_token.is_empty()
                    && let Ok(val) =
                        MetadataValue::try_from(format!("Bearer {}", config.auth_token))
                {
                    req.metadata_mut().insert("authorization", val);
                }

                match client.stream_relay(req).await {
                    Ok(response) => {
                        backoff = Duration::from_secs(1);
                        set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connected);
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
                                            handle_server_packet(pkt, &hud_state, &egui_ctx_rx);
                                        }
                                        Ok(None) => {
                                            tracing::warn!("Relay stream closed by server");
                                            break;
                                        }
                                        Err(err) => {
                                            tracing::warn!("Relay stream error: {err}");
                                            set_status(
                                                &hud_state,
                                                &egui_ctx_rx,
                                                LinkStatus::Error(err.message().to_string()),
                                            );
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Err(err) => {
                        tracing::warn!("Relay Connect RPC failed: {err}");
                        set_status(
                            &hud_state,
                            &egui_ctx_rx,
                            LinkStatus::Error(err.message().to_string()),
                        );
                    }
                }
            }
            Err(err) => {
                tracing::debug!("Relay TLS/channel connect failed: {err}");
                set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
            }
        }

        // Drain stale telemetry while offline so we don't burst old frames on reconnect
        while outbound_rx.try_recv().is_ok() {}

        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(max_backoff);
    }
}

async fn connect_channel(
    config: &ClientConfig,
) -> Result<Channel, Box<dyn std::error::Error + Send + Sync>> {
    let mut endpoint = Channel::from_shared(config.server_grpc_addr.clone())?
        .connect_timeout(Duration::from_secs(5))
        .tcp_keepalive(Some(Duration::from_secs(30)));

    if config.server_grpc_addr.starts_with("https://") {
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

fn handle_server_packet(
    pkt: ServerPacket,
    hud_state: &SharedHudState,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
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
