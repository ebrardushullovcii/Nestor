// @vitest-environment jsdom

import type {
  DailyRunCycle,
  DailyRunState,
  DesktopDailyRunBridge,
} from "@nestor/contracts";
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

import { DailyRunControl, formatDailySendUsage } from "./daily-run-control";

function LocationDisplay() {
  const loc = useLocation();
  return (
    <div data-testid="location">{`${loc.pathname}${loc.search}${loc.hash}`}</div>
  );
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
    heldToday: { uncertain: 0, sending: 0, review: 0, filling: 0 },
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

describe("formatDailySendUsage", () => {
  const none = { uncertain: 0, sending: 0, review: 0, filling: 0 };

  it("keeps the plain count when nothing is held", () => {
    expect(formatDailySendUsage({ sentToday: 1, heldToday: none }, 2)).toEqual({
      summary: "1 of 2 sent today",
      detail: null,
    });
    expect(formatDailySendUsage({ sentToday: 1, heldToday: none }, null)).toEqual({
      summary: "1 sent today · No daily send limit",
      detail: null,
    });
  });

  it("shows forms waiting for review as held slots, not sends", () => {
    expect(
      formatDailySendUsage({ sentToday: 0, heldToday: { ...none, review: 2 } }, 2),
    ).toEqual({
      summary: "2 of 2 daily slots used · 0 sent, 2 held",
      detail: "Held by 2 Daily forms waiting for your review.",
    });
  });

  it("names every held kind once and explains when an uncertain send counts", () => {
    expect(
      formatDailySendUsage(
        { sentToday: 1, heldToday: { uncertain: 1, sending: 1, review: 1, filling: 2 } },
        10,
      ),
    ).toEqual({
      summary: "6 of 10 daily slots used · 1 sent, 5 held",
      detail:
        "Held by 1 send attempted today, not confirmed yet, 1 send in progress, 1 Daily form waiting for your review, 2 forms queued or being filled. A send confirmed later counts toward the day it was made.",
    });
  });

  it("lists unconfirmed work without calling it held when there is no cap", () => {
    expect(
      formatDailySendUsage({ sentToday: 2, heldToday: { ...none, uncertain: 2 } }, null),
    ).toEqual({
      summary: "2 sent today · No daily send limit",
      detail:
        "Not counted as sent yet: 2 sends attempted today, not confirmed yet. A send confirmed later counts toward the day it was made.",
    });
  });

  it("does not hide usage above the cap from sends made outside Daily", () => {
    expect(
      formatDailySendUsage({ sentToday: 3, heldToday: { ...none, filling: 1 } }, 2).summary,
    ).toBe("4 of 2 daily slots used · 3 sent, 1 held");
  });
});

describe("DailyRunControl", () => {
  const cycle: DailyRunCycle = {
    id: "run-2",
    trigger: "manual",
    status: "completed",
    phase: "idle",
    startedAt: "2026-11-11T10:00:00Z",
    finishedAt: "2026-11-11T10:03:00Z",
    searchId: "search-2",
    foundCount: 12,
    shortlistedCount: 2,
    appliedCount: 2,
    sentCount: 0,
    needsYouCount: 0,
    skippedBlockedEmployersCount: 1,
    skippedCapCount: 3,
    error: null,
  };

  it("explains unqueued jobs and follows the current job link from a later page", async () => {
    const { action } = setupBridge(makeState({ lastCycle: cycle }));
    const run = vi.fn((_name: string, query: { preparationOffset?: number }) =>
      Promise.resolve({
        cycle: { ...cycle, shortlistedCount: 23, appliedCount: 0, error: "The posting is region-ineligible: Only in Portugal" },
        search: { added: 9, merged: 3, alreadySaved: 4 },
        previousCycleId: null, nextCycleId: null, current: {},
        attention: { applications: 0, questions: 0, files: 0, browserSteps: 0, parked: 0 },
        sentAfterRun: 0, confirmedAfterRun: 0, total: 0, applications: [],
        preparation: {
          total: 21, missing: 2, counts: { place: 20, resume_failed: 1 },
          jobs: query.preparationOffset
            ? [{ jobId: 91, company: "Oak", title: "Backend Engineer",
                stage: "shortlisted", reason: "resume_failed", detail: "PDF error", source: "run" }]
            : Array.from({length:20},(_,i)=>({
                jobId: i + 1, company: "Elm", title: `Engineer ${i+1}`,
                stage: "hidden", reason: "place", detail: "Only in Portugal", source: "current",
              })),
        },
      }),
    );
    Object.assign(window.nestor, { jobs: { run, onChange: () => () => undefined } });
    renderControl();
    fireEvent.click(await screen.findByRole("button", { name: /Daily run/i }));
    fireEvent.click(await screen.findByRole("button", { name: "View run history" }));
    await screen.findByText(/9 new jobs/);
    expect(screen.queryByText(/region-ineligible/)).toBeNull();
    fireEvent.click(screen.getByText("23 shortlisted jobs didn’t reach Apply"));
    expect(screen.getByText("Location restrictions · 20")).toBeTruthy();
    expect(screen.getByText("Writing failure · 1")).toBeTruthy();
    expect(screen.getByText("No saved details for 2 jobs.")).toBeTruthy();
    expect(screen.getAllByText("Only in Portugal")).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "More jobs" }));
    fireEvent.click(await screen.findByText("Backend Engineer"));
    expect(screen.getByText("PDF error")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open job" }));
    expect(run.mock.calls[1]?.[1].preparationOffset).toBe(20);
    await waitFor(() => expect(screen.getByTestId("location").textContent)
      .toBe("/job-finder/review-queue?jobId=91"));
    expect(action).not.toHaveBeenCalled();
  });

  it("shows the original queue counts and links to each application's current state", async () => {
    const { action } = setupBridge(makeState({ lastCycle: cycle }));
    const run = vi.fn(
      (_name: string, query: { cycleId: string; state?: string }) => {
        const earlier = query.cycleId === "run-1";
        return Promise.resolve({
          cycle: {
            ...cycle,
            id: query.cycleId,
            needsYouCount: earlier ? 1 : 0,
          },
          previousCycleId: earlier ? null : "run-1",
          nextCycleId: earlier ? "run-2" : null,
          current: earlier ? {} : { submitted: 2, uncertain: 1 },
          attention: {
            applications: 0,
            questions: 0,
            files: 0,
            browserSteps: 0,
            parked: 0,
          },
          sentAfterRun: earlier ? 0 : 1,
          confirmedAfterRun: earlier ? 0 : 1,
          total: earlier ? 0 : 2,
          applications: earlier
            ? []
            : [
                {
                  id: 5,
                  jobId: 77,
                  title: "Engineer",
                  company: "Elm",
                  state: "submitted",
                },
                {
                  id: 6,
                  jobId: 78,
                  title: "Designer",
                  company: "Oak",
                  state: "uncertain",
                },
              ].filter((a) => !query.state || a.state === query.state),
        });
      },
    );
    Object.assign(window.nestor, {
      jobs: { run, onChange: () => () => undefined },
    });
    renderControl();
    fireEvent.click(await screen.findByRole("button", { name: /Daily run/i }));
    await screen.findByText(/Last run · 2 queued/);
    expect(screen.queryByText(/2 applied/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View run history" }));
    await screen.findByText("Applications now");
    expect(screen.getByText("Confirmed sent by run end")).toBeTruthy();
    expect(
      screen.getByText("Sent during this run, confirmed after it ended · 1"),
    ).toBeTruthy();
    expect(screen.getByText("Sent after this run · 1")).toBeTruthy();
    expect(screen.queryByText(/browser step/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Older run" }));
    await screen.findByText("Only totals are available for this run.");
    await screen.findByText(
      /Applications needing attention at the end of this run · 1/,
    );
    expect(screen.queryByText("Sent after this run · 1")).toBeNull();
    expect(screen.queryByText(/confirmed after it ended/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Newer run" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Check submission 1" }),
    );
    await screen.findByText("Designer");
    expect(
      screen
        .getByRole("button", { name: "Check submission 1" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByText("Engineer")).toBeNull();
    fireEvent.click(screen.getByText("Designer"));
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/job-finder/applications?jobId=78",
      ),
    );
    expect(action).not.toHaveBeenCalled();
    expect(run.mock.calls.map(([name]) => name)).toEqual(
      Array(4).fill("daily_run_report"),
    );
  });

  it("shows held slots next to confirmed sends in the popover", async () => {
    setupBridge(
      makeState({
        schedule: { ...makeState().schedule, dailySendCap: 2 },
        sentToday: 0,
        heldToday: { uncertain: 0, sending: 0, review: 2, filling: 0 },
      }),
    );
    renderControl();
    fireEvent.click(await screen.findByRole("button", { name: /Daily run/i }));
    expect(
      await screen.findByText("2 of 2 daily slots used · 0 sent, 2 held"),
    ).toBeTruthy();
    expect(
      screen.getByText("Held by 2 Daily forms waiting for your review."),
    ).toBeTruthy();
    expect(screen.queryByText("0 of 2 sent today")).toBeNull();
  });

  it("opens the actual Needs you route from an account pause", async () => {
    setupBridge(
      makeState({
        activeCycle: {
          ...cycle,
          status: "paused",
          phase: "paused",
          finishedAt: null,
        },
        paused: true,
        pauseReason: "AI account needs you",
      }),
    );
    renderControl();
    fireEvent.click(await screen.findByRole("button", { name: /Daily run/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Needs you" }));
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/job-finder/actions",
      ),
    );
  });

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
    await screen.findByText(/Applying · 3 sent, 1 needing attention/);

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

  it("shows live Rating jobs progress during scoring, explains background copy plainly, and clarifies when the schedule toggle is off during an active run", async () => {
    const initial = makeState({
      schedule: {
        ...makeState().schedule,
        enabled: false,
        activeCycleId: "cycle_scoring",
      },
      scoringRemaining: 412,
      activeCycle: {
        id: "cycle_scoring",
        trigger: "manual",
        status: "running",
        phase: "scoring",
        startedAt: new Date().toISOString(),
        finishedAt: null,
        searchId: "search_scoring",
        foundCount: 691,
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
    await screen.findByText(/Rating jobs \(412 left\)…/);
    expect(screen.queryByText(/Shortlisting/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Daily run/i }));
    expect(
      await screen.findByText(
        "Daily schedule is off. This run will keep going unless you click Stop.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/apply in the background/i)).toBeTruthy();
    expect(screen.queryByText(/backstage tabs/i)).toBeNull();

    // Live fit progress updates the remaining count and falls back cleanly at 0.
    push({ ...initial, scoringRemaining: 120 });
    await screen.findAllByText(/Rating jobs \(120 left\)…/);
    push({ ...initial, scoringRemaining: 0 });
    await screen.findAllByText(/Rating jobs…/);
  });
});
