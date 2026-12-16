// @vitest-environment jsdom

import { act } from "react";
import type {
  AppearanceTheme,
  ApplicationCrmSettings,
  JobFinderSettings,
  UpdateAiBehaviorInput,
  UpdateApplicationDefaultsInput,
  UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import { JobFinderSettingsSchema } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  Link,
  MemoryRouter,
  RouterProvider,
  createMemoryRouter,
} from "react-router-dom";
import type {
  AiProviderControlState,
  AiUsageSummary,
  DesktopAiBridge,
} from "@nestor/contracts";
import {
  getJobFinderWindowCloseConfirmation,
  resetJobFinderWindowCloseGuardForTests,
} from "@renderer/pages/job-finder-window-close-guard";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  getStickyBottomChromeGapPx,
  SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_CANCEL_CLASS,
  SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_PX,
} from "../../lib/job-finder-shell-gutters";
import { SettingsScreen } from "./settings-screen";

/** Tailwind's spacing scale: one step is 4px. */
const TAILWIND_SPACING_STEP_PX = 4;

const globalActScope = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean;
};

beforeAll(() => {
  globalActScope.IS_REACT_ACT_ENVIRONMENT = true;
});

const APPLICATION_AUTHORITY_LABEL = "Applying";

function parseSettings(
  overrides: Partial<JobFinderSettings> = {},
): JobFinderSettings {
  return JobFinderSettingsSchema.parse({
    allowAutoSubmitOverride: false,
    appearanceTheme: "dark",
    fontPreset: "inter_requisite",
    humanReviewRequired: true,
    resumeFormat: "pdf",
    resumeTemplateId: "classic_ats",
    ...overrides,
  });
}

function createCallbacks() {
  return {
    onResetWorkspace: vi.fn(),
    onUpdateAppearanceTheme: vi.fn<
      (theme: AppearanceTheme) => Promise<boolean>
    >(() => Promise.resolve(true)),
    onUpdateApplicationDefaults: vi.fn<
      (input: UpdateApplicationDefaultsInput) => Promise<boolean>
    >(() => Promise.resolve(true)),
    onUpdateTrackerCrm: vi.fn<
      (crm: ApplicationCrmSettings) => Promise<boolean>
    >(() => Promise.resolve(true)),
    onUpdateWorkspaceBehavior: vi.fn<
      (input: UpdateWorkspaceBehaviorInput) => Promise<boolean>
    >(() => Promise.resolve(true)),
    onUpdateAiBehavior: vi.fn<
      (
        input: UpdateAiBehaviorInput,
        options?: { undo?: () => void },
      ) => Promise<boolean>
    >(() => Promise.resolve(true)),
  };
}

type Callbacks = ReturnType<typeof createCallbacks>;

function renderScreen(settings: JobFinderSettings, callbacks: Callbacks) {
  return render(
    <MemoryRouter>
      <SettingsScreen
        availableResumeTemplates={[]}
        browser={null}
        onResetWorkspace={callbacks.onResetWorkspace}
        onUpdateAiBehavior={(input, options) =>
          callbacks.onUpdateAiBehavior(input, options)
        }
        onUpdateAppearanceTheme={(theme) =>
          callbacks.onUpdateAppearanceTheme(theme)
        }
        onUpdateApplicationDefaults={(input) =>
          callbacks.onUpdateApplicationDefaults(input)
        }
        onUpdateWorkspaceBehavior={(input) =>
          callbacks.onUpdateWorkspaceBehavior(input)
        }
        settings={settings}
      />
    </MemoryRouter>,
  );
}

const unsavedBar = () =>
  document.querySelector<HTMLElement>("[data-settings-unsaved-bar]");

