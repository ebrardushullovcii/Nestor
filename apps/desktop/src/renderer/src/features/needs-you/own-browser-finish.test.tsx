// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  DEFAULT_APPLICATION_APPLY_MODE,
  type ApplicationDetails,
  type NeedsYouDetails,
} from "@nestor/contracts";
import { ToastProvider } from "@renderer/components/ui/toast";
import { TaskPane } from "./task-pane";
import { allAnswersText, handAnswer } from "./own-browser-finish";

const APPLY_URL = "https://jobs.replica.test/acme/7f3a/apply";

function need(applications = 1): NeedsYouDetails {
  return {
    task: {
      id: 35,
      kind: "other",
      key: "own_browser",
      scope: { country: "", siteOrigin: "https://jobs.replica.test" },
      prompt:
        "The site rejected the security check in Nestor's browser. Finish the application in your own browser.",
      input: "text",
      options: [],
      openedAt: "2026-11-28T10:00:00.000Z",
      blockedUrl: APPLY_URL,
    },
    applications: Array.from({ length: applications }, (_, index) => ({
      id: 70 + index,
      jobId: 700 + index,
      title: "Staff Engineer",
      company: "Acme Replica",
      location: "Remote",
      state: "blocked",
    })),
    draft: null,
  } as NeedsYouDetails;
}

function record(
  overrides: Partial<ApplicationDetails> = {},
): ApplicationDetails {
  return {
    application: {
      id: 70,
      jobId: 700,
      mode: DEFAULT_APPLICATION_APPLY_MODE,
      title: "Staff Engineer",
      company: "Acme Replica",
      location: "Remote",
      state: "blocked",
      attempt: 1,
      queuedAt: "2026-11-28T09:00:00.000Z",
      updatedAt: "2026-11-28T10:00:00.000Z",
      submittedAt: null,
      error: null,
    },
    summary: null,
    detail: null,
    resumeFileName: "sam-sample-resume.pdf",
    resumeFilePath: "/tmp/replica/resumes/sam-sample-resume.pdf",
    reviewCard: {
      siteLabel: "Replica Lever",
      pageUrl: APPLY_URL,
      answers: [
        {
          fieldKey: "name",
          control: "text",
          question: "Full name",
          answer: "Sam Sample",
          source: "your name",
          written: false,
          groundedIn: [],
        },
        {
          fieldKey: "auth",
          control: "radio",
          question: "Are you legally authorized to work in the US?",
          answer: "Yes",
          source: "your work authorization",
          written: false,
          groundedIn: [],
        },
        {
          fieldKey: "pronouns",
          question: "Pronouns",
          answer: '["He/him","They/them"]',
          source: "your saved answer",
          written: false,
          groundedIn: [],
        },
        {
          fieldKey: "why",
          control: "long_text",
          question: "Why Acme?",
          answer: "I build safety tooling.\nAcme ships it.",
          source: "written for this job",
          written: true,
          groundedIn: [],
        },
      ],
      intermediateSaved: false,
      attachments: [
        {
          label: "Resume/CV",
          fileName: "sam-sample-resume.pdf",
          field: "Resume/CV",
        },
      ],
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-11-28T09:59:00.000Z",
    },
    receipt: null,
    ...overrides,
  };
}

let run: ReturnType<typeof vi.fn>;
let bridge: {
  getApplicationDetails: ReturnType<typeof vi.fn>;
  writeClipboardText: ReturnType<typeof vi.fn>;
  revealSavedFile: ReturnType<typeof vi.fn>;
  reportApplicationSend: ReturnType<typeof vi.fn>;
};
let onResolved: ReturnType<typeof vi.fn>;

