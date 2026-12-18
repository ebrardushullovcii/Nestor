import { app } from "electron";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { browserUserAgent } from "./browser-navigation";
import {
  EmbeddedBrowser,
  IDLE_AUTOMATION_CLOSE_MS,
} from "./embedded-browser";
import { chromium, type Browser, type Page } from "playwright";
import {
  DiscoveryRunResultSchema,
  isVerificationCodeControl,
} from "@nestor/contracts";
import {
  createStubBrowserSessionRuntime,
  type AgentDiscoveryOptions,
} from "@nestor/browser-runtime";
import type { readVisibleVerificationInputs } from "@nestor/browser-runtime/apply-page";
import { withEmbeddedBrowserActivity } from "./embedded-browser-runtime";
import { createSourceHandoffs } from "../job-finder/source-handoffs";
import { createNeedsYouCommandRunner } from "@nestor/job-finder/needs-you";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createJobSitesStore,
  createSourceAccessStore,
  openJobStore,
} from "@nestor/db/job-store";
import type { ViewRect } from "./embedded-browser-layout";

const { openExternal, ELECTRON_UA, sessions, makeSession } = vi.hoisted(() => {
  const ELECTRON_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.76 Electron/44.2.0 Nestor/0.1.0 Safari/537.36";
  interface FakeSession {
    setUserAgent: ReturnType<typeof vi.fn<(ua: string) => void>>;
    getUserAgent(): string;
    webRequest: {
      onBeforeSendHeaders: ReturnType<
        typeof vi.fn<
          (
            listener: (
              details: {
                url: string;
                method: string;
                requestHeaders: Record<string, string>;
              },
              callback: (response: {
                requestHeaders: Record<string, string>;
              }) => void,
            ) => void,
          ) => void
        >
      >;
    };
  }
  const sessions: FakeSession[] = [];
  // Like Electron's session: getUserAgent() falls back to the process
  // fallback, so reading it after the fallback changed is the wrong original.
  function makeSession(fallback: () => string): FakeSession {
    let own: string | null = null;
    const value = {
      setUserAgent: vi.fn<(ua: string) => void>((ua) => {
        own = ua;
      }),
      getUserAgent: () => own ?? fallback(),
      registerPreloadScript: vi.fn(),
      webRequest: {
        onBeforeSendHeaders: vi.fn<
          (
            listener: (
              details: {
                url: string;
                method: string;
                requestHeaders: Record<string, string>;
              },
              callback: (response: {
                requestHeaders: Record<string, string>;
              }) => void,
            ) => void,
          ) => void
        >(),
      },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      on: vi.fn(),
      cookies: { flushStore: vi.fn(() => Promise.resolve()) },
      clearStorageData: vi.fn(() => Promise.resolve()),
      closeAllConnections: vi.fn(() => Promise.resolve()),
    };
    sessions.push(value);
    return value;
  }
  return {
    openExternal: vi.fn(() => Promise.resolve()),
    ELECTRON_UA,
    sessions,
    makeSession,
  };
});

vi.mock("electron", () => {
  const app = {
    getAppMetrics: vi.fn(() => [{ pid: 100, memory: { workingSetSize: 0 } }]),
    getName: () => "Nestor",
    userAgentFallback: ELECTRON_UA,
  };
  return {
    app,
    BrowserWindow: class {},
    dialog: {},
    screen: {},
    session: {
      fromPartition: vi.fn(() => makeSession(() => app.userAgentFallback)),
    },
    shell: { openExternal },
    WebContentsView: class {},
  };
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeBrowser() {
  const browser = new EmbeddedBrowser();
  onTestFinished(() => {
    (
      browser as unknown as { clearIdleAutomationCloseTimer(): void }
    ).clearIdleAutomationCloseTimer();
  });
  const state = browser as unknown as {
    pageMap: Map<
      string,
      {
        id: string;
        openerId?: string;
        contents: ReturnType<typeof makeContents>;
      }
    >;
    activeTabId: string | null;
    removePage(id: string): void;
    handleUserInput(tabId: string, kind: "key"): void;
    parkedTabs: Map<string, null>;
    heldTabs: Map<string, string[]>;
    personTabs: Set<string>;
    personInputTabs: Set<string>;
    personInputAt: Map<string, number>;
    personSendPressedAt: Map<string, number>;
    sentTabs: Set<string>;
    lentTabs: Set<string>;
    ownedTabs: Map<string, Set<string>>;
    closeReleasedOwnedTabs(): void;
    passwordManager: unknown;
    browserSession: {
      cookies: { flushStore(): Promise<void> };
      clearStorageData(): Promise<void>;
      closeAllConnections(): Promise<void>;
    } | null;
    operations: Map<AbortController, string>;
    operationClaims: Map<
      AbortController,
      { id: string; owner: null; tabs: Set<string> }
    >;
  };
  const ids = [
    "failed",
    "search",
    "prepared",
    "parked",
    "held",
    "person",
    "working",
  ];
  const pages = new Map(ids.map((id) => [id, makeContents(id)]));
  for (const [id, contents] of pages) state.pageMap.set(id, { id, contents });
  state.activeTabId = "failed";
  return { browser, state, pages };
}

function makeContents(id: string) {
  let closed = false;
  return {
    isDestroyed: () => closed,
    getOSProcessId: () => 100,
    debugger: {
      isAttached: () => true,
      sendCommand: vi.fn<
        (method: string, params?: Record<string, unknown>) => Promise<unknown>
      >(() => Promise.resolve()),
    },
    getTitle: () => id,
    getURL: () => `https://jobs.example/${id}`,
    capturePage: vi.fn(() =>
      Promise.resolve({
        isEmpty: () => false,
        toJPEG: () => Buffer.from("synthetic screenshot"),
      }),
    ),
    isLoading: () => false,
    setBackgroundThrottling: vi.fn(),
    setUserAgent: vi.fn(),
    loadURL: vi.fn(() => Promise.resolve()),
    reload: vi.fn(),
    getBackgroundThrottling: () => true,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    mainFrame: {
      framesInSubtree: [
        {
          url: `https://jobs.example/${id}`,
          executeJavaScript: vi.fn<(source: string) => Promise<unknown>>(() =>
            Promise.resolve([]),
          ),
        },
      ],
    },
    executeJavaScript: vi.fn(() =>
      Promise.resolve({ title: id, bodyText: "Application received" }),
    ),
    close: vi.fn(() => {
      closed = true;
    }),
  };
}

function makePageView() {
  return {
    bounds: { x: 0, y: 0, width: 0, height: 0 },
    visible: true,
    setBounds(bounds: ViewRect) {
      this.bounds = bounds;
    },
    setVisible(visible: boolean) {
      this.visible = visible;
    },
  };
}

function makeViewHost() {
  const children = new Set<ReturnType<typeof makePageView>>();
  return {
    children,
    contentView: {
      addChildView(view: ReturnType<typeof makePageView>) {
        expect(view.visible).toBe(false);
        expect(view.bounds.width).toBeGreaterThan(0);
        expect(view.bounds.height).toBeGreaterThan(0);
        children.add(view);
      },
      removeChildView(view: ReturnType<typeof makePageView>) {
        children.delete(view);
      },
    },
    isDestroyed: () => false,
    getContentSize: () => [1200, 800],
    setContentSize: vi.fn(),
  };
}

function makeBrowserWithViews() {
  const { browser, state } = makeBrowser();
  const main = {
    ...makeViewHost(),
    isFocused: () => true,
    webContents: { getZoomFactor: () => 1, send: vi.fn() },
  };
  const ids = ["failed", "parked", "working"];
  const views = ids.map(makePageView);
  for (const id of state.pageMap.keys())
    if (!ids.includes(id)) state.pageMap.delete(id);
  for (const [index, id] of ids.entries())
    Object.assign(state.pageMap.get(id)!, { view: views[index], host: null });
  Object.assign(browser, { window: main });
  return { browser, main, views };
}

function stubPlatform(platform: NodeJS.Platform): void {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...original, value: platform });
  onTestFinished(() => {
    Object.defineProperty(process, "platform", original);
  });
}

describe("overlay snapshots", () => {
  function visiblePage() {
    const { browser, pages } = makeBrowser();
    Object.assign(browser, {
      presentation: "peek",
      viewport: { x: 0, y: 0, width: 960, height: 580, visible: true },
    });
    return { browser, contents: pages.get("failed")! };
  }

  test.each([
    "https://mail.google.com/mail/u/1/",
    "https://webmail.example.test/inbox",
  ])("skips mailbox pixels on %s", async (url) => {
    const { browser, contents } = visiblePage();
    vi.spyOn(contents, "getURL").mockReturnValue(url);
    expect(await browser.captureActivePage()).toEqual({ dataUrl: null });
    expect(contents.capturePage).not.toHaveBeenCalled();
  });

  test("skips screenshots of verification inputs inside a frame", async () => {
    const { browser, contents } = visiblePage();
    const verificationFrame =
      makeContents("verification").mainFrame.framesInSubtree[0]!;
    verificationFrame.executeJavaScript.mockResolvedValue([
      {
        autocomplete: "one-time-code",
        name: "",
        id: "",
        label: "",
        placeholder: "",
      },
    ]);
    contents.mainFrame.framesInSubtree.push(verificationFrame);
    expect(await browser.captureActivePage()).toEqual({ dataUrl: null });
    expect(contents.capturePage).not.toHaveBeenCalled();
  });

  test("discards pixels when a verification form appears during capture", async () => {
    const { browser, contents } = visiblePage();
    contents.mainFrame.framesInSubtree[0]!.executeJavaScript.mockResolvedValueOnce(
      [],
    ).mockResolvedValueOnce([
      { autocomplete: "", name: "otp", id: "", label: "", placeholder: "" },
    ]);
    expect(await browser.captureActivePage()).toEqual({ dataUrl: null });
    expect(contents.capturePage).toHaveBeenCalledOnce();
  });

  test.each([
    {
      name: "fieldset legend",
      markup:
        "<fieldset><legend>Security code</legend><div>{boxes}</div></fieldset>",
    },
    {
      name: "label bound to the first box",
      markup:
        '<section><label for="slot-0">Security code</label><div>{boxes}</div></section>',
    },
    {
      name: "div prompt",
      markup:
        '<section><div class="label">Security code</div><div>{boxes}</div></section>',
    },
    {
      name: "span prompt",
      markup:
        "<section><span>Enter the 8-character code</span><div>{boxes}</div></section>",
    },
    {
      name: "nested heading",
      markup:
        "<section><header><h2>Security code</h2></header><div>{boxes}</div></section>",
    },
    {
      name: "preceding prompt in a mixed form",
      markup:
        '<label>Email <input type="email"></label><p>Enter the 8-character code</p><div class="boxes">{boxes}</div>',
    },
    {
      name: "autocomplete group in a short-only form",
      markup: '<div class="boxes">{boxes}</div>',
      autocomplete: true,
    },
  ])(
    "recognizes all eight code boxes and skips native overlay pixels for $name",
    async ({ markup, autocomplete }) => {
      const { browser, contents } = visiblePage();
      const chromiumBrowser = await chromium.launch({ headless: true });
      try {
        const page = await chromiumBrowser.newPage();
        const code = "ZQ7XV9WK";
        const inputs = Array.from(
          code,
          (character, index) =>
            `<input id="slot-${index}" maxlength="1" value="${character}" ${autocomplete && index === 0 ? 'autocomplete="one-time-code"' : ""}>`,
        ).join("");
        await page.setContent(`<form>
        <label>Middle initial <input maxlength="1" value="J"></label>
        ${markup.replace("{boxes}", inputs)}
        <div><h2>Available weekdays</h2><input maxlength="1" value="1"><input maxlength="1" value="5"></div>
      </form>`);
        const inspect =
          contents.mainFrame.framesInSubtree[0]!.executeJavaScript;
        inspect.mockImplementation((source) => page.evaluate(source));
        expect(await browser.captureActivePage()).toEqual({ dataUrl: null });
        expect(contents.capturePage).not.toHaveBeenCalled();
        const fields = await page.evaluate<
          ReturnType<typeof readVisibleVerificationInputs>
        >(inspect.mock.lastCall![0]);
        expect(
          fields.filter(isVerificationCodeControl).map(({ id }) => id),
        ).toEqual(Array.from(code, (_, index) => `slot-${index}`));
        await page.setContent(
          '<label>Middle initial <input maxlength="1" value="J"></label>',
        );
        expect((await browser.captureActivePage()).dataUrl).toMatch(
          /^data:image\/jpeg/u,
        );
      } finally {
        await chromiumBrowser.close();
      }
    },
  );

  test("still returns a JPEG for ordinary pages", async () => {
    const { browser } = visiblePage();
    expect(await browser.captureActivePage()).toEqual({
      dataUrl: `data:image/jpeg;base64,${Buffer.from("synthetic screenshot").toString("base64")}`,
    });
  });
});

