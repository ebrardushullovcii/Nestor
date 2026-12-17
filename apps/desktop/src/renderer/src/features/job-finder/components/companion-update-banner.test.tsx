// @vitest-environment jsdom

import type {
  CompanionLaunchProfileInput,
  CompanionLaunchResult,
  CompanionPairedBrowser,
  CompanionStatus,
} from "@nestor/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompanionUpdateBanner } from "./companion-update-banner";

const OUT_OF_DATE =
  "Nestor Companion in Chrome is out of date — reload it in Chrome so handoffs and manual submits work properly.";

function browser(
  overrides: Partial<CompanionPairedBrowser> = {},
): CompanionPairedBrowser {
  return {
    id: "browser-1",
    name: "Chrome — Personal",
    browserFamily: "chrome",
    profileDirectory: "Default",
    profileLabel: "Personal",
    connected: true,
    extensionVersion: "1.0.0",
    extensionBuildId: "old-build",
    protocolCompatible: true,
    updateRequired: false,
    updateReason: null,
    pairedAt: "2026-12-17T09:00:00.000Z",
    lastSeenAt: "2026-12-17T09:30:00.000Z",
    activeTabCount: 0,
    ...overrides,
  };
}

function status(pairedBrowsers: CompanionPairedBrowser[]): CompanionStatus {
  return {
    relayRunning: true,
    relayPort: 41_000,
    extensionAvailable: true,
    expectedExtensionBuildId: "new-build",
    pairing: null,
    pairedBrowsers,
    detectedProfiles: [],
    pinnedBrowserId: null,
    pinnedBrowserOnline: false,
  };
}

let getStatus: ReturnType<typeof vi.fn<() => Promise<CompanionStatus>>>;
let launchProfile: ReturnType<
  typeof vi.fn<
    (input: CompanionLaunchProfileInput) => Promise<CompanionLaunchResult>
  >
>;
let listeners: Array<(next: CompanionStatus) => void>;
const unsubscribe = vi.fn();

function installCompanion(initial: CompanionStatus) {
  getStatus = vi.fn(() => Promise.resolve(initial));
  launchProfile = vi.fn(() =>
    Promise.resolve({ launched: true, detail: "Opened." }),
  );
  Object.assign(window, {
    nestor: {
      browser: {
        companion: {
          getStatus,
          launchProfile,
          onStatusChanged: (listener: (next: CompanionStatus) => void) => {
            listeners.push(listener);
            return unsubscribe;
          },
        },
      },
    },
  });
}

function push(next: CompanionStatus) {
  act(() => {
    for (const listener of listeners) listener(next);
  });
}

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.hash}`}</p>;
}

function renderBanner() {
  return render(
    <MemoryRouter initialEntries={["/job-finder/home"]}>
      <CompanionUpdateBanner />
      <Routes>
        <Route element={<Where />} path="*" />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  listeners = [];
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  Object.assign(window, { nestor: undefined });
  vi.clearAllMocks();
});

describe("CompanionUpdateBanner", () => {
  it("renders nothing without the companion bridge", () => {
    Object.assign(window, { nestor: { jobFinder: {} } });
    const { container } = renderBanner();
    expect(container.querySelector("[data-companion-update-banner]")).toBeNull();
  });

  it("stays hidden while every connected browser runs the current Companion", async () => {
    installCompanion(status([browser()]));
    const { container } = renderBanner();
    await waitFor(() => expect(getStatus).toHaveBeenCalledTimes(1));
    expect(container.querySelector("[data-companion-update-banner]")).toBeNull();
  });

  it("says in plain words that the Companion needs a reload, and opens the extensions page for that browser", async () => {
    installCompanion(status([browser({ updateRequired: true })]));
    renderBanner();

    expect(await screen.findByText(OUT_OF_DATE)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open extensions" }));
    await waitFor(() =>
      expect(launchProfile).toHaveBeenCalledExactlyOnceWith({
        browserId: "browser-1",
        openExtensionsPage: true,
      }),
    );
    expect(screen.queryByText(/Couldn’t open/u)).toBeNull();
  });

  it("shows for a browser whose Companion speaks an older protocol, named for its browser", async () => {
    installCompanion(
      status([browser({ browserFamily: "brave", protocolCompatible: false })]),
    );
    renderBanner();
    expect(
      await screen.findByText(
        "Nestor Companion in Brave is out of date — reload it in Brave so handoffs and manual submits work properly.",
      ),
    ).toBeTruthy();
  });

  it("ignores an out-of-date browser that is closed", async () => {
    installCompanion(
      status([browser({ updateRequired: true, connected: false })]),
    );
    const { container } = renderBanner();
    await waitFor(() => expect(getStatus).toHaveBeenCalledTimes(1));
    expect(container.querySelector("[data-companion-update-banner]")).toBeNull();
  });

  it("goes to the browser connection in Settings", async () => {
    installCompanion(status([browser({ updateRequired: true })]));
    renderBanner();
    await screen.findByText(OUT_OF_DATE);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByTestId("where").textContent).toBe(
      "/job-finder/settings#settings-app-device",
    );
  });

  it("says what to do by hand when the browser could not be opened", async () => {
    installCompanion(status([browser({ updateRequired: true })]));
    launchProfile.mockResolvedValueOnce({ launched: false, detail: "No." });
    renderBanner();
    await screen.findByText(OUT_OF_DATE);
    fireEvent.click(screen.getByRole("button", { name: "Open extensions" }));
    expect(
      await screen.findByText(
        "Couldn’t open Chrome. Open its extensions page yourself and click Reload on Nestor Companion.",
      ),
    ).toBeTruthy();
  });

  it("appears and clears live as the Companion reports in", async () => {
    installCompanion(status([browser()]));
    renderBanner();
    await waitFor(() => expect(getStatus).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(OUT_OF_DATE)).toBeNull();

    push(status([browser({ updateRequired: true })]));
    expect(screen.getByText(OUT_OF_DATE)).toBeTruthy();

    push(status([browser()]));
    expect(screen.queryByText(OUT_OF_DATE)).toBeNull();
  });

  it("stays dismissed for the session until the Companion is current, then shows for a later mismatch", async () => {
    installCompanion(status([browser({ updateRequired: true })]));
    const view = renderBanner();
    await screen.findByText(OUT_OF_DATE);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Dismiss the Nestor Companion update message",
      }),
    );
    expect(screen.queryByText(OUT_OF_DATE)).toBeNull();

    // Another screen mounts the banner again: still dismissed.
    view.unmount();
    expect(unsubscribe).toHaveBeenCalled();
    listeners = [];
    renderBanner();
    await waitFor(() => expect(getStatus).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(OUT_OF_DATE)).toBeNull();

    // Reloaded in the browser: the dismissal ends with the mismatch.
    push(status([browser()]));
    expect(window.sessionStorage.length).toBe(0);
    push(status([browser({ updateRequired: true })]));
    expect(screen.getByText(OUT_OF_DATE)).toBeTruthy();
  });
});
