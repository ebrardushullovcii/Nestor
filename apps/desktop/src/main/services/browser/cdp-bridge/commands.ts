import { randomUUID } from "node:crypto";
import {
  type Params,
  type Request,
  type SessionBinding,
  string,
} from "./protocol";
import type { BridgeState} from "./bridge-state";
import { emitToClient } from "./bridge-state";
import { attachLogicalSession, findTarget } from "./pages";
import { forwardToPage } from "./forward";
import { captureScreenshot } from "./screenshots";

const IGNORED_EMULATION_METHODS = new Set([
  "Emulation.setDeviceMetricsOverride",
  "Emulation.clearDeviceMetricsOverride",
]);

/** A command's outcome, or null when this group does not know the command. */
type CommandResult = Params | Promise<Params> | null;

function attachToTarget(
  bridge: BridgeState,
  p: Params,
  callerSessionId?: string,
): Params {
  const target = [...bridge.targets.values()].find(
    (item) => item.info.targetId === p.targetId,
  );
  if (target)
    return {
      sessionId: attachLogicalSession(bridge, target, callerSessionId),
    };
  // A raw page/frame CDP session shares an already-owned descendant's
  // transport. It cannot discover or attach to unrelated Electron targets.
  const descendant = [...bridge.sessions.values()].find(
    (item) => item.nativeTargetId === p.targetId,
  );
  if (!descendant)
    throw new Error("Browser target is not owned by this connection.");
  const sessionId = randomUUID();
  bridge.sessions.set(sessionId, {
    ...descendant,
    ...(callerSessionId ? { parentSessionId: callerSessionId } : {}),
    borrowed: true,
  });
  descendant.target.sessions.add(sessionId);
  return { sessionId };
}

function detachFromTarget(bridge: BridgeState, p: Params): CommandResult {
  const id = string(p.sessionId);
  if (bridge.browserSessions.delete(id)) return {};
  const attached = bridge.sessions.get(id);
  if (attached?.nativeSessionId && !attached.borrowed) {
    const parent = attached.parentSessionId
      ? bridge.sessions.get(attached.parentSessionId)
      : undefined;
    if (!parent)
      throw new Error("The parent browser session is no longer available.");
    // Descendant detach belongs to its parent session. Emitting it at the
    // root with the page's target id makes Playwright close the whole page.
    return forwardToPage(bridge, parent, "Target.detachFromTarget", {
      sessionId: attached.nativeSessionId,
    });
  }
  if (attached) {
    bridge.sessions.delete(id);
    attached.target.sessions.delete(id);
    emitToClient(
      bridge,
      "Target.detachedFromTarget",
      {
        sessionId: id,
        targetId: attached.nativeTargetId ?? attached.target.info.targetId,
      },
      attached.parentSessionId,
    );
  }
  return {};
}

async function createTarget(bridge: BridgeState, p: Params): Promise<Params> {
  if (p.browserContextId && p.browserContextId !== bridge.contextId)
    throw new Error("Unknown browser context.");
  const page = await bridge.host.createPage(string(p.url) || "about:blank");
  await bridge.pendingAttachments.get(page.id);
  const target = bridge.targets.get(page.id);
  if (!target)
    throw new Error("The new browser page closed before it was ready.");
  return { targetId: target.info.targetId };
}

function setAutoAttach(
  bridge: BridgeState,
  p: Params,
  binding?: SessionBinding,
): CommandResult {
  if (binding) {
    return forwardToPage(bridge, binding, "Target.setAutoAttach", {
      ...p,
      // Top-level popups are created by the host and attached after creation.
      // Pausing those synchronously inside Electron's createWindow deadlocks.
      filter: [
        { type: "page", exclude: true },
        { type: "browser", exclude: true },
        {},
      ],
    });
  }
  bridge.autoAttach = p.autoAttach === true;
  if (bridge.autoAttach)
    for (const target of bridge.targets.values()) {
      if (target.sessions.size === 0) attachLogicalSession(bridge, target);
    }
  return {};
}

function setDiscoverTargets(bridge: BridgeState, p: Params): Params {
  bridge.discover = p.discover === true;
  if (bridge.discover)
    for (const target of bridge.targets.values())
      emitToClient(bridge, "Target.targetCreated", {
        targetInfo: target.info,
      });
  return {};
}

function describeTarget(
  bridge: BridgeState,
  p: Params,
  binding?: SessionBinding,
): Params {
  return {
    targetInfo: p.targetId
      ? findTarget(bridge, p.targetId).info
      : (binding?.target.info ?? {
          targetId: "embedded-browser",
          type: "browser",
          title: "",
          url: "",
          attached: true,
        }),
  };
}

