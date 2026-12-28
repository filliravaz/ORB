use std::sync::Arc;

use eframe::egui;
use sc_telemetry_client::{ConnectionStatus, PASSPHRASE_HINT, Passphrase, stream};
use sc_telemetry_proto::v1::TelemetryStreamResponse;
use tokio::sync::{mpsc, watch};

use crate::fetcher::{BoxFuture, TelemetrySource, set_auth_error, set_status};
use crate::state::{LinkStatus, SharedHudState};
use crate::throttler::TelemetryThrottler;

/// The SDK's frame watch channel as a [`TelemetrySource`]. Ends (yields `None`)
/// when the watch sender is dropped, i.e. when the game task stops.
struct ScStreamSource {
    frames: watch::Receiver<Option<TelemetryStreamResponse>>,
}

impl TelemetrySource for ScStreamSource {
    fn next_frame(&mut self) -> BoxFuture<'_, Option<TelemetryStreamResponse>> {
        Box::pin(async move {
            loop {
                if self.frames.changed().await.is_err() {
                    return None;
                }
                // The watch carries `None` between sessions; keep waiting for a frame.
                if let Some(frame) = self.frames.borrow_and_update().clone() {
                    return Some(frame);
                }
            }
        })
    }
}

pub async fn run_sc_telemetry_loop(
    mut sc_target_rx: watch::Receiver<(String, bool)>,
    initial_passphrase: Option<String>,
    hud_state: SharedHudState,
    mut throttler: TelemetryThrottler,
    mut egui_ctx_rx: watch::Receiver<Option<egui::Context>>,
    mut passphrase_rx: mpsc::UnboundedReceiver<String>,
) {
    let mut egui_ctx_bound = false;
    if let Some(ctx) = egui_ctx_rx.borrow().clone() {
        throttler.set_egui_ctx(ctx);
        egui_ctx_bound = true;
    }

    let mut current_passphrase = match initial_passphrase.as_deref() {
        Some(raw) => match Passphrase::parse(raw) {
            Ok(parsed) => parsed,
            Err(err) => {
                set_auth_error(&hud_state, &egui_ctx_rx, Some(err.to_string()));
                None
            }
        },
        None => None,
    };

    let mut after_rejection = false;
    let mut sc_target_open = true;

    loop {
        let (sc_addr, mock_sc) = sc_target_rx.borrow_and_update().clone();
        if mock_sc {
            crate::fetcher::mock::run_mock_telemetry(
                Arc::clone(&hud_state),
                &mut throttler,
                &egui_ctx_rx,
                &mut sc_target_rx,
            )
            .await;
            continue;
        }

        let (senders, mut receivers) = stream::channels();
        let task = stream::spawn(
            stream::Dial {
                addr: sc_addr,
                passphrase: current_passphrase.clone(),
                after_rejection,
                fast_until: None,
            },
            senders,
        );

        let mut source = ScStreamSource {
            frames: receivers.frames,
        };
        let mut was_unauthenticated = false;

        loop {
            tokio::select! {
                res = egui_ctx_rx.changed(), if !egui_ctx_bound => {
                    if res.is_ok() {
                        if let Some(ctx) = egui_ctx_rx.borrow_and_update().clone() {
                            throttler.set_egui_ctx(ctx);
                            egui_ctx_bound = true;
                        }
                    } else {
                        egui_ctx_bound = true;
                    }
                }
                res = receivers.status.changed() => {
                    if res.is_err() {
                        break;
                    }
                    let status = receivers.status.borrow_and_update().clone();
                    match status {
                        ConnectionStatus::Disconnected { last_error: None } => {
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Disconnected);
                        }
                        ConnectionStatus::Disconnected { last_error: Some(err) } => {
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Error(err));
                        }
                        ConnectionStatus::Connecting => {
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connecting);
                        }
                        ConnectionStatus::Connected => {
                            was_unauthenticated = false;
                            set_auth_error(&hud_state, &egui_ctx_rx, None);
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Connected);
                        }
                        ConnectionStatus::Unauthenticated => {
                            was_unauthenticated = true;
                            set_auth_error(&hud_state, &egui_ctx_rx, Some(PASSPHRASE_HINT.to_string()));
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Unauthenticated);
                        }
                        ConnectionStatus::Stale => {
                            set_status(&hud_state, &egui_ctx_rx, LinkStatus::Error("stale stream".to_string()));
                        }
                    }
                }
                frame = source.next_frame() => {
                    let Some(frame) = frame else {
                        break;
                    };
                    throttler.ingest(frame).await;
                }
                res = sc_target_rx.changed(), if sc_target_open => {
                    if res.is_ok() {
                        task.abort();
                        break;
                    }
                    sc_target_open = false;
                }
                maybe_raw = passphrase_rx.recv() => {
                    let Some(raw) = maybe_raw else {
                        task.abort();
                        return;
                    };
                    match Passphrase::parse(&raw) {
                        Ok(parsed) => {
                            current_passphrase = parsed;
                            after_rejection = was_unauthenticated;
                            set_auth_error(&hud_state, &egui_ctx_rx, None);
                            task.abort();
                            break;
                        }
                        Err(err) => {
                            set_auth_error(&hud_state, &egui_ctx_rx, Some(err.to_string()));
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proto::orb::relay::v1::{ClientPacket, TelemetryProfile, client_packet};
    use crate::state::HudState;
    use sc_telemetry_mock::{MockServer, sample_frames};
    use std::sync::{Arc, Mutex, RwLock};
    use std::time::Duration;

    #[tokio::test]
    async fn streams_from_sdk_mock_server_with_passphrase() {
        let mock = MockServer::builder()
            .frames(sample_frames(15))
            .passphrase("orb-test-passphrase")
            .start()
            .await;

        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(32);
        let (_ctx_tx, ctx_rx) = watch::channel(None);
        let (pass_tx, pass_rx) = mpsc::unbounded_channel();

        let throttler = TelemetryThrottler::new(
            Arc::new(RwLock::new(TelemetryProfile::client_default())),
            Arc::clone(&hud_state),
            relay_tx,
        );

        let (_sc_tx, sc_rx) = watch::channel((mock.addr().to_string(), false));
        let handle = tokio::spawn(run_sc_telemetry_loop(
            sc_rx,
            Some("orb-test-passphrase".to_string()),
            Arc::clone(&hud_state),
            throttler,
            ctx_rx,
            pass_rx,
        ));

        let pkt = tokio::time::timeout(Duration::from_secs(5), relay_rx.recv())
            .await
            .expect("timed out waiting for throttled telemetry packet")
            .expect("relay channel closed");

        assert!(matches!(
            pkt.payload,
            Some(client_packet::Payload::Position(_) | client_packet::Payload::Status(_))
        ));
        assert_eq!(hud_state.lock().unwrap().sc_status, LinkStatus::Connected);

        drop(pass_tx);
        handle.abort();
    }

    #[tokio::test]
    async fn handles_unauthenticated_and_reconnects_with_new_passphrase() {
        let mock = MockServer::builder()
            .frames(sample_frames(20))
            .passphrase("correct-secret")
            .start()
            .await;

        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(32);
        let (_ctx_tx, ctx_rx) = watch::channel(None);
        let (pass_tx, pass_rx) = mpsc::unbounded_channel();

        let throttler = TelemetryThrottler::new(
            Arc::new(RwLock::new(TelemetryProfile::client_default())),
            Arc::clone(&hud_state),
            relay_tx,
        );

        let (_sc_tx, sc_rx) = watch::channel((mock.addr().to_string(), false));
        let handle = tokio::spawn(run_sc_telemetry_loop(
            sc_rx,
            Some("wrong-secret".to_string()),
            Arc::clone(&hud_state),
            throttler,
            ctx_rx,
            pass_rx,
        ));

        // Wait until status transitions to Unauthenticated
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if hud_state.lock().unwrap().sc_status == LinkStatus::Unauthenticated {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("timed out waiting for Unauthenticated status");

        // Supply the right passphrase at runtime and verify recovery
        pass_tx.send("correct-secret".to_string()).unwrap();

        let pkt = tokio::time::timeout(Duration::from_secs(5), relay_rx.recv())
            .await
            .expect("timed out waiting for telemetry after passphrase update")
            .expect("relay channel closed");

        assert!(matches!(
            pkt.payload,
            Some(client_packet::Payload::Position(_) | client_packet::Payload::Status(_))
        ));
        assert_eq!(hud_state.lock().unwrap().sc_status, LinkStatus::Connected);

        drop(pass_tx);
        handle.abort();
    }

    #[tokio::test]
    async fn switches_from_mock_to_stream_on_target_change() {
        use sc_telemetry_proto::v1::{VehicleFrame, VehicleState};

        let frames = vec![TelemetryStreamResponse {
            vehicle: Some(VehicleFrame {
                state: Some(VehicleState {
                    name: "Aegis Gladius".to_string(),
                    ..VehicleState::default()
                }),
            }),
            ..TelemetryStreamResponse::default()
        }];
        let mock = MockServer::builder()
            .frames(frames)
            .passphrase("orb-switch-pass")
            .start()
            .await;

        let hud_state: SharedHudState = Arc::new(Mutex::new(HudState::default()));
        let (relay_tx, mut relay_rx) = mpsc::channel::<ClientPacket>(32);
        let (_ctx_tx, ctx_rx) = watch::channel(None);
        let (pass_tx, pass_rx) = mpsc::unbounded_channel();

        let throttler = TelemetryThrottler::new(
            Arc::new(RwLock::new(TelemetryProfile::client_default())),
            Arc::clone(&hud_state),
            relay_tx,
        );

        let (sc_tx, sc_rx) = watch::channel((String::new(), true));
        let handle = tokio::spawn(run_sc_telemetry_loop(
            sc_rx,
            Some("orb-switch-pass".to_string()),
            Arc::clone(&hud_state),
            throttler,
            ctx_rx,
            pass_rx,
        ));

        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if hud_state.lock().unwrap().telemetry.ship_name == "Drake Cutlass Black" {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("timed out waiting for mock telemetry");

        sc_tx.send((mock.addr().to_string(), false)).unwrap();

        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if hud_state.lock().unwrap().telemetry.ship_name == "Aegis Gladius" {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("timed out waiting for real stream after switching off mock");

        // Drain channel check and make sure dropping sc_tx does not panic or stop streaming.
        drop(sc_tx);
        let _ = relay_rx.try_recv();

        drop(pass_tx);
        handle.abort();
    }
}