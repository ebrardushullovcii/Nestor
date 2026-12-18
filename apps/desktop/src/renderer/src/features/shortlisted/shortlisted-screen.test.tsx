// @vitest-environment jsdom

import {
  AI_ACCESS_MESSAGES,
  NESTOR_REQUEST_REJECTED_MESSAGE,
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
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import { ShortlistedScreen } from "./shortlisted-screen";
import { ShortlistJobDetails } from "./shortlist-job-details";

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
  const preferences = createPreferencesStore(store);
  const reads = createResumeCommandReads(store, () => []);
  const onChange = (listener: Parameters<JobStore["onChange"]>[0]) =>
    store.onChange(listener);
  Object.assign(window, {
    nestor: {
      jobs: {
        onChange,
        run: (
          name: string,
          input?: { stage?: "shortlisted" | "resume"; text?: string; id?: number },
        ) => {
          if (name === "get_job") return Promise.resolve(store.getJob(input!.id!));
          if (name === "get_settings")
            return Promise.resolve(preferences.settings.read());
          if (name === "get_profile_goals")
            return Promise.resolve(preferences.goals.read());
          return Promise.resolve(
            name === "stage_counts"
              ? store.stageCounts()
              : name === "count_jobs"
                ? {
                    total: store.countJobs({
                      stage: input?.stage ?? "shortlisted",
                      text: input?.text ?? "",
                    }),
                  }
                : null,
          );
        },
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
  window.localStorage.removeItem("nestor.list.reviewQueue.v1");
  store.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const detailTitle = () =>
  screen.getByRole("heading", { level: 2, name: /Instructional Designer/ });

it.each([1, 2])("answers only the open role from Shortlisted with %i waiting questions",async (n)=>{
  const jobId=ids[0]!;
  const resumes=createResumeStore(store);
  resumes.startWriting(jobId,"original");
  resumes.finishWriting(jobId,null);
  store.sql("INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at) VALUES (393,?,'confirm_before_submit','needs_you',1,1,1)").run(jobId);
  const rows = Array.from({length:n},(_,i)=>({id:15+i,kind:"question"}));
  const run=vi.fn(()=>Promise.resolve([{id:1,parkedAt:"2026-01-01",kind:"question"},...rows]));
  Object.assign(window.nestor,{needsYou:{run}});
  function Where(){
    const route=useLocation();
    return <output data-testid="destination">{route.pathname}{route.search}</output>
  }
  render(<MemoryRouter initialEntries={[`/?jobId=${jobId}`]}><ToastProvider><ShortlistedScreen/><Where/></ToastProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button",{name:"Answer in Needs you"}));
  await waitFor(()=>expect(screen.getByTestId("destination").textContent).toContain("applicationId=393"));
  expect(run).toHaveBeenCalledWith("application_needs",{id:393});
  const params=new URLSearchParams(screen.getByTestId("destination").textContent.split("?")[1]);
  if(n===1){
    expect(params.get("stepId")).toBe("15");
    expect(params.get("view")).toBe("list");
  }else expect(params.get("view")).toBe("application");
});

it.each(["docked", "closed"])(
  "keeps the requested surface visible on resize with Assistant %s",
  async (sidebar) => {
    const style = document.createElement("style");
    style.textContent = '[data-detail-sheet="open"] > [data-detail-sheet-panel] { position: absolute; }';
    document.head.appendChild(style);
    let resize: ((width: number) => void) | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(element: Element) {
          if (element.hasAttribute("data-detail-sheet")) {
            resize = (width) =>
              this.callback(
                [{ contentRect: { width }, target: element } as ResizeObserverEntry],
                this,
              );
          }
        }
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      render(
        <MemoryRouter>
          <ToastProvider><ShortlistedScreen /></ToastProvider>
        </MemoryRouter>,
      );
      await screen.findByRole("heading", { level: 2, name: /Instructional Designer/ });
      expect(resize).toBeDefined();
      act(() => resize!(1350));
      document.documentElement.dataset.assistantSidebar = sidebar;
      act(() => resize!(900));
      expect(document.querySelector("[data-detail-sheet]")?.getAttribute("data-detail-sheet"))
        .toBe(sidebar === "docked" ? "closed" : "open");
      expect(document.documentElement.hasAttribute("data-reading-over-assistant")).toBe(false);
    } finally {
      style.remove();
      delete document.documentElement.dataset.assistantSidebar;
    }
  },
);

it("counts To review as the sidebar does and names the jobs Apply already handles", async () => {
  const jobId = ids[0]!;
  const resumes = createResumeStore(store);
  resumes.startWriting(jobId, "original");
  resumes.finishWriting(jobId, null);
  store
    .sql("INSERT INTO applications(id,job_id,mode,state,attempt,queued_at,updated_at) VALUES (394,?,'confirm_before_submit','needs_you',1,1,1)")
    .run(jobId);
  // The sidebar reads shortlistedToReview: 2 of the 3 shortlisted jobs.
  expect(store.stageCounts()).toMatchObject({ shortlisted: 3, shortlistedToReview: 2 });
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const tab = await screen.findByRole("button", {
    name: "To review 2, plus 1 Apply is handling",
  });
  expect(tab.textContent).toContain("+1 with Apply");
  // The list still shows every shortlisted job: 2 + 1.
  await screen.findByText("3 jobs");
});

it("never says eligibility is unclear beside a posting check's restriction", () => {
  const [unclear] = ids as [number];
  store.setFit([
    {
      id: unclear,
      score: 88,
      summary: "Remote, hiring countries not stated.",
      reasons: [],
      gaps: [],
      limit: { kind: "eligibility_unconfirmed", countries: [] },
    },
  ]);
  const saved = store.getJob(unclear)!;
  expect(saved.fit?.limit?.kind).toBe("eligibility_unconfirmed");
  const { rerender } = render(
    <ShortlistJobDetails
      job={saved}
      postingResult={{
        category: "place",
        reason: "Hires only in the United States, Spain, Brazil, Egypt and Argentina.",
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "Location restriction" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Eligibility unclear" })).toBeNull();
  expect(screen.queryByText(/Location not stated/u)).toBeNull();
  rerender(
    <ShortlistJobDetails
      job={saved}
      postingResult={{ category: "person_exclusion", reason: "Residents of Northland only." }}
    />,
  );
  expect(screen.queryByRole("heading", { name: "Eligibility unclear" })).toBeNull();
  // A closed or different posting says nothing about where it hires.
  rerender(
    <ShortlistJobDetails
      job={saved}
      postingResult={{ category: "closed", reason: "The posting closed." }}
    />,
  );
  expect(screen.getByRole("heading", { name: "Eligibility unclear" })).toBeTruthy();
  rerender(<ShortlistJobDetails job={saved} />);
  expect(screen.getByRole("heading", { name: "Eligibility unclear" })).toBeTruthy();
});

it("shows a shared posting age once and separates observations from different days", () => {
  const saved = store.getJob(ids[0]!)!;
  const card = { text: "2 days ago", observedAt: "2026-12-10T12:30:00.000Z" };
  const details = (observedAt: string) => (
    <ShortlistJobDetails
      job={{
        ...saved,
        postedAt: "2026-12-08T12:30:00.000Z",
        facts: {
          ...saved.facts,
          postingDateEvidence: { card, detail: { ...card, observedAt } },
        },
      }}
    />
  );
  const { rerender } = render(details("2026-12-10T12:35:00.000Z"));
  const dates = screen.getByLabelText("Posting dates");
  expect(dates.textContent).toContain("Board and listing");
  expect(dates.textContent?.match(/2 days ago/g)).toHaveLength(1);
  expect(dates.textContent).toContain("2026-12-08");
  rerender(details("2026-12-12T12:30:00.000Z"));
  expect(dates.textContent?.match(/2 days ago/g)).toHaveLength(2);
  expect(dates.textContent).not.toContain("Board and listing");
});

it("shows waiting totals for every matching job beyond the first page", async () => {
  const more = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 80 }, (_, i) => job(i + 4)),
  });
  store.setStage(more.added, "shortlisted");
  store.sql(`INSERT INTO applications(job_id,mode,state,attempt,queued_at,updated_at)
    SELECT id,'confirm_before_submit','needs_you',1,1,1 FROM jobs`).run();
  render(<MemoryRouter><ToastProvider><ShortlistedScreen /></ToastProvider></MemoryRouter>);
  const picker = await screen.findByRole("combobox", { name: "Filter by status" });
  await within(picker).findByText("Needs you (83)");
  fireEvent.change(picker, { target: { value: "needs_you" } });
  await screen.findByRole("button", { name: "83 waiting on you" });
});

it("shows the selected role's eligibility note before Apply", async () => {
  const id = ids[0]!;
  const note = "You live in Kosovo and this job requires current UK residence.";
  store.recordEmployerPageLocation(id, {
    pageUrl: store.getJob(id)!.url,
    quote: "Applicants must currently live in the UK.",
    eligibilityNote: note,
  });
  const resumes = createResumeStore(store);
  resumes.startWriting(id, "original");
  resumes.finishWriting(id, null);
  render(
    <MemoryRouter initialEntries={[`/?jobId=${id}`]}>
      <ToastProvider><ShortlistedScreen /></ToastProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByText(note)).toBeTruthy();
  expect(createApplicationStore(store).forJobs([id])).toHaveLength(0);
});

it("separates posting restrictions from available jobs and applies only to matches", async () => {
  const resumes = createResumeStore(store);
  for (const id of ids) {
    resumes.startWriting(id, "original");
    if (id === 1)
      resumes.failWriting(id, "Not hiring here", undefined, {
        postingResult: {category:"place", reason:"Not hiring here"},
      });
    else resumes.finishWriting(id, null);
  }
  const applications = createApplicationStore(store);
  const applyJobs = vi.fn(
    (input: Parameters<typeof applications.applyJobs>[0]) => Promise.resolve(applications.applyJobs(input)),
  );
  Object.assign(window.nestor, {
    jobFinder: {applyJobs,applicationsForJobs:()=>Promise.resolve([]),onApplicationsChange:()=>()=>undefined},
  });
  render(<MemoryRouter><ToastProvider><ShortlistedScreen /></ToastProvider></MemoryRouter>);
  const picker = await screen.findByRole("combobox", { name: "Filter by status" });
  await within(picker).findByText("Location restriction (1)");
  fireEvent.change(picker, {target:{value:"place"}});
  await waitFor(() => expect(detailTitle().textContent).toBe("Instructional Designer 1"));
  expect(screen.queryByRole("button",{name:"Apply to all 2 jobs"})).toBeNull();
  expect(screen.getByText("Matching jobs")).toBeTruthy();
  fireEvent.change(picker, {target:{value:"can_apply"}});
  const apply = await screen.findByRole("button",{name:"Apply to all 2 jobs"});
  fireEvent.click(apply);
  await waitFor(() => expect(applyJobs).toHaveBeenCalledWith({
    selection:{filter:{stage:"shortlisted",text:"",shortlistStatus:"can_apply"},except:[]},bulk:true,
  }));
  expect(store.sql("SELECT job_id FROM applications ORDER BY job_id").all()).toEqual([{job_id:2},{job_id:3}]);
  await waitFor(() => expect((picker as HTMLSelectElement).value).toBe(""));
  expect(screen.queryByText("No jobs match this status")).toBeNull();
  await within(picker).findByText("Applying (2)");
  await within(picker).findByText("Location restriction (1)");
  expect(applyJobs).toHaveBeenCalledTimes(1);
});

it("opens a linked job beyond the loaded page with its own Apply action, then respects a new filter", async () => {
  const id = ids[0]!;
  const more = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 80 }, (_, i) => job(i + 4)),
  });
  store.setStage(more.added, "shortlisted");
  createPreferencesStore(store).settings.patch({
    fields: { writeResumesOnShortlist: false },
  });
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
    <MemoryRouter initialEntries={[`/?jobId=${id}`]}>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const pane = await screen.findByRole("region", {
    name: "Resume for Instructional Designer 1",
  });
  const button = await within(pane).findByRole("button", { name: "Apply" });
  expect(document.querySelector(`[data-list-row-id="${id}"]`)).toBeTruthy();
  fireEvent.click(button);
  await waitFor(() =>
    expect(applyJobs).toHaveBeenCalledWith({ selection: { ids: [id] } }),
  );
  fireEvent.change(document.getElementById("shortlisted-filter")!, {
    target: { value: "Acorn 72" },
  });
  await waitFor(() =>
    expect(detailTitle().textContent).toBe("Instructional Designer 72"),
  );
  expect(document.querySelector(`[data-list-row-id="${id}"]`)).toBeNull();
  expect(applyJobs).toHaveBeenCalledTimes(1);
});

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
      fireEvent.click(
        await within(list).findByRole("button", { name: "Select" }),
      );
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

