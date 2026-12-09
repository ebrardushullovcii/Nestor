// @vitest-environment jsdom

import {
  ResumeDraftSchema,
  type FoundJob,
  type JobListQueryInput,
  type ResumeCommandInput,
  type ResumeCommandName,
  type ResumeCommandOutputs,
  type StoredResume,
} from "@nestor/contracts";
import {
  approveOriginalResumesForTests,
  createPreferencesStore,
  createResumeStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createApplicationStore } from "@nestor/db/applications";
import { createResumeCommandReads } from "@nestor/job-finder/resumes";
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import { ShortlistedScreen } from "./shortlisted-screen";

let store: JobStore;
let ids: number[];

function job(n: number): FoundJob {
  return {
    title: `Instructional Designer ${n}`,
    company: `Acorn ${n}`,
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

/** A job leaves its tab the way Apply sends it: a stage change and its event. */
function send(jobId: number) {
  store.setStage([jobId], "applied");
}

beforeEach(() => {
  store = openJobStore(":memory:");
  ({ added: ids } = store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2), job(3)],
  }));
  store.setStage(ids, "shortlisted");
  const reads = createResumeCommandReads(store, () => []);
  const onChange = (listener: Parameters<JobStore["onChange"]>[0]) =>
    store.onChange(listener);
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange,
        run: (name: string, input?: { stage?: "shortlisted" | "resume"; text?: string }) =>
          Promise.resolve(
            name === "stage_counts"
              ? store.stageCounts()
              : name === "count_jobs"
                ? { total: store.countJobs({ stage: input?.stage ?? "shortlisted", text: input?.text ?? "" }) }
                : null,
          ),
      },
      resumes: {
        run: (name: string, input: { jobId?: number } & JobListQueryInput) =>
          Promise.resolve(
            name === "list_shortlisted"
              ? reads.list(input)
              : reads.get(input.jobId!),
          ),
        preview: vi.fn(() => new Promise(() => undefined)),
      },
    },
  });
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  store.close();
  vi.unstubAllGlobals();
});

const detailTitle = () =>
  screen.getByRole("heading", { level: 2, name: /Instructional Designer/ });

