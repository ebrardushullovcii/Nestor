// @vitest-environment jsdom

import {
  JobSearchSettingsSchema,
  ResumeDraftSchema,
  type AiProviderControlState,
  type DesktopAiBridge,
  type FoundJob,
  type HomeSummaryInput,
  type JobSearchStatus,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createHomeStore,
  createJobSitesStore,
  createResumeStore,
  createTrackerStore,
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  formatDateTime,
  formatTime,
} from "@renderer/features/job-finder/lib/format-date";
import { createTrackerCommandRunner } from "../../../../main/services/tracker-commands";
import { describeApply, HomeScreen } from "./home-screen";
import { countNeedsYouActions, countOpenNeedsYouTasks } from "../needs-you/use-needs-you-count";

const DAY = 86_400_000;
let store: JobStore;
let ids: number[];

function job(n: number): FoundJob {
  return {
    title: `Product Designer ${n}`,
    company: `Northfield ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Listing ${n}`,
  };
}

/** Two sent, one approved and not yet handed to Apply, one still found. */
beforeEach(() => {
  store = openJobStore(":memory:");
  ({ added: ids } = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3, 4].map(job),
  }));
  approveOriginalResumesForTests(store, ids.slice(0, 3));
  createApplicationStore(store).applyJobs({
    selection: { ids: ids.slice(0, 2) },
  });
  store
    .sql(
      `UPDATE applications SET state = 'submitted', submitted_at = ?, updated_at = ?`,
    )
    .run(Date.now() - DAY, Date.now() - DAY);
  const home = createHomeStore(store);
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
      },
      home: {
        summary: (input: HomeSummaryInput) =>
          Promise.resolve(home.summary(input)),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  store.close();
});

function NeedsYouProbe() {
  return <p>Needs you opened at {useLocation().search}</p>;
}

function SettingsProbe() {
  return <p>Settings opened at {useLocation().hash}</p>;
}

function ProfileProbe() {
  const params = new URLSearchParams(useLocation().search);
  return <p>Profile opened at {params.get("section")} on {params.get("focus")}</p>;
}

function renderHome() {
  render(
    <MemoryRouter initialEntries={["/job-finder/home"]}>
      <Routes>
        <Route element={<HomeScreen />} path="/job-finder/home" />
        <Route
          element={<p>Applications opened</p>}
          path="/job-finder/applications"
        />
        <Route element={<p>Find jobs opened</p>} path="/job-finder/discovery" />
        <Route element={<NeedsYouProbe />} path="/job-finder/actions" />
        <Route element={<SettingsProbe />} path="/job-finder/settings" />
        <Route element={<ProfileProbe />} path="/job-finder/profile" />
      </Routes>
    </MemoryRouter>,
  );
}

