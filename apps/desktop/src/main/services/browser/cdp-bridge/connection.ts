import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { RawData, WebSocket } from "ws";
import { type Request, record } from "./protocol";
import type { BridgeState} from "./bridge-state";
import { sendToClient } from "./bridge-state";
import { attachPage } from "./pages";
import { runCommand } from "./commands";

/** Only the run that holds this connection's secret may connect, one at a time. */
function mayConnect(bridge: BridgeState, request: IncomingMessage): boolean {
  const supplied = Buffer.from(request.headers.authorization ?? "");
  const expected = Buffer.from(`Bearer ${bridge.token}`);
  return (
    supplied.length === expected.length &&
    timingSafeEqual(supplied, expected) &&
    request.url === "/browser" &&
    !request.headers.origin &&
    !bridge.socket
  );
}

/** One command from the client, or null when the message is not a command. */
function readRequest(data: RawData, isBinary: boolean): Request | null {
  if (isBinary) return null;
  let parsed: unknown;
  try {
    const buffer = Buffer.isBuffer(data)
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.from(data);
    parsed = JSON.parse(buffer.toString("utf8"));
  } catch {
    return null;
  }
  if (
    !record(parsed) ||
    !Number.isInteger(parsed.id) ||
    typeof parsed.method !== "string" ||
    (parsed.params !== undefined && !record(parsed.params)) ||
    (parsed.sessionId !== undefined && typeof parsed.sessionId !== "string")
  )
    return null;
  return parsed as unknown as Request;
}

function answerRequest(bridge: BridgeState, request: Request): void {
  const session = request.sessionId ? { sessionId: request.sessionId } : {};
  void runCommand(bridge, request).then(
    (result) => sendToClient(bridge, { id: request.id, result, ...session }),
    (error) =>
      sendToClient(bridge, {
        id: request.id,
        error: {
          code: -32000,
          // Protocol errors are private to the runtime, never a renderer event.
          message:
            error instanceof Error
              ? error.message
              : "Browser operation failed.",
        },
        ...session,
      }),
  );
}

function serveClient(bridge: BridgeState, client: WebSocket): void {
  bridge.socket = client;
  client.on("message", (data, isBinary) => {
    const request = readRequest(data, isBinary);
    if (request) answerRequest(bridge, request);
    else client.close(1003);
  });
  client.on("error", () => client.terminate());
  client.on("close", () => detachAll(bridge));
}

/** Pages opened later join the connection as they appear. */
function followNewPages(bridge: BridgeState): void {
  bridge.removeCreatedListener = bridge.host.onPageCreated((page) => {
    const pending = attachPage(bridge, page).finally(() => {
      if (bridge.pendingAttachments.get(page.id) === pending)
        bridge.pendingAttachments.delete(page.id);
    });
    bridge.pendingAttachments.set(page.id, pending);
    void pending.catch(() => undefined); // A page closed during attachment has no live target.
  });
}

export async function openConnection(bridge: BridgeState): Promise<{
  endpoint: string;
  headers: Record<string, string>;
}> {
  // Before the guard: the guard and the claim below must run in one turn.
  const { WebSocketServer } = await import("ws");
  if (bridge.server || bridge.disposed)
    throw new Error("Browser connection is not available.");
  const server = createServer((_request, response) => {
    response.writeHead(404);
    response.end();
  });
  const socketServer = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024 * 1024,
  });
  bridge.server = server;
  bridge.socketServer = socketServer;
  server.on("upgrade", (request, socket, head) => {
    if (!mayConnect(bridge, request)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    socketServer.handleUpgrade(request, socket, head, (client) =>
      serveClient(bridge, client),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  followNewPages(bridge);
  await Promise.all(
    bridge.host.pages().map((page) => attachPage(bridge, page)),
  );
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Browser transport did not start.");
  return {
    endpoint: `ws://127.0.0.1:${address.port}/browser`,
    headers: { Authorization: `Bearer ${bridge.token}` },
  };
}

export function detachAll(bridge: BridgeState): void {
  for (const target of bridge.targets.values()) target.dispose();
  bridge.targets.clear();
  bridge.sessions.clear();
  bridge.browserSessions.clear();
  bridge.autoAttach = false;
  bridge.discover = false;
}

export function closeConnection(bridge: BridgeState): void {
  if (bridge.disposed) return;
  bridge.disposed = true;
  for (const resolve of [...bridge.tokenWaiters.values()]) resolve(null);
  bridge.tokenWaiters.clear();
  bridge.removeCreatedListener?.();
  bridge.removeCreatedListener = null;
  bridge.socket?.terminate();
  bridge.socket = null;
  detachAll(bridge);
  bridge.socketServer?.close();
  bridge.socketServer = null;
  bridge.server?.closeAllConnections?.();
  bridge.server?.close();
  bridge.server = null;
}
