import { ToastProvider } from "@renderer/components/ui/toast";
// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  DesktopBrowserBridge,
  DesktopBrowserState,
} from "@nestor/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BrowserPeek } from "./browser-peek";
import { workThrough } from "../../needs-you/work-through";

const staleAttentionState: DesktopBrowserState = {
  revision: 4,
  phase: "needs_you",
  presentation: "minimized",
  tabs: [],
  activeTabId: null,
  activity: null,
  attention: {
    kind: "user_action",
    title: "This page needs a human",
    detail: "A handoff was waiting.",
  },
  automationPaused: false,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BrowserPeek handoff attention", () => {
  it("clears the derived browser chip when the workspace has no unresolved handoff", async () => {
    const previousBridge = window.nestor;
    const browser: DesktopBrowserBridge = {
      passwords: {
        list: vi.fn(),
        save: vi.fn(),
        dismiss: vi.fn(),
        autofill: vi.fn(),
        delete: vi.fn(),
        importCsv: vi.fn(),
        importFromBrowser: vi.fn(),
      },
      siteIcons: {
        get: vi.fn().mockResolvedValue({ icons: {} }),
        onChanged: vi.fn().mockReturnValue(() => undefined),
      },
      addCurrentJob: vi.fn(),
      getState: vi.fn().mockResolvedValue(staleAttentionState),
      command: vi.fn().mockResolvedValue(staleAttentionState),
      setViewport: vi.fn().mockResolvedValue(undefined),
      captureActivePage: vi.fn().mockResolvedValue({ dataUrl: null }),
      listImportSources: vi.fn().mockResolvedValue({ sources: [], note: null }),
      importFromBrowser: vi.fn().mockResolvedValue({
        status: "cancelled",
        cookieCount: 0,
        siteCount: 0,
        message: "Cancelled.",
      }),
      onStateChanged: vi.fn().mockReturnValue(() => undefined),
      onFocusAddress: vi.fn().mockReturnValue(() => undefined),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser },
    });

    const view = render(<BrowserPeek hasUnresolvedAttention />);
    expect(
      await screen.findByRole("button", {
        name: /This page needs a human/,
      }),
    ).toBeTruthy();

    view.rerender(<BrowserPeek hasUnresolvedAttention={false} />);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Job Finder browser.*Ready/i }),
      ).toBeTruthy(),
    );
    expect(screen.queryByLabelText(/This page needs a human/)).toBeNull();

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: previousBridge,
    });
  });
});

it("saves the exact current tab from the visible Add this job action", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const previous = window.nestor;
  let finishAdd!: (value: {
    jobId: string;
    title: string;
    company: string;
    planName: string;
    warning?: string;
  }) => void;
  const addCurrentJob = vi.fn(
    () =>
      new Promise((resolve) => {
        finishAdd = resolve;
      }),
  );
  const saved = {
    jobId: "17",
    title: "Designer",
    company: "Example Studio",
    planName: "Design",
    warning:
      "Job Finder could not read the full description from the application link.",
  };
  const runJobs = vi.fn().mockResolvedValue({ moved: 1, moveId: 3 });
  const state: DesktopBrowserState = {
    ...staleAttentionState,
    phase: "ready",
    attention: null,
    presentation: "peek",
    activeTabId: "chosen",
    tabs: [
      {
        id: "chosen",
        title: "Designer",
        url: "https://jobs.example.test/one",
        loading: false,
        canGoBack: false,
        canGoForward: false,
      },
    ],
  };
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      jobs: { run: runJobs },
      browser: {
        addCurrentJob,
        getState: vi.fn().mockResolvedValue(state),
        command: vi.fn().mockResolvedValue(state),
        setViewport: vi.fn().mockResolvedValue(undefined),
        captureActivePage: vi.fn().mockResolvedValue({ dataUrl: null }),
        onStateChanged: () => () => undefined,
        onFocusAddress: () => () => undefined,
      },
    },
  });
  try {
    render(<BrowserPeek />);
    fireEvent.click(
      await screen.findByRole("button", { name: "More browser actions" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Add this job" }));
    await waitFor(() =>
      expect(addCurrentJob).toHaveBeenCalledExactlyOnceWith({
        tabId: "chosen",
      }),
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Adding this job…",
    );
    finishAdd(saved);
    await screen.findByText(
      `Saved Designer at Example Studio. ${saved.warning}`,
    );
    expect(screen.getByRole("status").textContent).toContain("Shortlist");
    fireEvent.click(screen.getByRole("button", { name: "Shortlist" }));
    await waitFor(() =>
      expect(runJobs).toHaveBeenCalledWith("move_jobs", {
        selection: { ids: [17] },
        to: "shortlisted",
      }),
    );
    await screen.findByText("Designer at Example Studio added to Shortlisted.");
    addCurrentJob.mockImplementationOnce(() =>
      Promise.reject(
        new Error(
          "Error invoking remote method 'browser:add-job': Error: This job listing has been taken down.",
        ),
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "More browser actions" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Add this job" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "This job listing has been taken down.",
      ),
    );
  } finally {
    cleanup();
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: previous,
    });
    vi.unstubAllGlobals();
  }
});