it("keeps a finished level change when its older queued command reply arrives last", async () => {
  const id = ids.at(-1)!;
  const resumes = createResumeStore(store);
  resumes.setLevel(id, "original");
  resumes.startWriting(id, "original");
  resumes.finishWriting(id, null);
  const read = window.nestor.resumes.run.bind(window.nestor.resumes);
  let finish!: () => void;
  const delayed = <K extends ResumeCommandName>(
    name: K,
    input: ResumeCommandInput<K>,
  ): Promise<ResumeCommandOutputs[K]> => {
    if (name !== "set_resume_level") return read(name, input);
    const change = input as ResumeCommandInput<"set_resume_level">;
    const queued = resumes.setLevel(change.jobId, change.level);
    return new Promise<StoredResume>((resolve) => {
      finish = () => resolve(queued);
    }) as Promise<ResumeCommandOutputs[K]>;
  };
  vi.spyOn(window.nestor.resumes, "run").mockImplementation(delayed);
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const title = store.getJob(id)!.title;
  fireEvent.click(
    await screen.findByRole("button", { name: new RegExp(`^${title},`) }),
  );
  const detail = await screen.findByRole("region", {
    name: `Resume for ${title}`,
  });
  fireEvent.click(within(detail).getByRole("button", { name: "Light" }));
  await waitFor(() => expect(finish).toBeDefined());
  act(() => {
    resumes.startWriting(id, "light");
    resumes.finishWriting(
      id,
      ResumeDraftSchema.parse({
        id: "completed-draft",
        jobId: String(id),
        status: "draft",
        templateId: "classic_ats",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    );
  });
  await within(detail).findByText("To review", { exact: true });
  await act(async () => {
    finish();
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(
      within(detail).getByRole<HTMLButtonElement>("button", {
        name: /^Approve (original|Light|Tailored|Aggressive)$/,
      }).disabled,
    ).toBe(false),
  );
  expect(within(detail).queryByText("Waiting", { exact: true })).toBeNull();
});

it("defaults to Best fit, shows the scores, and switches to Recent order", async () => {
  const [high, unscored, low] = ids as [number, number, number];
  const setStageDate = store.sql("UPDATE jobs SET stage_at=? WHERE id=?");
  ids.forEach((id, index) => setStageDate.run(index, id));
  store.setFit([
    { id: high, score: 78, summary: "Strong overlap", reasons: [], gaps: [] },
    { id: low, score: 20, summary: "Employer cooldown", reasons: [], gaps: [] },
  ]);
  // Shortlisted jobs lock their fit score against background re-scoring, so a
  // legacy/forced fit_stale flag still displays the locked fit label instead
  // of "Earlier score".
  store.sql("UPDATE jobs SET fit_stale=1 WHERE id=?").run(low);
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const highRow = await screen.findByRole("button", {
    name: /^Instructional Designer 1, 78, Good fit/,
  });
  const lowRow = screen.getByRole("button", {
    name: /^Instructional Designer 3, 20, Weak fit/,
  });
  expect(within(highRow).getByText("78")).toBeTruthy();
  expect(within(lowRow).getByText("20")).toBeTruthy();
  expect(within(lowRow).getByText("Weak fit")).toBeTruthy();
  expect(within(lowRow).queryByText("Earlier score")).toBeNull();
  const rowIds = () =>
    screen
      .getAllByRole("button", { name: /^Instructional Designer \d,/ })
      .map((row) =>
        Number(
          row.closest("[data-list-row-id]")?.getAttribute("data-list-row-id"),
        ),
      );
  const sort = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Sort shortlisted jobs",
  });
  expect(sort.value).toBe("best_fit");
  expect(rowIds()).toEqual([high, low, unscored]);
  fireEvent.change(sort, { target: { value: "recent" } });
  await waitFor(() => expect(rowIds()).toEqual([low, unscored, high]));
  fireEvent.change(sort, { target: { value: "best_fit" } });
  await waitFor(() => expect(rowIds()).toEqual([high, low, unscored]));
});

it.each([
  { stage: "shortlisted", scope: "tab" },
  { stage: "resume", scope: "tab" },
  { stage: "shortlisted", scope: "selection" },
  { stage: "resume", scope: "selection" },
  { stage: "shortlisted", scope: "explicit" },
  { stage: "resume", scope: "explicit" },
] as const)(
  "queues only eligible jobs from the $stage $scope and keeps deliberate retries",
  async ({ stage, scope }) => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(4), job(5)],
    });
    ids.push(...added);
    store.setStage(ids, "shortlisted");
    if (stage === "resume") approveOriginalResumesForTests(store, ids);
    else {
      const resumes = createResumeStore(store);
      for (const id of ids) {
        resumes.startWriting(id, "original");
        resumes.finishWriting(id, null);
      }
    }
    const [blocked, active, sent, first, second] = ids as [
      number,
      number,
      number,
      number,
      number,
    ];
    const applications = createApplicationStore(store);
    applications.applyJobs({ selection: { ids: [blocked] } });
    const attempt = applications.claimNext()!;
    applications.skip(
      attempt.id,
      attempt.attempt,
      "Employer application cap reached.",
    );
    applications.applyJobs({ selection: { ids: [active] } });
    // A legacy sent record whose job is still in this tab.
    store
      .sql(
        `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at)
         VALUES (?, 'confirm_before_submit', 'submitted', 1, 1, 1)`,
      )
      .run(sent);
    const applyJobs = vi.fn(
      (input: Parameters<typeof applications.applyJobs>[0]) =>
        Promise.resolve(applications.applyJobs(input)),
    );
    Object.assign(window.nestor, {
      jobFinder: {
        applyJobs,
        applicationsForJobs: () => Promise.resolve([]),
        onApplicationsChange: () => () => undefined,
      },
    });
    render(
      <MemoryRouter
        initialEntries={[stage === "resume" ? "/?tab=approved" : "/"]}
      >
        <ToastProvider>
          <ShortlistedScreen />
        </ToastProvider>
      </MemoryRouter>,
    );
    const list = await screen.findByRole("region", {
      name: stage === "resume" ? "Approved resumes" : "Resumes to review",
    });
    const selectJob = (id: number) =>
      within(list).getByRole("checkbox", {
        name: `Select ${store.getJob(id)!.title}`,
      });
    const enterSelection = async () =>
      fireEvent.click(await within(list).findByRole("button", { name: "Select" }));
    const applySelected = () =>
      fireEvent.click(
        within(list).getByRole("button", { name: "Apply to 1 selected" }),
      );
    if (scope === "explicit") {
      await enterSelection();
      for (const id of [blocked, active, sent, first])
        fireEvent.click(selectJob(id));
      expect(within(list).getByText("4 selected")).toBeTruthy();
      const moveBack = within(list).getByRole("button", {
        name: "Move back 4 selected",
      });
      expect(moveBack.textContent).toBe("Move back 4");
      // jsdom does not lay out flex rows. The actions themselves must wrap.
      expect(moveBack.parentElement?.classList.contains("flex-wrap")).toBe(
        true,
      );
      expect(within(list).getByRole("button", { name: "Clear" })).toBeTruthy();
      applySelected();
    } else if (scope === "selection") {
      await enterSelection();
      fireEvent.click(
        within(list).getByRole("button", { name: "Select all 5 matching" }),
      );
      fireEvent.click(selectJob(second));
      applySelected();
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: "Apply to all 2 jobs" }),
      );
    }
    await screen.findByText(
      scope === "tab" ? "Applying to 2 jobs" : "Applying to 1 job",
    );
    expect(applyJobs).toHaveBeenNthCalledWith(1, {
      selection:
        scope === "explicit"
          ? { ids: [blocked, active, sent, first] }
          : {
              filter: { stage, text: "" },
              except: scope === "selection" ? [second] : [],
            },
      bulk: true,
    });
    expect(screen.queryByText(/(?:wasn’t|weren’t) queued/)).toBeNull();
    expect(
      applications
        .forJobs([blocked, active, sent, first, second])
        .map((row) => [row.jobId, row.state]),
    ).toEqual([
      [blocked, "skipped"],
      [active, "queued"],
      [sent, "submitted"],
      [first, "queued"],
      ...(scope === "tab" ? [[second, "queued"]] : []),
    ]);
    if (scope !== "tab") {
      await enterSelection();
      fireEvent.click(selectJob(blocked));
      applySelected();
    } else {
      const title = store.getJob(blocked)!.title;
      fireEvent.click(
        await screen.findByRole("button", { name: new RegExp(`^${title},`) }),
      );
      const pane = await screen.findByRole("region", {
        name: `Resume for ${title}`,
      });
      fireEvent.click(within(pane).getByRole("button", { name: /^Apply$/ }));
    }
    await waitFor(() =>
      expect(applyJobs).toHaveBeenNthCalledWith(2, {
        selection: { ids: [blocked] },
      }),
    );
    expect(applications.forJobs([blocked])[0]?.state).toBe("queued");
  },
);