describe("Settings section nav is real navigation", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("names the sections in plain language and explains private passwords and emailed codes", () => {
    renderScreen(parseSettings(), createCallbacks());

    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(
      within(nav).getByRole("link", { name: APPLICATION_AUTHORITY_LABEL }),
    ).toBeTruthy();
    expect(
      within(nav).queryByRole("link", { name: "Browser & saved jobs" }),
    ).toBeNull();

    const authority = screen.getByRole("region", {
      name: APPLICATION_AUTHORITY_LABEL,
    });
    expect(
      within(authority).getAllByText(/follows your browser permissions/i)
        .length,
    ).toBeTruthy();
    expect(
      within(authority).getAllByText(
        /vault stores and types passwords privately/i,
      ).length,
    ).toBeTruthy();
    expect(
      within(authority).getAllByText(
        /read emailed verification codes in your signed-in mailbox/i,
      ).length,
    ).toBeTruthy();
    expect(
      within(authority).queryByRole("button", { name: /submit/i }),
    ).toBeNull();
  });
});

describe("Settings save ownership", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows no save button in a section with nothing to save", () => {
    renderScreen(parseSettings(), createCallbacks());

    for (const label of ["App & device", "AI behavior", "Resume look"]) {
      const region = screen.getByRole("region", { name: label });
      expect(region.querySelector("[data-settings-save-state]")).toBeNull();
      expect(
        within(region).queryByRole("button", { name: /^Save / }),
      ).toBeNull();
    }
  });

  it("saves an AI behavior choice at once, with an Undo for the toast and no reminder", async () => {
    const callbacks = createCallbacks();
    renderScreen(parseSettings(), callbacks);

    const region = screen.getByRole("region", { name: "AI behavior" });
    const replies = within(region).getByRole("radiogroup", {
      name: "How much the assistant suggests",
    });
    fireEvent.click(
      within(replies)
        .getAllByRole("radio")
        .find((radio) => radio.getAttribute("aria-checked") !== "true")!,
    );

    expect(callbacks.onUpdateAiBehavior).toHaveBeenCalledTimes(1);
    expect(callbacks.onUpdateAiBehavior).toHaveBeenCalledWith(
      expect.objectContaining({ aiBehavior: expect.any(Object) as unknown }),
      { undo: expect.any(Function) as unknown },
    );
    await waitFor(() =>
      expect(within(region).getByText(/AI behavior saved/)).toBeTruthy(),
    );
    expect(
      within(region).queryByRole("button", { name: "Save AI behavior" }),
    ).toBeNull();
    expect(unsavedBar()).toBeNull();
  });

  it("names a section in the save reminder only while it owes a save, and the bar commits only it", async () => {
    const callbacks = createCallbacks();
    callbacks.onUpdateAiBehavior.mockResolvedValueOnce(false);
    renderScreen(parseSettings(), callbacks);

    expect(unsavedBar()).toBeNull();

    const ai = screen.getByRole("region", { name: "AI behavior" });
    const replies = within(ai).getByRole("radiogroup", {
      name: "How much the assistant suggests",
    });
    fireEvent.click(
      within(replies)
        .getAllByRole("radio")
        .find((radio) => radio.getAttribute("aria-checked") !== "true")!,
    );

    // The choice saved at once and failed: now it is outstanding.
    await waitFor(() => expect(unsavedBar()).not.toBeNull());
    const bar = unsavedBar();
    expect(bar?.getAttribute("data-settings-unsaved-count")).toBe("1");
    expect(bar?.textContent).toContain("Unsaved changes in AI behavior.");

    // The bar is pinned inside the viewport, so the commit never drifts
    // thousands of pixels away from the control it commits.
    expect(bar?.className).toContain("sticky");
    expect(bar?.className).toContain("bottom-3");

    fireEvent.click(
      within(bar as HTMLElement).getByRole("button", {
        name: "Save AI behavior",
      }),
    );

    await waitFor(() =>
      expect(callbacks.onUpdateAiBehavior).toHaveBeenCalledTimes(2),
    );
    expect(callbacks.onUpdateWorkspaceBehavior).not.toHaveBeenCalled();
    expect(callbacks.onUpdateApplicationDefaults).not.toHaveBeenCalled();

    await waitFor(() => expect(unsavedBar()).toBeNull());
  });
});

