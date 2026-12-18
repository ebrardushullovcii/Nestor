// @vitest-environment jsdom
import {
  JobDetailSchema,
  ResumeDraftSchema,
  type StoredResume,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { ToastProvider } from "@renderer/components/ui/toast";
import { JobFinderKeptRoutesOutlet } from "@renderer/pages/job-finder-kept-routes";
import { ResumePane } from "./resume-pane";
import type { useResume } from "./use-resume";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  delete (window as { nestor?: unknown }).nestor;
  vi.unstubAllGlobals();
});

it("repeats edit after the person chooses Resume on the kept job, consumes requests and keeps the draft", async () => {
  const at = "2026-10-26T00:00:00.000Z";
  const draft = ResumeDraftSchema.parse({
    id: "synthetic-draft",
    jobId: "7",
    status: "draft",
    templateId: "classic_ats",
    createdAt: at,
    updatedAt: at,
  });
  const before = structuredClone(draft);
  const resume: StoredResume = {
    jobId: 7,
    level: "light",
    state: "ready",
    updatedAt: at,
    draft,
    approvedAt: null,
    error: null,
    previousLevel: null,
    levelChangeId: null,
    pdfPath: null,
    pdfSha256: null,
  };
  const job = JobDetailSchema.parse({
    id: 7,
    stage: "shortlisted",
    stageChangedAt: at,
    stageNote: null,
    title: "Synthetic analyst",
    company: "Synthetic employer",
    location: "Remote",
    workModes: ["remote"],
    salaryText: null,
    fitScore: null,
    fitSummary: null,
    postedAt: null,
    foundAt: at,
    searchId: null,
    sourceLabel: "Replica",
    sourceCount: 1,
    url: "https://example.test/jobs/7",
    applyUrl: null,
    seenAt: at,
    description: "Synthetic listing",
    summary: null,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {},
    fit: null,
    sightings: [],
  });
  const view = {
    job,
    resume,
    draft,
    templates: [],
    dirty: false,
    saveStatus: "saved",
    saveError: null,
    preview: null,
    previewError: null,
    redraw: vi.fn(),
    loadError: null,
    edit: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    flush: vi.fn(() => Promise.resolve()),
    latestUpdatedAt: () => resume.updatedAt,
    saveMyEdits: vi.fn(() => Promise.resolve()),
    loadSaved: vi.fn(),
    refresh: vi.fn(() => Promise.resolve()),
  } satisfies ReturnType<typeof useResume>;
  function Nav() {
    const navigate = useNavigate();
    const location = useLocation();
    return (
      <nav>
        <button
          onClick={() =>
            void navigate("/job-finder/review-queue?jobId=7&resumeMode=edit")
          }
        >
          Request edit
        </button>
        <button
          onClick={() =>
            void navigate("/job-finder/review-queue?jobId=7", {
              state: { assistantNavigationRequest: true },
            })
          }
        >
          Open normally
        </button>
        <output data-testid="route">{location.search}</output>
      </nav>
    );
  }
  render(
    <MemoryRouter initialEntries={["/job-finder/review-queue?jobId=7"]}>
      <ToastProvider>
        <Routes>
          <Route
            path="/job-finder"
            element={
              <>
                <Nav />
                <JobFinderKeptRoutesOutlet
                  context={null}
                  fallback={null}
                  readyMarker={null}
                />
              </>
            }
          >
            <Route
              path="review-queue"
              element={
                <ResumePane
                  view={view}
                  onApprove={() => undefined}
                  approving={false}
                  onApply={() => undefined}
                  applying={false}
                  onMoveBack={() => undefined}
                />
              }
            />
          </Route>
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
  const pane = () => document.querySelector('[data-job-detail-id="7"]')!;
  fireEvent.keyDown(pane(), { key: "z", metaKey: true });
  fireEvent.keyDown(pane(), { key: "z", ctrlKey: true, shiftKey: true });
  expect(view.undo).toHaveBeenCalledOnce();
  expect(view.redo).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Request edit" }));
  await waitFor(() =>
    expect(pane().getAttribute("data-resume-mode")).toBe("edit"),
  );
  await waitFor(() =>
    expect(screen.getByTestId("route").textContent).not.toContain("resumeMode"),
  );
  fireEvent.click(
    within(
      screen.getByRole("group", { name: "Read or edit the resume" }),
    ).getByRole("button", { name: /^Resume$/ }),
  );
  expect(pane().getAttribute("data-resume-mode")).toBe("read");
  fireEvent.click(screen.getByRole("button", { name: /^Changes/ }));
  const note = screen.getByRole("textbox", { name: "Rewrite note" });
  fireEvent.change(note, { target: { value: "Shorten the summary" } });
  fireEvent.keyDown(note, { key: "z", ctrlKey: true });
  expect(view.undo).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Expand review" }));
  expect(screen.getByRole("button", { name: "Collapse review" })
    .getAttribute("aria-expanded")).toBe("true");
  fireEvent.keyDown(note, { key: "Escape" });
  expect(screen.getByRole("button", { name: "Expand review" })
    .getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("textbox", { name: "Rewrite note" })).toBe(note);
  expect((note as HTMLTextAreaElement).value).toBe("Shorten the summary");
  fireEvent.click(screen.getByRole("button", { name: "Request edit" }));
  await waitFor(() =>
    expect(pane().getAttribute("data-resume-mode")).toBe("edit"),
  );
  await waitFor(() =>
    expect(screen.getByTestId("route").textContent).not.toContain("resumeMode"),
  );
  expect(
    document.querySelector('[data-resume-pane="edit"]')!.className,
  ).not.toContain("hidden");
  fireEvent.click(screen.getByRole("button", { name: "Open normally" }));
  await waitFor(() =>
    expect(
      document.querySelector('[data-resume-pane="edit"]')!.className,
    ).toContain("@min-[88rem]/resume:flex"),
  );
  expect(draft).toEqual(before);
  expect(view.edit).not.toHaveBeenCalled();
});

it("says Saving… on the title line, so autosave never reflows the toolbar row", () => {
  const at = "2026-10-26T00:00:00.000Z";
  const draft = ResumeDraftSchema.parse({
    id: "synthetic-draft",
    jobId: "7",
    status: "draft",
    templateId: "classic_ats",
    createdAt: at,
    updatedAt: at,
  });
  const job = JobDetailSchema.parse({
    id: 7,
    stage: "shortlisted",
    stageChangedAt: at,
    stageNote: null,
    title: "Synthetic analyst",
    company: "Synthetic employer",
    location: "Remote",
    workModes: ["remote"],
    salaryText: null,
    fitScore: null,
    fitSummary: null,
    postedAt: null,
    foundAt: at,
    searchId: null,
    sourceLabel: "Replica",
    sourceCount: 1,
    url: "https://example.test/jobs/7",
    applyUrl: null,
    seenAt: at,
    description: "Synthetic listing",
    summary: null,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {},
    fit: null,
    sightings: [],
  });
  const view = (saving: boolean) =>
    ({
      job,
      resume: {
        jobId: 7,
        level: "light",
        state: "ready",
        updatedAt: at,
        draft,
        approvedAt: null,
        error: null,
        previousLevel: null,
        levelChangeId: null,
        pdfPath: null,
        pdfSha256: null,
      },
      draft,
      templates: [],
      dirty: saving,
      saveStatus: saving ? "saving" : "saved",
      saveError: null,
      preview: null,
      previewError: null,
      redraw: vi.fn(),
      loadError: null,
      edit: vi.fn(),
      undo: null,
      redo: null,
      flush: vi.fn(() => Promise.resolve()),
      latestUpdatedAt: () => undefined,
      saveMyEdits: vi.fn(() => Promise.resolve()),
      loadSaved: vi.fn(),
      refresh: vi.fn(() => Promise.resolve()),
    }) satisfies ReturnType<typeof useResume>;
  const pane = (saving: boolean) => (
    <MemoryRouter initialEntries={["/job-finder/review-queue?jobId=7"]}>
      <ToastProvider>
        <ResumePane
          view={view(saving)}
          onApprove={() => undefined}
          approving={false}
          onApply={() => undefined}
          applying={false}
          onMoveBack={() => undefined}
        />
      </ToastProvider>
    </MemoryRouter>
  );
  const { rerender } = render(pane(false));
  const status = document.querySelector("[data-resume-save-status]")!;
  // Always there (a polite live region), empty at rest.
  expect(status.getAttribute("aria-live")).toBe("polite");
  expect(status.textContent).toBe("");
  rerender(pane(true));
  expect(status.textContent).toBe("Saving…");
  // On the title's own line, not in the row with the level and Approve.
  const title = screen.getByRole("heading", { name: "Synthetic analyst" });
  expect(status.parentElement).toBe(title.parentElement);
  const levelRow = screen.getByRole("group", {
    name: "Resume level",
  }).parentElement!;
  expect(levelRow.textContent).not.toContain("Saving…");

  // Two toolbar rows, never one row that wraps where it likes: at 1280×720
  // that took three rows and left the paper under half the window. The
  // level and the view share the first; the files and actions the second.
  const toolbar = document.querySelector("[data-resume-toolbar]")!;
  const rows = toolbar.querySelectorAll(":scope > [data-resume-toolbar-row]");
  expect(rows).toHaveLength(2);
  const [viewRow, actionsRow] = [rows[0]!, rows[1]!];
  expect(viewRow.getAttribute("data-resume-toolbar-row")).toBe("view");
  expect(
    viewRow.contains(screen.getByRole("group", { name: "Resume level" })),
  ).toBe(true);
  expect(
    viewRow.contains(
      screen.getByRole("group", { name: "Read or edit the resume" }),
    ),
  ).toBe(true);
  expect(
    actionsRow.contains(screen.getByRole("button", { name: /^PDF$/ })),
  ).toBe(true);
  expect(
    actionsRow.contains(
      screen.getByRole("button", { name: "Export Word (.docx)" }),
    ),
  ).toBe(true);
  for (const action of screen.queryAllByRole("button", {
    name: /^(Apply|Approve .+|Approve & apply)$/,
  }))
    expect(actionsRow.contains(action)).toBe(true);
});

it("exports Word (.docx) beside PDF, flushes edits, shows loading state and displays saved-file and cancel feedback", async () => {
  const at = "2026-10-26T00:00:00.000Z";
  const draft = ResumeDraftSchema.parse({
    id: "synthetic-draft",
    jobId: "7",
    status: "draft",
    templateId: "classic_ats",
    createdAt: at,
    updatedAt: at,
  });
  const job = JobDetailSchema.parse({
    id: 7,
    stage: "shortlisted",
    stageChangedAt: at,
    stageNote: null,
    title: "Synthetic analyst",
    company: "Synthetic employer",
    location: "Remote",
    workModes: ["remote"],
    salaryText: null,
    fitScore: null,
    fitSummary: null,
    postedAt: null,
    foundAt: at,
    searchId: null,
    sourceLabel: "Replica",
    sourceCount: 1,
    url: "https://example.test/jobs/7",
    applyUrl: null,
    seenAt: at,
    description: "Synthetic listing",
    summary: null,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {},
    fit: null,
    sightings: [],
  });
  let resolveExport!: (value: { outputPath: string | null }) => void;
  const exportDocx = vi
    .fn<(jobId: number) => Promise<{ outputPath: string | null }>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveExport = resolve;
        }),
    )
    .mockResolvedValueOnce({ outputPath: null });
  const exportPdf = vi.fn(() => Promise.resolve({ outputPath: null }));
  const revealSavedFile = vi.fn(() =>
    Promise.resolve({ outcome: "revealed" as const }),
  );
  Object.assign(window, {
    nestor: {
      resumes: {
        run: vi.fn(() => Promise.resolve(null)),
        preview: vi.fn(() => Promise.resolve({ html: "<div/>", pageCount: 1 })),
        exportPdf,
        exportDocx,
      },
      jobFinder: {
        revealSavedFile,
      },
    },
  });

  const flush = vi.fn(() => Promise.resolve());
  const view = {
    job,
    resume: {
      jobId: 7,
      level: "tailored",
      state: "ready",
      updatedAt: at,
      draft,
      approvedAt: null,
      error: null,
      previousLevel: null,
      levelChangeId: null,
      pdfPath: null,
      pdfSha256: null,
    },
    draft,
    templates: [],
    dirty: false,
    saveStatus: "saved",
    saveError: null,
    preview: null,
    previewError: null,
    redraw: vi.fn(),
    loadError: null,
    edit: vi.fn(),
    undo: null,
    redo: null,
    flush,
    latestUpdatedAt: () => at,
    saveMyEdits: vi.fn(() => Promise.resolve()),
    loadSaved: vi.fn(),
    refresh: vi.fn(() => Promise.resolve()),
  } satisfies ReturnType<typeof useResume>;

  render(
    <MemoryRouter initialEntries={["/job-finder/review-queue?jobId=7"]}>
      <ToastProvider>
        <ResumePane
          view={view}
          onApprove={() => undefined}
          approving={false}
          onApply={() => undefined}
          applying={false}
          onMoveBack={() => undefined}
        />
      </ToastProvider>
    </MemoryRouter>,
  );

  const pdfButton = screen.getByRole("button", { name: "PDF" });
  const docxButton = screen.getByRole("button", {
    name: "Export Word (.docx)",
  });

  fireEvent.click(docxButton);
  await waitFor(() => expect(exportDocx).toHaveBeenCalledWith(7));
  expect(flush).toHaveBeenCalledOnce();
  expect(docxButton.getAttribute("aria-busy")).toBe("true");
  expect((pdfButton as HTMLButtonElement).disabled).toBe(true);

  resolveExport({
    outputPath: "/Users/example/Documents/Resume - Synthetic analyst - Synthetic employer.docx",
  });
  expect(await screen.findByText("Saved your Word resume")).toBeTruthy();
  expect(
    screen.getByText(
      "Resume - Synthetic analyst - Synthetic employer.docx",
    ),
  ).toBeTruthy();
  await waitFor(() =>
    expect(docxButton.getAttribute("aria-busy")).toBeNull(),
  );
  expect((pdfButton as HTMLButtonElement).disabled).toBe(false);

  // Cancel path writes nothing and shows cancellation toast.
  fireEvent.click(docxButton);
  expect(
    await screen.findByText("Download cancelled. Nothing was saved."),
  ).toBeTruthy();
});