it("names the filtered Approved jobs Apply will take and offers no empty batch", async () => {
  approveOriginalResumesForTests(store, ids.slice(0, 2));
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Approved 2" }));
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find a shortlisted job" }),
    { target: { value: "Designer 1" } },
  );
  // One job: "Apply to 1 job", never "Apply to all 1 job".
  expect(
    await screen.findByRole("button", { name: "Apply to 1 job" }),
  ).toBeTruthy();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find a shortlisted job" }),
    { target: { value: "No such title" } },
  );
  await screen.findByText("No job matches “No such title”");
  // A no-match list offers the way back.
  expect(screen.getByRole("button", { name: "Clear filter" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Apply to all / })).toBeNull();
});

it("opens the next job when the open one leaves the tab, and nothing when the tab empties", async () => {
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const [first, second, third] = [...ids].reverse() as [number, number, number];
  await waitFor(() =>
    expect(detailTitle().textContent).toBe(store.getJob(first)!.title),
  );

  send(first);
  await waitFor(() =>
    expect(detailTitle().textContent).toBe(store.getJob(second)!.title),
  );

  send(second);
  send(third);
  await waitFor(() =>
    expect(
      screen.queryByRole("heading", {
        level: 2,
        name: /Instructional Designer/,
      }),
    ).toBeNull(),
  );
});

