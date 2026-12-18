// @vitest-environment jsdom

import {
  AI_ACCESS_MESSAGES,
  ReplyCheckFindingSchema,
  SubmissionOutcomeRecordSchema,
  type ApplicationDetails,
  type FoundJob,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createReplyScheduleStore,
  createTrackerStore,
  approveOriginalResumesForTests,
  createSendGuards,
  openJobStore,
  seedTrackerDemo,
  type JobStore,
} from "@nestor/db/job-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { reopenConfirmedSend } from "@nestor/job-finder/applications";
import { ToastProvider } from "@renderer/components/ui/toast";

import { readApplicationRecord } from "../../../../main/routes/application-record";
import { createTrackerCommandRunner } from "../../../../main/services/tracker-commands";
import { applicationsViewHref } from "../home/home-screen";
import { toLocalInput } from "./application-detail";
import { ApplicationsScreen } from "./applications-screen";

const pdf = vi.hoisted(() => ({
  draw: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
  destroy: vi.fn(() => Promise.resolve()),
  getDocument: vi.fn(),
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: pdf.getDocument,
}));

let store: JobStore;
let ids: number[];
let openApplication: ReturnType<typeof vi.fn>;
let receipt: ApplicationDetails["receipt"];
let preparationDetail: ApplicationDetails["detail"];
let alreadyApplied: ApplicationDetails["alreadyApplied"];
let attachments: NonNullable<ApplicationDetails["reviewCard"]>["attachments"];
let attachmentReceipt: NonNullable<
  ApplicationDetails["reviewCard"]
>["attachmentReceipt"];
let sentResume: ApplicationDetails["sentResume"];
let earlierPdfUpload: ApplicationDetails["earlierPdfUpload"];
let emptyAnswers: boolean;
let missingReviewCard: boolean;
let letter: NonNullable<ApplicationDetails["reviewCard"]>["letter"];
let waitingOnYou: string[];
let pageUrl: string | null;
let writeClipboardText: ReturnType<typeof vi.fn>;
let browserCommand: ReturnType<typeof vi.fn>;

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

/** Apply's side of the seam: it writes the row's state and says so. */
function applyWrites(jobId: number, sql: string) {
  store.sql(`UPDATE applications SET ${sql} WHERE job_id = ?`).run(jobId);
  store.notify({
    cause: "application",
    stages: ["resume", "applied"],
    ids: [jobId],
    searchId: null,
  });
}

beforeEach(() => {
  pdf.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 2,
      getPage: () =>
        Promise.resolve({
          getViewport: ({ scale }: { scale: number }) => ({
            width: 612 * scale,
            height: 792 * scale,
          }),
          render: pdf.draw,
        }),
    }),
    destroy: pdf.destroy,
  });
  store = openJobStore(":memory:");
  ({ added: ids } = store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2)],
  }));
  approveOriginalResumesForTests(store, ids);
  createApplicationStore(store).applyJobs({ selection: { ids } });
  applyWrites(
    ids[0]!,
    "state = 'submitted', submitted_at = updated_at, updated_at = updated_at + 1",
  );
  const run = createTrackerCommandRunner(store);
  const applications = createApplicationStore(store);
  const onChange = (listener: Parameters<JobStore["onChange"]>[0]) =>
    store.onChange(listener);
  openApplication = vi.fn(() =>
    Promise.resolve({ opened: true, retained: true }),
  );
  receipt = null;
  preparationDetail = null;
  alreadyApplied = undefined;
  sentResume = null;
  earlierPdfUpload = undefined;
  attachments = [];
  attachmentReceipt = undefined;
  emptyAnswers = false;
  missingReviewCard = false;
  letter = null;
  waitingOnYou = [];
  pageUrl = null;
  writeClipboardText = vi.fn(() => Promise.resolve({ written: true }));
  browserCommand = vi.fn(() => Promise.resolve(undefined));
  Object.assign(window, {
    nestor: {
      jobs: { onChange },
      browser: { command: browserCommand },
      tracker: { run, exportCsv: vi.fn() },
      // Apply's bridge over the same store; the review card is what a run recorded.
      jobFinder: {
        applicationsForJobs: ({ jobIds }: { jobIds: number[] }) =>
          Promise.resolve(applications.forJobs(jobIds)),
        getApplicationDetails: ({ id }: { id: number }) => {
          const application = applications.getApplication(id);
          return Promise.resolve(
            application
              ? ({
                  application,
                  summary: null,
                  detail: preparationDetail,
                  sentResume,
                  mailboxReceipt: applications.getMailboxReceipt(id),
                  earlierPdfUpload,
                  resumeFileName: "Resume - Northfield.pdf",
                  reviewCard: missingReviewCard
                    ? null
                    : {
                        siteLabel: "Northfield careers",
                        pageUrl,
                        answers: emptyAnswers
                          ? []
                          : [
                              {
                                question: "Why Northfield?",
                                answer: "I build design systems for clinics.",
                                sourceId: "chosen.c1",
                                source: "chosen for this application",
                                written: true,
                                groundedIn: ["your original resume"],
                              },
                              // A multi-select is kept as its exact options.
                              {
                                question: "Select your skills",
                                answer: '["Writing, editing","Mentoring"]',
                                sourceId: "answerLibrary.skills",
                                source: 'your saved answer "Your skills"',
                                written: false,
                                groundedIn: [],
                              },
                              {
                                question: "Can you work here?",
                                answer: "Yes",
                                sourceId: "observed.c4",
                                source: "shown on the form",
                                written: false,
                                groundedIn: [],
                              },
                              {
                                question: "Anything else?",
                                answer: '["not", 1] is what I wrote',
                                source: "recorded before submission",
                                written: false,
                                groundedIn: [],
                              },
                            ],
                        attachments,
                        ...(attachmentReceipt ? { attachmentReceipt } : {}),
                        letter,
                        waitingOnYou,
                        preparedAt: new Date().toISOString(),
                      },
                  receipt,
                  ...(alreadyApplied ? { alreadyApplied } : {}),
                } satisfies ApplicationDetails)
              : null,
          );
        },
        openApplication,
        previewApplicationResume: vi.fn(() =>
          Promise.resolve(new Uint8Array([37, 80, 68, 70])),
        ),
        openApplicationResume: vi.fn(() => Promise.resolve("opened")),
        revealApplicationResume: vi.fn(() => Promise.resolve("revealed")),
        retryApplication: ({ id }: { id: number }) =>
          Promise.resolve(
            applications.retryPreparation(
              id,
              applications.getApplication(id)!.attempt,
            ),
          ),
        reportApplicationSend: vi.fn(() => Promise.resolve(true)),
        sendApplication: vi.fn(() => Promise.resolve(false)),
        applyJobs: (input: Parameters<typeof applications.applyJobs>[0]) =>
          Promise.resolve(applications.applyJobs(input)),
        stopApplication: ({ id }: { id: number }) =>
          Promise.resolve(applications.stopByCause(id, "person")),
        onApplicationsChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          onChange((change) => {
            if (change.cause !== "application_progress") listener(change);
          }),
        writeClipboardText,
      },
    },
  });
  Element.prototype.scrollIntoView = () => undefined;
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
  window.localStorage.clear();
});