it("shows a dismissible recording prompt for an unbound send without blocking browser input", async () => {
  const previous = window.nestor;
  const onRecordSend = vi.fn();
  const command = vi.fn().mockResolvedValue(staleAttentionState);
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      browser: {
        getState: vi.fn().mockResolvedValue({
          ...staleAttentionState,
          attention: null,
          unboundSendNotice: { id: "send_notice", tabId: "general" },
        }),
        command,
        setViewport: vi.fn().mockResolvedValue(undefined),
        onStateChanged: vi.fn().mockReturnValue(() => undefined),
        onFocusAddress: vi.fn().mockReturnValue(() => undefined),
      },
    },
  });
  try {
    render(
      <ToastProvider>
        <BrowserPeek onRecordSend={onRecordSend} />
      </ToastProvider>,
    );
    expect(
      await screen.findByText("This page is not linked to an application"),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Record it in Applications" }),
    );
    expect(onRecordSend).toHaveBeenCalledOnce();
    expect(command).toHaveBeenCalledWith({ type: "minimize" });
    expect(command).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "stop" }),
    );
  } finally {
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: previous,
    });
  }
});

function peekBridge(state: DesktopBrowserState) {
  let listener: ((next: DesktopBrowserState) => void) | null = null;
  const command = vi.fn().mockResolvedValue(state);
  return {
    command,
    emit: (next: DesktopBrowserState) => listener?.(next),
    browser: {
      getState: vi.fn().mockResolvedValue(state),
      command,
      setViewport: vi.fn().mockResolvedValue(undefined),
      captureActivePage: vi.fn().mockResolvedValue({ dataUrl: null }),
      listImportSources: vi.fn().mockResolvedValue({ sources: [], note: null }),
      onStateChanged: (next: (value: DesktopBrowserState) => void) => {
        listener = next;
        return () => undefined;
      },
      onFocusAddress: () => () => undefined,
    },
  };
}

const openPage: DesktopBrowserState = {
  ...staleAttentionState,
  phase: "ready",
  attention: null,
  presentation: "peek",
  activeTabId: "form",
  tabs: [
    {
      id: "form",
      title: "Apply · Lantern Services",
      url: "http://127.0.0.1:47950/lever/apply/7",
      loading: false,
      canGoBack: false,
      canGoForward: false,
    },
  ],
};

