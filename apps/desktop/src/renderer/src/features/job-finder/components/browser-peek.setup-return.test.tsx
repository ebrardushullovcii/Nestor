// @vitest-environment jsdom
import { ToastProvider } from "@renderer/components/ui/toast";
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
  DesktopBrowserImportSource,
  DesktopBrowserState,
} from "@nestor/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BrowserPeek } from "./browser-peek";

const baseState: DesktopBrowserState = {
  revision: 4,
  phase: "ready",
  presentation: "peek",
  tabs: [],
  activeTabId: null,
  activity: null,
  attention: null,
  automationPaused: false,
};

const openFormState: DesktopBrowserState = {
  ...baseState,
  activeTabId: "form-1",
  tabs: [
    {
      id: "form-1",
      title: "Apply · Lantern Services",
      url: "https://jobs.example.test/apply/42",
      loading: false,
      canGoBack: false,
      canGoForward: false,
    },
  ],
};

function stubResizeObserver() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
}

function createSyntheticBridge(initial: DesktopBrowserState) {
  let listener: ((next: DesktopBrowserState) => void) | null = null;
  const command = vi.fn().mockResolvedValue(initial);
  const listImportSources = vi.fn().mockResolvedValue({
    sources: [] as DesktopBrowserImportSource[],
    note: null,
  });
  const importFromBrowser = vi.fn();
  const passwords = {
    list: vi.fn().mockResolvedValue({
      available: true,
      message: null,
      credentials: [],
    }),
    save: vi.fn().mockResolvedValue(undefined),
    dismiss: vi.fn().mockResolvedValue(undefined),
    autofill: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    importCsv: vi.fn(),
    importFromBrowser: vi.fn(),
  };
  return {
    command,
    listImportSources,
    importFromBrowser,
    passwords,
    emit: (next: DesktopBrowserState) => listener?.(next),
    browser: {
      passwords,
      siteIcons: {
        get: vi.fn().mockResolvedValue({ icons: {} }),
        onChanged: vi.fn().mockReturnValue(() => undefined),
      },
      addCurrentJob: vi.fn(),
      getState: vi.fn().mockResolvedValue(initial),
      command,
      setViewport: vi.fn().mockResolvedValue(undefined),
      captureActivePage: vi.fn().mockResolvedValue({ dataUrl: null }),
      listImportSources,
      importFromBrowser,
      onStateChanged: (next: (value: DesktopBrowserState) => void) => {
        listener = next;
        return () => undefined;
      },
      onFocusAddress: () => () => undefined,
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("BrowserPeek setup clarity and profile selection", () => {
  it("explains device retention, fresh sign-in limits, and hide-vs-close on welcome, and retries failed profile checks on reopen", async () => {
    stubResizeObserver();
    const previous = window.nestor;
    const bridge = createSyntheticBridge(baseState);
    bridge.listImportSources
      .mockRejectedValueOnce(new Error("profile scan busy"))
      .mockResolvedValueOnce({
        sources: [
          {
            id: "mac-chrome",
            browser: "chrome",
            browserLabel: "Google Chrome",
            profileLabel: "Work",
            supported: true,
            note: "macOS asks once for Keychain access to read browser cookies.",
            passwordImport: {
              supported: true,
              note: "macOS asks for Keychain access to read saved passwords.",
            },
          },
        ],
        note: null,
      });

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: bridge.browser },
    });

    try {
      render(<BrowserPeek />);

      // First scan error is reported plainly rather than showing a false empty/cookie-skip note.
      expect(
        await screen.findByText(/couldn’t be checked right now/i),
      ).toBeTruthy();
      expect(
        screen.queryByText("Cookie import skips Google sign-ins."),
      ).toBeNull();

      // Core device-setup summary stays visible and clear.
      const summary = document.querySelector("[data-browser-setup-summary]");
      expect(summary?.textContent).toContain("Kept on this device");
      expect(summary?.textContent).toContain(
        "when you close the browser or restart the app",
      );
      expect(summary?.textContent).toContain("May need a fresh sign-in");
      expect(summary?.textContent).toContain("Hide without losing a form");

      // Hiding and reopening retries profile detection cleanly.
      act(() =>
        bridge.emit({
          ...baseState,
          revision: 5,
          presentation: "minimized",
        }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      act(() =>
        bridge.emit({
          ...baseState,
          revision: 6,
          presentation: "peek",
        }),
      );

      expect(
        await screen.findByRole("button", {
          name: /Import cookies from Google Chrome/i,
        }),
      ).toBeTruthy();
      expect(
        screen.getByText("Cookie import skips Google sign-ins."),
      ).toBeTruthy();
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });

  it("does not show a misleading cookie-import note when no other browser profiles exist", async () => {
    stubResizeObserver();
    const previous = window.nestor;
    const bridge = createSyntheticBridge(baseState);
    bridge.listImportSources.mockResolvedValue({ sources: [], note: null });

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: bridge.browser },
    });

    try {
      render(<BrowserPeek />);
      expect(
        await screen.findByText(
          /No other browser profiles with cookies were found on this device/i,
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText("Cookie import skips Google sign-ins."),
      ).toBeNull();
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });

  it("orders selectable profiles first, shows per-profile unavailable notes, and avoids falsely blaming locks when profiles simply have no cookies", async () => {
    stubResizeObserver();
    const previous = window.nestor;
    const bridge = createSyntheticBridge(baseState);
    bridge.listImportSources.mockResolvedValue({
      sources: [
        {
          id: "chrome-empty",
          browser: "chrome",
          browserLabel: "Google Chrome",
          profileLabel: "Personal",
          supported: false,
          note: "No cookies in this profile.",
          passwordImport: { supported: true, note: null },
        },
        {
          id: "edge-locked",
          browser: "edge",
          browserLabel: "Microsoft Edge",
          profileLabel: "Default",
          supported: false,
          note: "Found 200 cookies. 200 are protected by this browser's app-bound encryption and cannot be imported.",
          passwordImport: { supported: false, note: "Locked." },
        },
        {
          id: "firefox-ready",
          browser: "firefox",
          browserLabel: "Firefox",
          profileLabel: "default-release",
          supported: true,
          note: null,
          passwordImport: { supported: false, note: "Export CSV." },
        },
      ],
      note: null,
    });

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: bridge.browser },
    });

    try {
      render(<BrowserPeek />);
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Import cookies from Firefox",
        }),
      );

      const list = await screen.findByRole("list");
      const buttons = within(list).getAllByRole<HTMLButtonElement>("button");
      expect(buttons).toHaveLength(3);
      // Selectable profile moves to the top instead of staying buried below disabled rows.
      expect(buttons[0]?.textContent).toContain("Firefox");
      expect(buttons[0]?.disabled).toBe(false);
      // Disabled profiles show their exact reason inline.
      expect(buttons[1]?.disabled).toBe(true);
      expect(buttons[1]?.textContent).toContain("No cookies in this profile.");
      expect(buttons[2]?.disabled).toBe(true);
      expect(buttons[2]?.textContent).toContain("app-bound encryption");
      // Mixed header reflects non-locked reasons rather than blaming locks for all disabled rows.
      expect(
        screen.getByText(/Unavailable profiles list why they can’t be selected/i),
      ).toBeTruthy();
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });

  it("offers View browser profiles and Saved passwords on welcome when all profiles lack importable cookies", async () => {
    stubResizeObserver();
    const previous = window.nestor;
    const bridge = createSyntheticBridge(baseState);
    bridge.listImportSources.mockResolvedValue({
      sources: [
        {
          id: "chrome-empty",
          browser: "chrome",
          browserLabel: "Google Chrome",
          profileLabel: "Default",
          supported: false,
          note: "No cookies in this profile.",
          passwordImport: { supported: true, note: null },
        },
      ],
      note: null,
    });

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: bridge.browser },
    });

    try {
      render(<BrowserPeek />);
      expect(
        await screen.findByText(
          /None of your other browser profiles have cookies ready to import right now/i,
        ),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /Import cookies from/i }),
      ).toBeNull();
      const welcome = document.querySelector(".browser-welcome") as HTMLElement;
      expect(
        within(welcome).getByRole("button", { name: "Saved passwords" }),
      ).toBeTruthy();

      fireEvent.click(
        within(welcome).getByRole("button", { name: "View browser profiles" }),
      );
      expect(
        await screen.findByText(
          /None of these browser profiles have cookies Nestor can import right now/i,
        ),
      ).toBeTruthy();
      expect(screen.getByText("No cookies in this profile.")).toBeTruthy();
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });
});

