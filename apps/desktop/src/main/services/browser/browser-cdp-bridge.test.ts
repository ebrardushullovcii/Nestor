import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { WebSocket } from "ws";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  BrowserCdpBridge,
  type BrowserCdpPage,
  type BrowserCdpHost,
} from "./browser-cdp-bridge";

type Message = {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
};
const resources: Array<() => void> = [];

test("raw CDP sessions inspect owned pages and descendants without detaching their automation", async () => {
  const { transport, debuggerEvents, calls } = await fixture();
  const client = await connect(transport);
  await client.send("Target.setAutoAttach", { autoAttach: true });
  const parent = String(
    client.messages.find(
      (message) => message.method === "Target.attachedToTarget",
    )?.params?.sessionId,
  );
  debuggerEvents.emit("message", {}, "Target.attachedToTarget", {
    sessionId: "native-frame",
    targetInfo: {
      targetId: "frame-target",
      type: "iframe",
      url: "https://frame.example.test/",
    },
    waitingForDebugger: false,
  });
  const browserSession = String(
    (await client.send("Target.attachToBrowserTarget")).result?.sessionId,
  );
  const pageTarget = (
    (await client.send("Target.getTargets")).result?.targetInfos as Array<{
      targetId: string;
    }>
  )[0]!.targetId;
  for (const targetId of [pageTarget, "frame-target"]) {
    const raw = String(
      (
        await client.send(
          "Target.attachToTarget",
          { targetId, flatten: true },
          browserSession,
        )
      ).result?.sessionId,
    );
    expect(
      (await client.send("DOM.getDocument", { depth: -1, pierce: true }, raw))
        .error,
    ).toBeUndefined();
    await client.send(
      "Target.detachFromTarget",
      { sessionId: raw },
      browserSession,
    );
    expect(
      client.messages.filter(
        (message) =>
          message.method === "Target.detachedFromTarget" &&
          message.params?.sessionId === raw,
      ),
    ).toEqual([expect.objectContaining({ sessionId: browserSession })]);
  }
  expect(
    calls.some(
      (call) =>
        call.method === "DOM.getDocument" && call.sessionId === "native-frame",
    ),
  ).toBe(true);
  expect(calls.some((call) => call.method === "Target.detachFromTarget")).toBe(
    false,
  );
  expect(
    (
      await client.send(
        "Target.attachToTarget",
        { targetId: "unrelated-renderer" },
        browserSession,
      )
    ).error?.message,
  ).toContain("not owned");
  expect(
    (
      await client.send(
        "Runtime.evaluate",
        { expression: "document.title" },
        parent,
      )
    ).error,
  ).toBeUndefined();
});

