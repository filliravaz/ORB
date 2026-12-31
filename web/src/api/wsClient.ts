import { apiFetch } from './http';
import type { WsEnvelope } from '../types/telemetry';

interface WsTicketResponse {
  ticket: string;
  expiresInSeconds: number;
}

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface FleetWsCallbacks {
  onStatusChange: (status: WsConnectionStatus) => void;
  onEnvelope: (envelope: WsEnvelope) => void;
}

export interface ReplayWsHandlers {
  onOpen?: () => void;
  onClose?: (event: CloseEvent) => void;
  onError?: () => void;
  onEnvelope: (envelope: WsEnvelope) => void;
}

export interface ReplayWsConnection {
  sendCommand: (cmd: {
    cmd: 'play' | 'pause' | 'seek';
    speed?: number;
    offsetMs?: number;
  }) => void;
  close: () => void;
}

export async function requestWsTicket(): Promise<string> {
  const res = await apiFetch<WsTicketResponse>('/api/ws-ticket', {
    method: 'POST',
  });
  return res.ticket;
}

export async function requestSelfWsTicket(): Promise<string> {
  const res = await apiFetch<WsTicketResponse>('/api/me/ws-ticket', {
    method: 'POST',
  });
  return res.ticket;
}

function buildWsUrl(path: string, ticket: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL(`${protocol}//${window.location.host}${path}`);
  url.searchParams.set('ticket', ticket);
  return url.toString();
}

export class FleetWsClient {
  private callbacks: FleetWsCallbacks;
  private wsPath: string;
  private fetchTicket: () => Promise<string>;
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private attempt = 0;
  private stopped = false;

  constructor(
    callbacks: FleetWsCallbacks,
    options?: { path?: string; fetchTicket?: () => Promise<string> },
  ) {
    this.callbacks = callbacks;
    this.wsPath = options?.path ?? '/ws/fleet';
    this.fetchTicket = options?.fetchTicket ?? requestWsTicket;
  }

  start(): void {
    this.stopped = false;
    this.attempt = 0;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      const ws = this.socket;
      this.socket = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close(1000, 'Client disconnect');
      }
    }
    this.callbacks.onStatusChange('disconnected');
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.callbacks.onStatusChange('connecting');

    try {
      const ticket = await this.fetchTicket();
      if (this.stopped) return;

      const ws = new WebSocket(buildWsUrl(this.wsPath, ticket));
      this.socket = ws;

      ws.onopen = () => {
        if (this.stopped || this.socket !== ws) return;
        this.attempt = 0;
        this.callbacks.onStatusChange('connected');
      };

      ws.onmessage = (event) => {
        if (this.stopped || this.socket !== ws || typeof event.data !== 'string') return;
        try {
          const envelope = JSON.parse(event.data) as WsEnvelope;
          this.callbacks.onEnvelope(envelope);
        } catch {
          // Ignore malformed JSON frames
        }
      };

      ws.onerror = () => {
        // Error triggers onclose which handles backoff reconnect
      };

      ws.onclose = () => {
        if (this.socket === ws) {
          this.socket = null;
        }
        if (this.stopped) return;
        this.callbacks.onStatusChange('disconnected');
        this.scheduleReconnect();
      };
    } catch {
      if (this.stopped) return;
      this.callbacks.onStatusChange('disconnected');
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const baseDelay = Math.min(30_000, 1000 * Math.pow(2, this.attempt));
    const jitter = Math.floor(Math.random() * 400);
    this.attempt = Math.min(this.attempt + 1, 6);

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, baseDelay + jitter);
  }
}

export class SelfTelemetryWsClient extends FleetWsClient {
  constructor(callbacks: FleetWsCallbacks) {
    super(callbacks, {
      path: '/ws/me/telemetry',
      fetchTicket: requestSelfWsTicket,
    });
  }
}

export async function openReplayWebSocket(
  recordingId: string,
  handlers: ReplayWsHandlers,
): Promise<ReplayWsConnection> {
  const ticket = await requestWsTicket();
  const ws = new WebSocket(
    buildWsUrl(`/ws/recordings/${encodeURIComponent(recordingId)}/replay`, ticket),
  );

  ws.onopen = () => {
    handlers.onOpen?.();
  };

  ws.onmessage = (event) => {
    if (typeof event.data !== 'string') return;
    try {
      const envelope = JSON.parse(event.data) as WsEnvelope;
      handlers.onEnvelope(envelope);
    } catch {
      // Ignore malformed JSON frames
    }
  };

  ws.onerror = () => {
    handlers.onError?.();
  };

  ws.onclose = (event) => {
    handlers.onClose?.(event);
  };

  return {
    sendCommand: (cmd) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(cmd));
      }
    },
    close: () => {
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close(1000, 'Replay closed');
      }
    },
  };
}