/** Finding, opening, following and closing pages. */
export function runTargetCommand(
  bridge: BridgeState,
  request: Request,
  p: Params,
  binding?: SessionBinding,
): CommandResult {
  switch (request.method) {
    case "Target.getBrowserContexts":
      return { browserContextIds: [] };
    case "Target.getTargets":
      return { targetInfos: [...bridge.targets.values()].map((t) => t.info) };
    case "Target.getTargetInfo":
      return describeTarget(bridge, p, binding);
    case "Target.setDiscoverTargets":
      return setDiscoverTargets(bridge, p);
    case "Target.setAutoAttach":
      return setAutoAttach(bridge, p, binding);
    case "Target.attachToBrowserTarget": {
      const sessionId = randomUUID();
      bridge.browserSessions.add(sessionId);
      return { sessionId };
    }
    case "Target.attachToTarget":
      return attachToTarget(bridge, p, request.sessionId);
    case "Target.detachFromTarget":
      return detachFromTarget(bridge, p);
    case "Target.createTarget":
      return createTarget(bridge, p);
    case "Target.closeTarget":
      bridge.host.closePage(findTarget(bridge, p.targetId).page.id);
      return { success: true };
    case "Target.activateTarget":
      bridge.host.selectPage(findTarget(bridge, p.targetId).page.id);
      return {};
    default:
      return null;
  }
}

function sessionCookies(
  bridge: BridgeState,
  method: string,
  p: Params,
): CommandResult {
  if (
    p.browserContextId !== undefined &&
    p.browserContextId !== bridge.contextId
  )
    throw new Error("Unknown browser context.");
  const liveTargets = [...bridge.targets.values()].filter(
    (candidate) => !candidate.page.contents.isDestroyed(),
  );
  const target =
    liveTargets.find((candidate) => !candidate.page.contents.isLoading?.()) ??
    liveTargets[0];
  if (!target)
    throw new Error("A browser page is required for session cookies.");
  // Playwright's APIRequestContext syncs cookies using browser-level Storage
  // commands. Native Storage defaults to Electron's app session, so use an
  // owned page's Network domain to keep reads and writes in its partition.
  return forwardToPage(
    bridge,
    { target },
    method === "Storage.getCookies"
      ? "Network.getAllCookies"
      : "Network.setCookies",
    method === "Storage.getCookies" ? {} : { cookies: p.cookies },
  );
}

/** The few commands that concern the whole browser. */
export function runBrowserCommand(
  bridge: BridgeState,
  method: string,
  p: Params,
): CommandResult {
  switch (method) {
    case "Browser.getVersion":
      return {
        protocolVersion: "1.3",
        product: `Chrome/${process.versions.chrome}`,
        revision: "",
        userAgent: bridge.host.userAgent(),
        jsVersion: process.versions.v8,
      };
    case "Browser.getWindowForTarget":
      if (p.targetId) findTarget(bridge, p.targetId);
      return {
        windowId: 1,
        bounds: {
          left: 0,
          top: 0,
          width: 1100,
          height: 720,
          windowState: "normal",
        },
      };
    case "Browser.setWindowBounds":
    case "Browser.setDownloadBehavior":
      return {};
    case "Storage.getCookies":
    case "Storage.setCookies":
      return sessionCookies(bridge, method, p);
    default:
      return null;
  }
}

async function keepHostFocusEmulation(
  bridge: BridgeState,
  binding: SessionBinding,
): Promise<Params> {
  const enabled = bridge.host.emulateFocus?.(binding.target.page.id) ?? false;
  binding.target.focusEmulated = enabled;
  try {
    return await forwardToPage(
      bridge,
      binding,
      "Emulation.setFocusEmulationEnabled",
      { enabled },
    );
  } catch (error) {
    if (binding.target.focusEmulated === enabled)
      delete binding.target.focusEmulated;
    throw error;
  }
}

function runPageCommand(
  bridge: BridgeState,
  method: string,
  p: Params,
  binding: SessionBinding,
): Promise<Params> | Params {
  if (method === "Page.captureScreenshot" && !binding.nativeSessionId)
    return captureScreenshot(bridge, binding, p);
  if (method === "Page.bringToFront") {
    bridge.host.selectPage(binding.target.page.id);
    return {};
  }
  if (method === "Page.close") {
    bridge.host.closePage(binding.target.page.id);
    return {};
  }
  // Native geometry stays host-owned. Focus emulation is decided by the
  // host (see syncFocusEmulation), never by the automation client.
  if (method === "Emulation.setFocusEmulationEnabled")
    return keepHostFocusEmulation(bridge, binding);
  if (IGNORED_EMULATION_METHODS.has(method)) return {};
  return forwardToPage(bridge, binding, method, p);
}

export async function runCommand(
  bridge: BridgeState,
  request: Request,
): Promise<Params> {
  if (bridge.disposed) throw new Error("Browser connection closed.");
  const { method, sessionId } = request;
  const p = request.params ?? {};
  const binding = sessionId ? bridge.sessions.get(sessionId) : undefined;
  if (sessionId && !binding && !bridge.browserSessions.has(sessionId))
    throw new Error("Browser session is no longer available.");
  const result =
    runTargetCommand(bridge, request, p, binding) ??
    runBrowserCommand(bridge, method, p);
  if (result) return result;
  // Other profile storage and browser-wide commands remain unavailable.
  if (/^(?:Target|Browser|Storage)\./u.test(method))
    throw new Error(`Unsupported scoped browser command: ${method}`);
  if (!binding) throw new Error("A browser page session is required.");
  return runPageCommand(bridge, method, p, binding);
}