describe("BrowserPeek local import outcomes and verification guidance", () => {
  it("shows clear success summary, keeps Keychain and cookies-only notes together, and opens a new tab to verify without overwriting a form", async () => {
    stubResizeObserver();
    const previous = window.nestor;
    const bridge = createSyntheticBridge(openFormState);
    const macSource: DesktopBrowserImportSource = {
      id: "mac-chrome-work",
      browser: "chrome",
      browserLabel: "Google Chrome",
      profileLabel: "Work",
      supported: true,
      note: "macOS asks once for Keychain access to read browser cookies.",
      passwordImport: {
        supported: true,
        note: "macOS asks for Keychain access to read saved passwords.",
      },
    };
    bridge.listImportSources.mockResolvedValue({
      sources: [macSource],
      note: null,
    });
    bridge.importFromBrowser.mockResolvedValue({
      status: "imported",
      cookieCount: 12,
      siteCount: 4,
      message:
        "Copied 12 cookies for 4 sites from Google Chrome, and kept existing Nestor cookies for 1 site so your current sign-ins stay intact.",
      counts: {
        found: 20,
        expired: 3,
        partitioned: 0,
        invalid: 0,
        lockedToBrowser: 0,
        unsupportedEncryption: 0,
        couldNotDecrypt: 0,
        googleCookies: 2,
        existingSessions: 3,
        refused: 0,
      },
    });

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: bridge.browser },
    });

    try {
      render(<BrowserPeek />);
      fireEvent.click(
        await screen.findByRole("button", { name: "More browser actions" }),
      );
      fireEvent.click(
        screen.getByRole("menuitem", {
          name: /Import cookies from another browser/i,
        }),
      );

      // macOS picker shows BOTH the Keychain note and the cookies-only / Saved passwords note.
      expect(
        await screen.findByText(
          "macOS asks once for Keychain access to read browser cookies.",
        ),
      ).toBeTruthy();
      expect(
        screen.getByText(/This copies cookies only — skips Google sign-ins/i),
      ).toBeTruthy();

      fireEvent.click(
        screen.getByRole("button", { name: /Google Chrome\s*Work/ }),
      );

      const status = await screen.findByRole("status");
      expect(status.getAttribute("data-browser-import-outcome")).toBe(
        "imported",
      );
      expect(status.textContent).toContain("Import succeeded");
      expect(status.textContent).toContain("Google Chrome (Work)");
      expect(
        document.querySelector("[data-browser-import-summary]")?.textContent,
      ).toBe("Copied 12 cookies across 4 sites · 3 existing Nestor cookies kept");
      expect(status.textContent).toContain(
        "Open a job site (or reload its sign-in page) to confirm you’re signed in",
      );

      // Clicking "Open a site" while a form is open uses a new tab instead of clobbering the form.
      fireEvent.click(screen.getByRole("button", { name: "Open a site" }));
      await waitFor(() =>
        expect(bridge.command).toHaveBeenCalledWith({ type: "new_tab" }),
      );
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });

  it("distinguishes existing-sessions-kept from failure and supports retrying a cancelled Keychain import", async () => {
    stubResizeObserver();
    const previous = window.nestor;
    const bridge = createSyntheticBridge(baseState);
    const macSource: DesktopBrowserImportSource = {
      id: "mac-chrome-default",
      browser: "chrome",
      browserLabel: "Google Chrome",
      profileLabel: "Default",
      supported: true,
      note: "macOS asks once for Keychain access to read browser cookies.",
      passwordImport: { supported: true, note: null },
    };
    bridge.listImportSources.mockResolvedValue({
      sources: [macSource],
      note: null,
    });
    bridge.importFromBrowser
      .mockResolvedValueOnce({
        status: "cancelled",
        cookieCount: 0,
        siteCount: 0,
        message:
          "Keychain access was not granted, so nothing was imported from Google Chrome.",
      })
      .mockResolvedValueOnce({
        status: "imported",
        cookieCount: 0,
        siteCount: 0,
        message:
          "Kept existing Nestor cookies for 3 sites so your current sign-ins stay intact instead of overwriting them from Google Chrome.",
        counts: {
          found: 18,
          expired: 10,
          partitioned: 0,
          invalid: 0,
          lockedToBrowser: 0,
          unsupportedEncryption: 0,
          couldNotDecrypt: 0,
          googleCookies: 0,
          existingSessions: 8,
          refused: 0,
        },
      });

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: bridge.browser },
    });

    try {
      render(<BrowserPeek />);
      fireEvent.click(
        await screen.findByRole("button", {
          name: /Import cookies from Google Chrome/i,
        }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: /Google Chrome\s*Default/ }),
      );

      const cancelledStatus = await screen.findByRole("status");
      expect(cancelledStatus.getAttribute("data-browser-import-outcome")).toBe(
        "cancelled",
      );
      expect(cancelledStatus.textContent).toContain("Import cancelled");
      expect(screen.queryByText(/When a browser can’t share cookies/i)).toBeNull();
      expect(
        screen.getByText(/Try again to allow access, or sign in directly here/i),
      ).toBeTruthy();

      // Retry the same profile directly from the cancelled state.
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() =>
        expect(bridge.importFromBrowser).toHaveBeenCalledTimes(2),
      );
      expect(bridge.importFromBrowser).toHaveBeenLastCalledWith({
        sourceId: "mac-chrome-default",
      });

      const keptStatus = await screen.findByRole("status");
      expect(keptStatus.getAttribute("data-browser-import-outcome")).toBe(
        "imported",
      );
      expect(keptStatus.textContent).toContain("Existing sign-ins kept");
      expect(
        document.querySelector("[data-browser-import-summary]")?.textContent,
      ).toBe("0 new cookies needed · 8 existing Nestor cookies kept");
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });
});