it("offers Google sign-in on the welcome screen before cookie import", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const previous = window.nestor;
  const peek = peekBridge({
    ...openPage,
    tabs: [{ ...openPage.tabs[0]!, url: "about:blank", title: "" }],
  });
  peek.browser.listImportSources.mockResolvedValue({
    sources: [
      {
        id: "chrome-synthetic",
        browser: "chrome",
        browserLabel: "Chrome",
        profileLabel: "Default",
        supported: true,
        note: null,
      },
    ],
    note: null,
  });
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: { browser: peek.browser },
  });
  try {
    render(<BrowserPeek />);
    expect(
      await screen.findByText("Cookie import skips Google sign-ins."),
    ).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Import cookies from Chrome" }),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to Google here" }),
    );
    await waitFor(() =>
      expect(peek.command).toHaveBeenCalledExactlyOnceWith({
        type: "navigate",
        url: "https://accounts.google.com/",
      }),
    );
    expect(
      screen.queryByRole("heading", { name: "Import browser cookies" }),
    ).toBeNull();
  } finally {
    cleanup();
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: previous,
    });
    vi.unstubAllGlobals();
  }
});

it("offers a manual browser fallback without retrying or resuming verification", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const previous = window.nestor;
  const peek = peekBridge(openPage);
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: { browser: peek.browser },
  });
  try {
    render(<BrowserPeek />);
    fireEvent.click(
      await screen.findByRole("button", { name: "More browser actions" }),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open in my browser" }),
    );
    await screen.findByText(
      /Nestor cannot observe or continue work in that browser/,
    );
    expect(peek.command).toHaveBeenCalledExactlyOnceWith({
      type: "open_in_browser",
    });
  } finally {
    cleanup();
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: previous,
    });
    vi.unstubAllGlobals();
  }
});

describe("BrowserPeek after the person's own Send", () => {
  it("says the application was sent and links to it, without an empty browser grabbing focus", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const peek = peekBridge(openPage);
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: peek.browser },
    });
    const onOpenApplication = vi.fn();
    try {
      render(
        <ToastProvider>
          <BrowserPeek onOpenApplication={onOpenApplication} />
        </ToastProvider>,
      );
      await screen.findByRole("dialog");
      // The sent form's tab closes while the peek is still open: the page
      // goes blank, and the address bar must not take focus by itself.
      act(() =>
        peek.emit({
          ...openPage,
          revision: 6,
          tabs: [],
          activeTabId: null,
          sentNotice: {
            id: "sent_1",
            applicationId: 3,
            jobId: 42,
            company: "Lantern Services",
            title: "Backend Engineer",
          },
        }),
      );
      expect(
        await screen.findByText("Sent: Backend Engineer at Lantern Services"),
      ).toBeTruthy();
      expect(screen.getByText("Moved to Applied.")).toBeTruthy();
      expect(document.activeElement).not.toBe(
        screen.getByRole("textbox", { name: "Website address" }),
      );
      // One Escape hides the empty browser.
      fireEvent.keyDown(
        screen.getByRole("textbox", { name: "Website address" }),
        { key: "Escape" },
      );
      expect(peek.command).toHaveBeenCalledWith({ type: "minimize" });
      peek.command.mockClear();
      fireEvent.click(
        screen.getByRole("button", { name: "Open in Applications" }),
      );
      expect(onOpenApplication).toHaveBeenCalledWith(42);
      expect(peek.command).toHaveBeenCalledWith({ type: "minimize" });
    } finally {
      cleanup();
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
      vi.unstubAllGlobals();
    }
  });

  it("focuses the address bar when the person opens an empty browser, and one Escape hides it", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const peek = peekBridge({ ...openPage, tabs: [], activeTabId: null });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: peek.browser },
    });
    try {
      render(<BrowserPeek />);
      const address = await screen.findByRole("textbox", {
        name: "Website address",
      });
      await waitFor(() => expect(document.activeElement).toBe(address));
      fireEvent.keyDown(address, { key: "Escape" });
      expect(peek.command).toHaveBeenCalledExactlyOnceWith({
        type: "minimize",
      });
    } finally {
      cleanup();
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
      vi.unstubAllGlobals();
    }
  });
});

