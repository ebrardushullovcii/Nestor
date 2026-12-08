import { describe, expect, test } from "vitest";
import {
  isNonApplicationSearchAnswer,
  isStandaloneSearchBoxLabel,
  sanitizeReviewGroundingEntries,
  sanitizeReviewUserLabel,
} from "./answer-sheet-cleanup";

describe("answer-sheet-cleanup", () => {
  test("isStandaloneSearchBoxLabel identifies standalone site search prompts without flagging applicant questions", () => {
    expect(isStandaloneSearchBoxLabel("search")).toBe(true);
    expect(isStandaloneSearchBoxLabel("Search:")).toBe(true);
    expect(isStandaloneSearchBoxLabel("Search jobs")).toBe(true);
    expect(isStandaloneSearchBoxLabel("Filter roles")).toBe(true);
    expect(isStandaloneSearchBoxLabel("Szukaj")).toBe(true);
    expect(isStandaloneSearchBoxLabel("Search keywords")).toBe(true);

    // Genuine applicant form questions like bare "Keywords" stay untouched.
    expect(isStandaloneSearchBoxLabel("Keywords")).toBe(false);
    expect(isStandaloneSearchBoxLabel("Keywords *")).toBe(false);

    expect(
      isStandaloneSearchBoxLabel("Search engine optimization experience"),
    ).toBe(false);
    expect(isStandaloneSearchBoxLabel("Full name *")).toBe(false);
    expect(isStandaloneSearchBoxLabel("Expected pay (B2B - PLN/h netto)")).toBe(
      false,
    );
    expect(isStandaloneSearchBoxLabel("How did you hear about us?")).toBe(
      false,
    );
  });

  test("isNonApplicationSearchAnswer filters job-board search noise while preserving real answers", () => {
    const noisyListingSearch = {
      fieldKey:
        "https://employer.example.test/jobs||field:text:0|Join us — search — Browse open roles",
      control: "text" as const,
      sourceId: "observed.c1",
      question:
        "Join us — search — Browse open roles Remote Hybrid All Engineering Kotlin Developer",
      written: false,
    };
    expect(
      isNonApplicationSearchAnswer(
        noisyListingSearch,
        "https://employer.example.test/job/95448019-af74-49fa-9bbc-4f8867b1f877",
      ),
    ).toBe(true);

    // Written search input on a separate /jobs listing path vs a specific /job/<id> card
    expect(
      isNonApplicationSearchAnswer(
        {
          ...noisyListingSearch,
          sourceId: "chosen.c1",
          written: true,
        },
        "https://employer.example.test/job/95448019-af74-49fa-9bbc-4f8867b1f877",
      ),
    ).toBe(true);

    // Real form fields stay untouched
    expect(
      isNonApplicationSearchAnswer(
        {
          fieldKey:
            "https://employer.example.test/job/95448019||field:text:0|Full name",
          control: "text",
          sourceId: "profile.fullName",
          question: "Full name *",
          written: false,
        },
        "https://employer.example.test/job/95448019",
      ),
    ).toBe(false);

    expect(
      isNonApplicationSearchAnswer(
        {
          fieldKey:
            "https://employer.example.test/job/95448019||field:checkbox:0|Search consent",
          control: "checkbox",
          sourceId: "observed.c2",
          question: "search",
          written: false,
        },
        "https://employer.example.test/job/95448019",
      ),
    ).toBe(false);
  });

  test("sanitizeReviewGroundingEntries removes raw answerLibrary and form_answer keys and deduplicates cleanly", () => {
    expect(
      sanitizeReviewGroundingEntries(
        [
          "Expected pay from preferences.compensation: EUR 2,000-4,000/month net",
          "answerLibrary.form_answer_31",
        ],
        {
          answerSource:
            'your saved answer "Salary expectation: is the pay range gross or net?"',
          humanizeFactKeys: true,
        },
      ),
    ).toEqual([
      "Expected pay from Profile pay preference: EUR 2,000-4,000/month net",
      'your saved answer "Salary expectation: is the pay range gross or net?"',
    ]);

    expect(
      sanitizeReviewGroundingEntries(
        [
          "Saved answer form_answer_32: open to sponsorship when required",
          "answerLibrary.form_answer_32",
        ],
        {
          savedAnswersById: new Map([
            ["form_answer_32", "Do you require visa sponsorship?"],
          ]),
        },
      ),
    ).toEqual([
      "Saved answer: open to sponsorship when required",
      'your saved answer "Do you require visa sponsorship?"',
    ]);

    expect(
      sanitizeReviewGroundingEntries(["answerLibrary.form_answer_99"], {}),
    ).toEqual(["your saved answer"]);

    expect(
      sanitizeReviewUserLabel(
        "Attach document_resume_resume_7_draft_abc via answerLibrary.form_answer_31",
        {
          resolveDocumentName: () => "alex-resume.pdf",
          savedAnswersById: new Map([["form_answer_31", "Expected pay"]]),
        },
      ),
    ).toBe('Attach alex-resume.pdf via your saved answer "Expected pay"');
  });
});
