import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { WebContents } from "electron";
import type { WebSocket, WebSocketServer } from "ws";

/** `WebSocket.OPEN`, without loading ws before the bridge starts. */
const SOCKET_OPEN = 1;
const WAIT_FOR_PAINT =
  "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))";
/** Coalesce hidden-view compositor frame subscriptions across sequential input steps. */
const INPUT_PAINT_HOLD_MS = 150;
const WAKE_PAGE_METHODS = new Set([
  "Runtime.evaluate",
  "Runtime.callFunctionOn",
  "Runtime.awaitPromise",
  "Runtime.runScript",
  "Page.navigate",
  "Page.reload",
  "Page.getLayoutMetrics",
  "Page.captureScreenshot",
  "Page.printToPDF",
  "Page.createIsolatedWorld",
]);
const IGNORED_EMULATION_METHODS = new Set([
  "Emulation.setDeviceMetricsOverride",
  "Emulation.clearDeviceMetricsOverride",
]);

type Params = Record<string, unknown>;
interface Request {
  id: number;
  method: string;
  params?: Params;
  sessionId?: string;
}
interface TargetInfo extends Params {
  targetId: string;
  type: string;
  title: string;
  url: string;
  attached: boolean;
  browserContextId: string;
}
export interface BrowserCdpPage {
  id: string;
  contents: WebContents;
  openerId?: string;
}
export interface BrowserCdpHost {
  pages(): readonly BrowserCdpPage[];
  createPage(url: string): Promise<BrowserCdpPage>;
  closePage(id: string): void;
  selectPage(id: string): void;
  onPageCreated(listener: (page: BrowserCdpPage) => void): () => void;
  userAgent(): string;
  emulateFocus?(pageId?: string): boolean;
  /**
   * Automation is about to send keyboard or pointer input to this page.
   * `pointerDown` is set for a pressed pointer button, which the page then
   * reports once as a mouse-down of its own. `keyDown` identifies the key
   * before the corresponding before-input-event arrives.
   */
  onAutomationInput?(
    pageId: string,
    input?: {
      pointerDown: boolean;
      keyDown?: { code: string; key: string } | null;
    },
  ): void;
  /** Keep hidden pages awake only while browser commands need them. */
  onAutomationCommand?(
    pageId: string,
    active: boolean,
    needsFocus?: boolean,
  ): void | Promise<void>;
}
interface AttachedPage {
  page: BrowserCdpPage;
  info: TargetInfo;
  sessions: Set<string>;
  focusEmulated?: boolean;
  pointerFrame?: Promise<unknown>;
  paintSubscriptions?: number;
  inputPaintHeld?: boolean;
  inputPaintTimer?: ReturnType<typeof setTimeout>;
  inputPaintUntil?: number;
  dispose: () => void;
}
interface SessionBinding {
  target: AttachedPage;
  nativeSessionId?: string;
  parentSessionId?: string;
  nativeTargetId?: string;
  borrowed?: boolean;
}