describe("Home", () => {
  it("undoes only the chosen role from an automatic batch and refreshes the pipeline", async () => {
    const tracker = createTrackerStore(store);
    Object.assign(window.nestor, {
      tracker: { run: createTrackerCommandRunner(store) },
    });
    const affected = ids.slice(0, 2);
    const undo = tracker.setStatus(affected, "rejected").undoId!;
    for (const id of affected) {
      store
        .sql(
          `INSERT INTO tracker_reply_changes
        (undo_id, job_id, status_before, status_after, outcome, automatic, source)
        VALUES (?, ?, 'applied', 'rejected', 'rejected', 1, 'board')`,
        )
        .run(undo, id);
    }
    renderHome();
    const updates = within(
      await screen.findByRole("region", { name: "Recent updates" }),
    );
    fireEvent.click(
      updates.getByRole("button", { name: /Undo update for Northfield 1/ }),
    );
    await waitFor(() => {
      expect(
        updates.queryByRole("button", { name: /Undo update for Northfield 1/ }),
      ).toBeNull();
    });
    expect(tracker.getRow(affected[0]!)?.status).toBe("applied");
    expect(tracker.getRow(affected[1]!)?.status).toBe("rejected");
    expect(
      updates.getByRole("button", { name: /Undo update for Northfield 2/ }),
    ).toBeTruthy();
    expect(updates.getByText(/Undid the update for Northfield 1/)).toBeTruthy();
    fireEvent.click(
      updates.getByRole("button", { name: "Dismiss update notice" }),
    );
    expect(updates.queryByText(/Undid the update for Northfield 1/)).toBeNull();
  });


  it.each([
    [199, 1, "99.5%", "0.5%"],
    [19_999, 1, ">99.9%", "<0.1%"],
    [0, 1, "0%", "100%"],
  ] as const)(
    "shows the share of %i waiting and %i heard back without rounding a part to all or none",
    async (waiting, heard, waitingPercent, heardPercent) => {
      const summary = createHomeStore(store).summary({ utcOffsetMinutes: 0 });
      window.nestor.home.summary = () =>
        Promise.resolve({
          ...summary,
          recent: { ...summary.recent, applied: waiting, interview: heard },
        });
      renderHome();
      const stats = await screen.findByRole("group", { name: "This week" });
      expect(
        within(stats).getByText(heardPercent, { exact: true }),
      ).toBeTruthy();
      // Any answer, rejections included: named apart from the pipeline's
      // Heard back row, which is only open replies.
      expect(stats.textContent).toContain(
        `response rate · ${heard} of the ${(waiting + heard).toLocaleString()} ${waiting + heard === 1 ? "application" : "applications"} sent in the last 30 days got an answer, rejections included`,
      );
      expect(stats.textContent).not.toMatch(/heard back/iu);
      expect(
        screen.getByRole("row", {
          name: `Applied, no answer yet ${waiting.toLocaleString()} ${waitingPercent}`,
        }),
      ).toBeTruthy();
      expect(
        screen.getByRole("row", {
          name: `Assessment or interview ${heard.toLocaleString()} ${heardPercent}`,
        }),
      ).toBeTruthy();
    },
  );

  it("puts what is waiting first and follows the store as it changes", async () => {
    const tracker = createTrackerStore(store);
    const reminder = tracker.addEvent({
      jobId: ids[0]!,
      kind: "reminder",
      title: "Chase the recruiter",
      dueAt: new Date(Date.now() - 60_000).toISOString(),
    });
    renderHome();

    expect(await screen.findByText("Follow up on 1 application")).toBeTruthy();
    expect(screen.getByText("Apply to 1 approved job")).toBeTruthy();
    expect(screen.getByText("Sort 1 found job")).toBeTruthy();
    expect(screen.getByText("Chase the recruiter")).toBeTruthy();

    tracker.updateEvent({ id: reminder.id, done: true });
    store.notify({
      cause: "tracker",
      stages: ["applied"],
      ids: [ids[0]!],
      searchId: null,
    });
    await waitFor(() =>
      expect(screen.queryByText("Follow up on 1 application")).toBeNull(),
    );
    expect(
      screen.getByText("No interviews or reminders in the next 7 days."),
    ).toBeTruthy();
  });

  it("opens the place a next step points at", async () => {
    createTrackerStore(store).addEvent({
      jobId: ids[1]!,
      kind: "reminder",
      title: "Send references",
      dueAt: new Date(Date.now() - 60_000).toISOString(),
    });
    renderHome();

    fireEvent.click(await screen.findByRole("button", { name: /Follow up/ }));
    expect(await screen.findByText("Applications opened")).toBeTruthy();
  });

  it("keeps parked applications out of the active work and the reminder badge", () => {
    const summary = createHomeStore(store).summary({ utcOffsetMinutes: 0 });
    expect(describeApply({
      ...summary, applyWorking: 1, applyWaiting: { needsYou: 1, ready: 0, parked: 1 },
    })).toBe("1 application parked.");
    const counts = {
      question: 1, sign_in: 1, captcha: 0, mfa: 0, other: 0, saved: 8,
      parked: 1, applicationActions: 2,
    };
    expect(countNeedsYouActions(counts)).toBe(3);
    expect(countOpenNeedsYouTasks(counts)).toBe(2);
    // The badge counts Workbench cards: five open questions on four cards.
    const grouped = { ...counts, question: 5, sign_in: 0, parked: 0, cards: 4, blocked: 6 };
    expect(countNeedsYouActions(grouped)).toBe(6);
    expect(countOpenNeedsYouTasks(grouped)).toBe(5);
  });

  it("says Apply is working only while an application is unfinished", async () => {
    createApplicationStore(store).applyJobs({ selection: { ids: [ids[2]!] } });
    renderHome();
    expect(
      await screen.findByText("Apply is working on 1 application."),
    ).toBeTruthy();

    store
      .sql(`UPDATE applications SET state = 'stopped' WHERE job_id = ?`)
      .run(ids[2]!);
    store.notify({
      cause: "application",
      stages: ["resume"],
      ids: [ids[2]!],
      searchId: null,
    });
    await waitFor(() =>
      expect(screen.queryByText(/Apply is working/)).toBeNull(),
    );
  });

  it("links a personal site profile step to Needs you independently of search or applications", async () => {
    const sites = createJobSitesStore(store);
    const url = "https://profile.test/";
    const id = sites.add({ text: url }).firstAddedId!;
    const now = new Date().toISOString();
    sites.setSiteProfile(id, sites.get(id)!.url, {
      status: "finished",
      reportedDuring: "setup",
      reportedAt: now,
      startedAt: now,
      reviewedAt: null,
      originalFileName: null,
      error: null,
      report: {
        account: "signed_in",
        profile: "partial",
        resume: "already_present",
        summary: "The site needs a phone number.",
        updatedFields: [],
        remaining: ["Phone"],
        personStep: "Add your phone number.",
        profileUrl: null,
      },
    });
    renderHome();
    expect(await screen.findByText("Finish setting up 1 job site profile")).toBeTruthy();
    expect(screen.queryByText("Sign in to 1 job site")).toBeNull();
    expect(screen.queryByText(/questions? for your applications/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Open Needs you/ }));
    expect(await screen.findByText(/Needs you opened at/)).toBeTruthy();
  });

  it("names site sign-ins as sign-ins and opens Needs you on them", async () => {
    store
      .sql(
        `INSERT INTO needs_you (kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
         VALUES ('sign_in', 'account', '', ?, 'Sign in', 'text', '[]', ?)`,
      )
      .run("https://jobs.example.test", Date.now());
    renderHome();

    expect(await screen.findByText("Sign in to 1 job site")).toBeTruthy();
    expect(screen.queryByText(/questions? for your applications/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Sign in/ }));
    expect(
      await screen.findByText("Needs you opened at ?kind=sign_in"),
    ).toBeTruthy();
  });

  it("prompts to sign back in when board checks found job boards signed out", async () => {
    store
      .sql(
        `INSERT INTO board_check_schedule (id, enabled, summary)
         VALUES (1, 1, ?)
         ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, summary=excluded.summary`,
      )
      .run("remotive.com · signed out\nkosovajob.com · signed out");
    renderHome();
    expect(await screen.findByText("Sign back in to 2 job boards")).toBeTruthy();
    expect(screen.getByText(/remotive\.com, kosovajob\.com/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Open Job sites/ }));
    expect(await screen.findByText("Profile opened at sources on job-sources")).toBeTruthy();
  });

  it("keeps uncertain sends actionable without claiming that nothing was sent", async () => {
    store
      .sql("UPDATE applications SET state = 'uncertain', submitted_at = NULL")
      .run();
    renderHome();
    expect(await screen.findByText("Check 2 unconfirmed sends")).toBeTruthy();
    expect(screen.getByText("Review the receipt before retrying.")).toBeTruthy();
    expect(screen.getByText(/No applications recorded as sent in the last 30 days/)).toBeTruthy();
    expect(screen.queryByText(/Nothing sent|pressed Send/)).toBeNull();
    expect(screen.queryByRole("figure", { name: /Sent per day/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByText("Applications opened")).toBeTruthy();
  });

  it("shows charts only once something was sent", async () => {
    renderHome();
    expect(
      await screen.findByRole("figure", { name: /Sent per day/ }),
    ).toBeTruthy();
    cleanup();

    const summary = createHomeStore(store).summary({ utcOffsetMinutes: 0 });
    const none = Object.fromEntries(
      Object.keys(summary.recent).map((status) => [status, 0]),
    ) as typeof summary.recent;
    window.nestor.home.summary = () =>
      Promise.resolve({
        ...summary,
        days: summary.days.map((day) => ({ ...day, sent: 0, replies: 0 })),
        recent: none,
        tracker: { ...summary.tracker, ...none },
      });
    renderHome();
    expect(
      await screen.findByText(/appear after your first application/),
    ).toBeTruthy();
    expect(screen.queryByRole("figure", { name: /Sent per day/ })).toBeNull();
    expect(screen.queryByText("Point at a day to see its numbers.")).toBeNull();
    // No week of zeros before anything was sent: the week's numbers wait
    // ("–") under the path to a first application.
    const week = screen.getByRole("group", { name: "This week" });
    expect(week.textContent).not.toMatch(/(^|[^\d])0%?(?!\d)/);
    expect(week.textContent?.match(/–/g)).toHaveLength(4);
    const path = screen.getByRole("region", { name: "Your first application" });
    // Send for me is a Settings choice, so the path never says the person
    // always presses Send themselves.
    expect(path.textContent).toContain(
      "Apply fills in the form, and sends it only if you let it in Settings.",
    );
    expect(path.textContent).not.toContain("you send it");
  });

  it("names the chart's 28 days and the response rate's 30 days apart, and explains a send on day 29", async () => {
    // One of the two sends is 29 days old: inside the 30-day rate, before
    // the 28-day chart starts.
    store
      .sql(
        `UPDATE tracker SET applied_at = ? WHERE rowid = (SELECT MIN(rowid) FROM tracker)`,
      )
      .run(Date.now() - 29 * DAY);
    renderHome();
    const chart = await screen.findByRole("figure", { name: /Sent per day/ });
    const caption = chart.querySelector("figcaption")!;
    expect(caption.textContent).toContain("Last 28 days · 1 sent");
    expect(caption.textContent).not.toMatch(/4 weeks/u);
    expect(
      caption.querySelector("[data-window-note]")?.textContent,
    ).toBe(
      "1 more was sent 29–30 days ago: counted in the 30-day response rate, before this chart starts.",
    );
    const stats = screen.getByRole("group", { name: "This week" });
    expect(stats.textContent).toContain(
      "of the 2 applications sent in the last 30 days",
    );
    expect(
      screen.getByRole("region", { name: "Where they stand" }).textContent,
    ).toContain("2 sent in the last 30 days");
  });

  it("adds no window note when every 30-day send is on the chart", async () => {
    renderHome();
    const chart = await screen.findByRole("figure", { name: /Sent per day/ });
    expect(chart.textContent).toContain("Last 28 days · 2 sent");
    expect(chart.querySelector("[data-window-note]")).toBeNull();
  });

  it("offers Try again when the numbers cannot be read", async () => {
    let calls = 0;
    const home = createHomeStore(store);
    window.nestor.home.summary = (input) =>
      ++calls === 1
        ? Promise.reject(new Error("Store busy."))
        : Promise.resolve(home.summary(input));
    renderHome();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("group", { name: "This week" }),
    ).toBeTruthy();
  });

  describe("first-run search status", () => {
    function setupFirstRun(searchStatus: JobSearchStatus, foundJobs = 1) {
      const summary = createHomeStore(store).summary({ utcOffsetMinutes: 0 });
      const none = Object.fromEntries(
        Object.keys(summary.recent).map((status) => [status, 0]),
      ) as typeof summary.recent;
      window.nestor.home.summary = () =>
        Promise.resolve({
          ...summary,
          jobs: {
            found: foundJobs,
            hidden: 0,
            shortlisted: 0,
            resume: 0,
            applied: 0,
          },
          readyToApply: 0,
          foundToday: foundJobs,
          days: summary.days.map((day) => ({ ...day, sent: 0, replies: 0 })),
          recent: none,
          tracker: { ...summary.tracker, ...none },
        });
      Object.assign(window.nestor.jobs, {
        onSearchStatus: () => () => {},
        run: (name: string) =>
          name === "search_status"
            ? Promise.resolve(searchStatus)
            : Promise.resolve(null),
      });
    }

    function searchStatusOf(
      overrides: Partial<NonNullable<JobSearchStatus["search"]>>,
      parked: JobSearchStatus["parked"] = null,
    ): JobSearchStatus {
      return {
        search: {
          id: "search-1",
          state: "stopped",
          settings: JobSearchSettingsSchema.parse({}),
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          sourcesTotal: 2,
          sourcesDone: 1,
          found: 1,
          added: 1,
          merged: 0,
          scored: 0,
          error: null,
          ...overrides,
        },
        sources: [],
        progress: null,
        parked,
        sourceRevision: 1,
      };
    }

    it("shows a stopped first search with unfinished sites, keeps Sort 1 found job, marks step 2 unfinished, and opens Find jobs", async () => {
      setupFirstRun(
        searchStatusOf({ state: "stopped", sourcesDone: 1, sourcesTotal: 2 }),
      );
      renderHome();

      expect(await screen.findByText("Your search stopped early")).toBeTruthy();
      expect(
        screen.getByText(
          "1 of 2 sites finished; 1 site left to read. Jobs found so far are kept. Open Find jobs to continue unfinished sites.",
        ),
      ).toBeTruthy();
      expect(screen.getByText("Sort 1 found job")).toBeTruthy();

      const path = screen.getByRole("region", {
        name: "Your first application",
      });
      const step2 = within(path)
        .getByText("Search your job sites")
        .closest("li");
      expect(step2?.getAttribute("data-home-path-step")).toBe("current");
      expect(step2?.getAttribute("aria-current")).toBe("step");
      expect(
        within(path).getByText(
          "Stopped with 1 site left to search. Open Find jobs to continue.",
        ),
      ).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Open Find jobs" }));
      expect(await screen.findByText("Find jobs opened")).toBeTruthy();
    });

    it("marks step 2 done and hides the stopped-search step when all sites finished", async () => {
      setupFirstRun(
        searchStatusOf({ state: "stopped", sourcesDone: 2, sourcesTotal: 2 }),
      );
      renderHome();

      expect(await screen.findByText("Sort 1 found job")).toBeTruthy();
      expect(screen.queryByText("Your search stopped early")).toBeNull();
      const path = screen.getByRole("region", {
        name: "Your first application",
      });
      const step2 = within(path)
        .getByText("Search your job sites")
        .closest("li");
      expect(step2?.getAttribute("data-home-path-step")).toBe("done");
    });

    it("keeps step 2 unfinished with Searching now while a first search is still running with 1 saved job", async () => {
      setupFirstRun(
        searchStatusOf({
          state: "running",
          sourcesDone: 1,
          sourcesTotal: 2,
          finishedAt: null,
        }),
      );
      renderHome();

      expect(await screen.findByText("Sort 1 found job")).toBeTruthy();
      expect(screen.queryByText("Your search stopped early")).toBeNull();
      const path = screen.getByRole("region", {
        name: "Your first application",
      });
      const step2 = within(path)
        .getByText("Search your job sites")
        .closest("li");
      expect(step2?.getAttribute("data-home-path-step")).toBe("current");
      expect(
        within(path).getByText(
          "Searching now. Every job found is checked for fit.",
        ),
      ).toBeTruthy();
    });

    it("keeps provider-paused search behavior intact", async () => {
      setupFirstRun(
        searchStatusOf(
          {
            state: "running",
            sourcesDone: 1,
            sourcesTotal: 2,
            finishedAt: null,
          },
          {
            owner: "nestor",
            requestRejected: true,
            message: "Nestor sent an invalid request to the AI provider.",
            providerMessage: null,
          },
        ),
      );
      renderHome();

      expect(
        await screen.findByText(
          "Your search is paused: Nestor sent an invalid AI request",
        ),
      ).toBeTruthy();
      expect(screen.getByText("Sort 1 found job")).toBeTruthy();
      const path = screen.getByRole("region", {
        name: "Your first application",
      });
      const step2 = within(path)
        .getByText("Search your job sites")
        .closest("li");
      expect(step2?.getAttribute("data-home-path-step")).toBe("current");
      expect(
        within(path).getByText("Paused: Nestor sent an invalid AI request."),
      ).toBeTruthy();
    });

    function makeAiBridge(state: AiProviderControlState) {
      const getState = vi.fn(() => Promise.resolve(state));
      const updateSettings = vi.fn();
      const testConnection = vi.fn();
      const bridge: DesktopAiBridge = {
        getState,
        updateSettings,
        saveApiKey: vi.fn(),
        clearApiKey: vi.fn(),
        testConnection,
        getUsageSummary: vi.fn(),
        getSearchUsage: vi.fn(),
        getSiteYieldMetrics: vi.fn(),
      };
      return { bridge, getState, updateSettings, testConnection };
    }

    it("shows that an unconfigured client needs setup on first-run Home and routes to Settings > AI", async () => {
      setupFirstRun(
        {
          search: null,
          sources: [],
          progress: null,
          parked: null,
          sourceRevision: 1,
        },
        0,
      );
      const { bridge: ai, testConnection, updateSettings } = makeAiBridge({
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
        keys: [],
        envSummary: {
          hasApiKey: false,
          baseUrl: null,
          model: null,
          apiMode: null,
          reasoningEffort: null,
        },
      });
      Object.assign(window.nestor, { ai });

      renderHome();
      expect(
        await screen.findByText(
          /AI needs setup/i,
        ),
      ).toBeTruthy();
      const status = document.querySelector("[data-ai-connection-status]");
      expect(status?.getAttribute("data-ai-connection-surface")).toBe("home");
      expect(status?.getAttribute("data-ai-connection-status")).toBe("missing_credentials");
      expect(testConnection).not.toHaveBeenCalled();
      expect(updateSettings).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Settings > AI" }));
      expect(
        await screen.findByText("Settings opened at #settings-ai-behavior"),
      ).toBeTruthy();
    });

    it("shows missing credentials on first-run Home and avoids duplicating an active AI account refusal", async () => {
      setupFirstRun(
        {
          search: null,
          sources: [],
          progress: null,
          parked: null,
          sourceRevision: 1,
        },
        0,
      );
      const { bridge: ai } = makeAiBridge({
        settings: {
          configuredInApp: true,
          providerId: "anthropic",
          baseUrl: "https://api.anthropic.com/v1",
          apiMode: "messages",
          model: "claude-opus-5-5",
          reasoningEffort: "high",
          stageOverrides: {},
          updatedAt: "2026-12-12T10:00:00.000Z",
        },
        effective: {
          providerId: "anthropic",
          baseUrl: "https://api.anthropic.com/v1",
          apiMode: "messages",
          model: "claude-opus-5-5",
          reasoningEffort: "high",
          source: "in_app",
          hasApiKey: false,
          keySource: "none",
          maskedKey: null,
        },
        encryptionAvailable: true,
        keys: [],
        envSummary: {
          hasApiKey: false,
          baseUrl: null,
          model: null,
          apiMode: null,
          reasoningEffort: null,
        },
      });
      Object.assign(window.nestor, { ai });

      renderHome();
      expect(
        await screen.findByText(
          /AI needs an API key: Anthropic \(claude-opus-5-5\)/i,
        ),
      ).toBeTruthy();
      expect(
        document
          .querySelector("[data-ai-connection-status]")
          ?.getAttribute("data-ai-connection-tone"),
      ).toBe("warning");
      cleanup();

      // When Needs you already holds an active AI account refusal, Home shows
      // that next step without duplicating the pre-work AI connection notice.
      Object.assign(window.nestor, {
        ai,
        needsYou: {
          aiAccount: {
            list: () =>
              Promise.resolve([
                {
                  id: "auth:1",
                  owner: "person",
                  reason: "authentication",
                  provider: "https://api.anthropic.com",
                  providerMessage: "Invalid key",
                  actionUrl: null,
                },
              ]),
            onChanged: () => () => {},
          },
        },
      });
      renderHome();
      expect(
        await screen.findByText("Fix the API key for your AI account"),
      ).toBeTruthy();
      expect(document.querySelector("[data-ai-connection-status]")).toBeNull();
    });
  });
});