function showTabs() {
  const request = JSON.stringify({ stage: "resume", selectedIds: [ids[0]] });
  render(
    <MemoryRouter>
      <Link to={`/?jobs=${encodeURIComponent(request)}`}>
        Assistant selection
      </Link>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
}

const switchTab = (name: RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const selectShown = () =>
  fireEvent.keyDown(window, { key: "a", ctrlKey: true });
const scroller = () =>
  document.querySelector<HTMLElement>("[data-list-scroll-region]")!;

it("restores the Approved list, filter, open job and scroll without restoring bulk selections", async () => {
  approveOriginalResumesForTests(store, ids);
  showTabs();
  switchTab(/^Approved/);
  const filter = await screen.findByRole("searchbox", { name: "Find a shortlisted job" });
  fireEvent.change(filter, { target: { value: "Designer" } });
  fireEvent.click(await screen.findByRole("button", { name: /^Instructional Designer 2,/ }));
  await screen.findByRole("heading", { name: "Instructional Designer 2" });
  selectShown();
  scroller().scrollTop = 128;
  fireEvent.scroll(scroller());
  cleanup();
  showTabs();
  await screen.findByRole("heading", { name: "Instructional Designer 2" });
  expect(screen.getByDisplayValue("Designer")).toBeTruthy();
  expect(scroller().scrollTop).toBe(128);
  expect(screen.queryByText(/3 selected/)).toBeNull();
});

it("returns to 200 chosen Approved jobs, their open row and an independent scroll position without rereading pages", async () => {
  const more = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 205 }, (_, n) => job(n + 4)),
  });
  store.setStage(more.added, "shortlisted");
  approveOriginalResumesForTests(store, more.added);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-list-scroll-region") ? 400 : 0;
    },
  );
  let loadMore!: () => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        loadMore = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  const run = vi.spyOn(window.nestor.resumes, "run");
  showTabs();
  await screen.findByRole("heading", { name: "Instructional Designer 3" });
  switchTab(/^Approved 205/);
  await screen.findByRole("heading", { name: "Instructional Designer 208" });
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      loadMore();
      await Promise.resolve();
    });
  }
  fireEvent.scroll(scroller(), { target: { scrollTop: 180 * 92 } });
  const open = more.added[24]!;
  fireEvent.click(
    scroller().querySelector(`[data-list-row-id="${open}"] [aria-controls]`)!,
  );
  await screen.findByRole("heading", { name: "Instructional Designer 28" });
  selectShown();
  expect(screen.getByText("200 selected")).toBeTruthy();
  fireEvent.scroll(scroller(), { target: { scrollTop: 190 * 92 } });
  run.mockClear();
  switchTab(/^To review 3/);
  await screen.findByRole("heading", { name: "Instructional Designer 3" });
  expect(scroller().scrollTop).toBe(0);
  expect(screen.getByRole("button", { name: "Select" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "x" });
  fireEvent.scroll(scroller(), { target: { scrollTop: 53 } });
  switchTab(/^Approved 205/);
  await screen.findByRole("heading", { name: "Instructional Designer 28" });
  expect(scroller().scrollTop).toBe(190 * 92);
  expect(screen.getByText("200 selected")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Apply to 200 selected" }),
  ).toBeTruthy();
  switchTab(/^To review 3/);
  expect(scroller().scrollTop).toBe(53);
  expect(screen.getByText("1 selected")).toBeTruthy();
  expect(
    run.mock.calls.filter(([name]) => name === "list_shortlisted"),
  ).toHaveLength(0);
});