function renderScreen(route = "/job-finder/applications") {
  render(
    <MemoryRouter initialEntries={[route]}>
      <ToastProvider>
        <ApplicationsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  return screen.getByRole("list", { name: "Applications" });
}

function renderBoard() {
  window.localStorage.setItem(
    "nestor.applications.view",
    JSON.stringify({ layout: "board" }),
  );
  render(
    <MemoryRouter>
      <ToastProvider>
        <ApplicationsScreen />
      </ToastProvider>
    </MemoryRouter>,
  );
  return screen.findByRole("region", { name: "Applications by stage" });
}

function dragCard(card: HTMLElement, target: HTMLElement) {
  const data = new Map<string, string>();
  const dataTransfer = {
    get types() {
      return [...data.keys()];
    },
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
  };
  fireEvent.dragStart(card, { dataTransfer });
  const accepted = !fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  fireEvent.dragEnd(card, { dataTransfer });
  return accepted;
}

function recordConfirmedReceipt(jobId: number) {
  const [row] = createApplicationStore(store).forJobs([jobId]);
  const at = row!.submittedAt!;
  receipt = SubmissionOutcomeRecordSchema.parse({
    id: "confirmed",
    preflightId: "preflight",
    idempotencyKey: "press",
    authorityEnvelopeId: "authority",
    authorityRevision: 1,
    runId: `application_run_${row!.id}`,
    jobId: String(jobId),
    resultId: `application_${row!.id}_attempt_${row!.attempt}`,
    applicationRecordId: `application_${row!.id}`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "confirmation",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://board.example.test",
          safePath: "/thanks",
        },
        artifactRefId: null,
        summary: "The employer confirmed receipt.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
}

describe("Applications", () => {
  it("filters the full tracker by send state and reply events even after another stage change", async () => {
    const tracker = createTrackerStore(store);
    applyWrites(ids[1]!, "state = 'uncertain'");
    tracker.addEvent({ jobId: ids[0]!, kind: "reply", title: "Next steps" });
    tracker.setStatus([ids[0]!], "rejected");
    const list = renderScreen(
      applicationsViewHref({ activity: "unconfirmed" }),
    );
    const filters = within(
      screen.getByRole("group", { name: "Quick filters" }),
    );
    await waitFor(() => {
      expect(within(list).getByText("Product Designer 2")).toBeTruthy();
      expect(within(list).queryByText("Product Designer 1")).toBeNull();
    });
    for (const name of [/^Recent replies/, /^Rejected/]) {
      fireEvent.click(filters.getByRole("button", { name }));
      await waitFor(() => {
        expect(within(list).getByText("Product Designer 1")).toBeTruthy();
        expect(within(list).queryByText("Product Designer 2")).toBeNull();
      });
    }
    fireEvent.click(filters.getByRole("button", { name: /^All/ }));
    expect(await within(list).findByText("Product Designer 2")).toBeTruthy();
    expect(within(list).getByText("Product Designer 1")).toBeTruthy();
  });

  it("opens the verified file alongside the posting and recorded answers on demand", async () => {
    const [application] = createApplicationStore(store).forJobs([ids[0]!]);
    sentResume = {
      provenance: "verified_sent_pdf",
      fileName: "Portfolio.pdf",
      level: "tailored",
      available: true,
      textContent: "Synthetic resume",
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const open = await screen.findByRole("button", {
      name: "Review side by side",
    });
    expect(
      window.nestor.jobFinder.previewApplicationResume,
    ).not.toHaveBeenCalled();
    fireEvent.click(open);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Tailored PDF · verified attachment")).toBeTruthy();
    expect(dialog.getByText("No receipt on file")).toBeTruthy();
    expect(dialog.getByText("Original listing")).toBeTruthy();
    expect(
      dialog.getByText("I build design systems for clinics."),
    ).toBeTruthy();
    expect(await dialog.findByRole("img", { name: "PDF page 1" })).toBeTruthy();
    expect(
      window.nestor.jobFinder.previewApplicationResume,
    ).toHaveBeenCalledWith({ id: application!.id });
    fireEvent.click(
      dialog.getByRole("button", { name: "Close application review" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("returns from a role to the same source and leaves its last Undo empty", async () => {
    const tracker = createTrackerStore(store);
    const jobId = ids[0]!;
    for (const source of ["board", "mailbox"] as const) {
      const outcome = source === "board" ? "rejected" : "interview";
      tracker.applyReplyFindings({
        source,
        automatic: true,
        findings: [
          ReplyCheckFindingSchema.parse({
            jobId,
            title: outcome,
            outcome,
            keepCurrentStatus: false,
            messageRef: {
              subjectKey: outcome,
              messageDate: source === "board" ? "unknown" : "2026-12-13",
            },
          }),
        ],
      });
    }
    const boards = createReplyScheduleStore(store, "board");
    Object.assign(window.nestor.tracker, {
      replySchedule: () => Promise.resolve({ enabled: false }),
      boardSchedule: () => Promise.resolve(boards.read()),
    });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "Review board changes" }));
    await screen.findByText("Tracker now shows Interview (email)");
    fireEvent.click(screen.getByRole("button", { name: /^Open application for Northfield/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const reopen = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reply tracking and changes" }));
      return within(await screen.findByRole("dialog"));
    };
    const dialog = await reopen();
    const undo = await dialog.findByRole("button", { name: /^Undo Applied → Rejected/ });
    expect(dialog.getAllByRole("button", { name: /^Undo / })).toHaveLength(1);
    fireEvent.click(undo);
    await dialog.findByText("No job board changes to undo.");
    expect(dialog.getByRole("button", { name: "Job boards", pressed: true })).toBeTruthy();
    expect(dialog.queryByRole("button", { name: /^Undo / })).toBeNull();
    expect(tracker.getRow(jobId)?.status).toBe("interview");
    fireEvent.click(dialog.getByRole("button", { name: "Email" }));
    await dialog.findByRole("button", { name: /^Undo Applied → Interview/ });
    fireEvent.click(dialog.getByRole("button", { name: "All" }));
    fireEvent.click(dialog.getByRole("button", { name: /^Open application for Northfield/ }));
    expect((await reopen()).getByRole("button", { name: "All", pressed: true })).toBeTruthy();
  });

  it("keeps the previous application drawn, inert and busy, while the next one is read", async () => {
    const list = renderScreen();
    const first = await screen.findByRole("region", {
      name: /^Application to Northfield [12]$/,
    });
    const previous = first.getAttribute("aria-label")!.endsWith("1") ? 1 : 2;
    const next = previous === 1 ? 2 : 1;
    const back = within(first).getByRole("button", {
      name: "Back to the list",
    });
    fireEvent.click(
      within(list).getByRole("button", {
        name: new RegExp(`^Northfield ${next},`),
      }),
    );
    // The pane never blinks empty between two applications: the one shown
    // stays, marked busy and out of reach, until the next one arrives.
    const held = document.getElementById("applications-list-detail")!;
    expect(held.getAttribute("aria-busy")).toBe("true");
    expect(held.hasAttribute("inert")).toBe(true);
    expect(held.getAttribute("data-job-detail-id")).not.toBeNull();
    expect(held.contains(back)).toBe(true);
    expect(within(held).getAllByRole("heading")[0]?.textContent).toBe(
      `Product Designer ${previous}`,
    );
    const ready = await screen.findByRole("region", {
      name: `Application to Northfield ${next}`,
    });
    expect(ready.contains(back)).toBe(true);
    expect(ready.hasAttribute("aria-busy")).toBe(false);
    expect(ready.hasAttribute("inert")).toBe(false);
  });

  it("shows the next application's title over the placeholder when its read is slow", async () => {
    const bridge = window.nestor.tracker;
    const run = bridge.run.bind(bridge);
    let hold: Promise<void> | null = null;
    let release!: () => void;
    bridge.run = (async (...args: Parameters<typeof run>) => {
      const result = await run(...args);
      const held = args[0] === "get_application" ? hold : null;
      if (held) await held;
      return result;
    }) as typeof run;
    const list = renderScreen();
    const first = await screen.findByRole("region", {
      name: /^Application to Northfield [12]$/,
    });
    const next = first.getAttribute("aria-label")!.endsWith("1") ? 2 : 1;
    const back = within(first).getByRole("button", {
      name: "Back to the list",
    });
    hold = new Promise((resolve) => {
      release = resolve;
    });
    fireEvent.click(
      within(list).getByRole("button", {
        name: new RegExp(`^Northfield ${next},`),
      }),
    );
    // Past the placeholder's own wait, the previous application gives way to
    // the one picked: its title, Back, and the loading placeholder at once.
    await waitFor(() =>
      expect(
        within(
          document.getElementById("applications-list-detail")!,
        ).getByRole("heading").textContent,
      ).toBe(`Product Designer ${next}`),
    );
    const opening = document.getElementById("applications-list-detail")!;
    expect(opening.getAttribute("aria-busy")).toBe("true");
    expect(opening.hasAttribute("inert")).toBe(false);
    expect(opening.contains(back)).toBe(true);
    expect(within(opening).queryByText("Opening…")).toBeNull();
    expect(
      within(opening)
        .getByRole("status", { name: "Loading application" })
        .querySelector(".skeleton"),
    ).toBeTruthy();
    hold = null;
    release();
    const ready = await screen.findByRole("region", {
      name: `Application to Northfield ${next}`,
    });
    expect(ready.hasAttribute("aria-busy")).toBe(false);
  });

  it.each(["receipt_observed", "no_receipt_observed"] as const)(
    "shows the mailbox result for the current send only (%s)",
    async (result) => {
      const jobId = ids[0]!;
      const sent = createApplicationStore(store).forJobs([jobId])[0]!;
      const checked = Date.parse("2026-12-14T11:15:00Z");
      store.sql(`INSERT INTO application_mailbox_receipts
        (application_id,attempt,result,received_at,checked_at)
        SELECT id,attempt,?,?,? FROM applications WHERE job_id=?`)
        .run(result, result === "receipt_observed" ? checked - 60_000 : null, checked, jobId);
      renderScreen(`/job-finder/applications?jobId=${jobId}`);
      const found = result === "receipt_observed";
      const line = await screen.findByText(found ? /Email confirmed receipt/ : /No confirmation email found/);
      expect(line.querySelector("time")?.dateTime)
        .toBe(new Date(found ? checked - 60_000 : checked).toISOString());
      if (found) expect(screen.queryByText(/No submission receipt/)).toBeNull();
      store.sql("UPDATE applications SET attempt=attempt+1 WHERE id=?").run(sent.id);
      expect(createApplicationStore(store).getMailboxReceipt(sent.id)).toBeUndefined();
    },
  );

  it("opens the archived PDF by id and copies every answer even while filtering", async () => {
    const jobId = ids[0]!;
    const [application] = createApplicationStore(store).forJobs([jobId]);
    sentResume = {
      provenance: "verified_sent_pdf",
      fileName: "Resume - Northfield.pdf",
      level: "tailored",
      available: true,
      textContent: "Synthetic resume text",
    };
    const uploadedAt = "2026-12-12T19:50:09.198Z";
    attachments = [
      {
        field: "Upload",
        label: "CV",
        fileName: sentResume.fileName,
        uploadedAt,
        savedSha256: "a".repeat(64),
      },
    ];
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const pdf = await screen.findByRole("button", { name: "Open PDF" });
    // The send is the record itself: a section under a heading, never folded.
    expect(
      screen
        .getByRole("heading", { name: "Submission record" })
        .closest("details"),
    ).toBeNull();
    const resume = screen.getByRole("region", { name: "Archived resume" });
    expect(
      within(resume).getByText("Archived PDF matches the form attachment"),
    ).toBeTruthy();
    expect(within(resume).getByText("Tailored")).toBeTruthy();
    const upload = resume.querySelector('[data-attachment-status="uploaded"]');
    expect(upload?.textContent).toMatch(/^Uploaded .+ · Upload$/);
    expect(upload?.querySelector("time")?.dateTime).toBe(uploadedAt);
    expect(
      screen.getByText(/Marked as submitted. No submission receipt/),
    ).toBeTruthy();
    const preview = within(resume).getByText("Preview PDF");
    expect(
      window.nestor.jobFinder.previewApplicationResume,
    ).not.toHaveBeenCalled();
    fireEvent.click(preview);
    expect(await within(resume).findByText("Page 1 of 2")).toBeTruthy();
    expect(
      window.nestor.jobFinder.previewApplicationResume,
    ).toHaveBeenCalledWith({ id: application!.id });
    expect(
      within(resume).getByRole("img", { name: "PDF page 2" }),
    ).toBeTruthy();
    fireEvent.click(preview);
    await waitFor(() =>
      expect(
        within(resume).queryByRole("img", { name: "PDF page 2" }),
      ).toBeNull(),
    );
    fireEvent.click(pdf);
    await waitFor(() =>
      expect(
        window.nestor.jobFinder.openApplicationResume,
      ).toHaveBeenCalledWith({ id: application!.id }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Show in folder" }));
    await waitFor(() =>
      expect(
        window.nestor.jobFinder.revealApplicationResume,
      ).toHaveBeenCalledWith({ id: application!.id }),
    );
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search recorded answers" }),
      { target: { value: "MENTORING" } },
    );
    expect(screen.getByText("Select your skills")).toBeTruthy();
    expect(screen.queryByText("Why Northfield?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy all answers" }));
    await screen.findByRole("button", { name: "Copied answers" });
    expect(writeClipboardText.mock.calls[0]?.[0]).toContain(
      "Why Northfield?\nI build design systems for clinics.",
    );
    expect(writeClipboardText.mock.calls[0]?.[0]).toContain(
      "Select your skills\nWriting, editing, Mentoring",
    );
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search recorded answers" }),
      { target: { value: "no such answer" } },
    );
    expect(screen.getByText("No matching answers.")).toBeTruthy();
  });

  it("keeps an earlier PDF upload visible beneath the current receipt's provenance", async () => {
    sentResume = {
      provenance: "archived_no_pdf_upload_recorded",
      fileName: "Current.pdf",
      level: null,
      available: true,
      matchesPreflightHash: true,
      textContent: null,
    };
    earlierPdfUpload = {
      attempt: 1,
      recordedAt: "2026-12-03T00:00:00.000Z",
      fileName: "Earlier.pdf",
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const resume = await screen.findByRole("region", {
      name: "Archived resume",
    });
    expect(
      within(resume).getByText("Archived résumé — no PDF upload recorded"),
    ).toBeTruthy();
    expect(
      within(resume).getByText(
        /Earlier\.pdf was recorded as a PDF upload before this send, on attempt 1/,
      ),
    ).toBeTruthy();
    expect(
      within(resume).queryByText("Archived PDF matches the form attachment"),
    ).toBeNull();
  });

  it("shows a stopped application's reason when the tracker status omits it", async () => {
    const reason =
      "The employer requires the right to work in the United States.";
    preparationDetail = "The employer's listing was read.";
    applyWrites(
      ids[1]!,
      `state = 'stopped', error = '${reason.replaceAll("'", "''")}'`,
    );
    store
      .sql("UPDATE tracker SET status = 'withdrawn' WHERE job_id = ?")
      .run(ids[1]!);
    renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    const explanation = await screen.findByText(reason);
    expect(explanation.closest("details")).toBeNull();
  });

  it("opens the saved text if the archive disappears before preview", async () => {
    sentResume = {
      provenance: "archived_no_pdf_upload_recorded",
      fileName: "Saved.pdf",
      level: null,
      available: true,
      matchesPreflightHash: false,
      textContent: "Saved words",
    };
    vi.mocked(
      window.nestor.jobFinder.previewApplicationResume,
    ).mockResolvedValue(null);
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    fireEvent.click(await screen.findByText("Preview PDF"));
    expect(
      await screen.findByText(
        "The archived PDF is unavailable on this computer.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Resume text").closest("details")?.open).toBe(true);
  });

  it("shows the recorded filename and text when the archived PDF is missing", async () => {
    sentResume = {
      provenance: "unavailable",
      fileName: "missing.pdf",
      level: null,
      available: false,
      textContent: "Saved words",
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    await screen.findByText(
      "The archived PDF is unavailable on this computer.",
    );
    expect(screen.getByText("missing.pdf")).toBeTruthy();
    expect(screen.queryByText("Preview PDF")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open PDF" })).toBeNull();
    expect(screen.getByText("Saved words")).toBeTruthy();
  });

  it.each([
    {
      kind: "preflight archive without a review card",
      provenance: "archived_no_pdf_upload_recorded",
      label: "Archived résumé — no PDF upload recorded",
      matchesPreflightHash: true,
      missingCard: true,
      hasAttachment: false,
    },
    {
      kind: "historical archive without any recorded PDF upload",
      provenance: "archived_no_pdf_upload_recorded",
      label: "Archived résumé — no PDF upload recorded",
      matchesPreflightHash: false,
      missingCard: false,
      hasAttachment: false,
    },
    {
      kind: "preflight archive with a filename-only PDF upload",
      provenance: "archived_attachment_unconfirmed",
      label: "Archived résumé — attachment unconfirmed",
      matchesPreflightHash: true,
      missingCard: false,
      hasAttachment: true,
    },
    {
      kind: "historical archive with a filename-only PDF upload",
      provenance: "archived_attachment_unconfirmed",
      label: "Archived résumé — attachment unconfirmed",
      matchesPreflightHash: false,
      missingCard: false,
      hasAttachment: true,
    },
  ] as const)(
    "shows a $kind independently of answers and receipt",
    async ({
      provenance,
      label,
      matchesPreflightHash,
      missingCard,
      hasAttachment,
    }) => {
      const jobId = ids[0]!;
      const [application] = createApplicationStore(store).forJobs([jobId]);
      const fileName = "Saved resume.pdf";
      recordConfirmedReceipt(jobId);
      missingReviewCard = missingCard;
      emptyAnswers = true;
      sentResume = {
        provenance,
        fileName,
        level: null,
        available: true,
        matchesPreflightHash,
        textContent: null,
      };
      if (hasAttachment)
        attachments = [{ field: "Upload", label: "CV", fileName }];
      renderScreen(`/job-finder/applications?jobId=${jobId}`);
      const resume = await screen.findByRole("region", {
        name: "Archived resume",
      });
      expect(within(resume).getByText(label)).toBeTruthy();
      expect(
        Boolean(
          within(resume).queryByText(
            "This PDF matches the resume selected before submission.",
          ),
        ),
      ).toBe(matchesPreflightHash);
      expect(resume.querySelector("[data-attachment-status]")).toBeNull();
      if (hasAttachment) {
        expect(screen.getByText("Attachment recorded · Upload")).toBeTruthy();
        expect(screen.queryByText(/^Uploaded /)).toBeNull();
      }
      expect(screen.getByText("The employer confirmed receipt.")).toBeTruthy();
      expect(
        within(
          screen.getByRole("region", { name: "Recorded answers" }),
        ).getByText("No form answers were recorded for this application."),
      ).toBeTruthy();
      fireEvent.click(within(resume).getByText("Preview PDF"));
      expect(await within(resume).findByText("Page 1 of 2")).toBeTruthy();
      expect(within(resume).getByText(label)).toBeTruthy();
      fireEvent.click(within(resume).getByRole("button", { name: "Open PDF" }));
      await waitFor(() =>
        expect(
          window.nestor.jobFinder.openApplicationResume,
        ).toHaveBeenCalledWith({ id: application!.id }),
      );
      fireEvent.click(
        within(resume).getByRole("button", { name: "Show in folder" }),
      );
      await waitFor(() =>
        expect(
          window.nestor.jobFinder.revealApplicationResume,
        ).toHaveBeenCalledWith({ id: application!.id }),
      );
    },
  );

  it.each([true, false])(
    "keeps a receipt when the PDF and answers are unavailable (review missing: %s)",
    async (missingCard) => {
      const jobId = ids[0]!;
      recordConfirmedReceipt(jobId);
      missingReviewCard = missingCard;
      emptyAnswers = true;
      sentResume = {
        provenance: "unavailable",
        fileName: null,
        level: null,
        available: false,
        textContent: null,
      };
      renderScreen(`/job-finder/applications?jobId=${jobId}`);
      const resume = await screen.findByRole("region", {
        name: "Archived resume",
      });
      expect(within(resume).getByText("Archived PDF unavailable")).toBeTruthy();
      expect(
        within(resume).queryByRole("button", { name: "Open PDF" }),
      ).toBeNull();
      expect(
        within(resume).queryByRole("button", { name: "Show in folder" }),
      ).toBeNull();
      expect(screen.getByText("The employer confirmed receipt.")).toBeTruthy();
      const answers = screen.getByRole("region", { name: "Recorded answers" });
      expect(
        within(answers).getByText(
          "No form answers were recorded for this application.",
        ),
      ).toBeTruthy();
      expect(within(answers).queryByRole("searchbox")).toBeNull();
      expect(
        within(answers).queryByRole("button", { name: "Copy all answers" }),
      ).toBeNull();
    },
  );

  it("opens and reveals a verified sent Word resume without offering PDF preview, keeping cover letters separate", async () => {
    const jobId = ids[0]!;
    const [application] = createApplicationStore(store).forJobs([jobId]);
    sentResume = {
      provenance: "verified_sent_docx",
      fileName: "Resume - Northfield.docx",
      level: "aggressive",
      available: true,
      textContent: "Approved aggressive Word text",
    };
    const uploadedAt = "2026-12-12T19:50:09.198Z";
    attachments = [
      {
        field: "Resume (DOCX only)",
        label: "Your CV",
        fileName: sentResume.fileName,
        uploadedAt,
        savedSha256: "a".repeat(64),
      },
      {
        field: "Cover Letter",
        label: "Cover Letter",
        fileName: "cover-letter.pdf",
        uploadedAt,
        savedSha256: "b".repeat(64),
      },
    ];
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const openWord = await screen.findByRole("button", {
      name: "Open Word file",
    });
    const resume = screen.getByRole("region", { name: "Archived resume" });
    expect(resume.getAttribute("data-resume-provenance")).toBe(
      "verified_sent_docx",
    );
    expect(
      within(resume).getByText("Archived Word file matches the form attachment"),
    ).toBeTruthy();
    expect(within(resume).getByText("Aggressive")).toBeTruthy();
    expect(within(resume).queryByText("Preview PDF")).toBeNull();
    expect(
      within(resume).queryByRole("button", { name: "Open PDF" }),
    ).toBeNull();
    expect(
      window.nestor.jobFinder.previewApplicationResume,
    ).not.toHaveBeenCalled();
    const upload = resume.querySelector('[data-attachment-status="uploaded"]');
    expect(upload?.textContent).toMatch(/^Uploaded .+ · Resume \(DOCX only\)$/);
    expect(screen.getByText("Other attachments")).toBeTruthy();
    expect(screen.getByText("cover-letter.pdf")).toBeTruthy();

    fireEvent.click(openWord);
    await waitFor(() =>
      expect(
        window.nestor.jobFinder.openApplicationResume,
      ).toHaveBeenCalledWith({ id: application!.id }),
    );
    fireEvent.click(
      within(resume).getByRole("button", { name: "Show in folder" }),
    );
    await waitFor(() =>
      expect(
        window.nestor.jobFinder.revealApplicationResume,
      ).toHaveBeenCalledWith({ id: application!.id }),
    );

    vi.mocked(window.nestor.jobFinder.openApplicationResume).mockResolvedValue(
      "unavailable",
    );
    fireEvent.click(openWord);
    expect(
      await within(resume).findByText(
        "The archived Word file is unavailable on this computer.",
      ),
    ).toBeTruthy();
    expect(
      within(resume).getByText("Archived Word file unavailable"),
    ).toBeTruthy();
    expect(resume.getAttribute("data-resume-provenance")).toBe("unavailable");
    expect(
      within(resume).queryByRole("button", { name: "Open Word file" }),
    ).toBeNull();
    expect(
      within(resume).getByText("Resume text").closest("details")?.open,
    ).toBe(true);
  });

  it("shows honest Word-specific unavailability and keeps duplicate Word filenames separate", async () => {
    const fileName = "jamie-resume.docx";
    sentResume = {
      provenance: "unavailable",
      fileName,
      level: null,
      available: false,
      textContent: null,
    };
    attachments = [
      {
        fileName,
        field: "Resume (DOCX only)",
        label: "Your CV",
        uploadedAt: "2026-12-01T20:15:00.000Z",
      },
    ];
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const resume = await screen.findByRole("region", {
      name: "Archived resume",
    });
    expect(
      within(resume).getByText("Archived Word file unavailable"),
    ).toBeTruthy();
    expect(
      within(resume).getByText(
        "The archived Word file is unavailable on this computer.",
      ),
    ).toBeTruthy();
    expect(within(resume).queryByText("Preview PDF")).toBeNull();
    expect(
      within(resume).queryByRole("button", { name: "Open Word file" }),
    ).toBeNull();
    expect(
      within(resume).queryByRole("button", { name: "Open PDF" }),
    ).toBeNull();
    expect(
      document.querySelector('[data-attachment-status="uploaded"]')
        ?.textContent,
    ).toMatch(/Uploaded .+ · Resume \(DOCX only\)/);
  });

  it("keeps retained and uploaded Word files with the same name separate without guessing which field matches", async () => {
    const fileName = "Resume.docx";
    sentResume = {
      provenance: "verified_sent_docx",
      fileName,
      level: null,
      available: true,
      textContent: null,
    };
    const uploadedAt = "2026-12-01T20:15:00.000Z";
    attachments = [
      {
        fileName,
        label: "Earlier",
        field: "Existing CV",
        retained: true,
        savedSha256: "a".repeat(64),
        uploadedAt,
      },
      {
        fileName,
        label: "Current",
        field: "New CV",
        savedSha256: "b".repeat(64),
        uploadedAt,
      },
    ];
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const resume = await screen.findByRole("region", {
      name: "Archived resume",
    });
    expect(resume.querySelector("[data-attachment-status]")).toBeNull();
    expect(screen.getByText("Already on the form · Existing CV")).toBeTruthy();
    expect(
      document.querySelector('[data-attachment-status="uploaded"]')
        ?.textContent,
    ).toMatch(/Uploaded .+ · New CV/);
  });

  it("notes an earlier Word resume upload beneath archived_no_pdf_upload_recorded", async () => {
    sentResume = {
      provenance: "archived_no_pdf_upload_recorded",
      fileName: "Current.pdf",
      level: null,
      available: true,
      matchesPreflightHash: true,
      textContent: null,
    };
    attachments = [];
    earlierPdfUpload = {
      attempt: 1,
      recordedAt: "2026-12-03T00:00:00.000Z",
      fileName: "Earlier.docx",
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const archivedResume = await screen.findByRole("region", {
      name: "Archived resume",
    });
    expect(
      within(archivedResume).getByText(
        /Earlier\.docx was recorded as a Word résumé upload before this send, on attempt 1/,
      ),
    ).toBeTruthy();
  });

  it("shows where a sent job was posted, its saved listing and the form, and copies one answer or the letter", async () => {
    pageUrl = "https://jobs.northfield.test/apply/1";
    letter = {
      text: "Dear Northfield,\nI build design systems for clinics.",
      groundedIn: [],
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const posting = await within(detail).findByRole("region", {
      name: "Job posting",
    });
    expect(within(posting).getByText("Example Board")).toBeTruthy();
    // Location and work mode, each under its own label.
    expect(
      within(posting).getAllByText("Remote", { selector: "dd" }),
    ).toHaveLength(2);
    fireEvent.click(
      within(posting).getByRole("button", { name: /^Original listing:/u }),
    );
    expect(browserCommand).toHaveBeenLastCalledWith({
      type: "open",
      url: "https://board.example.test/jobs/1",
    });
    fireEvent.click(
      within(posting).getByRole("button", { name: /^Application form:/u }),
    );
    expect(browserCommand).toHaveBeenLastCalledWith({
      type: "open",
      url: pageUrl,
    });
    // The listing as Nestor saved it, folded until asked for.
    const saved = within(posting)
      .getByText("Saved job description")
      .closest("details")!;
    expect(saved.open).toBe(false);
    expect(within(saved).getByText("Listing 1")).toBeTruthy();
    fireEvent.click(
      within(saved).getByRole("button", { name: "Copy description" }),
    );
    await waitFor(() =>
      expect(writeClipboardText).toHaveBeenLastCalledWith("Listing 1"),
    );

    fireEvent.click(
      within(detail).getByRole("button", {
        name: "Copy answer to “Why Northfield?”",
      }),
    );
    await within(detail).findByRole("button", {
      name: "Copied answer to “Why Northfield?”",
    });
    expect(writeClipboardText).toHaveBeenLastCalledWith(
      "I build design systems for clinics.",
    );
    fireEvent.click(
      within(detail).getByRole("button", {
        name: "Copy answer to “Select your skills”",
      }),
    );
    await waitFor(() =>
      expect(writeClipboardText).toHaveBeenLastCalledWith(
        "Writing, editing, Mentoring",
      ),
    );
    const letterSection = within(detail).getByRole("region", {
      name: "Cover letter",
    });
    fireEvent.click(
      within(letterSection).getByRole("button", { name: "Copy letter" }),
    );
    await within(letterSection).findByRole("button", { name: "Copied" });
    expect(writeClipboardText).toHaveBeenLastCalledWith(letter.text);
  });

  it("names the job and the recorded page's host for recorded fields, and keeps each value apart from its source", async () => {
    // A job board's form: the card's site label names the employer, the
    // recorded page is the board's.
    pageUrl = "https://www.board.example.test/jobs/1/easy-apply";
    const original = window.nestor.jobFinder.getApplicationDetails;
    window.nestor.jobFinder.getApplicationDetails = async (input) => {
      const base = await original(input);
      if (!base?.reviewCard) return base;
      return {
        ...base,
        reviewCard: {
          ...base.reviewCard,
          intendedEmail: "selected@example.test",
          answers: [
            ...base.reviewCard.answers,
            {
              question: "Create account — Full name",
              answer: "Sam Sample",
              sourceId: "profile.fullName",
              source: "profile.fullName",
              written: false,
              groundedIn: [],
            },
            {
              question: "Preferred arrangement",
              answer: "Remote",
              sourceId: "profile.workArrangement",
              source: "profile.workArrangement",
              written: false,
              groundedIn: [],
            },
          ],
        },
      };
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const recordedFor = await waitFor(() => {
      const line = detail.querySelector("[data-fields-recorded-for]");
      expect(line).toBeTruthy();
      return line!;
    });
    expect(recordedFor.textContent).toMatch(
      /^Fields recorded for Product Designer 1 at Northfield 1 on board\.example\.test · /u,
    );
    expect(within(detail).queryByText(/Northfield careers/u)).toBeNull();
    expect(
      within(detail).getByText("Intended email for this application · selected@example.test"),
    ).toBeTruthy();
    const answers = within(detail).getByRole("region", {
      name: "Recorded answers",
    });
    expect(
      within(answers).getByText(
        /They can include account sign-up and site profile fields, not only answers sent to the employer\./u,
      ),
    ).toBeTruthy();
    // Read aloud as "Recorded answers 6", not "Recorded answers6".
    expect(
      within(answers).getByRole("heading", { level: 4 }).textContent,
    ).toBe("Recorded answers 6");
    const values = [...answers.querySelectorAll("dd")].map(
      (dd) => dd.textContent,
    );
    expect(values).toContain(
      "I build design systems for clinics. chosen for this application Based on your original resume",
    );
    // Internal keys read as words: a known profile fact by its profile
    // name, any other key spelled out.
    expect(values).toContain("Sam Sample based on Profile full name");
    expect(values).toContain("Remote based on profile work arrangement");
    expect(within(answers).queryByText(/fullName|workArrangement/u)).toBeNull();
    // Copying one value copies the value alone.
    fireEvent.click(
      within(answers).getByRole("button", {
        name: "Copy answer to “Create account — Full name”",
      }),
    );
    await waitFor(() =>
      expect(writeClipboardText).toHaveBeenLastCalledWith("Sam Sample"),
    );
    const posting = within(detail).getByRole("region", { name: "Job posting" });
    expect(
      within(posting)
        .getByRole("button", { name: /^Application form:/u })
        .getAttribute("title"),
    ).toBe(pageUrl);
    expect(within(posting).queryByText("Employer form")).toBeNull();
  });

  it.each([
    ["https://jobs.northfield.test/apply/2", false],
    ["https://jobs.northfield.test/apply/2?source=board", false],
    ["https://careers.northfield.test/design", true],
  ] as const)(
    "hides the employer form from an uncertain posting with Apply page %s",
    async (applyUrl, showApplyPage) => {
      const id = ids[1]!;
      pageUrl = "https://jobs.northfield.test/apply/2";
      store.sql("UPDATE jobs SET apply_url = ? WHERE id = ?").run(applyUrl, id);
      applyWrites(id, "state = 'uncertain'");
      Object.assign(window.nestor.jobFinder, { checkUncertainSend: vi.fn() });
      renderScreen(`/job-finder/applications?jobId=${id}`);
      await screen.findByRole("button", { name: "Check with AI" });
      const posting = screen.getByRole("region", { name: "Job posting" });
      expect(
        within(posting).queryByRole("button", { name: /^Application form:/u }),
      ).toBeNull();
      expect(within(posting).queryByTitle(pageUrl)).toBeNull();
      expect(
        within(posting).getByRole("button", { name: /^Original listing:/u }),
      ).toBeTruthy();
      const apply = within(posting).queryByRole("button", {
        name: /^Apply page:/u,
      });
      if (showApplyPage) expect(apply?.getAttribute("title")).toBe(applyUrl);
      else expect(apply).toBeNull();
    },
  );

  it("shows the pending receipt check without asking the person to investigate or send again", async () => {
    const jobId = ids[1]!;
    applyWrites(jobId, "state = 'uncertain', attempt = 1");
    const apps = createApplicationStore(store);
    const [row] = apps.forJobs([jobId]);
    apps.scheduleReceiptCheck(row!.id, 1);
    Object.assign(window.nestor.jobFinder, {
      checkUncertainSend: vi.fn(),
      stopApplication: ({ id }: { id: number }) =>
        Promise.resolve(apps.finishReceiptCheck(id, 1)),
    });
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const stop = await screen.findByRole("button", { name: "Stop check" });
    expect(screen.getByText(/won’t send this application again/)).toBeTruthy();
    expect(screen.queryByRole("button", {name: /Check with AI|It went through|Check site|Apply again/})).toBeNull();
    expect(screen.queryByText("Sent? Check the site")).toBeNull();
    fireEvent.click(stop);
    await screen.findByRole("button", {name: "Check with AI"});
    expect(apps.getApplication(row!.id)).toMatchObject({attempt:1, state:"uncertain"});
    expect(window.nestor.jobFinder.checkUncertainSend).not.toHaveBeenCalled();
  });

  it.each(["person", "nestor"])("a queued receipt check explains paused AI access for %s", async (owner) => {
    const jobId = ids[1]!;
    applyWrites(jobId, "state = 'uncertain', attempt = 1");
    const apps = createApplicationStore(store);
    const [row] = apps.forJobs([jobId]);
    apps.scheduleReceiptCheck(row!.id, 1);
    Object.assign(window.nestor, {
      needsYou: { aiAccount: { list: () => Promise.resolve([{ owner, reason: "funding" }]) } },
    });
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    await screen.findByText(/receipt check is waiting for AI access/);
    for (const name of ["Open AI settings", "Check AI account"]) {
      expect(!!screen.queryByRole("button", {name})).toBe(owner === "person");
    }
    expect(screen.queryByRole("button", {name:/Check with AI|Apply again/})).toBeNull();
    expect(screen.getByRole("button", {name:"Stop check"})).toBeTruthy();
  });

  it("hides an uncertain employer form even when saved as the original listing or a sighting", async () => {
    const id = ids[1]!;
    pageUrl = "https://board.example.test/jobs/2";
    const listing = pageUrl + "?ref=listing";
    const sighting = pageUrl + "#form";
    store
      .sql("UPDATE jobs SET url = ?, apply_url = ? WHERE id = ?")
      .run(listing, pageUrl, id);
    store
      .sql(
        "INSERT INTO job_sightings (job_id, url, site, source_id, source_label, seen_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        sighting,
        "mirror",
        "mirror",
        "Employer form mirror",
        Date.now(),
      );
    applyWrites(id, "state = 'uncertain'");
    Object.assign(window.nestor.jobFinder, { checkUncertainSend: vi.fn() });
    renderScreen(`/job-finder/applications?jobId=${id}`);
    await screen.findByRole("button", { name: "Check with AI" });
    const detail = screen.getByRole("region", {
      name: "Application to Northfield 2",
    });
    const posting = within(detail).getByRole("region", { name: "Job posting" });
    expect(
      within(detail).queryByRole("button", { name: "Listing" }),
    ).toBeNull();
    expect(
      within(posting).queryByRole("button", { name: /^Original listing:/u }),
    ).toBeNull();
    expect(
      within(posting).queryByRole("button", { name: /^Apply page:/u }),
    ).toBeNull();
    expect(
      within(posting).queryByRole("button", { name: /^Application form/iu }),
    ).toBeNull();
    expect(within(posting).getByText("Employer form mirror")).toBeTruthy();
    expect(within(posting).queryByTitle(sighting)).toBeNull();
  });

  it("names a board that listed the job at two addresses once under Posted on", async () => {
    const id = ids[1]!;
    const insert = store.sql(
      "INSERT INTO job_sightings (job_id, url, site, source_id, source_label, seen_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const [url, label] of [
      ["https://remote.example.test/job/backend-2/", "remote.example.test/work"],
      ["https://remote.example.test/job/backend/", "remote.example.test/work"],
      ["https://nomads.example.test/jobs/backend", "nomads.example.test/jobs"],
    ] as const)
      insert.run(id, url, "board", label, label, Date.now());
    renderScreen(`/job-finder/applications?jobId=${id}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    const posting = within(detail).getByRole("region", { name: "Job posting" });
    expect(within(posting).getAllByText("remote.example.test/work")).toHaveLength(1);
    expect(within(posting).getAllByText("nomads.example.test/jobs")).toHaveLength(1);
  });

  it("jumps past a long sent form to the posting or the timeline", async () => {
    // The detail's own region scrolls, never the screen around it.
    const scrolled: Element[] = [];
    const intoView = vi.fn();
    Element.prototype.scrollIntoView = intoView;
    const scrollTo = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollTo",
    );
    onTestFinished(() => {
      if (scrollTo)
        Object.defineProperty(Element.prototype, "scrollTo", scrollTo);
      else delete (Element.prototype as Partial<Element>).scrollTo;
    });
    Element.prototype.scrollTo = function (this: Element) {
      scrolled.push(this);
    } as Element["scrollTo"];
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const jumps = await within(detail).findByRole("navigation", {
      name: "Sections",
    });
    expect(
      within(jumps)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Resume", "Answers4", "Job posting", "Timeline"]);
    fireEvent.click(within(jumps).getByRole("button", { name: "Timeline" }));
    expect(
      scrolled.at(-1)?.hasAttribute("data-locked-pane-scroll-region"),
    ).toBe(true);
    expect(intoView).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      within(detail).getByRole("heading", { name: "Timeline" }),
    );
    const before = scrolled.length;
    fireEvent.click(within(jumps).getByRole("button", { name: "Job posting" }));
    expect(scrolled).toHaveLength(before + 1);
    expect(
      scrolled.at(-1)?.hasAttribute("data-locked-pane-scroll-region"),
    ).toBe(true);
    expect(document.activeElement).toBe(
      within(detail).getByRole("heading", { name: "Job posting" }),
    );
  });

  it("keeps the in-progress record folded under its disclosure, without jump links, beside the posting", async () => {
    pageUrl = "https://jobs.northfield.test/apply/2";
    applyWrites(ids[1]!, "state = 'ready'");
    renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    expect(
      (await within(detail).findByText("What Apply filled in")).closest(
        "details",
      )?.open,
    ).toBe(true);
    expect(
      within(detail).queryByRole("navigation", { name: "Sections" }),
    ).toBeNull();
    expect(
      within(detail).queryByRole("heading", { name: "Submission record" }),
    ).toBeNull();
    const posting = within(detail).getByRole("region", { name: "Job posting" });
    expect(
      within(posting).getByRole("button", { name: /^Application form:/u }),
    ).toBeTruthy();
  });

  it("keeps a linked application outside the first page when its view loads", async () => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 65 }, (_, i) => job(i + 3)),
    });
    seedTrackerDemo(store, added);
    const view = { statuses: ["applied" as const], text: "Northfield" };
    expect(
      createTrackerStore(store)
        .list(view)
        .rows.some((row) => row.id === ids[0]),
    ).toBe(false);
    const list = renderScreen(
      `/job-finder/applications?jobId=${ids[0]}&applications=${encodeURIComponent(JSON.stringify(view))}`,
    );
    await within(list).findByRole("button", { name: /^Northfield 67,/ });
    await screen.findByRole("region", { name: "Application to Northfield 1" });
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "applied" },
    });
    await within(list).findByRole("button", { name: /^Northfield 67,/ });
    expect(
      screen.getByRole("region", { name: "Application to Northfield 1" }),
    ).toBeTruthy();
  });

  it("opens the first matching record when the selected role is filtered away", async () => {
    renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    await screen.findByRole("region", { name: "Application to Northfield 2" });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Find an application" }),
      { target: { value: "Designer 1" } },
    );
    await screen.findByRole("region", { name: "Application to Northfield 1" });
    expect(screen.queryByRole("button", { name: /^Northfield 2,/ })).toBeNull();
  });

  it("shows the employer's prior submission evidence once and lets the person settle without sending", async () => {
    const jobId = ids[1]!;
    alreadyApplied = {
      evidence: "You applied on Nov 28",
      appliedDate: "Nov 28",
    };
    emptyAnswers = true;
    applyWrites(
      jobId,
      "state = 'stopped', disposition = 'skipped', error = 'You applied on Nov 28'",
    );
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    await screen.findByText("You applied on Nov 28", { selector: "p" });
    expect(screen.getAllByText("You applied on Nov 28")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Send$/i })).toBeNull();
    expect(screen.queryByText("Ready to send")).toBeNull();
    expect(screen.queryByText("What Apply filled in")).toBeNull();
    fireEvent.click(await screen.findByText("More actions…"));
    fireEvent.click(screen.getByRole("button", { name: "It went through" }));
    await screen.findByText("Moved to Applied");
    expect(
      window.nestor.jobFinder.reportApplicationSend,
    ).toHaveBeenCalledExactlyOnceWith({
      id: createApplicationStore(store).forJobs([jobId])[0]!.id,
      sent: true,
    });
    expect(window.nestor.jobFinder.sendApplication).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "shows a blocked form disclosure only when it holds filled content (letter: %s)",
    async (hasLetter) => {
      const jobId = ids[1]!;
      const reason = "The employer needs a verification step.";
      waitingOnYou = [reason, "Continue on the open employer page."];
      emptyAnswers = true;
      if (hasLetter) letter = { text: "My cover letter.", groundedIn: [] };
      applyWrites(
        jobId,
        `state = 'stopped', disposition = 'blocked', error = '${reason}'`,
      );
      renderScreen(`/job-finder/applications?jobId=${jobId}`);
      const detail = await screen.findByRole("region", {
        name: "Application to Northfield 2",
      });
      await within(detail).findByText("Continue on the open employer page.");
      expect(within(detail).getAllByText(reason)).toHaveLength(1);
      if (hasLetter) {
        expect(within(detail).getByText("My cover letter.")).toBeTruthy();
      } else {
        expect(within(detail).queryByText("What Apply filled in")).toBeNull();
      }
    },
  );

  it("shows the decision to skip instead of the earlier request for confirmation", async () => {
    preparationDetail = "Confirmation is needed before sending.";
    const reason = "You skipped this job. Nestor didn’t send an application.";
    applyWrites(
      ids[1]!,
      `state = 'stopped', disposition = 'skipped', error = '${reason}'`,
    );
    renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(reason);
    expect(detail.textContent).not.toContain(preparationDetail);
  });

  it("does not infer an earlier submission from a skipped posting", async () => {
    const reason =
      "This posting only accepts applications from local residents.";
    applyWrites(
      ids[1]!,
      `state = 'stopped', disposition = 'skipped', error = '${reason}'`,
    );
    const list = renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    const row = await within(list).findByRole("button", {
      name: /^Northfield 2,/,
    });
    expect(row.getAttribute("aria-label")).toContain("Skipped");
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(reason);
    expect(detail.textContent).not.toMatch(
      /already applied|existing submission/iu,
    );
    expect(row.getAttribute("aria-label")).not.toMatch(/already applied/iu);
  });

  it("keeps Send and settle actions off a skipped duplicate of a local submission", async () => {
    const jobId = ids[1]!;
    const original = createApplicationStore(store).forJobs([ids[0]!])[0]!;
    const reason = `Not sent: this posting was already sent as application ${original.id}.`;
    applyWrites(
      jobId,
      `state = 'stopped', disposition = 'skipped', error = '${reason}'`,
    );
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    await screen.findByText(reason, { selector: "p" });
    expect(screen.queryByRole("button", { name: /^Send$/i })).toBeNull();
    expect(screen.queryByText("More actions…")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "It went through" }),
    ).toBeNull();
  });

  it.each([
    {
      label: "Skipped",
      sql: "state = 'stopped', disposition = 'skipped', error = 'Already on file'",
      expected: /Skipped, Checked [A-Z][a-z]{2} \d{1,2}(,|$)/,
    },
    {
      label: "Posting closed",
      sql: "state = 'stopped', posting_closed = 1, error = 'Posting closed'",
      expected: /Posting closed, Closed [A-Z][a-z]{2} \d{1,2}(,|$)/,
    },
    {
      label: "Blocked",
      sql: "state = 'stopped', disposition = 'blocked', error = 'Blocked by site'",
      expected: /Blocked, Blocked [A-Z][a-z]{2} \d{1,2}(,|$)/,
    },
    {
      label: "Could not apply",
      sql: "state = 'failed', error = 'Cooling limit active'",
      expected: /Could not apply, Tried [A-Z][a-z]{2} \d{1,2}(,|$)/,
    },
  ])(
    "uses terminal date copy instead of Applying since for $label rows",
    async ({ sql, expected }) => {
      applyWrites(ids[1]!, sql);
      const list = renderScreen();
      const row = await within(list).findByRole("button", {
        name: /^Northfield 2,/,
      });
      await waitFor(() =>
        expect(row.getAttribute("aria-label")).toMatch(expected),
      );
      expect(row.getAttribute("aria-label")).not.toContain("Applying since");
    },
  );

  it.each([
    {
      recorded: "submitted state",
      state: "submitted",
      timestamp: false,
      confirmedReceipt: false,
    },
    {
      recorded: "submitted timestamp",
      state: "ready",
      timestamp: true,
      confirmedReceipt: false,
    },
    {
      recorded: "confirmed receipt on a Ready row",
      state: "ready",
      timestamp: false,
      confirmedReceipt: true,
    },
    {
      recorded: "confirmed receipt on an uncertain row",
      state: "uncertain",
      timestamp: false,
      confirmedReceipt: true,
    },
  ])(
    "never offers Send or outcome reports for $recorded",
    async ({ state, timestamp, confirmedReceipt }) => {
      applyWrites(
        ids[1]!,
        `state='${state}',submitted_at=${timestamp ? "updated_at" : "NULL"}`,
      );
      const row = createApplicationStore(store).forJobs([ids[1]!])[0]!;
      if (confirmedReceipt)
        receipt = SubmissionOutcomeRecordSchema.parse({
          id: "confirmed",
          preflightId: "confirmed",
          idempotencyKey: "confirmed",
          authorityEnvelopeId: "confirmed",
          authorityRevision: 1,
          runId: `application_run_${row.id}`,
          jobId: String(row.jobId),
          resultId: `application_${row.id}_attempt_${row.attempt}`,
          applicationRecordId: `application_${row.id}`,
          outcome: "submitted",
          attemptedAt: row.updatedAt,
          verifiedAt: row.updatedAt,
          evidence: [
            {
              id: "confirmation",
              kind: "operator_confirmation",
              observedAt: row.updatedAt,
              destination: {
                origin: "https://board.example.test",
                safePath: `/jobs/${row.jobId}`,
              },
              artifactRefId: null,
              summary: "The person confirmed that this application was sent.",
            },
          ],
          retry: { eligible: false, blockReason: "submission_confirmed" },
        });
      const list = renderScreen();
      const selected = await within(list).findByRole("button", {
        name: /^Northfield 2,/,
      });
      fireEvent.click(selected);
      const detail = await screen.findByRole("region", {
        name: "Application to Northfield 2",
      });
      await within(detail).findByText("Submission record");
      expect(selected.getAttribute("data-selected")).toBe("true");
      expect(within(detail).queryByText("Sent? Check the site")).toBeNull();
      expect(within(detail).queryByText("Ready to send")).toBeNull();
      expect(
        within(detail).queryByRole("button", { name: /^Send$/ }),
      ).toBeNull();
      expect(
        within(detail).queryByRole("button", {
          name: "It went through",
          hidden: true,
        }),
      ).toBeNull();
      expect(
        within(detail).queryByRole("button", {
          name: "It didn’t go through",
          hidden: true,
        }),
      ).toBeNull();
      expect(
        within(detail).queryByRole("button", { name: "Stop", hidden: true }),
      ).toBeNull();
    },
  );

  it("keeps Send on an unsent Ready record when its separate tracker stage was manually set to Applied", async () => {
    applyWrites(ids[1]!, "state='ready'");
    store
      .sql(
        "UPDATE tracker SET status='applied',applied_at=status_at WHERE job_id=?",
      )
      .run(ids[1]!);
    const list = renderScreen();
    const selected = await within(list).findByRole("button", {
      name: /^Northfield 2,/,
    });
    fireEvent.click(selected);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByRole("button", { name: /^Send$/ });
    expect(selected.getAttribute("data-selected")).toBe("true");
    expect(
      within(detail).getByRole("combobox", { name: "Status" }),
    ).toBeTruthy();
    expect(createApplicationStore(store).forJobs([ids[1]!])[0]).toMatchObject({
      state: "ready",
      submittedAt: null,
    });
    expect(receipt).toBeNull();
  });

  it.each(["confirm_before_submit", "autonomous_submit"])(
    "Ready Send in %s uses the send bridge once while busy",
    async (mode) => {
      applyWrites(ids[1]!, `state='ready', mode='${mode}'`);
      let finish!: (sent: boolean) => void;
      const send = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      );
      Object.assign(window.nestor.jobFinder, { sendApplication: send });
      const list = renderScreen();
      fireEvent.click(
        await within(list).findByRole("button", { name: /^Northfield 2,/ }),
      );
      const detail = await screen.findByRole("region", {
        name: "Application to Northfield 2",
      });
      const button = await within(detail).findByRole("button", {
        name: /^Send$/,
      });
      fireEvent.click(button);
      fireEvent.click(button);
      expect(send).toHaveBeenCalledOnce();
      expect(openApplication).not.toHaveBeenCalled();
      applyWrites(ids[1]!, "state='submitted',submitted_at=updated_at");
      finish(true);
      await screen.findByText("Application sent.");
      expect(
        within(detail).queryByRole("button", { name: /^Send$/ }),
      ).toBeNull();
    },
  );

  it.each(["ready", "stopped", "failed"])(
    "a person can record %s sent or not sent without opening or sending",
    async (state) => {
      applyWrites(ids[1]!, `state='${state}'`);
      const report = vi.fn(() => Promise.resolve(true));
      const send = vi.fn();
      Object.assign(window.nestor.jobFinder, {
        reportApplicationSend: report,
        sendApplication: send,
      });
      const list = renderScreen();
      fireEvent.click(
        await within(list).findByRole("button", { name: /^Northfield 2,/ }),
      );
      const detail = await screen.findByRole("region", {
        name: "Application to Northfield 2",
      });
      fireEvent.click(await within(detail).findByText("More actions…"));
      if (state === "ready") {
        fireEvent.click(
          within(detail).getByRole("button", { name: "It went through" }),
        );
        await screen.findByText("Moved to Applied");
      } else {
        // Beside Apply by hand, the person's own send is one named control.
        expect(
          within(detail).queryByRole("button", { name: "It went through" }),
        ).toBeNull();
        fireEvent.click(
          within(detail).getByRole("button", { name: "I sent it myself" }),
        );
        await screen.findByText("Recorded that you sent it yourself");
      }
      fireEvent.click(
        within(detail).getByRole("button", { name: "It didn’t go through" }),
      );
      await screen.findByText("Marked as not sent");
      expect(report.mock.calls).toEqual([
        [
          {
            id: createApplicationStore(store).forJobs([ids[1]!])[0]!.id,
            sent: true,
          },
        ],
        [
          {
            id: createApplicationStore(store).forJobs([ids[1]!])[0]!.id,
            sent: false,
          },
        ],
      ]);
      expect(send).not.toHaveBeenCalled();
      expect(openApplication).not.toHaveBeenCalled();
    },
  );

  it("keeps an unfinished note with its application when another row opens", async () => {
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const first = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    fireEvent.click(within(first).getByRole("button", { name: "Note" }));
    fireEvent.change(
      within(first).getByRole("textbox", { name: "Note title" }),
      {
        target: { value: "Ask Northfield 1 about the design team" },
      },
    );
    fireEvent.click(
      within(list).getByRole("button", { name: /^Northfield 2,/ }),
    );
    const second = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    expect(
      within(second).getByRole<HTMLInputElement>("textbox", {
        name: /title$/,
      }).value,
    ).toBe("");
    fireEvent.click(
      within(list).getByRole("button", { name: /^Northfield 1,/ }),
    );
    const restored = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    expect(
      within(restored).getByRole<HTMLInputElement>("textbox", {
        name: "Note title",
      }).value,
    ).toBe("Ask Northfield 1 about the design team");
  });

  it("keeps list preferences for later without advertising them as rendered board columns", async () => {
    const view = {
      layout: "board",
      density: "comfortable",
      columns: ["status", "next"],
    };
    render(
      <MemoryRouter
        initialEntries={[
          `/job-finder/applications?applications=${encodeURIComponent(JSON.stringify(view))}`,
        ]}
      >
        <ToastProvider>
          <ApplicationsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(
        JSON.parse(
          document
            .querySelector("[data-application-list-state]")!
            .getAttribute("data-application-list-state")!,
        ),
      ).toMatchObject({ layout: "board" });
      expect(
        JSON.parse(window.localStorage.getItem("nestor.applications.view")!),
      ).toEqual(view);
    });
    expect(
      screen
        .getByRole("button", { name: "Board" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    const displayed: unknown = JSON.parse(
      document
        .querySelector("[data-application-list-state]")!
        .getAttribute("data-application-list-state")!,
    );
    expect(displayed).not.toHaveProperty("density");
    expect(displayed).not.toHaveProperty("columns");
  });

  it("does not navigate the hidden list while reading a Board card", async () => {
    store.sql("UPDATE tracker SET status_at = 0 WHERE job_id = ?").run(ids[0]!);
    const board = await renderBoard();
    fireEvent.click(
      await within(board).findByRole("button", { name: /^Northfield 1/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    fireEvent.keyDown(detail, { key: "ArrowUp" });
    expect(
      screen.getByRole("region", { name: "Application to Northfield 1" }),
    ).toBe(detail);
  });

  it("filters Board cards by stage and dismisses an unrelated open application", async () => {
    const board = await renderBoard();
    fireEvent.click(
      await within(board).findByRole("button", { name: /^Northfield 1/ }),
    );
    await screen.findByRole("region", { name: "Application to Northfield 1" });
    fireEvent.change(screen.getByRole("combobox", { name: "Stage" }), {
      target: { value: "applying" },
    });
    await within(board).findByRole("button", { name: /^Northfield 2/ });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Application details" }),
      ).toBeNull(),
    );
    expect(
      within(board).queryByRole("region", { name: /^Awaiting reply,/ }),
    ).toBeNull();
  });

  it("limits a saved Board view to the requested outcomes inside Closed", async () => {
    applyWrites(ids[1]!, "state = 'submitted', submitted_at = updated_at");
    const tracker = createTrackerStore(store);
    tracker.setStatus([ids[0]!], "rejected");
    tracker.setStatus([ids[1]!], "withdrawn");
    tracker.saveView("Rejections", { statuses: ["rejected"] }, "recent");
    const board = await renderBoard();
    fireEvent.click(
      await screen.findByRole("button", { name: "Open view Rejections" }),
    );
    const closed = await within(board).findByRole("region", {
      name: "Closed, 1",
    });
    expect(
      screen.getByRole<HTMLSelectElement>("combobox", { name: "Stage" })
        .selectedOptions[0]?.textContent,
    ).toBe("Rejected");
    expect(
      within(closed).getByRole("button", { name: /^Northfield 1/ }),
    ).toBeTruthy();
    expect(
      within(closed).queryByRole("button", { name: /^Northfield 2/ }),
    ).toBeNull();
  });

  it("gives the board the whole width, folds empty stages and opens a card's details as a sheet", async () => {
    const board = await renderBoard();
    // Empty stages fold into one strip of named, horizontal drop targets.
    const emptyStages = await within(board).findByRole("region", {
      name: "Stages with no applications",
    });
    const heardBack = within(emptyStages).getByRole("listitem", {
      name: "Heard back, 0",
    });
    // A quiet line under "Empty stages": the name, no "0" placeholder.
    expect(heardBack.textContent).toBe("Heard back");
    expect(heardBack.querySelector("[data-stage-dot]")).not.toBeNull();
    expect(board.innerHTML).not.toContain("writing-mode");
    const applied = await within(board).findByRole("region", {
      name: "Awaiting reply, 1",
    });
    expect(applied.querySelector('[data-stage-dot="applied"]')).not.toBeNull();
    // No details pane beside the board until a card is clicked.
    expect(
      screen.queryByRole("dialog", { name: "Application details" }),
    ).toBeNull();
    const card = await within(applied).findByRole("button", {
      name: /^Northfield 1/,
    });
    card.focus();
    fireEvent.click(card);
    const sheet = await screen.findByRole("dialog", {
      name: "Application details",
    });
    await within(sheet).findByRole("region", {
      name: "Application to Northfield 1",
    });
    expect(document.activeElement).toBe(
      within(sheet).getByRole("button", { name: "Close details" }),
    );
    const status = within(sheet).getByRole("combobox", { name: "Status" });
    expect(
      within(status).getByRole("option", { name: "No reply" }),
    ).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Application details" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(card);
  });

  it.each([
    ["Rejected", "rejected", false],
    ["Withdrawn", "withdrawn", true],
    ["No reply", "no_reply", false],
  ] as const)(
    "asks before closing as %s, and Undo restores the card",
    async (label, status, occupied) => {
      const tracker = createTrackerStore(store);
      if (occupied) {
        applyWrites(ids[1]!, "state = 'submitted', submitted_at = updated_at");
        tracker.setStatus([ids[1]!], "rejected");
      }
      const board = await renderBoard();
      const card = await within(board).findByRole("button", {
        name: /^Northfield 1/,
      });
      const target = await within(board).findByRole(
        occupied ? "region" : "listitem",
        {
          name: occupied ? "Closed, 1" : "Closed, 0",
        },
      );
      expect(dragCard(card, target)).toBe(true);
      const dialog = await screen.findByRole("dialog", {
        name: "How did this application end?",
      });
      expect(dialog.textContent).toContain(
        "Product Designer 1 at Northfield 1",
      );
      expect(document.activeElement).toBe(dialog);
      expect(tracker.getRow(ids[0]!)?.status).toBe("applied");
      fireEvent.click(within(dialog).getByRole("button", { name: label }));
      const undo = await screen.findByRole("button", { name: "Undo" });
      expect(tracker.getRow(ids[0]!)?.status).toBe(status);
      const closed = await within(board).findByRole("region", {
        name: occupied ? "Closed, 2" : "Closed, 1",
      });
      await within(closed).findByRole("button", {
        name: new RegExp(`^Northfield 1 .*${label}`),
      });
      fireEvent.click(undo);
      const applied = await within(board).findByRole("region", {
        name: "Awaiting reply, 1",
      });
      await within(applied).findByRole("button", { name: /^Northfield 1/ });
      expect(tracker.getRow(ids[0]!)?.status).toBe("applied");
      expect(window.nestor.jobFinder.sendApplication).not.toHaveBeenCalled();
    },
  );

  it("cancels Closed without a write, restores focus and keeps ordinary drops direct", async () => {
    const board = await renderBoard();
    const card = await within(board).findByRole("button", {
      name: /^Northfield 1/,
    });
    const closed = within(board).getByRole("listitem", { name: "Closed, 0" });
    const tracker = createTrackerStore(store);
    for (const cancel of ["Escape", "Cancel"]) {
      dragCard(card, closed);
      const dialog = await screen.findByRole("dialog");
      if (cancel === "Escape") fireEvent.keyDown(dialog, { key: cancel });
      else
        fireEvent.click(within(dialog).getByRole("button", { name: cancel }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(card);
      expect(tracker.getRow(ids[0]!)?.status).toBe("applied");
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    }
    const applying = within(board).getByRole("region", { name: "Applying, 1" });
    expect(dragCard(card, applying)).toBe(false);
    const interview = within(board).getByRole("listitem", {
      name: "Interview, 0",
    });
    expect(dragCard(card, interview)).toBe(true);
    await screen.findByRole("button", { name: "Undo" });
    expect(tracker.getRow(ids[0]!)?.status).toBe("interview");
  });

  it("keeps the open details sheet behind the outcome dialog and handles Escape once", async () => {
    const board = await renderBoard();
    const card = await within(board).findByRole("button", {
      name: /^Northfield 1/,
    });
    fireEvent.click(card);
    const sheet = await screen.findByRole("dialog", {
      name: "Application details",
    });
    dragCard(card, within(board).getByRole("listitem", { name: "Closed, 0" }));
    const dialog = await screen.findByRole("dialog", {
      name: "How did this application end?",
    });
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(document.activeElement).toBe(card);
    expect(screen.getByRole("dialog")).toBe(sheet);
    expect(createTrackerStore(store).getRow(ids[0]!)?.status).toBe("applied");
  });

  it("leaves the sheet's Status field on Escape, closes on the next, and focuses the card in its new column", async () => {
    const board = await renderBoard();
    const card = await within(board).findByRole("button", {
      name: /^Northfield 1/,
    });
    card.focus();
    fireEvent.click(card);
    const sheet = await screen.findByRole("dialog", {
      name: "Application details",
    });
    await within(sheet).findByRole("region", {
      name: "Application to Northfield 1",
    });
    const status = within(sheet).getByRole("combobox", { name: "Status" });
    status.focus();
    fireEvent.change(status, { target: { value: "interview" } });
    const interview = await within(board).findByRole("region", {
      name: "Interview, 1",
    });
    const moved = await within(interview).findByRole("button", {
      name: /^Northfield 1/,
    });
    expect(card.isConnected).toBe(false);
    fireEvent.keyDown(status, { key: "Escape" });
    const close = within(sheet).getByRole("button", { name: "Close details" });
    expect(document.activeElement).toBe(close);
    expect(screen.getByRole("dialog", { name: "Application details" })).toBe(
      sheet,
    );
    fireEvent.keyDown(close, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Application details" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(moved);
    expect(createTrackerStore(store).getRow(ids[0]!)?.status).toBe("interview");
  });

  it.each([
    ["running", "Filling in the form"],
    ["ready", "Ready to send"],
    ["uncertain", "Sent? Check the site"],
    ["failed", "Could not apply"],
    ["stopped", "Stopped"],
  ])(
    "keeps %s cards out of manual moves and shows their outcome",
    async (state, label) => {
      applyWrites(ids[1]!, `state = '${state}'`);
      const board = await renderBoard();
      const card = await within(board).findByRole("button", {
        name: /^Northfield 2/,
      });
      expect(card.textContent).toContain(label);
      expect(card.draggable).toBe(false);
      const closed = within(board).getByRole("listitem", { name: "Closed, 0" });
      expect(dragCard(card, closed)).toBe(false);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("names a running application's AI wait on its card and in its details until the model answers", async () => {
    applyWrites(ids[1]!, "state = 'running'");
    const applications = createApplicationStore(store);
    const [row] = applications.forJobs([ids[1]!]);
    applications.setModelWait(row!.id, row!.attempt, "reconnecting");
    const board = await renderBoard();
    const card = await within(board).findByRole("button", {
      name: /^Northfield 2/,
    });
    expect(card.textContent).toContain("Reconnecting to AI");
    fireEvent.click(card);
    const sheet = await screen.findByRole("dialog", {
      name: "Application details",
    });
    await within(sheet).findByText(
      "An AI request failed. Apply is reconnecting to the AI provider.",
    );
    const readDetails = vi.spyOn(window.nestor.jobFinder, "getApplicationDetails");
    act(() => applications.setModelWait(row!.id, row!.attempt, null));
    await within(sheet).findByText("Apply is filling in the form.");
    await waitFor(() =>
      expect(
        within(board).getByRole("button", { name: /^Northfield 2/ })
          .textContent,
      ).toContain("Filling in the form"),
    );
    expect(readDetails).not.toHaveBeenCalled();
  });

  it("offers a bulk move only when the selection includes a hiring stage", async () => {
    const list = renderScreen();
    await within(list).findByText("Northfield 2");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(
      within(list).getByRole("checkbox", { name: /Northfield 2/ }),
    );
    expect(screen.queryByRole("combobox", { name: /^Move / })).toBeNull();
    fireEvent.click(
      within(list).getByRole("checkbox", { name: /Northfield 1/ }),
    );
    const move = screen.getByRole("combobox", { name: /^Move / });
    fireEvent.change(move, { target: { value: "withdrawn" } });
    await screen.findByRole("button", { name: "Undo" });
    const tracker = createTrackerStore(store);
    expect(tracker.getRow(ids[0]!)?.status).toBe("withdrawn");
    expect(tracker.getRow(ids[1]!)?.status).toBe("applying");
  });

  it("moves a sent application on, and Undo takes it back", async () => {
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    // One status menu, with a progress line through the open stages.
    expect(
      within(detail).getByRole("list", { name: "Stage 1 of 5: Applied" }),
    ).toBeTruthy();
    fireEvent.change(within(detail).getByRole("combobox", { name: "Status" }), {
      target: { value: "replied" },
    });

    const undo = await screen.findByRole("button", { name: "Undo" });
    const tracker = createTrackerStore(store);
    expect(tracker.getRow(ids[0]!)?.status).toBe("replied");
    expect(await within(detail).findByText("Moved to Heard back")).toBeTruthy();
    fireEvent.click(undo);
    await waitFor(() =>
      expect(tracker.getRow(ids[0]!)?.status).toBe("applied"),
    );
  });

  it.each(["funding", "route"] as const)(
    "explains an automatic AI access retry and lets the person stop it (%s)",
    async (reason) => {
      store
        .sql("UPDATE applications SET state='failed', error=? WHERE job_id=?")
        .run(AI_ACCESS_MESSAGES[reason], ids[1]!);
      const list = renderScreen();
      fireEvent.click(
        await within(list).findByRole("button", {
          name: /^Northfield 2,.*Waiting for AI access/,
        }),
      );
      const detail = within(
        await screen.findByRole("region", { name: "Application to Northfield 2" }),
      );
      expect(await detail.findByText(/retry automatically/)).toBeTruthy();
      expect(detail.getByRole("button", { name: "Open AI settings" })).toBeTruthy();
      expect(Boolean(detail.queryByRole("button", { name: "Check AI account" }))).toBe(
        reason === "funding",
      );
      expect(detail.queryByRole("button", { name: /Apply again|Apply by hand/ })).toBeNull();
      expect(detail.getByText(/Stop Apply first if you want to apply by hand/)).toBeTruthy();
      fireEvent.click(detail.getByRole("button", { name: "Stop" }));
      await waitFor(() =>
        expect(createApplicationStore(store).forJobs([ids[1]!])[0]?.state).toBe("stopped"),
      );
      // The way out the pause named is there after Stop, beside Apply again,
      // and the copy says so. Neither starts on its own.
      const byHand = await detail.findByRole("button", { name: "Apply by hand" });
      expect(detail.getByRole("button", { name: "Apply again" })).toBeTruthy();
      expect(
        detail.getByText("Use Apply again to start a new attempt, or Apply by hand."),
      ).toBeTruthy();
      expect(detail.queryByText(/retry automatically/)).toBeNull();
      expect(detail.queryByRole("button", { name: "Stop" })).toBeNull();
      const job = store.getJob(ids[1]!)!;
      fireEvent.click(byHand);
      expect(browserCommand).toHaveBeenLastCalledWith({
        type: "open",
        url: job.applyUrl ?? job.url,
      });
      expect(createApplicationStore(store).forJobs([ids[1]!])[0]?.state).toBe("stopped");
    },
  );

  it("never offers Apply by hand for a stopped attempt whose send is unconfirmed", async () => {
    applyWrites(ids[1]!, "state = 'stopped'");
    receipt = {
      outcome: "outcome_uncertain",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
      browserAction: { reason: "confirmation_timeout", requestsAfterClick: [] },
    } as unknown as ApplicationDetails["receipt"];
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = within(
      await screen.findByRole("region", { name: "Application to Northfield 2" }),
    );
    expect(await detail.findByRole("button", { name: "Check site" })).toBeTruthy();
    expect(
      detail.queryByRole("button", {
        name: /Apply again|Apply by hand|I sent it myself/,
      }),
    ).toBeNull();
  });

  it("records a stopped application the person sent by hand as their own report, and keeps it after a restart", async () => {
    const application = createApplicationStore(store).forJobs([ids[1]!])[0]!;
    createApplicationStore(store).stopByCause(application.id, "person");
    emptyAnswers = true;
    const report = vi.fn(() => Promise.resolve(true));
    Object.assign(window.nestor.jobFinder, { reportApplicationSend: report });
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = within(
      await screen.findByRole("region", { name: "Application to Northfield 2" }),
    );
    // Opening the page by hand records nothing and sends nothing.
    fireEvent.click(await detail.findByRole("button", { name: "Apply by hand" }));
    expect(browserCommand).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
    expect(createApplicationStore(store).getApplication(application.id)?.state).toBe(
      "stopped",
    );
    fireEvent.click(detail.getByRole("button", { name: "I sent it myself" }));
    await screen.findByText("Recorded that you sent it yourself");
    expect(report).toHaveBeenCalledExactlyOnceWith({
      id: application.id,
      sent: true,
    });
    expect(window.nestor.jobFinder.sendApplication).not.toHaveBeenCalled();
    expect(openApplication).not.toHaveBeenCalled();

    // A file prepared before Stop is still accessible. The person's
    // confirmation establishes delivery, not which document they chose.
    cleanup();
    sentResume = {
      fileName: "Prepared.pdf",
      available: true,
      level: "original",
      provenance: "archived_no_pdf_upload_recorded",
      matchesPreflightHash: false,
      textContent: null,
    };
    applyWrites(
      ids[1]!,
      "state = 'submitted', error = NULL, submitted_at = updated_at",
    );
    missingReviewCard = true;
    const at = new Date().toISOString();
    receipt = {
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: "person_report",
          kind: "operator_confirmation",
          observedAt: at,
          destination: { origin: "https://board.example.test", safePath: "/jobs/2" },
          artifactRefId: null,
          summary: "You reported that this application was sent.",
        },
      ],
    } as unknown as ApplicationDetails["receipt"];
    const restarted = renderScreen();
    fireEvent.click(
      await within(restarted).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const record = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    const shown = await within(record).findByText(
      "You reported that this application was sent.",
    );
    expect(
      shown.closest("[data-submission-receipt]")?.getAttribute("data-receipt-basis"),
    ).toBe("person");
    expect(record.textContent).not.toMatch(/recorded by the AI|Browser’s note|AI’s note/u);
    expect(within(record).getByText("Copy prepared by Nestor")).toBeTruthy();
    expect(record.textContent).toContain("can’t verify which résumé you used");
    expect(record.textContent).not.toMatch(/no PDF upload recorded/i);
    expect(
      within(record).queryByRole("button", {
        name: /I sent it myself|Apply by hand|Apply again/,
      }),
    ).toBeNull();
  });

  it("explains a queued application while offline and updates on reconnect", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      const list = renderScreen();
      fireEvent.click(
        await within(list).findByRole("button", { name: /^Northfield 2,/ }),
      );
      expect(
        await screen.findByText(/You’re offline\. This application/),
      ).toBeTruthy();
      online.mockReturnValue(true);
      fireEvent(window, new Event("online"));
      expect(await screen.findByText(/Apply will get to it soon/)).toBeTruthy();
      expect(
        screen.queryByText(/You’re offline\. This application/),
      ).toBeNull();
    } finally {
      online.mockRestore();
    }
  });

  it("follows Apply's work while an application is in flight", async () => {
    const list = renderScreen();
    const row = await within(list).findByRole("button", {
      name: /^Northfield 2,/,
    });
    expect(row.textContent).toContain("Waiting to apply");

    applyWrites(ids[1]!, "state = 'needs_you'");
    await waitFor(() => expect(row.textContent).toContain("Needs you"));

    applyWrites(
      ids[1]!,
      "state = 'submitted', submitted_at = updated_at, updated_at = updated_at + 1",
    );
    await waitFor(() => expect(row.textContent).toContain("Applied"));
    expect(screen.getByRole("button", { name: "Applying 0" })).toBeTruthy();
  });
  it("applies the Assistant's filter, selection and focused application to the real list", async () => {
    const view = {
      statuses: ["applied"],
      text: "Northfield 1",
      selectedIds: [ids[0]!],
    };
    renderScreen(
      `/job-finder/applications?jobId=${ids[0]}&applications=${encodeURIComponent(JSON.stringify(view))}`,
    );
    await waitFor(() => {
      const state: unknown = JSON.parse(
        document
          .querySelector("[data-application-list-state]")!
          .getAttribute("data-application-list-state")!,
      );
      expect(state).toMatchObject(view);
    });
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    expect(detail.getAttribute("data-job-detail-id")).toBe(String(ids[0]));
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "Applications" })).queryByRole(
          "button",
          { name: /^Northfield 2,/ },
        ),
      ).toBeNull(),
    );
  });

  it("offers an independent Undo for a note and updates the history", async () => {
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    fireEvent.click(within(detail).getByRole("button", { name: "Note" }));
    fireEvent.change(
      within(detail).getByRole("textbox", { name: "Note title" }),
      { target: { value: "Recruiter wants samples" } },
    );
    fireEvent.click(within(detail).getByRole("button", { name: "Add note" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(
      await within(detail).findByText("Recruiter wants samples", {
        exact: false,
      }),
    ).toBeTruthy();
    fireEvent.click(undo);
    await waitFor(() =>
      expect(
        createTrackerStore(store)
          .events(ids[0]!)
          .filter((event) => event.kind === "note"),
      ).toEqual([]),
    );
    expect(createTrackerStore(store).getRow(ids[0]!)?.status).toBe("applied");
  });

  it("opens or stops an application Apply has filled in, and shows what it wrote", async () => {
    attachments = [
      {
        label: "Resume",
        field: "Your CV",
        fileName: "Resume - Northfield.pdf",
      },
    ];
    applyWrites(ids[1]!, "state = 'ready'");
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });

    expect(
      await within(detail).findByText("What Apply filled in"),
    ).toBeTruthy();
    expect(
      within(detail).getByText("I build design systems for clinics."),
    ).toBeTruthy();
    // Each answer says what the record knows about its source, never more.
    expect(within(detail).getByText("shown on the form")).toBeTruthy();
    expect(within(detail).getByText("recorded before submission")).toBeTruthy();
    expect(
      within(detail).getByText('based on your saved answer "Your skills"'),
    ).toBeTruthy();
    expect(
      within(detail).getByText("chosen for this application"),
    ).toBeTruthy();
    expect(within(detail).queryByText("written for this job")).toBeNull();
    expect(
      within(detail).getByText("Based on your original resume"),
    ).toBeTruthy();
    // The stored option list reads as the person's choices; other text,
    // even when it starts like a list, is shown exactly as written.
    expect(
      within(detail).getByText("Writing, editing, Mentoring"),
    ).toBeTruthy();
    expect(within(detail).getByText('["not", 1] is what I wrote')).toBeTruthy();
    expect(within(detail).queryByText(/\["Writing/u)).toBeNull();
    expect(within(detail).getByText("Resume - Northfield.pdf")).toBeTruthy();

    openApplication.mockResolvedValueOnce({
      opened: true,
      retained: true,
      reopenedStep: {
        saved: { index: 4, total: 4 },
        current: { index: 1, total: 4 },
      },
    });
    fireEvent.click(
      within(detail).getByRole("button", { name: "Open application" }),
    );
    await waitFor(() => expect(openApplication).toHaveBeenCalledTimes(1));

    await screen.findByText(
      "Answers restored. The site opened at step 1 of 4. You left off at step 4.",
    );

    fireEvent.click(within(detail).getByRole("button", { name: "Stop" }));
    await screen.findByText("Application stopped.");
    await waitFor(() =>
      expect(within(detail).queryByRole("button", { name: "Stop" })).toBeNull(),
    );
    expect(
      within(detail).queryByRole("button", { name: "Open application" }),
    ).toBeNull();
  });

  it("shows the Ready preparation caveat without listing an unattached tailored resume", async () => {
    preparationDetail =
      "The employer kept the CV from your account. The tailored resume upload was blocked.";
    applyWrites(ids[1]!, "state = 'ready'");
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    expect(await within(detail).findByText(preparationDetail)).toBeTruthy();
    expect(
      within(detail).getByRole("button", { name: /^Send$/u }),
    ).toBeTruthy();
    expect(within(detail).queryByText("Resume - Northfield.pdf")).toBeNull();
  });
});

describe("a failed application is never a dead end", () => {
  it.each([false, true])(
    "one click retries a failed run with a recorded send outcome: %s",
    async (recorded) => {
      applyWrites(
        ids[1]!,
        "state = 'failed', error = 'The page tried to send the application on its own.'",
      );
      if (recorded) {
        const application = createApplicationStore(store).forJobs([
          ids[1]!,
        ])[0]!;
        receipt = SubmissionOutcomeRecordSchema.parse({
          id: "failed_send",
          preflightId: "failed_send",
          idempotencyKey: "failed_call",
          authorityEnvelopeId: "permission",
          authorityRevision: 1,
          runId: `application_run_${application.id}`,
          jobId: String(application.jobId),
          resultId: `application_${application.id}_attempt_${application.attempt}`,
          applicationRecordId: `application_${application.id}`,
          outcome: "not_submitted",
          attemptedAt: application.updatedAt,
          verifiedAt: application.updatedAt,
          evidence: [
            {
              id: "failure",
              kind: "employer_site_state",
              observedAt: application.updatedAt,
              destination: {
                origin: "https://board.example.test",
                safePath: "/apply",
              },
              artifactRefId: null,
              summary: "HTTP 422; invalid field",
            },
          ],
          retry: { eligible: false, blockReason: "policy_decision" },
        });
        applyWrites(
          ids[1]!,
          `submission_outcome_json='${JSON.stringify(receipt)}'`,
        );
      }
      const list = renderScreen();
      // Its own status: not counted or listed as Applying, never "Applying
      // since", and a stage of its own while it has any.
      const row = await within(list).findByRole("button", {
        name: /^Northfield 2,/,
      });
      await waitFor(() =>
        expect(row.getAttribute("aria-label")).toMatch(
          /, Could not apply, Tried [A-Z][a-z]{2} \d{1,2}(,|$)/,
        ),
      );
      expect(row.getAttribute("aria-label")).not.toContain("Applying since");
      expect(
        await screen.findByRole("option", { name: "Not sent (1)" }),
      ).toBeTruthy();
      // Still one of All: counted once, under its own stage.
      expect(
        screen.getByRole("option", {
          name: `All stages (${createApplicationStore(store).forJobs(ids).length})`,
        }),
      ).toBeTruthy();
      const applying = screen.getByRole("option", { name: /^Applying \(/ });
      expect(applying.textContent).not.toContain(
        `(${createApplicationStore(store).forJobs(ids).length})`,
      );
      fireEvent.click(row);
      const detail = await screen.findByRole("region", {
        name: "Application to Northfield 2",
      });
      // The cause is not an unverified verdict about what the site received.
      const line = await within(detail).findByText(
        "The page tried to send the application on its own.",
      );
      expect(line.className).not.toContain("warning");
      // Both ways on, as its row says.
      expect(
        within(detail).getByRole("button", { name: "Apply by hand" }),
      ).toBeTruthy();
      fireEvent.click(
        await within(detail).findByRole("button", { name: "Apply again" }),
      );
      await screen.findByText("New attempt queued");
      expect(
        createApplicationStore(store).getApplication(
          createApplicationStore(store).forJobs([ids[1]!])[0]!.id,
        )?.state,
      ).toBe("queued");
    },
  );

  it("shows the recorded cause when the tracker row lacks an error", async () => {
    preparationDetail = "The employer’s form did not load. Try another tab.";
    applyWrites(ids[1]!, "state = 'failed'");
    renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText("The employer’s form did not load.");
    expect(detail.textContent).not.toMatch(/Nothing was sent|Not sent/iu);
  });

  it("shows every unconfirmed press alongside a separate settled receipt on a closed application", async () => {
    const apps = createApplicationStore(store);
    const row = apps.forJobs([ids[1]!])[0]!;
    const at = "2026-12-01T10:00:00.000Z";
    for (let i = 0; i < 4; i++) {
      const record = SubmissionOutcomeRecordSchema.parse({
        id: `out_${i}`,
        idempotencyKey: `key_${i}`,
        preflightId: `pre_${i}`,
        authorityEnvelopeId: "env_test",
        authorityRevision: 1,
        jobId: String(row.jobId),
        applicationRecordId: `application_${row.id}`,
        runId: `application_run_${row.id}`,
        resultId: `application_${row.id}_attempt_1`,
        outcome: i === 3 ? "not_submitted" : "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: i === 3 ? at : null,
        evidence: [
          {
            id: `ev_${i}`,
            kind: "operator_confirmation",
            observedAt: at,
            destination: { origin: "https://example.test", safePath: "/apply" },
            artifactRefId: null,
            summary:
              i === 3
                ? "Separate attempt failed"
                : `Operator undid decision ${i}`,
          },
        ],
        retry: {
          eligible: false,
          blockReason: i === 3 ? "policy_decision" : "outcome_uncertain",
        },
      });
      store
        .sql("INSERT INTO send_outcomes(id,job_id,value) VALUES(?,?,?)")
        .run(record.id, record.jobId, JSON.stringify(record));
      if (i === 3)
        store
          .sql(
            `UPDATE applications SET attempt=2, state='stopped', posting_closed=1,
        submission_outcome_id=?, submission_outcome_json=? WHERE id=?`,
          )
          .run(record.id, JSON.stringify(record), row.id);
    }
    const resolve = vi.fn(() => Promise.resolve(true));
    Object.assign(window.nestor.jobFinder, {
      getApplicationDetails: async () =>
        (await readApplicationRecord(apps, row.id))!.details,
      resolveUncertainSend: resolve,
    });
    renderScreen(`/job-finder/applications?jobId=${row.jobId}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(/3 unconfirmed sends for this application/);
    expect(detail.querySelectorAll("[data-submission-receipt]")).toHaveLength(
      4,
    );
    expect(within(detail).getAllByText(/Operator undid decision/)).toHaveLength(
      3,
    );
    expect(within(detail).getByText("Separate attempt failed")).toBeTruthy();
    expect(within(detail).getByText(/Posting closed/)).toBeTruthy();
    expect(
      within(detail).queryByRole("button", {
        name: /^(Send|Apply again|Apply by hand)$/,
      }),
    ).toBeNull();
    fireEvent.click(
      within(detail).getByRole("button", { name: "It didn’t go through" }),
    );
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith({ id: row.id, sent: false }),
    );
    expect(window.nestor.jobFinder.sendApplication).not.toHaveBeenCalled();
  });

  it.each(["failed", "stopped"])(
    "checks an unsettled attempt on a %s row before suggesting a retry",
    async (state) => {
      applyWrites(ids[1]!, `state = '${state}'`);
      receipt = {
        outcome: "outcome_uncertain",
        attemptedAt: new Date().toISOString(),
        verifiedAt: null,
        evidence: [],
      } as unknown as ApplicationDetails["receipt"];
      const check = vi.fn(() =>
        Promise.resolve({
          checked: true,
          outcome: "outcome_uncertain",
        }),
      );
      Object.assign(window.nestor.jobFinder, { checkUncertainSend: check });
      renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
      const detail = await screen.findByRole("region", {
        name: "Application to Northfield 2",
      });
      const verify = await within(detail).findByRole("button", {
        name: "Check with AI",
      });
      expect(
        detail.querySelector("[data-action-needed]")?.textContent,
      ).toContain("without resending");
      expect(
        within(detail).queryByRole("button", {
          name: /^(Send|Apply again|Apply by hand)$/,
        }),
      ).toBeNull();
      expect(
        within(detail).getByRole("button", { name: "Check site" }),
      ).toBeTruthy();
      fireEvent.click(verify);
      await screen.findByText("Still uncertain after checking.");
      expect(check).toHaveBeenCalledOnce();
      expect(window.nestor.jobFinder.sendApplication).not.toHaveBeenCalled();
      expect(
        window.nestor.jobFinder.reportApplicationSend,
      ).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    "attributes a person's report and warns only for an uncertain record of that press (same press %s)",
    async (samePress) => {
      const jobId = ids[0]!;
      recordConfirmedReceipt(jobId);
      applyWrites(jobId, "state = 'stopped', submitted_at = NULL");
      const reported = SubmissionOutcomeRecordSchema.parse({
        ...receipt!,
        id: "reported",
        outcome: "not_submitted",
        evidence: [
          {
            ...receipt!.evidence[0]!,
            kind: "operator_confirmation",
            summary: "You reported that this application was not sent.",
          },
        ],
        retry: { eligible: false, blockReason: "policy_decision" },
      });
      const uncertain = SubmissionOutcomeRecordSchema.parse({
        ...reported,
        id: "uncertain",
        idempotencyKey: samePress ? reported.idempotencyKey : "different",
        outcome: "outcome_uncertain",
        evidence: [],
        verifiedAt: null,
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      });
      receipt = reported;
      const original = window.nestor.jobFinder.getApplicationDetails;
      window.nestor.jobFinder.getApplicationDetails = async (input) => {
        const details = await original(input);
        return details ? { ...details, sendHistory: [uncertain, reported] } : details;
      };
      renderScreen(`/job-finder/applications?jobId=${jobId}`);
      await screen.findByText("You marked this application as not sent.");
      expect(
        Boolean(screen.queryByText(/The employer may still have received it/)),
      ).toBe(samePress);
      expect(screen.getByRole("button", { name: "Apply again" })).toBeTruthy();
    },
  );

  it("a failed recorded press offers Apply again as a new run", async () => {
    applyWrites(ids[1]!, "state = 'failed'");
    receipt = {
      outcome: "not_submitted",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
    } as unknown as ApplicationDetails["receipt"];
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    expect(await within(detail).findByText("Not sent")).toBeTruthy();
    expect(
      within(detail).getByRole("button", { name: "Apply again" }),
    ).toBeTruthy();
    expect(
      within(detail).queryByRole("button", { name: "Open application" }),
    ).toBeNull();
  });
});

describe("a stopped or unconfirmed application is never a dead end", () => {
  it("one click applies again to a run stopped before sending", async () => {
    applyWrites(ids[1]!, "state = 'stopped'");
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    fireEvent.click(
      await within(detail).findByRole("button", { name: "Apply again" }),
    );
    await screen.findByText("New attempt queued");
    const applications = createApplicationStore(store);
    expect(
      applications.getApplication(applications.forJobs([ids[1]!])[0]!.id)
        ?.state,
    ).toBe("queued");
  });

  it("after the person says it was not sent, Apply again is there", async () => {
    applyWrites(
      ids[1]!,
      "state = 'stopped', error = 'You checked the site: this application was not sent.'",
    );
    receipt = {
      outcome: "not_submitted",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
    } as unknown as ApplicationDetails["receipt"];
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    expect(
      await within(detail).findByRole("button", { name: "Apply again" }),
    ).toBeTruthy();
  });

  it("a step handed to the person after a send the site did not take still offers Apply again", async () => {
    applyWrites(ids[1]!, "state = 'needs_you'");
    receipt = {
      outcome: "not_submitted",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
    } as unknown as ApplicationDetails["receipt"];
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    expect(
      await within(detail).findByRole("button", { name: "Apply again" }),
    ).toBeTruthy();
  });

  it("the person says what the site shows after a send the app could not confirm", async () => {
    applyWrites(ids[1]!, "state = 'uncertain'");
    const reportApplicationSend = vi.fn(() => Promise.resolve(true));
    const openApplication = vi.fn(() =>
      Promise.resolve({ opened: true, retained: true }),
    );
    Object.assign(window.nestor.jobFinder, {
      reportApplicationSend,
      openApplication,
    });
    receipt = {
      outcome: "outcome_uncertain",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
      browserAction: { reason: "confirmation_timeout", requestsAfterClick: [] },
    } as unknown as ApplicationDetails["receipt"];
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText("Not sure it went through");
    expect(detail.querySelector("[data-action-needed]")?.textContent).toContain(
      "Only mark an outcome you can verify.",
    );
    expect(detail.textContent).not.toMatch(
      /pressed send|a send request was observed/i,
    );
    expect(
      within(detail).queryByRole("button", { name: "the form" }),
    ).toBeNull();
    fireEvent.click(within(detail).getByRole("button", { name: "Check site" }));
    await screen.findByText("Opened the application page");
    expect(openApplication).toHaveBeenCalledOnce();
    expect(
      within(detail).queryByRole("button", { name: "Apply again" }),
    ).toBeNull();
    fireEvent.click(
      await within(detail).findByRole("button", { name: "It went through" }),
    );
    await screen.findByText("Moved to Applied");
    const applications = createApplicationStore(store);
    expect(reportApplicationSend).toHaveBeenCalledExactlyOnceWith({
      id: applications.forJobs([ids[1]!])[0]!.id,
      sent: true,
    });
  });
});

describe("one main action per screen", () => {
  it("the page's Follow up is secondary while an application is open, whose own action leads", async () => {
    // A reminder that is already due on the submitted application.
    store
      .sql(
        "INSERT INTO tracker_events (job_id, kind, at, title, due_at) VALUES (?, 'reminder', ?, 'Synthetic follow-up', ?)",
      )
      .run(ids[0]!, Date.now() - 60_000, Date.now() - 60_000);
    applyWrites(ids[1]!, "state = 'failed'");
    const list = renderScreen();
    const followUp = await screen.findByRole("button", {
      name: "Follow up on 1 application",
    });
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    const own = await within(detail).findByRole("button", {
      name: "Apply again",
    });
    expect(own.getAttribute("data-variant")).toBe("primary");
    await waitFor(() =>
      expect(followUp.getAttribute("data-variant")).toBe("outline"),
    );
  });
});

describe("an empty Applications list", () => {
  it("leads to the next real step: the approved resumes, where Apply starts one", async () => {
    store.sql("DELETE FROM tracker_events").run();
    store.sql("DELETE FROM tracker").run();
    store.sql("DELETE FROM applications").run();
    // Two approved resumes wait for Apply.
    Object.assign(window.nestor.jobs, {
      run: (name: string) =>
        Promise.resolve(
          name === "stage_counts"
            ? { found: 4, hidden: 0, shortlisted: 0, resume: 2, applied: 0 }
            : null,
        ),
    });
    function Where() {
      const location = useLocation();
      return <p>{`At ${location.pathname}${location.search}`}</p>;
    }
    render(
      <MemoryRouter initialEntries={["/job-finder/applications"]}>
        <ToastProvider>
          <Routes>
            <Route
              element={<ApplicationsScreen />}
              path="/job-finder/applications"
            />
            <Route element={<Where />} path="/job-finder/review-queue" />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "See 2 approved jobs" }),
    );
    await screen.findByText("At /job-finder/review-queue?tab=approved");
  });

  it.each(["list", "board"])(
    "makes approval optional in the empty %s",
    async (layout) => {
      store.sql("DELETE FROM tracker_events").run();
      store.sql("DELETE FROM tracker").run();
      store.sql("DELETE FROM applications").run();
      Object.assign(window.nestor.jobs, {
        run: () =>
          Promise.resolve({
            found: 1,
            hidden: 0,
            shortlisted: 2,
            resume: 0,
            applied: 0,
          }),
      });
      if (layout === "board") await renderBoard();
      else renderScreen();
      await screen.findByRole("button", { name: "See 2 shortlisted jobs" });
      expect(screen.getByText(/Resume approval is optional/)).toBeTruthy();
      expect(screen.queryByText(/Apply sends/)).toBeNull();
    },
  );

  it("with nothing found yet, leads to a first search, not an empty tab", async () => {
    store.sql("DELETE FROM tracker_events").run();
    store.sql("DELETE FROM tracker").run();
    store.sql("DELETE FROM applications").run();
    Object.assign(window.nestor.jobs, {
      run: () =>
        Promise.resolve({
          found: 0,
          hidden: 0,
          shortlisted: 0,
          resume: 0,
          applied: 0,
        }),
    });
    render(
      <MemoryRouter initialEntries={["/job-finder/applications"]}>
        <ToastProvider>
          <ApplicationsScreen />
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("button", { name: "Find jobs" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Go to approved resumes" }),
    ).toBeNull();
  });
});

describe("saved application views", () => {
  it("opens a single saved view directly instead of a one-option dropdown", async () => {
    renderScreen();
    const filter = screen.getByRole<HTMLInputElement>("searchbox", {
      name: "Find an application",
    });
    fireEvent.change(filter, { target: { value: "Northfield 1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save view" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name this view" }), {
      target: { value: "My first view" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved the view My first view");
    const open = await screen.findByRole("button", {
      name: "Open view My first view",
    });
    expect(screen.queryByRole("combobox", { name: "Saved views" })).toBeNull();
    fireEvent.change(filter, { target: { value: "" } });
    fireEvent.click(open);
    expect(filter.value).toBe("Northfield 1");
  });

  it("can visibly cancel naming a saved view without saving it", async () => {
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Save view" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name this view" }), {
      target: { value: "A cancelled view" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("textbox", { name: "Name this view" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Save view" })).toBeTruthy();
    expect(await window.nestor.tracker.run("list_views", {})).toEqual({
      views: [],
    });
  });
});

describe("an application waiting on the person", () => {
  it("offers review recovery after a failed start without retrying an autonomous send", async () => {
    applyWrites(ids[1]!, "state = 'failed', attempt = 3");
    const finder = window.nestor.jobFinder;
    const read = finder.getApplicationDetails;
    const refill = vi.fn().mockResolvedValue(true);
    Object.assign(finder, {
      refillApplication: refill,
      getApplicationDetails: async (input: { id: number }) => ({
        ...(await read(input)), failedQuestionReview: true,
      }),
    });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^Northfield 2,/ }));
    fireEvent.click(await screen.findByText("Restore the previous draft"));
    fireEvent.click(await screen.findByRole("button", { name: "Refill for review" }));
    expect(refill).toHaveBeenCalledExactlyOnceWith({
      id: createApplicationStore(store).forJobs([ids[1]!])[0]!.id, attempt: 3,
    });
    expect(finder.sendApplication).not.toHaveBeenCalled();
  });

  it("offers an explicit refill for review on a lost draft without pressing Open or Send", async () => {
    applyWrites(ids[1]!, "state = 'needs_you', attempt = 2");
    const refill = vi.fn().mockResolvedValue(true);
    Object.assign(window.nestor.jobFinder, { refillApplication: refill });
    Object.assign(window.nestor, { needsYou: { run: (name: string) =>
      Promise.resolve(name === "application_needs" ? [{ id: 42, kind: "question" }] : []),
    } });
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /^Northfield 2,/ }));
    fireEvent.click(await screen.findByText("Did the form open blank?"));
    const button = await screen.findByRole("button", { name: "Refill for review" });
    expect(refill).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(await screen.findByText("Refilling for review")).toBeTruthy();
    expect(refill).toHaveBeenCalledExactlyOnceWith({
      id: createApplicationStore(store).forJobs([ids[1]!])[0]!.id, attempt: 2,
    });
    expect(window.nestor.jobFinder.openApplication).not.toHaveBeenCalled();
    expect(window.nestor.jobFinder.sendApplication).not.toHaveBeenCalled();
  });

  it("leads with Answer in Needs you, opening Needs you on its question", async () => {
    applyWrites(ids[1]!, "state = 'needs_you'");
    const run = vi.fn((name: string) =>
      Promise.resolve(
        name === "application_needs" ? [{ id: 42, kind: "question" }] : [],
      ),
    );
    Object.assign(window.nestor, { needsYou: { run } });
    let path = "";
    function Where() {
      const location = useLocation();
      path = `${location.pathname}${location.search}`;
      return null;
    }
    render(
      <MemoryRouter initialEntries={["/job-finder/applications"]}>
        <ToastProvider>
          <Routes>
            <Route
              element={<ApplicationsScreen />}
              path="/job-finder/applications"
            />
            <Route element={null} path="/job-finder/actions" />
          </Routes>
          <Where />
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^Northfield 2,/ }),
    );
    const answer = await screen.findByRole("button", {
      name: "Answer in Needs you",
    });
    // The filled action; opening the site is the secondary one beside it.
    expect(answer.getAttribute("data-variant")).toBe("primary");
    expect(
      screen
        .getByRole("button", { name: "Open application" })
        .getAttribute("data-variant"),
    ).toBe("outline");
    // Stop rides quietly on Apply's status line, not in the action row, so
    // the two forward actions keep one row.
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop.getAttribute("data-variant")).toBe("ghost");
    expect(stop.parentElement?.contains(answer)).toBe(false);
    expect(answer.parentElement?.children).toHaveLength(2);
    fireEvent.click(answer);
    await waitFor(() => expect(path).toContain("/job-finder/actions?"));
    const params = new URLSearchParams(path.split("?")[1]);
    expect(params.get("view")).toBe("list");
    expect(JSON.parse(params.get("needs")!) as unknown).toMatchObject({
      focusId: 42,
    });
    expect(params.get("stepId")).toBe("42");
    expect(run).toHaveBeenCalledWith("application_needs", {
      id: Number(params.get("applicationId")),
    });
  });
});

describe("the ACTION NEEDED line on an application", () => {
  /** The detail's lead line, once Apply's record has loaded into it. */
  async function leadLine(detail: HTMLElement) {
    return waitFor(() => {
      const line = detail.querySelector("[data-action-needed]");
      if (!line?.textContent?.includes("Sent:")) throw new Error("No line");
      return line.textContent;
    });
  }

  it("names the site and the recorded step of a site sign-in, what was filled and that no send is recorded", async () => {
    applyWrites(ids[1]!, "state = 'needs_you'");
    const run = vi.fn((name: string) =>
      Promise.resolve(
        name === "application_needs"
          ? [
              {
                id: 43,
                kind: "sign_in",
                key: "access:https://accounts.google.com",
                scope: {
                  country: "",
                  siteOrigin: "https://accounts.google.com",
                },
                prompt: "Google needs you to finish this step.",
                input: "text",
                options: [],
                openedAt: new Date().toISOString(),
              },
            ]
          : [],
      ),
    );
    Object.assign(window.nestor, { needsYou: { run } });
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    expect(await leadLine(detail)).toMatch(
      /^ACTION NEEDED — accounts\.google\.com: Google needs you to finish this step\. Then press “Check again” in Needs you\. Done so far: filled \d+ fields? \(.+\)\. Sent: no application send recorded\. Whether the site saved answers on its own is not verified\.$/u,
    );
    // The line leads; the actions and the record stay as they were.
    expect(
      within(detail).getByRole("button", { name: "Finish in Needs you" }),
    ).toBeTruthy();
    expect(within(detail).getByText("What Apply filled in")).toBeTruthy();
  });

  it("keeps an unconfirmed send unknown and leads with settling it on the site", async () => {
    applyWrites(ids[1]!, "state = 'uncertain'");
    receipt = {
      outcome: "outcome_uncertain",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
      browserAction: { reason: "confirmation_timeout", requestsAfterClick: [] },
    } as unknown as ApplicationDetails["receipt"];
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 2,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    const line = await leadLine(detail);
    expect(line).toMatch(
      /^ACTION NEEDED — Northfield 2: Check the employer’s site and your email\. /u,
    );
    expect(line).toMatch(
      /Sent: unknown\. There’s no confirmation from the employer\./u,
    );
    expect(line).not.toMatch(/Sent: (?:yes|no)|nothing was sent/iu);
    expect(
      within(detail).getByRole("button", { name: "It went through" }),
    ).toBeTruthy();
    expect(
      within(detail).getByRole("button", { name: "It didn’t go through" }),
    ).toBeTruthy();
  });

  it("never shows Ready to send or a live Send button on a deliberately declined blank application", async () => {
    const jobId = ids[1]!;
    const declineNote =
      "The model finished without sending: Jane requires Canadian residence.";
    emptyAnswers = true;
    applyWrites(jobId, `state = 'ready', error = '${declineNote}'`);
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(declineNote);
    const list = screen.getByRole("list", { name: "Applications" });
    const row = within(list).getByRole("button", { name: /^Northfield 2,/ });
    expect(row.textContent).toContain("Stopped");
    expect(row.textContent).not.toContain("Ready to send");
    expect(row.textContent).not.toContain("Applying since");
    expect(
      within(detail).queryByRole("button", { name: /^Send$/i }),
    ).toBeNull();
    expect(
      within(detail).queryByText("Filled in and waiting for you to send it."),
    ).toBeNull();
    expect(within(detail).queryByText("Ready to send")).toBeNull();
    expect(within(detail).queryByText("What Apply filled in")).toBeNull();
    expect(
      within(detail).getByRole("button", { name: "Apply again" }),
    ).toBeTruthy();
  });

  it("wraps long locations and workError text in ApplicationDetail without horizontal clipping", async () => {
    const jobId = ids[1]!;
    const longLocation =
      "San Francisco, CA / New York, NY / Austin, TX / Remote across North America and Europe";
    const longError =
      "Did not apply: employer requires on-site attendance in San Francisco three days a week, which conflicts with your remote-only location preference.";
    store
      .sql("UPDATE jobs SET location = ? WHERE id = ?")
      .run(longLocation, jobId);
    applyWrites(jobId, `state = 'stopped', error = '${longError}'`);
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    const header = detail.querySelector("header");
    expect(header?.className).toContain("grid-cols-[minmax(0,1fr)]");
    expect(header?.className).toContain("min-w-0");
    // The header's line; the posting's own Location row wraps the same way.
    const locationNode = within(header!).getByText(longLocation);
    expect(locationNode.className).not.toContain("whitespace-nowrap");
    expect(locationNode.className).toContain("whitespace-normal");
    expect(locationNode.className).toContain("break-words");
    const errorNode = within(detail).getByText(longError);
    expect(errorNode.className).toContain("min-w-0");
    expect(errorNode.className).toContain("break-words");
  });

  it.each([false, true])(
    "only describes a submission request identified by the browser (finalSubmit %s)",
    async (finalSubmit) => {
      applyWrites(ids[1]!, "state = 'uncertain'");
      receipt = {
        outcome: "outcome_uncertain",
        attemptedAt: new Date().toISOString(),
        verifiedAt: null,
        evidence: [],
        browserAction: {
          reason: "confirmation_timeout",
          requestsAfterClick: [
            {
              method: "POST",
              host: "jobs.ashbyhq.com",
              path: "/api/non-user-graphql",
              status: 200,
              failure: null,
              finalSubmit,
            },
          ],
        },
      } as unknown as ApplicationDetails["receipt"];
      renderScreen(`/job-finder/applications?jobId=${ids[1]!}`);
      const detail = await screen.findByRole("region", {
        name: "Application to Northfield 2",
      });
      await within(detail).findByText("Not sure it went through");
      expect(
        detail.textContent?.includes(
          "The browser recorded a submission request.",
        ),
      ).toBe(finalSubmit);
      expect(detail.textContent).not.toMatch(
        /No application request|A send request was observed|Sent: yes/iu,
      );
    },
  );

  it("ignores telemetry-only 2xx POSTs when checking uncertain send requestsAfterClick", async () => {
    applyWrites(ids[1]!, "state = 'uncertain'");
    receipt = {
      outcome: "outcome_uncertain",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
      browserAction: {
        reason: "confirmation_timeout",
        requestsAfterClick: [
          {
            method: "POST",
            host: "api.segment.io",
            path: "/v1/t",
            status: 200,
            failure: null,
            finalSubmit: false,
          },
        ],
      },
    } as unknown as ApplicationDetails["receipt"];
    renderScreen(`/job-finder/applications?jobId=${ids[1]!}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText("Not sure it went through");
    expect(detail.textContent).not.toMatch(
      /submission request|send request|pressed send/i,
    );
  });

  it.each([
    ["submitted", "Application sent."],
    ["needs_you", "Action needed to finish sending."],
    ["failed", "Apply couldn’t finish. Check the application details."],
    ["uncertain", "Send unconfirmed. Check the employer’s site or your email."],
    ["stopped", "Apply stopped. Check the application details."],
  ] as const)(
    "shows state-aware post-Send toast for %s and clears it when switching to another application",
    async (nextState, expectedTitle) => {
      applyWrites(ids[0]!, "state='ready', mode='confirm_before_submit'");
      applyWrites(ids[1]!, "state='ready', mode='confirm_before_submit'");
      const send = vi.fn(() => {
        applyWrites(
          ids[1]!,
          nextState === "submitted"
            ? "state='submitted',submitted_at=updated_at"
            : `state='${nextState}'`,
        );
        return Promise.resolve(nextState === "submitted");
      });
      Object.assign(window.nestor.jobFinder, { sendApplication: send });
      const list = renderScreen();
      fireEvent.click(
        await within(list).findByRole("button", { name: /^Northfield 2,/ }),
      );
      const detail = await screen.findByRole("region", {
        name: "Application to Northfield 2",
      });
      fireEvent.click(
        await within(detail).findByRole("button", { name: /^Send$/ }),
      );
      await screen.findByText(expectedTitle);
      expect(
        screen.queryByText("The application has not been confirmed sent"),
      ).toBeNull();

      // Switching to another application immediately dismisses the prior job's send notice.
      fireEvent.click(
        within(list).getByRole("button", { name: /^Northfield 1,/ }),
      );
      await screen.findByRole("region", {
        name: "Application to Northfield 1",
      });
      await waitFor(() => expect(screen.queryByText(expectedTitle)).toBeNull());
    },
  );

  it("offers Check with AI on an uncertain application without re-sending", async () => {
    applyWrites(ids[1]!, "state='uncertain'");
    const appId = createApplicationStore(store).forJobs([ids[1]!])[0]!.id;
    const checkUncertainSend = vi.fn(() =>
      Promise.resolve({
        checked: true,
        state: "submitted" as const,
        outcome: "submitted" as const,
        summary: "Confirmation email found in Gmail.",
      }),
    );
    const sendApplication = vi.fn();
    Object.assign(window.nestor.jobFinder, {
      checkUncertainSend,
      sendApplication,
    });
    renderScreen(`/job-finder/applications?jobId=${ids[1]!}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    fireEvent.click(
      await within(detail).findByRole("button", { name: "Check with AI" }),
    );
    await waitFor(() =>
      expect(checkUncertainSend).toHaveBeenCalledWith({ id: appId }),
    );
    await screen.findByText("Confirmed sent — moved to Applied.");
    expect(sendApplication).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "keeps handoff profile details separate from the form and receipt (sent: %s)",
    async (sent) => {
      const jobId = ids[sent ? 0 : 1]!;
      if (!sent) applyWrites(jobId, "state = 'needs_you'");
      const original = window.nestor.jobFinder.getApplicationDetails;
      window.nestor.jobFinder.getApplicationDetails = async (input) => {
        const base = await original(input);
        if (!base?.reviewCard) return base;
        return {
          ...base,
          reviewCard: {
            ...base.reviewCard,
            answers: [
              {
                fieldKey: "profile.fullName",
                sourceId: "profile.fullName",
                question: "Full name",
                answer: "Sam Sample",
                source: "your profile",
                written: false,
                groundedIn: [],
              },
              {
                fieldKey: "profile.email",
                sourceId: "profile.email",
                question: "Email",
                answer: "sample@example.test",
                source: "your profile",
                written: false,
                groundedIn: [],
              },
              ...(sent ? base.reviewCard.answers : []),
            ],
          },
        };
      };
      renderScreen(`/job-finder/applications?jobId=${jobId}`);
      if (sent) {
        await screen.findByRole("region", { name: "Recorded answers" });
        expect(screen.queryByText("sample@example.test")).toBeNull();
        const jumps = screen.getByRole("navigation", { name: "Sections" });
        expect(within(jumps).getByText("Answers").textContent).toBe("Answers4");
        fireEvent.click(
          screen.getByRole("button", { name: "Copy all answers" }),
        );
        await screen.findByRole("button", { name: "Copied answers" });
        expect(writeClipboardText.mock.calls[0]?.[0]).not.toContain(
          "sample@example.test",
        );
      } else {
        await screen.findByText("Profile details to copy");
        expect(document.querySelectorAll("[data-profile-detail]")).toHaveLength(
          2,
        );
        expect(document.querySelectorAll("[data-answer]")).toHaveLength(0);
        expect(
          screen.getByText("Selected resume · Resume - Northfield.pdf"),
        ).toBeTruthy();
        expect(document.querySelector("[data-submission-receipt]")).toBeNull();
        expect(document.querySelector("[data-attachment-status]")).toBeNull();
        expect(screen.queryByText("What Apply filled in")).toBeNull();
        expect(screen.queryByText(/^Fields recorded for /u)).toBeNull();
        fireEvent.click(
          screen.getByRole("button", { name: "Copy answer to “Email”" }),
        );
        await screen.findByRole("button", { name: "Copied answer to “Email”" });
        expect(writeClipboardText).toHaveBeenCalledWith("sample@example.test");
      }
    },
  );

  it("filters stored search-box noise and raw internal provenance keys in SentReview display and Copy all", async () => {
    const jobId = ids[0]!;
    const originalGetDetails = window.nestor.jobFinder.getApplicationDetails;
    window.nestor.jobFinder.getApplicationDetails = vi.fn(
      async (input: { id: number }) => {
        const base = await originalGetDetails(input);
        if (!base || !base.reviewCard) return base;
        return {
          ...base,
          reviewCard: {
            ...base.reviewCard,
            pageUrl: "https://employer.example.test/job/95448019",
            answers: [
              {
                fieldKey:
                  "https://employer.example.test/jobs||field:text:0|Join us — search — Open roles",
                control: "text" as const,
                sourceId: "observed.c1",
                question: "Join us — search — Open roles",
                answer: "Kotlin",
                source: "shown on the form",
                written: false,
                groundedIn: [],
              },
              {
                fieldKey:
                  "https://employer.example.test/job/95448019||field:text:0|Expected pay",
                control: "text" as const,
                sourceId: "answerLibrary.form_answer_31",
                question: "Expected pay",
                answer: "76",
                source: 'your saved answer "Pay expectation"',
                written: true,
                groundedIn: ["answerLibrary.form_answer_31"],
              },
            ],
          },
        };
      },
    );

    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    await screen.findByText("Expected pay");
    expect(screen.queryByText("Kotlin")).toBeNull();
    expect(screen.queryByText(/answerLibrary\.form_answer_31/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Copy all answers" }));
    await screen.findByRole("button", { name: "Copied answers" });
    const copied = String(writeClipboardText.mock.calls.at(-1)?.[0] ?? "");
    expect(copied).toContain("Expected pay\n76");
    expect(copied).not.toContain("Kotlin");
  });

  it("splits active Applying from Ready to send, Needs you, and Not sent chips and filters", async () => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(10), job(11), job(12), job(13)],
    });
    approveOriginalResumesForTests(store, added);
    createApplicationStore(store).applyJobs({ selection: { ids: added } });
    // ids[1] is already queued (Applying). Make added[0]=ready, added[1]=needs_you, added[2]=blocked, added[3]=failed.
    applyWrites(added[0]!, "state = 'ready'");
    applyWrites(added[1]!, "state = 'needs_you'");
    applyWrites(added[2]!, "state = 'failed', disposition = 'blocked'");
    applyWrites(added[3]!, "state = 'failed', error = 'Site timed out'");

    renderScreen();
    const group = await screen.findByRole("group", {
      name: "Which applications",
    });

    await waitFor(() => {
      expect(
        within(group).getByRole("button", { name: /^Applying 1$/ }),
      ).toBeTruthy();
      expect(
        within(group).getByRole("button", { name: /^Ready to send 1$/ }),
      ).toBeTruthy();
      expect(
        within(group).getByRole("button", { name: /^Needs you 2$/ }),
      ).toBeTruthy();
      expect(
        within(group).getByRole("button", { name: /^Not sent 1$/ }),
      ).toBeTruthy();
      expect(
        within(group).getByRole("button", { name: /^Awaiting reply 1$/ }),
      ).toBeTruthy();
    });

    // Clicking Needs you shows only the 2 waiting items (never the queued Applying row).
    fireEvent.click(
      within(group).getByRole("button", { name: /^Needs you 2$/ }),
    );
    const list = screen.getByRole("list", { name: "Applications" });
    await waitFor(() => {
      expect(within(list).getByText("Northfield 11")).toBeTruthy();
      expect(within(list).getByText("Northfield 12")).toBeTruthy();
      expect(within(list).queryByText("Northfield 2")).toBeNull();
    });
  });

  it("supports single and bulk Archive and Restore on Not sent while preserving receipts and hiding Move to", async () => {
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(20), job(21)],
    });
    approveOriginalResumesForTests(store, added);
    createApplicationStore(store).applyJobs({ selection: { ids: added } });
    applyWrites(added[0]!, "state = 'failed', error = 'Form closed'");
    applyWrites(added[1]!, "state = 'stopped', posting_closed = 1");

    renderScreen();
    const group = await screen.findByRole("group", {
      name: "Which applications",
    });
    const failedChip = await within(group).findByRole("button", {
      name: /^Not sent 2$/,
    });
    fireEvent.click(failedChip);

    const list = screen.getByRole("list", { name: "Applications" });
    await within(list).findByText("Northfield 20");

    // Enter Select mode on Not sent: Archive is offered, Move to… is NOT shown.
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Select all 2/i }));
    const bulkBar = document.querySelector(
      "[data-selection-bar]",
    ) as HTMLElement;
    const bulkArchive = await within(bulkBar).findByRole("button", {
      name: "Archive",
    });
    expect(
      within(bulkBar).queryByRole("combobox", { name: /Move .* to/i }),
    ).toBeNull();

    fireEvent.click(bulkArchive);
    await screen.findByText(/Archived 2 applications/i);

    // Archived filter chip appears with count 2; opening it shows both rows with receipts intact + Restore.
    const archivedChip = await screen.findByRole("button", {
      name: /^Archived 2$/,
    });
    fireEvent.click(archivedChip);
    await within(list).findByText("Northfield 20");
    await within(list).findByText("Northfield 21");

    // Open detail of archived row: banner notes receipts preserved and Restore brings it back.
    fireEvent.click(within(list).getByText("Northfield 20"));
    await screen.findByText(/Receipts, answers, and timeline are preserved/i);
    const restoreBtn = screen.getByRole("button", { name: "Restore" });
    fireEvent.click(restoreBtn);
    await screen.findByText(/Restored application/i);

    // Still 1 archived, and Northfield 20 is back in Not sent.
    await screen.findByRole("button", { name: /^Archived 1$/ });
    expect(
      createApplicationStore(store).forJobs([added[0]!, added[1]!]),
    ).toHaveLength(2);
  });

  it("offers one-click Mark no reply on stale Quiet 14+ days rows inline, in bulk Select, and in detail header", async () => {
    const tracker = createTrackerStore(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(30), job(31)],
    });
    approveOriginalResumesForTests(store, added);
    createApplicationStore(store).applyJobs({ selection: { ids: added } });
    const twentyDaysAgo = Date.now() - 20 * 86_400_000;
    for (const id of added) {
      store
        .sql(
          "UPDATE applications SET state = 'submitted', submitted_at = ?, updated_at = ? WHERE job_id = ?",
        )
        .run(twentyDaysAgo, twentyDaysAgo, id);
      store
        .sql(
          "UPDATE tracker SET status = 'applied', status_at = ? WHERE job_id = ?",
        )
        .run(twentyDaysAgo, id);
    }

    renderScreen();
    fireEvent.click(
      await screen.findByRole("button", { name: "Quiet 14+ days" }),
    );

    const list = screen.getByRole("list", { name: "Applications" });
    await within(list).findByText("Northfield 30");
    await within(list).findByText("Northfield 31");

    // The narrow row says so in sight, not only in its accessible name.
    const quietRow = within(list).getByRole("button", { name: /^Northfield 30,/ });
    expect(
      quietRow.querySelector("[data-narrow-next]")?.textContent,
    ).toBe("No news for 20 days");

    // One-click inline Mark no reply on Northfield 30 moves it directly without touching any <select>.
    const inlineBtn = await within(list).findByRole("button", {
      name: "Mark Product Designer 30 at Northfield 30 as no reply",
    });
    fireEvent.click(inlineBtn);
    await screen.findByText(/Moved to No reply/i);
    expect(tracker.getRow(added[0]!)?.status).toBe("no_reply");

    // Select remaining quiet row -> bulk Mark no reply button is available right in the bulk bar,
    // AND detail header also exposes one-click Mark no reply.
    expect(
      screen
        .getByRole("region", { name: /Application to Northfield 31/i })
        .querySelector("[data-mark-no-reply]"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Select all 1/i }));
    const bulkBar = document.querySelector(
      "[data-selection-bar]",
    ) as HTMLElement;
    const bulkNoReply = await within(bulkBar).findByRole("button", {
      name: "Mark no reply",
    });
    fireEvent.click(bulkNoReply);
    await waitFor(() =>
      expect(tracker.getRow(added[1]!)?.status).toBe("no_reply"),
    );
  });

  it("shows every hiring stage as its own chip, keeps Save view unclipped, opens Columns in a portalled Popover before Sort, and renders aligned column headers", async () => {
    renderScreen();
    const filterBar = (
      await screen.findByRole("button", { name: "Save view" })
    ).closest("[data-application-filters]") as HTMLElement;
    expect(filterBar.className).toContain("flex-wrap");
    expect(filterBar.className).not.toContain("overflow-x-auto");

    // The hiring stages sit inline beside the send stages, in pipeline
    // order, even at 0. Nothing folds into a More stages menu.
    const stages = screen.getByRole("group", { name: "Which applications" });
    expect(stages.className).toContain("flex-wrap");
    expect(stages.className).not.toMatch(/(?:^|\s)hidden(?:\s|$)/);
    await waitFor(() =>
      expect(
        within(stages)
          .getAllByRole("button")
          .map((button) => button.textContent?.replace(/\d+$/, "").trim()),
      ).toEqual([
        "Applying",
        "Awaiting reply",
        "Heard back",
        "Assessment",
        "Interview",
        "Offer",
        "Closed",
      ]),
    );
    expect(screen.queryByRole("combobox", { name: "More stages" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Stage" })).toBeNull();
    // Interview has one place: its stage chip, not a second Interviews quick filter.
    const quick = screen.getByRole("group", { name: "Quick filters" });
    expect(within(quick).queryByRole("button", { name: /^Interview/ })).toBeNull();

    // Columns appears BEFORE Sort in the toolbar, renders pinned aligned headers, and opens as a portalled dialog.
    const columnsBtn = screen.getByRole("button", { name: "Columns" });
    const sortSelect = screen.getByRole("combobox", { name: "Sort" });
    expect(
      columnsBtn.compareDocumentPosition(sortSelect) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const headers = document.querySelector("[data-list-column-headers]")!;
    expect(headers).toBeTruthy();
    expect(
      headers.nextElementSibling?.hasAttribute("data-list-scroll-frame"),
    ).toBe(true);
    expect(headers.textContent).toContain("Company · Role");
    expect(headers.textContent).toContain("Status · Since");

    fireEvent.click(columnsBtn);
    const popover = await screen.findByRole("dialog", {
      name: "Columns and density",
    });
    expect(popover.getAttribute("data-slot")).toBe("popover");

    // Unchecking Status updates the pinned column header live; Escape closes the popover.
    fireEvent.click(within(popover).getByLabelText("Status"));
    await waitFor(() => {
      expect(headers.textContent).not.toContain("Status · Since");
      expect(headers.textContent).toContain("Since");
    });

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Columns and density" }),
      ).toBeNull(),
    );
  });

  it("filters to a hiring stage straight from its inline chip", async () => {
    const tracker = createTrackerStore(store);
    applyWrites(ids[1]!, "state = 'submitted', submitted_at = updated_at");
    tracker.setStatus([ids[0]!], "assessment");
    renderScreen();
    const stages = await screen.findByRole("group", {
      name: "Which applications",
    });
    const assessment = await within(stages).findByRole("button", {
      name: /^Assessment 1$/,
    });
    fireEvent.click(assessment);
    const list = screen.getByRole("list", { name: "Applications" });
    await waitFor(() => {
      expect(within(list).getByText("Northfield 1")).toBeTruthy();
      expect(within(list).queryByText("Northfield 2")).toBeNull();
    });
    // Interview sorts soonest first, as the old Interviews quick filter did.
    fireEvent.click(within(stages).getByRole("button", { name: /^Interview/ }));
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort" })
          .value,
      ).toBe("next"),
    );
  });

  it("switches from Board to List layout when opening a saved Archived view so archived rows remain visible", async () => {
    const tracker = createTrackerStore(store);
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(40)],
    });
    approveOriginalResumesForTests(store, added);
    createApplicationStore(store).applyJobs({ selection: { ids: added } });
    applyWrites(added[0]!, "state = 'submitted', submitted_at = 1700000000000");
    tracker.setStatus([added[0]!], "no_reply");
    tracker.setArchived([added[0]!], true);
    tracker.saveView("Old archive", { archived: true }, "recent");

    renderScreen();
    // Switch to Board layout first.
    fireEvent.click(await screen.findByRole("button", { name: "Board" }));
    expect(
      await screen.findByRole("region", { name: "Applications by stage" }),
    ).toBeTruthy();

    // Open the saved Archived view -> layout switches to List and displays Northfield 40.
    fireEvent.click(
      await screen.findByRole("button", { name: "Open view Old archive" }),
    );
    const list = await screen.findByRole("list", { name: "Applications" });
    expect(await within(list).findByText("Northfield 40")).toBeTruthy();
  });

  it.each([true, false])(
    "keeps scheduled-message evidence separate from the selected PDF (archive available: %s)",
    async (available) => {
      const jobId = ids[0]!;
      recordConfirmedReceipt(jobId);
      const summary = "The site scheduled the message for Monday.";
      receipt!.evidence[0]!.summary = summary;
      const base = { fileName: "Selected.pdf", level: null, textContent: null };
      sentResume = available
        ? {
            ...base,
            available: true,
            provenance: "archived_no_pdf_upload_recorded",
            matchesPreflightHash: true,
          }
        : { ...base, available: false, provenance: "unavailable" };
      attachmentReceipt = {
        mode: "no_file_input",
        uploadsAttempted: 0,
        fileInputObserved: false,
      };
      const original = window.nestor.jobFinder.getApplicationDetails;
      window.nestor.jobFinder.getApplicationDetails = async (input) => {
        const details = await original(input);
        if (details?.reviewCard)
          details.reviewCard.answers = [details.reviewCard.answers[0]!];
        return details;
      };
      renderScreen(`/job-finder/applications?jobId=${jobId}`);
      const record = await screen.findByRole("region", {
        name: "Submission record",
      });
      expect(
        within(record).getByText(summary).closest('[data-outcome="submitted"]'),
      ).toBeTruthy();
      expect(within(record).getByText("Recorded as sent")).toBeTruthy();
      expect(
        within(record).getByText("I build design systems for clinics."),
      ).toBeTruthy();
      expect(within(record).getByText("Selected.pdf")).toBeTruthy();
      expect(
        within(record).getByText(
          /Nestor saw no file upload field and recorded no PDF upload/,
        ),
      ).toBeTruthy();
      expect(record.textContent).not.toMatch(
        /quick apply|stored profile|matches the form attachment/i,
      );
      expect(record.querySelector("[data-attachment-status]")).toBeNull();
      expect(
        Boolean(within(record).queryByText(/matches the resume selected/)),
      ).toBe(available);
    },
  );

  it.each([
    {
      label: "an older page note with no recorded checker",
      browserAction: undefined,
      basis: "page_note",
      by: /· recorded [A-Z][a-z]{2} \d/u,
      source: "Recorded note:",
      tone: "neutral",
    },
    {
      label: "a model-checked page",
      browserAction: { reason: "model_observed_outcome" },
      basis: "model",
      by: /· recorded by the AI [A-Z][a-z]{2} \d/u,
      source: "AI’s note:",
      tone: "positive",
    },
  ])(
    "says a send was recorded, not that the employer verified it, for $label",
    async ({ browserAction, basis, by, source, tone }) => {
      const jobId = ids[0]!;
      recordConfirmedReceipt(jobId);
      const summary =
        "Your application is scheduled and will be sent in a few minutes.";
      receipt = {
        ...receipt!,
        evidence: [{ ...receipt!.evidence[0]!, summary }],
        ...(browserAction ? { browserAction } : {}),
      };
      renderScreen(`/job-finder/applications?jobId=${jobId}`);
      const record = await screen.findByRole("region", {
        name: "Submission record",
      });
      const shown = record.querySelector("[data-submission-receipt]")!;
      expect(shown.getAttribute("data-receipt-basis")).toBe(basis);
      // With no recorded checker it is not shown as a confirmation.
      expect(shown.getAttribute("data-outcome-tone")).toBe(tone);
      expect(within(record).getByText("Recorded as sent")).toBeTruthy();
      expect(shown.textContent).toMatch(by);
      expect(shown.textContent).not.toMatch(
        /verified|site confirmed|Submitted/u,
      );
      // The note is shown whole, as recorded, under whose note it is.
      const note = within(record).getByText(summary).closest("li")!;
      expect(note.getAttribute("data-evidence-kind")).toBe(
        "employer_site_state",
      );
      // The address is the send destination, never the note's page.
      expect(note.textContent).toBe(
        `${source} ${summary}Recorded address: board.example.test/thanks`,
      );
      expect(shown.textContent).not.toMatch(
        / from board\.example\.test|checked the page/u,
      );
      expect(shown.textContent).not.toMatch(/[“”"]/u);
    },
  );

  it("keeps retained and uploaded files with the same name separate without guessing which field matches the archive", async () => {
    const fileName = "Resume.pdf";
    sentResume = {
      fileName,
      level: null,
      textContent: null,
      available: true,
      provenance: "verified_sent_pdf",
    };
    const uploadedAt = "2026-12-01T20:15:00.000Z";
    attachments = [
      {
        fileName,
        label: "Original",
        field: "Existing CV",
        retained: true,
        savedSha256: "a".repeat(64),
        uploadedAt,
      },
      {
        fileName,
        label: "Tailored",
        field: "New CV",
        savedSha256: "b".repeat(64),
        uploadedAt,
      },
    ];
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const resume = await screen.findByRole("region", {
      name: "Archived resume",
    });
    expect(resume.querySelector("[data-attachment-status]")).toBeNull();
    expect(
      screen
        .getByText("Already on the form · Existing CV")
        .querySelector("time"),
    ).toBeNull();
    expect(
      document.querySelector('[data-attachment-status="uploaded"]')
        ?.textContent,
    ).toMatch(/Uploaded .+ · New CV/);
  });

  it("keeps upload evidence visible when the archived PDF is unavailable", async () => {
    const fileName = "Application.pdf";
    sentResume = {
      fileName,
      level: null,
      textContent: null,
      available: false,
      provenance: "unavailable",
    };
    attachments = [
      {
        fileName,
        field: "Your CV",
        label: "Resume",
        uploadedAt: "2026-12-01T20:15:00.000Z",
      },
    ];
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    await screen.findByText("Archived PDF unavailable");
    expect(
      document.querySelector('[data-attachment-status="uploaded"]')
        ?.textContent,
    ).toMatch(/Uploaded .+ · Your CV/);
    expect(screen.queryByText(/matches the form attachment/)).toBeNull();
  });

  it("shows an unconfirmed upload separately from a confirmed submission", async () => {
    recordConfirmedReceipt(ids[0]!);
    attachmentReceipt = {
      mode: "upload_unconfirmed",
      fileInputObserved: true,
      uploadsAttempted: 2,
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    await screen.findByText("The employer confirmed receipt.");
    expect(
      screen.getByText("2 upload attempts recorded. No upload was confirmed."),
    ).toBeTruthy();
    expect(document.querySelector("[data-attachment-status]")).toBeNull();
  });

  it("shows a stored selection without assuming whether a file was requested", async () => {
    sentResume = {
      fileName: "Resume - Northfield.pdf",
      available: true,
      level: "tailored",
      provenance: "archived_no_pdf_upload_recorded",
      matchesPreflightHash: false,
      textContent: null,
    };
    attachmentReceipt = {
      mode: "stored_profile",
      selectedResumeLabel: "Saved_Profile_CV.pdf",
      fileInputObserved: true,
      uploadsAttempted: 0,
    };
    const list1 = renderScreen();
    fireEvent.click(await within(list1).findByText("Product Designer 1"));
    expect(
      await screen.findByText(
        /Saved resume selected on the site · Saved_Profile_CV\.pdf/i,
      ),
    ).toBeTruthy();

    expect(screen.queryByText(/no file upload was requested/i)).toBeNull();
    const used = screen.getByText("Saved résumé used on the site");
    expect(used.parentElement?.textContent).toContain("Saved_Profile_CV.pdf");
    expect(used.parentElement?.textContent).not.toContain("Resume - Northfield.pdf");
    expect(screen.getByText("Copy prepared by Nestor")).toBeTruthy();
    expect(screen.getByText(/the two files may differ/i)).toBeTruthy();
    expect(screen.queryByText(/no PDF upload recorded/i)).toBeNull();
  });

  it("names the shared site profile résumé when the board form had no upload control", async () => {
    recordConfirmedReceipt(ids[0]!);
    pageUrl = "https://wellfound.com/jobs/123/apply";
    sentResume = {
      fileName: "Resume - Northfield.pdf",
      available: true,
      level: "tailored",
      provenance: "archived_no_pdf_upload_recorded",
      matchesPreflightHash: false,
      textContent: null,
    };
    attachmentReceipt = {
      mode: "stored_profile",
      selectedResumeLabel: "Profile_CV_2026.pdf",
      fileInputObserved: false,
      uploadsAttempted: 0,
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const resume = await screen.findByRole("region", { name: "Archived resume" });
    expect(resume.getAttribute("data-resume-source")).toBe("shared_profile");
    const shared = resume.querySelector("[data-shared-profile-resume]")!;
    expect(shared.textContent).toContain(
      "Sent via your shared wellfound.com profile résumé",
    );
    expect(shared.textContent).toContain(
      "Résumé on your site profile · Profile_CV_2026.pdf",
    );
    expect(shared.textContent).toMatch(/no file upload control of its own/);
    // Nestor's own copy is a reference, never presented as what was sent.
    expect(within(resume).getByText("Copy prepared by Nestor")).toBeTruthy();
    expect(resume.textContent).toMatch(/For reference only, not uploaded/);
    expect(resume.textContent).not.toMatch(
      /no PDF upload recorded|Upload not observed|unavailable/i,
    );
    // The evidence strip names the source plainly too.
    const strip = document.querySelector("[data-send-evidence]")!;
    expect(strip.textContent).toContain("Shared site profile résumé");
    expect(strip.textContent).not.toMatch(/Board profile CV|Upload not observed/);
    // Listing, answers and receipt strength stay alongside it.
    const record = screen.getByRole("region", { name: "Submission record" });
    expect(within(record).getByText("Recorded as sent")).toBeTruthy();
    expect(
      within(record).getByText("I build design systems for clinics."),
    ).toBeTruthy();
  });

  it("shows only the site's résumé when Nestor's copy is not on this computer", async () => {
    recordConfirmedReceipt(ids[0]!);
    pageUrl = "https://www.workatastartup.com/jobs/9";
    sentResume = null;
    attachmentReceipt = {
      mode: "stored_profile",
      fileInputObserved: false,
      uploadsAttempted: 0,
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const resume = await screen.findByRole("region", { name: "Archived resume" });
    expect(resume.textContent).toContain(
      "Sent via your shared workatastartup.com profile résumé",
    );
    expect(resume.textContent).toContain(
      "The résumé saved on your profile on that site.",
    );
    // No missing-file warning: nothing was meant to be uploaded.
    expect(resume.textContent).not.toMatch(/unavailable|no PDF upload/i);
    expect(within(resume).queryByRole("button", { name: "Open PDF" })).toBeNull();
  });

  it("keeps the selected-on-the-site wording when the form also had an upload control", async () => {
    recordConfirmedReceipt(ids[0]!);
    attachmentReceipt = {
      mode: "stored_profile",
      selectedResumeLabel: "Saved_Profile_CV.pdf",
      fileInputObserved: true,
      uploadsAttempted: 0,
    };
    renderScreen(`/job-finder/applications?jobId=${ids[0]}`);
    const resume = await screen.findByRole("region", { name: "Archived resume" });
    expect(resume.getAttribute("data-resume-source")).toBe("site_saved");
    expect(resume.querySelector("[data-shared-profile-resume]")).toBeNull();
    expect(
      document.querySelector("[data-send-evidence]")!.textContent,
    ).toContain("Saved résumé on the site");
  });
});

describe("reopening a recorded confirmation", () => {
  it("groups Send history by send attempt, so revisions of one send read as one record replaced over time", async () => {
    const apps = createApplicationStore(store);
    const row = apps.forJobs([ids[1]!])[0]!;
    const minute = (n: number) =>
      `2026-12-13T22:${String(n).padStart(2, "0")}:00.000Z`;
    const destination = {
      origin: "https://board.example.test",
      safePath: "/form",
    };
    const pressed = {
      reason: "submit_response_missing",
      requestsAfterClick: [
        {
          method: "POST",
          host: "board.example.test",
          path: "/submit",
          status: null,
          failure: "net::ERR_INTERNET_DISCONNECTED",
          finalSubmit: true,
        },
      ],
    };
    const record = (
      id: string,
      call: 1 | 2,
      outcome: "submitted" | "not_submitted" | "outcome_uncertain",
      evidence: { kind: string; at: number; summary: string }[],
      browserAction?: object,
    ) =>
      SubmissionOutcomeRecordSchema.parse({
        id,
        preflightId: `pre_${call}`,
        idempotencyKey: `send_${call}`,
        authorityEnvelopeId: `application_${row.id}`,
        authorityRevision: 1,
        runId: `application_run_${row.id}`,
        jobId: String(row.jobId),
        resultId: `application_${row.id}_attempt_${call}`,
        applicationRecordId: `application_${row.id}`,
        outcome,
        attemptedAt: minute(call === 1 ? 0 : 10),
        verifiedAt:
          outcome === "outcome_uncertain" ? null : minute(evidence[0]!.at),
        evidence: evidence.map((entry, index) => ({
          id: `${id}_ev_${index}`,
          kind: entry.kind,
          observedAt: minute(entry.at),
          destination,
          artifactRefId: null,
          summary: entry.summary,
        })),
        retry: {
          eligible: false,
          blockReason:
            outcome === "submitted"
              ? "submission_confirmed"
              : outcome === "outcome_uncertain"
                ? "outcome_uncertain"
                : "policy_decision",
        },
        ...(browserAction ? { browserAction } : {}),
      });
    const ledger = [
      record("first_pressed", 1, "outcome_uncertain", [], pressed),
      record(
        "first_noted",
        1,
        "outcome_uncertain",
        [
          {
            kind: "employer_site_state",
            at: 1,
            summary: "No replica receipt was visible after the press.",
          },
        ],
        { ...pressed, reason: "model_send_investigation" },
      ),
      record(
        "first_checked",
        1,
        "outcome_uncertain",
        [
          {
            kind: "employer_site_state",
            at: 5,
            summary: "The site does not show a delivery status for this application.",
          },
        ],
        { ...pressed, reason: "model_send_investigation" },
      ),
      record("first_not_sent", 1, "not_submitted", [
        {
          kind: "operator_confirmation",
          at: 8,
          summary: "You reported that this application was not sent.",
        },
      ]),
      record("second_pressed", 2, "outcome_uncertain", [], pressed),
      record(
        "second_sent",
        2,
        "submitted",
        [
          {
            kind: "employer_site_state",
            at: 11,
            summary: "Your confirmation number is plain-recv-1.",
          },
        ],
        { reason: "model_send_confirmation" },
      ),
    ];
    for (const entry of ledger)
      store
        .sql("INSERT INTO send_outcomes(id,job_id,value) VALUES(?,?,?)")
        .run(entry.id, entry.jobId, JSON.stringify(entry));
    for (const [call, outcomeId, outcome] of [
      [1, "first_not_sent", "not_submitted"],
      [2, "second_sent", "submitted"],
    ] as const)
      store
        .sql(
          "INSERT INTO send_keys(id,idempotency_key,preflight_id,value) VALUES(?,?,?,?)",
        )
        .run(
          `key_${call}`,
          `send_${call}`,
          `pre_${call}`,
          JSON.stringify({
            id: `key_${call}`,
            idempotencyKey: `send_${call}`,
            preflightId: `pre_${call}`,
            authorityEnvelopeId: `application_${row.id}`,
            authorityRevision: 1,
            runId: `application_run_${row.id}`,
            jobId: String(row.jobId),
            resultId: `application_${row.id}_attempt_${call}`,
            applicationRecordId: `application_${row.id}`,
            status: "resolved",
            revision: call === 1 ? 4 : 2,
            createdAt: minute(call === 1 ? 0 : 10),
            updatedAt: minute(call === 1 ? 8 : 11),
            armedAt: minute(call === 1 ? 0 : 10),
            outcomeId,
            outcome,
            revokedAt: null,
          }),
        );
    const sent = ledger.at(-1)!;
    applyWrites(
      ids[1]!,
      `attempt = 2, state = 'submitted', submitted_at = ${Date.parse(sent.verifiedAt!)},
       submission_outcome_id = '${sent.id}',
       submission_outcome_json = '${JSON.stringify(sent).replaceAll("'", "''")}'`,
    );
    const { details } = (await readApplicationRecord(apps, row.id))!;
    expect(details.sendHistory?.map(({ id }) => id)).toEqual(
      ledger.map(({ id }) => id),
    );
    expect(details.sendHistoryInEffect?.toSorted()).toEqual([
      "first_not_sent",
      "second_sent",
    ]);
    Object.assign(window.nestor.jobFinder, {
      getApplicationDetails: async ({ id }: { id: number }) =>
        (await readApplicationRecord(apps, id))!.details,
    });

    renderScreen(`/job-finder/applications?jobId=${row.jobId}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    fireEvent.click(
      await within(detail).findByText(
        "Send history (2 send attempts, 6 records)",
      ),
    );
    const history = detail.querySelector("[data-send-history]")!;
    const attempts = [
      ...history.querySelectorAll("[data-send-history-attempt]"),
    ];
    expect(attempts).toHaveLength(2);
    const heading = (attempt: Element) =>
      attempt.querySelector("p")?.textContent ?? "";
    expect(heading(attempts[0]!)).toMatch(
      /^Send attempt 1 of 2 · tried .* · 4 revisions of one record$/u,
    );
    expect(heading(attempts[1]!)).toMatch(
      /^Send attempt 2 of 2 · tried .* · 2 revisions of one record$/u,
    );
    const labels = (attempt: Element) =>
      [...attempt.querySelectorAll("[data-send-history-record]")].map(
        (entry) => entry.textContent,
      );
    expect(labels(attempts[0]!)).toEqual([
      "Replaced",
      "Replaced",
      "Replaced",
      "In effect",
    ]);
    expect(labels(attempts[1]!)).toEqual(["Replaced", "In effect"]);
    // A revision repeats neither the attempt time nor the press diagnostics.
    for (const attempt of attempts) {
      expect(attempt.querySelectorAll("[data-submission-receipt]").length).toBe(
        attempt === attempts[0] ? 4 : 2,
      );
      for (const receipt of attempt.querySelectorAll("[data-submission-receipt]"))
        expect(receipt.textContent).not.toMatch(/Tried /u);
      expect(
        attempt.textContent?.match(/The browser recorded a submission request/gu),
      ).toHaveLength(1);
    }
    // Every stored note stays readable, verbatim.
    for (const note of [
      "No replica receipt was visible after the press.",
      "The site does not show a delivery status for this application.",
      "You reported that this application was not sent.",
      "Your confirmation number is plain-recv-1.",
    ])
      expect(history.textContent).toContain(note);
    // Each revision says its place in the send, in the ledger's order.
    expect(
      [...attempts[0]!.querySelectorAll("[data-send-history-position]")].map(
        (entry) => entry.textContent,
      ),
    ).toEqual([
      "Record 1 of 4",
      "Record 2 of 4",
      "Record 3 of 4",
      "Record 4 of 4",
    ]);
  });

  it("orders one send's records written within the same minute, and never names the send destination as the AI's page", async () => {
    // The shape of a real run: the press, the AI's first look a second
    // later, then its confirmation from the employer's status page, all
    // recorded against the form the application was sent from.
    const jobId = ids[0]!;
    recordConfirmedReceipt(jobId);
    const destination = {
      origin: "http://127.0.0.1:62032",
      safePath: "/form/plain",
    };
    const attemptedAt = "2026-12-13T23:19:34.235Z";
    const base = {
      ...receipt!,
      idempotencyKey: "send_plain",
      attemptedAt,
      verifiedAt: null,
      outcome: "outcome_uncertain" as const,
      retry: { eligible: false, blockReason: "outcome_uncertain" as const },
    };
    const pressed = SubmissionOutcomeRecordSchema.parse({
      ...base,
      id: "plain_pressed",
      evidence: [],
      browserAction: { reason: "action_issued" },
    });
    const looked = SubmissionOutcomeRecordSchema.parse({
      ...base,
      id: "plain_looked",
      evidence: [
        {
          id: "plain_looked_ev",
          kind: "employer_site_state",
          observedAt: "2026-12-13T23:19:35.503Z",
          destination,
          artifactRefId: null,
          summary: "No replica receipt was visible after the press.",
        },
      ],
      browserAction: { reason: "model_observed_outcome" },
    });
    const statusNote =
      "Employer status for Ridge Display shows Application received. Receipt plain-recv-1.";
    const confirmed = SubmissionOutcomeRecordSchema.parse({
      ...base,
      id: "plain_confirmed",
      outcome: "submitted",
      verifiedAt: "2026-12-13T23:19:48.818Z",
      retry: { eligible: false, blockReason: "submission_confirmed" },
      evidence: [
        {
          id: "plain_confirmed_ev",
          kind: "employer_site_state",
          observedAt: "2026-12-13T23:19:48.818Z",
          destination,
          artifactRefId: null,
          summary: statusNote,
        },
      ],
      browserAction: { reason: "model_observed_outcome" },
    });
    receipt = confirmed;
    const original = window.nestor.jobFinder.getApplicationDetails;
    window.nestor.jobFinder.getApplicationDetails = async (input) => {
      const details = await original(input);
      return details
        ? {
            ...details,
            sendHistory: [pressed, looked, confirmed],
            sendHistoryInEffect: [confirmed.id],
          }
        : details;
    };
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const record = await screen.findByRole("region", {
      name: "Submission record",
    });
    const shown = record.querySelector("[data-submission-receipt]")!;
    expect(shown.getAttribute("data-receipt-basis")).toBe("model");
    expect(shown.textContent).toMatch(/· recorded by the AI [A-Z][a-z]{2} \d/u);
    const note = within(shown as HTMLElement)
      .getByText(statusNote)
      .closest("li")!;
    // The AI's own words, with the address it was recorded against named
    // as the send destination, not the page the note came from.
    expect(note.textContent).toBe(
      `AI’s note: ${statusNote}Recorded address: 127.0.0.1:62032/form/plain`,
    );
    expect(record.textContent).not.toMatch(/note from|checked the page|[“”]/u);

    fireEvent.click(
      within(record).getByText("Send history (1 send attempt, 3 records)"),
    );
    const history = record.querySelector("[data-send-history]")!;
    expect(history.querySelector("p")?.textContent).toMatch(
      /^Send attempt · tried [A-Z][a-z]{2} \d+, \d+:19:34\s?[AP]M · 3 revisions of one record$/u,
    );
    const rows = [...history.querySelectorAll("[data-submission-receipt]")];
    expect(
      rows.map(
        (row) => row.querySelector("[data-send-history-position]")?.textContent,
      ),
    ).toEqual(["Record 1 of 3", "Record 2 of 3", "Record 3 of 3"]);
    expect(
      rows.map(
        (row) => row.querySelector("[data-send-history-record]")?.textContent,
      ),
    ).toEqual(["Replaced", "Replaced", "In effect"]);
    // Seconds tell the same-minute revisions apart.
    expect(rows[1]!.textContent).toMatch(
      /recorded by the AI [A-Z][a-z]{2} \d+, \d+:19:35\s?[AP]M/u,
    );
    expect(rows[2]!.textContent).toMatch(
      /recorded by the AI [A-Z][a-z]{2} \d+, \d+:19:48\s?[AP]M/u,
    );
    // Every stored note stays, verbatim.
    expect(history.textContent).toContain(
      "No replica receipt was visible after the press.",
    );
    expect(history.textContent).toContain(statusNote);
  });

  it("reopens a scheduled-delivery confirmation for checking without sending, and shows the original record in the send history", async () => {
    const apps = createApplicationStore(store);
    const guards = createSendGuards(store);
    const row = apps.forJobs([ids[1]!])[0]!;
    const at = "2026-12-05T10:00:00.000Z";
    const original = SubmissionOutcomeRecordSchema.parse({
      id: "scheduled_confirmed",
      preflightId: "pre_scheduled",
      idempotencyKey: "send_scheduled",
      authorityEnvelopeId: `application_${row.id}`,
      authorityRevision: 1,
      runId: `application_run_${row.id}`,
      jobId: String(row.jobId),
      resultId: `application_${row.id}_attempt_1`,
      applicationRecordId: `application_${row.id}`,
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: "ev_scheduled",
          kind: "employer_site_state",
          observedAt: at,
          destination: { origin: "https://board.example.test", safePath: "/jobs/2" },
          artifactRefId: null,
          summary:
            "The job page changed to Application scheduled with an Undo · 5:00 control.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    store
      .sql("INSERT INTO send_outcomes(id,job_id,value) VALUES(?,?,?)")
      .run(original.id, original.jobId, JSON.stringify(original));
    store
      .sql(
        "INSERT INTO send_keys(id,idempotency_key,preflight_id,value) VALUES(?,?,?,?)",
      )
      .run(
        "key_scheduled",
        original.idempotencyKey,
        original.preflightId,
        JSON.stringify({
          id: "key_scheduled",
          idempotencyKey: original.idempotencyKey,
          preflightId: original.preflightId,
          authorityEnvelopeId: original.authorityEnvelopeId,
          authorityRevision: 1,
          runId: original.runId,
          jobId: original.jobId,
          resultId: original.resultId,
          applicationRecordId: original.applicationRecordId,
          status: "resolved",
          revision: 1,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          outcomeId: original.id,
          outcome: "submitted",
          revokedAt: null,
        }),
      );
    applyWrites(
      ids[1]!,
      `attempt = 1, state = 'submitted', submitted_at = ${Date.parse(at)},
       submission_outcome_id = 'scheduled_confirmed',
       submission_outcome_json = '${JSON.stringify(original).replaceAll("'", "''")}'`,
    );
    const reopen = vi.fn((input: { id: number }) =>
      reopenConfirmedSend({ applications: apps, repository: guards, ...input }),
    );
    Object.assign(window.nestor.jobFinder, {
      getApplicationDetails: async ({ id }: { id: number }) =>
        (await readApplicationRecord(apps, id))!.details,
      reopenConfirmedSend: reopen,
      checkUncertainSend: vi.fn(),
      resolveUncertainSend: vi.fn(() => Promise.resolve(true)),
    });
    renderScreen(`/job-finder/applications?jobId=${row.jobId}`);
    let detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(/Application scheduled with an Undo/);
    expect(within(detail).queryByRole("button", { name: "Check with AI" })).toBeNull();
    fireEvent.click(within(detail).getByText("Not sure it went through?"));
    fireEvent.click(
      within(detail).getByRole("button", { name: "Reopen for checking" }),
    );
    await waitFor(() =>
      expect(screen.getAllByText("Reopened for checking").length).toBeGreaterThan(0),
    );
    expect(reopen).toHaveBeenCalledWith({ id: row.id });
    expect(apps.getApplication(row.id)?.state).toBe("uncertain");
    expect(window.nestor.jobFinder.sendApplication).not.toHaveBeenCalled();

    // What the next open (or a restart) reads back from the store.
    cleanup();
    renderScreen(`/job-finder/applications?jobId=${row.jobId}`);
    detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByRole("button", { name: "Check with AI" });
    expect(
      within(detail).getByRole("button", { name: "It went through" }),
    ).toBeTruthy();
    expect(
      detail.querySelector("[data-submission-receipt]")?.textContent,
    ).toContain("Reopened for checking");
    fireEvent.click(within(detail).getByText("Send history (1 send attempt, 2 records)"));
    const history = detail.querySelector("[data-send-history]")!;
    expect(
      [...history.querySelectorAll("[data-send-history-entry]")].map((entry) =>
        entry.getAttribute("data-send-history-entry"),
      ),
    ).toEqual(["submitted", "outcome_uncertain"]);
    expect(
      [...history.querySelectorAll("[data-send-history-record]")].map(
        (entry) => entry.textContent,
      ),
    ).toEqual(["Replaced", "In effect"]);
    // One send, revised: one attempt heading, not two sends.
    expect(history.querySelectorAll("[data-send-history-attempt]")).toHaveLength(
      1,
    );
    expect(history.textContent).toMatch(/^Send attempt · tried .* · 2 revisions of one record/u);
    expect(history.textContent).toContain(
      "The job page changed to Application scheduled",
    );
    expect(
      detail.querySelector("[data-submission-receipt]")?.textContent,
    ).toMatch(/Tried .* · you reopened it /u);
    expect(window.nestor.jobFinder.sendApplication).not.toHaveBeenCalled();
  });

  it("reopens a legacy row-only manual confirmation with clear toast copy, no raw ISO dates, and preserves distinct attempt/sent/check dates on re-confirmation", async () => {
    const apps = createApplicationStore(store);
    const guards = createSendGuards(store);
    const row = apps.forJobs([ids[1]!])[0]!;
    const dec5Attempt = "2026-12-05T10:00:00.000Z";
    const dec5Confirmed = "2026-12-05T10:01:00.000Z";
    const dec13Reopen = new Date("2026-12-13T17:00:00.000Z");
    const dec13Check = "2026-12-13T17:05:00.000Z";

    // Row-only manual confirmation (zero send_keys, zero send_outcomes — exact Birch Works / rows 15 & 25 shape).
    const legacyOriginal = SubmissionOutcomeRecordSchema.parse({
      id: "legacy_birch_confirmed",
      preflightId: `person_application_${row.id}_attempt_1`,
      idempotencyKey: `person_application_${row.id}_attempt_1`,
      authorityEnvelopeId: `application_${row.id}`,
      authorityRevision: 1,
      runId: `application_run_${row.id}`,
      jobId: String(row.jobId),
      resultId: `application_${row.id}_attempt_1`,
      applicationRecordId: `application_${row.id}`,
      outcome: "submitted",
      attemptedAt: dec5Attempt,
      verifiedAt: dec5Confirmed,
      evidence: [
        {
          id: "ev_legacy_birch",
          kind: "operator_confirmation",
          observedAt: dec5Confirmed,
          destination: {
            origin: "https://board.example.test",
            safePath: "/jobs/2",
          },
          artifactRefId: null,
          summary:
            "The applicant confirmed this application on the employer site.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    applyWrites(
      ids[1]!,
      `attempt = 1, state = 'submitted', submitted_at = ${Date.parse(dec5Confirmed)},
       submission_outcome_id = 'legacy_birch_confirmed',
       submission_outcome_json = '${JSON.stringify(legacyOriginal).replaceAll("'", "''")}'`,
    );

    const reopen = vi.fn((input: { id: number }) =>
      reopenConfirmedSend({
        applications: apps,
        repository: guards,
        now: () => dec13Reopen,
        ...input,
      }),
    );
    const resolve = vi.fn(async ({ id, sent }: { id: number; sent: boolean }) => {
      const current = apps.getSubmissionReceipt(id)!;
      const next = SubmissionOutcomeRecordSchema.parse({
        ...current,
        id: sent ? "legacy_birch_reconfirmed" : "legacy_birch_not_sent",
        outcome: sent ? "submitted" : "not_submitted",
        verifiedAt: dec13Check,
        evidence: [
          {
            id: "ev_birch_check",
            kind: "operator_confirmation",
            observedAt: dec13Check,
            destination: current.evidence[0]!.destination,
            artifactRefId: null,
            summary: sent
              ? "You reported that this application was sent."
              : "You reported that this application was not sent.",
          },
        ],
        retry: {
          eligible: false,
          blockReason: sent ? "submission_confirmed" : "policy_decision",
        },
      });
      const res = await guards.reviseKeylessSubmissionOutcome!({
        previousOutcome: current,
        revisedAt: dec13Check,
        outcome: next,
      });
      return res.status === "recorded";
    });

    Object.assign(window.nestor.jobFinder, {
      getApplicationDetails: async ({ id }: { id: number }) =>
        (await readApplicationRecord(apps, id))!.details,
      reopenConfirmedSend: reopen,
      checkUncertainSend: vi.fn(),
      resolveUncertainSend: resolve,
    });

    renderScreen(`/job-finder/applications?jobId=${row.jobId}`);
    let detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(
      "The applicant confirmed this application on the employer site.",
    );
    fireEvent.click(within(detail).getByText("Not sure it went through?"));
    fireEvent.click(
      within(detail).getByRole("button", { name: "Reopen for checking" }),
    );
    await waitFor(() =>
      expect(screen.getAllByText("Reopened for checking").length).toBeGreaterThan(
        0,
      ),
    );
    // Toast clarifies no NEW send happened and NEVER falsely says "Nothing was sent" or "It had already moved on."
    expect(screen.getByText(/No new application was sent/u)).toBeTruthy();
    expect(screen.queryByText(/Nothing was sent/u)).toBeNull();
    expect(screen.queryByText(/It had already moved on/u)).toBeNull();
    expect(apps.getApplication(row.id)?.state).toBe("uncertain");
    // Top-level reopened view has no raw ISO timestamps and does not clutter with "nothing is recorded on the form yet."
    expect(detail.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u);
    expect(detail.textContent).not.toContain(
      "nothing is recorded on the form yet",
    );
    expect(detail.textContent).toContain(
      "the earlier record is in Send history",
    );

    // History preserves the original manual confirmation verbatim.
    fireEvent.click(within(detail).getByText("Send history (1 send attempt, 2 records)"));
    const history = detail.querySelector("[data-send-history]")!;
    expect(history.textContent).toContain(
      "The applicant confirmed this application on the employer site.",
    );
    // Nestor's wording of an answer or reopen is not the person's words.
    expect(history.textContent).toContain(
      "Nestor’s note: The person reopened this send for checking.",
    );
    expect(detail.textContent).not.toMatch(/Your (?:note|answer):/u);

    // Re-confirm on Dec 13: header keeps Applied Dec 5, receipt shows distinct attempt, sent, and check dates!
    fireEvent.click(
      within(detail).getByRole("button", { name: "It went through" }),
    );
    await waitFor(() =>
      expect(apps.getApplication(row.id)?.state).toBe("submitted"),
    );
    cleanup();
    renderScreen(`/job-finder/applications?jobId=${row.jobId}`);
    detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(/Applied Dec 5/u);
    const receiptText =
      detail.querySelector("[data-submission-receipt]")?.textContent ?? "";
    expect(receiptText).toMatch(
      /Tried Dec 5, .* · first recorded Dec 5, .* · you confirmed Dec 13, /u,
    );
    expect(receiptText).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
    expect(receiptText).toContain(
      "Nestor’s note: You reported that this application was sent.",
    );
    expect(receiptText).not.toMatch(/employer site|email|verified/iu);
    // Zero send_keys or send_markers invented.
    expect(store.sql("SELECT COUNT(*) AS n FROM send_keys").get()).toEqual({
      n: 0,
    });
    expect(store.sql("SELECT COUNT(*) AS n FROM send_markers").get()).toEqual({
      n: 0,
    });
  });

  it("handles a stopped application with an unconfirmed send cleanly without contradictory stopped-before-submitting copy", async () => {
    const jobId = ids[1]!;
    applyWrites(
      jobId,
      `state = 'stopped', error = 'Stopped before submitting (reason not recorded in earlier build).'`,
    );
    receipt = {
      id: "uncertain_stopped_1",
      preflightId: "pf_s1",
      idempotencyKey: "send_s1",
      authorityEnvelopeId: "env_s1",
      authorityRevision: 1,
      runId: "application_run_2",
      jobId: String(jobId),
      resultId: "application_2_attempt_1",
      applicationRecordId: "application_2",
      outcome: "outcome_uncertain",
      attemptedAt: "2026-12-05T10:00:00.000Z",
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    } as unknown as ApplicationDetails["receipt"];
    Object.assign(window.nestor.jobFinder, {
      checkUncertainSend: vi.fn(),
    });
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByRole("button", { name: "Check with AI" });
    expect(detail.textContent).toContain("Apply stopped, with an earlier unconfirmed send");
    expect(detail.textContent).toContain("Checking won’t restart Apply");
    expect(detail.textContent).not.toContain("Stopped before submitting");
  });

  it("distinguishes structured employer refusals from software errors without guessing from plain text", async () => {
    const jobId = ids[1]!;
    const apps = createApplicationStore(store);
    const row = apps.forJobs([jobId])[0]!;
    applyWrites(jobId, `state = 'failed', error = 'HTTP 403 Forbidden'`);

    // 1. Structured employer refusal (HTTP 403 on finalSubmit).
    Object.assign(window.nestor.jobFinder, {
      getApplicationDetails: () =>
        Promise.resolve({
        application: apps.getApplication(row.id)!,
        summary: "Site refused",
        detail: "HTTP 403 Forbidden",
        resumeFileName: null,
        reviewCard: null,
        receipt: {
          id: "refused_1",
          preflightId: "pf_r1",
          idempotencyKey: "send_r1",
          authorityEnvelopeId: "env_r1",
          authorityRevision: 1,
          runId: `application_run_${row.id}`,
          jobId: String(jobId),
          resultId: `application_${row.id}_attempt_1`,
          applicationRecordId: `application_${row.id}`,
          outcome: "not_submitted" as const,
          attemptedAt: "2026-12-05T10:00:00.000Z",
          verifiedAt: "2026-12-05T10:01:00.000Z",
          evidence: [
            {
              id: "ev_r1",
              kind: "employer_site_state" as const,
              observedAt: "2026-12-05T10:01:00.000Z",
              destination: {
                origin: "https://board.example.test",
                safePath: "/apply",
              },
              artifactRefId: null,
              summary: "Server rejected submission with HTTP 403.",
            },
          ],
          retry: { eligible: false, blockReason: "policy_decision" as const },
          browserAction: {
            reason: "model_observed_outcome",
            requestsAfterClick: [
              {
                method: "POST",
                host: "board.example.test",
                path: "/apply",
                status: 403,
                failure: null,
                finalSubmit: true,
              },
            ],
          },
        },
        requestRejected: true as const,
      }),
    });
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    let detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(
      "The employer’s site refused the submission (HTTP 403).",
    );
    expect(detail.querySelector("[data-outcome-kind]")?.getAttribute("data-outcome-kind")).toBe(
      "employer_refusal",
    );
    expect(within(detail).getByText("Site refused")).toBeTruthy();

    // 2. Structured software error (runtime_exception).
    cleanup();
    Object.assign(window.nestor.jobFinder, {
      getApplicationDetails: () =>
        Promise.resolve({
        application: apps.getApplication(row.id)!,
        summary: "Crash",
        detail: "Unexpected exception",
        resumeFileName: null,
        reviewCard: null,
        receipt: {
          id: "err_1",
          preflightId: "pf_e1",
          idempotencyKey: "send_e1",
          authorityEnvelopeId: "env_e1",
          authorityRevision: 1,
          runId: `application_run_${row.id}`,
          jobId: String(jobId),
          resultId: `application_${row.id}_attempt_1`,
          applicationRecordId: `application_${row.id}`,
          outcome: "not_submitted" as const,
          attemptedAt: "2026-12-05T10:00:00.000Z",
          verifiedAt: "2026-12-05T10:01:00.000Z",
          evidence: [],
          retry: { eligible: true, blockReason: null },
          browserAction: { reason: "runtime_exception" },
        },
      }),
    });
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText(
      "Nestor hit a software error while submitting.",
    );
    expect(detail.querySelector("[data-outcome-kind]")?.getAttribute("data-outcome-kind")).toBe(
      "software_error",
    );

    // 3. Plain text mentioning "refused" with NO structured evidence -> does NOT guess employer_refusal!
    cleanup();
    applyWrites(
      jobId,
      `state = 'failed', error = 'The form refused to advance on step 2.'`,
    );
    Object.assign(window.nestor.jobFinder, {
      getApplicationDetails: () =>
        Promise.resolve({
          application: apps.getApplication(row.id)!,
          summary: null,
          detail: null,
          resumeFileName: null,
          reviewCard: null,
          receipt: null,
        }),
    });
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByText("The form refused to advance on step 2.");
    expect(detail.querySelector("[data-outcome-kind]")).toBeNull();
  });
});

describe("following up from Home", () => {
  it("opens Home's due view, corrects a follow-up date in place, and Undo puts it back", async () => {
    // "Due now" is for today. An hour ago can be yesterday on a night run.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 14, 12));
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const tracker = createTrackerStore(store);
    const due = new Date(Date.now() - 60 * 60_000).toISOString();
    const reminder = tracker.addEvent({
      jobId: ids[0]!,
      kind: "reminder",
      title: "Chase the recruiter",
      dueAt: due,
    });
    const list = renderScreen(applicationsViewHref({ due: true, sort: "next" }));
    await waitFor(() => {
      const state: unknown = JSON.parse(
        document
          .querySelector("[data-application-list-state]")!
          .getAttribute("data-application-list-state")!,
      );
      expect(state).toMatchObject({ due: true, sort: "next" });
    });
    await waitFor(() =>
      expect(
        within(list)
          .getAllByRole("button", { name: /^Northfield/ })
          .map((row) => row.getAttribute("aria-label")?.split(",")[0]),
      ).toEqual(["Northfield 1"]),
    );
    fireEvent.click(
      within(list).getByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    expect(within(detail).getByText("Due now:")).toBeTruthy();

    fireEvent.click(
      within(detail).getByRole("button", { name: "Edit Chase the recruiter" }),
    );
    const form = within(detail).getByRole("form", {
      name: "Edit Chase the recruiter",
    });
    const later = new Date(Date.now() + 3 * 86_400_000);
    later.setHours(9, 30, 0, 0);
    fireEvent.change(within(form).getByLabelText("When"), {
      target: { value: toLocalInput(later.toISOString()) },
    });
    fireEvent.change(within(form).getByLabelText("Title"), {
      target: { value: "Chase the hiring manager" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    await waitFor(() =>
      expect(tracker.getRow(ids[0]!)).toMatchObject({
        nextAt: later.toISOString(),
        nextTitle: "Chase the hiring manager",
      }),
    );
    // Nothing is due any more; the timeline shows the corrected entry.
    expect(tracker.list({ due: true }).total).toBe(0);
    // The open application stays open, now naming the corrected date.
    const after = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    await waitFor(() =>
      expect(after.textContent).toContain("In 3 days: Chase the hiring manager"),
    );

    fireEvent.click(undo);
    await waitFor(() =>
      expect(tracker.getRow(ids[0]!)).toMatchObject({
        nextAt: due,
        nextTitle: reminder.title,
      }),
    );
    expect(tracker.list({ due: true }).total).toBe(1);
  });

  it("says what a reply, an interview, a reminder and a note each do before they are logged", async () => {
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const hint = () =>
      detail.querySelector("[data-add-kind-hint]")?.textContent ?? "";
    fireEvent.click(within(detail).getByRole("button", { name: "Reply" }));
    expect(hint()).toMatch(/Heard back/u);
    expect(hint()).toMatch(/we received your application.*as a note/u);
    fireEvent.click(within(detail).getByRole("button", { name: "Note" }));
    expect(hint()).toMatch(/never changes the status/u);
    fireEvent.click(within(detail).getByRole("button", { name: "Reminder" }));
    expect(hint()).toMatch(/Follow-ups due/u);
  });

  it("opens one editor at a time, revealed whole in the detail with the title focused, and Escape or Cancel hands focus back", async () => {
    const tracker = createTrackerStore(store);
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "reminder",
      title: "Chase the recruiter",
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "note",
      title: "Portfolio sent",
    });
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const scroller = detail.querySelector<HTMLElement>(
      "[data-locked-pane-scroll-region]",
    )!;
    let scrollTop = 0;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    // The pane shows 100–600; the form would open at 700–900, below the fold.
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const box = this.matches("[data-timeline-edit]")
          ? { top: 700, bottom: 900 }
          : this === scroller
            ? { top: 100, bottom: 600 }
            : { top: 0, bottom: 0 };
        return { ...box, left: 0, right: 0, width: 0, height: 0, x: 0, y: box.top, toJSON: () => box } as DOMRect;
      });
    try {
      const editReminder = await within(detail).findByRole("button", {
        name: "Edit Chase the recruiter",
      });
      fireEvent.click(editReminder);
      const form = within(detail).getByRole("form", {
        name: "Edit Chase the recruiter",
      });
      // Save and Cancel scrolled into view: bottom 900 at 600 less a 16px gap.
      expect(scrollTop).toBe(316);
      expect(document.activeElement).toBe(within(form).getByLabelText("Title"));
      expect(within(form).getByRole("button", { name: "Save" })).toBeTruthy();

      // A second pencil replaces the first editor rather than adding one.
      fireEvent.click(
        within(detail).getByRole("button", { name: "Edit Portfolio sent" }),
      );
      expect(within(detail).getAllByRole("form")).toHaveLength(1);
      const noteForm = within(detail).getByRole("form", {
        name: "Edit Portfolio sent",
      });
      expect(document.activeElement).toBe(
        within(noteForm).getByLabelText("Title"),
      );
      fireEvent.keyDown(within(noteForm).getByLabelText("Title"), {
        key: "Escape",
      });
      expect(within(detail).queryAllByRole("form")).toHaveLength(0);
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(detail).getByRole("button", { name: "Edit Portfolio sent" }),
        ),
      );

      fireEvent.click(
        within(detail).getByRole("button", {
          name: "Edit Chase the recruiter",
        }),
      );
      fireEvent.click(within(detail).getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(detail).getByRole("button", {
            name: "Edit Chase the recruiter",
          }),
        ),
      );
      expect(
        tracker.events(ids[0]!).find((event) => event.kind === "reminder")
          ?.title,
      ).toBe("Chase the recruiter");
    } finally {
      rect.mockRestore();
    }
  });

  it("closes the add form once an interview is logged, so its pencil opens the only editor, with room for a meeting link", async () => {
    const tracker = createTrackerStore(store);
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const composer = detail.querySelector<HTMLDetailsElement>(
      "[data-record-section='timeline'] details",
    )!;
    fireEvent.click(within(detail).getByRole("button", { name: "Interview" }));
    fireEvent.change(
      within(detail).getByRole("textbox", { name: "Interview title" }),
      { target: { value: "Video interview with the hiring manager" } },
    );
    const when = new Date(Date.now() + 2 * 86_400_000);
    when.setHours(14, 30, 0, 0);
    fireEvent.change(within(detail).getByLabelText("When"), {
      target: { value: toLocalInput(when.toISOString()) },
    });
    const link = "https://meet.example.test/hiring-manager";
    fireEvent.change(within(detail).getByLabelText("Where or meeting link"), {
      target: { value: link },
    });
    // A half-written entry keeps the form open.
    expect(composer.open).toBe(true);
    fireEvent.click(
      within(detail).getByRole("button", { name: "Add interview" }),
    );
    await screen.findByText("Interview added");
    await waitFor(() => expect(composer.open).toBe(false));
    // The next entry starts empty, still on Interview.
    expect(
      within(detail).getByRole<HTMLInputElement>("textbox", {
        name: "Interview title",
      }).value,
    ).toBe("");
    expect(
      tracker.events(ids[0]!).find((event) => event.kind === "interview"),
    ).toMatchObject({ place: link });

    fireEvent.click(
      await within(detail).findByRole("button", {
        name: "Edit Video interview with the hiring manager",
      }),
    );
    const form = within(detail).getByRole("form", {
      name: "Edit Video interview with the hiring manager",
    });
    // The edit form is the one place field shown; the closed add form's
    // copy is folded away.
    expect(composer.open).toBe(false);
    const place = within(form).getByLabelText<HTMLInputElement>(
      "Where or meeting link",
    );
    expect(place.value).toBe(link);
    // It wraps under When instead of shrinking beside it.
    expect(place.className).toMatch(/flex-\[1_1_14rem\]/u);
    expect(place.className).not.toMatch(/(^|\s)flex-1(\s|$)/u);
  });

  it("keeps a half-written entry open when a pencil is pressed", async () => {
    createTrackerStore(store).addEvent({
      jobId: ids[0]!,
      kind: "note",
      title: "Portfolio sent",
    });
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const composer = detail.querySelector<HTMLDetailsElement>(
      "[data-record-section='timeline'] details",
    )!;
    fireEvent.click(within(detail).getByRole("button", { name: "Note" }));
    fireEvent.change(
      within(detail).getByRole("textbox", { name: "Note title" }),
      { target: { value: "Ask about the team" } },
    );
    fireEvent.click(
      await within(detail).findByRole("button", {
        name: "Edit Portfolio sent",
      }),
    );
    expect(composer.open).toBe(true);
    expect(
      within(detail).getByRole<HTMLInputElement>("textbox", {
        name: "Note title",
      }).value,
    ).toBe("Ask about the team");
  });

  it("deletes a timeline entry in one press, and Undo brings it back", async () => {
    const tracker = createTrackerStore(store);
    tracker.addEvent({
      jobId: ids[0]!,
      kind: "reminder",
      title: "Chase the recruiter",
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const remove = await within(detail).findByRole("button", {
      name: "Delete Chase the recruiter",
    });
    // A real 32px target from the shared button, on the app's focus ring.
    expect(remove.getAttribute("data-size")).toBe("icon-sm");
    expect(remove.className).toMatch(/focus-ring/u);
    expect(
      within(detail)
        .getByRole("button", { name: "Edit Chase the recruiter" })
        .getAttribute("data-size"),
    ).toBe("icon-sm");
    fireEvent.click(remove);
    await screen.findByText("Deleted tracker entry");
    await waitFor(() =>
      expect(
        within(detail).queryByRole("button", {
          name: "Delete Chase the recruiter",
        }),
      ).toBeNull(),
    );
    expect(
      tracker.events(ids[0]!).filter((event) => event.kind === "reminder"),
    ).toEqual([]);
    expect(tracker.getRow(ids[0]!)?.nextTitle ?? null).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await within(detail).findByRole("button", {
      name: "Delete Chase the recruiter",
    });
    expect(
      tracker.events(ids[0]!).filter((event) => event.kind === "reminder"),
    ).toHaveLength(1);
    expect(tracker.getRow(ids[0]!)?.nextTitle).toBe("Chase the recruiter");
  });

  it("keeps focus in the details when the focused entry is deleted", async () => {
    const tracker = createTrackerStore(store);
    for (const title of ["Chase the recruiter", "Send the portfolio"])
      tracker.addEvent({
        jobId: ids[0]!,
        kind: "reminder",
        title,
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    const first = await within(detail).findByRole("button", {
      name: "Delete Chase the recruiter",
    });
    first.focus();
    fireEvent.click(first);
    // The entry now in its place takes the focus, on its Edit, not Delete:
    // a second press never deletes a second entry.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(detail).getByRole("button", { name: "Edit Send the portfolio" }),
      ),
    );
    const second = within(detail).getByRole("button", {
      name: "Delete Send the portfolio",
    });
    second.focus();
    fireEvent.click(second);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(detail).getByRole("heading", { name: "Timeline" }),
      ),
    );
  });

  it("shows the newest read of an application when an older read returns last", async () => {
    const tracker = createTrackerStore(store);
    const bridge = window.nestor.tracker;
    const run = bridge.run.bind(bridge);
    let hold: Promise<void> | null = null;
    let release!: () => void;
    bridge.run = (async (...args: Parameters<typeof run>) => {
      const result = await run(...args);
      const held = args[0] === "get_application" ? hold : null;
      if (held) {
        hold = null;
        await held;
      }
      return result;
    }) as typeof run;
    const list = renderScreen();
    fireEvent.click(
      await within(list).findByRole("button", { name: /^Northfield 1,/ }),
    );
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 1",
    });
    hold = new Promise((resolve) => {
      release = resolve;
    });
    // Read 1 (held) sees only the first entry; read 2 sees both.
    tracker.addEvent({ jobId: ids[0]!, kind: "note", title: "First note" });
    tracker.addEvent({ jobId: ids[0]!, kind: "note", title: "Second note" });
    await within(detail).findByText("Second note");
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(detail).getByText("Second note")).toBeTruthy();
  });
});