test("a quick page read wakes without focus or a delayed focus request", async () => {
  const activity = vi.fn();
  const { transport } = await fixture({ onAutomationCommand: activity });
  const client = await connect(transport);
  await client.send("Target.setAutoAttach", { autoAttach: true });
  const session = String(
    client.messages.find(
      (message) => message.method === "Target.attachedToTarget",
    )?.params?.sessionId,
  );
  await client.send(
    "Runtime.evaluate",
    { expression: "document.title" },
    session,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(activity.mock.calls).toEqual([
    ["owned-tab", true, false],
    ["owned-tab", false, false],
  ]);
});

test.each([false, true])(
  "a pending script receives bounded focus and releases it on failure=%s",
  async (fail) => {
    const activity = vi.fn();
    let focused!: () => void;
    const focusRequested = new Promise<void>((resolve) => {
      focused = resolve;
    });
    activity.mockImplementation(
      (_id: string, active: boolean, needsFocus: boolean) => {
        if (active && needsFocus) focused();
      },
    );
    const { transport, page } = await fixture({
      onAutomationCommand: activity,
    });
    const client = await connect(transport);
    await client.send("Target.setAutoAttach", { autoAttach: true });
    const session = String(
      client.messages.find(
        (message) => message.method === "Target.attachedToTarget",
      )?.params?.sessionId,
    );
    let complete!: () => void;
    const pending = new Promise<Record<string, unknown>>((resolve, reject) => {
      complete = () =>
        fail ? reject(new Error("Script failed")) : resolve({});
    });
    vi.spyOn(page.contents.debugger, "sendCommand").mockReturnValueOnce(
      pending,
    );
    const command = client.send(
      "Runtime.evaluate",
      { awaitPromise: true },
      session,
    );
    await focusRequested;
    complete();
    const reply = await command;
    expect(Boolean(reply.error)).toBe(fail);
    expect(activity.mock.calls).toEqual([
      ["owned-tab", true, false],
      ["owned-tab", true, true],
      ["owned-tab", false, true],
      ["owned-tab", false, false],
    ]);
  },
);
test("a stopped run does not wait for the page-claim timeout", async () => {
  const { bridge } = await fixture();
  const controller = new AbortController();
  const pending = bridge.waitForToken(
    "stopped-claim",
    60_000,
    controller.signal,
  );
  controller.abort();
  await expect(pending).resolves.toBeNull();
});
test("a routed request resumes without waiting on renderer focus", async () => {
  const { bridge, transport, calls } = await fixture({
    onAutomationCommand: () => {
      throw new Error("Renderer is waiting for the paused request");
    },
  });
  const client = await connect(transport);
  await client.send("Target.setAutoAttach", { autoAttach: true });
  const session = String(
    client.messages.find(
      (message) => message.method === "Target.attachedToTarget",
    )?.params?.sessionId,
  );
  for (const method of [
    "Fetch.continueRequest",
    "Fetch.fulfillRequest",
    "Fetch.failRequest",
    "Network.setCacheDisabled",
    "Fetch.enable",
    "Page.addScriptToEvaluateOnNewDocument",
    "Page.handleJavaScriptDialog",
    "Runtime.runIfWaitingForDebugger",
  ]) {
    const reply = await client.send(method, {}, session);
    expect(reply.error).toBeUndefined();
    expect(calls.some((call) => call.method === method)).toBe(true);
  }
  bridge.close();
});

test("the first pointer gesture in a new document waits for one shared paint", async () => {
  const activity = vi.fn();
  const { transport, page, pointerDowns } = await fixture({
    onAutomationCommand: activity,
  });
  const client = await connect(transport);
  await client.send("Target.setAutoAttach", { autoAttach: true });
  const session = String(
    client.messages.find(
      (message) => message.method === "Target.attachedToTarget",
    )?.params?.sessionId,
  );
  const native = vi.spyOn(page.contents.debugger, "sendCommand");
  let finishPaint!: () => void;
  const painted = new Promise<Record<string, unknown>>((resolve) => {
    finishPaint = () => resolve({});
  });
  native.mockReturnValueOnce(painted);
  const gesture = () =>
    Promise.all(
      ["mouseMoved", "mousePressed", "mouseReleased"].map((type) =>
        client.send(
          "Input.dispatchMouseEvent",
          { type, x: 30, y: 40 },
          session,
        ),
      ),
    );
  const first = gesture();
  await vi.waitFor(() => expect(activity).toHaveBeenCalledTimes(3));
  expect(native).toHaveBeenCalledTimes(1);
  expect(native.mock.calls[0]?.[0]).toBe("Runtime.evaluate");
  const paint = native.mock.calls[0]?.[1] as
    | { expression: string; awaitPromise: boolean }
    | undefined;
  expect(paint?.expression).toContain("requestAnimationFrame");
  expect(paint?.awaitPromise).toBe(true);
  expect(pointerDowns).toEqual([]);

  finishPaint();
  expect((await first).every((reply) => !reply.error)).toBe(true);
  expect(pointerDowns).toEqual([false, true, false]);
  await gesture();
  expect(
    native.mock.calls.filter(([method]) => method === "Runtime.evaluate"),
  ).toHaveLength(1);

  (page.contents as unknown as EventEmitter).emit("did-navigate");
  await gesture();
  expect(native.mock.calls.slice(-4).map(([method]) => method)).toEqual([
    "Runtime.evaluate",
    "Input.dispatchMouseEvent",
    "Input.dispatchMouseEvent",
    "Input.dispatchMouseEvent",
  ]);
});

test("pipelined typing follows the pointer that focused its field, including on the first paint", async () => {
  const activity = vi.fn();
  const { transport, page } = await fixture({ onAutomationCommand: activity });
  const client = await connect(transport);
  await client.send("Target.setAutoAttach", { autoAttach: true });
  const session = String(
    client.messages.find((m) => m.method === "Target.attachedToTarget")?.params?.sessionId,
  );
  const native = vi.spyOn(page.contents.debugger, "sendCommand");
  let paint!: () => void;
  native.mockReturnValueOnce(new Promise<Record<string, unknown>>((resolve) => {
    paint = () => resolve({});
  }));
  const pressed = client.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 2, y: 3 }, session);
  const typed = client.send("Input.insertText", { text: "A" }, session);
  await vi.waitFor(() => expect(activity.mock.calls.filter((args) => args[1])).toHaveLength(2));
  const before = native.mock.calls.map(([method]) => method);
  paint();
  expect((await Promise.all([pressed, typed])).every((reply) => !reply.error)).toBe(true);
  expect(before).toEqual(["Runtime.evaluate"]);
  expect(native.mock.calls.map(([method]) => method)).toEqual([
    "Runtime.evaluate",
    "Input.dispatchMouseEvent",
    "Input.insertText",
  ]);
});

