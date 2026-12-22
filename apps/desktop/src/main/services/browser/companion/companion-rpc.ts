import type { WebSocket } from "ws";
export type Params = Record<string, unknown>;
export function isObject(value: unknown): value is Params {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export class CompanionConnection {
  readonly tabs = new Set<number>();
  private sequence = 0;
  private leaving = false;
  private abandonedCreates = new Set<number>();
  private requests = new Map<
    number,
    {
      resolve: (result: Params) => void;
      reject: (reason: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  constructor(readonly socket: WebSocket) {}

  request(method: string, params?: Params, timeoutMs = 30000) {
    const id = ++this.sequence;
    return new Promise<Params>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        if (
          typeof params?.tabId === "number" &&
          this.socket.readyState === this.socket.OPEN
        ) {
          this.socket.send(
            JSON.stringify({ type: "rpc_cancel", id }),
            () => undefined,
          );
        }
        if (method === "tabs.create" && params?.group !== false)
          this.abandonedCreates.add(id);
        // The operation name and integer IDs are enough to locate a stall.
        // Never include a page URL, script, form contents or command payload.
        const operation =
          method === "debugger.sendCommand" &&
          typeof params?.method === "string"
            ? params.method
            : method;
        const tab =
          typeof params?.tabId === "number" ? ", tab " + params.tabId : "";
        const error = new Error(
          "The paired browser did not respond. " +
            operation +
            " (request " +
            id +
            tab +
            ", " +
            timeoutMs +
            " ms).",
        );
        error.name = "CompanionRpcTimeout";
        reject(error);
      }, timeoutMs);
      this.requests.set(id, { resolve, reject, timer });
      try {
        this.socket.send(
          JSON.stringify({ type: "rpc", id, method, params }),
          (error) => {
            if (!error) return;
            this.requests.delete(id);
            clearTimeout(timer);
            reject(new Error("The browser connection closed."));
          },
        );
      } catch {
        this.requests.delete(id);
        clearTimeout(timer);
        reject(new Error("Could not send the browser command."));
      }
    });
  }
  receive(message: Params) {
    if (typeof message.id !== "number") return;
    const pending = this.requests.get(message.id);
    if (!pending) {
      if (
        this.abandonedCreates.delete(message.id) &&
        isObject(message.result) &&
        message.result.guardedDiscard === true &&
        typeof message.result.tabId === "number"
      ) {
        // Only the extension can tell if the tab is still ours and inactive.
        const tabId = message.result.tabId;
        void this.request("tabs.remove", { tabId, ifUnclaimed: true }).catch(
          () =>
            console.warn(
              "[Desktop] Could not reconcile late browser tab",
              tabId,
            ),
        );
      }
      return;
    }
    this.requests.delete(message.id);
    clearTimeout(pending.timer);
    if (isObject(message.error)) {
      const { message: detail, code } = message.error;
      pending.reject(
        Object.assign(
          new Error(
            typeof detail === "string" ? detail : "Browser command failed.",
          ),
          { code },
        ),
      );
    } else pending.resolve(isObject(message.result) ? message.result : {});
  }
  /** The person unpaired it here: say so, so it forgets its token. */
  unpaired() {
    this.leaving = true;
    this.socket.send(JSON.stringify({ type: "error", code: "unpaired" }), () =>
      this.socket.close(),
    );
  }
  disconnect() {
    for (const pending of this.requests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("The paired browser disconnected."));
    }
    this.requests.clear();
    this.abandonedCreates.clear();
    if (this.leaving) setTimeout(() => this.socket.terminate(), 1000).unref();
    else this.socket.terminate();
  }
}
