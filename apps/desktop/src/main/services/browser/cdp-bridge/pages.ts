import { randomUUID } from "node:crypto";
import {
  type Params,
  type TargetInfo,
  type BrowserCdpPage,
  type AttachedPage,
  record,
  string,
} from "./protocol";
import type { BridgeState} from "./bridge-state";
import { emitToClient } from "./bridge-state";
import { releaseInputPaintHold, endInputPaint } from "./input-paint";

const GLOBAL_DISCOVERY_EVENTS = new Set([
  "Target.targetCreated",
  "Target.targetInfoChanged",
  "Target.targetDestroyed",
]);

/** Tells the client this page is gone, and stops listening to it. */
function dropPage(bridge: BridgeState, target: AttachedPage): void {
  for (const sessionId of target.sessions) {
    const binding = bridge.sessions.get(sessionId);
    emitToClient(
      bridge,
      "Target.detachedFromTarget",
      { sessionId, targetId: binding?.nativeTargetId ?? target.info.targetId },
      binding?.parentSessionId,
    );
    bridge.sessions.delete(sessionId);
  }
  target.sessions.clear();
  bridge.targets.delete(target.page.id);
  emitToClient(bridge, "Target.targetDestroyed", {
    targetId: target.info.targetId,
  });
  target.dispose();
}

/**
 * Takes one tab away from the automation client without closing it: the
 * client is told the page is gone, and the tab stays open for the person.
 * Used when the person steps into a tab, or a tab is parked for them.
 */
export function releasePage(bridge: BridgeState, id: string): void {
  const target = bridge.targets.get(id);
  if (target) dropPage(bridge, target);
}

/** Hands a released tab back to the automation client. */
export function reclaimPage(
  bridge: BridgeState,
  page: BrowserCdpPage,
): Promise<void> {
  if (bridge.disposed || bridge.targets.has(page.id)) return Promise.resolve();
  return attachPage(bridge, page).catch(() => undefined);
}

/** The page's own frames and workers join the page's session. Returns false for other windows. */
function joinChildSession(
  bridge: BridgeState,
  target: AttachedPage,
  parentSessionId: string,
  params: Params,
  targetInfo: Params,
): boolean {
  const nativeSessionId = string(params.sessionId);
  // Auto-attach is restricted to descendants, never top-level windows.
  if (targetInfo.type === "page" || targetInfo.type === "browser") {
    void target.page.contents.debugger
      .sendCommand("Runtime.runIfWaitingForDebugger", {}, nativeSessionId)
      .catch(() => undefined);
    return false;
  }
  const childId = `${parentSessionId}:${nativeSessionId}`;
  bridge.sessions.set(childId, {
    target,
    nativeSessionId,
    parentSessionId,
    nativeTargetId: string(targetInfo.targetId),
  });
  target.sessions.add(childId);
  params.sessionId = childId;
  params.targetInfo = { ...targetInfo, browserContextId: bridge.contextId };
  return true;
}

/** Passes one page event to every client session that follows that part of the page. */
function passPageEvent(
  bridge: BridgeState,
  target: AttachedPage,
  method: string,
  raw: unknown,
  nativeSessionId?: string,
): void {
  // Never expose global discovery from the page's debugger connection.
  if (!record(raw) || GLOBAL_DISCOVERY_EVENTS.has(method)) return;
  for (const logicalId of [...target.sessions]) {
    const binding = bridge.sessions.get(logicalId);
    if (!binding || binding.nativeSessionId !== (nativeSessionId || undefined))
      continue;
    const params = { ...raw };
    if (
      method === "Target.attachedToTarget" &&
      record(params.targetInfo) &&
      !joinChildSession(bridge, target, logicalId, params, params.targetInfo)
    )
      continue;
    if (method === "Target.detachedFromTarget") {
      const childId = `${logicalId}:${string(params.sessionId)}`;
      bridge.sessions.delete(childId);
      target.sessions.delete(childId);
      params.sessionId = childId;
    }
    emitToClient(bridge, method, params, logicalId);
  }
}