describe("Home's follow-ups", () => {
  function ApplicationsProbe() {
    const { search } = useLocation();
    const view = new URLSearchParams(search).get("applications");
    return <p>Applications view {view}</p>;
  }

  function renderWithProbe() {
    render(
      <MemoryRouter initialEntries={["/job-finder/home"]}>
        <Routes>
          <Route element={<HomeScreen />} path="/job-finder/home" />
          <Route
            element={<ApplicationsProbe />}
            path="/job-finder/applications"
          />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("opens Applications on the due rows it counts, and says how many more are coming up", async () => {
    const tracker = createTrackerStore(store);
    for (let n = 0; n < 8; n += 1)
      tracker.addEvent({
        jobId: ids[n % 2]!,
        kind: "reminder",
        title: `Reminder ${n + 1}`,
        dueAt: new Date(Date.now() - (n + 1) * DAY).toISOString(),
      });
    renderWithProbe();

    expect(await screen.findByText("Follow up on 2 applications")).toBeTruthy();
    expect(
      screen.getByText(
        "Reminders or interviews you set have come due. Log what happened, tick them done, or move their dates.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("2 sent in all")).toBeTruthy();
    const more = screen.getByRole("button", { name: /2 more coming up/ });
    expect(more).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Follow up/ }));
    const opened = await screen.findByText(/^Applications view/);
    expect(JSON.parse(opened.textContent.replace("Applications view ", ""))).toMatchObject({
      due: true,
      sort: "next",
      archived: false,
    });
  });

  it("words Coming up as Applications does, with each item's time kept", async () => {
    const tracker = createTrackerStore(store);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(10, 0, 0, 0);
    const later = new Date();
    later.setDate(later.getDate() + 3);
    later.setHours(14, 30, 0, 0);
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "interview",
      title: "Video interview",
      dueAt: tomorrow.toISOString(),
    });
    tracker.addEvent({
      jobId: ids[1]!,
      kind: "reminder",
      title: "Chase the recruiter",
      dueAt: later.toISOString(),
    });
    renderWithProbe();
    await screen.findAllByText("Video interview");
    const whens = [
      ...document.querySelectorAll<HTMLElement>("[data-upcoming-when]"),
    ].map((node) => [...node.children].map((part) => part.textContent));
    expect(whens).toContainEqual([
      "Tomorrow",
      formatTime(tomorrow.toISOString()),
    ]);
    expect(whens).toContainEqual([
      "In 3 days",
      formatDateTime(later.toISOString()),
    ]);
  });

  it("names applications with weeks of no news as a step of their own", async () => {
    store
      .sql("UPDATE tracker SET status_at = ? WHERE status = 'applied'")
      .run(Date.now() - 30 * DAY);
    // A logged note keeps an application Quiet, and the step's copy agrees.
    createTrackerStore(store).addEvent({
      jobId: ids[0]!,
      kind: "note",
      title: "Automatic email: thanks for applying",
    });
    renderWithProbe();
    expect(
      await screen.findByText("Check 2 applications with no news for 14+ days"),
    ).toBeTruthy();
    expect(screen.queryByText(/Nothing logged/u)).toBeNull();
    expect(screen.getByText(/A logged note doesn’t count as news/u)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Review/ }));
    const opened = await screen.findByText(/^Applications view/);
    expect(JSON.parse(opened.textContent.replace("Applications view ", ""))).toMatchObject({
      quietForDays: 14,
      due: false,
    });
  });
});