describe("an unconfirmed send explains itself", () => {
  it("says why, that no automatic check is scheduled, and not to apply again blindly", async () => {
    applyWrites(
      ids[1]!,
      "state = 'uncertain', error = 'The app closed while this application was being sent. Check the site before taking another submission action.'",
    );
    renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    const why = await waitFor(() => {
      const node = detail.querySelector("[data-unconfirmed-why]");
      expect(node).toBeTruthy();
      return node!;
    });
    expect(why.textContent).toBe(
      "Why unconfirmed: The app closed while this application was being sent.",
    );
    expect(
      within(detail).getByText("No automatic receipt check is scheduled."),
    ).toBeTruthy();
    expect(
      detail.querySelector("[data-no-blind-resend]")?.textContent,
    ).toMatch(/^Don’t apply again until you’ve checked/u);
  });

  it("names the recorded note and when the scheduled receipt check runs", async () => {
    const jobId = ids[1]!;
    applyWrites(jobId, "state = 'uncertain', attempt = 1");
    const apps = createApplicationStore(store);
    const [row] = apps.forJobs([jobId]);
    const checkAt = Date.now() + 3 * 3_600_000;
    expect(apps.scheduleReceiptCheck(row!.id, 1, { checkAt })).toBe(true);
    receipt = {
      outcome: "outcome_uncertain",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [
        {
          id: "note",
          kind: "employer_site_state",
          observedAt: new Date().toISOString(),
          destination: { origin: "https://jobs.example", safePath: "/status" },
          artifactRefId: null,
          summary: "The page said the application is scheduled for delivery at 9:00 AM.",
        },
      ],
      browserAction: { reason: "model_observed_outcome" },
    } as unknown as ApplicationDetails["receipt"];
    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    await within(detail).findByRole("button", { name: "Stop check" });
    expect(detail.querySelector("[data-unconfirmed-why]")?.textContent).toBe(
      "Why unconfirmed: No receipt from the employer was recorded after Send. AI’s note: “The page said the application is scheduled for delivery at 9:00 AM.”",
    );
    expect(
      within(detail).getByText(/automatically check the employer’s site for a receipt after/u)
        .textContent,
    ).toContain("It won’t send this application again.");
    expect(within(detail).queryByText("No automatic receipt check is scheduled.")).toBeNull();
    expect(detail.querySelector("[data-no-blind-resend]")).toBeTruthy();
  });
});