describe("BrowserPeek during a walk through sign-ins", () => {
  afterEach(() => workThrough.reset());

  it("shows where the walk is, checks a site on Done and pauses when hidden", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const peek = peekBridge(openPage);
    const needsYou = vi.fn().mockResolvedValue(true);
    const jobs = vi.fn((name: string) =>
      Promise.resolve(
        name === "retry_source"
          ? { search: { id: "search_1", state: "running" }, sources: [] }
          : { rows: [], nextCursor: null, total: 0 },
      ),
    );
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        browser: peek.browser,
        needsYou: { run: needsYou },
        jobs: { run: jobs, onSearchStatus: () => () => undefined },
      },
    });
    const site = (id: number, label: string) => ({
      id,
      kind: "site" as const,
      label,
      taskIds: [id],
      sources: [{ id: id * 10, url: `https://${label}.example.test/jobs` }],
    });
    try {
      render(<BrowserPeek />);
      // Needs you's sign-in tab carries its own "then Retry" banner.
      act(() =>
        peek.emit({
          ...openPage,
          revision: 5,
          phase: "needs_you",
          attention: {
            kind: "sign_in",
            title: "Sign in to continue: scale-853",
            detail:
              "Finish sign-in or verification here, then Retry in Needs you.",
          },
        }),
      );
      act(() => workThrough.start([site(1, "scale-853"), site(2, "orbit")]));
      expect(needsYou).toHaveBeenCalledWith("open_need", { id: 1 });
      const bar = () =>
        document.querySelector("[data-browser-walk]")?.textContent ?? "";
      await waitFor(() => expect(bar()).toContain("scale-853 · 1 of 2"));
      // The walk's bar replaces it rather than contradicting Done.
      expect(screen.queryByText(/then Retry in Needs you/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Done, next site" }));
      await waitFor(() =>
        expect(jobs).toHaveBeenCalledWith("retry_source", { id: 10 }),
      );
      expect(needsYou).toHaveBeenCalledWith("open_need", { id: 2 });
      expect(bar()).toContain("orbit · 2 of 2");
      act(() =>
        peek.emit({ ...openPage, revision: 9, presentation: "minimized" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      // Hiding the browser paused the walk: reopened, it waits for Continue.
      act(() => peek.emit({ ...openPage, revision: 10 }));
      await screen.findByRole("dialog");
      expect(bar()).toBe("");
      act(() => workThrough.resume());
      expect(bar()).toContain("orbit · 2 of 2");
      fireEvent.click(screen.getByRole("button", { name: "Skip" }));
      expect(bar()).toBe("");
      expect(peek.command).toHaveBeenCalledWith({ type: "minimize" });
    } finally {
      cleanup();
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
      vi.unstubAllGlobals();
    }
  });
});

it("names each import row by its browser and profile, and offers Google sign-in after an import", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const previous = window.nestor;
  const state: DesktopBrowserState = {
    ...staleAttentionState,
    phase: "ready",
    attention: null,
    presentation: "peek",
  };
  const note = "macOS asks once for Keychain access to read browser cookies.";
  const sources = ["Ebrar", "James"].map((profileLabel) => ({
    id: `chrome-${profileLabel}`,
    browser: "chrome" as const,
    browserLabel: "Google Chrome",
    profileLabel,
    supported: true,
    note,
  }));
  const command = vi.fn().mockResolvedValue(state);
  const importFromBrowser = vi.fn().mockResolvedValue({
    status: "imported",
    cookieCount: 3,
    siteCount: 2,
    message: "Copied 3 cookies for 2 sites from Google Chrome.",
    googleSignInNotice:
      "Google cookies stay in Google Chrome to protect any Google sign-in you’ve already made in Nestor. If Google asks you to sign in again, do it in Nestor’s browser.",
    counts: {
      found: 407,
      expired: 380,
      partitioned: 12,
      invalid: 1,
      lockedToBrowser: 0,
      unsupportedEncryption: 0,
      couldNotDecrypt: 4,
      googleCookies: 5,
      existingSessions: 2,
      refused: 0,
    },
  });
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      browser: {
        getState: vi.fn().mockResolvedValue(state),
        command,
        setViewport: vi.fn().mockResolvedValue(undefined),
        captureActivePage: vi.fn().mockResolvedValue({ dataUrl: null }),
        listImportSources: vi.fn().mockResolvedValue({ sources, note: null }),
        importFromBrowser,
        siteIcons: {
          get: vi.fn().mockResolvedValue({ icons: {} }),
          onChanged: vi.fn().mockReturnValue(() => undefined),
        },
        onStateChanged: () => () => undefined,
        onFocusAddress: () => () => undefined,
      },
    },
  });
  try {
    render(<BrowserPeek />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: /Import cookies from Google Chrome/,
      }),
    );
    const row = await screen.findByRole("button", {
      name: /Google Chrome\s*Ebrar/,
    });
    expect(
      screen.getByRole("button", { name: /Google Chrome\s*James/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: note })).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(row);
    // Google and its button lead; what came over and the counts follow.
    const notice = await screen.findByRole("heading", {
      name: "Google sign-in in Nestor",
    });
    const signIn = screen.getByRole("button", {
      name: "Sign in to Google here",
    });
    const copied = screen.getByText(/Copied 3 cookies for 2 sites/);
    expect(notice.compareDocumentPosition(signIn)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(signIn.compareDocumentPosition(copied)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // Each reason a cookie stayed behind is its own line, none lumped.
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Not copied: 404 of 407");
    const lines = within(status)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(lines).toEqual([
      "380had already expired, so nothing is lost",
      "12were scoped to an embedded site or a separate browser context",
      "1has a site address Nestor’s browser can’t use",
      "4couldn’t be unlocked",
      "5are Google cookies kept in the other browser",
      "2already existed in Nestor and were kept so your current sign-ins stay intact",
    ]);
    expect(
      screen.getByRole("heading", { name: "Import browser cookies" }),
    ).toBeTruthy();
    expect(screen.getByText(/This copies cookies only/)).toBeTruthy();
    fireEvent.click(signIn);
    await waitFor(() =>
      expect(command).toHaveBeenCalledWith({
        type: "navigate",
        url: "https://accounts.google.com/",
      }),
    );
    // A blank browser loads it in place; no extra tab.
    expect(command).not.toHaveBeenCalledWith({ type: "new_tab" });
  } finally {
    cleanup();
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: previous,
    });
    vi.unstubAllGlobals();
  }
});

