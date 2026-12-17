// @vitest-environment jsdom

import type {
  ApplicationDetails,
  ApplicationReviewCard,
  SaveApplicationLetterResult,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@renderer/components/ui/toast";

import {
  buildCoverLetterPdfBytes,
  coverLetterPdfFileName,
  extractPostSendPageEvidence,
  letterPlacements,
  SentReview,
} from "./sent-review";

/**
 * The letter an application asked for is the person's to read and correct
 * before it goes, and the record shows exactly where it went afterwards.
 */

const RECORDED =
  "Dear Northfield Hiring Team,\n\nI build scheduling tools for clinics.\n\nSincerely,\nSam Rivera";
const EDITED =
  "Dear Northfield Hiring Team,\n\nI build scheduling tools that clinic staff use every day.\n\nSincerely,\nSam Rivera";

function card(overrides: Partial<ApplicationReviewCard> = {}): ApplicationReviewCard {
  return {
    siteLabel: "Northfield",
    pageUrl: "https://jobs.northfield.example.test/apply/1",
    answers: [],
    attachments: [
      {
        field: "Cover letter (PDF)",
        label: "Cover letter v1",
        fileName: "sam-rivera-cover-letter.pdf",
        savedSha256: "b".repeat(64),
      },
    ],
    letter: {
      text: RECORDED,
      fields: ["Cover letter (PDF)", "Why Northfield?"],
      groundedIn: ["Profile summary: Builds scheduling tools for clinics"],
    },
    waitingOnYou: [],
    preparedAt: "2026-12-16T10:00:00.000Z",
    ...overrides,
  } as ApplicationReviewCard;
}

function details(overrides: Partial<ApplicationDetails> = {}): ApplicationDetails {
  return {
    application: {
      id: 7,
      jobId: 70,
      mode: "confirm_before_submit",
      title: "Product Engineer",
      company: "Northfield",
      location: "Remote",
      state: "ready",
      attempt: 1,
      queuedAt: "2026-12-16T09:00:00.000Z",
      updatedAt: "2026-12-16T10:00:00.000Z",
      submittedAt: null,
      error: null,
    },
    summary: null,
    detail: null,
    resumeFileName: null,
    reviewCard: card(),
    receipt: null,
    ...overrides,
  } as ApplicationDetails;
}

type SaveLetter = (input: {
  id: number;
  text: string;
}) => Promise<SaveApplicationLetterResult>;
let saveApplicationLetter: ReturnType<typeof vi.fn<SaveLetter>>;

beforeEach(() => {
  saveApplicationLetter = vi.fn<SaveLetter>(() =>
    Promise.resolve({ saved: true }),
  );
  Object.assign(window, {
    nestor: { jobFinder: { saveApplicationLetter } },
  });
});

afterEach(() => {
  cleanup();
});

function renderReview(value: ApplicationDetails) {
  return render(
    <ToastProvider>
      <SentReview details={value} />
    </ToastProvider>,
  );
}

describe("the letter on a draft application", () => {
  it("shows where the letter went and what it was written from", () => {
    renderReview(details());
    const letter = screen.getByRole("region", { name: "Cover letter" });
    expect(within(letter).getByText(/I build scheduling tools for clinics/u)).toBeTruthy();
    expect(
      within(letter).getByText(
        "Attached as sam-rivera-cover-letter.pdf to “Cover letter (PDF)”",
      ),
    ).toBeTruthy();
    expect(within(letter).getByText("Typed into “Why Northfield?”")).toBeTruthy();
    expect(within(letter).getByText("What the letter was written from")).toBeTruthy();
  });

  it("saves the person's correction without sending and shows it as the letter that goes next", async () => {
    renderReview(details());
    const letter = screen.getByRole("region", { name: "Cover letter" });
    fireEvent.click(within(letter).getByRole("button", { name: "Edit letter" }));
    const box = within(letter).getByRole("textbox", { name: "Edit cover letter" });
    expect((box as HTMLTextAreaElement).value).toBe(RECORDED);
    fireEvent.change(box, { target: { value: EDITED } });
    fireEvent.click(within(letter).getByRole("button", { name: "Save letter" }));

    await waitFor(() =>
      expect(letter.getAttribute("data-letter-edit-pending")).toBe("true"),
    );
    expect(saveApplicationLetter).toHaveBeenCalledWith({ id: 7, text: EDITED });
    expect(
      letter.querySelector('[data-cover-letter="edit"]')?.textContent,
    ).toBe(EDITED.trim());
    // What the form holds now stays readable beside the edit.
    expect(within(letter).getByText("Letter on the form now")).toBeTruthy();
    expect(
      letter.querySelector('[data-cover-letter="on-form"]')?.textContent,
    ).toBe(RECORDED);
    expect(letter.querySelector("[data-letter-edit-note]")?.textContent).toMatch(
      /next fills or sends/u,
    );
  });

  it("keeps the editor open with the reason when the save is refused", async () => {
    saveApplicationLetter.mockResolvedValueOnce({
      saved: false,
      reason: "Apply is working on this application right now. Edit the letter once it stops.",
    });
    renderReview(details());
    const letter = screen.getByRole("region", { name: "Cover letter" });
    fireEvent.click(within(letter).getByRole("button", { name: "Edit letter" }));
    fireEvent.change(within(letter).getByRole("textbox"), {
      target: { value: EDITED },
    });
    fireEvent.click(within(letter).getByRole("button", { name: "Save letter" }));
    expect((await within(letter).findByRole("alert")).textContent).toMatch(
      /working on this application/u,
    );
    expect(within(letter).getByRole("textbox")).toBeTruthy();
    expect(letter.getAttribute("data-letter-edit-pending")).toBeNull();
  });

  it("shows an edit saved earlier, read back from the application details", () => {
    renderReview(
      details({ letterEdit: { text: EDITED, savedAt: "2026-12-16T11:00:00.000Z" } }),
    );
    const letter = screen.getByRole("region", { name: "Cover letter" });
    expect(letter.getAttribute("data-letter-edit-pending")).toBe("true");
    expect(
      letter.querySelector('[data-cover-letter="edit"]')?.textContent,
    ).toBe(EDITED);
  });

  it("offers no edit while Apply is filling the form", () => {
    renderReview(
      details({ application: { ...details().application, state: "running" } }),
    );
    const letter = screen.getByRole("region", { name: "Cover letter" });
    expect(within(letter).queryByRole("button", { name: "Edit letter" })).toBeNull();
  });
});

describe("the letter on a sent application", () => {
  it("shows only what was sent, never a later edit, and no edit control", () => {
    renderReview(
      details({
        application: {
          ...details().application,
          state: "submitted",
          submittedAt: "2026-12-16T12:00:00.000Z",
        },
        letterEdit: { text: EDITED, savedAt: "2026-12-16T11:00:00.000Z" },
      }),
    );
    const letter = screen.getByRole("region", { name: "Cover letter" });
    expect(letter.getAttribute("data-letter-edit-pending")).toBeNull();
    expect(
      letter.querySelector('[data-cover-letter="recorded"]')?.textContent,
    ).toBe(RECORDED);
    expect(within(letter).queryByRole("button", { name: "Edit letter" })).toBeNull();
    expect(
      within(letter).getByText(
        "Sent · Attached as sam-rivera-cover-letter.pdf to “Cover letter (PDF)”",
      ),
    ).toBeTruthy();
  });
});

describe("letterPlacements", () => {
  it("names each field once", () => {
    expect(
      letterPlacements(
        { text: RECORDED, fields: ["Why us?", "Why us?"], groundedIn: [] },
        [],
      ),
    ).toEqual(["Typed into “Why us?”"]);
  });
});

describe("cover letter PDF export", () => {
  it("builds a valid multi-line PDF document from cover letter text", () => {
    const bytes = buildCoverLetterPdfBytes(
      "Dear Northfield Hiring Team,\n\nI build scheduling tools (React & TypeScript) — ready to help.\n\nSincerely,\nSam Rivera",
    );
    const raw = new TextDecoder("latin1").decode(bytes);
    expect(raw.startsWith("%PDF-1.4\n")).toBe(true);
    expect(raw).toContain("/BaseFont /Helvetica /Encoding /WinAnsiEncoding");
    expect(raw).toContain("Dear Northfield Hiring Team,");
    expect(raw).toContain("\\(React & TypeScript\\)");
    expect(raw).toContain("%%EOF");
  });

  it("paginates long cover letters across multiple pages", () => {
    const longLetter = Array.from(
      { length: 60 },
      (_, index) => `Paragraph ${index + 1} with realistic cover letter text.`,
    ).join("\n");
    const raw = new TextDecoder("latin1").decode(
      buildCoverLetterPdfBytes(longLetter),
    );
    expect(raw).toContain("/Count 2");
  });

  it("exposes a Download PDF button on draft and sent cover letters", () => {
    const originalCreateObjectURL = Object.getOwnPropertyDescriptor(
      URL,
      "createObjectURL",
    );
    const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(
      URL,
      "revokeObjectURL",
    );
    const createObjectURL = vi.fn<(obj: Blob | MediaSource) => string>(
      () => "blob:cover-letter-pdf",
    );
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectURL,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    try {
      const value = details({
        application: {
          ...details().application,
          state: "submitted",
          submittedAt: "2026-12-16T12:00:00.000Z",
        },
      });
      renderReview(value);
      const letter = screen.getByRole("region", { name: "Cover letter" });
      const downloadButton = within(letter).getByRole("button", {
        name: "Download PDF",
      });
      fireEvent.click(downloadButton);
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      const blobArg = createObjectURL.mock.calls[0]?.[0];
      expect(blobArg).toBeInstanceOf(Blob);
      expect((blobArg as Blob).type).toBe("application/pdf");
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(
        coverLetterPdfFileName(
          value,
          value.reviewCard?.attachments ?? [],
          value.reviewCard?.letter ?? null,
        ),
      ).toBe("sam-rivera-cover-letter.pdf");
    } finally {
      clickSpy.mockRestore();
      if (originalCreateObjectURL) {
        Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
      }
      if (originalRevokeObjectURL) {
        Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
      }
    }
  });
});

describe("post-send employer confirmation pageText evidence", () => {
  it("renders persisted post-send employer pageText inside a collapsible evidence block", () => {
    const value = {
      ...details({
        application: {
          ...details().application,
          state: "submitted",
          submittedAt: "2026-12-16T12:00:00.000Z",
        },
        receipt: {
          id: "receipt_1",
          preflightId: "preflight_1",
          idempotencyKey: "send_1",
          authorityEnvelopeId: "env_1",
          authorityRevision: 1,
          runId: "run_1",
          jobId: "70",
          resultId: "app_7_1",
          applicationRecordId: "7",
          outcome: "submitted",
          attemptedAt: "2026-12-16T11:59:00.000Z",
          verifiedAt: "2026-12-16T12:00:00.000Z",
          evidence: [
            {
              id: "ev_1",
              kind: "employer_site_state",
              observedAt: "2026-12-16T12:00:00.000Z",
              destination: {
                origin: "https://jobs.northfield.example.test",
                safePath: "/apply/1/thanks",
              },
              artifactRefId: null,
              summary: "Employer showed a confirmation page.",
            },
          ],
          retry: { eligible: false, blockReason: "submission_confirmed" },
          browserAction: {
            reason: "model_observed_outcome",
            detail: "Confirmation #NF-4092 received.",
          },
        },
      }),
      postSendPages: [
        {
          tool: "submit_application" as const,
          requests: [],
          headings: ["Application received"],
          sendControlPresent: false,
          observedAt: "2026-12-16T12:00:00.000Z",
          pageUrl: "https://jobs.northfield.example.test/apply/1/thanks",
          title: "Northfield Careers — Thank you",
          pageText:
            "Thank you for applying to Product Engineer at Northfield. Your reference number is NF-4092.",
        },
      ],
    } as ApplicationDetails;

    expect(extractPostSendPageEvidence(value)).toHaveLength(2);
    renderReview(value);
    const summary = screen.getByText(/Employer confirmation page/u);
    fireEvent.click(summary);
    const evidenceBlock = document.querySelector("[data-post-send-evidence]");
    expect(evidenceBlock).toBeTruthy();
    expect(evidenceBlock?.textContent).toContain(
      "Thank you for applying to Product Engineer at Northfield. Your reference number is NF-4092.",
    );
    expect(evidenceBlock?.textContent).toContain("Confirmation #NF-4092 received.");
  });
});
