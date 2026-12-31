import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { WebSocket, WebSocketServer } from "ws";
import type {
  Params,
  BrowserCdpHost,
  AttachedPage,
  SessionBinding,
} from "./protocol";

/** `WebSocket.OPEN`, without loading ws before the bridge starts. */
const SOCKET_OPEN = 1;

/** Everything BrowserCdpBridge remembers while the app runs. */
export class BridgeState {
  readonly token = randomBytes(32).toString("hex");
  readonly contextId = randomUUID();
  readonly targets = new Map<string, AttachedPage>();
  readonly sessions = new Map<string, SessionBinding>();
  readonly browserSessions = new Set<string>();
  server: Server | null = null;
  socketServer: WebSocketServer | null = null;
  socket: WebSocket | null = null;
  autoAttach = false;
  discover = false;
  disposed = false;
  removeCreatedListener: (() => void) | null = null;
  readonly pendingAttachments = new Map<string, Promise<void>>();
  readonly tokenWaiters = new Map<string, (tabId: string | null) => void>();

  constructor(readonly host: BrowserCdpHost) {}
}

export function sendToClient(bridge: BridgeState, message: Params): void {
  if (bridge.socket?.readyState === SOCKET_OPEN)
    bridge.socket.send(JSON.stringify(message));
}

export function emitToClient(
  bridge: BridgeState,
  method: string,
  params: Params,
  sessionId?: string,
): void {
  sendToClient(bridge, { method, params, ...(sessionId ? { sessionId } : {}) });
}