function show(details: NeedsYouDetails, application: ApplicationDetails) {
  run = vi.fn((name: string) =>
    Promise.resolve(name === "get_need" ? details : true),
  );
  bridge.getApplicationDetails.mockResolvedValue(application);
  Object.assign(window, {
    nestor: {
      needsYou: { run },
      jobs: { onChange: () => () => undefined },
      jobFinder: bridge,
    },
  });
  render(
    <MemoryRouter>
      <ToastProvider>
        <TaskPane id={35} onEditing={() => undefined} onResolved={onResolved} />
      </ToastProvider>
    </MemoryRouter>,
  );
  return within(screen.getByRole("region", { name: "Task details" }));
}

beforeEach(() => {
  bridge = {
    getApplicationDetails: vi.fn(),
    writeClipboardText: vi.fn(() => Promise.resolve({ written: true })),
    revealSavedFile: vi.fn(() => Promise.resolve({ outcome: "revealed" })),
    reportApplicationSend: vi.fn(() => Promise.resolve(true)),
  };
  onResolved = vi.fn();
});
afterEach(() => {
  cleanup();
});

it("lists every prepared answer under its question, with a choice shown as the option to pick", async () => {
  const pane = show(need(), record());
  expect(
    await pane.findByRole("heading", { name: "Finish it in your own browser" }),
  ).toBeTruthy();
  const answers = within(
    await pane.findByRole("list", { name: "Prepared answers" }),
  );
  expect(answers.getByText("Full name")).toBeTruthy();
  expect(answers.getByText("Sam Sample")).toBeTruthy();
  const auth = within(
    answers
      .getByText("Are you legally authorized to work in the US?")
      .closest("li")!,
  );
  expect(auth.getByRole("list", { name: "Option to pick" })).toBeTruthy();
  expect(auth.getByText("Pick", { exact: false })).toBeTruthy();
  const pronouns = within(answers.getByText("Pronouns").closest("li")!);
  expect(pronouns.getByRole("list", { name: "Options to tick" })).toBeTruthy();
  expect(pronouns.getByText("He/him")).toBeTruthy();
  expect(pronouns.getByText("They/them")).toBeTruthy();
  expect(
    answers.getByText(
      (_, node) =>
        node?.textContent === "I build safety tooling.\nAcme ships it.",
    ),
  ).toBeTruthy();
  expect(pane.getByText(/4 answers, in the form’s order/u)).toBeTruthy();
});

it("copies one answer, and every answer at once", async () => {
  const pane = show(need(), record());
  fireEvent.click(
    await pane.findByRole("button", {
      name: "Copy answer to “Are you legally authorized to work in the US?”",
    }),
  );
  await waitFor(() =>
    expect(bridge.writeClipboardText).toHaveBeenCalledWith("Yes"),
  );
  expect(
    await pane.findByRole("button", {
      name: "Copied answer to “Are you legally authorized to work in the US?”",
    }),
  ).toBeTruthy();
  fireEvent.click(
    pane.getByRole("button", { name: "Copy answer to “Pronouns”" }),
  );
  await waitFor(() =>
    expect(bridge.writeClipboardText).toHaveBeenCalledWith("He/him, They/them"),
  );
  fireEvent.click(pane.getByRole("button", { name: "Copy answer sheet" }));
  await waitFor(() =>
    expect(bridge.writeClipboardText).toHaveBeenLastCalledWith(
      [
        "Full name\nSam Sample",
        "Are you legally authorized to work in the US?\nYes",
        "Pronouns\nHe/him, They/them",
        "Why Acme?\nI build safety tooling.\nAcme ships it.",
        "Resume file path\n/tmp/replica/resumes/sam-sample-resume.pdf",
      ].join("\n\n"),
    ),
  );
});