describe("Settings appearance preview", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    delete document.documentElement.dataset.theme;
  });

  it("applies and saves the theme on click", async () => {
    const callbacks = createCallbacks();
    renderScreen(parseSettings({ appearanceTheme: "dark" }), callbacks);

    const appDevice = screen.getByRole("region", { name: "App & device" });
    fireEvent.click(within(appDevice).getByRole("button", { name: "Light" }));

    // The click itself shows the theme and saves it; there is no separate
    // Save appearance press.
    expect(document.documentElement.dataset.theme).toBe("light");
    await waitFor(() =>
      expect(callbacks.onUpdateAppearanceTheme).toHaveBeenCalledWith("light"),
    );
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("reverts the preview when the save does not commit", async () => {
    const callbacks = createCallbacks();
    callbacks.onUpdateAppearanceTheme.mockResolvedValueOnce(false);
    renderScreen(parseSettings({ appearanceTheme: "dark" }), callbacks);

    const appDevice = screen.getByRole("region", { name: "App & device" });
    fireEvent.click(within(appDevice).getByRole("button", { name: "Light" }));

    // A failed save leaves the app wearing what is actually persisted.
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("dark"),
    );
    expect(
      within(appDevice).getByRole<HTMLButtonElement>("button", {
        name: "Retry appearance",
      }).disabled,
    ).toBe(false);
  });

  it("puts the saved theme back when the screen is left before its save lands", () => {
    const callbacks = createCallbacks();
    callbacks.onUpdateAppearanceTheme.mockReturnValueOnce(
      new Promise<boolean>(() => undefined),
    );
    const view = renderScreen(
      parseSettings({ appearanceTheme: "dark" }),
      callbacks,
    );

    const appDevice = screen.getByRole("region", { name: "App & device" });
    fireEvent.click(within(appDevice).getByRole("button", { name: "Light" }));
    expect(document.documentElement.dataset.theme).toBe("light");

    act(() => {
      view.unmount();
    });

    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});

describe("Settings save bar reaches the window bottom", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  /** `pb-8` -> 32, `-mb-10` -> -40. Absent -> 0. */
  function readSpacingPx(className: string, property: "mb" | "pb"): number {
    const match = new RegExp(`(?:^|\\s)(-?)${property}-(\\d+)(?:\\s|$)`).exec(
      ` ${className} `,
    );

    if (!match) {
      return 0;
    }

    return (
      Number(match[2]) * TAILWIND_SPACING_STEP_PX * (match[1] === "-" ? -1 : 1)
    );
  }

  it("keeps the dirty reminder compact and inside the settings scroll region", () => {
    // The bar is `sticky bottom-0`, and a sticky box is clamped to its
    // containing block. The shell's own `pb-10` on the scrolling `<main>` and
    // the route's former trailing `pb-8` both ended that block above the
    // window, so the bar came to rest 40px up with the page's own template
    // card rendering under and below it. Neither may return.
    const callbacks = createCallbacks();
    callbacks.onUpdateAppearanceTheme.mockImplementation(
      () => new Promise(() => undefined),
    );
    renderScreen(parseSettings(), callbacks);
    fireEvent.click(
      within(screen.getByRole("region", { name: "App & device" })).getByRole(
        "button",
        { name: "Light" },
      ),
    );

    const bar = unsavedBar();
    expect(bar?.className).toContain("sticky");
    expect(bar?.className).toContain("bottom-3");
    expect(bar?.className).toContain("max-w-3xl");

    const root = bar?.parentElement;
    expect(root?.tagName).toBe("SECTION");
    expect(root?.className).toContain(
      SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_CANCEL_CLASS,
    );

    const routeBottomMarginPx = readSpacingPx(root?.className ?? "", "mb");
    const routeTrailingPaddingPx = readSpacingPx(root?.className ?? "", "pb");

    expect(routeBottomMarginPx).toBe(-SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_PX);
    expect(
      getStickyBottomChromeGapPx({
        routeBottomMarginPx,
        routeTrailingPaddingPx,
        scrollOwnerBottomPaddingPx: SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_PX,
      }),
    ).toBe(0);

    // The bar is the last thing in the route: anything after it is content the
    // bar cannot cover at the end of the scroll.
    expect(root?.lastElementChild).toBe(bar);
  });

  it("reports the pre-fix layout as a gap the page renders through", () => {
    // The exact geometry the r15 capture measured: the bar's bottom edge 40px
    // above a 920px window while live cards kept painting to y=920.
    expect(
      getStickyBottomChromeGapPx({
        routeBottomMarginPx: 0,
        routeTrailingPaddingPx: 0,
        scrollOwnerBottomPaddingPx: SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_PX,
      }),
    ).toBe(SHELL_SCROLLING_ROUTE_BOTTOM_GUTTER_PX);
  });
});

