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
      dailySendCap: null,
      nextRunAt: null,
      lastRunAt: null,
      activeCycleId: null,
    },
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
    state = {
      ...state,
      schedule: {
        ...state.schedule,
        ...patch,
        enabled,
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

    // Link navigates directly to Settings > Applying authority anchor and closes popover.
    fireEvent.click(screen.getByRole("button", { name: /Settings > Applying/i }));
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/job-finder/settings#settings-application-authority",
      ),
    );
    expect(screen.queryByRole("dialog", { name: "Daily run settings" })).toBeNull();
  });

  it("shows live inline progress plus Pause, Resume, and Stop controls in the header while a cycle runs", async () => {
    const { action } = setupBridge(
      makeState({
        schedule: {
          enabled: true,
          cadence: "daily",
          timeLocal: "09:00",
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
      expect(screen.queryByRole("button", { name: "Stop daily run" })).toBeNull(),
    );
  });
});
