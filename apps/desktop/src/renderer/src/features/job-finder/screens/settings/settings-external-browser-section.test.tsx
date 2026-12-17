// @vitest-environment jsdom

import type {
  BrowserCompanionBridge,
  CompanionPairedBrowser,
  CompanionStatus,
  DetectedExternalBrowserProfile,
  JobFinderSettings,
} from "@nestor/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsAppDeviceSection } from "./settings-app-device-section";
import { SettingsExternalBrowserSection } from "./settings-external-browser-section";

function settings(
  overrides: Partial<JobFinderSettings> = {},
): JobFinderSettings {
  return {
    resumeFormat: "pdf",
    resumeTemplateId: "classic_ats",
    fontPreset: "inter_requisite",
    appearanceTheme: "system",
    humanReviewRequired: true,
    allowAutoSubmitOverride: false,
    ...overrides,
  } as JobFinderSettings;
}

const PERSONAL: DetectedExternalBrowserProfile = {
  key: "chrome:Default",
  family: "chrome",
  browserLabel: "Google Chrome",
  profileDirectory: "Default",
  profileLabel: "Personal",
  isDefaultSystemBrowser: false,
  launchSupported: true,
};
const WORK: DetectedExternalBrowserProfile = {
  ...PERSONAL,
  key: "chrome:Profile 1",
  profileDirectory: "Profile 1",
  profileLabel: "Nordry",
};
const HELIUM: DetectedExternalBrowserProfile = {
  key: "helium:Default",
  family: "helium",
  browserLabel: "Helium",
  profileDirectory: "Default",
  profileLabel: "Default",
  isDefaultSystemBrowser: true,
  launchSupported: true,
};

function pairedBrowser(
  overrides: Partial<CompanionPairedBrowser> = {},
): CompanionPairedBrowser {
  return {
    id: "browser-1",
    name: "Google Chrome — Nordry",
    browserFamily: "chrome",
    profileDirectory: "Profile 1",
    profileLabel: "Nordry",
    connected: true,
    extensionVersion: "1.0.0",
    protocolCompatible: true,
    pairedAt: "2026-12-16T09:00:00.000Z",
    lastSeenAt: "2026-12-16T09:05:00.000Z",
    activeTabCount: 0,
    ...overrides,
  };
}

function companionStatus(
  overrides: Partial<CompanionStatus> = {},
): CompanionStatus {
  return {
    relayRunning: true,
    relayPort: 19978,
    extensionAvailable: true,
    pairing: null,
    pairedBrowsers: [],
    detectedProfiles: [PERSONAL, WORK, HELIUM],
    pinnedBrowserId: null,
    pinnedBrowserOnline: false,
    ...overrides,
  };
}

type Listener = (status: CompanionStatus) => void;