it.each(["page button", "first Select All"])(
  "applies only eligible jobs on this page of Approved via %s",
  async (scope) => {
    // A page holds fifty: with fifty-five approved, this page is fewer than all.
    ({ added: ids } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 52 }, (_, index) => job(index + 4)),
    }));
    const every = store
      .sql("SELECT id FROM jobs ORDER BY id")
      .all()
      .map((row) => (row as { id: number }).id);
    store.setStage(every, "shortlisted");
    approveOriginalResumesForTests(store, every);
    const applications = createApplicationStore(store);
    const [blocked, active] = createResumeCommandReads(store, () => [])
      .list({ stage: "resume", limit: 2 })
      .rows.map(({ id }) => id) as [number, number];
    applications.applyJobs({ selection: { ids: [blocked] } });
    const attempt = applications.claimNext()!;
    applications.skip(
      attempt.id,
      attempt.attempt,
      "Employer application cap reached.",
    );
    applications.applyJobs({ selection: { ids: [active] } });
    const applyJobs = vi.fn(
      (input: Parameters<typeof applications.applyJobs>[0]) =>
        Promise.resolve(applications.applyJobs(input)),
    );
    Object.assign(window.nestor, {
      jobFinder: {
        applyJobs,
        applicationsForJobs: () => Promise.resolve([]),
        onApplicationsChange: () => () => undefined,
      },
    });
    render(
      <MemoryRouter>
        <ToastProvider>
          <ShortlistedScreen />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Approved 55" }));
    expect(
      await screen.findByRole("button", { name: "Apply to all 53 jobs" }),
    ).toBeTruthy();
    if (scope === "first Select All") {
      const list = screen.getByRole("region", { name: "Approved resumes" });
      fireEvent.click(within(list).getByRole("button", { name: "Select" }));
      fireEvent.click(
        within(list).getByRole("checkbox", {
          name: "Select all 50 shown jobs",
        }),
      );
      fireEvent.click(
        within(list).getByRole("button", { name: "Apply to 48 selected" }),
      );
    } else {
      fireEvent.click(
        screen.getByRole("button", {
          name: "Apply to the 48 jobs on this page",
        }),
      );
    }
    await screen.findByText("Applying to 48 jobs");
    const sent = applyJobs.mock.calls[0]![0];
    expect(sent).toMatchObject({ bulk: true });
    expect("ids" in sent.selection && sent.selection.ids).toHaveLength(
      scope === "first Select All" ? 50 : 48,
    );
    expect(applications.forJobs([blocked, active])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ jobId: blocked, state: "skipped" }),
        expect.objectContaining({ jobId: active, state: "queued" }),
      ]),
    );
    expect(screen.queryByText(/(?:wasn’t|weren’t) queued/)).toBeNull();
  },
);

it("opens on Approved when nothing waits for review, and an empty tab offers the next step", async () => {
  approveOriginalResumesForTests(store, ids);
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  // Every resume is approved: the screen opens where the jobs are.
  await screen.findByRole("button", { name: "Apply to all 3 jobs" });
  fireEvent.click(screen.getByRole("button", { name: "To review 0" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "See 3 approved jobs" }),
  );
  await screen.findByRole("button", { name: "Apply to all 3 jobs" });
  for (const id of ids) send(id);
  // Both tabs are empty now: the way on is Find jobs.
  expect(await screen.findByRole("button", { name: "Find jobs" })).toBeTruthy();
});

it("stays on To review when its last resume is approved during the visit", async () => {
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await screen.findByRole("button", { name: "To review 3" });
  approveOriginalResumesForTests(store, ids);
  expect(
    await screen.findByRole("button", { name: "See 3 approved jobs" }),
  ).toBeTruthy();
});