/** Follows the page until the returned function is called. */
function followPage(bridge: BridgeState, target: AttachedPage): () => void {
  const { contents } = target.page;
  const debuggerApi = contents.debugger;
  const onMessage = (
    _event: Electron.Event,
    method: string,
    raw: unknown,
    nativeSessionId?: string,
  ) => passPageEvent(bridge, target, method, raw, nativeSessionId);
  const onChange = () => {
    if (contents.isDestroyed()) return;
    target.info.url = contents.getURL();
    target.info.title = contents.getTitle();
    if (bridge.discover)
      emitToClient(bridge, "Target.targetInfoChanged", {
        targetInfo: target.info,
      });
  };
  const onNavigate = () => {
    delete target.pointerFrame;
    releaseInputPaintHold(target);
    onChange();
  };
  const onClose = () => dropPage(bridge, target);
  debuggerApi.on("message", onMessage);
  contents.on("did-navigate", onNavigate);
  contents.on("did-navigate-in-page", onChange);
  contents.on("page-title-updated", onChange);
  contents.once("destroyed", onClose);
  return () => {
    debuggerApi.removeListener("message", onMessage);
    endInputPaint(target);
    if (contents.isDestroyed()) return;
    contents.removeListener("did-navigate", onNavigate);
    contents.removeListener("did-navigate-in-page", onChange);
    contents.removeListener("page-title-updated", onChange);
    contents.removeListener("destroyed", onClose);
    if (debuggerApi.isAttached()) debuggerApi.detach();
  };
}

export async function attachPage(
  bridge: BridgeState,
  page: BrowserCdpPage,
): Promise<void> {
  if (
    bridge.disposed ||
    page.contents.isDestroyed() ||
    bridge.targets.has(page.id)
  )
    return;
  const debuggerApi = page.contents.debugger;
  if (!debuggerApi.isAttached()) debuggerApi.attach("1.3");
  const focusEmulated = bridge.host.emulateFocus?.(page.id) ?? false;
  await debuggerApi.sendCommand("Emulation.setFocusEmulationEnabled", {
    enabled: focusEmulated,
  });
  const native: unknown = await debuggerApi.sendCommand("Target.getTargetInfo");
  if (bridge.disposed || page.contents.isDestroyed()) return;
  // A tab the host keeps away from automation (the person's own tab) is
  // never announced, even if it was created while a connection was open.
  if (!bridge.host.pages().some((candidate) => candidate.id === page.id))
    return;
  if (!record(native) || !record(native.targetInfo))
    throw new Error("Browser target identity is unavailable.");
  const targetId = string(native.targetInfo.targetId);
  const info: TargetInfo = {
    targetId,
    type: "page",
    title: page.contents.getTitle(),
    url: page.contents.getURL(),
    attached: true,
    browserContextId: bridge.contextId,
  };
  if (page.openerId) {
    const opener = bridge.targets.get(page.openerId);
    if (opener) info.openerId = opener.info.targetId;
  }
  const target: AttachedPage = {
    page,
    info,
    sessions: new Set(),
    focusEmulated,
    dispose: () => undefined,
  };
  bridge.targets.set(page.id, target);
  target.dispose = followPage(bridge, target);
  if (bridge.discover)
    emitToClient(bridge, "Target.targetCreated", { targetInfo: info });
  if (bridge.autoAttach) attachLogicalSession(bridge, target);
}

export function attachLogicalSession(
  bridge: BridgeState,
  target: AttachedPage,
  parentSessionId?: string,
): string {
  const sessionId = randomUUID();
  bridge.sessions.set(sessionId, {
    target,
    ...(parentSessionId ? { parentSessionId } : {}),
  });
  target.sessions.add(sessionId);
  emitToClient(
    bridge,
    "Target.attachedToTarget",
    {
      sessionId,
      targetInfo: target.info,
      waitingForDebugger: false,
    },
    parentSessionId,
  );
  return sessionId;
}

export function findTarget(
  bridge: BridgeState,
  targetId: unknown,
): AttachedPage {
  const target = [...bridge.targets.values()].find(
    (item) => item.info.targetId === targetId,
  );
  if (!target || target.page.contents.isDestroyed())
    throw new Error("Browser target is not owned by this connection.");
  return target;
}