it("keeps same-name files separate when a different PDF is already on the form", async () => {
  const base = record();
  const pane = show(
    need(),
    record({
      reviewCard: {
        ...base.reviewCard!,
        attachments: [
          {
            ...base.reviewCard!.attachments[0]!,
            retained: true,
            savedSha256: "b".repeat(64),
          },
          {
            label: "Portfolio",
            fileName: base.resumeFileName!,
            field: "Portfolio",
            savedSha256: "c".repeat(64),
          },
        ],
      },
    }),
  );
  const files = within(
    await pane.findByRole("list", { name: "Files to attach" }),
  );
  expect(files.getAllByText("sam-sample-resume.pdf")).toHaveLength(3);
  expect(files.getByText("Resume · Prepared for this application")).toBeTruthy();
  expect(files.getByText("Resume/CV · Already on the form")).toBeTruthy();
  expect(files.getByText("Portfolio · Uploaded by Apply")).toBeTruthy();
  expect(files.getAllByRole("button", { name: /^Show in/u })).toHaveLength(1);
  expect(pane.queryByText(/The same files? Apply attached/u)).toBeNull();
});

it("shows the attached resume once, and reveals it or copies its path", async () => {
  const pane = show(need(), record({ resumeAttachmentIndexes: [0] }));
  const files = within(
    await pane.findByRole("list", { name: "Files to attach" }),
  );
  expect(
    pane.getByText(
      "The same file Apply attached. Drag it from the folder onto the form, or paste its path in the file picker.",
    ),
  ).toBeTruthy();
  expect(files.getAllByText("sam-sample-resume.pdf")).toHaveLength(1);
  expect(files.getByText("Resume, Resume/CV")).toBeTruthy();
  fireEvent.click(files.getByRole("button", { name: /^Show in/u }));
  await waitFor(() =>
    expect(bridge.revealSavedFile).toHaveBeenCalledWith(
      "/tmp/replica/resumes/sam-sample-resume.pdf",
    ),
  );
  fireEvent.click(
    files.getByRole("button", {
      name: "Copy path the path to sam-sample-resume.pdf",
    }),
  );
  await waitFor(() =>
    expect(bridge.writeClipboardText).toHaveBeenCalledWith(
      "/tmp/replica/resumes/sam-sample-resume.pdf",
    ),
  );
});

it("distinguishes a known resume from another file recorded without an upload", async () => {
  const base = record();
  const pane = show(
    need(),
    record({
      reviewCard: {
        ...base.reviewCard!,
        attachments: [
          ...base.reviewCard!.attachments,
          {
            label: "Portfolio",
            fileName: "sam-sample-portfolio.pdf",
            field: "Portfolio",
          },
        ],
      },
      resumeAttachmentIndexes: [0],
    }),
  );
  expect(
    await pane.findByRole("heading", { name: "Files for this form" }),
  ).toBeTruthy();
  expect(
    pane.getByText(
      "Check what’s already on the form in your browser. Attach any missing files.",
    ),
  ).toBeTruthy();
  const files = within(pane.getByRole("list", { name: "Files to attach" }));
  expect(files.getByText("sam-sample-resume.pdf")).toBeTruthy();
  expect(files.getByText("sam-sample-portfolio.pdf")).toBeTruthy();
  expect(files.getByText("Resume, Resume/CV · Uploaded by Apply")).toBeTruthy();
  expect(files.getByText("Portfolio · Attachment recorded")).toBeTruthy();
});

it("describes the prepared resume truthfully without claiming approval when Apply attached no files", async () => {
  const base = record();
  const pane = show(
    need(),
    record({
      reviewCard: {
        ...base.reviewCard!,
        attachments: [],
      },
    }),
  );
  const files = within(
    await pane.findByRole("list", { name: "Files to attach" }),
  );
  expect(
    pane.getByText(
      "The resume prepared for this application. Drag it from the folder onto the form, or paste its path in the file picker.",
    ),
  ).toBeTruthy();
  expect(pane.queryByText(/approved resume/iu)).toBeNull();
  expect(pane.queryByText(/The same files? Apply attached/u)).toBeNull();
  expect(files.getByText("sam-sample-resume.pdf")).toBeTruthy();
  expect(files.getByText("Resume · Prepared for this application")).toBeTruthy();
  fireEvent.click(files.getByRole("button", { name: /^Show in/u }));
  await waitFor(() =>
    expect(bridge.revealSavedFile).toHaveBeenCalledWith(
      "/tmp/replica/resumes/sam-sample-resume.pdf",
    ),
  );
  fireEvent.click(
    files.getByRole("button", {
      name: "Copy path the path to sam-sample-resume.pdf",
    }),
  );
  await waitFor(() =>
    expect(bridge.writeClipboardText).toHaveBeenCalledWith(
      "/tmp/replica/resumes/sam-sample-resume.pdf",
    ),
  );
});