it.each(["failed", "stopped"] as const)(
  "shows the recorded summary for a %s attempt",
  async (state) => {
    approveOriginalResumesForTests(store, ids);
    const applications = createApplicationStore(store);
    applications.applyJobs({ selection: { ids: [ids[0]!] } });
    const claimed = applications.claimNext()!;
    const reason =
      "The careers.example.test form returned 422 and showed that the employer had already received this application.";
    applications.finishPreparation({
      id: claimed.id,
      attempt: claimed.attempt,
      state,
      error: reason,
    });
    const read = vi.fn(() =>
      Promise.resolve({
        application: applications.getApplication(claimed.id),
        summary: "You've already applied for this job.",
        detail: reason,
      }),
    );
    Object.assign(window.nestor, {
      jobFinder: {
        applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
          Promise.resolve(applications.forJobs(jobIds)),
        getApplicationDetails: read,
        onApplicationsChange: () => () => undefined,
      },
    });
    render(
      <MemoryRouter>
        <ToastProvider>
          <ShortlistedScreen />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^Instructional Designer 1,/ }),
    );
    expect(
      await screen.findByText("You've already applied for this job."),
    ).toBeTruthy();
    expect(read).toHaveBeenCalledWith({ id: claimed.id });
    expect(
      screen.queryByText("Apply couldn’t finish this application."),
    ).toBeNull();
  },
);

it("says where Apply failed: the toast names the job, and Approved marks it with Try again and Apply by hand", async () => {
  approveOriginalResumesForTests(store, ids);
  const applications = createApplicationStore(store);
  const applyJobs = vi.fn(
    (input: Parameters<typeof applications.applyJobs>[0]) =>
      Promise.resolve(applications.applyJobs(input)),
  );
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs,
      applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
        Promise.resolve(applications.forJobs(jobIds)),
      onApplicationsChange: (
        listener: (change: { ids: number[] | null }) => void,
      ) => store.onChange((change) => listener({ ids: change.ids })),
    },
  });
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const first = ids[0]!;
  fireEvent.click(
    await screen.findByRole("button", { name: /^Instructional Designer 1,/ }),
  );
  const pane = await screen.findByRole("region", {
    name: "Resume for Instructional Designer 1",
  });
  fireEvent.click(within(pane).getByRole("button", { name: "Apply" }));
  await screen.findByText("Applying to 1 job");

  // Apply takes it, then fails before anything is sent.
  act(() => {
    const claimed = applications.claimNext()!;
    expect(claimed.jobId).toBe(first);
    applications.finishPreparation({
      id: claimed.id,
      attempt: claimed.attempt,
      state: "failed",
      error: "The application page did not load",
    });
  });

  // The failure replaces the Applying toast, naming the job.
  expect(
    await screen.findByText(
      "Couldn’t apply to Instructional Designer 1 at Acorn 1",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("Applying to 1 job")).toBeNull();
  expect(
    screen.getByText(
      "The application page did not load. It’s marked in Shortlisted, with Try again.",
    ),
  ).toBeTruthy();

  // Approved says so on the job, with its reason and two ways on.
  await waitFor(() =>
    expect(within(pane).getByText("Could not apply")).toBeTruthy(),
  );
  expect(
    within(pane).getByText("The application page did not load."),
  ).toBeTruthy();
  expect(within(pane).getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(
    within(pane).getByRole("button", { name: "Apply by hand" }),
  ).toBeTruthy();
  expect(within(pane).queryByRole("button", { name: "Apply" })).toBeNull();
  expect(
    await screen.findByRole("button", {
      name: /^Instructional Designer 1,.*Could not apply$/,
    }),
  ).toBeTruthy();
});