function record(value: unknown): value is Params {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * A single-client, authenticated CDP endpoint for app-owned browser pages only.
 * Electron's app-wide remote-debugging port is never enabled. Browser/Target
 * commands are implemented here; page commands use that page's Debugger API.
 * The app renderer is not a target and cannot be attached by guessing an id.
 */
export class BrowserCdpBridge {
  private readonly token = randomBytes(32).toString("hex");
  private readonly contextId = randomUUID();
  private readonly targets = new Map<string, AttachedPage>();
  private readonly sessions = new Map<string, SessionBinding>();
  private readonly browserSessions = new Set<string>();
  private server: Server | null = null;
  private socketServer: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private autoAttach = false;
  private discover = false;
  private disposed = false;
  private removeCreatedListener: (() => void) | null = null;
  private readonly pendingAttachments = new Map<string, Promise<void>>();
  private readonly tokenWaiters = new Map<
    string,
    (tabId: string | null) => void
  >();

  constructor(private readonly host: BrowserCdpHost) {}

  /**
   * Resolves with the tab that the next page command carrying `token` is sent
   * to, or null after `timeoutMs`. A run evaluates the token in its own page;
   * the command passes through here on the way to exactly one tab, so this is
   * how the host learns which tab a run is working in without comparing URLs.
   */
  waitForToken(
    token: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      const finish = (tabId: string | null) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.tokenWaiters.delete(token);
        resolve(tabId);
      };
      const onAbort = () => finish(null);
      const timer = setTimeout(onAbort, timeoutMs);
      this.tokenWaiters.set(token, finish);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  /**
   * Takes one tab away from the automation client without closing it: the
   * client is told the page is gone, and the tab stays open for the person.
   * Used when the person steps into a tab, or a tab is parked for them.
   */
  releasePage(id: string): void {
    const target = this.targets.get(id);
    if (!target) return;
    for (const sessionId of target.sessions) {
      const binding = this.sessions.get(sessionId);
      this.emit(
        "Target.detachedFromTarget",
        {
          sessionId,
          targetId: binding?.nativeTargetId ?? target.info.targetId,
        },
        binding?.parentSessionId,
      );
      this.sessions.delete(sessionId);
    }
    target.sessions.clear();
    this.targets.delete(id);
    this.emit("Target.targetDestroyed", { targetId: target.info.targetId });
    target.dispose();
  }

  /** Hands a released tab back to the automation client. */
  reclaimPage(page: BrowserCdpPage): Promise<void> {
    if (this.disposed || this.targets.has(page.id)) return Promise.resolve();
    return this.attachPage(page).catch(() => undefined);
  }

  async start(): Promise<{
    endpoint: string;
    headers: Record<string, string>;
  }> {
    // Before the guard: the guard and the claim below must run in one turn.
    const { WebSocketServer } = await import("ws");
    if (this.server || this.disposed)
      throw new Error("Browser connection is not available.");
    const server = createServer((_request, response) => {
      response.writeHead(404);
      response.end();
    });
    const socketServer = new WebSocketServer({
      noServer: true,
      maxPayload: 16 * 1024 * 1024,
    });
    this.server = server;
    this.socketServer = socketServer;
    server.on("upgrade", (request, socket, head) => {
      const supplied = Buffer.from(request.headers.authorization ?? "");
      const expected = Buffer.from(`Bearer ${this.token}`);
      const authorized =
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected);
      if (
        !authorized ||
        request.url !== "/browser" ||
        request.headers.origin ||
        this.socket
      ) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      socketServer.handleUpgrade(request, socket, head, (connected) => {
        this.socket = connected;
        connected.on("message", (data, isBinary) => {
          if (isBinary) {
            connected.close(1003);
            return;
          }
          let parsed: unknown;
          try {
            const buffer = Buffer.isBuffer(data)
              ? data
              : Array.isArray(data)
                ? Buffer.concat(data)
                : Buffer.from(data);
            parsed = JSON.parse(buffer.toString("utf8"));
          } catch {
            connected.close(1003);
            return;
          }
          if (
            !record(parsed) ||
            !Number.isInteger(parsed.id) ||
            typeof parsed.method !== "string" ||
            (parsed.params !== undefined && !record(parsed.params)) ||
            (parsed.sessionId !== undefined &&
              typeof parsed.sessionId !== "string")
          ) {
            connected.close(1003);
            return;
          }
          const request = parsed as unknown as Request;
          void this.dispatch(request).then(
            (result) =>
              this.send({
                id: request.id,
                result,
                ...(request.sessionId ? { sessionId: request.sessionId } : {}),
              }),
            (error) =>
              this.send({
                id: request.id,
                error: {
                  code: -32000,
                  // Protocol errors are private to the runtime, never a renderer event.
                  message:
                    error instanceof Error
                      ? error.message
                      : "Browser operation failed.",
                },
                ...(request.sessionId ? { sessionId: request.sessionId } : {}),
              }),
          );
        });
        connected.on("error", () => connected.terminate());
        connected.on("close", () => this.detachAll());
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.removeCreatedListener = this.host.onPageCreated((page) => {
      const pending = this.attachPage(page).finally(() => {
        if (this.pendingAttachments.get(page.id) === pending)
          this.pendingAttachments.delete(page.id);
      });
      this.pendingAttachments.set(page.id, pending);
      void pending.catch(() => undefined); // A page closed during attachment has no live target.
    });
    await Promise.all(this.host.pages().map((page) => this.attachPage(page)));
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Browser transport did not start.");
    return {
      endpoint: `ws://127.0.0.1:${address.port}/browser`,
      headers: { Authorization: `Bearer ${this.token}` },
    };
  }

  private send(message: Params): void {
    if (this.socket?.readyState === SOCKET_OPEN)
      this.socket.send(JSON.stringify(message));
  }
  private emit(method: string, params: Params, sessionId?: string): void {
    this.send({ method, params, ...(sessionId ? { sessionId } : {}) });
  }

  private async attachPage(page: BrowserCdpPage): Promise<void> {
    if (
      this.disposed ||
      page.contents.isDestroyed() ||
      this.targets.has(page.id)
    )
      return;
    const debuggerApi = page.contents.debugger;
    if (!debuggerApi.isAttached()) debuggerApi.attach("1.3");
    const focusEmulated = this.host.emulateFocus?.(page.id) ?? false;
    await debuggerApi.sendCommand("Emulation.setFocusEmulationEnabled", {
      enabled: focusEmulated,
    });
    const native: unknown = await debuggerApi.sendCommand(
      "Target.getTargetInfo",
    );
    if (this.disposed || page.contents.isDestroyed()) return;
    // A tab the host keeps away from automation (the person's own tab) is
    // never announced, even if it was created while a connection was open.
    if (!this.host.pages().some((candidate) => candidate.id === page.id))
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
      browserContextId: this.contextId,
    };
    if (page.openerId) {
      const opener = this.targets.get(page.openerId);
      if (opener) info.openerId = opener.info.targetId;
    }
    const target: AttachedPage = {
      page,
      info,
      sessions: new Set(),
      focusEmulated,
      dispose: () => undefined,
    };
    this.targets.set(page.id, target);
    const onMessage = (
      _event: Electron.Event,
      method: string,
      raw: unknown,
      nativeSessionId?: string,
    ) => {
      if (!record(raw)) return;
      // Never expose global discovery from the page's debugger connection.
      if (
        [
          "Target.targetCreated",
          "Target.targetInfoChanged",
          "Target.targetDestroyed",
        ].includes(method)
      )
        return;
      for (const logicalId of [...target.sessions]) {
        const binding = this.sessions.get(logicalId);
        if (
          !binding ||
          binding.nativeSessionId !== (nativeSessionId || undefined)
        )
          continue;
        const params = { ...raw };
        if (method === "Target.attachedToTarget" && record(params.targetInfo)) {
          // Auto-attach is restricted to descendants, never top-level windows.
          if (
            params.targetInfo.type === "page" ||
            params.targetInfo.type === "browser"
          ) {
            void debuggerApi
              .sendCommand(
                "Runtime.runIfWaitingForDebugger",
                {},
                string(params.sessionId),
              )
              .catch(() => undefined);
            continue;
          }
          const childId = `${logicalId}:${string(params.sessionId)}`;
          this.sessions.set(childId, {
            target,
            nativeSessionId: string(params.sessionId),
            parentSessionId: logicalId,
            nativeTargetId: string(params.targetInfo.targetId),
          });
          target.sessions.add(childId);
          params.sessionId = childId;
          params.targetInfo = {
            ...params.targetInfo,
            browserContextId: this.contextId,
          };
        }
        if (method === "Target.detachedFromTarget") {
          const childId = `${logicalId}:${string(params.sessionId)}`;
          this.sessions.delete(childId);
          target.sessions.delete(childId);
          params.sessionId = childId;
        }
        this.emit(method, params, logicalId);
      }
    };
    const onChange = () => {
      if (page.contents.isDestroyed()) return;
      info.url = page.contents.getURL();
      info.title = page.contents.getTitle();
      if (this.discover)
        this.emit("Target.targetInfoChanged", { targetInfo: info });
    };
    const onNavigate = () => {
      delete target.pointerFrame;
      this.releaseInputPaintHold(target);
      onChange();
    };
    const onClose = () => {
      for (const sessionId of target.sessions) {
        const binding = this.sessions.get(sessionId);
        this.emit(
          "Target.detachedFromTarget",
          { sessionId, targetId: binding?.nativeTargetId ?? targetId },
          binding?.parentSessionId,
        );
        this.sessions.delete(sessionId);
      }
      target.sessions.clear();
      this.targets.delete(page.id);
      this.emit("Target.targetDestroyed", { targetId });
      target.dispose();
    };
    debuggerApi.on("message", onMessage);
    page.contents.on("did-navigate", onNavigate);
    page.contents.on("did-navigate-in-page", onChange);
    page.contents.on("page-title-updated", onChange);
    page.contents.once("destroyed", onClose);
    target.dispose = () => {
      debuggerApi.removeListener("message", onMessage);
      if (target.inputPaintTimer) {
        clearTimeout(target.inputPaintTimer);
        delete target.inputPaintTimer;
      }
      target.inputPaintHeld = false;
      if (!page.contents.isDestroyed()) {
        if ((target.paintSubscriptions ?? 0) > 0) {
          target.paintSubscriptions = 0;
          try {
            page.contents.endFrameSubscription?.();
          } catch {
            /* Best-effort frame subscription cleanup on dispose. */
          }
        }
        page.contents.removeListener("did-navigate", onNavigate);
        page.contents.removeListener("did-navigate-in-page", onChange);
        page.contents.removeListener("page-title-updated", onChange);
        page.contents.removeListener("destroyed", onClose);
        if (debuggerApi.isAttached()) debuggerApi.detach();
      }
    };
    if (this.discover) this.emit("Target.targetCreated", { targetInfo: info });
    if (this.autoAttach) this.attachLogicalSession(target);
  }

  private attachLogicalSession(
    target: AttachedPage,
    parentSessionId?: string,
  ): string {
    const sessionId = randomUUID();
    this.sessions.set(sessionId, {
      target,
      ...(parentSessionId ? { parentSessionId } : {}),
    });
    target.sessions.add(sessionId);
    this.emit(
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

  private findTarget(targetId: unknown): AttachedPage {
    const target = [...this.targets.values()].find(
      (item) => item.info.targetId === targetId,
    );
    if (!target || target.page.contents.isDestroyed())
      throw new Error("Browser target is not owned by this connection.");
    return target;
  }

  private async dispatch(request: Request): Promise<Params> {
    if (this.disposed) throw new Error("Browser connection closed.");
    const p = request.params ?? {};
    const binding = request.sessionId
      ? this.sessions.get(request.sessionId)
      : undefined;
    if (
      request.sessionId &&
      !binding &&
      !this.browserSessions.has(request.sessionId)
    )
      throw new Error("Browser session is no longer available.");
    if (request.method === "Browser.getVersion")
      return {
        protocolVersion: "1.3",
        product: `Chrome/${process.versions.chrome}`,
        revision: "",
        userAgent: this.host.userAgent(),
        jsVersion: process.versions.v8,
      };
    if (request.method === "Target.getBrowserContexts")
      return { browserContextIds: [] };
    if (request.method === "Target.getTargets")
      return { targetInfos: [...this.targets.values()].map((t) => t.info) };
    if (request.method === "Target.getTargetInfo")
      return {
        targetInfo: p.targetId
          ? this.findTarget(p.targetId).info
          : (binding?.target.info ?? {
              targetId: "embedded-browser",
              type: "browser",
              title: "",
              url: "",
              attached: true,
            }),
      };
    if (request.method === "Target.setDiscoverTargets") {
      this.discover = p.discover === true;
      if (this.discover)
        for (const target of this.targets.values())
          this.emit("Target.targetCreated", { targetInfo: target.info });
      return {};
    }
    if (request.method === "Target.setAutoAttach") {
      if (binding) {
        return this.forward(binding, request.method, {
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
      this.autoAttach = p.autoAttach === true;
      if (this.autoAttach)
        for (const target of this.targets.values()) {
          if (target.sessions.size === 0) this.attachLogicalSession(target);
        }
      return {};
    }
    if (request.method === "Target.attachToBrowserTarget") {
      const sessionId = randomUUID();
      this.browserSessions.add(sessionId);
      return { sessionId };
    }
    if (request.method === "Target.attachToTarget") {
      const target = [...this.targets.values()].find(
        (item) => item.info.targetId === p.targetId,
      );
      if (target)
        return {
          sessionId: this.attachLogicalSession(target, request.sessionId),
        };
      // A raw page/frame CDP session shares an already-owned descendant's
      // transport. It cannot discover or attach to unrelated Electron targets.
      const descendant = [...this.sessions.values()].find(
        (item) => item.nativeTargetId === p.targetId,
      );
      if (!descendant)
        throw new Error("Browser target is not owned by this connection.");
      const sessionId = randomUUID();
      this.sessions.set(sessionId, {
        ...descendant,
        ...(request.sessionId ? { parentSessionId: request.sessionId } : {}),
        borrowed: true,
      });
      descendant.target.sessions.add(sessionId);
      return { sessionId };
    }
    if (request.method === "Target.detachFromTarget") {
      const id = string(p.sessionId);
      if (this.browserSessions.delete(id)) return {};
      const attached = this.sessions.get(id);
      if (attached?.nativeSessionId && !attached.borrowed) {
        const parent = attached.parentSessionId
          ? this.sessions.get(attached.parentSessionId)
          : undefined;
        if (!parent)
          throw new Error("The parent browser session is no longer available.");
        // Descendant detach belongs to its parent session. Emitting it at the
        // root with the page's target id makes Playwright close the whole page.
        return this.forward(parent, request.method, {
          sessionId: attached.nativeSessionId,
        });
      }
      if (attached) {
        this.sessions.delete(id);
        attached.target.sessions.delete(id);
        this.emit(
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
    if (request.method === "Target.createTarget") {
      if (p.browserContextId && p.browserContextId !== this.contextId)
        throw new Error("Unknown browser context.");
      const page = await this.host.createPage(string(p.url) || "about:blank");
      await this.pendingAttachments.get(page.id);
      const target = this.targets.get(page.id);
      if (!target)
        throw new Error("The new browser page closed before it was ready.");
      return { targetId: target.info.targetId };
    }
    if (request.method === "Target.closeTarget") {
      this.host.closePage(this.findTarget(p.targetId).page.id);
      return { success: true };
    }
    if (request.method === "Target.activateTarget") {
      this.host.selectPage(this.findTarget(p.targetId).page.id);
      return {};
    }
    if (request.method.startsWith("Target."))
      throw new Error(`Unsupported scoped browser command: ${request.method}`);
    if (request.method === "Browser.getWindowForTarget") {
      if (p.targetId) this.findTarget(p.targetId);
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
    }
    if (
      request.method === "Browser.setWindowBounds" ||
      request.method === "Browser.setDownloadBehavior"
    )
      return {};
    if (
      request.method === "Storage.getCookies" ||
      request.method === "Storage.setCookies"
    ) {
      if (
        p.browserContextId !== undefined &&
        p.browserContextId !== this.contextId
      )
        throw new Error("Unknown browser context.");
      const liveTargets = [...this.targets.values()].filter(
        (candidate) => !candidate.page.contents.isDestroyed(),
      );
      const target =
        liveTargets.find(
          (candidate) => !candidate.page.contents.isLoading?.(),
        ) ?? liveTargets[0];
      if (!target)
        throw new Error("A browser page is required for session cookies.");
      // Playwright's APIRequestContext syncs cookies using browser-level Storage
      // commands. Native Storage defaults to Electron's app session, so use an
      // owned page's Network domain to keep reads and writes in its partition.
      return this.forward(
        { target },
        request.method === "Storage.getCookies"
          ? "Network.getAllCookies"
          : "Network.setCookies",
        request.method === "Storage.getCookies" ? {} : { cookies: p.cookies },
      );
    }
    // Other profile storage and browser-wide commands remain unavailable.
    if (
      request.method.startsWith("Browser.") ||
      request.method.startsWith("Storage.")
    ) {
      throw new Error(`Unsupported scoped browser command: ${request.method}`);
    }
    if (!binding) throw new Error("A browser page session is required.");
    if (
      request.method === "Page.captureScreenshot" &&
      !binding.nativeSessionId
    ) {
      return this.captureScreenshot(binding, p);
    }
    if (request.method === "Page.bringToFront") {
      this.host.selectPage(binding.target.page.id);
      return {};
    }
    if (request.method === "Page.close") {
      this.host.closePage(binding.target.page.id);
      return {};
    }
    // Native geometry stays host-owned. Focus emulation is decided by the
    // host (see syncFocusEmulation), never by the automation client.
    if (request.method === "Emulation.setFocusEmulationEnabled") {
      const enabled = this.host.emulateFocus?.(binding.target.page.id) ?? false;
      binding.target.focusEmulated = enabled;
      try {
        return await this.forward(binding, request.method, { enabled });
      } catch (error) {
        if (binding.target.focusEmulated === enabled)
          delete binding.target.focusEmulated;
        throw error;
      }
    }
    if (IGNORED_EMULATION_METHODS.has(request.method)) return {};
    return this.forward(binding, request.method, p);
  }

  private async forward(
    binding: SessionBinding,
    method: string,
    params: Params,
  ): Promise<Params> {
    if (this.tokenWaiters.size > 0) {
      const text = JSON.stringify(params);
      for (const [token, resolve] of [...this.tokenWaiters]) {
        if (text.includes(token)) resolve(binding.target.page.id);
      }
    }
    const { target } = binding;
    const { contents, id: pageId } = target.page;
    const input = method.startsWith("Input.");
    const mouse = method === "Input.dispatchMouseEvent";
    // Wake for page work. Network continuation and protocol configuration
    // must pass through while navigation is paused; a focus command may
    // itself wait for that navigation and deadlock interception setup.
    const wakePage =
      input ||
      method.startsWith("DOM.") ||
      method.startsWith("DOMSnapshot.") ||
      method.startsWith("Accessibility.") ||
      WAKE_PAGE_METHODS.has(method);
    const needsFocus =
      input ||
      method === "Page.captureScreenshot" ||
      method === "Page.printToPDF";
    let focusTimer: ReturnType<typeof setTimeout> | undefined;
    let focusReady: Promise<void> | undefined;
    const heldInputPaint = input && this.acquireInputPaintHold(target);
    try {
      if (wakePage) {
        const wakePending = this.host.onAutomationCommand?.(
          pageId,
          true,
          needsFocus,
        );
        if (wakePending) await wakePending;
      }
      if (mouse || (input && target.pointerFrame)) {
        // A newly loaded hidden tab can acknowledge input before it has a
        // surface that receives pointer events. Later input, including keys,
        // shares that first paint so typing cannot overtake the click. A
        // keyboard-only page never starts a pointer wait.
        const frame = (target.pointerFrame ??= this.waitForPaintFrame(
          target,
          () =>
            contents.debugger.sendCommand("Runtime.evaluate", {
              expression: WAIT_FOR_PAINT,
              awaitPromise: true,
            }),
        ));
        try {
          await frame;
        } catch (error) {
          if (target.pointerFrame === frame) delete target.pointerFrame;
          throw error;
        }
        if (target.pointerFrame !== frame)
          throw new Error("The page navigated before the pointer action.");
      }
      if (wakePage && method.startsWith("Runtime.")) {
        // Most DOM reads return without frames. A pending script may be
        // waiting for requestAnimationFrame (Playwright's stability checks).
        // Give only that command focus, rather than painting on every read.
        focusTimer = setTimeout(() => {
          focusReady = Promise.resolve().then(() =>
            this.host.onAutomationCommand?.(pageId, true, true),
          );
          void focusReady.catch(() => undefined);
        }, 32);
        focusTimer.unref();
      }
      // The host must distinguish these events from the person's input.
      if (input)
        this.host.onAutomationInput?.(pageId, {
          pointerDown: mouse && params.type === "mousePressed",
          keyDown:
            method === "Input.dispatchKeyEvent" &&
            (params.type === "keyDown" || params.type === "rawKeyDown")
              ? { code: string(params.code), key: string(params.key) }
              : null,
        });
      const result: unknown = await contents.debugger.sendCommand(
        method,
        params,
        binding.nativeSessionId,
      );
      return record(result) ? result : {};
    } finally {
      clearTimeout(focusTimer);
      if (heldInputPaint) this.scheduleInputPaintRelease(target);
      try {
        if (focusReady) {
          try {
            await focusReady;
          } finally {
            const focusDone = this.host.onAutomationCommand?.(
              pageId,
              false,
              true,
            );
            if (focusDone) await focusDone;
          }
        }
      } finally {
        if (wakePage) {
          const wakeDone = this.host.onAutomationCommand?.(
            pageId,
            false,
            needsFocus,
          );
          if (wakeDone) await wakeDone;
        }
      }
    }
  }

  /** Records a host-applied focus-emulation state for one attached tab. */
  noteFocusEmulation(pageId: string, enabled: boolean): void {
    const target = this.targets.get(pageId);
    if (target) target.focusEmulated = enabled;
  }

  /**
   * Re-apply the host's focus-emulation decision to attached pages whose
   * focus state changed. Unchanged tabs (including pages mid-navigation) are
   * skipped so syncing focus never blocks unrelated work on another tab.
   */
  async syncFocusEmulation(pageId?: string): Promise<void> {
    const targets = pageId
      ? [this.targets.get(pageId)].filter(
          (target): target is AttachedPage => Boolean(target),
        )
      : [...this.targets.values()];
    await Promise.all(
      targets
        .filter((target) => !target.page.contents.isDestroyed())
        .map(async (target) => {
          const enabled = this.host.emulateFocus?.(target.page.id) ?? false;
          if (target.focusEmulated === enabled) return;
          target.focusEmulated = enabled;
          try {
            await target.page.contents.debugger.sendCommand(
              "Emulation.setFocusEmulationEnabled",
              { enabled },
            );
          } catch {
            if (target.focusEmulated === enabled) delete target.focusEmulated;
          }
        }),
    );
  }

  private acquirePaintSubscription(target: AttachedPage): boolean {
    const contents = target.page.contents;
    const canSubscribe =
      !contents.isDestroyed() &&
      typeof contents.beginFrameSubscription === "function" &&
      typeof contents.endFrameSubscription === "function";
    if (!canSubscribe) return false;
    target.paintSubscriptions = (target.paintSubscriptions ?? 0) + 1;
    if (target.paintSubscriptions === 1) {
      try {
        contents.beginFrameSubscription(true, () => undefined);
      } catch {
        target.paintSubscriptions = 0;
        return false;
      }
    }
    return true;
  }

  private releasePaintSubscription(target: AttachedPage): void {
    if ((target.paintSubscriptions ?? 0) <= 0) return;
    target.paintSubscriptions = (target.paintSubscriptions ?? 1) - 1;
    const contents = target.page.contents;
    if (target.paintSubscriptions === 0 && !contents.isDestroyed()) {
      try {
        contents.endFrameSubscription();
      } catch {
        /* A destroyed or detached webContents has no active subscription. */
      }
    }
  }

  /**
   * Keep the hidden WebContentsView compositor (and any cross-origin OOPIF
   * subframes) awake for the full duration of a pointer/keyboard burst so
   * sequential mouseMoved/mousePressed/mouseReleased steps do not fall back to
   * ~1 Hz background throttling between CDP commands.
   */
  private acquireInputPaintHold(target: AttachedPage): boolean {
    delete target.inputPaintUntil;
    if (target.inputPaintHeld) return true;
    if (!this.acquirePaintSubscription(target)) return false;
    target.inputPaintHeld = true;
    return true;
  }

  private releaseInputPaintHold(target: AttachedPage): void {
    delete target.inputPaintUntil;
    if (target.inputPaintTimer) {
      clearTimeout(target.inputPaintTimer);
      delete target.inputPaintTimer;
    }
    if (!target.inputPaintHeld) return;
    target.inputPaintHeld = false;
    this.releasePaintSubscription(target);
  }

  private scheduleInputPaintRelease(target: AttachedPage): void {
    if (!target.inputPaintHeld) return;
    target.inputPaintUntil = Date.now() + INPUT_PAINT_HOLD_MS;
    if (target.inputPaintTimer) return;
    const arm = (delayMs: number) => {
      target.inputPaintTimer = setTimeout(() => {
        delete target.inputPaintTimer;
        const until = target.inputPaintUntil;
        if (until === undefined) return;
        const remaining = until - Date.now();
        if (remaining > 0) {
          arm(remaining);
          return;
        }
        delete target.inputPaintUntil;
        this.releaseInputPaintHold(target);
      }, delayMs);
      target.inputPaintTimer.unref?.();
    };
    arm(INPUT_PAINT_HOLD_MS);
  }

  /**
   * Hidden WebContentsViews throttle requestAnimationFrame to ~1 Hz while no
   * capturer is attached. Subscribing briefly for the paint wait wakes the
   * compositor without showing the view, disabling background throttling, or
   * keeping the page active afterwards.
   */
  private async waitForPaintFrame(
    target: AttachedPage,
    wait: () => Promise<unknown>,
  ): Promise<unknown> {
    const subscribed = this.acquirePaintSubscription(target);
    try {
      return await wait();
    } finally {
      if (subscribed) this.releasePaintSubscription(target);
    }
  }

  private async captureScreenshot(
    binding: SessionBinding,
    params: Params,
  ): Promise<Params> {
    const pageId = binding.target.page.id;
    try {
      await this.host.onAutomationCommand?.(pageId, true, true);
      return await this.captureAwakeScreenshot(binding, params);
    } finally {
      await this.host.onAutomationCommand?.(pageId, false, true);
    }
  }

  private async captureAwakeScreenshot(
    binding: SessionBinding,
    params: Params,
  ): Promise<Params> {
    const metrics = await this.forward(binding, "Page.getLayoutMetrics", {});
    const viewport = record(metrics.cssLayoutViewport)
      ? metrics.cssLayoutViewport
      : metrics.layoutViewport;
    if (!record(viewport))
      throw new Error("The browser viewport is unavailable.");
    const width = Number(viewport.clientWidth);
    const height = Number(viewport.clientHeight);
    const clip = record(params.clip)
      ? params.clip
      : { x: viewport.pageX, y: viewport.pageY, width, height, scale: 1 };
    const x = Number(clip.x) - Number(viewport.pageX ?? 0);
    const y = Number(clip.y) - Number(viewport.pageY ?? 0);
    const captureWidth = Number(clip.width);
    const captureHeight = Number(clip.height);
    if (
      ![x, y, captureWidth, captureHeight].every(Number.isFinite) ||
      captureWidth <= 0 ||
      captureHeight <= 0
    ) {
      throw new Error("The screenshot bounds are invalid.");
    }
    // Full-document captures remain Chromium-owned. Agent snapshots use the
    // viewport; Electron explicitly wakes its compositor without showing it.
    if (
      x < 0 ||
      y < 0 ||
      x + captureWidth > width + 1 ||
      y + captureHeight > height + 1
    ) {
      return this.forward(binding, "Page.captureScreenshot", params);
    }
    const contents = binding.target.page.contents;
    // Focus is scoped to this screenshot by captureScreenshot. Wait for a
    // current frame on this page without unthrottling the whole host window.
    await this.waitForPaintFrame(binding.target, () =>
      this.forward(binding, "Runtime.evaluate", {
        expression: WAIT_FOR_PAINT,
        awaitPromise: true,
      }),
    );
    const snapshot = await contents.capturePage(
      {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(captureWidth),
        height: Math.round(captureHeight),
      },
      { stayHidden: true },
    );
    if (snapshot.isEmpty())
      throw new Error("The browser page did not produce an image.");
    const scale =
      typeof clip.scale === "number" && clip.scale > 0 ? clip.scale : 1;
    const output =
      scale === 1
        ? snapshot
        : snapshot.resize({
            width: Math.round(snapshot.getSize().width * scale),
            height: Math.round(snapshot.getSize().height * scale),
          });
    const bytes =
      params.format === "jpeg"
        ? output.toJPEG(
            typeof params.quality === "number" ? params.quality : 80,
          )
        : output.toPNG();
    return { data: bytes.toString("base64") };
  }

  private detachAll(): void {
    for (const target of this.targets.values()) target.dispose();
    this.targets.clear();
    this.sessions.clear();
    this.browserSessions.clear();
    this.autoAttach = false;
    this.discover = false;
  }
  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const resolve of [...this.tokenWaiters.values()]) resolve(null);
    this.tokenWaiters.clear();
    this.removeCreatedListener?.();
    this.removeCreatedListener = null;
    this.socket?.terminate();
    this.socket = null;
    this.detachAll();
    this.socketServer?.close();
    this.socketServer = null;
    this.server?.closeAllConnections?.();
    this.server?.close();
    this.server = null;
  }
}
