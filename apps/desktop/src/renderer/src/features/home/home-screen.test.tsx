// @vitest-environment jsdom

import {
  JobSearchSettingsSchema,
  type FoundJob,
  type HomeSummaryInput,
  type JobSearchStatus,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createHomeStore,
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HomeScreen } from "./home-screen";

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
      </Routes>
    </MemoryRouter>,
  );
}

describe("Home", () => {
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
      expect(
        screen.getByRole("row", {
          name: `Applied ${waiting.toLocaleString()} ${waitingPercent}`,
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
  });
});