it("keeps Clear and Done local, honors Assistant picks and drops changed search scopes", async () => {
  approveOriginalResumesForTests(store, ids.slice(0, 2));
  showTabs();
  await screen.findByRole("heading", { name: "Instructional Designer 3" });
  selectShown();
  switchTab(/^Approved 2/);
  await screen.findByRole("heading", { name: "Instructional Designer 2" });
  selectShown();
  switchTab(/^To review 1/);
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  fireEvent.click(screen.getByText("Assistant selection"));
  await screen.findByRole("region", { name: "Approved resumes" });
  expect(screen.getByText("1 selected")).toBeTruthy();
  expect(
    screen
      .getByRole("checkbox", { name: "Select Instructional Designer 1" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  switchTab(/^To review 1/);
  expect(screen.getByText("Tick jobs")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  switchTab(/^Approved 2/);
  expect(screen.getByText("1 selected")).toBeTruthy();
  switchTab(/^To review 1/);
  expect(screen.getByRole("button", { name: "Select" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Find a shortlisted job"), {
    target: { value: "Acorn 2" },
  });
  switchTab(/^Approved 2/);
  await screen.findByRole("heading", { name: "Instructional Designer 2" });
  expect(screen.getByText("Tick jobs")).toBeTruthy();
  expect(screen.queryByText("1 selected")).toBeNull();
});

it("uses only the restored Approved filter and exclusions, even if Apply finishes in To review", async () => {
  approveOriginalResumesForTests(store, ids.slice(0, 2));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const applyJobs = vi.fn(async () => {
    await pending;
    return { queued: 1, queuedJobIds: [ids[0]], skipped: [] };
  });
  Object.assign(window.nestor, {
    jobFinder: { applyJobs, onApplicationsChange: () => () => undefined },
  });
  showTabs();
  await screen.findByRole("heading", { name: "Instructional Designer 3" });
  fireEvent.keyDown(window, { key: "x" });
  switchTab(/^Approved 2/);
  await screen.findByRole("heading", { name: "Instructional Designer 2" });
  selectShown();
  fireEvent.keyDown(window, { key: "x" });
  switchTab(/^To review 1/);
  switchTab(/^Approved 2/);
  fireEvent.click(screen.getByRole("button", { name: "Apply to 1 selected" }));
  await waitFor(() =>
    expect(applyJobs).toHaveBeenCalledWith({
      selection: { filter: { stage: "resume", text: "" }, except: [ids[1]] },
      bulk: true,
    }),
  );
  switchTab(/^To review 1/);
  await act(async () => {
    finish();
    await pending;
  });
  expect(screen.getByText("1 selected")).toBeTruthy();
  expect(
    screen
      .getByRole("checkbox", { name: "Select Instructional Designer 3" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  switchTab(/^Approved 2/);
  expect(screen.getByRole("button", { name: "Select" })).toBeTruthy();
});

it("forgets a moved row while away without selecting the next row in its place", async () => {
  approveOriginalResumesForTests(store, ids.slice(0, 2));
  showTabs();
  await screen.findByRole("heading", { name: "Instructional Designer 3" });
  switchTab(/^Approved 2/);
  await screen.findByRole("heading", { name: "Instructional Designer 2" });
  fireEvent.keyDown(window, { key: "x" });
  switchTab(/^To review 1/);
  await screen.findByRole("heading", { name: "Instructional Designer 3" });
  store.setStage([ids[1]!], "found");
  switchTab(/^Approved /);
  // While the change read is in flight, a stale action must not be available.
  expect(
    screen.queryByRole("button", { name: "Move back 1 selected" }),
  ).toBeNull();
  await screen.findByRole("heading", { name: "Instructional Designer 1" });
  expect(screen.queryByText("1 selected")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Move back 1 selected" }),
  ).toBeNull();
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

it.each(["page", "account"])("distinguishes a failed page from an automatic account retry (%s)", async (cause) => {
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
      error: cause === "account" ? AI_ACCESS_MESSAGES.funding : "The application page did not load",
    });
  });

  if (cause === "account") {
    expect(await screen.findByText("1 application waiting for AI access")).toBeTruthy();
    expect(await within(pane).findByText("Waiting for AI access")).toBeTruthy();
    expect(within(pane).getByText(/will retry automatically/)).toBeTruthy();
    expect(within(pane).getByRole("button", { name: "Open in Applications" })).toBeTruthy();
    expect(within(pane).queryByRole("button", { name: /Try again|Apply by hand/ })).toBeNull();
    // After Stop, "Apply will retry automatically" is no longer true: the
    // toast leaves rather than showing again from under "Stop requested.".
    act(() => {
      const id = applications.forJobs([first])[0]!.id;
      expect(applications.stopByCause(id, "person")).toBe(true);
    });
    await waitFor(() =>
      expect(screen.queryByText("1 application waiting for AI access")).toBeNull(),
    );
    expect(applications.forJobs([first])[0]?.state).toBe("stopped");
    return;
  }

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

it.each(["before", "after", "lost receipt"])(
  "says an application queued offline waits for a connection (offline %s Apply)",
  async (when) => {
    approveOriginalResumesForTests(store, ids);
    const applications = createApplicationStore(store);
    Object.assign(window.nestor, {
      jobFinder: {
        applyJobs: (input: Parameters<typeof applications.applyJobs>[0]) =>
          Promise.resolve(applications.applyJobs(input)),
        applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
          Promise.resolve(applications.forJobs(jobIds)),
        onApplicationsChange: (
          listener: (change: { ids: number[] | null }) => void,
        ) => store.onChange((change) => listener({ ids: change.ids })),
      },
    });
    const onLine = vi.spyOn(navigator, "onLine", "get");
    const goOffline = () => {
      onLine.mockReturnValue(false);
      act(() => void window.dispatchEvent(new Event("offline")));
    };
    try {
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
      const pane = await screen.findByRole("region", {
        name: "Resume for Instructional Designer 1",
      });
      if (when === "before") goOffline();
      fireEvent.click(within(pane).getByRole("button", { name: "Apply" }));
      if (when !== "before") {
        await screen.findByText("Applying to 1 job");
        if (when === "lost receipt") act(() => { applications.claimNext(); });
        goOffline();
      }
      expect(
        await screen.findByText("1 application waiting for a connection"),
      ).toBeTruthy();
      expect(screen.getByText("Apply continues when you reconnect.")).toBeTruthy();
      expect(screen.queryByText("Applying to 1 job")).toBeNull();
      if (when === "lost receipt") {
        const row = applications.forJobs([ids[0]!])[0]!;
        act(() => {
          expect(applications.beginSubmission(row.id, row.attempt)).toBe(true);
          applications.submissionUnknown(row.id, row.attempt);
        });
        await waitFor(() =>
          expect(screen.queryByText("Apply continues when you reconnect.")).toBeNull(),
        );
        expect(applications.getApplication(row.id)?.state).toBe("uncertain");
        return;
      }
      expect(applications.forJobs([ids[0]!])[0]?.state).toBe("queued");

      // Back online, the wait is over and the notice leaves.
      onLine.mockReturnValue(true);
      act(() => void window.dispatchEvent(new Event("online")));
      await waitFor(() =>
        expect(
          screen.queryByText("1 application waiting for a connection"),
        ).toBeNull(),
      );
      expect(applications.forJobs([ids[0]!])[0]?.state).toBe("queued");
    } finally {
      onLine.mockRestore();
    }
  },
);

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

it.each(["written", "on demand"] as const)(
  "Apply in the open resume (%s) leaves the checked jobs for the list action",
  async (state) => {
    const resumes = createResumeStore(store);
    if (state === "on demand") {
      createPreferencesStore(store).settings.patch({
        fields: { writeResumesOnShortlist: false },
      });
    } else {
      for (const id of ids) {
        resumes.startWriting(id, "original");
        resumes.finishWriting(id, null);
      }
    }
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
    const [active, other] = ids as [number, number];
    const list = await screen.findByRole("region", {
      name: "Resumes to review",
    });
    const title = store.getJob(active)!.title;
    fireEvent.click(
      await within(list).findByRole("button", {
        name: new RegExp(`^${title},`),
      }),
    );
    const pane = await screen.findByRole("region", {
      name: `Resume for ${title}`,
    });
    fireEvent.click(within(list).getByRole("button", { name: "Select" }));
    const checked = within(list).getByRole("checkbox", {
      name: `Select ${store.getJob(other)!.title}`,
    });
    fireEvent.click(checked);
    expect(within(pane).getByText(/affect only this job/)).toBeTruthy();
    if (state === "on demand") {
      expect(within(list).getAllByText("Ready to apply")).toHaveLength(3);
      expect(
        within(pane).queryByRole("button", { name: /^Approve/ }),
      ).toBeNull();
      expect(pane.querySelector("[data-resume-writing]")).toBeNull();
      fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
      expect(applyJobs).not.toHaveBeenCalled();
      expect(
        within(pane).getByText(store.getJob(active)!.description),
      ).toBeTruthy();
      expect(
        within(pane).queryByText(store.getJob(other)!.description),
      ).toBeNull();
    } else {
      fireEvent.click(
        within(pane).getByRole("button", { name: "Job details" }),
      );
      const details = await screen.findByRole("dialog", { name: title });
      expect(
        within(details).getByText(store.getJob(active)!.description),
      ).toBeTruthy();
      expect(
        within(details).queryByText(store.getJob(other)!.description),
      ).toBeNull();
      fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
      expect(applyJobs).not.toHaveBeenCalled();
      fireEvent.click(within(details).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    const apply = within(pane).getByRole("button", { name: "Apply" });
    fireEvent.click(apply);
    fireEvent.click(apply);
    await screen.findByText("Applying to 1 job");
    await within(pane).findByRole("button", { name: "Open in Applications" });
    expect(within(pane).queryByRole("button", { name: "Apply" })).toBeNull();
    expect(within(pane).queryByText("Write resume now")).toBeNull();
    expect(pane.querySelector("[data-resume-writing]")).toBeNull();
    expect(applyJobs).toHaveBeenCalledExactlyOnceWith({
      selection: { ids: [active] },
    });
    expect(checked.getAttribute("aria-checked")).toBe("true");
    expect(applications.forJobs([other])).toEqual([]);
    fireEvent.click(
      within(list).getByRole("button", { name: "Apply to 1 selected" }),
    );
    await waitFor(() =>
      expect(applyJobs).toHaveBeenLastCalledWith({
        selection: { ids: [other] },
      }),
    );
  },
);

it("uses the profile level for a first draft and requests it once without changing settings or applying", async () => {
  const preferences = createPreferencesStore(store);
  preferences.settings.patch({ fields: { writeResumesOnShortlist: false } });
  preferences.goals.patch({ fields: { tailoringMode: "conservative" } });
  const resumes = createResumeStore(store);
  const id = ids[0]!;
  const read = window.nestor.resumes.run.bind(window.nestor.resumes);
  const run = vi
    .spyOn(window.nestor.resumes, "run")
    .mockImplementation(
      <K extends ResumeCommandName>(name: K, input: ResumeCommandInput<K>) =>
        name === "rewrite_resume"
          ? (Promise.resolve(null) as Promise<ResumeCommandOutputs[K]>)
          : read(name, input),
    );
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: /^Instructional Designer 1,.*Ready to apply$/,
    }),
  );
  const pane = within(
    await screen.findByRole("region", {
      name: "Resume for Instructional Designer 1",
    }),
  );
  await pane.findByRole("button", { name: "Light", pressed: true });
  expect(pane.getByText(/write the Light resume when you apply/)).toBeTruthy();
  expect(run).not.toHaveBeenCalledWith("rewrite_resume", expect.anything());
  const write = pane.getByRole("button", { name: "Write resume now" });
  fireEvent.click(write);
  fireEvent.click(write);
  await pane.findByText(/Resume requested/);
  expect(pane.queryByText("Write resume now")).toBeNull();
  expect(run.mock.calls.filter(([name]) => name === "rewrite_resume")).toEqual([
    ["rewrite_resume", { jobId: id }],
  ]);
  expect(run).not.toHaveBeenCalledWith("set_resume_level", expect.anything());
  act(() => {
    resumes.startWriting(id, "light");
  });
  await pane.findByText("Writing the Light resume…");
  expect(pane.queryByRole("button", { name: "Apply" })).toBeNull();
  act(() => {
    resumes.finishWriting(
      id,
      ResumeDraftSchema.parse({
        id: "review-draft",
        jobId: String(id),
        status: "draft",
        templateId: "classic_ats",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    );
  });
  expect(
    await pane.findByRole("button", { name: "Approve Light" }),
  ).toHaveProperty("disabled", false);
  expect(preferences.settings.read().writeResumesOnShortlist).toBe(false);
  expect(createApplicationStore(store).forJobs(ids)).toEqual([]);
});

it("uses the job’s queued level and follows changes to automatic writing in the row and pane", async () => {
  const preferences = createPreferencesStore(store);
  const resumes = createResumeStore(store);
  resumes.startWriting(ids[0]!, "light");
  resumes.finishWriting(
    ids[0]!,
    ResumeDraftSchema.parse({
      id: "previous-level",
      jobId: String(ids[0]),
      status: "draft",
      templateId: "classic_ats",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
  );
  resumes.setLevel(ids[0]!, "aggressive");
  store.setStage([ids[1]!], "found");
  preferences.settings.patch({
    fields: { resumeApplicationMode: "original_resume" },
  });
  store.setStage([ids[1]!], "shortlisted");
  expect(resumes.get(ids[1]!)).toBeNull();
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const row = await screen.findByRole("button", {
    name: /^Instructional Designer 1,.*Waiting$/,
  });
  fireEvent.click(row);
  const pane = within(
    await screen.findByRole("region", {
      name: "Resume for Instructional Designer 1",
    }),
  );
  await pane.findByText("Waiting to write the Aggressive resume");
  expect(pane.queryByRole("button", { name: "Apply" })).toBeNull();
  act(() => {
    preferences.settings.patch({ fields: { writeResumesOnShortlist: false } });
  });
  await pane.findByText(/Aggressive resumes require your review and approval/);
  expect(pane.queryByRole("button", { name: "PDF" })).toBeNull();
  expect(pane.getByRole("button", { name: "Write resume now" })).toBeTruthy();
  await waitFor(() => expect(row.textContent).toContain("Needs approval"));
  expect(pane.queryByRole("button", { name: "Apply" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Instructional Designer 2,.*Ready to apply$/,
    }),
  );
  const original = within(
    await screen.findByRole("region", {
      name: "Resume for Instructional Designer 2",
    }),
  );
  expect(
    await original.findByRole("button", { name: "Original", pressed: true }),
  ).toBeTruthy();
  expect(original.getByRole("button", { name: "Open file" })).toBeTruthy();
  expect(original.queryByText("Write resume now")).toBeNull();
  expect(original.getByRole("button", { name: "Apply" })).toHaveProperty(
    "disabled",
    false,
  );
  fireEvent.click(row);
  await screen.findByText(/Aggressive resumes require your review and approval/);
  act(() => {
    preferences.settings.patch({ fields: { writeResumesOnShortlist: true } });
  });
  await screen.findByText("Waiting to write the Aggressive resume");
  await waitFor(() => expect(row.textContent).toContain("Waiting"));
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

it("shows a parked request with a retry and keeps an old draft out of a failed level", async () => {
  const resumes = createResumeStore(store);
  const id = ids[0]!;
  resumes.startWriting(id, "light");
  resumes.finishWriting(
    id,
    ResumeDraftSchema.parse({
      id: "last-good-draft",
      jobId: String(id),
      status: "draft",
      templateId: "classic_ats",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
  );
  resumes.setLevel(id, "tailored");
  const lease = resumes.startWritingLease(id, "tailored")!;
  resumes.parkWriting(id, NESTOR_REQUEST_REJECTED_MESSAGE, lease);
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: /^Instructional Designer 1,.*Writing paused$/,
    }),
  );
  await screen.findByText(NESTOR_REQUEST_REJECTED_MESSAGE);
  expect(screen.queryByText(/Waiting to write the Tailored/)).toBeNull();
  expect(screen.getByRole("button", { name: "Write again" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "PDF" })).toBeNull();
  act(() => {
    const next = resumes.startWritingLease(id, "tailored")!;
    resumes.failWriting(id, "Could not write the new level.", next);
  });
  await screen.findByText("Could not write the new level.");
  expect(screen.queryByRole("button", { name: "PDF" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(resumes.get(id)?.draft?.id).toBe("last-good-draft");
});

function legacyFailure(id: number, message: string) {
  store
    .sql(
      `INSERT INTO resumes(job_id, level, state, error, updated_at)
    VALUES (?, 'tailored', 'failed', ?, ?)`,
    )
    .run(id, message, Date.now());
}

function recordRewriteRequests() {
  const read = window.nestor.resumes.run.bind(window.nestor.resumes);
  const run = vi
    .spyOn(window.nestor.resumes, "run")
    .mockImplementation(
      <K extends ResumeCommandName>(name: K, input: ResumeCommandInput<K>) =>
        name === "rewrite_resume"
          ? (Promise.resolve(null) as Promise<ResumeCommandOutputs[K]>)
          : read(name, input),
    );
  return () =>
    run.mock.calls
      .filter(([name]) => name === "rewrite_resume")
      .map(([, input]) => input);
}

it("keeps legacy posting outcomes separate from writing errors and shows the full earlier Fit", async () => {
  const [place, intake, person] = ids as [number, number, number];
  store.setFit([
    {
      id: place,
      score: 93,
      summary: "Strong portfolio.",
      reasons: ["Design experience"],
      gaps: [],
    },
  ]);
  legacyFailure(
    place,
    "The posting is region-ineligible: Residence required: Northland only.",
  );
  legacyFailure(
    intake,
    "The posting is not accepting active applications: Waitlist only.",
  );
  legacyFailure(
    person,
    "The posting is excluded for this candidate: A previous application is on file.",
  );
  const requests = recordRewriteRequests();
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  const row = await screen.findByRole("button", {
    name: /^Instructional Designer 1, 93, Earlier score,.*Location restriction$/,
  });
  fireEvent.click(row);
  await screen.findByText("Residence required: Northland only.");
  expect(screen.getByText("Strong portfolio.")).toBeTruthy();
  expect(screen.getByText("Design experience")).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "Earlier score · 93" }),
  ).toBeTruthy();
  expect(screen.getByText("Intake closed")).toBeTruthy();
  expect(screen.getByText("Eligibility restriction")).toBeTruthy();
  expect(screen.queryByText("Not written")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Retry / })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Recheck 3 postings" }),
  ).toBeTruthy();
  expect(requests()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Recheck posting" }));
  await waitFor(() =>
    expect(requests()).toEqual([
      { jobId: place, expectedFailedAt: createResumeStore(store).get(place)!.updatedAt },
    ]),
  );
  expect(store.getJob(place)?.fit?.score).toBe(93);
  expect(store.getJob(place)?.stage).toBe("shortlisted");
});

it("retries genuine failures without interpreting ambiguous Fit, location or quoted posting messages", async () => {
  const [ambiguous, failed, restricted] = ids as [number, number, number];
  const resumes = createResumeStore(store);
  store.setFit([
    {
      id: ambiguous,
      score: 80,
      summary: "Remote, location unclear.",
      reasons: [],
      gaps: [],
      limit: { kind: "eligibility_unconfirmed", countries: [] },
    },
  ]);
  legacyFailure(
    ambiguous,
    "Could not verify location. The posting is region-ineligible: quoted by provider.",
  );
  resumes.startWriting(failed, "light");
  resumes.failWriting(
    failed,
    "The posting is region-ineligible: quoted by provider.",
  );
  resumes.startWriting(restricted, "aggressive");
  resumes.failWriting(restricted, "Old display copy", undefined, {
    postingResult: { category: "place", reason: "Northland only." },
  });
  const requests = recordRewriteRequests();
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry 2 failures" }),
  );
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(requests()).toEqual(
    expect.arrayContaining(
      [ambiguous, failed].map((jobId) => ({
        jobId,
        expectedFailedAt: resumes.get(jobId)!.updatedAt,
      })),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  for (const n of [2, 3])
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: `Select Instructional Designer ${n}`,
      }),
    );
  expect(screen.getByRole("button", { name: "Retry 1 failure" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Recheck 1 posting" }));
  await waitFor(() =>
    expect(requests().at(-1)).toEqual({
      jobId: restricted,
      expectedFailedAt: resumes.get(restricted)!.updatedAt,
    }),
  );
  expect(requests()).toHaveLength(3);
});

it("uses the whole filter for retries and honors select-all exclusions beyond the loaded page", async () => {
  const more = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 52 }, (_, i) => job(i + 4)),
  }).added;
  store.setStage(more, "shortlisted");
  for (const id of [...ids, ...more])
    legacyFailure(id, "The posting is region-ineligible: Northland only.");
  const requests = recordRewriteRequests();
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await screen.findByRole("button", { name: "Recheck 55 postings" });
  fireEvent.click(screen.getByRole("button", { name: "Select" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Select all 55 matching" }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Select Instructional Designer 55" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Recheck 54 postings" }));
  // Bulk recheck of closed/region-restricted postings requires explicit confirmation.
  expect(requests()).toHaveLength(0);
  fireEvent.click(
    await screen.findByRole("button", { name: "Confirm recheck (54)" }),
  );
  await waitFor(() => expect(requests()).toHaveLength(54));
  expect(requests()).toContainEqual(expect.objectContaining({ jobId: ids[0] }));
  expect(requests()).not.toContainEqual(
    expect.objectContaining({ jobId: more.at(-1) }),
  );
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Acorn 21" },
  });
  expect(
    await screen.findByRole("button", { name: "Recheck 1 posting" }),
  ).toBeTruthy();
});

it("separates recoverable reads from writing failures and clears the notice when a recheck succeeds", async () => {
  const resumes = createResumeStore(store);
  createPreferencesStore(store).settings.patch({
    fields: { writeResumesOnShortlist: false },
  });
  const [failed, recoverable] = ids as [number, number];
  resumes.startWriting(failed, "light");
  resumes.failWriting(failed, "Could not write this resume.");
  const reason =
    "Could not verify this posting because a site security check blocked access.";
  legacyFailure(recoverable, `The resume could not be written: ${reason}`);
  store
    .sql("UPDATE resumes SET recoverable_read=1 WHERE job_id=?")
    .run(recoverable);
  const requests = recordRewriteRequests();
  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: /^Instructional Designer 1,.*Not written$/,
    }),
  );
  await screen.findByText("Could not write this resume.");
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(screen.getByRole("button", { name: "Write again" })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", {
      name: /^Instructional Designer 2,.*Posting unverified$/,
    }),
  );
  await screen.findByText(reason);
  expect(screen.queryByText(/The resume could not be written/)).toBeNull();
  expect(screen.getByText(/Apply can try again/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open the listing" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Apply" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(screen.queryByRole("button", { name: "Write again" })).toBeNull();
  expect(screen.getByRole("button", { name: "Retry 1 failure" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Recheck 1 posting" }));
  const request = {
    jobId: recoverable,
    expectedFailedAt: resumes.get(recoverable)!.updatedAt,
  };
  await waitFor(() => expect(requests()).toEqual([request]));
  fireEvent.click(screen.getByRole("button", { name: "Recheck posting" }));
  await waitFor(() => expect(requests()).toEqual([request, request]));
  act(() => {
    resumes.requeueFailed(recoverable);
    resumes.startWriting(recoverable, "tailored");
    resumes.finishWriting(
      recoverable,
      ResumeDraftSchema.parse({
        id: "recovered",
        jobId: String(recoverable),
        status: "draft",
        templateId: "classic_ats",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    );
  });
  await waitFor(() => {
    expect(screen.queryByText(reason)).toBeNull();
    expect(screen.queryByText("Posting unverified")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Recheck/ })).toBeNull();
  });
});

it("hands an unverified posting to Apply and shows its next step instead of a stale read warning", async () => {
  const resumes = createResumeStore(store);
  const applications = createApplicationStore(store);
  const id = ids[0]!;
  const reason = "The posting could not be verified: Sign-in required.";
  resumes.startWriting(id, "light");
  resumes.failWriting(id, reason, undefined, { recoverableRead: true });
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
    await screen.findByRole("button", {
      name: /^Instructional Designer 1,.*Posting unverified$/,
    }),
  );
  await screen.findByText(reason);
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await screen.findByRole("button", { name: "Open in Applications" });
  expect(applications.forJobs([id])[0]?.state).toBe("queued");
  expect(screen.queryByText(reason)).toBeNull();
  expect(screen.queryByRole("button", { name: /^Recheck/ })).toBeNull();
  act(() => {
    const claimed = applications.claimNext()!;
    applications.needsYou.request(
      {
        applicationId: claimed.id,
        attempt: claimed.attempt,
        fieldKey: "start_date",
        kind: "question",
        key: "earliest_start",
        scope: { siteOrigin: "https://board.example.test" },
        prompt: "When could you start?",
        input: "text",
        options: [],
        reusePrompt: true,
      },
      { reuseAnswers: false },
    );
  });
  await screen.findByRole("button", { name: "Answer in Needs you" });
  expect(screen.queryByText(reason)).toBeNull();
  expect(screen.queryByRole("button", { name: /^Recheck/ })).toBeNull();
});

it("reports a posting restriction separately from a writer error in the bulk Apply receipt", async () => {
  const [ready, restricted, failed] = ids as [number, number, number];
  const resumes = createResumeStore(store);
  resumes.startWriting(ready, "original");
  resumes.finishWriting(ready, null);
  legacyFailure(
    restricted,
    "The posting is region-ineligible: Residence required in Northland.",
  );
  legacyFailure(failed, "Writer service disconnected.");
  const applications = createApplicationStore(store);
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
    await screen.findByRole("button", { name: "Apply to 1 job" }),
  );
  fireEvent.click(await screen.findByText("2 jobs weren’t queued"));
  expect(
    screen.getByText("Location restriction. Residence required in Northland."),
  ).toBeTruthy();
  expect(
    screen.getByText("Resume writing failed. Writer service disconnected."),
  ).toBeTruthy();
  expect(applications.forJobs(ids).map((row) => row.jobId)).toEqual([ready]);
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

it("shows oversubscribed employers while selecting, even with no prior applications", async () => {
  createPreferencesStore(store).settings.patch({ fields: { writeResumesOnShortlist: false } });
  store.sql("UPDATE profile_settings SET ai_behavior_applying_max_applications_per_employer_per_week=2").run();
  store.sql("UPDATE jobs SET company='Example Company'").run();
  render(<MemoryRouter><ToastProvider><ShortlistedScreen /></ToastProvider></MemoryRouter>);
  await screen.findByRole("button", { name: "Apply to all 3 jobs" });
  const list = within(screen.getByRole("region", { name: "Resumes to review" }));
  fireEvent.click(list.getByRole("button", { name: "Select" }));
  fireEvent.click(await list.findByRole("checkbox", { name: /Select all/i }));
  expect(await screen.findByText(/Example Company has 2 slots left for 3 selected jobs/u)).toBeTruthy();
  expect(list.getByRole("button", { name: "Apply to 3 selected" })).toHaveProperty("disabled", false);
  fireEvent.click(list.getByRole("checkbox", { name: "Select Instructional Designer 1" }));
  expect(screen.queryByText(/Weekly employer limits for this batch/u)).toBeNull();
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
  fireEvent.click(
    await within(list).findByRole("button", {
      name: /^Instructional Designer 1,.*Ready to apply$/,
    }),
  );
  const skippedPane = await screen.findByRole("region", {
    name: "Resume for Instructional Designer 1",
  });
  expect(
    within(skippedPane).getByRole("button", { name: "Apply" }),
  ).toHaveProperty("disabled", false);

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
  const row = screen.getByRole("button", {
    name: /^Instructional Designer 2,/,
  });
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
  expect(await screen.findByText(/1 job wasn’t queued/u)).toBeTruthy();
  expect(
    await screen.findByText(/Platform Systems Engineer at Canonical/u),
  ).toBeTruthy();
  expect(
    screen.getByText(/Canonical already has 1 unresolved Needs you item/u),
  ).toBeTruthy();
});

it("finds the exact stored punctuated title Web Engineer - JS/TS/Flutter in To review without matching punctuation-stripped lookalikes", async () => {
  const exactTitle = "Web Engineer - JS/TS/Flutter";
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...job(10),
        title: exactTitle,
        company: "Kite Labs",
        url: "https://board.example.test/jobs/web-flutter-exact",
        sourceJobId: "web-flutter-exact",
      },
      {
        ...job(11),
        title: "Web Engineer JS TS Flutter",
        company: "Kite Labs",
        url: "https://board.example.test/jobs/web-flutter-plain",
        sourceJobId: "web-flutter-plain",
      },
      {
        ...job(12),
        title: "Web Engineer (JS/TS/Flutter)",
        company: "Kite Labs",
        url: "https://board.example.test/jobs/web-flutter-parens",
        sourceJobId: "web-flutter-parens",
      },
    ],
  });
  store.setStage(added, "shortlisted");

  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );

  const search = await screen.findByRole("searchbox", {
    name: "Find a shortlisted job",
  });
  fireEvent.change(search, { target: { value: exactTitle } });

  expect(
    await screen.findByRole("button", { name: new RegExp(`^${exactTitle},`) }),
  ).toBeTruthy();
  expect(screen.queryByText(/No job matches/u)).toBeNull();
  expect(
    screen.queryByRole("button", { name: /^Web Engineer JS TS Flutter,/ }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: /^Web Engineer \(JS\/TS\/Flutter\),/ }),
  ).toBeNull();
});

it("defaults bulk recheck to recoverable unverified postings and guards closed/restricted bulk rechecks behind confirmation", async () => {
  const [unverified, closedJob, restrictedJob] = ids as [number, number, number];
  const resumes = createResumeStore(store);
  legacyFailure(unverified, "Could not verify posting because a site security check blocked access.");
  store
    .sql("UPDATE resumes SET recoverable_read = 1 WHERE job_id = ?")
    .run(unverified);
  resumes.startWriting(closedJob, "tailored");
  resumes.failWriting(closedJob, "The posting is closed: Role filled.", undefined, {
    postingResult: { category: "closed", reason: "Role filled." },
  });
  resumes.startWriting(restrictedJob, "tailored");
  resumes.failWriting(restrictedJob, "The posting is region-ineligible: US only.", undefined, {
    postingResult: { category: "place", reason: "US only." },
  });
  const requests = recordRewriteRequests();

  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );

  fireEvent.click(
    await screen.findByRole("button", { name: "Recheck 1 unverified posting" }),
  );
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0]).toEqual({
    jobId: unverified,
    expectedFailedAt: resumes.get(unverified)!.updatedAt,
  });

  // Closed/restricted bulk button requires explicit confirmation before firing.
  fireEvent.click(
    screen.getByRole("button", { name: "Recheck 2 closed or restricted" }),
  );
  expect(requests()).toHaveLength(1);
  fireEvent.click(
    await screen.findByRole("button", { name: "Confirm recheck (2)" }),
  );
  await waitFor(() => expect(requests()).toHaveLength(3));
  expect(requests()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ jobId: unverified }),
      expect.objectContaining({ jobId: closedJob }),
      expect.objectContaining({ jobId: restrictedJob }),
    ]),
  );
});

