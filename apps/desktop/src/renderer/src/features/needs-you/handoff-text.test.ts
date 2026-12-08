import { describe, expect, it } from "vitest";
import type { ApplicationDetails } from "@nestor/contracts";
import {
  formatReviewGrounding,
  formatReviewLabel,
  handoffText,
} from "./handoff-text";

const record = {
  resumeFileName: "sam-sample-resume.pdf",
  reviewCard: {
    attachments: [
      {
        label: "Portfolio",
        fileName: "portfolio.pdf",
        field: "Portfolio",
        documentId: "document_asset_asset_42",
      },
    ],
  },
} as unknown as ApplicationDetails;

describe("handoffText", () => {
  it("names each internal document by its file", () => {
    expect(
      handoffText(
        "Attach document_resume_resume_7_draft_0f9e8d7c6b5a and (document_asset_asset_42).",
        record,
      ),
    ).toBe("Attach sam-sample-resume.pdf and (portfolio.pdf).");
  });

  it("says what a document is when its file is not known", () => {
    expect(
      handoffText(
        "Upload document_resume_r_1, document_asset_9 and document_cover_letter_7_v2_text.",
        null,
      ),
    ).toBe("Upload your resume file, your attached file and the cover letter.");
    expect(handoffText("See document_other_7_v1.", null)).toBe(
      "See the prepared file.",
    );
  });

  it("leaves ordinary text alone", () => {
    const text = "Open the documents page and attach your resume_final.pdf.";
    expect(handoffText(text, record)).toBe(text);
  });

  it("rewrites internal answerLibrary and form_answer keys in grounding notes and labels", () => {
    expect(
      formatReviewGrounding(
        [
          "Expected pay from preferences.compensation: EUR 2,000-4,000/month net",
          "answerLibrary.form_answer_31",
          "Saved answer form_answer_32: open to sponsorship",
        ],
        'your saved answer "Salary expectation"',
        record,
      ),
    ).toEqual([
      "Expected pay from Profile pay preference: EUR 2,000-4,000/month net",
      'your saved answer "Salary expectation"',
      "Saved answer: open to sponsorship",
    ]);
    expect(
      formatReviewLabel(
        "answerLibrary.form_answer_31",
        'your saved answer "Salary expectation"',
        record,
      ),
    ).toBe('your saved answer "Salary expectation"');
  });
});