function makeAiProviderState(): AiProviderControlState {
  return {
    settings: {
      configuredInApp: false,
      providerId: "opencode_go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "responses",
      model: "muse-ember-1.1-free",
      reasoningEffort: "high",
      stageOverrides: {},
      updatedAt: null,
    },
    effective: {
      providerId: "opencode_go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiMode: "responses",
      model: "muse-ember-1.1-free",
      reasoningEffort: "high",
      source: "default",
      hasApiKey: false,
      keySource: "none",
      maskedKey: null,
    },
    encryptionAvailable: true,
    keys: [
      {
        providerId: "opencode_go",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
      {
        providerId: "deepseek",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
      {
        providerId: "openai",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
      {
        providerId: "anthropic",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
      {
        providerId: "custom",
        source: "none",
        maskedKey: null,
        hasSavedKey: false,
        hasEnvKey: false,
        updatedAt: null,
      },
    ],
    envSummary: {
      hasApiKey: false,
      baseUrl: null,
      model: null,
      apiMode: null,
      reasoningEffort: null,
    },
  };
}

function makeEmptyUsage(): AiUsageSummary {
  const zero = {
    calls: 0,
    okCalls: 0,
    errorCalls: 0,
    cancelledCalls: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheHitRate: 0,
    reasoningShare: 0,
    estimatedCostUsd: 0,
  };
  return {
    generatedAt: "2026-12-12T10:00:00.000Z",
    windowDays: 30,
    today: zero,
    last7d: zero,
    last30d: zero,
    byStage: [],
    byPurpose: [],
    byModel: [],
    bySite: [],
  };
}

// The data router builds a fetch Request for each navigation, and jsdom's
// AbortSignal fails Node's brand check inside it; React Router reads only
// the url, method and signal.
class NavigationRequestStub {
  method: string;
  signal: unknown;
  url: string;
  constructor(
    input: string | URL,
    init?: { method?: string; signal?: unknown },
  ) {
    this.url = String(input);
    this.method = (init?.method ?? "GET").toUpperCase();
    this.signal = init?.signal ?? null;
  }
}

describe("Settings AI provider honest saving and leave guard", () => {
  beforeAll(() => {
    vi.stubGlobal("Request", NavigationRequestStub);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    resetJobFinderWindowCloseGuardForTests();
    Reflect.deleteProperty(window, "nestor");
  });

  it("explains honestly that AI provider and key changes apply when saved, guards navigation, and protects credentials", async () => {
    let aiState = makeAiProviderState();
    const updateSettings = vi.fn(
      (input: Parameters<DesktopAiBridge["updateSettings"]>[0]) => {
        aiState = {
          ...aiState,
          settings: {
            ...aiState.settings,
            configuredInApp: input.configuredInApp ?? true,
            providerId: input.providerId ?? aiState.settings.providerId,
            model: input.model ?? aiState.settings.model,
            reasoningEffort:
              input.reasoningEffort ?? aiState.settings.reasoningEffort,
          },
          effective: {
            ...aiState.effective,
            source: input.configuredInApp ? "in_app" : "default",
            providerId: input.providerId ?? aiState.effective.providerId,
            model: input.model ?? aiState.effective.model,
            reasoningEffort:
              input.reasoningEffort ?? aiState.effective.reasoningEffort,
          },
        };
        return Promise.resolve(aiState);
      },
    );
    const saveApiKey = vi.fn(() => Promise.resolve(aiState));
    const aiBridge: DesktopAiBridge = {
      getState: vi.fn(() => Promise.resolve(aiState)),
      updateSettings,
      saveApiKey,
      clearApiKey: vi.fn(() => Promise.resolve(aiState)),
      testConnection: vi.fn(),
      getUsageSummary: vi.fn(() => Promise.resolve(makeEmptyUsage())),
      getSearchUsage: vi.fn(),
      getSiteYieldMetrics: vi.fn(),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { ai: aiBridge },
    });

    const callbacks = createCallbacks();
    const router = createMemoryRouter(
      [
        {
          path: "/job-finder/settings",
          element: (
            <div>
              <Link to="/job-finder/home">Go home</Link>
              <SettingsScreen
                availableResumeTemplates={[]}
                browser={null}
                onResetWorkspace={callbacks.onResetWorkspace}
                onUpdateAiBehavior={callbacks.onUpdateAiBehavior}
                onUpdateAppearanceTheme={callbacks.onUpdateAppearanceTheme}
                onUpdateApplicationDefaults={
                  callbacks.onUpdateApplicationDefaults
                }
                onUpdateWorkspaceBehavior={callbacks.onUpdateWorkspaceBehavior}
                settings={parseSettings()}
              />
            </div>
          ),
        },
        {
          path: "/job-finder/home",
          element: <p data-testid="home-screen">Home screen</p>,
        },
      ],
      { initialEntries: ["/job-finder/settings"] },
    );

    render(<RouterProvider router={router} />);

    expect(
      screen.getByText(/AI provider and key changes apply when you save them/i),
    ).toBeTruthy();

    await screen.findByTestId("settings-ai-provider-form");

    // Edit AI provider & paste an API key: sticky unsaved bar + window close guard activate.
    fireEvent.change(screen.getByLabelText("Default reasoning effort"), {
      target: { value: "low" },
    });
    fireEvent.change(screen.getByLabelText("API key for OpenCode Go"), {
      target: { value: "sk-never-leak-this-secret" },
    });

    await waitFor(() => expect(unsavedBar()).not.toBeNull());
    expect(unsavedBar()?.textContent).toContain(
      "Unsaved changes in AI provider.",
    );
    const closeConfirmation = getJobFinderWindowCloseConfirmation();
    expect(closeConfirmation?.reasons).toContain(
      "Unsaved changes in AI provider",
    );
    expect(JSON.stringify(closeConfirmation)).not.toContain(
      "sk-never-leak-this-secret",
    );

    // Navigating away opens the leave dialog instead of silently dropping edits.
    fireEvent.click(screen.getByRole("link", { name: "Go home" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Leave Settings?")).toBeTruthy();
    expect(dialog.textContent).not.toContain("sk-never-leak-this-secret");

    // Staying preserves the draft and does not commit.
    fireEvent.click(within(dialog).getByRole("button", { name: "Stay on this page" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByLabelText<HTMLSelectElement>("Default reasoning effort").value,
    ).toBe("low");
    expect(updateSettings).not.toHaveBeenCalled();

    // Navigating again and choosing Save and leave saves and navigates.
    fireEvent.click(screen.getByRole("link", { name: "Go home" }));
    const secondDialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(secondDialog).getByRole("button", { name: "Save and leave" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("home-screen")).toBeTruthy(),
    );
    expect(saveApiKey).toHaveBeenCalledWith({
      providerId: "opencode_go",
      apiKey: "sk-never-leak-this-secret",
    });
    expect(updateSettings).toHaveBeenCalledOnce();
    expect(getJobFinderWindowCloseConfirmation()).toBeNull();
  });

  it("allows Discard and leave without saving AI provider edits", async () => {
    const aiState = makeAiProviderState();
    const updateSettings = vi.fn(() => Promise.resolve(aiState));
    const aiBridge: DesktopAiBridge = {
      getState: vi.fn(() => Promise.resolve(aiState)),
      updateSettings,
      saveApiKey: vi.fn(() => Promise.resolve(aiState)),
      clearApiKey: vi.fn(() => Promise.resolve(aiState)),
      testConnection: vi.fn(),
      getUsageSummary: vi.fn(() => Promise.resolve(makeEmptyUsage())),
      getSearchUsage: vi.fn(),
      getSiteYieldMetrics: vi.fn(),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { ai: aiBridge },
    });

    const callbacks = createCallbacks();
    const router = createMemoryRouter(
      [
        {
          path: "/job-finder/settings",
          element: (
            <div>
              <Link to="/job-finder/home">Go home</Link>
              <SettingsScreen
                availableResumeTemplates={[]}
                browser={null}
                onResetWorkspace={callbacks.onResetWorkspace}
                onUpdateAiBehavior={callbacks.onUpdateAiBehavior}
                onUpdateAppearanceTheme={callbacks.onUpdateAppearanceTheme}
                onUpdateApplicationDefaults={
                  callbacks.onUpdateApplicationDefaults
                }
                onUpdateWorkspaceBehavior={callbacks.onUpdateWorkspaceBehavior}
                settings={parseSettings()}
              />
            </div>
          ),
        },
        {
          path: "/job-finder/home",
          element: <p data-testid="home-screen">Home screen</p>,
        },
      ],
      { initialEntries: ["/job-finder/settings"] },
    );

    render(<RouterProvider router={router} />);
    await screen.findByTestId("settings-ai-provider-form");

    fireEvent.change(screen.getByLabelText("AI provider"), {
      target: { value: "deepseek" },
    });
    fireEvent.click(screen.getByRole("link", { name: "Go home" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Discard and leave" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("home-screen")).toBeTruthy(),
    );
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("keeps the leave dialog open when Save and leave fails, and guards invalid weekly employer limits too", async () => {
    const aiState = makeAiProviderState();
    const updateSettings = vi.fn(() =>
      Promise.reject(new Error("Provider save failed")),
    );
    const aiBridge: DesktopAiBridge = {
      getState: vi.fn(() => Promise.resolve(aiState)),
      updateSettings,
      saveApiKey: vi.fn(() => Promise.resolve(aiState)),
      clearApiKey: vi.fn(() => Promise.resolve(aiState)),
      testConnection: vi.fn(),
      getUsageSummary: vi.fn(() => Promise.resolve(makeEmptyUsage())),
      getSearchUsage: vi.fn(),
      getSiteYieldMetrics: vi.fn(),
    };
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: { ai: aiBridge },
    });

    const callbacks = createCallbacks();
    const router = createMemoryRouter(
      [
        {
          path: "/job-finder/settings",
          element: (
            <div>
              <Link to="/job-finder/home">Go home</Link>
              <SettingsScreen
                availableResumeTemplates={[]}
                browser={null}
                onResetWorkspace={callbacks.onResetWorkspace}
                onUpdateAiBehavior={callbacks.onUpdateAiBehavior}
                onUpdateAppearanceTheme={callbacks.onUpdateAppearanceTheme}
                onUpdateApplicationDefaults={
                  callbacks.onUpdateApplicationDefaults
                }
                onUpdateWorkspaceBehavior={callbacks.onUpdateWorkspaceBehavior}
                settings={parseSettings()}
              />
            </div>
          ),
        },
        {
          path: "/job-finder/home",
          element: <p data-testid="home-screen">Home screen</p>,
        },
      ],
      { initialEntries: ["/job-finder/settings"] },
    );

    render(<RouterProvider router={router} />);
    await screen.findByTestId("settings-ai-provider-form");

    fireEvent.change(screen.getByLabelText("Default reasoning effort"), {
      target: { value: "low" },
    });
    fireEvent.click(screen.getByRole("link", { name: "Go home" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save and leave" }),
    );
    expect(
      await within(dialog).findByText(/Your changes could not be saved/i),
    ).toBeTruthy();
    expect(screen.queryByTestId("home-screen")).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Stay on this page" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByLabelText<HTMLSelectElement>("Default reasoning effort").value,
    ).toBe("low");

    // Discard AI provider edit, then enter invalid weekly employer limit ("0").
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    const pacingInput = screen.getByLabelText<HTMLInputElement>(
      /Max applications per employer \(7 days\)/i,
    );
    fireEvent.change(pacingInput, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("link", { name: "Go home" }));
    const pacingDialog = await screen.findByRole("dialog");
    expect(pacingDialog.textContent).toContain(
      "Fix the weekly employer limit in Applying",
    );
    fireEvent.click(
      within(pacingDialog).getByRole("button", { name: "Save and leave" }),
    );
    expect(
      await within(pacingDialog).findByText(/Your changes could not be saved/i),
    ).toBeTruthy();
    expect(screen.queryByTestId("home-screen")).toBeNull();
  });
});