it("lets the person dismiss employer Needs you and skipped-jobs notices on Shortlisted", async () => {
  const resumes = createResumeStore(store);
  const [firstId, secondId] = ids as [number, number];
  for (const id of [firstId, secondId]) {
    resumes.startWriting(id, "light");
    resumes.finishWriting(
      id,
      ResumeDraftSchema.parse({
        id: `draft-${id}`,
        jobId: String(id),
        status: "draft",
        templateId: "classic_ats",
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z",
      }),
    );
  }
  const reads = createResumeCommandReads(store, () => []);
  window.nestor.resumes.run = ((
    name: ResumeCommandName,
    input: ResumeCommandInput<ResumeCommandName>,
  ) => {
    if (name === "list_shortlisted") {
      const page = reads.list(input as JobListQueryInput);
      return Promise.resolve({
        ...page,
        bulkApplyReadyCount: 2,
        bulkApplyReadyWithoutEmployerBlockersCount: 1,
        employerNeedsYouBlockers: [
          {
            employerKey: "acorn 1",
            company: "Acorn 1",
            openTaskCount: 1,
            waitingApplicationCount: 1,
          },
        ],
      });
    }
    return Promise.resolve(reads.get((input as { jobId: number }).jobId));
  }) as typeof window.nestor.resumes.run;
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs: vi.fn(() =>
        Promise.resolve({
          queued: 0,
          queuedJobIds: [],
          skipped: [
            {
              jobId: firstId,
              title: "Instructional Designer 1",
              company: "Acorn 1",
              reason: "employer_needs_you",
              detail: "Resolve open Needs you items first.",
            },
          ],
          employerNeedsYouNotices: [],
        }),
      ),
      applicationsForJobs: vi.fn(() => Promise.resolve([])),
      onApplicationsChange: () => () => {},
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
    await screen.findByText(/1 ready job belongs to an employer/i),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss employer Needs you notice" }),
  );
  expect(
    document.querySelector("[data-shortlisted-employer-blockers]"),
  ).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Apply to all 2 jobs" }));
  expect(await screen.findByText("1 job wasn’t queued")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss skipped jobs notice" }),
  );
  expect(screen.queryByText("1 job wasn’t queued")).toBeNull();
});