describe("embedded browser tab state", () => {
  test("a native page read can finish beyond its former fixed deadline", async () => {
    vi.useFakeTimers();
    try {
      const { browser, pages } = makeBrowser();
      Object.assign(browser, {
        noteAutomationCommand: () => Promise.resolve(),
        syncTabLifecycle: () => {},
      });
      let finish!: () => void;
      pages.get("working")!.executeJavaScript.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({ title: "working", bodyText: "Complete evidence" });
          }),
      );
      const read = browser.readTab("working", "true");
      await vi.advanceTimersByTimeAsync(10_000);
      finish();
      expect(await read).toEqual({
        url: "https://jobs.example/working",
        value: { title: "working", bodyText: "Complete evidence" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("an access handoff opens its own retained page without activating the app", () => {
    const { browser, state, pages } = makeBrowser();
    const focus = vi.fn();
    const show = vi.fn();
    Object.assign(browser, {
      backstage: makeViewHost(),
      window: {
        ...makeViewHost(),
        isFocused: () => false,
        focus,
        show,
        webContents: { getZoomFactor: () => 1, send: vi.fn(), focus },
      },
    });
    for (const page of state.pageMap.values())
      Object.assign(page, { view: makePageView() });
    state.ownedTabs.set("application_1_attempt_1", new Set(["prepared"]));
    state.ownedTabs.set("application_2_attempt_1", new Set(["working"]));

    expect(
      browser.focusRetainedApplicationPage("application_1_attempt_1"),
    ).toBe(true);
    expect(browser.getState()).toMatchObject({
      presentation: "peek",
      activeTabId: "prepared",
    });
    expect(browser.focusRetainedApplicationPage("missing")).toBe(false);
    expect(browser.getState().activeTabId).toBe("prepared");
    expect(focus).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    for (const contents of pages.values()) {
      expect(contents.loadURL).not.toHaveBeenCalled();
      expect(contents.reload).not.toHaveBeenCalled();
      expect(contents.close).not.toHaveBeenCalled();
    }
  });

  test.each(["darwin", "win32"] as const)(
    "on %s only the selected tab reaches the main window",
    async (platform) => {
      stubPlatform(platform);
    const { browser, main, views } = makeBrowserWithViews();
    const backstage = makeViewHost();
    Object.assign(browser, { backstage });

    const viewport = { x: 100, y: 140, width: 960, height: 580 };
    await browser.command({ type: "open" });
    expect(main.children.size).toBe(0);
    browser.setViewport({ ...viewport, visible: true });
    expect([...main.children]).toEqual([views[0]]);
    expect(views[0]?.bounds).toEqual(viewport);

    await browser.command({ type: "select_tab", tabId: "working" });
    expect([...main.children]).toEqual([views[2]]);
    expect(views[2]?.bounds).toEqual(viewport);
    expect([...backstage.children]).toEqual([views[1], views[0]]);
    await browser.command({ type: "expand", expanded: true });
    expect(main.children.size).toBe(0);
    browser.setViewport({ ...viewport, x: 0, visible: true });
    expect([...main.children]).toEqual([views[2]]);
    browser.setViewport({ ...viewport, visible: false });
    expect(main.children.size).toBe(0);

    await browser.command({ type: "minimize" });
    browser.setViewport({ ...viewport, visible: true });
    expect(main.children.size).toBe(0);
    expect(backstage.children.size).toBe(3);
    for (const view of views) {
      expect(view.visible).toBe(true);
      expect(view.bounds).toEqual({ x: 0, y: 0, width: 960, height: 580 });
    }
    await browser.command({ type: "open" });
    expect(main.children.size).toBe(0);
    },
  );

  test("on macOS an idle open drawer moves to backstage on blur and re-attaches on focus", async () => {
    stubPlatform("darwin");
    const { browser, main, views } = makeBrowserWithViews();
    const backstage = makeViewHost();
    let focused = true;
    const listeners = new Map<string, Array<() => void>>();
    const emit = (event: string) => {
      for (const listener of listeners.get(event) ?? []) listener();
    };
    const hostWindow = {
      ...main,
      isFocused: () => focused,
      on: (event: string, listener: () => void) => {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
      },
    };
    Object.assign(browser, { backstage, window: null });
    browser.attachWindow(hostWindow as unknown as Parameters<typeof browser.attachWindow>[0]);

    const viewport = { x: 100, y: 140, width: 960, height: 580 };
    await browser.command({ type: "open" });
    browser.setViewport({ ...viewport, visible: true });
    expect([...hostWindow.children]).toEqual([views[0]]);
    expect(views[0]?.bounds).toEqual(viewport);

    // Idle (no active automation operations): switching away to another macOS
    // app or native fullscreen blurs the window and must park every embedded
    // view in the hidden non-activating backstage panel.
    focused = false;
    emit("blur");
    expect(hostWindow.children.size).toBe(0);
    expect(backstage.children.size).toBe(3);
    expect(backstage.children.has(views[0]!)).toBe(true);

    // Returning focus to Nestor smoothly re-attaches the active view to the main window.
    focused = true;
    emit("focus");
    expect([...hostWindow.children]).toEqual([views[0]]);
    expect(views[0]?.bounds).toEqual(viewport);
    expect(views[0]?.visible).toBe(true);
    expect(backstage.children.has(views[0]!)).toBe(false);
  });

  test("on linux inactive tabs stay attached with usable bounds and only the panel tab is visible", async () => {
    stubPlatform("linux");
      const { browser, main, views } = makeBrowserWithViews();
      const viewport = { x: 100, y: 140, width: 960, height: 580 };
      const shownViews = () =>
        [...main.children].filter((view) => view.visible);

      await browser.command({ type: "open" });
      expect([...main.children]).toEqual(views);
      expect(shownViews()).toEqual([]);

      browser.setViewport({ ...viewport, visible: true });
      expect(shownViews()).toEqual([views[0]]);
      expect(views[0]?.bounds).toEqual(viewport);

      const previous = vi.spyOn(views[0]!, "setVisible");
      const next = vi.spyOn(views[2]!, "setVisible");
      await browser.command({ type: "select_tab", tabId: "working" });
      expect(shownViews()).toEqual([views[2]]);
      expect(views[2]?.bounds).toEqual(viewport);
      expect(previous).toHaveBeenCalledWith(false);
      expect(next).toHaveBeenCalledWith(true);
      expect(previous.mock.invocationCallOrder[0]!).toBeLessThan(
        next.mock.invocationCallOrder[0]!,
      );

      browser.setViewport({ ...viewport, width: 0, visible: true });
      expect(shownViews()).toEqual([]);
      browser.setViewport({ ...viewport, visible: true });
      await browser.command({ type: "minimize" });
      browser.setViewport({ ...viewport, visible: true });

      expect(shownViews()).toEqual([]);
      expect([...main.children]).toEqual(views);
      for (const view of views)
        expect(view.bounds).toEqual({ x: 0, y: 0, width: 960, height: 580 });
  });

  test("on Windows hidden background tabs stay in backstage even when focused, and only a visible drawer tab attaches to the main window", async () => {
    stubPlatform("win32");
    const { browser, main, views } = makeBrowserWithViews();
    const backstage = makeViewHost();
    let focused = false;
    const listeners = new Map<string, Array<() => void>>();
    const emit = (event: string) => {
      for (const listener of listeners.get(event) ?? []) listener();
    };
    const hostWindow = {
      ...main,
      isFocused: () => focused,
      on: (event: string, listener: () => void) => {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
      },
    };
    Object.assign(browser, { backstage, window: null });
    browser.attachWindow(
      hostWindow as unknown as Parameters<typeof browser.attachWindow>[0],
    );

    const viewport = { x: 100, y: 140, width: 960, height: 580 };
    // Unfocused: attaching tabs never touches main.children (prevents Windows foreground WinEvent).
    await browser.command({ type: "minimize" });
    browser.setViewport({ ...viewport, visible: false });
    expect(hostWindow.children.size).toBe(0);
    expect(backstage.children.size).toBe(3);

    // Focused with drawer minimized: background tabs stay in backstage so
    // opening/closing automation tabs never sends WM_CANCELMODE to open <select> popups.
    focused = true;
    emit("focus");
    expect(hostWindow.children.size).toBe(0);
    expect(backstage.children.size).toBe(3);

    // Opening the browser drawer attaches only the active visible tab to the main window.
    await browser.command({ type: "open" });
    browser.setViewport({ ...viewport, visible: true });
    expect([...hostWindow.children]).toEqual([views[0]]);
    expect(backstage.children.size).toBe(2);
  });

  test("opening outside exports only the displayed address and keeps the waiting tab intact", async () => {
    const { browser, state, pages } = makeBrowser();
    const page = pages.get("failed")!;
    page.getURL = () =>
      "https://jobs.example/failed?code=private&answer=prepared#token";
    state.parkedTabs.set("failed", null);
    await browser.command({ type: "open_in_browser" });
    expect(openExternal).toHaveBeenLastCalledWith(
      "https://jobs.example/failed",
    );
    expect(state.parkedTabs.has("failed")).toBe(true);
    for (const contents of pages.values()) {
      expect(contents.loadURL).not.toHaveBeenCalled();
      expect(contents.reload).not.toHaveBeenCalled();
      expect(contents.setUserAgent).not.toHaveBeenCalled();
      expect(contents.close).not.toHaveBeenCalled();
    }
  });

  test("closing the last tab hides the browser although Electron removes the page later", async () => {
    const { browser, state, pages } = makeBrowser();
    for (const id of [...state.pageMap.keys()])
      if (id !== "person") state.pageMap.delete(id);
    state.activeTabId = "person";
    state.personTabs.add("person");
    const close = vi
      .spyOn(browser, "close")
      .mockImplementation(() => Promise.resolve());
    await browser.command({ type: "close_tab", tabId: "person" });
    expect(pages.get("person")!.close).toHaveBeenCalled();
    // The destroyed event has not run: the page is still in the map.
    expect(state.pageMap.has("person")).toBe(true);
    expect(close).toHaveBeenCalledWith("idle");
  });

  test("closing one of several tabs keeps the browser open", async () => {
    const { browser } = makeBrowser();
    const close = vi
      .spyOn(browser, "close")
      .mockImplementation(() => Promise.resolve());
    await browser.command({ type: "close_tab", tabId: "person" });
    expect(close).not.toHaveBeenCalled();
  });

  test("a sign-in popup closes back to the exact handoff, not a newer tab", () => {
    const { browser, state } = makeBrowser();
    const handoff = { id: 11, applicationId: 21, source: false };
    browser.setApplicationHandoff("prepared", {
      kind: "sign_in",
      title: "Sign in",
      detail: "Finish signing in",
      handoff,
    });
    state.pageMap.get("search")!.openerId = "prepared";
    state.activeTabId = "search";
    state.removePage("search");
    expect(browser.getState()).toMatchObject({
      activeTabId: "prepared",
      attention: { handoff },
    });
  });

  test("a background popup closing preserves the person's selection", () => {
    const { state } = makeBrowser();
    state.pageMap.get("search")!.openerId = "prepared";
    state.activeTabId = "person";
    state.removePage("search");
    expect(state.activeTabId).toBe("person");
  });

  test("a popup loses its opener when a handoff tab is closed and recreated", () => {
    const { state } = makeBrowser();
    state.pageMap.get("search")!.openerId = "prepared";
    state.activeTabId = "search";
    state.removePage("prepared");
    state.pageMap.set("prepared", {
      id: "prepared",
      contents: makeContents("prepared"),
    });
    state.pageMap.set("other", {
      id: "other",
      contents: makeContents("other"),
    });
    const closing = makeContents("closing");
    state.pageMap.set("closing", { id: "closing", contents: closing });
    closing.close();
    state.removePage("search");
    expect(state.activeTabId).toBe("other");
  });

  test("closing the startup probe leaves a resumed application connecting", async () => {
    const { browser, state, pages } = makeBrowser();
    for (const id of [...state.pageMap.keys()])
      if (id !== "person") state.pageMap.delete(id);
    state.activeTabId = "person";
    await browser.command({ type: "open" });

    const connecting = deferred();
    const connected = deferred();
    const application = browser.runAutomation(
      "Preparing application",
      undefined,
      async (signal) => {
        connecting.resolve();
        await connected.promise;
        signal.throwIfAborted();
      },
    );
    await connecting.promise;
    const browserState = await browser.command({
      type: "close_tab",
      tabId: "person",
    });
    connected.resolve();

    await expect(application).resolves.toBeUndefined();
    expect(pages.get("person")!.close).toHaveBeenCalledOnce();
    expect(browserState.presentation).toBe("minimized");
    expect(browserState.tabs).toEqual([]);
    expect(browserState.automationPaused).toBe(false);
  });

  test("closing an idle browser leaves the next scheduled operation available", async () => {
    const { browser } = makeBrowser();
    await browser.command({ type: "close" });
    expect(browser.isClosedByPerson()).toBe(false);
    const work = vi.fn((signal: AbortSignal) =>
      Promise.resolve(signal.throwIfAborted()),
    );
    await browser.runAutomation("Scheduled search", undefined, work);
    expect(work).toHaveBeenCalledOnce();
  });

  test("an application starting during idle cleanup waits to connect", async () => {
    const { browser, state } = makeBrowser();
    const flushed = deferred();
    state.browserSession = {
      cookies: { flushStore: () => flushed.promise },
      clearStorageData: () => Promise.resolve(),
      closeAllConnections: () => Promise.resolve(),
    };
    const closing = browser.close("idle");
    const work = vi.fn((signal: AbortSignal) => {
      signal.throwIfAborted();
      return Promise.resolve();
    });
    const application = browser.runAutomation(
      "Preparing application",
      undefined,
      work,
    );
    expect(work).not.toHaveBeenCalled();
    flushed.resolve();

    await closing;
    await expect(application).resolves.toBeUndefined();
    expect(work).toHaveBeenCalledOnce();
  });

  test.each([
    [
      "browser close",
      (browser: EmbeddedBrowser) => browser.command({ type: "close" }),
      "Stopped because you closed the Job Finder browser. Press Try again when you are ready.",
    ],
    [
      "activity pause",
      (browser: EmbeddedBrowser) => browser.syncActivityPaused(true),
      "Stopped because you paused Job Finder. Resume activity when you are ready.",
    ],
  ] as const)(
    "%s stops connecting work and identifies the action",
    async (_name, stop, message) => {
      const browser = new EmbeddedBrowser();
      onTestFinished(() => {
        (
          browser as unknown as { clearIdleAutomationCloseTimer(): void }
        ).clearIdleAutomationCloseTimer();
      });
      const connected = deferred();
      const application = browser.runAutomation(
        "Preparing application",
        undefined,
        async (signal) => {
          await connected.promise;
          signal.throwIfAborted();
        },
      );
      await stop(browser);
      connected.resolve();
      await expect(application).rejects.toMatchObject({
        name: "AbortError",
        message,
      });
      if (_name === "browser close") {
        await browser.command({ type: "close" });
        expect(browser.isClosedByPerson()).toBe(true);
        browser.clearPersonPause();
        expect(browser.isClosedByPerson()).toBe(false);
      }
    },
  );

  test.each(["about:blank", "file:///private", "javascript:alert(1)"])(
    "opening outside ignores a non-web address (%s)",
    async (url) => {
      const { browser, pages } = makeBrowser();
      pages.get("failed")!.getURL = () => url;
      openExternal.mockClear();
      await browser.command({ type: "open_in_browser" });
      expect(openExternal).not.toHaveBeenCalled();
    },
  );

  test("verification retry reloads only the active tab via GET without reverting to Electron UA", async () => {
    const { browser, state, pages } = makeBrowser();
    state.parkedTabs.set("failed", null);
    await browser.command({ type: "retry_verification" });
    expect(pages.get("failed")!.setUserAgent).not.toHaveBeenCalled();
    expect(pages.get("failed")!.loadURL).toHaveBeenCalledExactlyOnceWith(
      "https://jobs.example/failed",
    );
    expect(pages.get("failed")!.reload).not.toHaveBeenCalled();
    expect(state.parkedTabs.has("failed")).toBe(true);
    for (const [id, page] of pages) {
      if (id === "failed") continue;
      expect(page.setUserAgent).not.toHaveBeenCalled();
      expect(page.loadURL).not.toHaveBeenCalled();
      expect(page.close).not.toHaveBeenCalled();
    }
  });

  test.each(["completed", "failed", "aborted"])(
    "a %s discovery operation closes finished tabs after releasing its claim",
    async (outcome) => {
      const { browser, state, pages } = makeBrowser();
      Object.assign(browser, {
        presentation: "peek",
        viewport: { visible: true },
      });
      state.parkedTabs.set("parked", null);
      state.heldTabs.set("held", []);
      state.personTabs.add("person");
      const otherController = new AbortController();
      state.operationClaims.set(otherController, {
        id: "other",
        owner: null,
        tabs: new Set(["working"]),
      });
      const controller = new AbortController();
      const run = browser.runAutomation(
        "Searching source",
        controller.signal,
        () => {
          const ownClaim = [...state.operationClaims.entries()].find(
            ([key]) => key !== otherController,
          )?.[1];
          expect(ownClaim).toBeDefined();
          for (const id of [
            "search",
            "failed",
            "parked",
            "held",
            "person",
            "working",
          ])
            ownClaim!.tabs.add(id);
          if (outcome === "aborted") controller.abort();
          if (outcome !== "completed") throw new Error("Source stopped");
          return Promise.resolve("done");
        },
        { cleanupOnFinish: true },
      );
      if (outcome === "completed") await expect(run).resolves.toBe("done");
      else await expect(run).rejects.toThrow();
      expect(pages.get("search")?.close).toHaveBeenCalledOnce();
      for (const id of [
        "failed",
        "parked",
        "held",
        "person",
        "working",
        "prepared",
      ])
        expect(pages.get(id)?.close).not.toHaveBeenCalled();
      expect(state.operationClaims.size).toBe(1);
    },
  );

  test("releasing a finished owner closes its own tabs, never one the person has", () => {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("sent_result", new Set(["failed", "held", "parked"]));
    state.ownedTabs.set("waiting_result", new Set(["prepared"]));
    state.heldTabs.set("held", ["sent_result"]);
    state.parkedTabs.set("parked", null);
    browser.releaseOwnedTabs("sent_result");
    expect(pages.get("failed")?.close).toHaveBeenCalledOnce();
    expect(pages.get("held")?.close).not.toHaveBeenCalled();
    expect(pages.get("parked")?.close).not.toHaveBeenCalled();
    expect(pages.get("prepared")?.close).not.toHaveBeenCalled();
    expect(state.ownedTabs.has("sent_result")).toBe(false);
  });

  test("completed applications close their handed-off tabs and leave other owners alone", () => {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("sent_result", new Set(["prepared", "held", "parked"]));
    state.ownedTabs.set("other_result", new Set(["person"]));
    state.personTabs.add("prepared");
    state.personTabs.add("person");
    state.heldTabs.set("held", ["sent_result"]);
    state.parkedTabs.set("parked", null);
    browser.releaseOwnedTabs("sent_result", { finished: true });
    for (const id of ["prepared", "held", "parked"])
      expect(pages.get(id)?.close).toHaveBeenCalledOnce();
    expect(pages.get("person")?.close).not.toHaveBeenCalled();
    expect(state.personTabs.has("prepared")).toBe(false);
    expect(state.ownedTabs.has("sent_result")).toBe(false);
  });

  test("an owner release waits until the operation using its tab ends", () => {
    const { browser, state, pages } = makeBrowser();
    const controller = new AbortController();
    state.ownedTabs.set("result", new Set(["working"]));
    state.operationClaims.set(controller, {
      id: "active",
      owner: null,
      tabs: new Set(["working"]),
    });
    browser.releaseOwnedTabs("result");
    expect(pages.get("working")?.close).not.toHaveBeenCalled();
    state.operationClaims.delete(controller);
    state.closeReleasedOwnedTabs();
    expect(pages.get("working")?.close).toHaveBeenCalledOnce();
  });

  test("a retry transfers ownership so releasing the old result cannot close the form", () => {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("previous_result", new Set(["prepared"]));
    browser.transferOwnedTabs("previous_result", "retry_result");
    browser.releaseOwnedTabs("previous_result");
    expect(pages.get("prepared")?.close).not.toHaveBeenCalled();
    browser.releaseOwnedTabs("retry_result");
    expect(pages.get("prepared")?.close).toHaveBeenCalledOnce();
  });

  test("a retry reclaims its held page without reclaiming unrelated tabs", async () => {
    const { browser, state } = makeBrowser();
    state.ownedTabs.set("result", new Set(["held"]));
    state.heldTabs.set("held", ["result"]);
    state.heldTabs.set("prepared", ["other_result"]);
    state.personTabs.add("held");
    vi.spyOn(browser, "getOpenBrowser").mockResolvedValue(null);
    await browser.reclaimOwnedTabs("result");
    expect(state.heldTabs.has("held")).toBe(false);
    expect(state.personTabs.has("held")).toBe(false);
    expect(state.heldTabs.has("prepared")).toBe(true);
  });

  test("a failed transfer restores the exact person's page and leaves unrelated tabs alone", async () => {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("old", new Set(["held"]));
    state.heldTabs.set("held", ["old"]);
    state.parkedTabs.set("held", null);
    state.personTabs.add("held");
    state.personInputTabs.add("held");
    state.personInputAt.set("held", 123);
    state.heldTabs.set("prepared", ["unrelated"]);
    vi.spyOn(browser, "getOpenBrowser").mockResolvedValue(null);
    const restore = await browser.reclaimOwnedTabs("old");
    expect(state.personInputTabs.has("held")).toBe(true);
    restore();
    restore();
    expect(state.heldTabs.get("held")).toEqual(["old"]);
    expect(state.parkedTabs.has("held")).toBe(true);
    expect(state.personTabs.has("held")).toBe(true);
    expect(state.personInputTabs.has("held")).toBe(true);
    expect(state.personInputAt.get("held")).toBe(123);
    expect(state.heldTabs.get("prepared")).toEqual(["unrelated"]);
    expect(
      pages.get("held")!.mainFrame.framesInSubtree[0]!.executeJavaScript,
    ).toHaveBeenCalledTimes(2);
    for (const page of pages.values())
      expect(page.close).not.toHaveBeenCalled();
  });

  test("rollback cannot reclaim a tab whose ownership already moved to a new attempt", async () => {
    const { browser, state } = makeBrowser();
    state.ownedTabs.set("old", new Set(["held"]));
    state.personTabs.add("held");
    vi.spyOn(browser, "getOpenBrowser").mockResolvedValue(null);
    const restore = await browser.reclaimOwnedTabs("old");
    browser.transferOwnedTabs("old", "next");
    restore();
    expect(state.personTabs.has("held")).toBe(false);
    expect(state.ownedTabs.get("next")).toEqual(new Set(["held"]));
  });

  test("a failed native reclaim keeps the prior person handoff", async () => {
    const { browser, state } = makeBrowser();
    state.ownedTabs.set("old", new Set(["held"]));
    state.heldTabs.set("held", ["old"]);
    state.personTabs.add("held");
    vi.spyOn(browser, "getOpenBrowser").mockRejectedValue(
      new Error("Bridge unavailable"),
    );
    await expect(browser.reclaimOwnedTabs("old")).rejects.toThrow(
      "Bridge unavailable",
    );
    expect(state.heldTabs.get("held")).toEqual(["old"]);
    expect(state.personTabs.has("held")).toBe(true);
  });

  test("keeps application and source handbacks on their tabs through typing and tab switches", async () => {
    const { browser, state } = makeBrowser();
    state.ownedTabs.set("application_4_attempt_1", new Set(["prepared"]));
    const attention = {
      kind: "challenge",
      title: "Engineer",
      detail: "Complete this step",
      handoff: { id: 7, source: false },
    } as const;
    browser.setApplicationHandoff("prepared", attention);
    browser.parkTab("parked", {
      ...attention,
      handoff: { id: 8, source: true },
    });
    await browser.command({ type: "select_tab", tabId: "prepared" });
    state.handleUserInput("prepared", "key");
    expect(browser.getState().attention).toEqual(attention);
    await browser.command({ type: "select_tab", tabId: "parked" });
    state.handleUserInput("parked", "key");
    expect(browser.getState().tabs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "parked", handoffTaskId: 8 }),
        expect.objectContaining({ id: "prepared", handoffTaskId: 7 }),
      ]),
    );
    expect(browser.getState().attention?.handoff).toEqual({
      id: 8,
      source: true,
    });
    await browser.command({ type: "select_tab", tabId: "person" });
    expect(browser.getState().attention).toBeNull();
    await browser.command({ type: "select_tab", tabId: "prepared" });
    expect(browser.getState().attention).toEqual(attention);
    state.heldTabs.set("held", ["another-application"]);
    await browser.command({ type: "resume", preserveHeldTabs: true });
    expect(state.heldTabs.get("held")).toEqual(["another-application"]);
    expect(browser.getState().attention).toEqual(attention);
    browser.setApplicationHandoff("prepared", null);
    expect(
      browser.getState().tabs.find((tab) => tab.id === "prepared")
        ?.handoffTaskId,
    ).toBeUndefined();
    expect(browser.getState().attention).toBeNull();
  });

  test("sign-in attention follows its tab instead of the active public listing", async () => {
    const { browser } = makeBrowser();
    const attention = {
      kind: "sign_in",
      title: `Sign in to continue: ${"Example Jobs ".repeat(16).trim()}`,
      detail: "Additional sign-in guidance for the person. ".repeat(20).trim(),
    } as const;
    browser.requestAttention(attention, "failed");
    expect(browser.getState().attention).toEqual(attention);
    await browser.command({ type: "select_tab", tabId: "person" });
    expect(browser.getState().attention).toBeNull();
    await browser.command({ type: "select_tab", tabId: "failed" });
    expect(browser.getState().attention).toEqual(attention);
  });

  test("cleanup closes only finished tabs and preserves unsent forms and occupied tabs", async () => {
    const { browser, state, pages } = makeBrowser();
    state.parkedTabs.set("parked", null);
    state.heldTabs.set("held", []);
    state.personTabs.add("person");
    state.operationClaims.set(new AbortController(), {
      id: "active",
      owner: null,
      tabs: new Set(["working"]),
    });
    browser.markFinishedTabs([
      "failed",
      "search",
      "parked",
      "held",
      "person",
      "working",
    ]);
    await browser.command({ type: "close_finished_tabs" });
    expect(pages.get("failed")?.close).toHaveBeenCalledOnce();
    expect(pages.get("search")?.close).toHaveBeenCalledOnce();
    for (const id of ["prepared", "parked", "held", "person", "working"])
      expect(pages.get(id)?.close).not.toHaveBeenCalled();
  });
});

test("waiting forms release working capacity but a resumed form counts again", () => {
  const { browser, state } = makeBrowser();
  state.ownedTabs.set("prepared_result", new Set(["prepared"]));
  state.parkedTabs.set("parked", null);
  expect(browser.openTabCount()).toBe(7);
  expect(browser.workingTabCount()).toBe(5);
  state.operationClaims.set(new AbortController(), {
    id: "resuming",
    owner: null,
    tabs: new Set(["prepared"]),
  });
  expect(browser.workingTabCount()).toBe(6);
});

test("opening a new reading tab leaves the active application's operation running", async () => {
  const { browser, state } = makeBrowser();
  const controller = new AbortController();
  state.activeTabId = "working";
  state.operations.set(controller, "Preparing application");
  state.operationClaims.set(controller, {
    id: "application",
    owner: null,
    tabs: new Set(["working"]),
  });
  const open = vi
    .spyOn(
      browser as unknown as { openPersonTab(url: string): void },
      "openPersonTab",
    )
    .mockImplementation(() => undefined);
  await browser.command({ type: "new_tab" });
  expect(open).toHaveBeenCalledWith("about:blank");
  expect(controller.signal.aborted).toBe(false);
  expect(state.heldTabs.has("working")).toBe(false);
});

