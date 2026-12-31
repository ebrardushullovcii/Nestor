import { setTimeout as delay } from "node:timers/promises";
import type { TabState } from "./tab-state";

export function readPageRequests(tab: TabState) {
  tab.network.inspectRequestPostData = async (requestId, sessionId) => {
    if (tab.isDetached) return null;
    const result = await tab.options.transport
      .sendCdp<{
        postData?: string;
      }>(
        tab.options.browserId,
        tab.options.tabId,
        "Network.getRequestPostData",
        { requestId },
        sessionId,
      )
      .catch(() => null);
    return typeof result?.postData === "string" ? result.postData : null;
  };
  tab.network.inspectResponseBody = async (requestId, sessionId) => {
    const read = () =>
      tab.options.transport
        .sendCdp<{
          body?: string;
          base64Encoded?: boolean;
        }>(
          tab.options.browserId,
          tab.options.tabId,
          "Network.getResponseBody",
          { requestId },
          sessionId,
        )
        .catch(() => null);
    if (tab.isDetached) return null;
    let result = await read();
    if (!result && !tab.isDetached) {
      // Network.responseReceived can arrive just before loadingFinished makes
      // the body readable over CDP; allow one brief settle tick.
      await delay(25).catch(() => undefined);
      if (!tab.isDetached) result = await read();
    }
    if (typeof result?.body !== "string") return null;
    return result.base64Encoded
      ? Buffer.from(result.body, "base64").toString("utf8")
      : result.body;
  };
}