describe("Home's structured Shortlisted routing", () => {
  function ShortlistedProbe() {
    const { search } = useLocation();
    return <p>Shortlisted opened at {search || "(unfiltered)"}</p>;
  }

  function renderWithShortlistedProbe() {
    render(
      <MemoryRouter initialEntries={["/job-finder/home"]}>
        <Routes>
          <Route element={<HomeScreen />} path="/job-finder/home" />
          <Route
            element={<ShortlistedProbe />}
            path="/job-finder/review-queue"
          />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("distinguishes Aggressive approval, unverified reads, write failures, and posting verdicts, and routes to exact Shortlisted filters", async () => {
    const extra = store.saveFoundJobs({
      searchId: null,
      jobs: [10, 11, 12, 13, 14, 15].map(job),
    }).added;
    store.setStage(extra, "shortlisted");
    const resumes = createResumeStore(store);
    const [aggId, unverifiedId, writeFailId, closedId, placeId, cooldownId] =
      extra as [number, number, number, number, number, number];

    const lAgg = resumes.startWritingLease(aggId, "aggressive")!;
    resumes.finishWriting(
      aggId,
      ResumeDraftSchema.parse({
        id: "draft-agg",
        jobId: String(aggId),
        status: "draft",
        templateId: "classic_ats",
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z",
      }),
      lAgg,
    );

    const lUnv = resumes.startWritingLease(unverifiedId, "tailored")!;
    resumes.failWriting(unverifiedId, "Cloudflare blocked verification.", lUnv, {
      recoverableRead: true,
      failure: { stage: "verify", kind: "site_protection" },
    });

    const lFail = resumes.startWritingLease(writeFailId, "tailored")!;
    resumes.failWriting(writeFailId, "Malformed JSON output.", lFail, {
      failure: { stage: "write", kind: "generation", verifiedListing: true },
    });

    const lClosed = resumes.startWritingLease(closedId, "tailored")!;
    resumes.failWriting(closedId, "The posting is closed: Filled.", lClosed, {
      postingResult: { category: "closed", reason: "Filled." },
    });

    const lPlace = resumes.startWritingLease(placeId, "tailored")!;
    resumes.failWriting(placeId, "The posting is region-ineligible: US only.", lPlace, {
      postingResult: { category: "place", reason: "US only." },
    });

    const lCool = resumes.startWritingLease(cooldownId, "tailored")!;
    resumes.failWriting(cooldownId, "Employer cooldown active.", lCool, {
      postingResult: {
        category: "person_exclusion",
        reason: "90-day cooldown active.",
        exclusionKind: "cooldown",
      },
    });

    renderWithShortlistedProbe();

    expect(
      await screen.findByText("Review and approve 1 Aggressive resume"),
    ).toBeTruthy();
    expect(screen.getByText("Retry 1 failed resume")).toBeTruthy();
    expect(screen.getByText("Recheck 1 unverified posting")).toBeTruthy();
    expect(
      screen.getByText("Review 3 ruled-out shortlisted postings"),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("couldn’t be written");
    expect(document.body.textContent).not.toContain("couldn't be written");

    // Clicking a per-category filter chip opens that exact Shortlisted filter.
    fireEvent.click(
      screen.getByRole("button", { name: "Eligibility restriction (1)" }),
    );
    expect(
      await screen.findByText("Shortlisted opened at ?status=person_exclusion"),
    ).toBeTruthy();

    cleanup();
    renderWithShortlistedProbe();
    fireEvent.click(await screen.findByRole("button", { name: /^Recheck/ }));
    expect(
      await screen.findByText("Shortlisted opened at ?status=unverified"),
    ).toBeTruthy();

    cleanup();
    renderWithShortlistedProbe();
    const aggRow = (
      await screen.findByText("Review and approve 1 Aggressive resume")
    ).closest("li")!;
    fireEvent.click(within(aggRow).getByRole("button", { name: /^Review/ }));
    expect(
      await screen.findByText("Shortlisted opened at ?status=needs_approval"),
    ).toBeTruthy();
  });

  it("moves keyboard focus off the dismissed Recent updates notice instead of dropping focus to document.body", async () => {
    const tracker = createTrackerStore(store);
    Object.assign(window.nestor, {
      tracker: { run: createTrackerCommandRunner(store) },
    });
    const affected = ids.slice(0, 2);
    const undo = tracker.setStatus(affected, "rejected").undoId!;
    for (const id of affected) {
      store
        .sql(
          `INSERT INTO tracker_reply_changes
        (undo_id, job_id, status_before, status_after, outcome, automatic, source)
        VALUES (?, ?, 'applied', 'rejected', 'rejected', 1, 'board')`,
        )
        .run(undo, id);
    }
    renderHome();
    const region = await screen.findByRole("region", { name: "Recent updates" });
    const updates = within(region);

    // 1. Undo one of two items -> section stays mounted; dismissing notice focuses the section heading.
    fireEvent.click(
      updates.getByRole("button", { name: /Undo update for Northfield 1/ }),
    );
    const firstDismiss = await updates.findByRole("button", {
      name: "Dismiss update notice",
    });
    firstDismiss.focus();
    expect(document.activeElement).toBe(firstDismiss);
    fireEvent.click(firstDismiss);
    expect(updates.queryByRole("button", { name: "Dismiss update notice" })).toBeNull();
    expect(document.activeElement).toBe(
      updates.getByRole("heading", { name: "Recent updates" }),
    );
    expect(document.activeElement).not.toBe(document.body);

    // 2. Undo the last item -> dismissing notice unmounts the entire section; focus moves to persistent UI, never BODY.
    fireEvent.click(
      updates.getByRole("button", { name: /Undo update for Northfield 2/ }),
    );
    const lastDismiss = await updates.findByRole("button", {
      name: "Dismiss update notice",
    });
    await waitFor(() =>
      expect(
        updates.queryByRole("button", { name: /Undo update for Northfield 2/ }),
      ).toBeNull(),
    );
    lastDismiss.focus();
    fireEvent.click(lastDismiss);
    expect(screen.queryByRole("region", { name: "Recent updates" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).not.toBeNull();
  });
});