test("ten working tabs plus waiting forms leave room; sixteen working tabs use the measured concurrency ceiling", () => {
  const { browser, state } = makeBrowser();
  state.pageMap.clear();
  for (let i = 0; i < 26; i++) {
    const id = `tab_${i}`;
    state.pageMap.set(id, { id, contents: makeContents(id) });
    if (i < 10) state.ownedTabs.set(`waiting_${i}`, new Set([id]));
  }
  expect(browser.workingTabCount()).toBe(16);
  expect(
    (browser as unknown as { hasTabCapacity(): boolean }).hasTabCapacity(),
  ).toBe(false);
  for (let i = 20; i < 26; i++) state.pageMap.delete(`tab_${i}`);
  expect(browser.workingTabCount()).toBe(10);
  expect(
    (browser as unknown as { hasTabCapacity(): boolean }).hasTabCapacity(),
  ).toBe(true);
});

test.each(["pointer", "key"] as const)(
  "a person's own %s input unlocks an idle waiting form and its receipt read",
  async (kind) => {
    const { browser, state, pages } = makeBrowser();
    const native = browser as unknown as {
      handleUserInput(
        id: string,
        kind: "pointer" | "key",
        key?: { code: string; key: string },
      ): void;
      isPointerOverPage(): boolean;
    };
    vi.spyOn(native, "isPointerOverPage").mockReturnValue(true);
    state.ownedTabs.set("waiting_result", new Set(["prepared"]));
    native.handleUserInput("prepared", kind, { code: "Enter", key: "Enter" });
    expect(
      pages.get("prepared")?.mainFrame.framesInSubtree[0]?.executeJavaScript,
    ).toHaveBeenCalledWith(
      expect.stringContaining("finalActionAllowed = true"),
    );
    expect(
      await browser.readApplicationPageWithPerson("waiting_result"),
    ).toMatchObject({ bodyText: "Application received" });
    expect(
      await browser.readApplicationPageWithPerson("other_result"),
    ).toBeNull();
  },
);

test.each(["pointer", "key"] as const)(
  "automation %s input cannot unlock the person's send guard",
  async (kind) => {
    const { browser, state, pages } = makeBrowser();
    const native = browser as unknown as {
      handleUserInput(
        id: string,
        kind: "pointer" | "key",
        key?: { code: string; key: string },
      ): void;
      agentPresses: {
        notePress(id: string): void;
        noteKey(id: string, key: { code: string; key: string }): void;
      };
    };
    state.ownedTabs.set("waiting_result", new Set(["prepared"]));
    if (kind === "pointer") native.agentPresses.notePress("prepared");
    else
      native.agentPresses.noteKey("prepared", { code: "Enter", key: "Enter" });
    native.handleUserInput("prepared", kind, { code: "Enter", key: "Enter" });
    expect(
      pages.get("prepared")?.mainFrame.framesInSubtree[0]?.executeJavaScript,
    ).not.toHaveBeenCalled();
    expect(
      await browser.readApplicationPageWithPerson("waiting_result"),
    ).toBeNull();
  },
);

test("rendered listing reads release their popup on success and failure", async () => {
  const { browser, state } = makeBrowser();
  const popups = Array.from({ length: 12 }, (_, i) =>
    makeContents(`popup-${i}`),
  );
  let index = 0;
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      readRenderedPage(url) {
        // The reader closes its own page in finally. A native popup is
        // still in that operation's claim when the reader returns.
        const contents = popups[index++]!;
        const id = contents.getTitle();
        state.pageMap.set(id, { id, contents });
        const claim = [...state.operationClaims.values()][0]!;
        claim.tabs.add(id);
        if (index % 2 === 0)
          return Promise.reject(new Error("Read interrupted"));
        return Promise.resolve({ html: "listing", finalUrl: url });
      },
    },
    browser,
  );
  for (const [i] of popups.entries()) {
    const read = wrapped.readRenderedPage!("http://localhost/listing");
    if (i % 2 === 0) await read;
    else await expect(read).rejects.toThrow("Read interrupted");
  }
  expect(popups.filter((popup) => !popup.isDestroyed()).length).toBe(0);
});

test.each(["switch", "minimize"])(
  "finished listing cleanup after %s preserves the other task and the person's edits",
  async (action) => {
    const { browser, state, pages } = makeBrowser();
    Object.assign(browser, {
      presentation: "peek",
      viewport: { visible: true },
    });
    state.parkedTabs.set("parked", null);
    state.personInputTabs.add("search");
    state.ownedTabs.set("draft", new Set(["prepared"]));
    browser.markPreparedForm("draft");
    browser.markFinishedTabs(["failed", "parked", "search"]);
    expect(pages.get("failed")!.close).not.toHaveBeenCalled();
    await browser.command(
      action === "switch"
        ? { type: "select_tab", tabId: "prepared" }
        : { type: "minimize" },
    );
    expect(pages.get("failed")!.close).toHaveBeenCalledOnce();
    for (const id of ["parked", "prepared", "search"])
      expect(pages.get(id)!.close).not.toHaveBeenCalled();
  },
);

function parkedSignInResult(url: string) {
  return Promise.resolve(
    DiscoveryRunResultSchema.parse({
      source: "target_site",
      startedAt: "2026-09-12T10:00:00.000Z",
      completedAt: "2026-09-12T10:00:01.000Z",
      querySummary: "Synthetic search",
      warning: "Finish sign-in.",
      inventoryCompleteness: "partial",
      jobs: [],
      agentMetadata: {
        accessBlockerReason: "auth_required",
        parkedTab: { tabId: null, url, title: null },
      },
    }),
  );
}

function sourceSignIn() {
  const store = openJobStore(":memory:");
  onTestFinished(() => store.close());
  const applications = createApplicationStore(store);
  const access = createSourceAccessStore(store);
  const url = "https://jobs.example/prepared";
  const siteId = createJobSitesStore(store).add({ text: url }).firstAddedId!;
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("application_4_attempt_1", new Set(["prepared"]));
  browser.setApplicationHandoff("prepared", {
    kind: "sign_in",
    title: "Draft",
    detail: "Continue the application.",
    handoff: { id: 77, applicationId: 4, source: false },
  });
  const handoffs = createSourceHandoffs({
    browser,
    task: (id) => applications.needsYou.details(id)?.task ?? null,
  });
  store.onChange(handoffs.reconcile);
  const discover = async (
    tabId: string,
    controller: AbortController,
    onClaim?: () => void,
  ) => {
    const runtime = handoffs.forSearch(
      withEmbeddedBrowserActivity(
        {
          ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
          runAgentDiscovery: () => {
            const claim = [...state.operationClaims.values()][0]!;
            claim.tabs.add(tabId);
            const opener = state.pageMap.get(tabId)?.openerId;
            if (opener) claim.tabs.add(opener);
            onClaim?.();
            return parkedSignInResult(pages.get(tabId)!.getURL());
          },
        },
        browser,
      ),
    );
    await runtime.runAgentDiscovery!("target_site", {
      dedicatedPage: true,
      siteLabel: "Synthetic",
      signal: controller.signal,
      searchRequest: { sourceIds: [String(siteId)] },
    } as AgentDiscoveryOptions);
  };
  const bind = (controller: AbortController) => {
    const id = access.request(siteId, "Please sign in.")!;
    handoffs.onSourceAccessRequested(siteId, id, controller.signal, url);
    controller.abort();
    return id;
  };
  const retry = vi.fn<(id: number) => Promise<void>>().mockResolvedValue(undefined);
  const run = createNeedsYouCommandRunner(() => applications, {
    open: (id) => {
      const task = applications.needsYou.details(id)?.task;
      return Promise.resolve(task ? handoffs.open(task) : false);
    },
    check: vi.fn(),
    retry,
  });
  return {
    browser,
    state,
    pages,
    discover,
    bind,
    run,
    access,
    siteId,
    retry,
    handoffs,
    url,
    store,
  };
}

test("a dedicated sign-in retry identifies only the checking tab and settles on the original page", async () => {
  const { browser, discover, bind, siteId, handoffs, url } = sourceSignIn();
  const search = new AbortController();
  await discover("search", search);
  const id = bind(search);
  await browser.command({ type: "select_tab", tabId: "search" });
  const retry = new AbortController();
  expect(handoffs.onSourceCheck(siteId + 1, url, retry.signal)).toBeUndefined();
  expect(handoffs.onSourceCheck(siteId, url + "/elsewhere", retry.signal)).toBeUndefined();
  const finish = handoffs.onSourceCheck(siteId, url, retry.signal);
  expect(browser.getState().attention?.handoff?.checkingSourceId).toBe(siteId);
  await discover("working", retry, () => {
    const tabs = browser.getState().tabs;
    expect(tabs.filter((t) => t.checkingSite)).toMatchObject([
      { id: "working", checkingSite: "Synthetic" },
    ]);
  });
  finish!("sign_in");
  expect(bind(retry)).toBe(id);
  expect(browser.getState().attention?.detail).toMatch(/still needs|still asking/i);
  expect(browser.getState().attention?.handoff?.checkingSourceId).toBeUndefined();
  expect(browser.sourceHandoffTab(id)).toBe("search");
});

test("a completed sign-in reports access after the task and the browser handoff disappear", async () => {
  const { browser, discover, bind, siteId, handoffs, url, access } = sourceSignIn();
  const search = new AbortController();
  await discover("search", search);
  const id = bind(search);
  const retry = new AbortController();
  const finish = handoffs.onSourceCheck(siteId, url, retry.signal);
  expect(access.complete(siteId)).toBe(true);
  expect(browser.sourceHandoffTab(id)).toBeNull();
  expect(browser.getState().sourceAccessNotice).toBeNull();
  finish!("resolved");
  const notice = browser.getState().sourceAccessNotice;
  expect(notice?.site).toBeTruthy();
  retry.abort();
  expect(browser.getState().sourceAccessNotice).toEqual(notice);
});

test("an interrupted retry ends the indicator without clearing an overlapping newer check", async () => {
  const { browser, discover, bind, siteId, handoffs, url } = sourceSignIn();
  const search = new AbortController();
  await discover("search", search);
  const id = bind(search);
  await browser.command({ type: "select_tab", tabId: "search" });
  const older = new AbortController();
  const later = new AbortController();
  handoffs.onSourceCheck(siteId, url, older.signal);
  handoffs.onSourceCheck(siteId, url, later.signal);
  older.abort();
  expect(browser.getState().attention?.handoff?.checkingSourceId).toBe(siteId);
  later.abort();
  expect(browser.getState().sourceAccessNotice).toBeNull();
  expect(browser.getState().attention?.detail).toMatch(/stopped/i);
  expect(browser.getState().attention?.handoff?.checkingSourceId).toBeUndefined();
  expect(browser.sourceHandoffTab(id)).toBe("search");
});

test("open_need and a still-blocked retry keep the original redirected Search page and its task", async () => {
  const { browser, state, pages, discover, bind, run, access, siteId, retry } =
    sourceSignIn();
  const search = new AbortController();
  await discover("search", search);
  const id = bind(search);
  const original = pages.get("search")!;
  original.getURL = () => "https://identity.example/continue";
  state.handleUserInput("search", "key");
  await browser.command({ type: "select_tab", tabId: "prepared" });
  expect(await run("open_need", { id })).toBe(true);
  expect(browser.getState()).toMatchObject({
    activeTabId: "search",
    attention: { handoff: { id, source: true } },
  });
  expect(await run("retry_need", { id })).toBe(true);
  expect(retry).toHaveBeenCalledExactlyOnceWith(siteId);
  const recheck = new AbortController();
  await discover("working", recheck);
  expect(bind(recheck)).toBe(id);
  expect(pages.get("working")!.close).toHaveBeenCalledOnce();
  expect(await run("open_need", { id })).toBe(true);
  expect(original.close).not.toHaveBeenCalled();
  expect(original.loadURL).not.toHaveBeenCalled();
  expect(original.reload).not.toHaveBeenCalled();
  expect(access.complete(siteId)).toBe(true);
  expect(original.close).toHaveBeenCalledOnce();
  expect(await run("open_need", { id })).toBe(false);
  expect(browser.getState().tabs).toContainEqual(
    expect.objectContaining({ id: "prepared", handoffTaskId: 77 }),
  );
  expect(pages.get("prepared")!.close).not.toHaveBeenCalled();
});

test("Stop releases only the unbound page, and a resolved unopened sign-in leaves no tab", async () => {
  const { pages, discover, bind, access, siteId } = sourceSignIn();
  const stopped = new AbortController();
  const next = new AbortController();
  await discover("search", stopped);
  await discover("working", next);
  bind(next);
  stopped.abort();
  expect(pages.get("search")!.close).toHaveBeenCalledOnce();
  expect(pages.get("working")!.close).not.toHaveBeenCalled();
  access.complete(siteId);
  expect(pages.get("working")!.close).toHaveBeenCalledOnce();
});

test("a sign-in popup returns its task to the discovery opener before idle cleanup", async () => {
  const { browser, state, pages, discover, bind, run, access, siteId } =
    sourceSignIn();
  state.pageMap.get("parked")!.openerId = "search";
  const search = new AbortController();
  await discover("parked", search);
  const id = bind(search);
  state.removePage("parked");
  state.parkedTabs.delete("parked");
  await browser.command({ type: "minimize" });
  expect(await run("open_need", { id })).toBe(true);
  expect(browser.getState().activeTabId).toBe("search");
  access.complete(siteId);
  expect(pages.get("search")!.close).toHaveBeenCalledOnce();
});

test("changing the source address retires the sign-in popup and its used opener, preserving the draft", async () => {
  const { browser, state, pages, discover, bind, run, siteId, store } =
    sourceSignIn();
  state.pageMap.get("parked")!.openerId = "search";
  const search = new AbortController();
  await discover("parked", search);
  const id = bind(search);
  state.handleUserInput("search", "key");
  createJobSitesStore(store).update({
    id: siteId,
    url: "https://jobs.example/new",
  });
  expect(browser.sourceHandoffTab(id)).toBeNull();
  expect(await run("open_need", { id })).toBe(false);
  expect(pages.get("parked")!.close).toHaveBeenCalledOnce();
  expect(pages.get("search")!.close).toHaveBeenCalledOnce();
  expect(pages.get("prepared")!.close).not.toHaveBeenCalled();
});

test("a missing discovery claim never parks an application draft at the same address", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("application_4_attempt_1", new Set(["prepared"]));
  state.activeTabId = "prepared";
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      runAgentDiscovery: () =>
        parkedSignInResult(pages.get("prepared")!.getURL()),
    },
    browser,
  );
  const result = await wrapped.runAgentDiscovery!("target_site", {
    dedicatedPage: true,
  } as AgentDiscoveryOptions);
  expect(result.agentMetadata?.parkedTab?.tabId).toBeNull();
  expect(browser.isTabParked("prepared")).toBe(false);
  expect(browser.getApplicationTabIds("application_4_attempt_1")).toEqual([
    "prepared",
  ]);
  expect(pages.get("prepared")!.close).not.toHaveBeenCalled();
});

test("a redirected resume posting check keeps the popup and its opener until release", async () => {
  const { browser, state, pages } = makeBrowser();
  const releasePage = vi.fn();
  Object.assign(browser, {
    bridge: { releasePage, syncFocusEmulation: () => Promise.resolve() },
  });
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      runAgentDiscovery() {
        const claim = [...state.operationClaims.values()][0]!;
        // Another run still has the pre-redirect URL selected.
        claim.tabs.add("search");
        claim.tabs.add("prepared");
        claim.tabs.add("parked");
        state.pageMap.get("parked")!.openerId = "search";
        state.pageMap.get("prepared")!.openerId = "search";
        return Promise.resolve(
          DiscoveryRunResultSchema.parse({
            source: "target_site",
            startedAt: "2026-09-12T10:00:00.000Z",
            completedAt: "2026-09-12T10:00:01.000Z",
            querySummary: "Posting check",
            warning: "Finish sign-in.",
            inventoryCompleteness: "partial",
            jobs: [],
            agentMetadata: {
              accessBlockerReason: "auth_required",
              parkedTab: {
                tabId: null,
                url: pages.get("failed")!.getURL(),
                title: null,
              },
            },
          }),
        );
      },
    },
    browser,
  );
  const result = await wrapped.runAgentDiscovery!("target_site", {
    dedicatedPage: true,
    requestedListing: { verifyEligibility: true },
  } as unknown as AgentDiscoveryOptions);
  expect(result.agentMetadata?.parkedTab?.tabId).toBe("parked");
  expect(pages.get("failed")!.close).not.toHaveBeenCalled();
  expect(pages.get("prepared")!.close).toHaveBeenCalledOnce();
  expect(releasePage).toHaveBeenCalledWith("search");
  expect(pages.get("search")!.close).not.toHaveBeenCalled();
  expect(browser.showTab("search")).toBe(true);
  browser.closeParkedTab("parked");
  expect(pages.get("parked")!.close).toHaveBeenCalledOnce();
  // Simulate Electron's asynchronous destroyed notification.
  state.removePage("parked");
  state.parkedTabs.delete("parked");
  await browser.command({ type: "minimize" });
  expect(pages.get("search")!.close).toHaveBeenCalledOnce();
});

test("a solved check transferred into Apply survives a late parked-tab release", async () => {
  const { browser, state, pages } = makeBrowser();
  browser.parkTab("parked", {
    kind: "sign_in",
    title: "Sign in",
    detail: "Finish sign-in",
    handoff: { id: 9, source: false, applicationId: 1 },
  });
  vi.spyOn(browser, "getOpenBrowser").mockResolvedValue(null);
  const key = "application_1_attempt_2";
  browser.markFinishedTabs(["parked"]);
  expect(await browser.claimApplicationHandoff("parked", 9, key)).toBe(true);
  browser.closeParkedTab("parked");
  await browser.command({ type: "close_finished_tabs" });
  expect(browser.getApplicationTabIds(key)).toEqual(["parked"]);
  expect(pages.get("parked")!.reload).not.toHaveBeenCalled();
  expect(state.parkedTabs.has("parked")).toBe(false);
});

test.each(["idle", "minimize"])(
  "a hidden waiting draft survives %s session release",
  async (action) => {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("draft", new Set(["prepared"]));
    browser.markPreparedForm("draft");
    if (action === "minimize")
      Object.assign(browser, {
        presentation: "peek",
        viewport: { visible: true },
      });
    await browser.releaseAutomationSession();
    if (action === "minimize") await browser.command({ type: "minimize" });
    expect(browser.focusRetainedApplicationPage("draft")).toBe(true);
    expect(pages.get("prepared")!.close).not.toHaveBeenCalled();
    expect(pages.get("prepared")!.loadURL).not.toHaveBeenCalled();
  },
);

test("a draft with a popup stays usable during cleanup and Open", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("draft", new Set(["prepared", "search"]));
  state.pageMap.get("search")!.openerId = "prepared";
  browser.markPreparedForm("draft");
  const reclaim = vi.fn(() => Promise.resolve(true));
  browser.setPreparedFormReclaimer(reclaim);
  const memory = browser.getWaitingFormMemory();
  vi.spyOn(browser, "getWaitingFormMemory").mockReturnValue({
    ...memory,
    totalBytes: memory.budgetBytes + 1,
    overBudget: true,
  });
  await browser.reduceWaitingFormMemory();
  expect(reclaim).not.toHaveBeenCalled();
  const focus = vi.fn(() => Promise.resolve(false));
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      focusApplicationPageBinding: focus,
    },
    browser,
  );
  expect(
    await wrapped.focusApplicationPageBinding!("target_site", "draft"),
  ).toBe(true);
  expect(focus).not.toHaveBeenCalled();
  expect(browser.getApplicationTabIds("draft")).toEqual(["prepared", "search"]);
  for (const id of ["search", "prepared"])
    expect(pages.get(id)!.close).not.toHaveBeenCalled();
});

