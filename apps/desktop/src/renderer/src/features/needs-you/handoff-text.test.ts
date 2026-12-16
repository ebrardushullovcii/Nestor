import { describe, expect, it } from "vitest";
import type { ApplicationDetails } from "@nestor/contracts";
import {
  formatReviewGrounding,
  formatReviewLabel,
  handoffText,
  plainText,
  withoutControlRefs,
  withoutSchemaFieldNames,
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

describe("control handles", () => {
  it("drops Apply's quoted control handles from what the person reads", () => {
    expect(
      plainText("The prior-employment question (c3) is required."),
    ).toBe("The prior-employment question is required.");
    expect(withoutControlRefs("Pick a city [c12], then Save (ref: c4).")).toBe(
      "Pick a city, then Save.",
    );
    expect(withoutControlRefs("Fill control c7 with your city.")).toBe(
      "Fill this field with your city.",
    );
  });
  it("leaves ordinary bracketed words and numbers alone", () => {
    for (const text of [
      "Engineer (2)",
      "Work permit (US)",
      "Rate C1 or C2 (CEFR)",
      "English level (C1)",
      "Upload (portfolio.pdf)",
    ])
      expect(withoutControlRefs(text)).toBe(text);
  });
});

describe("profile and posting field names", () => {
  // Stored before Apply was told to write plain words (rows #321 and #336).
  it("reads the older stored eligibility confirmations in words", () => {
    expect(
      plainText(
        "Based in Prishtina, Kosovo; authorized to work in Kosovo and the United States only, and is willing to relocate to the Netherlands (preferredRelocationRegions) but cannot satisfy current Amsterdam residence now.",
      ),
    ).toBe(
      "Based in Prishtina, Kosovo; authorized to work in Kosovo and the United States only, and is willing to relocate to the Netherlands (your preferred relocation regions) but cannot satisfy current Amsterdam residence now.",
    );
    expect(
      plainText(
        "Remote — Poland; form asks 'Do you reside in Poland?' — Based in Prishtina, Kosovo; holds no Polish residence; willing to relocate to Poland (preferredRelocationRegions includes Poland) — Apply anyway? Nestor will still answer the employer accurately.",
      ),
    ).toBe(
      "Remote — Poland; form asks 'Do you reside in Poland?' — Based in Prishtina, Kosovo; holds no Polish residence; willing to relocate to Poland (your preferred relocation regions include Poland) — Apply anyway? Nestor will still answer the employer accurately.",
    );
  });

  it("names each field, folds a possessive or parent in, and starts a sentence", () => {
    expect(
      withoutSchemaFieldNames(
        "authorizedWorkCountries: Kosovo. The posting's applicantLocationRequirements name five countries, outside their workEligibility.authorizedWorkCountries.",
      ),
    ).toBe(
      "Your authorized work countries: Kosovo. The posting's location requirements name five countries, outside your authorized work countries.",
    );
    expect(withoutSchemaFieldNames("preferredRelocationRegionsX")).toBe(
      "preferredRelocationRegionsX",
    );
    expect(plainText("Is the person's willingToRelocate set?")).toBe(
      "Is your relocation answer set?",
    );
  });
});
