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

import { BrowserPeek, sameCollapsedBrowserState } from "./browser-peek";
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

it("announces a resolved site sign-in once, ignoring an old result on startup", async () => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  const previous = window.nestor;
  const peek = peekBridge({
    ...openPage,
    sourceAccessNotice: { id: "old", site: "Yesterday" },
  });
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: { browser: peek.browser },
  });
  try {
    render(<ToastProvider><BrowserPeek /></ToastProvider>);
    await screen.findByRole("dialog");
    expect(screen.queryByText(/can read Yesterday/)).toBeNull();
    const restored = { ...openPage, sourceAccessNotice: { id: "new", site: "Lighthouse" } };
    act(() => peek.emit({ ...restored, revision: 6 }));
    const result = await screen.findByText("Nestor can read Lighthouse again");
    expect(result.closest("[data-browser-access-result]")).toBeTruthy();
    act(() => peek.emit({ ...restored, revision: 7 }));
    expect(screen.getAllByText("Sign-in cleared from Needs you.")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss sign-in result" }));
    act(() => peek.emit({ ...restored, revision: 8 }));
    expect(screen.queryByText("Nestor can read Lighthouse again")).toBeNull();
    act(() => peek.emit({
      ...openPage, revision: 9, presentation: "minimized",
      sourceAccessNotice: { id: "second", site: "Another site" },
    }));
    const toast = await screen.findByText("Nestor can read Another site again");
    expect(toast.closest("[data-toast]")).toBeTruthy();
  } finally {
    Object.defineProperty(window, "nestor", { configurable: true, value: previous });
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
    const copied = screen.getByText(/Copied 3 cookies across 2 sites/);
    expect(screen.queryByText(/Copied 3 cookies for 2 sites/)).toBeNull();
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

describe("BrowserPeek application check results", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function setup(paused = false) {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const bound = {
      ...openPage,
      phase: "needs_you",
      automationPaused: paused,
      attention: {
        kind: "challenge",
        title: "Engineer · Lantern",
        detail: "Verify your account",
        handoff: { id: 78, source: false, applicationId: 24 },
      },
      tabs: [...openPage.tabs, { ...openPage.tabs[0]!, id: "other" }],
    } satisfies DesktopBrowserState;
    const peek = peekBridge(bound);
    const row = { id: 24, jobId: 51, state: "needs_you", submittedAt: null };
    const need = {
      applications: [{ id: 12, jobId: 90, state: "running" }, row],
    };
    const run = vi.fn(
      (name: string): Promise<unknown> =>
        Promise.resolve(name === "get_need" ? need : true),
    );
    const applicationsForJobs = vi
      .fn()
      .mockResolvedValue([{ ...row, state: "running" }]);
    let changed!: (event: { ids: number[] | null }) => void;
    const onApplicationsChange = vi.fn((listener: typeof changed) => {
      changed = listener;
      return () => undefined;
    });
    vi.stubGlobal("nestor", {
      browser: peek.browser,
      needsYou: { run },
      jobFinder: { applicationsForJobs, onApplicationsChange },
    });
    const open = vi.fn();
    const openNeed = vi.fn();
    render(<BrowserPeek onOpenApplication={open} onOpenNeed={openNeed} />);
    const click = async () =>
      fireEvent.click(
        await screen.findByRole("button", { name: "Check again" }),
      );
    const update = (ids: number[] | null = [51]) => act(() => changed({ ids }));
    const reclaimed = { ...openPage, tabs: bound.tabs, revision: 6 };
    return {
      ...peek,
      click,
      open,
      openNeed,
      run,
      applicationsForJobs,
      row,
      need,
      bound,
      reclaimed,
      update,
    };
  }

  it("keeps the exact form through a shared task clearing, then minimizes before opening the job", async () => {
    const f = setup(true);
    const done = deferred<boolean>();
    f.run.mockResolvedValueOnce(f.need).mockReturnValueOnce(done.promise);
    await f.click();
    await waitFor(() =>
      expect(f.run).toHaveBeenCalledWith("check_need", { id: 78 }),
    );
    expect(f.command).toHaveBeenCalledExactlyOnceWith({
      type: "resume",
      preserveHeldTabs: true,
    });
    act(() => f.emit(f.reclaimed));
    expect(screen.getByText("Checking application…")).toBeTruthy();
    expect(screen.queryByText("Check again")).toBeNull();
    done.resolve(true);
    await waitFor(() =>
      expect(f.applicationsForJobs).toHaveBeenCalledExactlyOnceWith({
        jobIds: [51],
      }),
    );
    expect(screen.queryByText("Application submitted")).toBeNull();
    f.update([90]);
    expect(f.applicationsForJobs).toHaveBeenCalledOnce();
    const late = deferred<unknown>();
    f.applicationsForJobs
      .mockReturnValueOnce(late.promise)
      .mockResolvedValue([{ ...f.row, state: "ready" }]);
    f.update();
    f.update(null);
    await screen.findByText("Ready to review");
    await act(async () => {
      late.resolve([{ ...f.row, state: "running" }]);
      await late.promise;
    });
    expect(
      screen.getByRole("status").getAttribute("data-browser-application-check"),
    ).toBe("24");
    const minimized = deferred<DesktopBrowserState>();
    f.command.mockReturnValueOnce(minimized.promise);
    fireEvent.click(screen.getByRole("button", { name: "Review application" }));
    expect(f.command).toHaveBeenLastCalledWith({ type: "minimize" });
    expect(f.open).not.toHaveBeenCalled();
    minimized.resolve({
      ...f.reclaimed,
      revision: 7,
      presentation: "minimized",
    });
    await waitFor(() => expect(f.open).toHaveBeenCalledExactlyOnceWith(51));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(f.run.mock.calls).toEqual([
      ["get_need", { id: 78 }],
      ["check_need", { id: 78 }],
    ]);
  });

  it("keeps the source check distinct from the person's sign-in and reports another failed attempt", async () => {
    const f = setup();
    const attention = {
      kind: "sign_in" as const,
      title: "Sign in",
      detail: "Finish signing in here.",
      handoff: { id: 89, source: true },
    };
    const source = {
      ...f.bound,
      revision: 6,
      attention,
      tabs: f.bound.tabs.map((tab) => ({ ...tab, title: "Site login" })),
    };
    act(() => f.emit(source));
    f.run.mockResolvedValueOnce(true);
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(f.run).toHaveBeenCalledWith("retry_need", { id: 89 }));
    act(() =>
      f.emit({
        ...source,
        revision: 7,
        attention: {
          ...attention,
          title: "Checking access",
          handoff: { ...attention.handoff, checkingSourceId: 42 },
        },
        tabs: [source.tabs[0]!, { ...source.tabs[1]!, checkingSite: "Lighthouse" }],
      }),
    );
    expect(screen.getAllByRole("tab", { name: "Site login" })).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "Checking Lighthouse" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Checking…" }).hasAttribute("disabled")).toBe(true);
    act(() => f.emit({
      ...source,
      revision: 8,
      attention: { ...attention, detail: "This site still needs you to sign in." },
    }));
    expect(screen.getByText(/still needs you to sign in/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check again" }).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText(/Checking this site/)).toBeNull();
  });

  it("follows only the checked tab and forgets it when the tab gets a different handoff", async () => {
    const f = setup();
    await f.click();
    await waitFor(() => expect(f.applicationsForJobs).toHaveBeenCalledOnce());
    const source = {
      ...f.bound,
      revision: 7,
      activeTabId: "other",
      attention: {
        ...f.bound.attention,
        title: "Sign in",
        handoff: { id: 89, source: true },
      },
    };
    act(() => f.emit(source));
    expect(screen.queryByText("Checking application…")).toBeNull();
    expect(screen.getByText("Check again")).toBeTruthy();
    f.applicationsForJobs.mockResolvedValue([{ ...f.row, state: "ready" }]);
    act(() => f.emit({ ...f.reclaimed, revision: 8 }));
    await screen.findByText("Ready to review");
    act(() => f.emit({ ...source, revision: 9, activeTabId: "form" }));
    expect(screen.queryByText("Review application")).toBeNull();
    act(() => f.emit({ ...f.reclaimed, revision: 10 }));
    expect(screen.queryByText("Ready to review")).toBeNull();
  });

  it("does not resume or check a stale task that now belongs only to another form", async () => {
    const f = setup(true);
    f.run.mockResolvedValueOnce({ applications: [f.need.applications[0]] });
    await f.click();
    await screen.findByText(/no longer waiting/);
    expect(f.command).not.toHaveBeenCalled();
    expect(f.run).toHaveBeenCalledExactlyOnceWith("get_need", { id: 78 });
    expect(screen.queryByText("Check again")).toBeNull();
  });

  it("keeps a queue claim pending, then lets the person retry the still-bound step", async () => {
    const f = setup();
    f.applicationsForJobs.mockResolvedValue([f.row]);
    f.run
      .mockResolvedValueOnce(f.need)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce({ ...f.need, checkPending: true });
    await f.click();
    await waitFor(() => expect(f.run).toHaveBeenCalledTimes(3));
    expect(screen.queryByText("Check again")).toBeNull();
    f.update();
    await screen.findByText(/Finish the step on this page/);
    f.run.mockRejectedValueOnce(new Error("Connection lost"));
    await f.click();
    await screen.findByText("Check again");
    expect(screen.queryByText("Application submitted")).toBeNull();
  });

  it("opens the next unanswered question for this form when the page step has finished", async () => {
    const f = setup();
    f.run.mockImplementation((name: string) => {
      if (name === "get_need")
        return Promise.resolve(f.run.mock.calls.length === 1 ? f.need : null);
      if (name === "application_needs")
        return Promise.resolve([
          { id: 100, kind: "question", parkedAt: "2026-12-01T12:00:00Z" },
          { id: 101, kind: "question", input: "text" },
        ]);
      return Promise.resolve(true);
    });
    await f.click();
    await screen.findByText("Checking application…");
    act(() => f.emit(f.reclaimed));
    f.applicationsForJobs.mockResolvedValue([f.row]);
    f.update();
    fireEvent.click(
      await screen.findByRole("button", { name: "Answer question" }),
    );
    await waitFor(() => expect(f.openNeed).toHaveBeenCalledWith(101, 24));
    expect(f.run).toHaveBeenCalledWith("application_needs", { id: 24 });
    expect(f.open).not.toHaveBeenCalled();
  });

  it("drops a late task lookup when a new handoff takes over the tab", async () => {
    const f = setup(true);
    const lookup = deferred<unknown>();
    f.run.mockReturnValueOnce(lookup.promise);
    await f.click();
    act(() =>
      f.emit({
        ...f.bound,
        revision: 7,
        attention: {
          ...f.bound.attention,
          handoff: { id: 78, source: false, applicationId: 12 },
        },
      }),
    );
    await act(async () => {
      lookup.resolve(f.need);
      await lookup.promise;
    });
    expect(f.command).not.toHaveBeenCalled();
    expect(f.run).toHaveBeenCalledOnce();
    expect(screen.getByText("Check again")).toBeTruthy();
  });

  it("never borrows status from another application when the row is missing or a read fails", async () => {
    const f = setup();
    f.applicationsForJobs
      .mockResolvedValueOnce([{ ...f.row, id: 99, state: "ready" }])
      .mockRejectedValueOnce(new Error("offline"));
    await f.click();
    await screen.findByText(/Couldn’t read the latest status/);
    f.update();
    await waitFor(() => expect(f.applicationsForJobs).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Review application")).toBeNull();
    expect(screen.queryByText("Application submitted")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss browser message" }),
    );
    expect(screen.queryByText(/Couldn’t read the latest status/)).toBeNull();
  });

  it.each([
    ["submitted", "2026-12-12T12:00:00Z", "Application submitted"],
    ["submitted", null, "Couldn’t read the latest status"],
    ["uncertain", null, "Submission unconfirmed"],
    ["failed", null, "Apply couldn’t finish"],
    ["blocked", null, "finish in your own browser"],
    ["needs_you", null, "waiting in Needs you"],
  ])(
    "reports %s with timestamp %s from Apply alone",
    async (state, submittedAt, text) => {
      const f = setup();
      f.applicationsForJobs.mockResolvedValue([
        { ...f.row, state, submittedAt },
      ]);
      await f.click();
      act(() => f.emit(f.reclaimed));
      await screen.findByText(text, { exact: false });
      expect(screen.queryByText("Review application")).toBeNull();
      if (!submittedAt)
        expect(screen.queryByText("Application submitted")).toBeNull();
      expect(screen.getByText("View application")).toBeTruthy();
    },
  );
});

describe("BrowserPeek Check again handback bar", () => {
  it("checks the bound task after a redirect, preserves another held form and keeps a failed check retryable", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const bound = {
      ...openPage,
      phase: "needs_you",
      attention: {
        kind: "challenge",
        title: "Engineer · Lantern",
        detail: "Verify your account",
        handoff: { id: 78, source: false },
      },
      tabs: openPage.tabs.map((tab) => ({
        ...tab,
        url: "https://identity.example.test/verify",
      })),
    } satisfies DesktopBrowserState;
    const peek = peekBridge(bound);
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce({
        checkPending: true,
        applications: [{ state: "needs_you" }],
      })
      .mockResolvedValueOnce(true);
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: peek.browser, needsYou: { run } },
    });
    try {
      render(<BrowserPeek hasUnresolvedAttention={false} />);
      const done = await screen.findByRole("button", {
        name: "Check again",
      });
      expect(screen.getByText(/Engineer · Lantern/)).toBeTruthy();
      fireEvent.click(done);
      await screen.findByRole("button", { name: "Dismiss browser message" });
      expect(run).toHaveBeenCalledExactlyOnceWith("check_need", { id: 78 });
      fireEvent.click(done);
      await screen.findByText(/Nestor is checking this application/);
      expect(run.mock.calls.slice(1)).toEqual([
        ["check_need", { id: 78 }],
        ["get_need", { id: 78 }],
      ]);
      act(() =>
        peek.emit({
          ...bound,
          revision: bound.revision + 1,
          attention: {
            ...bound.attention,
            title: "Other site",
            handoff: { id: 93, source: true },
          },
        }),
      );
      expect(
        screen.queryByText(/Nestor is checking this application/),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() =>
        expect(run).toHaveBeenLastCalledWith("retry_need", { id: 93 }),
      );
      expect(peek.command).not.toHaveBeenCalledWith({ type: "resume" });
    } finally {
      cleanup();
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
      vi.unstubAllGlobals();
    }
  });

  it("resumes held automation before checking matching Needs you tasks (including scope.siteOrigin) and keeps Check again reachable", async () => {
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
            counts: {
              total: 1,
              questions: 0,
              signIn: 0,
              captcha: 1,
              mfa: 0,
              other: 0,
            },
            nextCursor: null,
            total: 1,
          });
        }
        return Promise.resolve({
          rows: [],
          counts: {
            total: 0,
            questions: 0,
            signIn: 0,
            captcha: 0,
            mfa: 0,
            other: 0,
          },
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
        name: "Check again",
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
        await screen.findByText(
          "Checked — waiting applications are continuing.",
        ),
      ).toBeTruthy();
      // Button stays 1-click reachable even while feedback text is shown.
      expect(
        screen.getByRole("button", { name: "Check again" }),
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
                scope: {
                  country: "",
                  siteOrigin: "https://other-site.example.test",
                },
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
            counts: {
              total: 2,
              questions: 0,
              signIn: 2,
              captcha: 0,
              mfa: 0,
              other: 0,
            },
            nextCursor: null,
            total: 2,
          });
        }
        return Promise.resolve({
          rows: [],
          counts: {
            total: 0,
            questions: 0,
            signIn: 0,
            captcha: 0,
            mfa: 0,
            other: 0,
          },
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
        name: "Check again",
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

describe("BrowserPeek Windows unavailable browser session import guidance", () => {
  it("explains what is available and how to proceed in Nestor's browser when all Windows profiles are disabled", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const blankState: DesktopBrowserState = {
      ...openPage,
      tabs: [{ ...openPage.tabs[0]!, url: "about:blank", title: "" }],
    };
    const peek = peekBridge(blankState);
    const passwords = {
      list: vi.fn(() =>
        Promise.resolve({ available: true, message: null, credentials: [] }),
      ),
      save: vi.fn(),
      dismiss: vi.fn(),
      autofill: vi.fn(),
      delete: vi.fn(),
      importCsv: vi.fn(),
      importFromBrowser: vi.fn(),
    };
    peek.browser.listImportSources.mockResolvedValue({
      sources: [
        {
          id: "win-chrome",
          browser: "chrome",
          browserLabel: "Google Chrome",
          profileLabel: "Default",
          supported: false,
          note: "Found 540 cookies. 540 are protected by this browser's app-bound encryption and cannot be imported.",
          passwordImport: {
            supported: false,
            note: "Found 120 saved password records; 120 are locked to this browser by app-bound encryption.",
          },
        },
        {
          id: "win-edge",
          browser: "edge",
          browserLabel: "Microsoft Edge",
          profileLabel: "Profile 1",
          supported: false,
          note: "This browser protects its cookies on Windows. You can sign in directly in Nestor.",
          passwordImport: {
            supported: false,
            note: "This browser keeps its passwords locked to itself. Export a CSV instead.",
          },
        },
      ],
      note: null,
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        browser: {
          ...peek.browser,
          passwords,
        },
      },
    });
    try {
      render(<BrowserPeek />);
      // Welcome screen explains locked cookies in plain language and hides the dead import button.
      const welcomeNote = await screen.findByText(
        /lock their cookies on this device, so sessions can’t be imported automatically/i,
      );
      expect(welcomeNote.hasAttribute("data-browser-welcome-import-note")).toBe(
        true,
      );
      expect(
        screen.queryByRole("button", { name: /Import cookies from/i }),
      ).toBeNull();

      // Opening the cookie import picker from the browser menu shows disabled rows + plain guidance.
      fireEvent.click(
        screen.getByRole("button", { name: "More browser actions" }),
      );
      fireEvent.click(
        screen.getByRole("menuitem", {
          name: /Import cookies from another browser/i,
        }),
      );

      const chromeRow = await screen.findByRole<HTMLButtonElement>("button", {
        name: /Google Chrome\s*Default · cookies unavailable for import/,
      });
      const edgeRow = screen.getByRole<HTMLButtonElement>("button", {
        name: /Microsoft Edge\s*Profile 1 · cookies unavailable for import/,
      });
      expect(chromeRow.disabled).toBe(true);
      expect(edgeRow.disabled).toBe(true);
      expect(
        screen.getByText(
          /These browsers lock their cookies on this device, so Nestor can’t import their active sign-in sessions/i,
        ),
      ).toBeTruthy();

      const guidance = document.querySelector(
        '[data-browser-import-unavailable="all"]',
      );
      expect(guidance).toBeTruthy();
      expect(guidance?.textContent).toContain(
        "How to proceed in Nestor’s browser",
      );
      expect(guidance?.textContent).toContain(
        "Open a job site or sign in to Google directly in Nestor’s browser once",
      );
      expect(guidance?.textContent).toContain("password CSV");

      // Saved passwords button opens the Saved passwords dialog directly from the unavailable state.
      fireEvent.click(
        within(guidance as HTMLElement).getByRole("button", {
          name: "Saved passwords",
        }),
      );
      expect(
        await screen.findByRole("dialog", { name: "Saved passwords" }),
      ).toBeTruthy();

      // Close Saved passwords, reopen import picker, and confirm Google sign-in routes in Nestor's browser.
      fireEvent.click(screen.getByRole("button", { name: "Close passwords" }));
      fireEvent.click(
        screen.getByRole("button", { name: "More browser actions" }),
      );
      fireEvent.click(
        screen.getByRole("menuitem", {
          name: /Import cookies from another browser/i,
        }),
      );
      const googleButton = await screen.findByRole("button", {
        name: "Sign in to Google here",
      });
      expect(
        googleButton.hasAttribute("data-browser-import-google-signin"),
      ).toBe(true);
      fireEvent.click(googleButton);
      await waitFor(() =>
        expect(peek.command).toHaveBeenCalledWith({
          type: "navigate",
          url: "https://accounts.google.com/",
        }),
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

  it("explains enabled and disabled rows together when Windows has one importable browser and one locked browser", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const blankState: DesktopBrowserState = {
      ...openPage,
      tabs: [{ ...openPage.tabs[0]!, url: "about:blank", title: "" }],
    };
    const peek = peekBridge(blankState);
    peek.browser.listImportSources.mockResolvedValue({
      sources: [
        {
          id: "win-firefox",
          browser: "firefox",
          browserLabel: "Firefox",
          profileLabel: "default-release",
          supported: true,
          note: null,
          passwordImport: {
            supported: false,
            note: "This browser keeps its passwords locked to itself. Export a CSV instead.",
          },
        },
        {
          id: "win-chrome",
          browser: "chrome",
          browserLabel: "Google Chrome",
          profileLabel: "Default",
          supported: false,
          note: "Found 300 cookies. 300 are protected by this browser's app-bound encryption.",
          passwordImport: {
            supported: true,
            note: null,
          },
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
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Import cookies from Firefox",
        }),
      );
      const firefoxRow = await screen.findByRole<HTMLButtonElement>("button", {
        name: /Firefox\s*default-release/,
      });
      const chromeRow = screen.getByRole<HTMLButtonElement>("button", {
        name: /Google Chrome\s*Default · cookies unavailable for import/,
      });
      expect(firefoxRow.disabled).toBe(false);
      expect(chromeRow.disabled).toBe(true);

      const guidance = document.querySelector(
        '[data-browser-import-unavailable="partial"]',
      );
      expect(guidance).toBeTruthy();
      expect(guidance?.textContent).toContain("For disabled browser profiles");
      expect(guidance?.textContent).toContain(
        "still import cookies from the enabled profiles above",
      );
      expect(guidance?.textContent).toContain(
        "Saved passwords are still available",
      );

      // Clicking "Open a site to sign in" closes the import picker so the person can use Nestor's address bar.
      fireEvent.click(
        within(guidance as HTMLElement).getByRole("button", {
          name: "Open a site to sign in",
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

  it("auto-resumes a bound application handoff when minimized after navigating away from the gate URL, without firing on a pure peek", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const previous = window.nestor;
    const bound = {
      ...openPage,
      phase: "needs_you",
      attention: {
        kind: "challenge",
        title: "Engineer · Lantern",
        detail: "Complete sign-in",
        handoff: { id: 88, source: false },
      },
      tabs: openPage.tabs.map((tab) => ({
        ...tab,
        url: "https://identity.example.test/login",
      })),
    } satisfies DesktopBrowserState;
    const peek = peekBridge(bound);
    const run = vi.fn().mockResolvedValue(true);
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: peek.browser, needsYou: { run } },
    });
    try {
      render(<BrowserPeek />);
      const hide = await screen.findByRole("button", { name: "Hide browser" });

      // Pure peek (URL unchanged) -> minimizing must NOT fire check_need.
      fireEvent.click(hide);
      await waitFor(() =>
        expect(peek.command).toHaveBeenCalledWith({ type: "minimize" }),
      );
      expect(run).not.toHaveBeenCalled();

      // Re-open, navigate away from /login to /application, then minimize -> auto-triggers check_need.
      act(() =>
        peek.emit({
          ...bound,
          revision: bound.revision + 1,
          presentation: "peek",
        }),
      );
      const hideAgain = await screen.findByRole("button", {
        name: "Hide browser",
      });
      act(() =>
        peek.emit({
          ...bound,
          revision: bound.revision + 2,
          presentation: "peek",
          tabs: bound.tabs.map((tab) => ({
            ...tab,
            url: "https://jobs.example.test/apply/confirmed",
          })),
        }),
      );
      fireEvent.click(hideAgain);
      await waitFor(() =>
        expect(run).toHaveBeenCalledExactlyOnceWith("check_need", { id: 88 }),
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

  it("ignores backstage tab churn while collapsed and updates immediately when badge, open-tab count, or presentation changes", () => {
    const base: DesktopBrowserState = {
      revision: 10,
      phase: "working",
      presentation: "minimized",
      activeTabId: "tab-1",
      activity: "Finding jobs",
      attention: null,
      automationPaused: false,
      tabs: [
        {
          id: "tab-1",
          title: "Search page 1",
          url: "https://boards.example.test/page/1",
          loading: true,
          canGoBack: false,
          canGoForward: false,
        },
      ],
    };
    const backstageChurn: DesktopBrowserState = {
      ...base,
      revision: 11,
      tabs: [
        {
          id: "tab-1",
          title: "Search page 2 — Senior Engineer",
          url: "https://boards.example.test/page/2",
          loading: false,
          canGoBack: true,
          canGoForward: false,
        },
      ],
    };
    expect(sameCollapsedBrowserState(base, backstageChurn)).toBe(true);

    // Changing open non-blank page count, phase, activity, or opening the sheet updates immediately.
    expect(
      sameCollapsedBrowserState(base, {
        ...base,
        revision: 12,
        tabs: [
          ...base.tabs,
          {
            id: "tab-2",
            title: "Form",
            url: "https://employer.example.test/apply",
            loading: false,
            canGoBack: false,
            canGoForward: false,
          },
        ],
      }),
    ).toBe(false);
    expect(
      sameCollapsedBrowserState(base, {
        ...base,
        revision: 13,
        phase: "needs_you",
      }),
    ).toBe(false);
    expect(
      sameCollapsedBrowserState(base, {
        ...base,
        revision: 14,
        presentation: "peek",
      }),
    ).toBe(false);
  });
});