describe("a stopped or failed application says why in plain words", () => {
  it.each([
    [
      "stopped",
      "missing_candidate_answer",
      "Apply stopped while it waited for an answer only you can give.",
      "Use Apply again and answer the question in Needs you, or Apply by hand.",
    ],
    [
      "stopped",
      "eligibility_conflict_confirmation",
      "Apply stopped to ask whether you meet a location or language requirement in this posting.",
      "Use Apply again and answer it in Needs you, or Apply by hand if you meet it.",
    ],
    [
      "stopped",
      "some_new_internal_code",
      "Apply stopped, and no readable reason was recorded.",
      "Use Apply again, or Apply by hand.",
    ],
    [
      "failed",
      "browser_blocked",
      "The employer’s site blocked Nestor’s browser.",
      null,
    ],
    [
      "failed",
      "Application stopped with an unrecorded error before completion.",
      "Apply couldn’t finish, and no reason was recorded.",
      null,
    ],
  ])("%s with %s", async (state, error, cause, recovery) => {
    applyWrites(ids[1]!, `state = '${state}', error = '${error}'`);
    renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    const header = detail.querySelector("header")!;
    expect(await within(header).findByText(cause)).toBeTruthy();
    if (recovery) expect(within(header).getByText(recovery)).toBeTruthy();
    expect(header.textContent).not.toMatch(/\b[a-z]+_[a-z_]+\b/u);
    expect(detail.textContent).not.toContain(error);
    expect(
      await within(detail).findByRole("button", { name: "Apply again" }),
    ).toBeTruthy();
  });

  it("keeps a recorded decline sentence whole as the reason, with a next step", async () => {
    const reason =
      "Did not apply: the posting requires an active US security clearance.";
    applyWrites(ids[1]!, `state = 'stopped', error = '${reason}'`);
    renderScreen(`/job-finder/applications?jobId=${ids[1]}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });
    const header = detail.querySelector("header")!;
    const line = await within(header).findByText(reason);
    expect(line.hasAttribute("data-stop-reason")).toBe(true);
    expect(within(header).queryByText("Apply stopped.")).toBeNull();
    expect(within(detail).getAllByText(reason)).toHaveLength(1);
    expect(
      within(header).getByText(
        "Use Apply again to start a new attempt, or Apply by hand.",
      ),
    ).toBeTruthy();
  });

  it("offers direct Resume and Open browser actions while Applying and ignores unrelated fit broadcasts", async () => {
    const jobId = ids[1]!;
    applyWrites(jobId, "state = 'running'");
    const browserCommand = vi.fn(() => Promise.resolve({} as never));
    Object.assign(window.nestor, {
      browser: {
        ...window.nestor.browser,
        command: browserCommand,
      },
    });
    const getAppSpy = vi.spyOn(window.nestor.tracker, "run");

    renderScreen(`/job-finder/applications?jobId=${jobId}`);
    const detail = await screen.findByRole("region", {
      name: "Application to Northfield 2",
    });

    expect(
      within(detail).getByRole("button", { name: "Resume" }),
    ).toBeTruthy();
    const openBrowser = await within(detail).findByRole("button", {
      name: "Open browser",
    });
    fireEvent.click(openBrowser);
    expect(browserCommand).toHaveBeenCalledWith({ type: "open" });

    // Background search/fit broadcasts with ids:null must not re-fetch the open application detail.
    const callsBeforeFit = getAppSpy.mock.calls.filter(
      ([cmd]) => cmd === "get_application",
    ).length;
    store.notify({
      cause: "fit",
      stages: ["found", "hidden"],
      ids: null,
      searchId: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const callsAfterFit = getAppSpy.mock.calls.filter(
      ([cmd]) => cmd === "get_application",
    ).length;
    expect(callsAfterFit).toBe(callsBeforeFit);
  });
});