test("closing the bridge releases pending page claims immediately", async () => {
  const { bridge } = await fixture();
  const pending = bridge.waitForToken("synthetic-claim", 60_000);
  bridge.close();
  await expect(pending).resolves.toBeNull();
});
afterEach(() => {
  for (const dispose of resources.splice(0).reverse()) dispose();
});

async function fixture(
  hostOverrides: Pick<BrowserCdpHost, "onAutomationCommand"> = {},
) {
  const debuggerEvents = new EventEmitter();
  const calls: Array<{
    method: string;
    params: unknown;
    sessionId: string | undefined;
  }> = [];
  let attached = false;
  const debuggerApi = Object.assign(debuggerEvents, {
    isAttached: () => attached,
    attach: () => {
      attached = true;
    },
    detach: () => {
      attached = false;
    },
    sendCommand: (method: string, params: unknown, sessionId?: string) => {
      calls.push({ method, params, sessionId });
      if (method === "Target.getTargetInfo")
        return Promise.resolve({ targetInfo: { targetId: "owned-page" } });
      if (method === "Network.getAllCookies")
        return Promise.resolve({ cookies: [] });
      if (method === "Target.detachFromTarget")
        debuggerEvents.emit("message", {}, "Target.detachedFromTarget", {
          sessionId: "native-worker",
          targetId: "worker-target",
        });
      return Promise.resolve({});
    },
  });
  const contents = Object.assign(new EventEmitter(), {
    debugger: debuggerApi,
    isDestroyed: () => false,
    getTitle: () => "Synthetic page",
    getURL: () => "https://example.test/",
  }) as unknown as WebContents;
  const page: BrowserCdpPage = { id: "owned-tab", contents };
  const closed: string[] = [];
  const automationInput: string[] = [];
  const pointerDowns: boolean[] = [];
  const keyDowns: Array<{ code: string; key: string } | null> = [];
  const bridge = new BrowserCdpBridge({
    pages: () => [page],
    createPage: () => Promise.reject(new Error("Not used")),
    closePage: (id) => {
      closed.push(id);
    },
    selectPage: () => undefined,
    onPageCreated: () => () => undefined,
    userAgent: () => "Synthetic browser",
    onAutomationInput: (id, input) => {
      automationInput.push(id);
      pointerDowns.push(input?.pointerDown ?? false);
      keyDowns.push(input?.keyDown ?? null);
    },
    ...hostOverrides,
  });
  const transport = await bridge.start();
  resources.push(() => bridge.close());
  return {
    bridge,
    transport,
    calls,
    debuggerEvents,
    page,
    closed,
    automationInput,
    pointerDowns,
    keyDowns,
  };
}