it("keeps Apply without blocked employers reachable when dismissed and resurfaces new blockers after resolution or task-id change", async () => {
  const resumes = createResumeStore(store);
  const [firstId, secondId] = ids as [number, number];
  for (const id of [firstId, secondId]) {
    resumes.startWriting(id, "light");
    resumes.finishWriting(
      id,
      ResumeDraftSchema.parse({
        id: `draft-${id}`,
        jobId: String(id),
        status: "draft",
        templateId: "classic_ats",
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z",
      }),
    );
  }
  const reads = createResumeCommandReads(store, () => []);
  let currentBlockers: Array<{
    employerKey: string;
    company: string;
    openTaskCount: number;
    questionCount: number;
    accessCount: number;
    waitingApplicationCount: number;
    samplePrompts: string[];
    taskIds: number[];
  }> = [
    {
      employerKey: "acorn 1",
      company: "Acorn 1",
      openTaskCount: 1,
      questionCount: 1,
      accessCount: 0,
      waitingApplicationCount: 1,
      samplePrompts: ["First question"],
      taskIds: [101],
    },
  ];
  window.nestor.resumes.run = ((
    name: ResumeCommandName,
    input: ResumeCommandInput<ResumeCommandName>,
  ) => {
    if (name === "list_shortlisted") {
      const page = reads.list(input as JobListQueryInput);
      return Promise.resolve({
        ...page,
        bulkApplyReadyCount: 2,
        bulkApplyReadyWithoutEmployerBlockersCount:
          currentBlockers.length > 0 ? 1 : 2,
        employerNeedsYouBlockers: currentBlockers,
      });
    }
    return Promise.resolve(reads.get((input as { jobId: number }).jobId));
  }) as typeof window.nestor.resumes.run;
  const applySpy = vi.fn(() =>
    Promise.resolve({
      queued: 1,
      queuedJobIds: [secondId],
      skipped: [],
      employerNeedsYouNotices: [],
    }),
  );
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs: applySpy,
      applicationsForJobs: vi.fn(() => Promise.resolve([])),
      onApplicationsChange: () => () => {},
    },
  });

  render(
    <MemoryRouter>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );

  // 1. Dismiss the full banner: filtered apply + re-show action remain accessible.
  expect(
    await screen.findByText(/1 ready job belongs to an employer/i),
  ).toBeTruthy();
  const dismissButton = screen.getByRole("button", {
    name: "Dismiss employer Needs you notice",
  });
  dismissButton.focus();
  fireEvent.click(dismissButton);
  expect(
    document.querySelector("[data-shortlisted-employer-blockers]"),
  ).toBeNull();
  const skipBlockedButton = screen.getByRole("button", {
    name: "Apply without blocked employers (1)",
  });
  expect(skipBlockedButton).toBeTruthy();
  const showBlockedButton = screen.getByRole("button", {
    name: "Show blocked employer (1)",
  });
  expect(document.activeElement).toBe(showBlockedButton);

  fireEvent.click(skipBlockedButton);
  await waitFor(() =>
    expect(applySpy).toHaveBeenCalledWith(
      expect.objectContaining({ skipEmployersWithOpenNeedsYou: true }),
    ),
  );

  // 2. A different blocker task ID for the same employer + same counts immediately resurfaces the banner.
  currentBlockers = [
    {
      employerKey: "acorn 1",
      company: "Acorn 1",
      openTaskCount: 1,
      questionCount: 1,
      accessCount: 0,
      waitingApplicationCount: 1,
      samplePrompts: ["Second question"],
      taskIds: [202],
    },
  ];
  store.notify({
    cause: "resume",
    stages: ["shortlisted"],
    ids: [firstId],
    searchId: null,
  });
  expect(
    await screen.findByText(/1 ready job belongs to an employer/i),
  ).toBeTruthy();

  // 3. Dismiss again, resolve all blockers (empty), then hit a new blocker with identical shape:
  //    clearing dismissal state on empty ensures the new blocker is shown.
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss employer Needs you notice" }),
  );
  expect(
    document.querySelector("[data-shortlisted-employer-blockers]"),
  ).toBeNull();

  currentBlockers = [];
  store.notify({
    cause: "resume",
    stages: ["shortlisted"],
    ids: [firstId],
    searchId: null,
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-shortlisted-employer-blockers-collapsed]"),
    ).toBeNull(),
  );

  currentBlockers = [
    {
      employerKey: "acorn 1",
      company: "Acorn 1",
      openTaskCount: 1,
      questionCount: 1,
      accessCount: 0,
      waitingApplicationCount: 1,
      samplePrompts: ["Second question"],
      taskIds: [202],
    },
  ];
  store.notify({
    cause: "resume",
    stages: ["shortlisted"],
    ids: [firstId],
    searchId: null,
  });
  expect(
    await screen.findByText(/1 ready job belongs to an employer/i),
  ).toBeTruthy();
});