test("count pressure retries a deferred reclaim after the work becomes durable", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const tabs = ["prepared", "search", "working", "parked"];
    let durable = false;
    const reclaim = vi.fn((key: string, canDiscard: () => boolean) => {
      if (!durable || !canDiscard()) return Promise.resolve(false);
      browser.releaseOwnedTabs(key);
      return Promise.resolve(true);
    });
    browser.setPreparedFormReclaimer(reclaim);
    for (const id of tabs) {
      state.ownedTabs.set(id, new Set([id]));
      browser.markPreparedForm(id);
      vi.advanceTimersByTime(1);
    }
    await browser.reduceWaitingFormMemory();
    expect(reclaim).toHaveBeenCalledOnce();
    durable = true;
    vi.advanceTimersByTime(10_001);
    await browser.reduceWaitingFormMemory();
    expect(state.ownedTabs.size).toBe(3);
    expect(reclaim.mock.calls.map(([owner]) => owner)).toEqual([
      "prepared",
      "prepared",
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("idle search capacity and cleanup skip native metrics without waiting forms", async () => {
  const { browser } = makeBrowser();
  const metrics = vi.spyOn(app, "getAppMetrics");
  metrics.mockClear();
  for (let i = 0; i < 10; i++) {
    expect(browser.hasAutomationTabCapacity()).toBe(true);
    await browser.reduceWaitingFormMemory();
  }
  expect(metrics).not.toHaveBeenCalled();
});

test("a finished search's leftover tabs close at once, except the one on screen and occupied tabs", () => {
  const { browser, state, pages } = makeBrowser();
  Object.assign(browser, { presentation: "peek", viewport: { visible: true } });
  state.parkedTabs.set("parked", null);
  state.heldTabs.set("held", []);
  state.personTabs.add("person");
  browser.markFinishedTabs(["failed", "search", "parked", "held", "person"]);
  expect(pages.get("search")?.close).toHaveBeenCalledOnce();
  // "failed" is displayed; watching it keeps it until the panel is hidden.
  for (const id of ["failed", "parked", "held", "person"])
    expect(pages.get(id)?.close).not.toHaveBeenCalled();
});

test("close finished tabs explains when there is nothing eligible", async () => {
  const { browser } = makeBrowser();
  await browser.command({ type: "close_finished_tabs" });
  expect(browser.getState().attention?.title).toBe("No finished tabs to close");
  expect(browser.getState().attention?.detail).toContain("Close a tab");
});

test("handing a native-owned form back closes its person guard before automation can use it", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("result", new Set(["prepared"]));
  const native = browser as unknown as {
    handleUserInput(
      id: string,
      kind: "key",
      key: { code: string; key: string },
    ): void;
  };
  native.handleUserInput("prepared", "key", { code: "Enter", key: "Enter" });
  vi.spyOn(browser, "getOpenBrowser").mockResolvedValue(null);
  await browser.reclaimOwnedTabs("result");
  expect(
    pages.get("prepared")?.mainFrame.framesInSubtree[0]?.executeJavaScript,
  ).toHaveBeenLastCalledWith(
    expect.stringContaining("finalActionAllowed = false"),
  );
  browser.completeOwnedTabReclaim("result");
  expect(await browser.readApplicationPageWithPerson("result")).toBeNull();
});

test("prepared tabs identify the job even when the site gives them identical titles", () => {
  const { browser, pages } = makeBrowser();
  browser.setApplicationTabLabel(
    "prepared",
    "Senior Learning Coordinator",
    "Clientnest Cobalt",
  );
  expect(
    browser.getState().tabs.find((tab) => tab.id === "prepared")?.title,
  ).toBe("Clientnest Cobalt · Senior Learning Coordinator");
  pages.get("prepared")!.getURL = () => "https://example.test/another-page";
  expect(
    browser.getState().tabs.find((tab) => tab.id === "prepared")?.title,
  ).toBe("prepared");
});

test.each(["record", "top_bar", "tab_picker"] as const)(
  "showing a prepared form through %s leaves it bound to its application until the person acts",
  async (entry) => {
    // Handing the page over on sight released it from its application, which
    // recorded the prepared form as closed ("Could not apply") and lost the
    // person's own send. The page is handed over on their first input instead.
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("ready_result", new Set(["prepared"]));
    state.activeTabId = "prepared";
    if (entry === "record") browser.showTab("prepared");
    else if (entry === "top_bar") await browser.command({ type: "open" });
    else {
      await browser.command({ type: "open" });
      await browser.command({ type: "select_tab", tabId: "prepared" });
    }
    expect(state.heldTabs.has("prepared")).toBe(false);
    expect(state.ownedTabs.get("ready_result")?.has("prepared")).toBe(true);
    expect(
      pages.get("prepared")?.mainFrame.framesInSubtree[0]?.executeJavaScript,
    ).not.toHaveBeenCalledWith(
      expect.stringContaining("finalActionAllowed = true"),
    );
  },
);

test("opening the browser to watch a working application does not open its Send guard", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("ready_result", new Set(["prepared"]));
  state.activeTabId = "prepared";
  const controller = new AbortController();
  state.operations.set(controller, "Preparing application");
  state.operationClaims.set(controller, {
    id: "prepare",
    owner: null,
    tabs: new Set(["prepared"]),
  });
  await browser.command({ type: "open" });
  expect(
    pages.get("prepared")?.mainFrame.framesInSubtree[0]?.executeJavaScript,
  ).not.toHaveBeenCalled();
  expect(controller.signal.aborted).toBe(false);
});

test("a prepared tab is ready without Resume when another tab was handed over", async () => {
  const { browser, state } = makeBrowser();
  state.heldTabs.set("held", ["old_result"]);
  state.ownedTabs.set("ready_result", new Set(["prepared"]));
  state.activeTabId = "prepared";
  await browser.command({ type: "open" });
  expect(browser.getState()).toMatchObject({
    phase: "ready",
    automationPaused: false,
    activeTabId: "prepared",
  });
  await browser.command({ type: "select_tab", tabId: "held" });
  expect(browser.getState()).toMatchObject({
    phase: "paused",
    automationPaused: true,
    activeTabId: "held",
  });
  state.heldTabs.set("held", []); // The person finished a prepared page; no task is interrupted.
  expect(browser.getState()).toMatchObject({
    phase: "ready",
    automationPaused: false,
  });
});

test("a background application does not label the selected prepared tab as working", async () => {
  const { browser, state } = makeBrowser();
  state.activeTabId = "prepared";
  const controller = new AbortController();
  state.operations.set(controller, "Preparing another application");
  state.operationClaims.set(controller, {
    id: "another",
    owner: null,
    tabs: new Set(["working"]),
  });
  await browser.command({ type: "open" });
  expect(browser.getState()).toMatchObject({ phase: "ready", activity: null });
  await browser.command({ type: "select_tab", tabId: "working" });
  expect(browser.getState()).toMatchObject({
    phase: "working",
    activity: "Preparing another application",
  });
});

test("tabs lead with the company and add the place, then a reference, only to tell twins apart", () => {
  const { browser } = makeBrowser();
  browser.setApplicationTabLabel(
    "prepared",
    "Engineer",
    "Synthetic",
    "London",
    "abc123",
  );
  browser.setApplicationTabLabel(
    "failed",
    "Engineer",
    "Synthetic",
    "Manchester",
    "def456",
  );
  expect(
    browser.getState().tabs.find((tab) => tab.id === "prepared")?.title,
  ).toBe("Synthetic · Engineer · London");
  browser.setApplicationTabLabel(
    "failed",
    "Engineer",
    "Synthetic",
    "London",
    "def456",
  );
  expect(
    browser.getState().tabs.find((tab) => tab.id === "prepared")?.title,
  ).toBe("Synthetic · Engineer · London · abc123");
  expect(
    browser.getState().tabs.find((tab) => tab.id === "failed")?.title,
  ).toBe("Synthetic · Engineer · London · def456");
  browser.setApplicationTabLabel(
    "failed",
    "Engineer",
    "Synthetic",
    "London",
    "abc123",
  );
  const titles = browser
    .getState()
    .tabs.filter((tab) => ["prepared", "failed"].includes(tab.id))
    .map((tab) => tab.title);
  expect(new Set(titles).size).toBe(2);
});

test("the person's own send in their window is kept by the app, so the page moving on cannot erase it", async () => {
  // Askable: the person pressed Apply; the page posted and moved on to
  // "Finish your application", a new document without the page guard.
  const { browser, state } = makeBrowser();
  const native = browser as unknown as {
    personInputTabs: Set<string>;
    personInputAt: Map<string, number>;
    noteBoundSend(id: string): void;
  };
  state.ownedTabs.set("result", new Set(["prepared"]));
  native.personInputTabs.add("prepared");
  // Without the person's own input just before, it is not their press.
  native.personInputAt.set("prepared", Date.now() - 5_000);
  native.noteBoundSend("prepared");
  expect(
    (await browser.readApplicationPageWithPerson("result"))?.sendPressedAt,
  ).toBeUndefined();
  native.personInputAt.set("prepared", Date.now());
  const observed =
    vi.fn<Parameters<EmbeddedBrowser["onApplicationSendPressed"]>[0]>();
  const unsubscribe = browser.onApplicationSendPressed(observed);
  const before = Date.now();
  native.noteBoundSend("prepared");
  expect(observed.mock.calls[0]?.[0]).toMatchObject({
    resultId: "result",
    pageUrl: "https://jobs.example/prepared",
  });
  expect(typeof observed.mock.calls[0]?.[0].pressedAt).toBe("string");
  unsubscribe();
  const pressed = (await browser.readApplicationPageWithPerson("result"))
    ?.sendPressedAt;
  expect(pressed).toBeDefined();
  expect(Date.parse(pressed!)).toBeGreaterThanOrEqual(before);
});

test("a general-browser send prompt requires recent person input and never claims a send", () => {
  const { browser, state: browserState } = makeBrowser();
  browserState.ownedTabs.set("result", new Set(["prepared"]));
  browser.setApplicationTabLabel("prepared", "Engineer", "Synthetic", "London");
  const state = browser as unknown as {
    personInputAt: Map<string, number>;
    noteUnboundSend(id: string): void;
  };
  state.noteUnboundSend("person");
  expect(browser.getState().unboundSendNotice).toBeNull();
  state.personInputAt.set("person", Date.now());
  state.noteUnboundSend("person");
  expect(browser.getState().unboundSendNotice?.tabId).toBe("person");
  const previous = browser.getState().unboundSendNotice?.id;
  state.personInputAt.set("prepared", Date.now());
  state.noteUnboundSend("prepared");
  expect(browser.getState().unboundSendNotice?.id).toBe(previous);
  browserState.ownedTabs.set("search", new Set(["person"]));
  state.personInputAt.set("person", Date.now());
  state.noteUnboundSend("person");
  expect(browser.getState().unboundSendNotice?.id).not.toBe(previous);
});

test("a raw page timestamp cannot invent the person's final press", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("result", new Set(["prepared"]));
  const native = browser as unknown as { personInputTabs: Set<string> };
  native.personInputTabs.add("prepared");
  const spoofed = {
    title: "Application",
    bodyText: "Application",
    sendPressedAt: new Date().toISOString(),
    sendConfirmationBefore: [],
    sendOrigin: "https://jobs.example",
  };
  pages.get("prepared")!.executeJavaScript.mockResolvedValue(spoofed);
  const raw = await browser.readApplicationPageWithPerson("result");
  expect(raw?.sendPressedAt).toBeUndefined();
  expect(raw?.sendConfirmationBefore).toBeUndefined();
});

test.each(["Still processing", "Your application has been received"])(
  "the sending iframe supplies the receipt, never a parent acknowledgement: %s",
  async (bodyText) => {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("result", new Set(["prepared"]));
    const native = browser as unknown as {
      personInputTabs: Set<string>;
      personInputAt: Map<string, number>;
      noteBoundSend(
        id: string,
        context: {
          confirmationBefore: string[];
          frameTreeNodeId: number;
          origin: string;
        },
      ): void;
    };
    native.personInputTabs.add("prepared");
    native.personInputAt.set("prepared", Date.now());
    const contents = pages.get("prepared")!;
    const frame = contents.mainFrame.framesInSubtree[0]!;
    Object.assign(frame, {
      frameTreeNodeId: 22,
      url: "https://frame.example/receipt",
    });
    frame.executeJavaScript.mockResolvedValue({ title: "Receipt", bodyText });
    native.noteBoundSend("prepared", {
      confirmationBefore: [],
      frameTreeNodeId: 22,
      origin: "https://frame.example",
    });
    const raw = await browser.readApplicationPageWithPerson("result");
    expect(raw?.bodyText).toBe(bodyText);
    expect(raw?.url).toBe("https://frame.example/receipt");
    expect(raw?.sendOrigin).toBe("https://frame.example");
    expect(contents.executeJavaScript).not.toHaveBeenCalled();
  },
);

test("ending an application loan returns the person's own send control", async () => {
  const { browser, pages, state } = makeBrowser();
  state.personTabs.add("prepared");
  const execute =
    pages.get("prepared")!.mainFrame.framesInSubtree[0]!.executeJavaScript;
  await browser.lendTab("prepared");
  expect(execute).toHaveBeenLastCalledWith(
    expect.stringContaining("state.finalActionAllowed = false"),
  );
  browser.endLoan("prepared");
  expect(browser.isTabLent("prepared")).toBe(false);
  expect(execute).toHaveBeenLastCalledWith(
    expect.stringContaining("state.finalActionAllowed = true"),
  );
});

test("browser commands wake only their page without disabling window-wide throttling", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("result", new Set(["prepared"]));
  const controller = new AbortController();
  state.operations.set(controller, "search");
  state.operationClaims.set(controller, {
    id: "search",
    owner: null,
    tabs: new Set(["search"]),
  });
  const policy = browser as unknown as {
    isTabIdle(id: string): boolean;
    noteAutomationCommand(id: string, active: boolean): Promise<void>;
  };
  expect(policy.isTabIdle("prepared")).toBe(true);
  expect(policy.isTabIdle("search")).toBe(true);
  await policy.noteAutomationCommand("search", true);
  expect(policy.isTabIdle("search")).toBe(false);
  state.operationClaims.get(controller)!.tabs.add("prepared");
  await policy.noteAutomationCommand("prepared", true);
  expect(policy.isTabIdle("prepared")).toBe(false);
  for (const page of pages.values())
    expect(page.setBackgroundThrottling).not.toHaveBeenCalledWith(false);
});

test("waiting-form memory pressure triggers reclamation without blocking working slots", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("result", new Set(["prepared"]));
  const metrics = vi.spyOn(app, "getAppMetrics");
  metrics.mockReturnValue([
    { pid: 100, memory: { workingSetSize: 2200 * 1024 } },
  ] as ReturnType<typeof app.getAppMetrics>);
  expect(browser.hasAutomationTabCapacity()).toBe(true);
  const before = await browser.reduceWaitingFormMemory();
  expect(before.overBudget).toBe(true);
  expect(pages.get("prepared")!.debugger.sendCommand).toHaveBeenCalledWith(
    "HeapProfiler.collectGarbage",
  );
  expect(pages.get("prepared")!.close).not.toHaveBeenCalled();
  expect(pages.get("prepared")!.setBackgroundThrottling).not.toHaveBeenCalled();
  metrics.mockReturnValue([
    { pid: 100, memory: { workingSetSize: 50 * 1024 } },
  ] as ReturnType<typeof app.getAppMetrics>);
  expect(browser.hasAutomationTabCapacity()).toBe(true);
  expect(browser.getWaitingFormMemory().totalBytes).toBe(50 * 1024 * 1024);
  metrics.mockReturnValue([
    { pid: 100, memory: { workingSetSize: 0 } },
  ] as ReturnType<typeof app.getAppMetrics>);
});

test("search pages parked for the person do not use up the waiting-form budget", () => {
  const { browser, state } = makeBrowser();
  state.parkedTabs.set("parked", null);
  const metrics = vi.spyOn(app, "getAppMetrics");
  metrics.mockReturnValue([
    { pid: 100, memory: { workingSetSize: 1100 * 1024 } },
  ] as ReturnType<typeof app.getAppMetrics>);
  expect(browser.getWaitingFormMemory().totalBytes).toBe(0);
  expect(browser.hasAutomationTabCapacity()).toBe(true);
  metrics.mockReturnValue([
    { pid: 100, memory: { workingSetSize: 0 } },
  ] as ReturnType<typeof app.getAppMetrics>);
});

test("hidden work releases focus at command completion and preserves overlapping reads", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state, pages } = makeBrowser();
    const controller = new AbortController();
    state.operations.set(controller, "Search");
    state.operationClaims.set(controller, {
      id: "search",
      owner: null,
      tabs: new Set(["search"]),
    });
    const policy = browser as unknown as {
      noteAutomationCommand(
        id: string,
        active: boolean,
        emulateFocus?: boolean,
      ): Promise<void>;
      isTabIdle(id: string): boolean;
    };
    await policy.noteAutomationCommand("search", true);
    await policy.noteAutomationCommand("search", true, false);
    await policy.noteAutomationCommand("search", false);
    // Focus stays steady across rapid sequential steps and releases after the short burst tail.
    await vi.advanceTimersByTimeAsync(150);
    expect(pages.get("search")?.debugger.sendCommand).toHaveBeenLastCalledWith(
      "Emulation.setFocusEmulationEnabled",
      { enabled: false },
    );
    expect(policy.isTabIdle("search")).toBe(false);
    await policy.noteAutomationCommand("search", false, false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(policy.isTabIdle("search")).toBe(true);
    expect(pages.get("search")?.close).not.toHaveBeenCalled();
    await policy.noteAutomationCommand("search", true);
    expect(pages.get("search")?.debugger.sendCommand).toHaveBeenLastCalledWith(
      "Emulation.setFocusEmulationEnabled",
      { enabled: true },
    );
    expect(
      pages.get("search")?.setBackgroundThrottling,
    ).not.toHaveBeenCalledWith(false);
  } finally {
    vi.useRealTimers();
  }
});

test("a selected finished tab closes while the browser panel is hidden", () => {
  const { browser, pages } = makeBrowser();
  browser.markFinishedTabs(["failed"]);
  expect(pages.get("failed")?.close).toHaveBeenCalledOnce();
});

test("unfocused scripts still allow autosaves to settle; native probes do not cancel the window", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("result", new Set(["prepared"]));
    const policy = browser as unknown as {
      noteAutomationCommand(
        id: string,
        active: boolean,
        focus: boolean,
        settle?: boolean,
      ): Promise<void>;
    };
    await policy.noteAutomationCommand("prepared", true, false, true);
    await policy.noteAutomationCommand("prepared", false, false, true);
    await vi.advanceTimersByTimeAsync(8_000);
    await policy.noteAutomationCommand("prepared", true, false);
    await policy.noteAutomationCommand("prepared", false, false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(
      pages.get("prepared")?.debugger.sendCommand,
    ).not.toHaveBeenCalledWith("Page.setWebLifecycleState", {
      state: "frozen",
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pages.get("prepared")?.debugger.sendCommand).toHaveBeenCalledWith(
      "Page.setWebLifecycleState",
      { state: "frozen" },
    );
  } finally {
    vi.useRealTimers();
  }
});

test("different places distinguish prepared tabs for the same company and role", () => {
  const { browser } = makeBrowser();
  browser.setApplicationTabLabel(
    "prepared",
    "Senior Accountant",
    "Synthetic Workshop",
    "London",
  );
  browser.setApplicationTabLabel(
    "failed",
    "Senior Accountant",
    "Synthetic Workshop",
    "Denver",
  );
  expect(
    browser.getState().tabs.find((tab) => tab.id === "prepared")?.title,
  ).toBe("Synthetic Workshop · Senior Accountant · London");
  expect(
    browser.getState().tabs.find((tab) => tab.id === "failed")?.title,
  ).toBe("Synthetic Workshop · Senior Accountant · Denver");
});

test("tabs without a place stay plain and add the short reference only when they match", () => {
  const { browser } = makeBrowser();
  browser.setApplicationTabLabel(
    "prepared",
    "Engineer",
    "Synthetic",
    "",
    "abc123",
  );
  expect(
    browser.getState().tabs.find((tab) => tab.id === "prepared")?.title,
  ).toBe("Synthetic · Engineer");
  browser.setApplicationTabLabel(
    "failed",
    "Engineer",
    "Synthetic",
    "",
    "def456",
  );
  expect(
    browser.getState().tabs.find((tab) => tab.id === "prepared")?.title,
  ).toBe("Synthetic · Engineer · abc123");
  expect(
    browser.getState().tabs.find((tab) => tab.id === "failed")?.title,
  ).toBe("Synthetic · Engineer · def456");
});

test("pressure reclaims the oldest eligible form and preserves a person's page", async () => {
  const { browser, state } = makeBrowser();
  state.ownedTabs.set("person-first", new Set(["person"]));
  state.ownedTabs.set("old-ready", new Set(["prepared"]));
  state.ownedTabs.set("new-ready", new Set(["failed"]));
  state.personTabs.add("person");
  browser.markPreparedForm("person-first");
  browser.markPreparedForm("old-ready");
  browser.markPreparedForm("new-ready");
  const originalMemory = browser.getWaitingFormMemory();
  let pressure = true;
  vi.spyOn(browser, "getWaitingFormMemory").mockImplementation(() => ({
    ...originalMemory,
    totalBytes: pressure ? 2 : originalMemory.totalBytes,
    budgetBytes: pressure ? 1 : originalMemory.budgetBytes,
  }));
  const reclaim = vi.fn((_owner: string, canDiscard: () => boolean) => {
    expect(canDiscard()).toBe(true);
    pressure = false;
    return Promise.resolve(true);
  });
  browser.setPreparedFormReclaimer(reclaim);
  await browser.reduceWaitingFormMemory();
  expect(reclaim).toHaveBeenCalledExactlyOnceWith(
    "old-ready",
    expect.any(Function),
  );
});

