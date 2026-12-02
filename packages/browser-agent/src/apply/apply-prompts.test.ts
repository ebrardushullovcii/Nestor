import { describe, expect, it } from "vitest";

import { createApplySystemPrompt, describeObservation } from "./apply-prompts";
import { buildApplyFormObservation } from "./page-hands";
import { applicationResumeFactsMessage } from "./model-facts";
import type { ApplyAgentConfig } from "./types";

function promptConfig(
  mode: ApplyAgentConfig["authority"]["mode"] = "autonomous_submit",
): ApplyAgentConfig {
  return {
    hands: {} as ApplyAgentConfig["hands"],
    authority: {
      mode,
      submitAuthorized: mode === "autonomous_submit",
      preApprovedAttestationKinds: [
        "truthfulness_certification",
        "privacy_notice_acknowledgement",
        "terms_acceptance",
      ],
      salaryDisclosure: "answer_from_profile",
      allowedOrigins: ["https://jobs.replica.test"],
    },
    sources: {} as ApplyAgentConfig["sources"],
    application: {
      jobId: "job-1",
      applicationId: "app-1",
      startingUrl: "https://jobs.replica.test/apply/1",
    },
    siteLabel: "Replica ATS",
  };
}

describe("createApplySystemPrompt", () => {
  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "tells the model to verify auto-parsed dates and clear bogus end dates on current roles (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        "Verify auto-parsed work-history and education dates against the applicant's Profile",
      );
      expect(prompt).toContain(
        "clear bogus end dates (such as today's date) on ongoing or current roles",
      );
      expect(prompt).toContain(
        'select "Currently work here" or "Present" when offered',
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "clarifies that generic travel or relocation willingness does not establish a recurring office cadence (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        "generic travel or relocation willingness does not establish a recurring weekly or monthly in-office attendance cadence in another city or country unless explicitly recorded in the Profile or saved answers",
      );
      expect(prompt).toContain(
        "If a required compound question includes a travel or schedule commitment",
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "hands off promptly after repeated upload refusals and keeps own_browser Answer sheet guidance honest (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        "clears or rejects the selected resume again after a second real attempt without progress",
      );
      expect(prompt).toContain(
        "Hand off promptly instead of repeating identical uploads",
      );
      expect(prompt).toContain(
        "use the card’s copyable Answer sheet and selected resume file path only when you have actually filled answers or a letter on the form",
      );
      expect(prompt).toContain(
        "use the card’s copyable Answer sheet and resume file path only when you have actually filled answers or a letter on the form",
      );
      expect(prompt).toContain(
        "if blocked before filling fields (such as on an initial CV upload step), point them to the selected resume file path and say the form fields still need to be filled in their browser",
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "teaches type(ref, '') clearing, no redundant ControlOrMeta+A, and year-only date precision (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        'Pass text: "" (empty string) with type to clear an unwanted or bogus text or date field (including <input type="date">)',
      );
      expect(prompt).toContain(
        "already replaces any existing value in the field, so do not burn a separate ControlOrMeta+A turn",
      );
      expect(prompt).toContain(
        'When the Profile only states years (such as 2017–2018) without month or day, clear (with type and text: "") or leave optional exact-date controls empty instead of keeping parser-invented Jan 1 or Dec 1 dates',
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "covers work-mode chronology, optional feature consent, employer quotas, honest storedFactId, and stale listings (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        'do not claim "fully remote since <year>" when an earlier role in that range is recorded as hybrid or onsite',
      );
      expect(prompt).toContain(
        'optional Yes/No consent for a separate feature (such as AI interview-recording or fraud-analysis software when "No" is offered) is not a required application agreement',
      );
      expect(prompt).toContain(
        "company-wide submission cap, cooling-off period, or duplicate-role limit",
      );
      expect(prompt).toContain(
        'stop honestly by calling finish with outcome: "declined" and report the quota and prior sends',
      );
      expect(prompt).toContain(
        "Never cite a storedFactId whose saved value contradicts the option actually chosen",
      );
      expect(prompt).toContain(
        "If the live employer posting reveals materially different core requirements from the stored listing record",
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "aligns marketing consent with saved settings, keeps recruiter-visible salary answers concise, and requires truthful sign-in reporting (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).not.toContain(
        "Never accept all cookies, optional tracking or marketing consent.",
      );
      expect(prompt).toContain(
        "for marketing or future-role contact consent, follow the person's saved declaration settings",
      );
      expect(prompt).toContain(
        "Put ONLY the clean number or concise range in the employer-visible form field",
      );
      expect(prompt).toContain(
        "put the conversion math and estimate note in groundedIn instead",
      );
      expect(prompt).toContain(
        "when the browser session was already authenticated before the run, state 'already signed in'",
      );
    },
  );

  it("compacts oversized priorSiteSends evidence and omits empty priorSiteSends in resume facts", () => {
    const empty = applicationResumeFactsMessage({}, "Opening view", {
      origin: "https://job-boards.greenhouse.io",
      outcomes: [],
    });
    expect(empty).not.toContain("Previously recorded send outcomes");

    const huge = `Verification refused. ${"raw-html-dump ".repeat(400)}`;
    const filled = applicationResumeFactsMessage({}, "Opening view", {
      origin: "https://job-boards.greenhouse.io",
      outcomes: [
        {
          outcome: "not_submitted",
          attemptedAt: "2026-12-01T10:00:00.000Z",
          evidence: [huge],
        },
      ],
    });
    expect(filled).toContain("Previously recorded send outcomes");
    expect(filled).toContain("Verification refused.");
    expect(filled.length).toBeLessThan(2000);
  });

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "guides EEO decline-to-self-identify, Workday optional skills efficiency, and consistent salary derivation (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        "When voluntary self-identification (gender, ethnicity, veteran, disability) is enabled and a required demographic or equal-opportunity question has no recorded answer in Profile or saved answers",
      );
      expect(prompt).toContain(
        'choose the form\'s decline/opt-out option ("I don\'t wish to answer", "Decline to self-identify", "Prefer not to say", or equivalent) if offered — only pause in Needs you if no decline or opt-out option is offered',
      );
      expect(prompt).toContain(
        "For optional free-form skill-tag inputs (such as Workday's Skills widget), do not spend dozens of turns adding optional skill tags one by one",
      );
      expect(prompt).toContain(
        "apply a consistent, realistic mid-to-upper target conversion matching the form's requested currency, period, and tax basis",
      );
      expect(prompt).toContain(
        "rather than swinging arbitrarily between different numbers across applications",
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "guides employer-neutral {ref, question} phrasing, direct answers for recorded skills/tools, and consistent net-monthly salary conversion (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain("{ref, question}");
      expect(prompt).toContain(
        "Keep reusable forPerson questions concise and employer-neutral",
      );
      expect(prompt).toContain(
        "Answer open-ended prose or confidence questions about tools, languages, or skills already recorded in the person's Profile, original imported resume, or saved answers",
      );
      expect(prompt).toContain(
        "when converting a saved after-tax (net) monthly range into annual gross or net pay in EUR, GBP, or USD",
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "distinguishes country-restricted physical residence from legal work authorization consistently and answers resume-covered narratives directly (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        "Distinguish country-restricted physical residence or physical presence from legal work authorization, and apply the exact same decision rule consistently across applications.",
      );
      expect(prompt).toContain(
        "If the live posting or form requires current physical residence or physical presence inside a restricted country and the person resides outside it, legal work authorization alone does not satisfy the physical-residence requirement",
      );
      expect(prompt).toContain(
        "Absence is not a negative fact either — that rule applies to specific factual disclosures, boolean qualifications, or unrecorded personal preferences",
      );
      expect(prompt).toContain(
        "when a question asks for an open-ended experience narrative, technical example, architecture/design story, or skills description on topics present in the person's Profile, original imported resume, or saved answers",
      );
      expect(prompt).toContain(
        "write a grounded answer from the record instead of sending it to Needs you",
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "covers declined cap exits, fill_fields EEO ordering, workEligibility.willingToTravel, and CAPTCHA refusal handoffs (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain('calling finish with outcome: "declined"');
      expect(prompt).toContain(
        "Batch multi-field and multi-select updates via fill_fields rather than serial single-field calls",
      );
      expect(prompt).toContain("fill Hispanic/Latino before Race");
      expect(prompt).toContain("workEligibility.willingToTravel");
      expect(prompt).toContain(
        "There was a problem verifying this submission with CAPTCHA",
      );
      expect(prompt).toContain(
        "hand off immediately using finish with needsPerson: true and an appropriate forPerson item",
      );
      expect(prompt).toContain("onPage: own_browser");
    },
  );

  it("surfaces a concise option format preview for long dropdowns without truncating choices", () => {
    const options = [
      "Afghanistan +93",
      "Albania +355",
      "Algeria +213",
      "Austria +43",
      "Belgium +32",
      "Croatia +385",
      "France +33",
      "Germany +49",
      "Kosovo +383",
      "United Kingdom +44",
    ];
    const observation = buildApplyFormObservation(
      {
        url: "https://apply.example.test/form",
        title: "Apply",
        bodyText: "Apply",
        controls: [
          {
            index: 0,
            tagName: "select",
            inputType: "select",
            role: "",
            id: "country_code",
            name: "country_code",
            label: "Phone country code",
            groupLabel: "",
            placeholder: "",
            autocomplete: "",
            required: true,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "",
            checked: false,
            multiple: false,
            options,
            selectedOptionLabel: "",
          },
        ],
        actions: [],
        links: [],
        headings: [],
        clickables: [],
        openedTabs: [],
        loading: false,
        validationErrors: [],
        stepLabel: null,
      },
      "2026-12-02T10:00:00.000Z",
    );
    const rendered = describeObservation(observation);
    expect(rendered).toContain(
      'option preview (10 choices, e.g. "Afghanistan +93", "Albania +355", "Algeria +213")',
    );
    for (const option of options) {
      expect(rendered).toContain(option);
    }
  });
});
