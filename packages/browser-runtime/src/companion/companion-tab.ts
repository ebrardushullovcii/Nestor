import {
  type FrameWorld,
  type CompanionTabOptions,
  TabState,
} from "./tab/tab-state";
import {
  checkTab,
  sendToTab,
  setFocusEmulated,
  waitForQuiet,
} from "./tab/commands";

import {
  waitIfActiveAfterClick,
  waitForPostClickSettle,
} from "./tab/click-waits";
import { frameTree, currentUrl, refreshFrames } from "./tab/frames";
import { attachTab, disposeTab } from "./tab/session";
import {
  frameOf,
  callInFrame,
  onElement,
  elementObjectId,
  resolveNode,
  releaseNode,
  ownerBox,
  toViewport,
} from "./tab/elements";
import { pointOf } from "./tab/click-point";
import { setTimeout as delay } from "node:timers/promises";

export class CompanionTab extends TabState {
  constructor(options: CompanionTabOptions) {
    super(options);
    readPageRequests(this);
  }

  check() {
    return checkTab(this);
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ) {
    return sendToTab<T>(this, method, params, sessionId);
  }

  setFocusEmulated(enabled: boolean) {
    return setFocusEmulated(this, enabled);
  }

  markBeforeClick() {
    return Date.now();
  }

  waitIfActiveAfterClick(sinceMs: number, signal?: AbortSignal) {
    return waitIfActiveAfterClick(this, sinceMs, signal);
  }

  waitForPostClickSettle(sinceMs: number, signal?: AbortSignal) {
    return waitForPostClickSettle(this, sinceMs, signal);
  }

  quiet() {
    return waitForQuiet(this);
  }

  attach() {
    return attachTab(this);
  }

  dispose(close: boolean) {
    return disposeTab(this, close);
  }

  frameTree(sessionId?: string) {
    return frameTree(this, sessionId);
  }

  currentUrl() {
    return currentUrl(this);
  }

  refreshFrames(options?: { includeClosedRoots: boolean }) {
    return refreshFrames(this, options);
  }

  binding(ref: string) {
    return frameOf(this, ref);
  }

  call<T>(
    world: FrameWorld,
    declaration: string,
    args: unknown[] = [],
    objects: string[] = [],
    objectId = world.objectId,
  ): Promise<T> {
    return callInFrame<T>(this, world, declaration, args, objects, objectId);
  }

  element<T>(ref: string, operation: string, ...args: unknown[]): Promise<T> {
    return onElement<T>(this, ref, operation, ...args);
  }

  elementId(ref: string) {
    return elementObjectId(this, ref);
  }

  resolve(world: FrameWorld, backendNodeId: number) {
    return resolveNode(this, world, backendNodeId);
  }

  release(world: FrameWorld, objectId: string) {
    return releaseNode(this, world, objectId);
  }

  ownerBox(world: FrameWorld, point?: { x: number; y: number }) {
    return ownerBox(this, world, point);
  }

  toViewport(world: FrameWorld, point?: { x: number; y: number }) {
    return toViewport(this, world, point);
  }

  point(ref: string) {
    return pointOf(this, ref);
  }
}

function readPageRequests(tab: TabState) {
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
