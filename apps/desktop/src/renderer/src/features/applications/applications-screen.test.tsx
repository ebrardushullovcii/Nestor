// @vitest-environment jsdom

import {
  SubmissionOutcomeRecordSchema,
  type ApplicationDetails,
  type FoundJob,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createTrackerStore,
  approveOriginalResumesForTests,
  openJobStore,
  seedTrackerDemo,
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import { readApplicationRecord } from "../../../../main/routes/application-record";
import { createTrackerCommandRunner } from "../../../../main/services/tracker-commands";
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
                                source: "Written for this job",
                                written: true,
                                groundedIn: ["your original resume"],
                              },
                              // A multi-select is kept as its exact options.
                              {
                                question: "Select your skills",
                                answer: '["Writing, editing","Mentoring"]',
                                source:
                                  "your matching saved answer or profile fact",
                                written: false,
                                groundedIn: [],
                              },
                              {
                                question: "Can you work here?",
                                answer: "Yes",
                                sourceId: "observed.c4",
                                source: "shown on the form",
                                written: true,
                                groundedIn: [],
                              },
                              {
                                question: "Anything else?",
                                answer: '["not", 1] is what I wrote',
                                source:
                                  "your matching saved answer or profile fact",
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
          Promise.resolve(applications.stop(id)),
        onApplicationsChange: onChange,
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
      within(posting).getByRole("button", { name: /^Employer form:/u }),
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
        within(posting).queryByRole("button", { name: /^Employer form:/u }),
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
      within(posting).queryByRole("button", { name: /^Employer form/iu }),
    ).toBeNull();
    expect(within(posting).getByText("Employer form mirror")).toBeTruthy();
    expect(within(posting).queryByTitle(sighting)).toBeNull();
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
      within(posting).getByRole("button", { name: /^Employer form:/u }),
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
      fireEvent.click(
        within(detail).getByRole("button", { name: "It went through" }),
      );
      await screen.findByText("Moved to Applied");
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
      within(board).queryByRole("region", { name: /^Applied,/ }),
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
      name: "Applied, 1",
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
        name: "Applied, 1",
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
    expect(within(detail).getByText("shown on the form")).toBeTruthy();
    expect(within(detail).getAllByText("written for this job")).toHaveLength(1);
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

    fireEvent.click(
      within(detail).getByRole("button", { name: "Open application" }),
    );
    await waitFor(() => expect(openApplication).toHaveBeenCalledTimes(1));

    fireEvent.click(within(detail).getByRole("button", { name: "Stop" }));
    await screen.findByText("Stop requested.");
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
        await screen.findByRole("option", { name: "Could not apply (1)" }),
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
      await screen.findByText("Trying again");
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
    await screen.findByText("Applying again");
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
        expect(screen.queryByText(/^Form recorded on /u)).toBeNull();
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

  it("splits active Applying from Ready to send, Needs you, and Could not apply chips and filters", async () => {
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
        within(group).getByRole("button", { name: /^Could not apply 1$/ }),
      ).toBeTruthy();
      expect(
        within(group).getByRole("button", { name: /^Applied 1$/ }),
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

  it("supports single and bulk Archive and Restore on Could not apply while preserving receipts and hiding Move to", async () => {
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
      name: /^Could not apply 2$/,
    });
    fireEvent.click(failedChip);

    const list = screen.getByRole("list", { name: "Applications" });
    await within(list).findByText("Northfield 20");

    // Enter Select mode on Could not apply: Archive is offered, Move to… is NOT shown.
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

    // Still 1 archived, and Northfield 20 is back in Could not apply.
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

  it("folds empty hiring stages into More stages, keeps Save view unclipped, opens Columns in a portalled Popover before Sort, and renders aligned column headers", async () => {
    renderScreen();
    const filterBar = (
      await screen.findByRole("button", { name: "Save view" })
    ).closest("[data-application-filters]") as HTMLElement;
    expect(filterBar.className).toContain("flex-wrap");
    expect(filterBar.className).not.toContain("overflow-x-auto");

    // Zero-count hiring stages fold cleanly into More stages…
    const moreStages = screen.getByRole("combobox", { name: "More stages" });
    expect(
      within(moreStages).getByRole("option", { name: /Interview/ }),
    ).toBeTruthy();

    // Columns appears BEFORE Sort in the toolbar, renders pinned aligned headers, and opens as a portalled dialog.
    const columnsBtn = screen.getByRole("button", { name: "Columns" });
    const sortSelect = screen.getByRole("combobox", { name: "Sort" });
    expect(
      columnsBtn.compareDocumentPosition(sortSelect) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const headers = document.querySelector("[data-list-column-headers]")!;
    expect(headers).toBeTruthy();
    expect(headers.closest("[data-locked-pane-scroll-region]")).toBeTruthy();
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
      expect(within(record).getByText("Submitted")).toBeTruthy();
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
  });
});
