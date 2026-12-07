import type { SyncChangeEvent, SyncServerMessage } from "@motion-editor/shared";
import { getClientId, getSyncWebSocketUrl } from "./api";

export interface SyncClientCallbacks {
  onRemoteChange: (event: SyncChangeEvent) => void;
  onReconnect?: () => void;
  onStatusChange?: (connected: boolean) => void;
}

const PING_INTERVAL_MS = 30_000;
const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;

export class SyncClient {
  private ws: WebSocket | null = null;
  private pingTimer: number | undefined;
  private reconnectTimer: number | undefined;
  private reconnectAttempt = 0;
  private hasConnectedOnce = false;
  private stopped = false;

  constructor(private readonly callbacks: SyncClientCallbacks) {}

  connect(): void {
    this.stopped = false;
    this.clearReconnectTimer();
    this.cleanupSocket();

    const ws = new WebSocket(getSyncWebSocketUrl());
    this.ws = ws;

    ws.onopen = () => {
      if (this.stopped || this.ws !== ws) return;
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.reconnectAttempt = 0;
      this.callbacks.onStatusChange?.(true);
      if (isReconnect) {
        this.callbacks.onReconnect?.();
      }
      this.startPingTimer();
    };

    ws.onmessage = (ev: MessageEvent) => {
      if (this.ws !== ws || typeof ev.data !== "string") return;
      try {
        const msg = JSON.parse(ev.data) as SyncServerMessage;
        if (msg.kind === "change" && msg.event) {
          if (msg.event.clientId && msg.event.clientId === getClientId()) {
            return;
          }
          this.callbacks.onRemoteChange(msg.event);
        }
      } catch {
        // Ignore malformed WebSocket payloads.
      }
    };

    ws.onclose = () => {
      this.clearPingTimer();
      if (this.ws === ws) {
        this.ws = null;
      }
      this.callbacks.onStatusChange?.(false);
      if (this.stopped) return;

      const delay = Math.min(
        MAX_RETRY_MS,
        INITIAL_RETRY_MS * 2 ** this.reconnectAttempt,
      );
      this.reconnectAttempt += 1;
      this.clearReconnectTimer();
      this.reconnectTimer = window.setTimeout(() => {
        this.reconnectTimer = undefined;
        if (!this.stopped) {
          this.connect();
        }
      }, delay);
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // Ignore close errors; onclose handles reconnection.
      }
    };
  }

  disconnect(): void {
    this.stopped = true;
    this.hasConnectedOnce = false;
    this.reconnectAttempt = 0;
    this.clearPingTimer();
    this.clearReconnectTimer();
    const hadSocket = this.ws !== null;
    this.cleanupSocket();
    if (hadSocket) {
      this.callbacks.onStatusChange?.(false);
    }
  }

  private startPingTimer(): void {
    this.clearPingTimer();
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ kind: "ping" }));
      }
    }, PING_INTERVAL_MS);
  }

  private clearPingTimer(): void {
    if (this.pingTimer !== undefined) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private cleanupSocket(): void {
    if (!this.ws) return;
    const old = this.ws;
    this.ws = null;
    old.onopen = null;
    old.onmessage = null;
    old.onclose = null;
    old.onerror = null;
    try {
      old.close();
    } catch {
      // Ignore close errors.
    }
  }
}