it("opens the open job's cover letter from the toggle beside the resume views and follows the job that is open", async () => {
  const [first, second] = [ids[0]!, ids[1]!];
  const getJobCoverLetter = vi.fn(({ jobId }: { jobId: number }) =>
    Promise.resolve(
      jobId === first
        ? {
            text: "Dear Acorn 1,\n\nMy saved letter.\n\nSam",
            savedAt: "2026-12-17T09:00:00.000Z",
            authorship: "user_edited" as const,
            revision: 1,
          }
        : null,
    ),
  );
  Object.assign(window.nestor, {
    jobFinder: {
      applyJobs: vi.fn(),
      applicationsForJobs: () => Promise.resolve([]),
      onApplicationsChange: () => () => undefined,
      getJobCoverLetter,
      saveJobCoverLetter: vi.fn(),
      draftJobCoverLetter: vi.fn(),
    },
  });
  render(
    <MemoryRouter initialEntries={[`/?jobId=${first}`]}>
      <ToastProvider>
        <ShortlistedScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  await waitFor(() =>
    expect(detailTitle().textContent).toBe("Instructional Designer 1"),
  );
  // Closed, the toggle only marks that a letter is saved for this job; the
  // paper keeps the pane (no permanent bar under it).
  const toggle = await screen.findByRole("button", {
    name: /^Cover letter,? ?saved$/u,
  });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(screen.queryByRole("region", { name: "Cover letter" })).toBeNull();
  expect(getJobCoverLetter).toHaveBeenCalledWith({ jobId: first });
  fireEvent.click(toggle);
  const letter = await screen.findByRole("region", { name: "Cover letter" });
  expect(within(letter).getByText("Saved")).toBeTruthy();
  expect(letter.querySelector("[data-letter-text]")?.textContent).toBe(
    "Dear Acorn 1,\n\nMy saved letter.\n\nSam",
  );

  fireEvent.click(
    document.querySelector(`[data-list-row-id="${second}"] [aria-controls]`)!,
  );
  await waitFor(() =>
    expect(detailTitle().textContent).toBe("Instructional Designer 2"),
  );
  await waitFor(() =>
    expect(getJobCoverLetter).toHaveBeenLastCalledWith({ jobId: second }),
  );
  // Open from job to job, with the next job's own (missing) letter.
  const next = await screen.findByRole("region", { name: "Cover letter" });
  await waitFor(() =>
    expect(
      within(next).getByRole("button", { name: "Write draft" }),
    ).toBeTruthy(),
  );
  expect(next.querySelector("[data-letter-text], [data-letter-editor]")).toBeNull();
  expect(within(next).queryByText("Saved")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Cover letter" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});
