import { describe, expect, it } from "vitest";
import type { ApplicationDetails } from "@nestor/contracts";
import { handoffText } from "./handoff-text";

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
});