it("omits the answer sheet and explains truthfully when reviewCard is missing", async () => {
  const pane = show(need(), record({ reviewCard: null }));
  const files = within(
    await pane.findByRole("list", { name: "Files to attach" }),
  );
  expect(pane.queryByRole("heading", { name: "Answer sheet" })).toBeNull();
  expect(pane.queryByRole("button", { name: "Copy answer sheet" })).toBeNull();
  expect(
    pane.getByText(
      "No answers were recorded to copy. Fill the form in your browser and attach any requested files from the list below.",
    ),
  ).toBeTruthy();
  expect(
    pane.getByText(
      "The resume prepared for this application. Drag it from the folder onto the form, or paste its path in the file picker.",
    ),
  ).toBeTruthy();
  expect(pane.queryByText(/approved resume/iu)).toBeNull();
  expect(pane.queryByText(/The same files? Apply attached/u)).toBeNull();
  expect(files.getByText("sam-sample-resume.pdf")).toBeTruthy();
  expect(files.getByRole("button", { name: /^Show in/u })).toBeTruthy();
  expect(
    files.getByRole("button", {
      name: "Copy path the path to sam-sample-resume.pdf",
    }),
  ).toBeTruthy();
});

it("distinguishes an unattached prepared resume from files Apply attached", async () => {
  const base = record();
  const pane = show(
    need(),
    record({
      reviewCard: {
        ...base.reviewCard!,
        attachments: [
          {
            label: "Portfolio",
            fileName: "sam-sample-portfolio.pdf",
            field: "Portfolio",
            uploadedAt: "2026-11-28T09:57:00.000Z",
          },
        ],
      },
    }),
  );
  const files = within(
    await pane.findByRole("list", { name: "Files to attach" }),
  );
  expect(
    pane.getByText(
      "Check what’s already on the form in your browser. Attach any missing files.",
    ),
  ).toBeTruthy();
  expect(pane.queryByText(/approved resume/iu)).toBeNull();
  expect(pane.queryByText(/The same files? Apply attached/u)).toBeNull();
  expect(files.getByText("Resume · Prepared for this application")).toBeTruthy();
  expect(files.getByText("Portfolio · Uploaded by Apply")).toBeTruthy();
});

it("omits the Answer sheet step when Apply was blocked before filling any answers or cover letter", async () => {
  const base = record();
  const pane = show(
    need(),
    record({
      reviewCard: {
        ...base.reviewCard!,
        answers: [],
        attachments: [],
        letter: null,
      },
    }),
  );
  expect(
    await pane.findByRole("heading", { name: "Attach this file" }),
  ).toBeTruthy();
  expect(pane.queryByRole("heading", { name: "Answer sheet" })).toBeNull();
  expect(pane.queryByRole("button", { name: "Copy answer sheet" })).toBeNull();
  expect(
    pane.getByText(
      "No answers were recorded to copy. Fill the form in your browser and attach any requested files from the list below.",
    ),
  ).toBeTruthy();
  expect(pane.queryByText(/The filled page stays in Nestor/u)).toBeNull();
});

