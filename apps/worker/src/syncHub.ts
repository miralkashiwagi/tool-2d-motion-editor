import type {
  SyncChangeEvent,
  SyncServerMessage,
} from "@motion-editor/shared";
import type { Env } from "./storage";

/**
 * Durable Object hub that maintains active WebSocket connections using the
 * Hibernation API and broadcasts change notifications to connected clients.
 */
export class SyncHub {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (
      url.pathname === "/connect" &&
      request.headers.get("Upgrade")?.toLowerCase() === "websocket"
    ) {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      this.state.acceptWebSocket(server);
      try {
        server.send(
          JSON.stringify({
            kind: "connected",
            timestamp: new Date().toISOString(),
          } satisfies SyncServerMessage),
        );
      } catch {
        // Ignore initial send errors
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/broadcast" && method === "POST") {
      const event = (await request.json()) as SyncChangeEvent;
      const payload = JSON.stringify({
        kind: "change",
        event,
      } satisfies SyncServerMessage);

      let delivered = 0;
      for (const ws of this.state.getWebSockets()) {
        try {
          ws.send(payload);
          delivered++;
        } catch {
          // Ignore send failures on stale sockets
        }
      }

      return new Response(JSON.stringify({ ok: true, delivered }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response("Not Found", { status: 404 });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string") return;

    let isPing = false;
    const trimmed = message.trim();
    if (trimmed === "ping") {
      isPing = true;
    } else if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as { kind?: unknown };
        if (parsed && parsed.kind === "ping") {
          isPing = true;
        }
      } catch {
        // Ignore non-JSON messages
      }
    }

    if (isPing) {
      try {
        ws.send(
          JSON.stringify({
            kind: "pong",
            timestamp: new Date().toISOString(),
          } satisfies SyncServerMessage),
        );
      } catch {
        // Ignore send errors
      }
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Ignore close errors
    }
  }

  webSocketError(ws: WebSocket): void {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Ignore close errors
    }
  }
}

/**
 * Notify the global SyncHub Durable Object of a state change.
 * Swallows errors so primary API/MCP mutations are never disrupted.
 */
export async function notifySyncHub(
  env: Env,
  event: SyncChangeEvent,
): Promise<void> {
  if (!env.SYNC_HUB) return;
  try {
    const stub = env.SYNC_HUB.get(env.SYNC_HUB.idFromName("global"));
    await stub.fetch("https://sync-hub/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });
  } catch (err) {
    console.error("Failed to notify SyncHub:", err);
  }
}