describe("BrowserPeek Done — check now handback bar", () => {
  it("resumes held automation before checking matching Needs you tasks (including scope.siteOrigin) and keeps Done — check now reachable", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const callOrder: string[] = [];
    const peek = peekBridge({
      ...openPage,
      phase: "needs_you",
      automationPaused: false,
      attention: {
        kind: "challenge",
        title: "Solve security check",
        detail: "Complete the challenge on this page so Nestor can continue.",
      },
    });
    peek.command.mockImplementation((cmd: { type: string }) => {
      callOrder.push(`browser:${cmd.type}`);
      return Promise.resolve({
        ...openPage,
        phase: "needs_you",
        attention: {
          kind: "challenge",
          title: "Solve security check",
          detail: "Complete the challenge on this page so Nestor can continue.",
        },
      });
    });
    const needsYouRun = vi.fn((name: string, input: unknown) => {
      if (name === "list_needs_you") {
        const kind = (input as { kind?: string }).kind;
        if (kind === "captcha") {
          return Promise.resolve({
            rows: [
              {
                id: 11,
                kind: "captcha",
                key: "cap:11",
                scope: { country: "", siteOrigin: "http://127.0.0.1:47950" },
                prompt: "Solve security check",
                input: "text",
                options: [],
                openedAt: "2026-12-09T10:00:00.000Z",
              },
            ],
            counts: { total: 1, questions: 0, signIn: 0, captcha: 1, mfa: 0, other: 0 },
            nextCursor: null,
            total: 1,
          });
        }
        return Promise.resolve({
          rows: [],
          counts: { total: 0, questions: 0, signIn: 0, captcha: 0, mfa: 0, other: 0 },
          nextCursor: null,
          total: 0,
        });
      }
      if (name === "check_need") {
        callOrder.push(`check_need:${(input as { id: number }).id}`);
        expect(input).toEqual({ id: 11 });
        return Promise.resolve(true);
      }
      return Promise.resolve(false);
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        browser: peek.browser,
        needsYou: { run: needsYouRun },
      },
    });
    try {
      render(<BrowserPeek hasUnresolvedAttention />);
      const doneButton = await screen.findByRole("button", {
        name: "Done — check now",
      });
      expect(doneButton.hasAttribute("data-browser-done-check-now")).toBe(true);
      fireEvent.click(doneButton);
      await waitFor(() => {
        expect(needsYouRun).toHaveBeenCalledWith("list_needs_you", {
          kind: "captcha",
          limit: 50,
        });
        expect(needsYouRun).toHaveBeenCalledWith("check_need", { id: 11 });
      });
      // `resume` runs BEFORE `check_need` so held tabs are reclaimed first.
      expect(callOrder.indexOf("browser:resume")).toBeGreaterThanOrEqual(0);
      expect(callOrder.indexOf("browser:resume")).toBeLessThan(
        callOrder.indexOf("check_need:11"),
      );
      expect(
        await screen.findByText("Checked — waiting applications are continuing."),
      ).toBeTruthy();
      // Button stays 1-click reachable even while feedback text is shown.
      expect(
        screen.getByRole("button", { name: "Done — check now" }),
      ).toBeTruthy();
    } finally {
      cleanup();
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
      vi.unstubAllGlobals();
    }
  });

  it("retries matching site sign-in tasks and does not blast unrelated sites when multiple open tasks do not match", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const peek = peekBridge({
      ...openPage,
      phase: "needs_you",
      automationPaused: true,
      attention: {
        kind: "sign_in",
        title: "Sign in to continue",
        detail: "Sign in on this page, then let Nestor check now.",
      },
    });
    const needsYouRun = vi.fn((name: string, input: unknown) => {
      if (name === "list_needs_you") {
        const kind = (input as { kind?: string }).kind;
        if (kind === "sign_in") {
          return Promise.resolve({
            rows: [
              {
                id: 21,
                kind: "sign_in",
                key: "src:21",
                scope: { country: "", siteOrigin: "http://127.0.0.1:47950" },
                prompt: "Sign in to job board",
                input: "text",
                options: [],
                openedAt: "2026-12-09T10:00:00.000Z",
                source: {
                  id: 9,
                  label: "Replica Board",
                  url: "http://127.0.0.1:47950/jobs",
                },
              },
              {
                id: 22,
                kind: "sign_in",
                key: "src:22",
                scope: { country: "", siteOrigin: "https://other-site.example.test" },
                prompt: "Sign in to unrelated board",
                input: "text",
                options: [],
                openedAt: "2026-12-09T10:00:00.000Z",
                source: {
                  id: 10,
                  label: "Other Board",
                  url: "https://other-site.example.test/jobs",
                },
              },
            ],
            counts: { total: 2, questions: 0, signIn: 2, captcha: 0, mfa: 0, other: 0 },
            nextCursor: null,
            total: 2,
          });
        }
        return Promise.resolve({
          rows: [],
          counts: { total: 0, questions: 0, signIn: 0, captcha: 0, mfa: 0, other: 0 },
          nextCursor: null,
          total: 0,
        });
      }
      return Promise.resolve(true);
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        browser: peek.browser,
        needsYou: { run: needsYouRun },
      },
    });
    try {
      render(<BrowserPeek hasUnresolvedAttention />);
      const doneButton = await screen.findByRole("button", {
        name: "Done — check now",
      });
      fireEvent.click(doneButton);
      await waitFor(() => {
        expect(peek.command).toHaveBeenCalledWith({ type: "resume" });
        expect(needsYouRun).toHaveBeenCalledWith("retry_need", { id: 21 });
      });
      // Unrelated site task must not be blasted.
      expect(needsYouRun).not.toHaveBeenCalledWith("retry_need", { id: 22 });
    } finally {
      cleanup();
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
      vi.unstubAllGlobals();
    }
  });
});
