use std::pin::Pin;

use eframe::egui;
use sc_telemetry_proto::v1::TelemetryStreamResponse;
use tokio::sync::watch;

use crate::state::{LinkStatus, SharedHudState};
use crate::throttler::TelemetryThrottler;

pub mod mock;
pub mod sc_stream;

/// A boxed, Send future used as the trait-object-friendly return of
/// [`TelemetrySource::next_frame`].
pub type BoxFuture<'a, T> = Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

/// A source of telemetry frames. Returning `None` ends the stream.
pub trait TelemetrySource: Send {
    fn next_frame(&mut self) -> BoxFuture<'_, Option<TelemetryStreamResponse>>;
}

/// Drains a [`TelemetrySource`] into the throttler until the source ends.
#[allow(dead_code)] // test-only boundary; exercised by the synthetic test in fetcher::mock
pub async fn pump<S: TelemetrySource>(mut source: S, mut throttler: TelemetryThrottler) {
    while let Some(frame) = source.next_frame().await {
        throttler.ingest(frame).await;
    }
}

pub(crate) fn set_status(
    hud_state: &SharedHudState,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
    status: LinkStatus,
) {
    {
        let mut guard = hud_state.lock().unwrap();
        if guard.sc_status == status {
            return;
        }
        guard.sc_status = status;
    }
    if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
        ctx.request_repaint();
    }
}

pub(crate) fn set_auth_error(
    hud_state: &SharedHudState,
    egui_ctx_rx: &watch::Receiver<Option<egui::Context>>,
    err: Option<String>,
) {
    {
        let mut guard = hud_state.lock().unwrap();
        if guard.sc_auth_error == err {
            return;
        }
        guard.sc_auth_error = err;
    }
    if let Some(ctx) = egui_ctx_rx.borrow().as_ref() {
        ctx.request_repaint();
    }
}