test("a fourth waiting form closes the oldest one; opening a form keeps it live", async () => {
  const run = async (open?: string) => {
    const { browser, state } = makeBrowser();
    const forms = [
      ["first", "search"],
      ["second", "prepared"],
      ["third", "working"],
      ["fourth", "parked"],
    ] as const;
    for (const [owner, tab] of forms)
      state.ownedTabs.set(owner, new Set([tab]));
    const reclaim = vi.fn<(owner: string) => Promise<boolean>>(() =>
      Promise.resolve(true),
    );
    browser.setPreparedFormReclaimer(reclaim);
    for (const [owner] of forms.slice(0, 3)) {
      browser.markPreparedForm(owner);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    if (open) browser.showTab(open);
    await new Promise((resolve) => setTimeout(resolve, 2));
    browser.markPreparedForm("fourth");
    await browser.reduceWaitingFormMemory();
    return reclaim.mock.calls.map(([owner]) => owner);
  };
  expect(await run()).toEqual(["first"]);
  expect(await run("search")).toEqual(["second"]);
});

test("a waiting page that cannot close never makes a more recent one close", async () => {
  const { browser, state } = makeBrowser();
  const forms = [
    ["first", "search"],
    ["second", "prepared"],
    ["third", "working"],
    ["fourth", "parked"],
  ] as const;
  for (const [owner, tab] of forms) state.ownedTabs.set(owner, new Set([tab]));
  const reclaim = vi.fn<(owner: string) => Promise<boolean>>((owner) =>
    Promise.resolve(owner !== "first"),
  );
  browser.setPreparedFormReclaimer(reclaim);
  for (const [owner] of forms) {
    browser.markPreparedForm(owner);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  await browser.reduceWaitingFormMemory();
  expect(reclaim.mock.calls.map(([owner]) => owner)).toEqual(["first"]);
});

test("a waiting page whose Send the person pressed never closes for the cap", async () => {
  const { browser, state } = makeBrowser();
  const forms = [
    ["sent", "search"],
    ["second", "prepared"],
    ["third", "working"],
    ["fourth", "parked"],
  ] as const;
  for (const [owner, tab] of forms) state.ownedTabs.set(owner, new Set([tab]));
  // The press outlives the page's own record once the page navigates.
  state.personSendPressedAt.set("search", Date.now());
  const reclaim = vi.fn<(owner: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  browser.setPreparedFormReclaimer(reclaim);
  for (const [owner] of forms) {
    browser.markPreparedForm(owner);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  await browser.reduceWaitingFormMemory();
  expect(reclaim).not.toHaveBeenCalledWith("sent", expect.any(Function));
});

test("the Speed level's limit sets how many waiting pages stay live", async () => {
  const { browser, state } = makeBrowser();
  const forms = [
    ["first", "search"],
    ["second", "prepared"],
    ["third", "working"],
  ] as const;
  for (const [owner, tab] of forms) state.ownedTabs.set(owner, new Set([tab]));
  const reclaim = vi.fn<(owner: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  browser.setPreparedFormReclaimer(reclaim);
  for (const [owner] of forms) {
    browser.markPreparedForm(owner);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  expect(reclaim).not.toHaveBeenCalled();
  browser.setLiveWaitingPageLimit(1);
  await browser.reduceWaitingFormMemory();
  expect(reclaim.mock.calls.map(([owner]) => owner)).toEqual([
    "first",
    "second",
  ]);
});

function addWaitingForms(
  state: ReturnType<typeof makeBrowser>["state"],
  count: number,
  prefix = "app",
): string[] {
  const owners: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    const owner = `${prefix}-${i}`;
    const tabId = `tab-${owner}`;
    state.pageMap.set(tabId, { id: tabId, contents: makeContents(tabId) });
    state.ownedTabs.set(owner, new Set([tabId]));
    owners.push(owner);
  }
  return owners;
}

test("12 waiting forms enforce Maximum (10), Faster (6), and Standard (3) caps across extra jobs and preset drops", async () => {
  const { browser, state } = makeBrowser();
  const owners = addWaitingForms(state, 12);
  const reclaimed: string[] = [];
  browser.setPreparedFormReclaimer((owner, canDiscard) => {
    if (!canDiscard()) return Promise.resolve(false);
    reclaimed.push(owner);
    browser.releaseOwnedTabs(owner);
    return Promise.resolve(true);
  });
  browser.setLiveWaitingPageLimit(10);
  for (const owner of owners) browser.markPreparedForm(owner);
  await browser.reduceWaitingFormMemory();
  expect([...state.ownedTabs.keys()]).toEqual(owners.slice(2));
  expect(reclaimed).toEqual(["app-1", "app-2"]);

  // Extra 13th job under Maximum (10) reclaims app-3 and keeps 10 live.
  const [extra] = addWaitingForms(state, 1, "extra");
  browser.markPreparedForm(extra!);
  await browser.reduceWaitingFormMemory();
  expect(state.ownedTabs.size).toBe(10);
  expect(reclaimed).toEqual(["app-1", "app-2", "app-3"]);

  // Preset drop: Maximum (10) -> Faster (6).
  browser.setLiveWaitingPageLimit(6);
  await browser.reduceWaitingFormMemory();
  expect(state.ownedTabs.size).toBe(6);
  expect(reclaimed).toEqual([
    "app-1",
    "app-2",
    "app-3",
    "app-4",
    "app-5",
    "app-6",
    "app-7",
  ]);

  // Preset drop: Faster (6) -> Standard (3).
  browser.setLiveWaitingPageLimit(3);
  await browser.reduceWaitingFormMemory();
  expect(state.ownedTabs.size).toBe(3);
  expect([...state.ownedTabs.keys()]).toEqual(["app-11", "app-12", "extra-1"]);
});

test("concurrent reduceWaitingFormMemory does not drop a preset reduction or newly settled form arriving mid-reclaim", async () => {
  const { browser, state } = makeBrowser();
  const owners = addWaitingForms(state, 11);
  const firstGate = deferred();
  let firstEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    firstEntered = resolve;
  });
  const reclaimed: string[] = [];
  browser.setPreparedFormReclaimer(async (owner, canDiscard) => {
    if (!canDiscard()) return false;
    if (owner === "app-1") {
      firstEntered();
      await firstGate.promise;
    }
    reclaimed.push(owner);
    browser.releaseOwnedTabs(owner);
    return true;
  });
  browser.setLiveWaitingPageLimit(10);
  for (const owner of owners) browser.markPreparedForm(owner);
  await entered;

  // While app-1 is mid-reclaim, drop preset to Standard (3) and settle a 12th form.
  browser.setLiveWaitingPageLimit(3);
  const [twelfth] = addWaitingForms(state, 1, "late");
  browser.markPreparedForm(twelfth!);
  const callerAfterDrop = browser.reduceWaitingFormMemory();

  firstGate.resolve();
  await callerAfterDrop;

  expect(state.ownedTabs.size).toBe(3);
  expect([...state.ownedTabs.keys()]).toEqual(["app-10", "app-11", "late-1"]);
  expect(reclaimed).toHaveLength(9);
});

test("5-second time-slice yield continues remaining reclaims on later slices and stops with no idle busy loop", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const owners = addWaitingForms(state, 12);
    const reclaim = vi.fn(async (owner: string, canDiscard: () => boolean) => {
      if (!canDiscard()) return false;
      await new Promise((resolve) => setTimeout(resolve, 2_600));
      browser.releaseOwnedTabs(owner);
      return true;
    });
    browser.setPreparedFormReclaimer(reclaim);
    browser.setLiveWaitingPageLimit(12);
    for (const owner of owners) browser.markPreparedForm(owner);
    expect(reclaim).not.toHaveBeenCalled();

    // Drop to Standard (3): 9 forms * 2.6s = 23.4s across multiple 5s slices.
    browser.setLiveWaitingPageLimit(3);
    await vi.runAllTimersAsync();

    expect(state.ownedTabs.size).toBe(3);
    expect([...state.ownedTabs.keys()]).toEqual([
      "app-10",
      "app-11",
      "app-12",
    ]);
    expect(reclaim).toHaveBeenCalledTimes(9);

    // Idle time afterwards must not trigger any busy loop or extra reclaims.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reclaim).toHaveBeenCalledTimes(9);
  } finally {
    vi.useRealTimers();
  }
});

test("time-slice continuation under memory pressure is not throttled and stops once remaining forms are deferred", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const owners = addWaitingForms(state, 3);
    const reclaim = vi.fn(async (owner: string, canDiscard: () => boolean) => {
      if (!canDiscard()) return false;
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      if (owner === "app-1") {
        browser.releaseOwnedTabs(owner);
        return true;
      }
      return false;
    });
    browser.setPreparedFormReclaimer(reclaim);
    browser.setLiveWaitingPageLimit(3);
    for (const owner of owners) browser.markPreparedForm(owner);
    const baseMemory = browser.getWaitingFormMemory();
    vi.spyOn(browser, "getWaitingFormMemory").mockImplementation(() => ({
      ...baseMemory,
      totalBytes: baseMemory.budgetBytes + 1,
      overBudget: true,
    }));

    const firstCall = browser.reduceWaitingFormMemory();
    await vi.runAllTimersAsync();
    await firstCall;

    expect(reclaim.mock.calls.map(([owner]) => owner)).toEqual([
      "app-1",
      "app-2",
      "app-3",
    ]);
    expect([...state.ownedTabs.keys()]).toEqual(["app-2", "app-3"]);

    // Deferred forms do not spin an idle loop before the cleanup interval elapses.
    await vi.advanceTimersByTimeAsync(9_000);
    expect(reclaim).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

test("closing browser cancels pending time-slice continuation cleanly", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const owners = addWaitingForms(state, 6);
    const reclaim = vi.fn(async (owner: string, canDiscard: () => boolean) => {
      if (!canDiscard()) return false;
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      browser.releaseOwnedTabs(owner);
      return true;
    });
    browser.setPreparedFormReclaimer(reclaim);
    browser.setLiveWaitingPageLimit(6);
    for (const owner of owners) browser.markPreparedForm(owner);

    browser.setLiveWaitingPageLimit(3);
    // Let slice 1 finish app-1 (6s > 5s) and schedule continuation timer.
    await vi.advanceTimersByTimeAsync(6_000);
    expect(reclaim).toHaveBeenCalledTimes(1);

    await browser.close("requested");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reclaim).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

test("reclaimed forms whose native tabs close asynchronously are not double-reclaimed or over-evicted across follow-up passes", async () => {
  const { browser, state } = makeBrowser();
  const owners = addWaitingForms(state, 6);
  const reclaimed: string[] = [];
  browser.setPreparedFormReclaimer((owner, canDiscard) => {
    if (!canDiscard()) return Promise.resolve(false);
    reclaimed.push(owner);
    // Simulate Electron closing the native tab asynchronously on a later tick:
    // ownedTabs still holds `owner` when reduceWaitingFormMemory continues.
    return Promise.resolve(true);
  });
  browser.setLiveWaitingPageLimit(3);
  for (const owner of owners) browser.markPreparedForm(owner);
  await browser.reduceWaitingFormMemory();
  // Follow-up pass before native `destroyed` fires must not double-reclaim or touch app-4..app-6.
  await browser.reduceWaitingFormMemory();
  expect(reclaimed).toEqual(["app-1", "app-2", "app-3"]);
});

test("only idle retained pages freeze; active source loading stays awake", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("result", new Set(["prepared"]));
  const policy = browser as unknown as {
    syncTabLifecycle(page: {
      id: string;
      contents: ReturnType<typeof makeContents>;
    }): void;
  };
  policy.syncTabLifecycle(state.pageMap.get("prepared")!);
  policy.syncTabLifecycle(state.pageMap.get("search")!);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(pages.get("prepared")!.debugger.sendCommand).toHaveBeenCalledWith(
    "Page.setWebLifecycleState",
    { state: "frozen" },
  );
  expect(pages.get("search")!.debugger.sendCommand).not.toHaveBeenCalledWith(
    "Page.setWebLifecycleState",
    { state: "frozen" },
  );
});

test("a page handed to the person never freezes in the background", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("result", new Set(["prepared"]));
  state.personTabs.add("prepared");
  const policy = browser as unknown as {
    syncTabLifecycle(page: {
      id: string;
      contents: ReturnType<typeof makeContents>;
    }): void;
  };
  policy.syncTabLifecycle(state.pageMap.get("prepared")!);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(pages.get("prepared")!.debugger.sendCommand).not.toHaveBeenCalledWith(
    "Page.setWebLifecycleState",
    { state: "frozen" },
  );
});