it("applies from To review with a written resume nobody approved: one job, the ticked ones, or all of the tab", async () => {
  const resumes = createResumeStore(store);
  const [writing, ...written] = ids as [number, ...number[]];
  for (const id of written) {
    resumes.startWriting(id, "original");
    resumes.finishWriting(id, null);
  }
  resumes.startWriting(writing, "original");
  const applications = createApplicationStore(store);
  const applyJobs = vi.fn(
    (input: Parameters<typeof applications.applyJobs>[0]) =>
      Promise.resolve(applications.applyJobs(input)),
  );
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs,
      applicationsForJobs: () => Promise.resolve([]),
      onApplicationsChange: () => () => undefined,
    },
  });
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await screen.findByRole("button", { name: "To review 3" });
  const [one, two] = written as [number, number];
  fireEvent.click(
    await screen.findByRole("button", {
      name: new RegExp(`^${store.getJob(one)!.title},`),
    }),
  );
  const pane = await screen.findByRole("region", {
    name: `Resume for ${store.getJob(one)!.title}`,
  });
  // Approve stays the person's own marker, beside Apply.
  expect(
    within(pane).getByRole("button", { name: /^Approve Original$/ }),
  ).toBeTruthy();
  fireEvent.click(within(pane).getByRole("button", { name: "Apply" }));
  await screen.findByText("Applying to 1 job");
  expect(applyJobs.mock.calls[0]![0]).toEqual({
    selection: { ids: [one] },
  });
  expect(applications.forJobs([one])[0]?.state).toBe("queued");
  expect(resumes.get(one)?.approvedAt).toBeNull();
  expect(store.getJob(one)?.stage).toBe("shortlisted");

  // The To review batch counts only the one still eligible to queue.
  fireEvent.click(
    await screen.findByRole("button", { name: "Apply to 1 job" }),
  );
  await screen.findByText("Applying to 1 job");
  expect(applyJobs.mock.calls[1]![0]).toEqual({
    selection: { filter: { stage: "shortlisted", text: "" }, except: [] },
    bulk: true,
  });
  fireEvent.click(await screen.findByText("1 job wasn’t queued"));
  expect(screen.getByText("Its resume is still being written.")).toBeTruthy();
  expect(screen.queryByText("This application is already queued.")).toBeNull();
  expect(applications.forJobs([two])[0]?.state).toBe("queued");
  expect(applications.forJobs([writing])).toEqual([]);
});

it("updates the header as original resumes become ready and queues both in one click", async () => {
  const applications = createApplicationStore(store);
  const resumes = createResumeStore(store);
  const [first, second, failed] = ids as [number, number, number];
  for (const id of ids) resumes.startWriting(id, "original");
  resumes.failWriting(failed, "Could not read the source file.");
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs: (input: Parameters<typeof applications.applyJobs>[0]) =>
        Promise.resolve(applications.applyJobs(input)),
      applicationsForJobs: () => Promise.resolve([]),
      onApplicationsChange: () => () => undefined,
    },
  });
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  expect(
    await screen.findByRole("button", { name: "No resumes ready to apply" }),
  ).toHaveProperty("disabled", true);
  act(() => {
    expect(resumes.finishWriting(first, null)).toBe(true);
    expect(resumes.finishWriting(second, null)).toBe(true);
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Apply to all 2 jobs" }),
  );
  expect(
    await screen.findByRole("button", { name: "Applying to 2 jobs" }),
  ).toHaveProperty("disabled", true);
  expect(
    applications
      .forJobs(ids)
      .map((row) => row.jobId)
      .sort(),
  ).toEqual([first, second]);
  fireEvent.click(await screen.findByText("1 job wasn’t queued"));
  expect(screen.getByText("Instructional Designer 3 at Acorn 3")).toBeTruthy();
  expect(
    screen.getByText("Resume writing failed. Could not read the source file."),
  ).toBeTruthy();
});