async function connect(transport: {
  endpoint: string;
  headers: Record<string, string>;
}) {
  const socket = new WebSocket(transport.endpoint, {
    headers: transport.headers,
  });
  resources.push(() => socket.terminate());
  const messages: Message[] = [];
  const pending = new Map<number, (value: Message) => void>();
  socket.on("message", (data) => {
    const message = JSON.parse(
      Buffer.isBuffer(data)
        ? data.toString("utf8")
        : Buffer.from(data as ArrayBuffer).toString("utf8"),
    ) as Message;
    messages.push(message);
    if (message.id !== undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  let sequence = 0;
  const send = (
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ) =>
    new Promise<Message>((resolve) => {
      const id = ++sequence;
      pending.set(id, resolve);
      socket.send(
        JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  return { socket, messages, send };
}

describe("scoped embedded browser transport", () => {
  test("rejects unauthenticated and browser-origin clients", async () => {
    const { transport } = await fixture();
    for (const headers of [
      {},
      { ...transport.headers, Origin: "https://example.test" },
    ]) {
      const socket = new WebSocket(transport.endpoint, { headers });
      resources.push(() => socket.terminate());
      const message = await new Promise<string>((resolve) =>
        socket.once("error", (error) => resolve(error.message)),
      );
      expect(message).toContain("403");
    }
    const client = await connect(transport);
    expect(
      (await client.send("Target.getTargets")).result?.targetInfos,
    ).toEqual([expect.objectContaining({ targetId: "owned-page" })]);
  });

  test("refuses unknown targets, root page commands, and other profile storage", async () => {
    const { transport, calls } = await fixture();
    const client = await connect(transport);
    expect(
      (await client.send("Target.attachToTarget", { targetId: "app-renderer" }))
        .error?.message,
    ).toContain("not owned");
    expect(
      (await client.send("Runtime.evaluate", { expression: "process.env" }))
        .error?.message,
    ).toContain("page session is required");
    expect(
      (await client.send("Storage.clearCookies")).error?.message,
    ).toContain("Unsupported scoped");
    expect(
      calls.some(
        (call) =>
          call.method === "Runtime.evaluate" ||
          call.method === "Storage.clearCookies",
      ),
    ).toBe(false);
  });

  test("maps Playwright cookie synchronization to an owned page's partition", async () => {
    const { transport, calls } = await fixture();
    const client = await connect(transport);
    const targets = (await client.send("Target.getTargets")).result
      ?.targetInfos as Array<{ browserContextId: string }>;
    const browserContextId = targets[0]!.browserContextId;
    const cookies = [
      { name: "synthetic", value: "fixture", url: "https://example.test/" },
    ];
    for (const scope of [{}, { browserContextId }]) {
      expect((await client.send("Storage.getCookies", scope)).result).toEqual({
        cookies: [],
      });
      expect(
        (await client.send("Storage.setCookies", { ...scope, cookies })).error,
      ).toBeUndefined();
    }
    expect(
      calls.filter((call) => call.method === "Network.getAllCookies"),
    ).toEqual([
      { method: "Network.getAllCookies", params: {}, sessionId: undefined },
      { method: "Network.getAllCookies", params: {}, sessionId: undefined },
    ]);
    expect(
      calls.filter((call) => call.method === "Network.setCookies"),
    ).toEqual([
      {
        method: "Network.setCookies",
        params: { cookies },
        sessionId: undefined,
      },
      {
        method: "Network.setCookies",
        params: { cookies },
        sessionId: undefined,
      },
    ]);
    expect(calls.some((call) => call.method.startsWith("Storage."))).toBe(
      false,
    );
  });

  test("refuses cookie access to unknown contexts or without an owned live page", async () => {
    const { bridge, transport, calls } = await fixture();
    const client = await connect(transport);
    for (const method of ["Storage.getCookies", "Storage.setCookies"]) {
      expect(
        (
          await client.send(method, {
            browserContextId: "app-renderer",
            cookies: [],
          })
        ).error?.message,
      ).toContain("Unknown browser context");
      bridge.releasePage("owned-tab");
      expect(
        (await client.send(method, { cookies: [] })).error?.message,
      ).toContain("browser page is required");
    }
    expect(calls.some((call) => call.method.startsWith("Network."))).toBe(
      false,
    );
  });

  test("detaches a service worker through its parent without closing the page", async () => {
    const { transport, debuggerEvents, calls } = await fixture();
    const client = await connect(transport);
    await client.send("Target.setAutoAttach", { autoAttach: true });
    const parent = String(
      client.messages.find(
        (message) => message.method === "Target.attachedToTarget",
      )?.params?.sessionId,
    );
    debuggerEvents.emit("message", {}, "Target.attachedToTarget", {
      sessionId: "native-worker",
      targetInfo: {
        targetId: "worker-target",
        type: "service_worker",
        url: "https://example.test/sw.js",
      },
      waitingForDebugger: true,
    });
    // A request/response round trip drains the preceding event on the same socket.
    await client.send("Browser.getVersion");
    const childEvent = client.messages.find(
      (message) =>
        message.method === "Target.attachedToTarget" &&
        message.sessionId === parent,
    );
    const child = String(childEvent?.params?.sessionId);
    expect(child).not.toBe("undefined");
    await client.send("Target.detachFromTarget", { sessionId: child }, parent);
    expect(calls).toContainEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: "native-worker" },
      sessionId: undefined,
    });
    const detached = client.messages.filter(
      (message) => message.method === "Target.detachedFromTarget",
    );
    expect(detached).toHaveLength(1);
    expect(detached[0]?.sessionId).toBe(parent);
    expect(detached[0]?.params).toMatchObject({
      sessionId: child,
      targetId: "worker-target",
    });
    expect(
      (await client.send("Runtime.enable", {}, parent)).error,
    ).toBeUndefined();
  });

  test("learns which tab a run works in from a token its page command carries", async () => {
    const { bridge, transport } = await fixture();
    const client = await connect(transport);
    await client.send("Target.setAutoAttach", { autoAttach: true });
    const session = String(
      client.messages.find(
        (message) => message.method === "Target.attachedToTarget",
      )?.params?.sessionId,
    );
    const found = bridge.waitForToken("claim-token-1", 1_000);
    await client.send(
      "Runtime.callFunctionOn",
      {
        functionDeclaration: "(v) => v",
        arguments: [{ value: "claim-token-1" }],
      },
      session,
    );
    await expect(found).resolves.toBe("owned-tab");
    await expect(bridge.waitForToken("never-sent", 20)).resolves.toBeNull();
  });

  test("a released tab leaves automation without closing, and comes back when reclaimed", async () => {
    const { bridge, transport, page, closed } = await fixture();
    const client = await connect(transport);
    await client.send("Target.setAutoAttach", { autoAttach: true });
    const session = String(
      client.messages.find(
        (message) => message.method === "Target.attachedToTarget",
      )?.params?.sessionId,
    );
    bridge.releasePage("owned-tab");
    await client.send("Browser.getVersion");
    // The client is told the page went away; the tab itself was not closed.
    expect(
      client.messages.some(
        (message) =>
          message.method === "Target.detachedFromTarget" &&
          message.params?.sessionId === session,
      ),
    ).toBe(true);
    expect(closed).toEqual([]);
    expect(
      (await client.send("Target.getTargets")).result?.targetInfos,
    ).toEqual([]);
    // Its old session and a close aimed at it both fail; nothing is closed.
    expect(
      (await client.send("Runtime.enable", {}, session)).error?.message,
    ).toContain("no longer available");
    expect(
      (await client.send("Target.closeTarget", { targetId: "owned-page" }))
        .error?.message,
    ).toContain("not owned");
    expect(closed).toEqual([]);

    await bridge.reclaimPage(page);
    await client.send("Browser.getVersion");
    const reattached = client.messages.filter(
      (message) => message.method === "Target.attachedToTarget",
    );
    expect(reattached).toHaveLength(2);
    expect(
      (await client.send("Target.getTargets")).result?.targetInfos,
    ).toEqual([expect.objectContaining({ targetId: "owned-page" })]);
  });

  test("tells the host when automation sends input to a tab, so it is not mistaken for the person", async () => {
    const { transport, automationInput, pointerDowns, keyDowns } =
      await fixture();
    const client = await connect(transport);
    await client.send("Target.setAutoAttach", { autoAttach: true });
    const session = String(
      client.messages.find(
        (message) => message.method === "Target.attachedToTarget",
      )?.params?.sessionId,
    );
    await client.send("Runtime.enable", {}, session);
    expect(automationInput).toEqual([]);
    await client.send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", x: 1, y: 1 },
      session,
    );
    expect(automationInput).toEqual(["owned-tab"]);
    await client.send(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", x: 1, y: 1 },
      session,
    );
    // Only the press is a mouse-down the page will report back.
    expect(pointerDowns).toEqual([true, false]);
    await client.send(
      "Input.dispatchKeyEvent",
      { type: "rawKeyDown", code: "KeyA", key: "a" },
      session,
    );
    await client.send(
      "Input.dispatchKeyEvent",
      { type: "keyUp", code: "KeyA", key: "a" },
      session,
    );
    await client.send(
      "Input.dispatchKeyEvent",
      { type: "char", code: "KeyA", key: "a", text: "a" },
      session,
    );
    expect(keyDowns).toEqual([
      null,
      null,
      { code: "KeyA", key: "a" },
      null,
      null,
    ]);
  });

  test("syncFocusEmulation skips unchanged tabs so a held navigation does not stall another tab", async () => {
    const createMockPage = (id: string, targetId: string) => {
      const events = new EventEmitter();
      let attached = false;
      const sendCommand = vi.fn((method: string) => {
        if (method === "Target.getTargetInfo")
          return Promise.resolve({ targetInfo: { targetId } });
        return Promise.resolve({});
      });
      const contents = Object.assign(new EventEmitter(), {
        debugger: Object.assign(events, {
          isAttached: () => attached,
          attach: () => {
            attached = true;
          },
          detach: () => {
            attached = false;
          },
          sendCommand,
        }),
        isDestroyed: () => false,
        isLoading: () => id === "held-tab",
        getTitle: () => id,
        getURL: () => `https://${id}.example.test/`,
      }) as unknown as WebContents;
      return { page: { id, contents } as BrowserCdpPage, sendCommand };
    };
    const held = createMockPage("held-tab", "held-target");
    const ready = createMockPage("ready-tab", "ready-target");
    const focused = new Set<string>();
    const bridge = new BrowserCdpBridge({
      pages: () => [held.page, ready.page],
      createPage: () => Promise.reject(new Error("Not used")),
      closePage: () => undefined,
      selectPage: () => undefined,
      onPageCreated: () => () => undefined,
      userAgent: () => "Synthetic browser",
      emulateFocus: (pageId) => Boolean(pageId && focused.has(pageId)),
    });
    await bridge.start();
    resources.push(() => bridge.close());

    // Simulate held-tab stalling on any renderer-bound focus command mid-navigation.
    held.sendCommand.mockImplementation((method: string) => {
      if (method === "Emulation.setFocusEmulationEnabled")
        return new Promise<Record<string, unknown>>(() => {});
      return Promise.resolve({});
    });
    ready.sendCommand.mockClear();
    held.sendCommand.mockClear();

    focused.add("ready-tab");
    await bridge.syncFocusEmulation();
    expect(ready.sendCommand).toHaveBeenCalledWith(
      "Emulation.setFocusEmulationEnabled",
      { enabled: true },
    );
    expect(held.sendCommand).not.toHaveBeenCalled();

    // Host-applied focus changes recorded through noteFocusEmulation are not re-sent.
    ready.sendCommand.mockClear();
    focused.delete("ready-tab");
    bridge.noteFocusEmulation("ready-tab", false);
    await bridge.syncFocusEmulation();
    expect(ready.sendCommand).not.toHaveBeenCalled();
    expect(held.sendCommand).not.toHaveBeenCalled();
  });

  test("Target.createTarget waits only for the created tab attachment, not an unrelated pending attachment", async () => {
    const createdListeners = new Set<(page: BrowserCdpPage) => void>();
    const pages: BrowserCdpPage[] = [];
    const makePage = (
      id: string,
      targetId: string,
      holdTargetInfo?: Promise<Record<string, unknown>>,
    ): BrowserCdpPage => {
      let attached = false;
      const contents = Object.assign(new EventEmitter(), {
        debugger: Object.assign(new EventEmitter(), {
          isAttached: () => attached,
          attach: () => {
            attached = true;
          },
          detach: () => {
            attached = false;
          },
          sendCommand: (method: string) => {
            if (method === "Target.getTargetInfo")
              return (
                holdTargetInfo ?? Promise.resolve({ targetInfo: { targetId } })
              );
            return Promise.resolve({});
          },
        }),
        isDestroyed: () => false,
        getTitle: () => id,
        getURL: () => "about:blank",
      }) as unknown as WebContents;
      return { id, contents };
    };

    const initial = makePage("initial-tab", "initial-target");
    pages.push(initial);
    const bridge = new BrowserCdpBridge({
      pages: () => pages,
      createPage: () => {
        const created = makePage("site-b-tab", "site-b-target");
        pages.push(created);
        for (const listener of createdListeners) listener(created);
        return Promise.resolve(created);
      },
      closePage: () => undefined,
      selectPage: () => undefined,
      onPageCreated: (listener) => {
        createdListeners.add(listener);
        return () => createdListeners.delete(listener);
      },
      userAgent: () => "Synthetic browser",
    });
    const transport = await bridge.start();
    resources.push(() => bridge.close());

    // Start attaching an unrelated slow tab that stays pending.
    let releaseSlow!: () => void;
    const slowTargetInfo = new Promise<Record<string, unknown>>((resolve) => {
      releaseSlow = () => resolve({ targetInfo: { targetId: "slow-target" } });
    });
    const slow = makePage("slow-tab", "slow-target", slowTargetInfo);
    pages.push(slow);
    for (const listener of createdListeners) listener(slow);

    const client = await connect(transport);
    const created = await client.send("Target.createTarget", {
      url: "about:blank",
    });
    expect(created.error).toBeUndefined();
    expect(created.result).toEqual({ targetId: "site-b-target" });
    releaseSlow();
  });

  test("Storage.getCookies prefers a settled tab over a loading tab", async () => {
    const makePage = (id: string, targetId: string, loading: boolean) => {
      let attached = false;
      const sendCommand = vi.fn((method: string) => {
        if (method === "Target.getTargetInfo")
          return Promise.resolve({ targetInfo: { targetId } });
        if (method === "Network.getAllCookies")
          return Promise.resolve({ cookies: [] });
        return Promise.resolve({});
      });
      const contents = Object.assign(new EventEmitter(), {
        debugger: Object.assign(new EventEmitter(), {
          isAttached: () => attached,
          attach: () => {
            attached = true;
          },
          detach: () => {
            attached = false;
          },
          sendCommand,
        }),
        isDestroyed: () => false,
        isLoading: () => loading,
        getTitle: () => id,
        getURL: () => `https://${id}.example.test/`,
      }) as unknown as WebContents;
      return { page: { id, contents } as BrowserCdpPage, sendCommand };
    };
    const loading = makePage("loading-tab", "loading-target", true);
    const settled = makePage("settled-tab", "settled-target", false);
    const bridge = new BrowserCdpBridge({
      pages: () => [loading.page, settled.page],
      createPage: () => Promise.reject(new Error("Not used")),
      closePage: () => undefined,
      selectPage: () => undefined,
      onPageCreated: () => () => undefined,
      userAgent: () => "Synthetic browser",
    });
    const transport = await bridge.start();
    resources.push(() => bridge.close());

    loading.sendCommand.mockClear();
    settled.sendCommand.mockClear();
    const client = await connect(transport);
    const reply = await client.send("Storage.getCookies");
    expect(reply.result).toEqual({ cookies: [] });
    expect(settled.sendCommand).toHaveBeenCalledWith(
      "Network.getAllCookies",
      {},
      undefined,
    );
    expect(loading.sendCommand).not.toHaveBeenCalled();
  });

  test("pointer paint wait wakes the compositor with a scoped frame subscription", async () => {
    const { transport, page } = await fixture();
    const beginFrameSubscription = vi.fn();
    const endFrameSubscription = vi.fn();
    Object.assign(page.contents, {
      beginFrameSubscription,
      endFrameSubscription,
    });
    const client = await connect(transport);
    await client.send("Target.setAutoAttach", { autoAttach: true });
    const session = String(
      client.messages.find(
        (message) => message.method === "Target.attachedToTarget",
      )?.params?.sessionId,
    );
    const native = vi.spyOn(page.contents.debugger, "sendCommand");
    let finishPaint!: () => void;
    native.mockReturnValueOnce(
      new Promise<Record<string, unknown>>((resolve) => {
        finishPaint = () => resolve({});
      }),
    );

    const gesture = Promise.all(
      ["mouseMoved", "mousePressed", "mouseReleased"].map((type) =>
        client.send(
          "Input.dispatchMouseEvent",
          { type, x: 30, y: 40 },
          session,
        ),
      ),
    );
    await vi.waitFor(() =>
      expect(beginFrameSubscription).toHaveBeenCalledTimes(1),
    );
    expect(beginFrameSubscription).toHaveBeenCalledWith(
      true,
      expect.any(Function),
    );
    expect(endFrameSubscription).not.toHaveBeenCalled();

    finishPaint();
    expect((await gesture).every((reply) => !reply.error)).toBe(true);
    await vi.waitFor(() =>
      expect(endFrameSubscription).toHaveBeenCalledTimes(1),
    );
  });

  test("sequential pointer steps coalesce into one continuous compositor frame subscription", async () => {
    const { transport, page } = await fixture();
    const beginFrameSubscription = vi.fn();
    const endFrameSubscription = vi.fn();
    Object.assign(page.contents, {
      beginFrameSubscription,
      endFrameSubscription,
    });
    const client = await connect(transport);
    await client.send("Target.setAutoAttach", { autoAttach: true });
    const session = String(
      client.messages.find(
        (message) => message.method === "Target.attachedToTarget",
      )?.params?.sessionId,
    );

    // Send 8 sequential mouseMoved + mousePressed + mouseReleased (as Playwright mouse.move/click does).
    for (let step = 1; step <= 8; step += 1) {
      const moved = await client.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: step * 20, y: step * 15 },
        session,
      );
      expect(moved.error).toBeUndefined();
    }
    const pressed = await client.send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", x: 160, y: 120, button: "left" },
      session,
    );
    const released = await client.send(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", x: 160, y: 120, button: "left" },
      session,
    );
    expect(pressed.error).toBeUndefined();
    expect(released.error).toBeUndefined();

    // Entire sequential gesture shares a single compositor wake without flapping.
    expect(beginFrameSubscription).toHaveBeenCalledTimes(1);
    expect(endFrameSubscription).not.toHaveBeenCalled();

    // Once the burst goes quiet, the compositor subscription releases cleanly.
    await vi.waitFor(() =>
      expect(endFrameSubscription).toHaveBeenCalledTimes(1),
    );
  });

  test("synchronous host onAutomationCommand fast path handles rapid Runtime/Input bursts cleanly", async () => {
    const activity = vi.fn<
      (pageId: string, active: boolean, needsFocus?: boolean) => undefined
    >(() => undefined);
    const { transport } = await fixture({ onAutomationCommand: activity });
    const client = await connect(transport);
    await client.send("Target.setAutoAttach", { autoAttach: true });
    const session = String(
      client.messages.find(
        (message) => message.method === "Target.attachedToTarget",
      )?.params?.sessionId,
    );

    for (let i = 0; i < 15; i += 1) {
      const res = await client.send(
        "Runtime.evaluate",
        { expression: `${i}` },
        session,
      );
      expect(res.error).toBeUndefined();
    }
    expect(activity).toHaveBeenCalledTimes(30);
    expect(activity.mock.calls.filter(([, active]) => active)).toHaveLength(15);
    expect(activity.mock.calls.filter(([, active]) => !active)).toHaveLength(
      15,
    );
  });
});
