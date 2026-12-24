import { createServer, type Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  NESTOR_COMPANION_ISOLATED_PORT_RANGE,
  NESTOR_COMPANION_PORT_RANGE,
  NESTOR_COMPANION_PROTOCOL_VERSION as protocolVersion,
} from "@nestor/contracts";

export const host = "127.0.0.1";

function bind(server: Server, port: number) {
  return new Promise<boolean>((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException) => {
      server.off("listening", listening);
      if (error.code === "EADDRINUSE" || error.code === "EACCES")
        resolve(false);
      else reject(error);
    };
    const listening = () => {
      server.off("error", failed);
      resolve(true);
    };
    server
      .once("error", failed)
      .once("listening", listening)
      .listen(port, host);
  });
}

export async function serveCompanion(
  waiting: () => boolean,
  accept: (socket: WebSocket, endpoint: string) => void,
  personal = false,
) {
  const ws = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const server = createServer((req, res) => {
    if (
      req.method !== "GET" ||
      req.url !== "/version" ||
      req.headers["x-nestor-install"] !== "probe" ||
      req.headers.host !== host + ":" + req.socket.localPort
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(
      JSON.stringify({
        name: "nestor-companion",
        version: "0.1.0",
        protocolVersion,
        installWaiting: waiting(),
      }),
    );
  });
  server.on("upgrade", (req, socket, head) => {
    if (
      req.url !== "/extension" ||
      req.headers.host !== host + ":" + req.socket.localPort ||
      // Browsers always say who is asking, so a page can't pass for an extension.
      !/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin ?? "")
    ) {
      socket.destroy();
      return;
    }
    ws.handleUpgrade(req, socket, head, (client) =>
      accept(client, req.headers.host + "/extension"),
    );
  });
  // An extension from before 0.3.3 forgets its pairing for good when a Nestor
  // that doesn't know it answers, so only the person's own Nestor goes there.
  const ports = personal
    ? NESTOR_COMPANION_PORT_RANGE
    : NESTOR_COMPANION_ISOLATED_PORT_RANGE;
  for (const port of ports) {
    if (await bind(server, port))
      return {
        port,
        close: async () => {
          for (const client of ws.clients) client.terminate();
          ws.close();
          await new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          });
        },
      };
  }
  ws.close();
  throw new Error("No Nestor Companion port is available.");
}