it("keeps Approve disabled on unwritten jobs while enabling Apply, updates allApplying, supports single-job retry on stopped/skipped unwritten jobs, and refreshes on settings change when writeResumesOnShortlist is off", async () => {
  const preferences = createPreferencesStore(store);
  preferences.settings.patch({ fields: { writeResumesOnShortlist: false } });
  const applications = createApplicationStore(store);
  const resumes = createResumeStore(store);
  const applyJobs = vi.fn(
    (input: Parameters<typeof applications.applyJobs>[0]) =>
      Promise.resolve(applications.applyJobs(input)),
  );
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs,
      applicationsForJobs: () => Promise.resolve([]),
      onApplicationsChange: () => () => undefined,
    },
  });

  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );

  // Header shows all 3 unwritten jobs ready for on-demand Apply.
  expect(
    await screen.findByRole("button", { name: "Apply to all 3 jobs" }),
  ).toHaveProperty("disabled", false);

  const list = screen.getByRole("region", { name: "Resumes to review" });
  fireEvent.click(within(list).getByRole("button", { name: "Select" }));

  // Select All: Approve must stay disabled (0 written ready resumes), while Apply is enabled for 3.
  const selectAll = await within(list).findByRole("checkbox", {
    name: /Select all/i,
  });
  fireEvent.click(selectAll);
  const approveButton = await within(list).findByRole("button", {
    name: "Approve 0 of 3 selected",
  });
  expect(approveButton).toHaveProperty("disabled", true);
  const bulkApplyButton = within(list).getByRole("button", {
    name: "Apply to 3 selected",
  });
  expect(bulkApplyButton).toHaveProperty("disabled", false);

  // Unchecking 1 unwritten job keeps Approve at 0 (disabled) and updates Apply to 2.
  const rowCheckboxes = within(list).getAllByRole("checkbox", {
    name: /^Select Instructional Designer /,
  });
  fireEvent.click(rowCheckboxes[0]!);
  expect(
    await within(list).findByRole("button", {
      name: "Approve 0 of 2 selected",
    }),
  ).toHaveProperty("disabled", true);
  expect(
    within(list).getByRole("button", { name: "Apply to 2 selected" }),
  ).toHaveProperty("disabled", false);

  // Exit select mode, then queue all 3 unwritten jobs so allApplying activates without written resumes.
  fireEvent.click(within(list).getByRole("button", { name: "Done" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Apply to all 3 jobs" }),
  );
  expect(
    await screen.findByRole("button", { name: "Applying to 3 jobs" }),
  ).toHaveProperty("disabled", true);

  // Mark job 1 as skipped (excluded from bulk Apply, eligible for explicit single-job retry).
  const [firstId] = ids as [number, number, number];
  act(() => {
    const claimed = applications.claimNext()!;
    if (claimed.jobId === firstId) {
      applications.skip(claimed.id, claimed.attempt, "Prior skip reason.");
    } else {
      let next = applications.claimNext();
      while (next) {
        if (next.jobId === firstId) {
          applications.skip(next.id, next.attempt, "Prior skip reason.");
          break;
        }
        next = applications.claimNext();
      }
    }
  });
  expect(resumes.get(firstId)).toBeNull();

  // Selecting only the skipped unwritten job enables single-job Apply retry (Apply 1), while Approve stays disabled.
  fireEvent.click(within(list).getByRole("button", { name: "Select" }));
  const firstCheckbox = await within(list).findByRole("checkbox", {
    name: `Select ${store.getJob(firstId)!.title}`,
  });
  fireEvent.click(firstCheckbox);
  expect(
    await within(list).findByRole("button", {
      name: "Approve 0 of 1 selected",
    }),
  ).toHaveProperty("disabled", true);
  const retrySingleApply = within(list).getByRole("button", {
    name: "Apply to 1 selected",
  });
  expect(retrySingleApply).toHaveProperty("disabled", false);
  fireEvent.click(retrySingleApply);
  await waitFor(() =>
    expect(applyJobs).toHaveBeenLastCalledWith({
      selection: { ids: [firstId] },
    }),
  );

  // Toggling writeResumesOnShortlist back ON (settings change) refreshes counts immediately!
  act(() => {
    for (const row of applications.forJobs(ids)) {
      applications.stop(row.id);
    }
  });
  // With writeResumesOnShortlist still false and all stopped (no error), header allows applying to all 3.
  expect(
    await screen.findByRole("button", { name: "Apply to all 3 jobs" }),
  ).toHaveProperty("disabled", false);

  act(() => {
    preferences.settings.patch({ fields: { writeResumesOnShortlist: true } });
  });
  expect(
    await screen.findByRole("button", { name: "No resumes ready to apply" }),
  ).toHaveProperty("disabled", true);
});

