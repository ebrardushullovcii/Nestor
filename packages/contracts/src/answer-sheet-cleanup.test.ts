import { describe, expect, test } from "vitest";
import {
  isCookieConsentControlAnswer,
  isJobPostingSummaryMetadataAnswer,
  isNonApplicationFormNoiseAnswer,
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

  test("isCookieConsentControlAnswer and isNonApplicationFormNoiseAnswer drop cookie banners while preserving candidate privacy consents", () => {
    expect(
      isCookieConsentControlAnswer({
        control: "checkbox",
        sourceId: "observed.c7",
        question: "This website uses cookies — Consent Selection — Necessary",
        written: false,
      }),
    ).toBe(true);
    expect(
      isCookieConsentControlAnswer({
        control: "checkbox",
        sourceId: "observed.c11",
        question:
          "This website uses cookies — Necessary — 95 Necessary cookies help make a website usable by enabling basic functions.",
        written: false,
      }),
    ).toBe(true);
    expect(
      isNonApplicationFormNoiseAnswer({
        control: "checkbox",
        sourceId: "observed.c9",
        question: "Cookie Preferences — Strictly Necessary Cookies",
        written: false,
      }),
    ).toBe(true);
    expect(
      isNonApplicationFormNoiseAnswer({
        control: "checkbox",
        sourceId: "observed.c10",
        question: "Analytics cookies",
        written: false,
      }),
    ).toBe(true);

    // Real candidate / recruitment privacy & data-retention consents stay intact.
    expect(
      isNonApplicationFormNoiseAnswer({
        control: "checkbox",
        sourceId: "declaration.privacy",
        question:
          "I acknowledge the Candidate Privacy Notice and consent to processing my application data for recruiting purposes.",
        written: false,
      }),
    ).toBe(false);
    expect(
      isNonApplicationFormNoiseAnswer({
        control: "checkbox",
        sourceId: "declaration.privacy_cookies",
        question:
          "I agree to the Privacy and Cookie Settings Policy and authorize personal data processing.",
        written: false,
      }),
    ).toBe(false);
    expect(
      isNonApplicationFormNoiseAnswer({
        control: "checkbox",
        sourceId: "declaration.talent_pool",
        question: "Keep my resume in your talent pool for future roles.",
        written: false,
      }),
    ).toBe(false);
    expect(
      isNonApplicationFormNoiseAnswer({
        control: "text",
        sourceId: "written.c1",
        question:
          "Describe your experience building browser cookie consent tools",
        written: true,
      }),
    ).toBe(false);
  });

  test("sanitizeReviewGroundingEntries humanizes contactFacts.urls.* and related dotted keys cleanly", () => {
    expect(
      sanitizeReviewGroundingEntries(
        [
          "contactFacts.urls.professionalProfile",
          "contactFacts.urls.portfolio",
          "contactFacts.urls.codeProfile",
          "contactFacts.urls.website",
          "contactFacts.phone.number",
          "contactFacts.backupPhone.callingCode",
          "links.professionalProfile",
          "name.full",
          "contactFacts.urls.customBlog",
        ],
        { humanizeFactKeys: true, dedupe: true },
      ),
    ).toEqual([
      "Profile LinkedIn",
      "Profile portfolio",
      "Profile GitHub",
      "Profile website",
      "Profile primary phone",
      "Profile backup phone calling code",
      "Profile full name",
      "Profile custom blog link",
    ]);
  });

  test("isJobPostingSummaryMetadataAnswer and isNonApplicationFormNoiseAnswer suppress non-review job-posting |summary:* rows across all hosts while preserving multi-step Review summary rows", () => {
    // Listing-page <dl> metadata rows on arbitrary hosts (e.g. startup boards, careers pages).
    expect(
      isJobPostingSummaryMetadataAnswer(
        {
          fieldKey:
            "https://startup-board.example.test/jobs/70713|summary:salary",
          sourceId: "observed.summary_0",
          source: "shown in the form summary",
          question: "Salary",
          written: false,
          groundedIn: [],
        },
        "https://startup-board.example.test/jobs/70713",
      ),
    ).toBe(true);
    expect(
      isNonApplicationFormNoiseAnswer(
        {
          fieldKey:
            "https://careers.example.test/careers/ml-eng|summary:visa sponsorship",
          sourceId: "observed.summary_3",
          source: "shown in the form summary",
          question: "Visa sponsorship",
          written: false,
          groundedIn: [],
        },
        "https://careers.example.test/careers/ml-eng",
      ),
    ).toBe(true);
    // Cross-path summary row captured on listing page when card URL moved to application form.
    expect(
      isNonApplicationFormNoiseAnswer(
        {
          fieldKey:
            "https://startup-board.example.test/jobs/70713|summary:custom overview",
          sourceId: "observed.summary_1",
          source: "shown in the form summary",
          question: "Custom overview",
          written: false,
          groundedIn: [],
        },
        "https://startup-board.example.test/application/personal",
      ),
    ).toBe(true);

    // Genuine multi-step application Review summary rows on the Review page stay intact.
    expect(
      isNonApplicationFormNoiseAnswer(
        {
          fieldKey: "https://ats.example.test/apply/review|summary:full name",
          sourceId: "observed.summary_0",
          source: "shown in the form summary",
          question: "Full name",
          written: false,
          groundedIn: [],
        },
        "https://ats.example.test/apply/review",
      ),
    ).toBe(false);
    expect(
      isNonApplicationFormNoiseAnswer(
        {
          fieldKey:
            "https://ats.example.test/apply/review|summary:referral code",
          sourceId: "observed.summary_4",
          source: "shown in the form summary",
          question: "Referral code",
          written: false,
          groundedIn: [],
        },
        "https://ats.example.test/apply/review",
      ),
    ).toBe(false);
    expect(
      isNonApplicationFormNoiseAnswer(
        {
          fieldKey: "https://ats.example.test/apply/review|summary:location",
          sourceId: "observed.summary_5",
          source: "shown in the form summary",
          question: "Location",
          written: false,
          groundedIn: [],
        },
        "https://ats.example.test/apply/review",
      ),
    ).toBe(false);
    expect(
      isNonApplicationFormNoiseAnswer(
        {
          fieldKey: "https://ats.example.test/apply/review|summary:salary",
          sourceId: "observed.summary_6",
          source: "shown in the form summary",
          question: "Salary",
          written: false,
          groundedIn: [],
        },
        "https://ats.example.test/apply/review",
      ),
    ).toBe(false);
    // Agent-written answers are never dropped as summary metadata.
    expect(
      isNonApplicationFormNoiseAnswer(
        {
          fieldKey: "https://ats.example.test/apply|field:text:0|salary",
          sourceId: "preferences.compensation",
          source: "from your preferences",
          question: "Salary",
          written: true,
          groundedIn: ["Profile pay preference"],
        },
        "https://ats.example.test/apply",
      ),
    ).toBe(false);
  });
});