it("renders quiet groundedIn provenance under answers without changing clipboard output", async () => {
  const base = record();
  const withProvenance = record({
    reviewCard: {
      ...base.reviewCard!,
      answers: [
        {
          ...base.reviewCard!.answers[0]!,
          groundedIn: ["your saved Profile", "your original resume"],
        },
        base.reviewCard!.answers[1]!,
      ],
    },
  });
  const pane = show(need(), withProvenance);
  const answers = within(
    await pane.findByRole("list", { name: "Prepared answers" }),
  );
  const nameRow = within(answers.getByText("Full name").closest("li")!);
  expect(
    nameRow.getByText("Based on your saved Profile · your original resume"),
  ).toBeTruthy();
  const authRow = within(
    answers
      .getByText("Are you legally authorized to work in the US?")
      .closest("li")!,
  );
  expect(authRow.queryByText(/^Based on /u)).toBeNull();
  fireEvent.click(
    pane.getByRole("button", { name: "Copy answer to “Full name”" }),
  );
  await waitFor(() =>
    expect(bridge.writeClipboardText).toHaveBeenCalledWith("Sam Sample"),
  );
  fireEvent.click(pane.getByRole("button", { name: "Copy answer sheet" }));
  await waitFor(() =>
    expect(bridge.writeClipboardText).toHaveBeenLastCalledWith(
      [
        "Full name\nSam Sample",
        "Are you legally authorized to work in the US?\nYes",
        "Resume file path\n/tmp/replica/resumes/sam-sample-resume.pdf",
      ].join("\n\n"),
    ),
  );
});

it("says so when the resume file is no longer where Apply kept it", async () => {
  bridge.revealSavedFile.mockResolvedValue({ outcome: "not_found" });
  const pane = show(need(), record());
  fireEvent.click(await pane.findByRole("button", { name: /^Show in/u }));
  expect(await pane.findByText(/That file is no longer there/u)).toBeTruthy();
});

it("opens the page in the person's browser or in Nestor", async () => {
  const pane = show(need(), record());
  fireEvent.click(
    await pane.findByRole("button", { name: "Open in my browser" }),
  );
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("open_need", { id: 35 }),
  );
  await waitFor(() =>
    expect(
      pane.getByRole<HTMLButtonElement>("button", { name: "Open in Nestor" })
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(pane.getByRole("button", { name: "Open in Nestor" }));
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith("open_need", {
      id: 35,
      browser: "nestor",
    }),
  );
  expect(pane.getByText(APPLY_URL)).toBeTruthy();
  expect(
    pane.getByText(/Your browser opens the apply link fresh\. Copy any answers/u),
  ).toBeTruthy();
  expect(pane.queryByText(/The filled page stays in Nestor/u)).toBeNull();
});

it("shows copy-only profile details separately from fields recorded on a form", async () => {
  const card = record().reviewCard!;
  const profile = {
    ...card.answers[0]!,
    sourceId: "profile.fullName",
    fieldKey: "profile.fullName",
  };
  const pane = show(need(), record({
    reviewCard: { ...card, answers: [profile, card.answers[1]!] },
  }));
  const copy = within(await pane.findByRole("list", { name: "Profile details to copy" }));
  expect(copy.getByText("Full name")).toBeTruthy();
  expect(pane.getByText(/1 answer, in the form’s order/)).toBeTruthy();
  expect(within(pane.getByRole("list", { name: "Prepared answers" })).queryByText("Full name")).toBeNull();
  fireEvent.click(copy.getByRole("button", { name: "Copy answer to “Full name”" }));
  await waitFor(() => expect(bridge.writeClipboardText).toHaveBeenCalledWith("Sam Sample"));
  fireEvent.click(pane.getByRole("button", { name: "Copy answer sheet" }));
  await waitFor(() => expect(bridge.writeClipboardText).toHaveBeenLastCalledWith(
    expect.stringContaining("Full name\nSam Sample"),
  ));
});