it("shows a sent-but-unconfirmed application as Sent? Check the site, not as applying", async () => {
  const applications = createApplicationStore(store);
  const resumes = createResumeStore(store);
  const [first, second] = ids as [number, number, number];
  for (const id of [first, second]) {
    resumes.startWriting(id, "original");
    expect(resumes.finishWriting(id, null)).toBe(true);
  }
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs: (input: Parameters<typeof applications.applyJobs>[0]) =>
        Promise.resolve(applications.applyJobs(input)),
      applicationsForJobs: () => Promise.resolve([]),
      onApplicationsChange: () => () => undefined,
    },
  });
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Apply to all 2 jobs" }),
  );
  expect(
    await screen.findByRole("button", { name: "Applying to 2 jobs" }),
  ).toBeTruthy();

  // Apply pressed Send on the second job and could not confirm it.
  act(() => {
    store
      .sql(`UPDATE applications SET state = 'uncertain' WHERE job_id = ?`)
      .run(second);
    store.notify({
      cause: "application",
      stages: ["shortlisted"],
      ids: [second],
      searchId: null,
    });
  });

  expect(
    await screen.findByRole("button", {
      name: "Applying to 1 job · 1 to check on the site",
    }),
  ).toBeTruthy();
  const row = screen.getByRole("button", { name: /^Instructional Designer 2,/ });
  expect(within(row).getByText("Sent? Check the site")).toBeTruthy();
  expect(within(row).queryByText("Applying…")).toBeNull();
  const firstRow = screen.getByRole("button", {
    name: /^Instructional Designer 1,/,
  });
  expect(within(firstRow).getByText("Applying…")).toBeTruthy();
});

it("surfaces unresolved employer Needs you blockers before bulk apply and lets the user apply without blocked employers", async () => {
  const applications = createApplicationStore(store);
  const resumes = createResumeStore(store);
  const { added } = store.saveFoundJobs({
    searchId: "employer-blocker",
    jobs: [
      {
        title: "Staff Backend Engineer",
        company: "Canonical",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.example.test/can-a",
        applyUrl: "https://boards.greenhouse.io/canonical/jobs/a",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "can-a",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Canonical A",
      },
      {
        title: "Platform Systems Engineer",
        company: "Canonical",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.example.test/can-b",
        applyUrl: "https://boards.greenhouse.io/canonical/jobs/b",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "can-b",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Canonical B",
      },
    ],
  });
  store.setStage(ids.slice(1), "found");
  store.setStage(added, "shortlisted");
  const [canA, canB] = added as [number, number];
  const unblockedJob = ids[0]!;
  for (const id of [canA, canB, unblockedJob]) {
    resumes.startWriting(id, "original");
    expect(resumes.finishWriting(id, null)).toBe(true);
  }
  // Canonical A has an open unresolved Needs you question.
  applications.applyJobs({ selection: { ids: [canA] } });
  const canAApp = applications.claimNext()!;
  applications.needsYou.request(
    {
      applicationId: canAApp.id,
      attempt: canAApp.attempt,
      fieldKey: "math_grade",
      kind: "question",
      key: "canonical_math_grade",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "What was your high school mathematics grade?",
      input: "text",
      options: [],
      reusePrompt: true,
    },
    { reuseAnswers: false },
  );

  const applySpy = vi.fn(
    (input: Parameters<typeof applications.applyJobs>[0]) =>
      Promise.resolve(applications.applyJobs(input)),
  );
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs: applySpy,
      applicationsForJobs: () => Promise.resolve([]),
      onApplicationsChange: () => () => undefined,
    },
  });

  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );

  const callout = await screen.findByText(/Canonical \(1 open · 1 app\)/u);
  expect(callout).toBeTruthy();
  const skipBlockedButton = await screen.findByRole("button", {
    name: "Apply without blocked employers (1)",
  });
  fireEvent.click(skipBlockedButton);

  await waitFor(() =>
    expect(applySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        bulk: true,
        skipEmployersWithOpenNeedsYou: true,
      }),
    ),
  );
  // Canonical B stayed skipped under employer_needs_you while the unblocked role queued.
  expect(
    await screen.findByText(/1 job wasn’t queued/u),
  ).toBeTruthy();
  expect(
    await screen.findByText(/Platform Systems Engineer at Canonical/u),
  ).toBeTruthy();
  expect(
    screen.getByText(/Canonical already has 1 unresolved Needs you item/u),
  ).toBeTruthy();
});
