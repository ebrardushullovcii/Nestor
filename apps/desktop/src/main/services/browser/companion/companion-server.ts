import { createServer, type Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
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
    const origin = req.headers.origin;
    if (
      req.url !== "/extension" ||
      req.headers.host !== host + ":" + req.socket.localPort ||
      (origin !== undefined && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin))
    ) {
      socket.destroy();
      return;
    }
    ws.handleUpgrade(req, socket, head, (client) =>
      accept(client, req.headers.host + "/extension"),
    );
  });
  for (const port of NESTOR_COMPANION_PORT_RANGE) {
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