it("asks the person to check an earlier press before filling or sending again", async () => {
  const at = "2026-11-28T10:00:00.000Z";
  show(
    need(),
    record({
      receipt: {
        id: "uncertain-send",
        preflightId: "preflight",
        idempotencyKey: "send",
        authorityEnvelopeId: "authority",
        authorityRevision: 1,
        runId: "application_run_70",
        jobId: "700",
        resultId: "application_70_attempt_1",
        applicationRecordId: "application_70",
        outcome: "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      },
      earlierSendForm: {
        filledFieldCount: 4,
        attachedFileNames: ["resume.pdf"],
      },
    }),
  );
  const check = await screen.findByRole("heading", {
    name: "Check whether the earlier send went through",
  });
  const fill = screen.getByRole("heading", {
    name: "Answer sheet",
  });
  expect(check.compareDocumentPosition(fill)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(
    screen.getByText(/filled 4 fields and had resume\.pdf on the form/),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /Check whether the application was received before sending again\./,
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/and apply there\./)).toBeNull();
  expect(screen.queryByText(/After you submit/)).toBeNull();
});

it("settles the application from the card once the person sent it", async () => {
  const pane = show(need(), record());
  fireEvent.click(await pane.findByRole("button", { name: "It went through" }));
  await waitFor(() =>
    expect(bridge.reportApplicationSend).toHaveBeenCalledWith({
      id: 70,
      sent: true,
    }),
  );
  await waitFor(() =>
    expect(onResolved).toHaveBeenCalledWith(35, "Moved to Applied."),
  );
});

it("records a send that did not go through, and says when it had moved on", async () => {
  const pane = show(need(), record());
  fireEvent.click(
    await pane.findByRole("button", { name: "It didn’t go through" }),
  );
  await waitFor(() =>
    expect(onResolved).toHaveBeenCalledWith(
      35,
      "Marked as not sent. Apply won't send it again by itself.",
    ),
  );
  expect(bridge.reportApplicationSend).toHaveBeenCalledWith({
    id: 70,
    sent: false,
  });
  bridge.reportApplicationSend.mockResolvedValue(false);
  onResolved.mockClear();
  fireEvent.click(pane.getByRole("button", { name: "It went through" }));
  expect(await pane.findByText(/had already moved on/u)).toBeTruthy();
  expect(onResolved).not.toHaveBeenCalled();
});

it("keeps the link and open buttons when several applications share the hand-off", async () => {
  const pane = show(need(2), record());
  expect(
    await pane.findByRole("button", { name: "Open in my browser" }),
  ).toBeTruthy();
  expect(pane.queryByRole("list", { name: "Prepared answers" })).toBeNull();
  expect(pane.queryByRole("button", { name: "It went through" })).toBeNull();
  expect(bridge.getApplicationDetails).not.toHaveBeenCalled();
});

it("offers the cover letter with its own Copy, and includes it in Copy all", async () => {
  const base = record();
  const withLetter = record({
    reviewCard: {
      ...base.reviewCard!,
      letter: { text: "Dear Acme,\nHello.", groundedIn: [] },
    },
  });
  expect(allAnswersText(withLetter)).toMatch(
    /\n\nCover letter\nDear Acme,\nHello\.\n\nResume file path/u,
  );
  const pane = show(need(), withLetter);
  fireEvent.click(await pane.findByText("Cover letter"));
  fireEvent.click(pane.getByRole("button", { name: "Copy cover letter" }));
  await waitFor(() =>
    expect(bridge.writeClipboardText).toHaveBeenCalledWith(
      "Dear Acme,\nHello.",
    ),
  );
});

it("reads a select or combobox answer as one option and plain text as typed", () => {
  const base = record().reviewCard!.answers[0]!;
  expect(handAnswer({ ...base, control: "select", answer: "Kosovo" })).toEqual({
    kind: "choice",
    values: ["Kosovo"],
  });
  expect(
    handAnswer({ ...base, control: "checkbox", answer: "I agree" }),
  ).toEqual({ kind: "choices", values: ["I agree"] });
  expect(
    handAnswer({ ...base, control: undefined, answer: "[not json" }),
  ).toEqual({ kind: "text", values: ["[not json"] });
});

const RESUME_DOCUMENT_ID = `document_resume_resume_7_draft_${"a1b2c3d4".repeat(8)}`;

it("names the resume file instead of Apply's internal document id in the handoff", async () => {
  const details = need();
  details.task.prompt = `The site rejected Nestor's browser after the upload of ${RESUME_DOCUMENT_ID}. Open the form in your browser and attach ${RESUME_DOCUMENT_ID} again.`;
  const pane = show(details, record());
  const prompt = await pane.findByText(/The site rejected Nestor's browser/u);
  await waitFor(() =>
    expect(prompt.textContent).toBe(
      "The site rejected Nestor's browser after the upload of sam-sample-resume.pdf. Open the form in your browser and attach sam-sample-resume.pdf again.",
    ),
  );
  expect(
    screen.getByRole("region", { name: "Task details" }).textContent,
  ).not.toContain("document_");
});

it("keeps long handoff text and every action inside the pane", async () => {
  const details = need();
  details.task.prompt = `Attach ${"x".repeat(120)} to finish.`;
  const pane = show(details, record());
  const prompt = await pane.findByText(/^Attach x+ to finish\.$/u);
  // A long unbroken word wraps instead of widening the pane past the
  // viewport, which pushed Copy and the other actions out of sight.
  expect(prompt.className).toContain("[overflow-wrap:anywhere]");
  const column = prompt.parentElement!;
  expect(column.className).toContain("grid-cols-[minmax(0,1fr)]");
  expect(column.className).toContain("min-w-0");
  const steps = column.querySelector("[data-own-browser-finish]")!;
  expect(steps.className).toContain("grid-cols-[minmax(0,1fr)]");
  const copySheet = await pane.findByRole("button", {
    name: "Copy answer sheet",
  });
  // The step's actions wrap under its title rather than overflowing.
  expect(copySheet.parentElement!.className).toContain("shrink-0");
  expect(copySheet.parentElement!.parentElement!.className).toMatch(
    /\bflex-wrap\b.*\bmin-w-0\b|\bmin-w-0\b.*\bflex-wrap\b/u,
  );
});

it("filters non-application job-board search noise and never surfaces internal answerLibrary keys in the Answer Sheet or clipboard copy", async () => {
  const base = record();
  const noisy = record({
    reviewCard: {
      ...base.reviewCard!,
      pageUrl: "https://employer.example.test/job/95448019-af74-49fa-9bbc",
      answers: [
        {
          fieldKey:
            "https://employer.example.test/jobs||field:text:0|Join us — search — Open roles",
          control: "text",
          sourceId: "observed.c1",
          question:
            "Join us — search — We do IT together Remote Hybrid All Engineering Kotlin Developer",
          answer: "Kotlin",
          source: "shown on the form",
          written: false,
          groundedIn: [],
        },
        {
          fieldKey:
            "https://employer.example.test/job/95448019-af74-49fa-9bbc||field:text:0|Full name",
          control: "text",
          sourceId: "profile.fullName",
          question: "Full name",
          answer: "Sam Sample",
          source: "chosen for this application",
          written: false,
          groundedIn: ["profile.fullName stored_fact name.full", "stored_fact"],
        },
        {
          fieldKey:
            "https://employer.example.test/job/95448019-af74-49fa-9bbc||field:text:0|Expected pay",
          control: "text",
          sourceId: "answerLibrary.form_answer_31",
          question: "Expected pay (B2B - PLN/h netto)",
          answer: "76",
          source:
            'your saved answer "Salary expectation: is the pay range gross or net?"',
          written: false,
          groundedIn: [
            "Expected pay from preferences.compensation: EUR 2,000-4,000/month net",
            "answerLibrary.form_answer_31",
          ],
        },
      ],
    },
  });

  const pane = show(need(), noisy);
  const list = within(
    await pane.findByRole("list", { name: "Prepared answers" }),
  );
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  expect(pane.getByText(/2 answers, in the form’s order/u)).toBeTruthy();
  expect(list.queryByText("Kotlin")).toBeNull();
  expect(list.queryByText(/answerLibrary\./u)).toBeNull();
  expect(list.queryByText(/form_answer_31/u)).toBeNull();
  expect(list.queryByText(/preferences\.compensation/u)).toBeNull();

  const nameRow = within(list.getByText("Full name").closest("li")!);
  expect(nameRow.getByText("Based on Profile full name")).toBeTruthy();
  const payRow = within(
    list.getByText("Expected pay (B2B - PLN/h netto)").closest("li")!,
  );
  expect(
    payRow.getByText(
      /Based on Expected pay from Profile pay preference: EUR 2,000-4,000\/month net · your saved answer "Salary expectation: is the pay range gross or net\?"/u,
    ),
  ).toBeTruthy();

  const copied = allAnswersText(noisy);
  expect(copied).not.toContain("Kotlin");
  expect(copied).not.toContain("answerLibrary.");
  expect(copied).toContain("Full name\nSam Sample");
  expect(copied).toContain("Expected pay (B2B - PLN/h netto)\n76");
});

it("filters cookie-consent checkboxes and humanizes contactFacts.urls.* footnotes in the Answer Sheet", async () => {
  const details = record({
    reviewCard: {
      siteLabel: "Employer",
      pageUrl: "https://careers.example.test/jobs/123",
      attachments: [],
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-12-08T12:00:00.000Z",
      answers: [
        {
          fieldKey:
            "https://careers.example.test/jobs/123||field:checkbox:0|cookie-necessary",
          control: "checkbox",
          sourceId: "observed.c7",
          question: "This website uses cookies — Consent Selection — Necessary",
          answer: "Yes",
          source: "observed on the page",
          written: false,
          groundedIn: [],
        },
        {
          fieldKey:
            "https://careers.example.test/jobs/123||field:checkbox:1|cookie-details",
          control: "checkbox",
          sourceId: "observed.c11",
          question:
            "This website uses cookies — Necessary — 95 Necessary cookies help make a website usable",
          answer: "Yes",
          source: "observed on the page",
          written: false,
          groundedIn: [],
        },
        {
          fieldKey:
            "https://careers.example.test/jobs/123||field:text:0|LinkedIn",
          control: "text",
          sourceId: "contactFacts.urls.professionalProfile",
          question: "LinkedIn profile",
          answer: "https://linkedin.com/in/sam-sample",
          source: "chosen for this application",
          written: false,
          groundedIn: ["contactFacts.urls.professionalProfile"],
        },
        {
          fieldKey:
            "https://careers.example.test/jobs/123||field:text:1|Portfolio",
          control: "text",
          sourceId: "contactFacts.urls.portfolio",
          question: "Portfolio URL",
          answer: "https://samsample.dev",
          source: "chosen for this application",
          written: false,
          groundedIn: ["contactFacts.urls.portfolio"],
        },
      ],
    },
  });

  const pane = show(need(), details);
  const list = within(
    await pane.findByRole("list", { name: "Prepared answers" }),
  );
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  expect(list.queryByText(/This website uses cookies/u)).toBeNull();
  expect(list.queryByText(/contactFacts\.urls/u)).toBeNull();

  const linkedinRow = within(list.getByText("LinkedIn profile").closest("li")!);
  expect(linkedinRow.getByText("Based on Profile LinkedIn")).toBeTruthy();
  const portfolioRow = within(list.getByText("Portfolio URL").closest("li")!);
  expect(portfolioRow.getByText("Based on Profile portfolio")).toBeTruthy();

  const copied = allAnswersText(details);
  expect(copied).not.toContain("This website uses cookies");
  expect(copied).toContain(
    "LinkedIn profile\nhttps://linkedin.com/in/sam-sample",
  );
  expect(copied).toContain("Portfolio URL\nhttps://samsample.dev");
});