describe("BrowserPeek hide, return, and close-after-sign-in clarity", () => {
  it("labels Hide explicitly, preserves open form context on the return button, and confirms sign-ins stay kept after Close browser", async () => {
    stubResizeObserver();
    const previous = window.nestor;
    const bridge = createSyntheticBridge(openFormState);
    bridge.command.mockImplementation((cmd: { type: string }) => {
      if (cmd.type === "minimize") {
        return Promise.resolve({
          ...openFormState,
          revision: 5,
          presentation: "minimized",
        });
      }
      if (cmd.type === "open") {
        return Promise.resolve({
          ...openFormState,
          revision: 6,
          presentation: "peek",
        });
      }
      if (cmd.type === "close") {
        return Promise.resolve({
          ...baseState,
          revision: 7,
          phase: "closed",
          presentation: "minimized",
          tabs: [],
          activeTabId: null,
        });
      }
      return Promise.resolve(openFormState);
    });

    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: bridge.browser },
    });

    try {
      render(
        <ToastProvider>
          <BrowserPeek />
        </ToastProvider>,
      );

      // Toolbar shows a clearly labeled Hide button rather than an unlabeled chevron.
      const hideButton = await screen.findByRole("button", {
        name: "Hide browser",
      });
      expect(hideButton.textContent).toBe("Hide");
      expect(hideButton.getAttribute("title")).toContain(
        "keeps open tabs, forms, and agent activity",
      );

      // Hiding minimizes instead of closing, and the header Browser trigger explains the kept open tab.
      fireEvent.click(hideButton);
      await waitFor(() =>
        expect(bridge.command).toHaveBeenCalledWith({ type: "minimize" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      const trigger = screen.getByRole("button", {
        name: /Open the Job Finder browser · Ready · 1 open tab kept — click to return without losing your form/i,
      });
      expect(trigger.getAttribute("title")).toContain(
        "1 open tab kept — click to return without losing your form",
      );

      // Returning from the Browser trigger reopens the kept form tab.
      fireEvent.click(trigger);
      await waitFor(() =>
        expect(bridge.command).toHaveBeenCalledWith({ type: "open" }),
      );
      await screen.findByRole("dialog");

      // Menu contrasts Close browser against Hide before the user clicks Close.
      fireEvent.click(
        screen.getByRole("button", { name: "More browser actions" }),
      );
      expect(
        screen.getByText(
          /Closes tabs and unsaved forms and stops the agent\. Sign-ins and saved passwords stay on this device\. Use Hide to keep a form open\./i,
        ),
      ).toBeTruthy();

      // Closing confirms sign-ins stay kept and offers Reopen the Job Finder browser.
      fireEvent.click(screen.getByRole("menuitem", { name: "Close browser" }));
      await waitFor(() =>
        expect(bridge.command).toHaveBeenCalledWith({ type: "close" }),
      );
      expect(
        await screen.findByText("Job Finder browser closed"),
      ).toBeTruthy();
      expect(
        screen.getByText(
          /Tabs closed\. Your sign-ins and saved passwords stay on this device\. Use Hide next time to keep a form open\./i,
        ),
      ).toBeTruthy();

      fireEvent.click(
        screen.getByRole("button", { name: "Reopen the Job Finder browser" }),
      );
      await waitFor(() =>
        expect(bridge.command).toHaveBeenLastCalledWith({ type: "open" }),
      );
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });

  it("keeps the left-rail sidebar interactive in peek mode and minimizes on route change", async () => {
    stubResizeObserver();
    const previous = window.nestor;
    const peekState: DesktopBrowserState = {
      ...openFormState,
      revision: 10,
      presentation: "peek",
    };
    const bridge = createSyntheticBridge(peekState);
    bridge.command.mockImplementation((cmd: { type: string }) => {
      if (cmd.type === "minimize") {
        return Promise.resolve({
          ...peekState,
          revision: 11,
          presentation: "minimized",
        });
      }
      return Promise.resolve(peekState);
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { browser: bridge.browser },
    });

    try {
      const view = render(
        <ToastProvider>
          <aside data-job-finder-sidebar>
            <button type="button">Applications</button>
          </aside>
          <header data-job-finder-shell-header />
          <div data-job-finder-shell-content />
          <BrowserPeek routeKey="/job-finder/discovery" />
        </ToastProvider>,
      );

      await screen.findByRole("dialog");
      const sidebar = document.querySelector<HTMLElement>(
        "[data-job-finder-sidebar]",
      )!;
      const content = document.querySelector<HTMLElement>(
        "[data-job-finder-shell-content]",
      )!;
      expect(Boolean(sidebar.inert)).toBe(false);
      expect(content.inert).toBe(true);

      // Navigating to another screen automatically yields the open Browser Peek sheet.
      view.rerender(
        <ToastProvider>
          <aside data-job-finder-sidebar>
            <button type="button">Applications</button>
          </aside>
          <header data-job-finder-shell-header />
          <div data-job-finder-shell-content />
          <BrowserPeek routeKey="/job-finder/applications" />
        </ToastProvider>,
      );

      await waitFor(() =>
        expect(bridge.command).toHaveBeenCalledWith({ type: "minimize" }),
      );
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });
});