describe("process user-agent fallback for popups", () => {
  const CHROME = browserUserAgent(ELECTRON_UA, "Nestor");
  const ready = () => {
    const made = makeBrowser();
    // The password vault is not part of this check: every call is a no-op.
    made.state.passwordManager = new Proxy(
      {},
      {
        get: (target: Record<string | symbol, unknown>, key) =>
          key === "then" ? undefined : (target[key] ??= vi.fn()),
      },
    );
    return made;
  };

  test("getSession sets the process fallback and session to the same clean Chrome identity and aligns request Client Hints", () => {
    expect(CHROME).not.toMatch(/Electron\/|Nestor\//);
    expect(CHROME).toContain("Chrome/152.0.7977.76");
    const first = ready();
    first.browser.getSession();
    expect(app.userAgentFallback).toBe(CHROME);
    const firstSession = sessions.at(-1)!;
    expect(firstSession.setUserAgent).toHaveBeenCalledExactlyOnceWith(CHROME);

    const listener =
      firstSession.webRequest.onBeforeSendHeaders.mock.calls[0]?.[0];
    expect(listener).toBeTypeOf("function");
    let rewritten: Record<string, string> = {};
    listener!(
      {
        url: "https://jobs.lever.co/acme/apply",
        method: "POST",
        requestHeaders: {
          "User-Agent": ELECTRON_UA,
          "Sec-CH-UA":
            '"Electron";v="44", "Chromium";v="152", "Not?A_Brand";v="24"',
        },
      },
      ({ requestHeaders }) => {
        rewritten = requestHeaders;
      },
    );
    expect(rewritten["User-Agent"]).toBe(CHROME);
    expect(rewritten["Sec-CH-UA"]).toBe(
      '"Chromium";v="152", "Google Chrome";v="152", "Not?A_Brand";v="24"',
    );
    expect(rewritten["Sec-CH-UA-Mobile"]).toBe("?0");
    expect(rewritten["Sec-CH-UA-Platform"]).toBe('"macOS"');

    // A later instance runs after the fallback changed and keeps the clean Chrome identity.
    const second = ready();
    second.browser.getSession();
    expect(app.userAgentFallback).toBe(CHROME);
    expect(sessions.at(-1)!.setUserAgent).toHaveBeenCalledExactlyOnceWith(
      CHROME,
    );
  });

  test("retry_verification preserves the clean Chrome identity with a GET and never reverts to Electron UA", async () => {
    const { browser, pages } = ready();
    browser.getSession();
    await browser.command({ type: "retry_verification" });
    expect(pages.get("failed")!.setUserAgent).not.toHaveBeenCalled();
    expect(pages.get("failed")!.loadURL).toHaveBeenCalledExactlyOnceWith(
      "https://jobs.example/failed",
    );
    for (const [id, page] of pages) {
      expect(page.setUserAgent).not.toHaveBeenCalled();
      if (id !== "failed") expect(page.loadURL).not.toHaveBeenCalled();
    }
    expect(app.userAgentFallback).toBe(CHROME);
    expect(sessions.at(-1)!.getUserAgent()).toBe(CHROME);
    // The popup path Electron's createWindow takes sets no per-contents user
    // agent, so popups present the same clean Chrome identity as their opener.
    const createPage = (
      EmbeddedBrowser.prototype as unknown as Record<string, () => void>
    ).createPage;
    expect(String(createPage)).not.toContain("setUserAgent");
    expect("applyPopupIdentity" in EmbeddedBrowser.prototype).toBe(false);
  });
});

test.each(["held", "person", "parked"])(
  "native owner resolver refuses an unannounced %s tab immediately",
  async (kind) => {
    const { browser, state } = makeBrowser();
    state.ownedTabs.set("key", new Set(["prepared"]));
    if (kind === "held") state.heldTabs.set("prepared", ["key"]);
    if (kind === "person") state.personTabs.add("prepared");
    if (kind === "parked") state.parkedTabs.set("prepared", null);
    const connect = vi.spyOn(browser, "getOpenBrowser");
    await expect(browser.ownedApplicationPage("key")).resolves.toEqual({
      page: null,
    });
    expect(connect).not.toHaveBeenCalled();
  },
);

test("native owner resolver requires a unique root and ignores its owned popup", async () => {
  const { browser, state } = makeBrowser();
  state.ownedTabs.set("key", new Set(["prepared", "search"]));
  const page = { isClosed: () => false } as Page;
  const popup = { isClosed: () => false } as Page;
  const connect = vi.spyOn(browser, "getOpenBrowser").mockResolvedValue({
    contexts: () => [{ pages: () => [popup, page] }],
  } as unknown as Browser);
  const identify = vi
    .spyOn(browser, "identifyAutomationPage")
    .mockImplementation((candidate) =>
      Promise.resolve(candidate === page ? "prepared" : "search"),
    );
  await expect(browser.ownedApplicationPage("key")).resolves.toEqual({
    page: null,
  });
  expect(connect).not.toHaveBeenCalled();
  state.pageMap.get("search")!.openerId = "prepared";
  await expect(browser.ownedApplicationPage("key")).resolves.toEqual({ page });
  expect(identify).toHaveBeenCalledTimes(2);
});

test.each([100, 5_100])(
  "native owner resolver bounds Page arrival and caches older Page identities (arrival=%d)",
  async (delay) => {
    vi.useFakeTimers();
    try {
      const { browser, state } = makeBrowser();
      state.ownedTabs.set("key", new Set(["prepared"]));
      const old = { isClosed: () => false } as Page;
      const owned = { isClosed: () => false } as Page;
      const pages = [old];
      vi.spyOn(browser, "getOpenBrowser").mockResolvedValue({
        contexts: () => [{ pages: () => pages }],
      } as unknown as Browser);
      const identify = vi
        .spyOn(browser, "identifyAutomationPage")
        .mockImplementation((page) =>
          Promise.resolve(page === owned ? "prepared" : "unrelated"),
        );
      const timer = setTimeout(() => pages.push(owned), delay);
      const result = browser.ownedApplicationPage("key");
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(result).resolves.toEqual({
        page: delay < 5_000 ? owned : null,
      });
      expect(identify.mock.calls.filter(([page]) => page === old)).toHaveLength(
        1,
      );
      clearTimeout(timer);
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each(["connection", "guard"])(
  "native press arriving during %s reclaim survives and restores the handoff",
  async (phase) => {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("old", new Set(["prepared"]));
    state.personTabs.add("prepared");
    state.personInputTabs.add("prepared");
    state.personInputAt.set("prepared", Date.now());
    const press = () => state.personSendPressedAt.set("prepared", Date.now());
    vi.spyOn(browser, "getOpenBrowser").mockImplementation(() => {
      if (phase === "connection") press();
      return Promise.resolve(null);
    });
    if (phase === "guard")
      pages
        .get("prepared")!
        .mainFrame.framesInSubtree[0]!.executeJavaScript.mockImplementation(
          () => {
            press();
            return Promise.resolve();
          },
        );
    await browser.reclaimOwnedTabs("old");
    expect(browser.ownerHasSendEvidence("old")).toBe(true);
    expect(state.personInputTabs.has("prepared")).toBe(true);
    expect(state.personTabs.has("prepared")).toBe(true);
  },
);

test("native-only owner transfer preserves the exact held tab's person and input flags", async () => {
  const { browser, state, pages } = makeBrowser();
  pages.get("prepared")!.executeJavaScript.mockImplementation(() =>
    Promise.resolve({
      title: "Application",
      bodyText: "Application received",
      controls: [],
    }),
  );
  state.ownedTabs.set("old", new Set(["prepared"]));
  state.heldTabs.set("prepared", ["old"]);
  state.parkedTabs.set("prepared", null);
  state.personTabs.add("prepared");
  state.personInputTabs.add("prepared");
  state.personInputAt.set("prepared", Date.now());
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      renameApplicationPageBinding: vi.fn(async () => {}),
    },
    browser,
  );
  await expect(
    wrapped.adoptApplicationPageOwnership!("target_site", "old", "next"),
  ).resolves.toBe(true);
  expect(state.heldTabs.get("prepared")).toEqual(["old"]);
  expect(state.personTabs.has("prepared")).toBe(true);
  expect(state.parkedTabs.has("prepared")).toBe(true);
  await expect(
    wrapped.readApplicationPageWithPerson!("target_site", "next"),
  ).resolves.toMatchObject({ bodyText: "Application received" });
  expect(
    pages.get("prepared")!.mainFrame.framesInSubtree[0]!.executeJavaScript,
  ).not.toHaveBeenCalled();
});

test("a native send notification during the runtime rename keeps its original attribution and person handoff", async () => {
  const { browser, state } = makeBrowser();
  state.ownedTabs.set("old", new Set(["prepared"]));
  state.personTabs.add("prepared");
  state.personInputTabs.add("prepared");
  state.personInputAt.set("prepared", Date.now());
  vi.spyOn(browser, "getOpenBrowser").mockResolvedValue(null);
  const native = browser as unknown as { noteBoundSend(id: string): void };
  const rename = vi.fn(async () => {});
  const wrapped = withEmbeddedBrowserActivity(
    {
      ...createStubBrowserSessionRuntime({ sessions: [], catalog: [] }),
      transferApplicationPageBinding: () => {
        native.noteBoundSend("prepared");
        return Promise.resolve(true);
      },
      renameApplicationPageBinding: rename,
    },
    browser,
  );
  await expect(
    wrapped.transferApplicationPageBinding!("target_site", "old", "next"),
  ).resolves.toBe(false);
  expect(state.personSendPressedAt.has("prepared")).toBe(true);
  expect(state.personInputTabs.has("prepared")).toBe(true);
  expect(state.personTabs.has("prepared")).toBe(true);
  expect(state.ownedTabs.get("old")).toEqual(new Set(["prepared"]));
  expect(rename).toHaveBeenCalledExactlyOnceWith("target_site", "next", "old");
});

test("native person-held form capture, guard handoff, debounced edit sync, and pre-close flush preserve edits without CDP", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state, pages } = makeBrowser();
    state.ownedTabs.set("application_4_attempt_1", new Set(["prepared"]));
    state.heldTabs.set("prepared", ["application_4_attempt_1"]);
    state.personInputTabs.add("prepared");
    state.personInputAt.set("prepared", Date.now());
    const contents = pages.get("prepared")!;
    const rawValue = {
      url: "https://jobs.example.test/apply/4",
      structure: "{}",
      fields: [],
    };
    contents.executeJavaScript.mockResolvedValue(rawValue as never);

    // Native handoff opens prepare-only guard on all frames without reattaching CDP.
    expect(browser.isApplicationPageHeldByPerson("application_4_attempt_1")).toBe(
      true,
    );
    await expect(
      browser.ensureApplicationPageOpenForPerson("application_4_attempt_1"),
    ).resolves.toBe(true);
    expect(
      contents.mainFrame.framesInSubtree[0]!.executeJavaScript,
    ).toHaveBeenCalled();

    // Single-frame capture returns captured; multi-frame returns unsupported; loading returns unavailable.
    await expect(
      browser.captureNativePreparedForm("application_4_attempt_1", "() => ({})"),
    ).resolves.toEqual({ status: "captured", value: rawValue });

    contents.executeJavaScript.mockResolvedValueOnce(null as never);
    await expect(
      browser.captureNativePreparedForm("application_4_attempt_1", "() => null"),
    ).resolves.toEqual({ status: "unsupported" });

    contents.mainFrame.framesInSubtree.push({
      url: "https://frame.example.test/",
      executeJavaScript: vi.fn(() => Promise.resolve(undefined)),
    });
    await expect(
      browser.captureNativePreparedForm("application_4_attempt_1", "() => ({})"),
    ).resolves.toEqual({ status: "unsupported" });
    contents.mainFrame.framesInSubtree.pop();

    vi.spyOn(contents, "isLoading").mockReturnValueOnce(true);
    await expect(
      browser.captureNativePreparedForm("application_4_attempt_1", "() => ({})"),
    ).resolves.toEqual({ status: "unavailable" });

    // Shutdown/close flushes live person-held forms BEFORE clearing runtime recovery or closing pages.
    const order: string[] = [];
    const persister = vi.fn((owner: string) => {
      expect(contents.isDestroyed()).toBe(false);
      order.push(`flush:${owner}`);
      return Promise.resolve();
    });
    browser.setPreparedFormPersister(persister);
    browser.setApplicationTabsClosedHandler((owner) => {
      if (owner === null) order.push("tabs_closed_null");
    });
    contents.close.mockImplementation(() => {
      order.push("page_close");
    });

    // Debounced input sync fires after 300ms.
    (
      browser as unknown as { notePersonInput(tabId: string): void }
    ).notePersonInput("prepared");
    expect(persister).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(persister).toHaveBeenCalledTimes(1);
    order.length = 0;

    // Close flushes before clearing recovery or closing the page.
    await browser.close("window_closed");
    expect(order).toEqual([
      "flush:application_4_attempt_1",
      "tabs_closed_null",
      "page_close",
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("close_tab flushes a person-held edited form before closing its native tab", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("application_4_attempt_1", new Set(["prepared"]));
  state.heldTabs.set("prepared", ["application_4_attempt_1"]);
  state.personInputTabs.add("prepared");
  state.personInputAt.set("prepared", Date.now());
  const order: string[] = [];
  browser.setPreparedFormPersister((owner) => {
    expect(pages.get("prepared")!.isDestroyed()).toBe(false);
    order.push(`flush:${owner}`);
    return Promise.resolve();
  });
  pages.get("prepared")!.close.mockImplementation(() => {
    order.push("close_page");
  });

  await browser.command({ type: "close_tab", tabId: "prepared" });
  expect(order).toEqual(["flush:application_4_attempt_1", "close_page"]);
});

test("captureNativePreparedForm aborts on mid-read rename or send evidence, and noteBoundSend immediately triggers persister", async () => {
  const { browser, state, pages } = makeBrowser();
  state.ownedTabs.set("old", new Set(["prepared"]));
  state.heldTabs.set("prepared", ["old"]);
  state.personInputTabs.add("prepared");
  state.personInputAt.set("prepared", Date.now());
  const contents = pages.get("prepared")!;
  const rawValue = { url: "https://jobs.example.test/apply/4", structure: "{}", fields: [] };

  // Mid-read ownership rename makes capture return unavailable.
  contents.executeJavaScript.mockImplementationOnce((() => {
    browser.transferOwnedTabs("old", "next");
    return Promise.resolve(rawValue);
  }) as never);
  await expect(
    browser.captureNativePreparedForm("old", "() => ({})"),
  ).resolves.toEqual({ status: "unavailable" });

  // Mid-read send evidence makes capture return unavailable and noteBoundSend triggers immediate sync.
  const synced: string[] = [];
  browser.setPreparedFormPersister((owner) => {
    synced.push(owner);
    return Promise.resolve();
  });
  const native = browser as unknown as { noteBoundSend(id: string): void };
  contents.executeJavaScript.mockImplementationOnce((() => {
    native.noteBoundSend("prepared");
    return Promise.resolve(rawValue);
  }) as never);
  await expect(
    browser.captureNativePreparedForm("next", "() => ({})"),
  ).resolves.toEqual({ status: "unavailable" });
  expect(browser.ownerHasSendEvidence("next")).toBe(true);
  await Promise.resolve();
  expect(synced).toEqual(["next"]);
});

test("runAutomation does not stall when another tab holds bridge focus sync", async () => {
  const { browser } = makeBrowser();
  const syncFocusEmulation = vi.fn(() => new Promise<void>(() => {}));
  Object.assign(browser, {
    bridge: {
      releasePage: vi.fn(),
      syncFocusEmulation,
      noteFocusEmulation: vi.fn(),
    },
  });

  const observed = await browser.runAutomation(
    "Reading application",
    undefined,
    () => Promise.resolve("observed-site-b"),
  );
  const sent = await browser.runAutomation(
    "Reviewing authorized action",
    undefined,
    () => Promise.resolve("sent-site-b"),
  );

  expect(observed).toBe("observed-site-b");
  expect(sent).toBe("sent-site-b");
});

test("ownedApplicationPage resolves immediately for an owned tab without waiting on an unrelated held page", async () => {
  const { browser, state } = makeBrowser();
  state.ownedTabs.set("site-b-app", new Set(["prepared"]));

  const heldPage = {
    isClosed: () => false,
    evaluate: vi.fn(() => new Promise<never>(() => {})),
  } as unknown as Page;
  const readyPage = {
    isClosed: () => false,
    evaluate: vi.fn(() => Promise.resolve("ok")),
  } as unknown as Page;
  const fakeBrowser = {
    contexts: () => [{ pages: () => [heldPage, readyPage] }],
  } as unknown as Browser;

  vi.spyOn(browser, "getOpenBrowser").mockResolvedValue(fakeBrowser);
  let resolveHeld!: (value: string | null) => void;
  const heldLookup = new Promise<string | null>((resolve) => {
    resolveHeld = resolve;
  });
  const identify = vi
    .spyOn(browser, "identifyAutomationPage")
    .mockImplementation((page) =>
      page === (heldPage as unknown)
        ? heldLookup
        : Promise.resolve("prepared"),
    );

  const owned = await browser.ownedApplicationPage("site-b-app");
  expect(owned).toEqual({ page: readyPage });
  expect(identify).toHaveBeenCalledTimes(2);

  // A transient null timeout on the held tab must not poison later lookups once it settles.
  resolveHeld(null);
  await Promise.resolve();
  state.ownedTabs.set("site-a-app", new Set(["search"]));
  identify.mockImplementation((page) =>
    page === (heldPage as unknown)
      ? Promise.resolve("search")
      : Promise.resolve("prepared"),
  );
  const ownedAfter = await browser.ownedApplicationPage("site-a-app");
  expect(ownedAfter).toEqual({ page: heldPage });
});

test("excess waiting-form reclamation defers during active automation and runs once work goes quiet", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const owners = addWaitingForms(state, 5);
    const reclaimed: string[] = [];
    browser.setPreparedFormReclaimer((owner, canDiscard) => {
      if (!canDiscard()) return Promise.resolve(false);
      reclaimed.push(owner);
      browser.releaseOwnedTabs(owner);
      return Promise.resolve(true);
    });
    browser.setLiveWaitingPageLimit(3);

    // Wave 1 completes 5 forms while automation is still active: no excess-count
    // duplicate-page reclamation contends with active work.
    await browser.runAutomation("Preparing wave 1", undefined, () => {
      for (const owner of owners) browser.markPreparedForm(owner);
      return Promise.resolve();
    });
    expect(reclaimed).toEqual([]);

    // Another wave starting inside the short quiet window cancels the pending
    // idle reclamation so back-to-back waves stay contention-free.
    await vi.advanceTimersByTimeAsync(100);
    await browser.runAutomation("Preparing wave 2", undefined, async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(reclaimed).toEqual([]);

    // Once active work actually finishes and stays quiet, excess waiting forms
    // reclaim cleanly down to the preset cap (3).
    await vi.advanceTimersByTimeAsync(300);
    expect(reclaimed).toEqual(["app-1", "app-2"]);
    expect([...state.ownedTabs.keys()]).toEqual(["app-3", "app-4", "app-5"]);
  } finally {
    vi.useRealTimers();
  }
});

test("real memory pressure still reclaims waiting forms during active automation", async () => {
  const { browser, state } = makeBrowser();
  const owners = addWaitingForms(state, 4);
  const reclaimed: string[] = [];
  browser.setPreparedFormReclaimer((owner, canDiscard) => {
    if (!canDiscard()) return Promise.resolve(false);
    reclaimed.push(owner);
    browser.releaseOwnedTabs(owner);
    return Promise.resolve(true);
  });
  browser.setLiveWaitingPageLimit(3);
  for (const owner of owners) browser.markPreparedForm(owner);
  // Start active work before triggering pressure.
  const activeGate = deferred();
  const activeRun = browser.runAutomation(
    "Preparing next wave",
    undefined,
    () => activeGate.promise,
  );
  const originalMemory = browser.getWaitingFormMemory();
  vi.spyOn(browser, "getWaitingFormMemory").mockImplementation(() => ({
    ...originalMemory,
    totalBytes: reclaimed.length === 0 ? originalMemory.budgetBytes + 1 : 0,
    overBudget: reclaimed.length === 0,
  }));
  // Capacity check under real memory pressure triggers immediate reclamation even while active.
  expect(browser.hasAutomationTabCapacity()).toBe(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(reclaimed).toEqual(["app-1"]);
  activeGate.resolve();
  await activeRun;
});

test("placePage skips redundant setBounds and setVisible calls when layout is unchanged", () => {
  const { browser } = makeBrowser();
  const view = {
    setVisible: vi.fn(),
    setBounds: vi.fn(),
  };
  const host = {
    isDestroyed: () => false,
    contentView: {
      addChildView: vi.fn(),
      removeChildView: vi.fn(),
    },
  };
  const page = { view, host: null as unknown };
  const placePage = (
    browser as unknown as {
      placePage(
        target: typeof page,
        nextHost: typeof host,
        bounds: ViewRect,
        visible: boolean,
      ): void;
    }
  ).placePage.bind(browser);
  const bounds = { x: 0, y: 0, width: 1200, height: 800 };
  placePage(page, host, bounds, false);
  expect(view.setBounds).toHaveBeenCalledTimes(1);
  expect(view.setVisible).toHaveBeenCalledTimes(1);
  expect(host.contentView.addChildView).toHaveBeenCalledTimes(1);

  // Repeated layout with identical host, bounds, and visibility is a no-op.
  placePage(page, host, { ...bounds }, false);
  expect(view.setBounds).toHaveBeenCalledTimes(1);
  expect(view.setVisible).toHaveBeenCalledTimes(1);

  // Visibility toggle updates visibility without re-setting unchanged bounds.
  placePage(page, host, { ...bounds }, true);
  expect(view.setBounds).toHaveBeenCalledTimes(1);
  expect(view.setVisible).toHaveBeenCalledTimes(2);
  expect(view.setVisible).toHaveBeenLastCalledWith(true);
});

test("a rejected focus command clears the shared transition and a later gesture can retry", async () => {
  const { browser, pages } = makeBrowser();
  const page = pages.get("search")!;
  const policy = browser as unknown as {
    noteAutomationCommand(id: string, active: boolean): Promise<void>;
    focusEmulationSync: Map<string, Promise<void>>;
  };
  page.debugger.sendCommand.mockRejectedValueOnce(new Error("Tab disconnected"));
  const start = () => policy.noteAutomationCommand("search", true);
  const finish = () => policy.noteAutomationCommand("search", false);
  const results = await Promise.allSettled([start(), start()]);
  expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(policy.focusEmulationSync.size).toBe(0);
  await Promise.all([finish(), finish()]);
  await start();
  expect(page.debugger.sendCommand).toHaveBeenLastCalledWith(
    "Emulation.setFocusEmulationEnabled", { enabled: true },
  );
  await finish();
  expect(policy.focusEmulationSync.size).toBe(0);
});

test("pipelined focused commands await the in-flight focus transition in arrival order", async () => {
  const { browser, pages } = makeBrowser();
  const page = pages.get("search")!;
  const enableGate = deferred();
  const disableGate = deferred();
  const focusCalls: Array<{ enabled: boolean }> = [];
  page.debugger.sendCommand.mockImplementation(
    (method: string, params?: Record<string, unknown>) => {
      if (method === "Emulation.setFocusEmulationEnabled") {
        const enabled = Boolean(params?.enabled);
        focusCalls.push({ enabled });
        return enabled ? enableGate.promise : disableGate.promise;
      }
      return Promise.resolve({});
    },
  );
  const policy = browser as unknown as {
    noteAutomationCommand(
      id: string,
      active: boolean,
      emulateFocus?: boolean,
    ): Promise<void>;
  };

  // Simulate pipelined mouseMoved -> mousePressed -> mouseReleased arriving in one tick.
  const order: string[] = [];
  const moved = policy
    .noteAutomationCommand("search", true, true)
    .then(() => order.push("moved"));
  const pressed = policy
    .noteAutomationCommand("search", true, true)
    .then(() => order.push("pressed"));
  const released = policy
    .noteAutomationCommand("search", true, true)
    .then(() => order.push("released"));

  await Promise.resolve();
  await Promise.resolve();
  expect(focusCalls).toEqual([{ enabled: true }]);
  expect(order).toEqual([]);

  enableGate.resolve();
  await Promise.all([moved, pressed, released]);
  expect(order).toEqual(["moved", "pressed", "released"]);

  // Completing the gesture starts focus disable; a new gesture arriving mid-disable
  // serializes strictly after disable finishes.
  await policy.noteAutomationCommand("search", false, true);
  await policy.noteAutomationCommand("search", false, true);
  const disabling = policy.noteAutomationCommand("search", false, true);
  await vi.waitFor(() =>
    expect(focusCalls).toEqual([{ enabled: true }, { enabled: false }]),
  );

  const nextMoved = policy.noteAutomationCommand("search", true, true);
  await Promise.resolve();
  await Promise.resolve();
  expect(focusCalls).toEqual([{ enabled: true }, { enabled: false }]);

  disableGate.resolve();
  await Promise.all([disabling, nextMoved]);
  expect(focusCalls).toEqual([
    { enabled: true },
    { enabled: false },
    { enabled: true },
  ]);
});

test("setLiveWaitingPageLimit(0) reclaims every eligible waiting form while keeping person-held tabs", async () => {
  const { browser, state } = makeBrowser();
  const owners = addWaitingForms(state, 3);
  const reclaimed: string[] = [];
  browser.setPreparedFormReclaimer((owner, canDiscard) => {
    if (!canDiscard()) return Promise.resolve(false);
    reclaimed.push(owner);
    browser.releaseOwnedTabs(owner);
    return Promise.resolve(true);
  });
  for (const owner of owners) browser.markPreparedForm(owner);
  // Protect the middle form as person-held.
  const heldTabId = [...(state.ownedTabs.get("app-2") ?? [])][0]!;
  state.personTabs.add(heldTabId);

  browser.setLiveWaitingPageLimit(0);
  await vi.waitFor(() => expect(reclaimed).toEqual(["app-1", "app-3"]));
  expect([...state.ownedTabs.keys()]).toEqual(["app-2"]);
});

test("long active waves cap excess waiting forms at liveWaitingLimit + burst headroom instead of piling up unboundedly", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const owners = addWaitingForms(state, 8);
    const reclaimed: string[] = [];
    browser.setPreparedFormReclaimer((owner, canDiscard) => {
      if (!canDiscard()) return Promise.resolve(false);
      reclaimed.push(owner);
      browser.releaseOwnedTabs(owner);
      return Promise.resolve(true);
    });
    browser.setLiveWaitingPageLimit(3);

    const activeGate = deferred();
    const running = browser.runAutomation(
      "Preparing long batch",
      undefined,
      async () => {
        for (const owner of owners) browser.markPreparedForm(owner);
        await activeGate.promise;
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    // Active headroom is 2 above liveWaitingLimit (3 + 2 = 5), so 8 waiting
    // forms immediately reclaim the 3 oldest without waiting for batch end.
    expect(reclaimed).toEqual(["app-1", "app-2", "app-3"]);
    expect([...state.ownedTabs.keys()]).toEqual([
      "app-4",
      "app-5",
      "app-6",
      "app-7",
      "app-8",
    ]);

    activeGate.resolve();
    await running;
    // Once active automation goes quiet, remaining 2 excess forms trim to 3.
    await vi.advanceTimersByTimeAsync(300);
    expect(reclaimed).toEqual(["app-1", "app-2", "app-3", "app-4", "app-5"]);
    expect([...state.ownedTabs.keys()]).toEqual(["app-6", "app-7", "app-8"]);
  } finally {
    vi.useRealTimers();
  }
});

// Live Batch 3: EverAI #726 (questions only) settled at 03:17:44 but kept
// its tab until 03:20:21, and Netguru #728 for about a minute, because the
// Maximum level keeps ten waiting pages open. Question-only forms hold
// nothing for the person on the page; Ready forms keep their slots.
test("question-only waiting forms close as soon as they settle, even beside active work, while Ready forms keep the Speed level's slots", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const [ready, everAi, netguru, alsoReady] = addWaitingForms(state, 4);
    const reclaimed: string[] = [];
    browser.setPreparedFormReclaimer((owner, canDiscard) => {
      if (!canDiscard()) return Promise.resolve(false);
      reclaimed.push(owner);
      browser.releaseOwnedTabs(owner);
      return Promise.resolve(true);
    });
    browser.setLiveWaitingPageLimit(10);

    const activeGate = deferred();
    const running = browser.runAutomation(
      "Preparing other applications",
      undefined,
      async () => {
        browser.markPreparedForm(ready!);
        browser.markPreparedForm(everAi!, { questionOnly: true });
        await vi.advanceTimersByTimeAsync(0);
        browser.markPreparedForm(netguru!, { questionOnly: true });
        browser.markPreparedForm(alsoReady!);
        await activeGate.promise;
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(reclaimed).toEqual([everAi, netguru]);
    expect([...state.ownedTabs.keys()]).toEqual([ready, alsoReady]);

    activeGate.resolve();
    await running;
    await vi.advanceTimersByTimeAsync(300);
    // The Ready forms stay within the Speed level's ten kept-open pages.
    expect(reclaimed).toEqual([everAi, netguru]);
    expect([...state.ownedTabs.keys()]).toEqual([ready, alsoReady]);
  } finally {
    vi.useRealTimers();
  }
});

test("a question-only form that cannot close yet is retried and never makes a Ready form close", async () => {
  const { browser, state } = makeBrowser();
  const [ready, question] = addWaitingForms(state, 2);
  let durable = false;
  const attempts: string[] = [];
  browser.setPreparedFormReclaimer((owner, canDiscard) => {
    attempts.push(owner);
    if (!canDiscard() || !durable) return Promise.resolve(false);
    browser.releaseOwnedTabs(owner);
    return Promise.resolve(true);
  });
  browser.setLiveWaitingPageLimit(1);
  browser.markPreparedForm(ready!);
  browser.markPreparedForm(question!, { questionOnly: true });
  await vi.waitFor(() => expect(attempts).toContain(question));
  expect(attempts).not.toContain(ready);
  // The saved work commits moments later; the fresh-form retry closes it.
  durable = true;
  await vi.waitFor(() => expect(state.ownedTabs.has(question!)).toBe(false));
  expect([...state.ownedTabs.keys()]).toEqual([ready]);
});

test("opening a question-only form keeps it live under the Speed level's count", async () => {
  const { browser, state } = makeBrowser();
  const [question] = addWaitingForms(state, 1);
  const reclaim = vi.fn<(owner: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  browser.setLiveWaitingPageLimit(3);
  // The person opens it before it could be closed, then moves on.
  browser.markPreparedForm(question!, { questionOnly: true });
  browser.showTab(`tab-${question}`);
  browser.showTab("search");
  browser.setPreparedFormReclaimer(reclaim);
  await browser.reduceWaitingFormMemory();
  expect(reclaim).not.toHaveBeenCalled();
  // A later settle without questions follows the count as before.
  browser.markPreparedForm(question!);
  await browser.reduceWaitingFormMemory();
  expect(reclaim).not.toHaveBeenCalled();
});

test("real memory pressure reclaims newly settled forms without waiting ten seconds after an earlier pass", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const firstBatch = addWaitingForms(state, 4);
    const reclaimed: string[] = [];
    browser.setPreparedFormReclaimer((owner, canDiscard) => {
      if (!canDiscard()) return Promise.resolve(false);
      reclaimed.push(owner);
      browser.releaseOwnedTabs(owner);
      return Promise.resolve(true);
    });
    browser.setLiveWaitingPageLimit(3);
    const originalMemory = browser.getWaitingFormMemory();
    let overBudget = true;
    vi.spyOn(browser, "getWaitingFormMemory").mockImplementation(() => ({
      ...originalMemory,
      totalBytes: overBudget ? originalMemory.budgetBytes + 1 : 0,
      overBudget,
    }));

    for (const owner of firstBatch) browser.markPreparedForm(owner);
    await browser.reduceWaitingFormMemory();
    expect(reclaimed).toEqual(["app-1", "app-2", "app-3", "app-4"]);

    // Two seconds later (well inside MEMORY_CLEANUP_INTERVAL_MS), a fresh form
    // under real memory pressure still reclaims immediately.
    await vi.advanceTimersByTimeAsync(2_000);
    const tabId = "late-tab";
    state.pageMap.set(tabId, {
      id: tabId,
      contents: {
        isDestroyed: () => false,
        close: vi.fn(),
        getOSProcessId: () => 999,
        getBackgroundThrottling: () => true,
        mainFrame: { framesInSubtree: [] },
      },
    } as never);
    state.ownedTabs.set("app-late", new Set([tabId]));
    browser.markPreparedForm("app-late");
    overBudget = true;
    await browser.reduceWaitingFormMemory();
    expect(reclaimed).toContain("app-late");
  } finally {
    vi.useRealTimers();
  }
});

test("freshly prepared form whose durable write commits moments later retries quickly at waitingPages=0 without stranding", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const [owner] = addWaitingForms(state, 1);
    let durableCommitted = false;
    const reclaimed: string[] = [];
    browser.setPreparedFormReclaimer((key, canDiscard) => {
      if (!canDiscard() || !durableCommitted) return Promise.resolve(false);
      reclaimed.push(key);
      browser.releaseOwnedTabs(key);
      return Promise.resolve(true);
    });
    browser.setLiveWaitingPageLimit(0);
    browser.markPreparedForm(owner!);
    await vi.advanceTimersByTimeAsync(10);
    expect(reclaimed).toEqual([]);

    // Durable write finishes 10ms later; short retry reclaims cleanly to 0 tabs.
    durableCommitted = true;
    await vi.advanceTimersByTimeAsync(400);
    expect(reclaimed).toEqual([owner]);
    expect(state.ownedTabs.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("idle cleanup firing during fresh-form deferral does not starve deferred reclamation", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const [owner] = addWaitingForms(state, 1);
    let durableCommitted = false;
    const reclaimed: string[] = [];
    browser.setPreparedFormReclaimer((key, canDiscard) => {
      if (!canDiscard() || !durableCommitted) return Promise.resolve(false);
      reclaimed.push(key);
      browser.releaseOwnedTabs(key);
      return Promise.resolve(true);
    });
    browser.setLiveWaitingPageLimit(0);
    // Simulates markPreparedForm running before SQLite commit, followed immediately by
    // runAutomation's idle cleanup firing at 250ms while the 300ms deferral is still active.
    browser.markPreparedForm(owner!);
    (
      browser as unknown as { scheduleIdleMemoryCleanup(): void }
    ).scheduleIdleMemoryCleanup();

    await vi.advanceTimersByTimeAsync(260);
    expect(reclaimed).toEqual([]);

    durableCommitted = true;
    await vi.advanceTimersByTimeAsync(200);
    expect(reclaimed).toEqual([owner]);
    expect(state.ownedTabs.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("sequential focused input commands coalesce focus emulation without per-step blur flapping", async () => {
  vi.useFakeTimers();
  try {
    const { browser, pages } = makeBrowser();
    const sendCommand = pages.get("search")!.debugger.sendCommand;
    const policy = browser as unknown as {
      noteAutomationCommand(
        id: string,
        active: boolean,
        emulateFocus?: boolean,
      ): Promise<void>;
    };

    for (let step = 0; step < 10; step += 1) {
      await policy.noteAutomationCommand("search", true, true);
      await vi.advanceTimersByTimeAsync(10);
      await policy.noteAutomationCommand("search", false, true);
      await vi.advanceTimersByTimeAsync(10);
    }

    const focusCalls = sendCommand.mock.calls.filter(
      ([method]) => method === "Emulation.setFocusEmulationEnabled",
    );
    expect(focusCalls).toEqual([
      ["Emulation.setFocusEmulationEnabled", { enabled: true }],
    ]);

    await vi.advanceTimersByTimeAsync(150);
    const allFocusCalls = sendCommand.mock.calls.filter(
      ([method]) => method === "Emulation.setFocusEmulationEnabled",
    );
    expect(allFocusCalls).toEqual([
      ["Emulation.setFocusEmulationEnabled", { enabled: true }],
      ["Emulation.setFocusEmulationEnabled", { enabled: false }],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("closePage detaches WebContentsView from host, detaches debugger, and closes webContents", () => {
  const { browser, state, pages } = makeBrowser();
  const removeChildView = vi.fn();
  const detach = vi.fn();
  const fakeView = { setVisible: vi.fn(), setBounds: vi.fn() };
  const pageRecord = state.pageMap.get("failed")! as unknown as {
    host: { isDestroyed: () => boolean; contentView: { removeChildView: typeof removeChildView } } | null;
    view: typeof fakeView;
  };
  pageRecord.host = {
    isDestroyed: () => false,
    contentView: { removeChildView },
  };
  pageRecord.view = fakeView;
  Object.assign(pages.get("failed")!.debugger, { detach });

  browser.markFinishedTabs(["failed"]);
  expect(removeChildView).toHaveBeenCalledWith(fakeView);
  expect(pageRecord.host).toBeNull();
  expect(detach).toHaveBeenCalledOnce();
  expect(pages.get("failed")?.close).toHaveBeenCalledWith({
    waitForBeforeUnload: false,
  });
});

test("kept-open human handoff tab preserves per-tab attention across concurrent runAutomation and other tab notices and retainedApplicationTab prefers it", async () => {
  const { browser, state } = makeBrowser();
  state.ownedTabs.set("application_741_attempt_1", new Set(["prepared", "working"]));
  const captchaAttention = {
    kind: "challenge",
    title: "This page needs a human",
    detail: "Complete the hCaptcha on Imnoo and press Send.",
  } as const;
  const otherAttention = {
    kind: "sign_in",
    title: "Sign in to continue: Other ATS",
    detail: "Sign in on the other tab.",
  } as const;

  browser.requestAttention(captchaAttention, "prepared");
  // Another concurrent tab requesting attention must not overwrite the kept handoff tab.
  browser.requestAttention(otherAttention, "failed");
  // Starting unrelated background automation must not wipe per-tab handoff attention.
  await browser.runAutomation("Checking replies", undefined, () =>
    Promise.resolve(undefined),
  );

  expect(browser.retainedApplicationTab("application_741_attempt_1")).toBe("prepared");
  expect(browser.focusRetainedApplicationPage("application_741_attempt_1")).toBe(true);
  expect(browser.getState().activeTabId).toBe("prepared");
  expect(browser.getState().phase).toBe("needs_you");
  expect(browser.getState().attention).toEqual(captchaAttention);

  // Switching to the other tab shows its own notice, and switching back restores the CAPTCHA notice.
  await browser.command({ type: "select_tab", tabId: "failed" });
  expect(browser.getState().attention).toEqual(otherAttention);
  await browser.command({ type: "select_tab", tabId: "prepared" });
  expect(browser.getState().attention).toEqual(captchaAttention);
});

test("question-only forms reclaim ahead of ready forms even when working tab capacity is full", async () => {
  const { browser, state } = makeBrowser();
  const [ready1, ready2, questionOnly] = addWaitingForms(state, 3);
  const reclaimed: string[] = [];
  browser.setPreparedFormReclaimer((owner, canDiscard) => {
    if (!canDiscard()) return Promise.resolve(false);
    reclaimed.push(owner);
    browser.releaseOwnedTabs(owner);
    return Promise.resolve(true);
  });
  // Fill working tabs to capacity so duplicate-tab refill verification cannot run.
  for (let i = 0; i < 16; i += 1) {
    const id = `busy-working-${i}`;
    state.pageMap.set(id, { id, contents: makeContents(id) });
  }
  browser.setLiveWaitingPageLimit(1);
  browser.markPreparedForm(ready1!);
  browser.markPreparedForm(ready2!);
  browser.markPreparedForm(questionOnly!, { questionOnly: true });

  await browser.reduceWaitingFormMemory();
  // Question-only closes directly without opening a duplicate verification tab.
  expect(reclaimed).toEqual([questionOnly]);
  expect(state.ownedTabs.has(questionOnly!)).toBe(false);
  expect(state.ownedTabs.has(ready1!)).toBe(true);
  expect(state.ownedTabs.has(ready2!)).toBe(true);
});

test("partial waiting-form OS metrics that already exceed budget still reclaim the oldest eligible form", async () => {
  const { browser, state } = makeBrowser();
  const [first, second, unmeasured] = addWaitingForms(state, 3);
  vi.spyOn(state.pageMap.get(`tab-${first}`)!.contents, "getOSProcessId").mockReturnValue(201);
  vi.spyOn(state.pageMap.get(`tab-${second}`)!.contents, "getOSProcessId").mockReturnValue(202);
  vi.spyOn(state.pageMap.get(`tab-${unmeasured}`)!.contents, "getOSProcessId").mockReturnValue(999);
  const metrics = vi.spyOn(app, "getAppMetrics").mockReturnValue([
    { pid: 201, memory: { workingSetSize: 350 * 1024 } },
    { pid: 202, memory: { workingSetSize: 350 * 1024 } },
  ] as ReturnType<typeof app.getAppMetrics>);
  const reclaimed: string[] = [];
  browser.setPreparedFormReclaimer((owner, canDiscard) => {
    if (!canDiscard()) return Promise.resolve(false);
    reclaimed.push(owner);
    browser.releaseOwnedTabs(owner);
    metrics.mockReturnValue([
      { pid: 202, memory: { workingSetSize: 150 * 1024 } },
    ] as ReturnType<typeof app.getAppMetrics>);
    return Promise.resolve(true);
  });
  browser.setLiveWaitingPageLimit(3);
  browser.markPreparedForm(first!);
  browser.markPreparedForm(second!);
  browser.markPreparedForm(unmeasured!);

  const before = browser.getWaitingFormMemory();
  expect(before.measurementComplete).toBe(false);
  expect(before.overBudget).toBe(true);

  await browser.reduceWaitingFormMemory();
  expect(reclaimed).toEqual([first]);
  metrics.mockReturnValue([
    { pid: 100, memory: { workingSetSize: 0 } },
  ] as ReturnType<typeof app.getAppMetrics>);
});

test("already-destroyed auxiliary tab in ownedTabs does not block question-only reclamation", async () => {
  const { browser, state } = makeBrowser();
  const [owner] = addWaitingForms(state, 1);
  const aux = makeContents("aux-tab");
  state.pageMap.set("aux-tab", { id: "aux-tab", contents: aux });
  state.ownedTabs.get(owner!)!.add("aux-tab");
  // Simulate auxiliary tab closed by closeTaskAuxiliaryTabs before Electron's destroyed event runs.
  aux.close();

  const reclaimed: string[] = [];
  browser.setPreparedFormReclaimer((key, canDiscard) => {
    if (!canDiscard()) return Promise.resolve(false);
    reclaimed.push(key);
    browser.releaseOwnedTabs(key);
    return Promise.resolve(true);
  });
  browser.setLiveWaitingPageLimit(3);
  browser.markPreparedForm(owner!, { questionOnly: true });
  await browser.reduceWaitingFormMemory();
  expect(reclaimed).toEqual([owner]);
  expect(state.ownedTabs.has(owner!)).toBe(false);
});

test("question-only form settling at the end of the last automation run reclaims immediately without waiting for quiet timer", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const [questionOnly, liveCaptcha] = addWaitingForms(state, 2);
    const reclaimed: string[] = [];
    browser.setPreparedFormReclaimer((owner, canDiscard) => {
      if (!canDiscard() || owner === liveCaptcha) return Promise.resolve(false);
      reclaimed.push(owner);
      browser.releaseOwnedTabs(owner);
      return Promise.resolve(true);
    });
    browser.setLiveWaitingPageLimit(10);

    await browser.runAutomation("Preparing final job", undefined, () => {
      browser.markPreparedForm(liveCaptcha!);
      browser.markPreparedForm(questionOnly!, { questionOnly: true });
      return Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(0);
    // Question-only form closed immediately before the 250ms quiet window; live onPage tab stayed open.
    expect(reclaimed).toEqual([questionOnly]);
    expect(state.ownedTabs.has(questionOnly!)).toBe(false);
    expect(state.ownedTabs.has(liveCaptcha!)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("a freshly deferred question-only form still retries cleanly after a slower reclaim completes inside the 5s fresh window", async () => {
  vi.useFakeTimers();
  try {
    const { browser, state } = makeBrowser();
    const [deferredApp, slowApp] = addWaitingForms(state, 2);
    let durableCommitted = false;
    const reclaimed: string[] = [];
    browser.setPreparedFormReclaimer(async (owner, canDiscard) => {
      if (!canDiscard()) return false;
      if (owner === deferredApp) {
        if (!durableCommitted) return false;
        reclaimed.push(owner);
        browser.releaseOwnedTabs(owner);
        return true;
      }
      // Slow Ready form takes 2.5s (past old 2s window, inside 5s fresh window).
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      reclaimed.push(owner);
      browser.releaseOwnedTabs(owner);
      return true;
    });
    browser.setLiveWaitingPageLimit(0);
    browser.markPreparedForm(deferredApp!, { questionOnly: true });
    browser.markPreparedForm(slowApp!);

    await vi.advanceTimersByTimeAsync(2_600);
    expect(reclaimed).toEqual([slowApp]);
    // Durable write lands after 2.6s; fresh retry still fires quickly instead of waiting 10s.
    durableCommitted = true;
    await vi.advanceTimersByTimeAsync(400);
    expect(reclaimed).toEqual([slowApp, deferredApp]);
    expect(state.ownedTabs.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("closePage, releaseOwnedTabs(finished), transferOwnedTabs, and close() leave zero leaked maps, timers, or frame subscriptions", async () => {
  const { browser, state, pages } = makeBrowser();
  const internal = browser as unknown as {
    preparedFormMarkedAt: Map<string, number>;
    discardedFormLabels: Map<string, unknown>;
    automationIdleUntil: Map<string, number>;
    automationCommands: Map<string, number>;
    focusedAutomationCommands: Map<string, number>;
    pageKnownActive: Set<string>;
    pageLifecycleEpoch: Map<string, number>;
    applicationHandoffs: Map<string, unknown>;
    tabAttentions: Map<string, unknown>;
    personSendContext: Map<string, unknown>;
    applicationTabLabels: Map<string, unknown>;
    finishedTabs: Set<string>;
  };

  // Setup stop + endFrameSubscription + view on "failed".
  const stop = vi.fn();
  const endFrameSubscription = vi.fn();
  const detach = vi.fn();
  const removeChildView = vi.fn();
  const fakeView = { setVisible: vi.fn(), setBounds: vi.fn() };
  Object.assign(pages.get("failed")!, { stop, endFrameSubscription });
  Object.assign(pages.get("failed")!.debugger, { detach });
  Object.assign(state.pageMap.get("failed")!, {
    view: fakeView,
    host: { isDestroyed: () => false, contentView: { removeChildView } },
  });
  internal.automationIdleUntil.set("failed", Date.now() + 10_000);
  internal.automationCommands.set("failed", 1);
  internal.focusedAutomationCommands.set("failed", 1);
  internal.pageKnownActive.add("failed");
  internal.pageLifecycleEpoch.set("failed", 2);
  browser.requestAttention(
    { kind: "challenge", title: "Need human", detail: "Solve captcha" },
    "failed",
  );
  state.ownedTabs.set("done_app", new Set(["failed"]));
  browser.markPreparedForm("done_app");
  state.personSendPressedAt.set("failed", Date.now());
  internal.personSendContext.set("failed", { confirmationBefore: [] });
  state.lentTabs.add("failed");

  // Settling done_app as finished cleans up all per-owner & per-tab references and stops page/frame capture.
  browser.releaseOwnedTabs("done_app", { finished: true });
  expect(stop).toHaveBeenCalledOnce();
  expect(endFrameSubscription).toHaveBeenCalledOnce();
  expect(fakeView.setVisible).toHaveBeenCalledWith(false);
  expect(removeChildView).toHaveBeenCalledWith(fakeView);
  expect(detach).toHaveBeenCalledOnce();
  expect(pages.get("failed")!.close).toHaveBeenCalledWith({
    waitForBeforeUnload: false,
  });
  expect(internal.preparedFormMarkedAt.has("done_app")).toBe(false);
  expect(internal.automationIdleUntil.has("failed")).toBe(false);
  expect(internal.automationCommands.has("failed")).toBe(false);
  expect(internal.focusedAutomationCommands.has("failed")).toBe(false);
  expect(internal.pageKnownActive.has("failed")).toBe(false);
  expect(internal.pageLifecycleEpoch.has("failed")).toBe(false);
  expect(internal.tabAttentions.has("failed")).toBe(false);
  expect(state.personSendPressedAt.has("failed")).toBe(false);
  expect(internal.personSendContext.has("failed")).toBe(false);
  expect(state.lentTabs.has("failed")).toBe(false);

  // transferOwnedTabs moves discardedFormLabels and deletes old preparedFormMarkedAt key.
  state.ownedTabs.set("prev_owner", new Set(["prepared"]));
  browser.markPreparedForm("prev_owner");
  internal.discardedFormLabels.set("prev_owner", {
    title: "Acme · Engineer",
    baseLabel: "Acme · Engineer",
    url: "https://jobs.example/prepared",
    reference: "123456",
  });
  browser.transferOwnedTabs("prev_owner", "next_owner");
  expect(internal.preparedFormMarkedAt.has("prev_owner")).toBe(false);
  expect(internal.discardedFormLabels.has("prev_owner")).toBe(false);
  expect(internal.discardedFormLabels.has("next_owner")).toBe(true);

  // Full close() leaves zero leaked per-tab or per-owner maps/sets.
  state.personTabs.add("person");
  state.personInputTabs.add("person");
  state.personInputAt.set("person", Date.now());
  state.sentTabs.add("search");
  internal.finishedTabs.add("working");
  browser.setApplicationTabLabel("prepared", "Engineer", "Acme");
  await browser.close("requested");

  expect(internal.preparedFormMarkedAt.size).toBe(0);
  expect(internal.discardedFormLabels.size).toBe(0);
  expect(internal.automationCommands.size).toBe(0);
  expect(internal.focusedAutomationCommands.size).toBe(0);
  expect(internal.applicationTabLabels.size).toBe(0);
  expect(internal.finishedTabs.size).toBe(0);
  expect(state.personTabs.size).toBe(0);
  expect(state.personInputTabs.size).toBe(0);
  expect(state.personInputAt.size).toBe(0);
  expect(state.personSendPressedAt.size).toBe(0);
  expect(internal.personSendContext.size).toBe(0);
  expect(state.sentTabs.size).toBe(0);
  expect(state.lentTabs.size).toBe(0);
});

describe("idle automation teardown", () => {
  function makeIdleBrowser(idleAutomationCloseMs?: number) {
    const browser = new EmbeddedBrowser(
      idleAutomationCloseMs === undefined ? {} : { idleAutomationCloseMs },
    );
    onTestFinished(() => {
      (
        browser as unknown as { clearIdleAutomationCloseTimer(): void }
      ).clearIdleAutomationCloseTimer();
    });
    let backstageDestroyed = false;
    const backstage = {
      ...makeViewHost(),
      isDestroyed: () => backstageDestroyed,
      destroy: vi.fn(() => {
        backstageDestroyed = true;
      }),
    };
    const bridgeClose = vi.fn();
    const bridge = {
      close: bridgeClose,
      releasePage: vi.fn(),
      reclaimPage: vi.fn(() => Promise.resolve()),
      syncFocusEmulation: vi.fn(() => Promise.resolve()),
    };
    const browserSession = {
      cookies: { flushStore: vi.fn(() => Promise.resolve()) },
      clearStorageData: vi.fn(() => Promise.resolve()),
      closeAllConnections: vi.fn(() => Promise.resolve()),
    };
    const placeholder = makeContents("placeholder");
    const state = browser as unknown as {
      pageMap: Map<
        string,
        {
          id: string;
          openerId?: string;
          contents: ReturnType<typeof makeContents>;
          view?: ReturnType<typeof makePageView>;
          host?: ReturnType<typeof makeViewHost> | null;
        }
      >;
      activeTabId: string | null;
      automationPlaceholderTabId: string | null;
      backstage: typeof backstage | null;
      bridge: typeof bridge | null;
      connection: Promise<Browser> | null;
      browserSession: typeof browserSession | null;
      ownedTabs: Map<string, Set<string>>;
      parkedTabs: Map<string, null>;
      personTabs: Set<string>;
      preparedForms: Map<string, number>;
      tabAttentions: Map<string, unknown>;
      closed: boolean;
      closing: boolean;
      idleAutomationCloseTimer: ReturnType<typeof setTimeout> | null;
      closePage(id: string): void;
      removePage(id: string): void;
    };
    state.pageMap.set("placeholder", {
      id: "placeholder",
      contents: placeholder,
      view: makePageView(),
      host: backstage,
    });
    state.activeTabId = "placeholder";
    state.automationPlaceholderTabId = "placeholder";
    state.backstage = backstage;
    state.bridge = bridge;
    state.connection = Promise.resolve({} as Browser);
    state.browserSession = browserSession;
    return {
      browser,
      state,
      placeholder,
      backstage,
      bridgeClose,
      browserSession,
    };
  }

  test("tears down placeholder tab, backstage, bridge, and service workers after idle debounce when automation finishes with no retained pages", async () => {
    vi.useFakeTimers();
    try {
      const {
        browser,
        state,
        placeholder,
        backstage,
        bridgeClose,
        browserSession,
      } = makeIdleBrowser();

      await browser.runAutomation("Checking replies", undefined, () =>
        Promise.resolve(),
      );

      expect(state.idleAutomationCloseTimer).not.toBeNull();
      // Still warm before the idle debounce expires.
      await vi.advanceTimersByTimeAsync(IDLE_AUTOMATION_CLOSE_MS - 1);
      expect(placeholder.close).not.toHaveBeenCalled();
      expect(backstage.destroy).not.toHaveBeenCalled();
      expect(browserSession.clearStorageData).not.toHaveBeenCalled();

      // Once the idle window elapses, close("idle") tears down every idle resource.
      await vi.advanceTimersByTimeAsync(1);
      expect(placeholder.close).toHaveBeenCalledWith({
        waitForBeforeUnload: false,
      });
      expect(backstage.destroy).toHaveBeenCalledOnce();
      expect(state.backstage).toBeNull();
      expect(state.automationPlaceholderTabId).toBeNull();
      expect(state.pageMap.size).toBe(0);
      expect(bridgeClose).toHaveBeenCalledOnce();
      expect(state.bridge).toBeNull();
      expect(state.connection).toBeNull();
      expect(browserSession.cookies.flushStore).toHaveBeenCalledOnce();
      expect(browserSession.clearStorageData).toHaveBeenCalledWith({
        storages: ["serviceworkers", "cachestorage"],
      });
      expect(browserSession.closeAllConnections).toHaveBeenCalledOnce();
      expect(browser.getState().phase).toBe("closed");
      expect(browser.isClosedByPerson()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("cancels idle teardown when a new runAutomation starts and re-arms after it finishes", async () => {
    vi.useFakeTimers();
    try {
      const { browser, state, placeholder, backstage, browserSession } =
        makeIdleBrowser(5_000);

      await browser.runAutomation("Board check 1", undefined, () =>
        Promise.resolve(),
      );
      await vi.advanceTimersByTimeAsync(4_000);
      expect(placeholder.close).not.toHaveBeenCalled();

      // Starting a new automation run cancels the pending idle timer immediately.
      const releaseSecond = deferred();
      const secondRun = browser.runAutomation(
        "Board check 2",
        undefined,
        async () => {
          expect(state.idleAutomationCloseTimer).toBeNull();
          await releaseSecond.promise;
        },
      );
      await vi.advanceTimersByTimeAsync(10_000);
      expect(placeholder.close).not.toHaveBeenCalled();
      expect(backstage.destroy).not.toHaveBeenCalled();

      releaseSecond.resolve();
      await secondRun;

      // Full debounce runs again after the second operation ends.
      await vi.advanceTimersByTimeAsync(4_999);
      expect(placeholder.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(placeholder.close).toHaveBeenCalledOnce();
      expect(backstage.destroy).toHaveBeenCalledOnce();
      expect(browserSession.clearStorageData).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  test("cancels idle teardown when the user opens or expands the browser and closes after minimize", async () => {
    vi.useFakeTimers();
    try {
      const { browser, state, placeholder, backstage, browserSession } =
        makeIdleBrowser(5_000);

      await browser.runAutomation("Reply check", undefined, () =>
        Promise.resolve(),
      );
      await vi.advanceTimersByTimeAsync(3_000);

      // Opening the browser cancels idle teardown.
      await browser.command({ type: "open" });
      expect(state.idleAutomationCloseTimer).toBeNull();
      browser.setViewport({
        x: 0,
        y: 0,
        width: 960,
        height: 580,
        visible: true,
      });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(placeholder.close).not.toHaveBeenCalled();
      expect(backstage.destroy).not.toHaveBeenCalled();

      // Another background run finishing while the panel is visible also does not arm teardown.
      await browser.runAutomation("Quick check", undefined, () =>
        Promise.resolve(),
      );
      await vi.advanceTimersByTimeAsync(20_000);
      expect(placeholder.close).not.toHaveBeenCalled();

      // Expanding keeps it open; minimizing starts the idle teardown countdown.
      await browser.command({ type: "expand", expanded: true });
      browser.setViewport({
        x: 0,
        y: 0,
        width: 1200,
        height: 700,
        visible: true,
      });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(placeholder.close).not.toHaveBeenCalled();

      await browser.command({ type: "minimize" });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(placeholder.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(placeholder.close).toHaveBeenCalledOnce();
      expect(backstage.destroy).toHaveBeenCalledOnce();
      expect(browserSession.clearStorageData).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  test("stays alive while retained or waiting pages exist and closes once the last retained page is released", async () => {
    vi.useFakeTimers();
    try {
      const { browser, state, placeholder, backstage, browserSession } =
        makeIdleBrowser(5_000);
      const waiting = makeContents("waiting-form");
      state.pageMap.set("waiting-form", {
        id: "waiting-form",
        contents: waiting,
        view: makePageView(),
        host: backstage,
      });
      state.ownedTabs.set("application_1_attempt_1", new Set(["waiting-form"]));

      await browser.runAutomation("Preparing application", undefined, () => {
        browser.markPreparedForm("application_1_attempt_1");
        return Promise.resolve();
      });

      // Retained waiting form keeps the browser alive past the idle window.
      await vi.advanceTimersByTimeAsync(20_000);
      expect(waiting.close).not.toHaveBeenCalled();
      expect(placeholder.close).not.toHaveBeenCalled();
      expect(backstage.destroy).not.toHaveBeenCalled();

      // Releasing the last retained form arms idle teardown and closes leftover placeholder + backstage.
      browser.releaseOwnedTabs("application_1_attempt_1", { finished: true });
      expect(waiting.close).toHaveBeenCalledOnce();
      expect(placeholder.close).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(placeholder.close).toHaveBeenCalledOnce();
      expect(backstage.destroy).toHaveBeenCalledOnce();
      expect(browserSession.clearStorageData).toHaveBeenCalledWith({
        storages: ["serviceworkers", "cachestorage"],
      });
      expect(browser.getState().phase).toBe("closed");
    } finally {
      vi.useRealTimers();
    }
  });

  test("closes idle browser after reclaiming the last question-only waiting form via reduceWaitingFormMemory", async () => {
    vi.useFakeTimers();
    try {
      const { browser, state, placeholder, backstage, browserSession } =
        makeIdleBrowser(5_000);
      const waiting = makeContents("question-only");
      state.pageMap.set("question-only", {
        id: "question-only",
        contents: waiting,
        view: makePageView(),
        host: backstage,
      });
      state.ownedTabs.set("application_2_attempt_1", new Set(["question-only"]));
      browser.setPreparedFormReclaimer((owner, canDiscard) => {
        if (!canDiscard()) return Promise.resolve(false);
        browser.releaseOwnedTabs(owner);
        return Promise.resolve(true);
      });

      await browser.runAutomation("Preparing question-only form", undefined, () => {
        browser.markPreparedForm("application_2_attempt_1", {
          questionOnly: true,
        });
        return Promise.resolve();
      });

      // Question-only form reclaims immediately; leftover placeholder closes after idle debounce.
      await vi.advanceTimersByTimeAsync(0);
      expect(waiting.close).toHaveBeenCalledOnce();
      expect(placeholder.close).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(placeholder.close).toHaveBeenCalledOnce();
      expect(backstage.destroy).toHaveBeenCalledOnce();
      expect(browserSession.clearStorageData).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  test("stays alive for a parked attention tab and closes after closePage clears the last retained tab", async () => {
    vi.useFakeTimers();
    try {
      const { browser, state, placeholder, backstage } = makeIdleBrowser(5_000);
      const handoff = makeContents("handoff-tab");
      state.pageMap.set("handoff-tab", {
        id: "handoff-tab",
        contents: handoff,
        view: makePageView(),
        host: backstage,
      });

      await browser.runAutomation("Checking board", undefined, () => {
        browser.requestAttention(
          {
            kind: "challenge",
            title: "Solve CAPTCHA",
            detail: "Finish challenge",
          },
          "handoff-tab",
        );
        return Promise.resolve();
      });

      await vi.advanceTimersByTimeAsync(20_000);
      expect(placeholder.close).not.toHaveBeenCalled();

      // Closing the handoff tab removes its tabAttention so idle teardown fires.
      state.closePage("handoff-tab");
      expect(handoff.close).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(placeholder.close).toHaveBeenCalledOnce();
      expect(backstage.destroy).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  test("cleanly reconnects on subsequent waitUntilReady and runAutomation after idle close with zero stale Playwright references", async () => {
    const browser = new EmbeddedBrowser({ idleAutomationCloseMs: 25 });
    const browserSession = {
      getUserAgent: () => "Mozilla/5.0 Chrome/152.0.0.0 Safari/537.36",
      cookies: { flushStore: vi.fn(() => Promise.resolve()) },
      clearStorageData: vi.fn(() => Promise.resolve()),
      closeAllConnections: vi.fn(() => Promise.resolve()),
    };
    const internal = browser as unknown as {
      pageMap: Map<
        string,
        {
          id: string;
          contents: ReturnType<typeof makeContents> & {
            id: number;
            on: ReturnType<typeof vi.fn>;
            once: ReturnType<typeof vi.fn>;
            removeListener: ReturnType<typeof vi.fn>;
          };
          view: ReturnType<typeof makePageView>;
          host: ReturnType<typeof makeViewHost> | null;
          createdAt: number;
        }
      >;
      activeTabId: string | null;
      automationPlaceholderTabId: string | null;
      backstage: (ReturnType<typeof makeViewHost> & { destroy: ReturnType<typeof vi.fn> }) | null;
      bridge: { close(): void } | null;
      connection: Promise<Browser> | null;
      browserSession: typeof browserSession | null;
      closed: boolean;
      createPage(url: string): {
        id: string;
        contents: ReturnType<typeof makeContents>;
      };
    };
    internal.browserSession = browserSession;

    let pageCounter = 0;
    const createdPlaceholders: Array<ReturnType<typeof makeContents>> = [];
    const createdBackstages: Array<
      ReturnType<typeof makeViewHost> & { destroy: ReturnType<typeof vi.fn> }
    > = [];
    vi.spyOn(internal, "createPage").mockImplementation((url: string) => {
      pageCounter += 1;
      const id = `placeholder-${pageCounter}`;
      let attached = false;
      const base = makeContents(id);
      const contents = Object.assign(base, {
        id: pageCounter,
        getURL: () => url,
        on: vi.fn(),
        once: vi.fn(),
        removeListener: vi.fn(),
        debugger: {
          isAttached: () => attached,
          attach: vi.fn(() => {
            attached = true;
          }),
          detach: vi.fn(() => {
            attached = false;
          }),
          on: vi.fn(),
          removeListener: vi.fn(),
          sendCommand: vi.fn((method: string) => {
            if (method === "Target.getTargetInfo") {
              return Promise.resolve({ targetInfo: { targetId: `target-${id}` } });
            }
            return Promise.resolve({});
          }),
        },
      });
      let destroyed = false;
      const backstage = {
        ...makeViewHost(),
        isDestroyed: () => destroyed,
        destroy: vi.fn(() => {
          destroyed = true;
        }),
      };
      internal.backstage = backstage;
      createdBackstages.push(backstage);
      createdPlaceholders.push(base);
      const page = {
        id,
        contents,
        view: makePageView(),
        host: backstage,
        createdAt: Date.now(),
      };
      internal.pageMap.set(id, page);
      internal.activeTabId = id;
      internal.closed = false;
      return page;
    });

    const disconnectHandlers: Array<() => void> = [];
    const fakeBrowsers: Browser[] = [];
    const connectSpy = vi
      .spyOn(chromium, "connectOverCDP")
      .mockImplementation(() => {
        const index = fakeBrowsers.length;
        let connected = true;
        const fakeBrowser = {
          isConnected: () => connected,
          contexts: () => [{}],
          once: vi.fn((event: string, listener: () => void) => {
            if (event === "disconnected") {
              disconnectHandlers[index] = () => {
                connected = false;
                listener();
              };
            }
          }),
        } as unknown as Browser;
        fakeBrowsers.push(fakeBrowser);
        return Promise.resolve(fakeBrowser);
      });
    onTestFinished(async () => {
      connectSpy.mockRestore();
      await browser.close("idle");
    });

    // 1. First automation connects and creates placeholder + backstage + real CDP bridge.
    const firstConnection = await browser.runAutomation(
      "First run",
      undefined,
      () => browser.connect(),
    );
    expect(firstConnection).toBe(fakeBrowsers[0]);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    const firstBridge = internal.bridge;
    expect(firstBridge).not.toBeNull();
    expect(internal.automationPlaceholderTabId).toBe("placeholder-1");

    // 2. Wait for idle teardown to run automatically.
    await vi.waitFor(() => {
      expect(browser.getState().phase).toBe("closed");
    });
    expect(createdPlaceholders[0]!.close).toHaveBeenCalledOnce();
    expect(createdBackstages[0]!.destroy).toHaveBeenCalledOnce();
    expect(internal.backstage).toBeNull();
    expect(internal.bridge).toBeNull();
    expect(internal.connection).toBeNull();
    expect(browserSession.clearStorageData).toHaveBeenCalledWith({
      storages: ["serviceworkers", "cachestorage"],
    });

    // 3. Reconnect seamlessly via waitUntilReady() + fresh runAutomation().
    await expect(browser.waitUntilReady()).resolves.toBeUndefined();
    expect(connectSpy).toHaveBeenCalledTimes(2);
    expect(internal.automationPlaceholderTabId).toBe("placeholder-2");
    const secondBridge = internal.bridge;
    expect(secondBridge).not.toBeNull();
    expect(secondBridge).not.toBe(firstBridge);

    // A late "disconnected" event on the old Playwright Browser must not disturb the new connection.
    disconnectHandlers[0]?.();
    expect(internal.bridge).toBe(secondBridge);

    const secondConnection = await browser.runAutomation(
      "Second run",
      undefined,
      () => browser.connect(),
    );
    expect(secondConnection).toBe(fakeBrowsers[1]);
    expect(secondConnection).not.toBe(firstConnection);
    expect(browser.getState().phase).toBe("ready");

    // 4. Subsequent idle window tears down the reconnected session cleanly as well.
    await vi.waitFor(() => {
      expect(browser.getState().phase).toBe("closed");
    });
    expect(createdPlaceholders[1]!.close).toHaveBeenCalledOnce();
    expect(createdBackstages[1]!.destroy).toHaveBeenCalledOnce();
    expect(browserSession.clearStorageData).toHaveBeenCalledTimes(2);
  });

  test("connect() arriving while idle close is in flight waits for cleanup and reconnects cleanly", async () => {
    const { browser, state, browserSession } = makeIdleBrowser();
    const flushGate = deferred();
    browserSession.cookies.flushStore.mockImplementation(
      () => flushGate.promise,
    );

    const fakeBrowser = {
      isConnected: () => true,
      contexts: () => [{}],
      once: vi.fn(),
    } as unknown as Browser;
    const connectInternal = vi
      .spyOn(
        browser as unknown as {
          connectInternal(observationOnly: boolean): Promise<Browser>;
        },
        "connectInternal",
      )
      .mockResolvedValue(fakeBrowser);
    onTestFinished(() => connectInternal.mockRestore());

    const closing = browser.close("idle");
    const reconnecting = browser.connect();
    expect(connectInternal).not.toHaveBeenCalled();

    flushGate.resolve();
    await closing;
    await expect(reconnecting).resolves.toBe(fakeBrowser);
    expect(connectInternal).toHaveBeenCalledOnce();
    expect(state.closing).toBe(false);
  });
});