function installCompanion(initial: CompanionStatus) {
  const listeners = new Set<Listener>();
  const companion = {
    getStatus: vi.fn().mockResolvedValue(initial),
    startPairing: vi.fn(),
    cancelPairing: vi.fn(),
    launchProfile: vi
      .fn()
      .mockResolvedValue({ launched: true, detail: "opened" }),
    pinBrowser: vi.fn(),
    unpairBrowser: vi.fn(),
    testConnection: vi.fn(),
    revealExtensionFolder: vi
      .fn()
      .mockResolvedValue({ launched: true, detail: "opened" }),
    onStatusChanged: vi.fn((listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  } satisfies Record<keyof BrowserCompanionBridge, unknown>;
  (window as unknown as { nestor: unknown }).nestor = {
    browser: { companion },
  };
  const emit = (status: CompanionStatus) =>
    act(() => {
      for (const listener of listeners) listener(status);
    });
  return { companion, emit, listeners };
}

function renderSection(
  overrides: Partial<JobFinderSettings> = {},
  onUpdateWorkspaceBehavior = vi.fn().mockResolvedValue(true),
) {
  render(
    <SettingsExternalBrowserSection
      onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
      settings={settings(overrides)}
    />,
  );
  return { onUpdateWorkspaceBehavior };
}

const JARGON =
  /\b(CDP|WebSocket|MV3|ECDH|relay|Playwright|daemon|DevTools protocol)\b/iu;

const writeText = vi.fn().mockResolvedValue(undefined);

describe("Settings: where applications run", () => {
  beforeEach(() => {
    Object.assign(navigator, { clipboard: { writeText } });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
    delete (window as unknown as { nestor?: unknown }).nestor;
  });

  it("saves each of the three modes as soon as it is picked", async () => {
    installCompanion(companionStatus());
    const { onUpdateWorkspaceBehavior } = renderSection();
    const group = screen.getByRole("group", {
      name: "Where searches and applications run",
    });
    const builtIn = within(group).getByRole("button", {
      name: /Built-in browser only/u,
    });
    expect(builtIn.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(
      within(group).getByRole("button", {
        name: /Built-in first, switch on issues/u,
      }),
    );
    expect(onUpdateWorkspaceBehavior).toHaveBeenLastCalledWith({
      externalBrowser: { mode: "auto_switch_on_issue" },
    });
    fireEvent.click(
      within(group).getByRole("button", { name: /Always use my browser/u }),
    );
    expect(onUpdateWorkspaceBehavior).toHaveBeenLastCalledWith({
      externalBrowser: { mode: "always_external" },
    });
    fireEvent.click(builtIn);
    expect(onUpdateWorkspaceBehavior).toHaveBeenLastCalledWith({
      externalBrowser: { mode: "built_in_only" },
    });
    await waitFor(() =>
      expect(builtIn.getAttribute("aria-pressed")).toBe("true"),
    );
    expect(screen.getByText("Recommended once connected")).toBeTruthy();
  });

  it("goes back to the saved mode and says so when the save fails", async () => {
    installCompanion(companionStatus());
    renderSection(
      { externalBrowser: { mode: "always_external" } as never },
      vi.fn().mockResolvedValue(false),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Built-in browser only/u }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: /Always use my browser/u })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(screen.getByRole("alert").textContent).toMatch(/was not saved/u);
  });

  it("lists browsers and profiles, saves the pick and hints at the daily browser", async () => {
    installCompanion(companionStatus());
    const { onUpdateWorkspaceBehavior } = renderSection();
    const picker = await screen.findByRole<HTMLSelectElement>("combobox", {
      name: "Your browser",
    });
    const labels = [...picker.options].map((option) => option.textContent);
    expect(labels).toEqual([
      "Choose a browser…",
      "Google Chrome — Personal",
      "Google Chrome — Nordry",
      "Helium — Default (Daily browser)",
    ]);
    expect(screen.queryByTestId("external-browser-daily-hint")).toBeNull();

    fireEvent.change(picker, { target: { value: WORK.key } });
    expect(onUpdateWorkspaceBehavior).toHaveBeenLastCalledWith({
      externalBrowser: {
        preferredFamily: "chrome",
        preferredProfileDirectory: "Profile 1",
        preferredProfileLabel: "Google Chrome — Nordry",
      },
    });
    expect(screen.queryByTestId("external-browser-daily-hint")).toBeNull();

    fireEvent.change(picker, { target: { value: HELIUM.key } });
    expect(
      screen.getByTestId("external-browser-daily-hint").textContent,
    ).toMatch(
      /daily default browser — Nestor tabs will open in the background/u,
    );
  });

  it("shows the saved profile as selected", async () => {
    installCompanion(companionStatus());
    renderSection({
      externalBrowser: {
        mode: "always_external",
        preferredFamily: "helium",
        preferredProfileDirectory: "Default",
      } as never,
    });
    const picker = await screen.findByRole<HTMLSelectElement>("combobox", {
      name: "Your browser",
    });
    expect(picker.value).toBe(HELIUM.key);
    expect(screen.getByTestId("external-browser-daily-hint")).toBeTruthy();
  });

  it("connects a browser: code, copy, live update to Connected", async () => {
    const { companion, emit } = installCompanion(companionStatus());
    const pairing = {
      code: "7KQ2-M9XD",
      expiresAt: "2026-12-16T10:10:00.000Z",
      targetProfileKey: WORK.key,
      targetProfileLabel: "Google Chrome — Nordry",
    };
    companion.startPairing.mockResolvedValue(companionStatus({ pairing }));
    const browser = pairedBrowser();
    companion.pinBrowser.mockResolvedValue(
      companionStatus({
        pairedBrowsers: [browser],
        pinnedBrowserId: browser.id,
        pinnedBrowserOnline: true,
      }),
    );
    const { onUpdateWorkspaceBehavior } = renderSection();
    expect(await screen.findByText("Not connected yet")).toBeTruthy();

    fireEvent.change(screen.getByRole("combobox", { name: "Your browser" }), {
      target: { value: WORK.key },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Connect selected browser" }),
    );
    expect(companion.startPairing).toHaveBeenCalledWith({
      profileKey: WORK.key,
    });
    const code = await screen.findByRole("status", { name: "Connection code" });
    expect(code.textContent).toBe("7KQ2-M9XD");

    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith("7KQ2-M9XD");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Open extensions page" }),
    );
    expect(companion.launchProfile).toHaveBeenCalledWith({
      profileKey: WORK.key,
      openExtensionsPage: true,
    });
    expect(
      await screen.findByText("Opened your browser's extensions page."),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Open extension folder" }),
    );
    expect(companion.revealExtensionFolder).toHaveBeenCalled();
    expect(
      await screen.findByText("Opened the Nestor extension folder."),
    ).toBeTruthy();

    // The extension finishes connecting: the card updates without a reload
    // and the first browser becomes the one in use.
    emit(companionStatus({ pairedBrowsers: [browser] }));
    await waitFor(() =>
      expect(companion.pinBrowser).toHaveBeenCalledWith({
        browserId: browser.id,
      }),
    );
    expect(onUpdateWorkspaceBehavior).toHaveBeenLastCalledWith({
      externalBrowser: { pinnedBrowserId: browser.id },
    });
    expect(await screen.findByText(`Connected · ${browser.name}`)).toBeTruthy();
    expect(screen.queryByTestId("external-browser-pairing")).toBeNull();
    expect(screen.getByText(`${browser.name} is connected.`)).toBeTruthy();
  });

  it("prefers the desktop preload clipboard bridge when copying a pairing code", async () => {
    const pairing = {
      code: "Z9X8-C7V6",
      expiresAt: "2026-12-16T10:10:00.000Z",
      targetProfileKey: null,
      targetProfileLabel: null,
    };
    installCompanion(companionStatus({ pairing }));
    const writeClipboardText = vi.fn().mockResolvedValue({ copied: true });
    (
      window as unknown as {
        nestor: {
          browser: unknown;
          jobFinder?: { writeClipboardText: typeof writeClipboardText };
        };
      }
    ).nestor.jobFinder = { writeClipboardText };
    const navWrite = vi
      .fn()
      .mockRejectedValue(new DOMException("Write permission denied", "NotAllowedError"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: navWrite },
    });
    renderSection();
    fireEvent.click(await screen.findByRole("button", { name: "Copy code" }));
    expect(writeClipboardText).toHaveBeenCalledWith("Z9X8-C7V6");
    expect(navWrite).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("cancels a connection in progress", async () => {
    const pairing = {
      code: "AAAA-BBBB",
      expiresAt: "2026-12-16T10:10:00.000Z",
      targetProfileKey: null,
      targetProfileLabel: null,
    };
    const { companion } = installCompanion(companionStatus({ pairing }));
    companion.cancelPairing.mockResolvedValue(companionStatus());
    renderSection();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(companion.cancelPairing).toHaveBeenCalled();
    expect(await screen.findByText("Connection canceled.")).toBeTruthy();
    expect(screen.queryByTestId("external-browser-pairing")).toBeNull();
  });

  it("offers to open the chosen browser when it is closed", async () => {
    const browser = pairedBrowser({ connected: false });
    const { companion } = installCompanion(
      companionStatus({
        pairedBrowsers: [browser],
        pinnedBrowserId: browser.id,
        pinnedBrowserOnline: false,
      }),
    );
    renderSection();
    expect(await screen.findByText("Pinned browser closed")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Open pinned browser" }),
    );
    expect(companion.launchProfile).toHaveBeenCalledWith({
      browserId: browser.id,
    });
    expect(await screen.findByText(`Opening ${browser.name}…`)).toBeTruthy();
  });

  it("tests a connected browser and shows how fast it answered", async () => {
    const browser = pairedBrowser();
    const { companion } = installCompanion(
      companionStatus({
        pairedBrowsers: [browser],
        pinnedBrowserId: browser.id,
        pinnedBrowserOnline: true,
      }),
    );
    companion.testConnection
      .mockResolvedValueOnce({ ok: true, detail: "pong", latencyMs: 41.6 })
      .mockResolvedValueOnce({ ok: false, detail: "timeout", latencyMs: null });
    renderSection();
    fireEvent.click(
      await screen.findByRole("button", { name: `Test ${browser.name}` }),
    );
    expect(companion.testConnection).toHaveBeenCalledWith({
      browserId: browser.id,
    });
    expect(
      (await screen.findByTestId(`external-browser-test-${browser.id}`))
        .textContent,
    ).toMatch(/Working · answered in 42 ms/u);

    fireEvent.click(
      screen.getByRole("button", { name: `Test ${browser.name}` }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId(`external-browser-test-${browser.id}`).textContent,
      ).toMatch(/No answer/u),
    );
  });

  it("switches to another connected browser and disconnects one", async () => {
    const first = pairedBrowser();
    const second = pairedBrowser({ id: "browser-2", name: "Helium — Default" });
    const { companion } = installCompanion(
      companionStatus({
        pairedBrowsers: [first, second],
        pinnedBrowserId: first.id,
        pinnedBrowserOnline: true,
      }),
    );
    companion.pinBrowser.mockResolvedValue(
      companionStatus({
        pairedBrowsers: [first, second],
        pinnedBrowserId: second.id,
        pinnedBrowserOnline: true,
      }),
    );
    companion.unpairBrowser.mockResolvedValue(
      companionStatus({
        pairedBrowsers: [first],
        pinnedBrowserId: null,
        pinnedBrowserOnline: false,
      }),
    );
    const { onUpdateWorkspaceBehavior } = renderSection({
      externalBrowser: { pinnedBrowserId: first.id } as never,
    });

    fireEvent.click(
      await screen.findByRole("button", {
        name: `Use this browser: ${second.name}`,
      }),
    );
    expect(companion.pinBrowser).toHaveBeenCalledWith({ browserId: second.id });
    expect(
      await screen.findByText(`Nestor will use ${second.name}.`),
    ).toBeTruthy();
    expect(onUpdateWorkspaceBehavior).toHaveBeenLastCalledWith({
      externalBrowser: { pinnedBrowserId: second.id },
    });
    expect(screen.getByText(`Connected · ${second.name}`)).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: `Disconnect ${second.name}` }),
    );
    expect(companion.unpairBrowser).toHaveBeenCalledWith({
      browserId: second.id,
    });
    expect(
      await screen.findByText(`${second.name} is disconnected.`),
    ).toBeTruthy();
    expect(onUpdateWorkspaceBehavior).toHaveBeenLastCalledWith({
      externalBrowser: { pinnedBrowserId: null },
    });
    expect(
      screen.queryByRole("button", { name: `Test ${second.name}` }),
    ).toBeNull();
  });

  it("stops listening for changes when it closes", async () => {
    const { listeners } = installCompanion(companionStatus());
    renderSection();
    await screen.findByText("Not connected yet");
    expect(listeners.size).toBe(1);
    cleanup();
    expect(listeners.size).toBe(0);
  });

  it("uses plain words everywhere", async () => {
    const pairing = {
      code: "AAAA-BBBB",
      expiresAt: "2026-12-16T10:10:00.000Z",
      targetProfileKey: null,
      targetProfileLabel: null,
    };
    installCompanion(
      companionStatus({
        pairing,
        pairedBrowsers: [
          pairedBrowser({
            protocolCompatible: false,
            updateRequired: true,
            updateReason: "The loaded Nestor Companion build is out of date.",
          }),
        ],
      }),
    );
    const { container } = render(
      <SettingsExternalBrowserSection
        onUpdateWorkspaceBehavior={vi.fn()}
        settings={settings()}
      />,
    );
    await screen.findByTestId("external-browser-pairing");
    expect(container.textContent ?? "").not.toMatch(JARGON);
  });

  it("shows an actionable Reload Nestor Companion warning when updateRequired is true and clears it once reloaded", async () => {
    const outdated = pairedBrowser({
      extensionBuildId: "deadbeefcafebabe",
      updateRequired: true,
      updateReason: "The loaded Nestor Companion build is out of date.",
    });
    const { companion, emit } = installCompanion(
      companionStatus({
        expectedExtensionBuildId: "0123456789abcdef",
        pairedBrowsers: [outdated],
        pinnedBrowserId: outdated.id,
        pinnedBrowserOnline: true,
      }),
    );
    renderSection();

    const callout = await screen.findByTestId(
      `external-browser-update-${outdated.id}`,
    );
    expect(callout.textContent).toContain(
      "Nestor Companion in Chrome is out of date.",
    );
    expect(callout.textContent).toContain(
      "Open chrome://extensions, find Nestor Companion, and click the Reload icon so manual submits and live handoffs work properly.",
    );

    fireEvent.click(
      within(callout).getByRole("button", { name: "Open extensions page" }),
    );
    expect(companion.launchProfile).toHaveBeenCalledWith({
      browserId: outdated.id,
      openExtensionsPage: true,
    });
    expect(
      await screen.findByText("Opened your browser's extensions page."),
    ).toBeTruthy();

    fireEvent.click(
      within(callout).getByRole("button", { name: "Copy chrome://extensions" }),
    );
    expect(writeText).toHaveBeenCalledWith("chrome://extensions");
    expect(
      await within(callout).findByRole("button", {
        name: "Copied chrome://extensions",
      }),
    ).toBeTruthy();

    fireEvent.click(
      within(callout).getByRole("button", { name: "Open extension folder" }),
    );
    expect(companion.revealExtensionFolder).toHaveBeenCalled();
    expect(
      await screen.findByText("Opened the Nestor extension folder."),
    ).toBeTruthy();

    // Once the user reloads Nestor Companion, the live status update clears the warning.
    emit(
      companionStatus({
        expectedExtensionBuildId: "0123456789abcdef",
        pairedBrowsers: [
          pairedBrowser({
            extensionBuildId: "0123456789abcdef",
            capabilities: ["personSend.watch"],
            updateRequired: false,
            updateReason: null,
          }),
        ],
        pinnedBrowserId: outdated.id,
        pinnedBrowserOnline: true,
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByTestId(`external-browser-update-${outdated.id}`),
      ).toBeNull(),
    );
  });

  it("renders inside App & device without the companion and never crashes", () => {
    render(
      <SettingsAppDeviceSection
        onUpdateAppearanceTheme={vi.fn()}
        onUpdateWorkspaceBehavior={vi.fn()}
        settings={settings()}
      />,
    );
    expect(
      screen.getByRole("group", { name: "Where searches and applications run" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/isn't available in this copy of Nestor yet/u),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Connect selected browser" }),
    ).toBeNull();
  });
});
