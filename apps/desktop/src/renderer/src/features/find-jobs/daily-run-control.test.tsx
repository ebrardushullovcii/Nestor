// @vitest-environment jsdom

import type { DailyRunState, DesktopDailyRunBridge } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import { DailyRunControl } from "./daily-run-control";

function LocationDisplay() {
  const loc = useLocation();
  return <div data-testid="location">{`${loc.pathname}${loc.hash}`}</div>;
}

function makeState(overrides: Partial<DailyRunState> = {}): DailyRunState {
  return {
    schedule: {
      enabled: false,
      cadence: "daily",
      timeLocal: "09:00",
      minFit: null,
      postedWithin: "month",
      dailySendCap: null,
      nextRunAt: null,
      lastRunAt: null,
      activeCycleId: null,
    },
    effectiveMinFit: 65,
    activeCycle: null,
    lastCycle: null,
    sentToday: 0,
    applyMode: "confirm_before_submit",
    paused: false,
    pauseReason: null,
    ...overrides,
  };
}

function setupBridge(initial: DailyRunState) {
  let state = initial;
  const listeners = new Set<(next: DailyRunState) => void>();
  const update = vi.fn((patch: Record<string, unknown>) => {
    const enabled =
      typeof patch.enabled === "boolean"
        ? patch.enabled
        : state.schedule.enabled;
    const minFit =
      "minFit" in patch
        ? (patch.minFit as number | null)
        : state.schedule.minFit;
    state = {
      ...state,
      effectiveMinFit: minFit ?? state.effectiveMinFit,
      schedule: {
        ...state.schedule,
        ...patch,
        enabled,
        minFit,
        nextRunAt: enabled
          ? new Date(Date.now() + 3_600_000).toISOString()
          : null,
      },
    };
    for (const l of listeners) l(state);
    return Promise.resolve(state);
  });
  const action = vi.fn((input: { action: string }) => {
    if (input.action === "pause" && state.activeCycle) {
      state = {
        ...state,
        paused: true,
        pauseReason: "Paused by you.",
        activeCycle: {
          ...state.activeCycle,
          status: "paused",
          phase: "paused",
        },
      };
    } else if (input.action === "resume" && state.activeCycle) {
      state = {
        ...state,
        paused: false,
        pauseReason: null,
        activeCycle: {
          ...state.activeCycle,
          status: "running",
          phase: "applying",
        },
      };
    } else if (input.action === "stop") {
      state = { ...state, paused: false, activeCycle: null };
    }
    for (const l of listeners) l(state);
    return Promise.resolve(state);
  });
  const bridge: DesktopDailyRunBridge = {
    getState: vi.fn(() => Promise.resolve(state)),
    update,
    action,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  Object.assign(window, { nestor: { dailyRun: bridge } });
  return {
    bridge,
    update,
    action,
    push: (next: DailyRunState) => {
      state = next;
      for (const l of listeners) l(state);
    },
  };
}

function renderControl() {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={["/job-finder/discovery"]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <DailyRunControl />
                <LocationDisplay />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe("DailyRunControl", () => {
  it("starts off by default, defaults to 09:00 when enabled, edits dailySendCap, and links read-only authority to Settings > Applying", async () => {
    const { update } = setupBridge(
      makeState({
        applyMode: "autonomous_submit",
        sentToday: 3,
      }),
    );

    renderControl();
    const trigger = await screen.findByRole("button", { name: /Daily run/i });
    expect(trigger.textContent).toBe("Daily run");

    fireEvent.click(trigger);
    const toggle = await screen.findByRole("switch", { name: "Run daily" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByDisplayValue("09:00")).toBeTruthy();
    expect(screen.getByText("Send for me")).toBeTruthy();

    fireEvent.click(toggle);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ enabled: true }));
    await waitFor(() =>
      expect(trigger.textContent).toMatch(/Daily run\s*·\s*Next /),
    );

    const capInput = screen.getByLabelText("Daily send cap");
    fireEvent.change(capInput, { target: { value: "20" } });
    fireEvent.blur(capInput);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ dailySendCap: 20 }),
    );
    await screen.findByText("3 of 20 sent today");

    // Minimum fit-band selector defaults to Good (65+) and updates persisted minFit cleanly.
    const goodButton = screen.getByRole("button", { name: "Good 65+" });
    expect(goodButton.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "75+" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ minFit: 75 }));
    expect(
      screen.getByRole("button", { name: "75+" }).getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Strong 85+" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ minFit: 85 }));

    fireEvent.click(screen.getByRole("button", { name: "60+" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ minFit: 60 }));

    // Posted within selector defaults cleanly to Month and persists Week / Any time / Month.
    const monthButton = screen.getByRole("button", { name: "Month" });
    expect(monthButton.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Any time" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ postedWithin: "any" }),
    );
    expect(
      screen
        .getByRole("button", { name: "Any time" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ postedWithin: "week" }),
    );
    expect(
      screen.getByRole("button", { name: "Week" }).getAttribute("aria-pressed"),
    ).toBe("true");

    // Link navigates directly to Settings > Applying authority anchor and closes popover.
    fireEvent.click(
      screen.getByRole("button", { name: /Settings > Applying/i }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/job-finder/settings#settings-application-authority",
      ),
    );
    expect(
      screen.queryByRole("dialog", { name: "Daily run settings" }),
    ).toBeNull();
  });

  it("shows live inline progress plus Pause, Resume, and Stop controls in the header while a cycle runs", async () => {
    const { action } = setupBridge(
      makeState({
        schedule: {
          enabled: true,
          cadence: "daily",
          timeLocal: "09:00",
          minFit: 65,
          postedWithin: "month",
          dailySendCap: 15,
          nextRunAt: new Date(Date.now() + 86_400_000).toISOString(),
          lastRunAt: null,
          activeCycleId: "cycle_1",
        },
        activeCycle: {
          id: "cycle_1",
          trigger: "scheduled",
          status: "running",
          phase: "applying",
          startedAt: new Date().toISOString(),
          finishedAt: null,
          searchId: "search_1",
          foundCount: 18,
          shortlistedCount: 7,
          appliedCount: 5,
          sentCount: 3,
          needsYouCount: 1,
          skippedBlockedEmployersCount: 0,
          skippedCapCount: 0,
          error: null,
        },
        sentToday: 3,
        applyMode: "autonomous_submit",
      }),
    );

    renderControl();
    await screen.findByText(/Applying · 3 sent, 1 needs you/);

    fireEvent.click(screen.getByRole("button", { name: "Pause daily run" }));
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith({ action: "pause" }),
    );
    await screen.findByRole("button", { name: "Resume daily run" });

    fireEvent.click(screen.getByRole("button", { name: "Resume daily run" }));
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith({ action: "resume" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Stop daily run" }));
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith({ action: "stop" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Stop daily run" }),
      ).toBeNull(),
    );
  });

  it("preserves unsaved dailySendCap draft edits across live search foundCount updates", async () => {
    const initial = makeState({
      schedule: {
        enabled: true,
        cadence: "daily",
        timeLocal: "09:00",
        minFit: 65,
        postedWithin: "month",
        dailySendCap: 15,
        nextRunAt: new Date(Date.now() + 86_400_000).toISOString(),
        lastRunAt: null,
        activeCycleId: "cycle_live",
      },
      activeCycle: {
        id: "cycle_live",
        trigger: "manual",
        status: "running",
        phase: "searching",
        startedAt: new Date().toISOString(),
        finishedAt: null,
        searchId: "search_live",
        foundCount: 2,
        shortlistedCount: 0,
        appliedCount: 0,
        sentCount: 0,
        needsYouCount: 0,
        skippedBlockedEmployersCount: 0,
        skippedCapCount: 0,
        error: null,
      },
    });
    const { push } = setupBridge(initial);

    renderControl();
    fireEvent.click(await screen.findByRole("button", { name: /Daily run/i }));
    const capInput =
      await screen.findByLabelText<HTMLInputElement>("Daily send cap");
    fireEvent.change(capInput, { target: { value: "40" } });
    expect(capInput.value).toBe("40");

    // Live search progress emits updated foundCount without changing schedule.dailySendCap.
    if (initial.activeCycle) {
      push({
        ...initial,
        activeCycle: { ...initial.activeCycle, foundCount: 14 },
      });
    }
    await screen.findAllByText(/Searching \(14 found\)/);
    expect(capInput.value).toBe("40");
  });

  it("shows Needs you and Settings > AI quick links when Daily run is paused for an AI usage limit", async () => {
    setupBridge(
      makeState({
        paused: true,
        pauseReason:
          "Weekly usage limit reached — resets in 4d 21h. Open Needs you or Settings > AI.",
        activeCycle: {
          id: "cycle_quota",
          trigger: "manual",
          status: "paused",
          phase: "paused",
          startedAt: new Date().toISOString(),
          finishedAt: null,
          searchId: "search_quota",
          foundCount: 10,
          shortlistedCount: 0,
          appliedCount: 0,
          sentCount: 0,
          needsYouCount: 0,
          skippedBlockedEmployersCount: 0,
          skippedCapCount: 0,
          error: null,
        },
      }),
    );

    renderControl();
    fireEvent.click(await screen.findByRole("button", { name: /Daily run/i }));
    expect(await screen.findByText(/resets in 4d 21h/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Settings > AI/i }));
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/job-finder/settings#settings-ai-behavior",
      ),
    );
  });
});
