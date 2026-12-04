import { describe, expect, it } from "vitest";

import {
  createApplySystemPrompt,
  describeObservation,
  describeObservationUpdate,
} from "./apply-prompts";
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
  describe.each([
    "prepare_only",
    "confirm_before_submit",
    "autonomous_submit",
  ] as const)("%s", (mode) => {
    const prompt = createApplySystemPrompt(promptConfig(mode)).replace(
      /\s+/gu,
      " ",
    );

    it("batches visible fields, preserves edit semantics and verifies parsed dates", () => {
      expect(prompt).toContain(
        "On EVERY step including the first, batch ALL visible answerable fields and available files in ONE fill_fields",
      );
      expect(prompt).toContain(
        "searchable pickers, multi-selects, checkboxes, radios and uploads",
      );
      expect(prompt).toContain("Hispanic/Latino before Race");
      expect(prompt).toContain(
        "while other failures (including an unchanged-page picker miss) keep it going",
      );
      expect(prompt).toContain(
        "Use thenContinue for Next/Continue when all required fields are answered",
      );
      expect(prompt).toContain(
        "In Send for me, read the fresh view then use submit_application",
      );
      expect(prompt).toContain(
        'type replaces text, so skip ControlOrMeta+A. Pass text: "" to clear text or <input type="date">',
      );
      expect(prompt).toContain(
        "Verify parsed work and education dates against Profile",
      );
      expect(prompt).toContain(
        'Clear bogus end dates for ongoing roles and select "Currently work here" or "Present"',
      );
      expect(prompt).toContain(
        "Leave optional exact dates empty when only years are known",
      );
      expect(prompt).toContain(
        "without long optional tag loops when the resume already lists them",
      );
    });

    it("grounds form answers and asks only for missing commitments", () => {
      expect(prompt).toContain(
        "Check work mode and dates before claiming remote tenure",
      );
      expect(prompt).toContain(
        "Missing records do not establish No for a specific factual question",
      );
      expect(prompt).toContain(
        "Answer open-ended experience, technical and confidence questions from recorded skills and examples",
      );
      expect(prompt).toContain(
        "storedFactId is optional. Omit it for a different answer",
      );
      expect(prompt).toContain("Read workEligibility.willingToTravel");
      expect(prompt).toContain(
        "Generic willingness to travel or relocate establishes neither office cadence nor international travel frequency and duration",
      );
      expect(prompt).toContain("Ask only for the missing commitment");
      expect(prompt).toContain(
        'Privacy or visibility blocklist fields (e.g. "Which companies should NOT see your profile?" or "Hide my profile from...") ask a visibility preference, NOT your current employer',
      );
      expect(prompt).toContain(
        "Keep reusable questions concise and employer-neutral",
      );
      expect(prompt).toContain(
        "For choice questions, mirror the site's actual question and option meanings accurately without inverting or distorting what any option selects",
      );
      expect(prompt).toContain("{ref, question}");
    });

    it("uses live eligibility and saved history to decline, and records narrower locations", () => {
      expect(prompt).toContain(
        "Distinguish country-restricted physical residence or physical presence from legal work authorization",
      );
      expect(prompt).toContain(
        "legal work authorization alone does not satisfy the physical-residence requirement",
      );
      expect(prompt).toContain(
        'For a known hard conflict (e.g. residence, authorization, language), call finish with outcome: "declined"',
      );
      expect(prompt).toContain(
        "Reassess and report material discrepancies between the live posting and stored listing",
      );
      expect(prompt).toContain(
        "finish with employerPageLocation, even on decline or handoff",
      );
      expect(prompt).toContain(
        'If confirmed sends exhaust an employer-wide cap, cooldown or duplicate-role limit, finish with outcome: "declined" and explain the limit and prior sends',
      );
    });

    it("applies saved terms, separates optional consent and derives concise pay answers", () => {
      expect(prompt).toContain(
        "Terms cover required agreements, including arbitration and required privacy",
      );
      expect(prompt).toContain("choose the offered opt-out or ask if none");
      expect(prompt).toContain(
        "Choose No or leave optional feature consent (e.g. AI recording/fraud analysis) unless specifically authorized",
      );
      expect(prompt).toContain(
        "Use a clean number or range unless prose is requested",
      );
      expect(prompt).toContain(
        "Put conversion math and estimates in groundedIn",
      );
      expect(prompt).toContain("Annualize monthly pay × 12");
      expect(prompt).toContain(
        "Let the field's stated tax basis govern first: if a field explicitly asks for net pay, enter net pay in the requested period and currency without inflating to gross; if the field's tax basis is unstated or ambiguous, follow the posting's stated band or default to annual gross.",
      );
      expect(prompt).toContain(
        "explicitly apply the net-to-gross tax multiplier before currency conversion — never enter raw annualized net pay (such as net monthly × 12) into an annual gross salary field",
      );
      expect(prompt).not.toContain(
        "asks for annual gross (or the posting states a gross USD/EUR band)",
      );
      expect(prompt).toContain(
        "choose a consistent mid-to-upper target, starting at the midpoint unless an overlapping published band supports another anchor",
      );
    });

    it("carries out enabled consent without asking the person again", () => {
      const config = promptConfig(mode);
      config.authority.preApprovedAttestationKinds = [
        ...config.authority.preApprovedAttestationKinds,
        "marketing_contact_consent",
      ];
      const enabled = createApplySystemPrompt(config).replace(/\s+/gu, " ");
      expect(enabled).toMatch(
        /Enabled declarations: [^.]+marketing or future-role contact consent\./u,
      );
      expect(enabled).toContain(
        "The person has already authorized you to accept each listed declaration. Tick the matching checkbox or select the acceptance without asking again.",
      );
      expect(enabled).toContain(
        "When marketing or future-role contact consent is enabled, it covers recruitment marketing, talent pools and company updates bundled with the application.",
      );
      expect(enabled).toContain(
        "If a checkbox also includes a distinct commitment outside the enabled declarations, ask only about that commitment.",
      );
    });

    it("requires evidence before an own-browser handoff and reports only completed work", () => {
      expect(prompt).toContain("Make a genuine attempt in Nestor's browser");
      expect(prompt).toContain(
        "highly confident server-side verification rejects Nestor's browser after a real attempt",
      );
      expect(prompt).toContain(
        'explicit Turnstile, hCaptcha or DataDome rejection, an explicit verification-refusal banner or server message (such as "error verifying your application"), or security refusals repeatedly wiping uploads after recovery attempts',
      );
      expect(prompt).toContain(
        "A challenge or status code alone is insufficient",
      );
      expect(prompt).toContain("Stop unchanged retries/refills once confirmed");
      expect(prompt).not.toContain("two explicit");
      expect(prompt).not.toContain("repeated HTTP 400");
      expect(prompt).toContain(
        "stop further submit_application presses immediately, and call finish with needsPerson: true and onPage: own_browser instead of retrying again",
      );
      expect(prompt).toContain(
        "Without the selected CV after repeated failures, skip finishWhenReady and Send",
      );
      expect(prompt).toMatch(
        /do not re-upload wiped files or refill wiped fields/iu,
      );
      expect(prompt).not.toContain("The filled page remains in Nestor");
      expect(prompt).toContain("onPage: captcha");
      expect(prompt).toContain(
        "For own_browser, finish with needsPerson: true and a forPerson item",
      );
      expect(prompt).toContain("opens the public form or posting apply URL");
      expect(prompt).toContain(
        "Give the selected resume file path and point to the copyable Answer sheet if answers or a letter were filled",
      );
      expect(prompt).toContain(
        "Otherwise explain that the fields also need filling there",
      );
      expect(prompt).toContain(
        'Say "already signed in" if the session was active',
      );
    });

    it("checks uncertain sends, reuses the same intent for email verification and respects the saved send choice", () => {
      expect(prompt).toContain(
        "Before another send after outcome_uncertain, check employer application history or mailbox",
      );
      expect(prompt).toContain(
        "Use record_send_investigation even for an empty search",
      );
      expect(prompt).toContain(
        "Read page and requests, then record_send_outcome by sendCallId",
      );
      expect(prompt).toContain(
        "Read emailed codes in signed-in Gmail in a second tab, return and type the code",
      );
      expect(prompt).toContain(
        "Use record_verification_code_lookup while still in the mailbox",
      );
      expect(prompt).toContain(
        "that observed code form continues the original sendCallId",
      );
      expect(prompt).toContain(
        "Keep verification codes, mailbox URLs and message text out of reports, answers and evidence",
      );
      expect(prompt).toContain(
        mode === "autonomous_submit"
          ? "Send a complete form with submit_application"
          : "leaving the final send to the person",
      );
    });

    it("surfaces an own-words declaration before drafting its essays", () => {
      expect(prompt).toContain(
        "When an explicit own-words or no AI-generated content declaration covers essays, surface it with needsPerson before drafting those essays. If you already drafted any, tell the person which ones.",
      );
    });

    it("separates phone dialing codes from country-list fallbacks, allows backupPhone only when primary is unavailable, and instructs ask-once policy reuse", () => {
      expect(prompt).toMatch(
        /preserving \+<countryCode> if the prefix resets, verifying the read-back code, and never stretching a location fallback to a phone code/iu,
      );
      expect(prompt).toMatch(
        /only when the primary calling code isn't offered or is mislisted, use backupPhone if saved with a calling code the picker offers and confirms on read-back \(never replace an available primary calling code\), otherwise follow a saved dialing-code policy \(including across sites\) or ask once via a plain-text forPerson question/iu,
      );
    });
  });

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

  it("surfaces only an option preview (no full choices list) for controls with > 8 options while keeping <= 8 inline", () => {
    const longOptions = [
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
    const shortOptions = ["Yes", "No", "Prefer not to say"];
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
            options: longOptions,
            selectedOptionLabel: "",
          },
          {
            index: 1,
            tagName: "select",
            inputType: "select",
            role: "",
            id: "authorized",
            name: "authorized",
            label: "Work authorized",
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
            options: shortOptions,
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
    expect(rendered).not.toContain("choices: Afghanistan +93");
    expect(rendered).not.toContain("Austria +43");
    expect(rendered).toContain("choices: Yes | No | Prefer not to say");
  });

  it("excludes giant open combobox listbox dumps from choices, Other clickable things, and Page text update while keeping small autocompletes", () => {
    const schools = Array.from(
      { length: 2820 },
      (_, index) => `School Option ${String(index + 1).padStart(4, "0")}`,
    );
    const closed = buildApplyFormObservation(
      {
        url: "https://apply.example.test/greenhouse",
        title: "Apply",
        bodyText: "Education\nSchool\nDegree\nSubmit application",
        controls: [
          {
            index: 0,
            tagName: "input",
            inputType: "text",
            role: "combobox",
            id: "school",
            name: "school",
            label: "School",
            groupLabel: "Education",
            placeholder: "Select...",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "",
            checked: false,
            multiple: false,
            options: [],
            selectedOptionLabel: "",
          },
        ],
        actions: [],
        links: [],
        headings: [],
        clickables: [
          {
            index: 0,
            label: "Dismiss banner",
            role: "button",
            tagName: "div",
            visible: true,
            disabled: false,
            topOffset: 10,
          },
        ],
        openedTabs: [],
        loading: false,
        validationErrors: [],
        stepLabel: null,
      },
      "2026-12-03T10:00:00.000Z",
    );
    const open = buildApplyFormObservation(
      {
        url: "https://apply.example.test/greenhouse",
        title: "Apply",
        bodyText: `Education\nSchool\n${schools.join("\n")}\nDegree\nSubmit application`,
        controls: [
          {
            index: 0,
            tagName: "input",
            inputType: "text",
            role: "combobox",
            id: "school",
            name: "school",
            label: "School",
            groupLabel: "Education",
            placeholder: "Select...",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "",
            checked: false,
            multiple: false,
            options: schools,
            selectedOptionLabel: "",
          },
        ],
        actions: [],
        links: [],
        headings: [],
        clickables: [
          {
            index: 0,
            label: "Dismiss banner",
            role: "button",
            tagName: "div",
            visible: true,
            disabled: false,
            topOffset: 10,
          },
        ],
        openedTabs: [],
        loading: false,
        validationErrors: [],
        stepLabel: null,
      },
      "2026-12-03T10:00:01.000Z",
    );

    const full = describeObservation(open);
    const update = describeObservationUpdate(open, closed);
    expect(full).toContain(
      'option preview (2820 choices, e.g. "School Option 0001", "School Option 0002", "School Option 0003")',
    );
    expect(full).not.toContain("choices: School Option");
    expect(full).not.toContain("School Option 1500");
    expect(full).toContain("Dismiss banner");
    expect(full.length).toBeLessThan(2000);
    expect(update).not.toContain("Other clickable things:");
    expect(update).not.toContain("Page text update:");
    expect(update).not.toContain("School Option 1500");
    expect(update.length).toBeLessThan(1000);

    // Two concurrent 5-option listboxes (10 total role="option" clickables) keep all 10
    // clickable handles, even alongside a separate large combobox sharing an option label.
    const twoSmallLists = buildApplyFormObservation(
      {
        url: "https://apply.example.test/two-lists",
        title: "Apply",
        bodyText:
          "Alpha\nAlpha 1\nAlpha 2\nAlpha 3\nAlpha 4\nShared Label\nBeta\nBeta 1\nBeta 2\nBeta 3\nBeta 4\nBeta 5",
        controls: [
          {
            index: 0,
            tagName: "input",
            inputType: "text",
            role: "combobox",
            id: "school",
            name: "school",
            label: "School",
            groupLabel: "Education",
            placeholder: "Select...",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "",
            checked: false,
            multiple: false,
            options: ["Shared Label", ...schools.slice(0, 104)],
            selectedOptionLabel: "",
          },
        ],
        actions: [],
        links: [],
        headings: [],
        clickables: [
          ...[
            "Alpha 1",
            "Alpha 2",
            "Alpha 3",
            "Alpha 4",
            "Shared Label",
            "Beta 1",
            "Beta 2",
            "Beta 3",
            "Beta 4",
            "Beta 5",
          ].map((label, index) => ({
            index,
            label,
            role: "option",
            tagName: "div",
            visible: true,
            disabled: false,
            topOffset: 50 + index * 20,
          })),
        ],
        openedTabs: [],
        loading: false,
        validationErrors: [],
        stepLabel: null,
      },
      "2026-12-03T10:00:02.000Z",
    );
    const twoSmallText = describeObservation(twoSmallLists);
    for (const label of [
      "Alpha 1",
      "Alpha 4",
      "Shared Label",
      "Beta 1",
      "Beta 5",
    ]) {
      expect(twoSmallText).toContain(label);
    }
    expect(twoSmallText).toContain("- e4: Shared Label");
    expect(twoSmallText).toContain("- e9: Beta 5");
  });

  it("preserves page text of two small listboxes whose combined labels overlap a large combobox", () => {
    const smallLabels = [
      "Alpha 1",
      "Alpha 2",
      "Alpha 3",
      "Alpha 4",
      "Alpha 5",
      "Beta 1",
      "Beta 2",
      "Beta 3",
      "Beta 4",
      "Beta 5",
    ];
    const largeOptions = [
      ...smallLabels,
      ...Array.from({ length: 20 }, (_, i) => `Extra ${i + 1}`),
    ];
    const obs = buildApplyFormObservation(
      {
        url: "https://apply.example.test/overlap",
        title: "Apply",
        headings: [{ level: 1, text: "Apply" }],
        bodyText: `Choose\n${smallLabels.join("\n")}\nFooter`,
        controls: [
          {
            index: 0,
            tagName: "input",
            inputType: "text",
            role: "combobox",
            id: "a",
            name: "a",
            label: "Small A",
            groupLabel: "",
            placeholder: "",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "",
            checked: false,
            multiple: false,
            options: smallLabels.slice(0, 5),
            selectedOptionLabel: "",
          },
          {
            index: 1,
            tagName: "input",
            inputType: "text",
            role: "combobox",
            id: "b",
            name: "b",
            label: "Small B",
            groupLabel: "",
            placeholder: "",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "",
            checked: false,
            multiple: false,
            options: smallLabels.slice(5),
            selectedOptionLabel: "",
          },
          {
            index: 2,
            tagName: "input",
            inputType: "text",
            role: "combobox",
            id: "large",
            name: "large",
            label: "Large Picker",
            groupLabel: "",
            placeholder: "",
            autocomplete: "",
            required: false,
            invalid: false,
            validationMessage: "",
            disabled: false,
            readOnly: false,
            visible: true,
            value: "",
            checked: false,
            multiple: false,
            options: largeOptions,
            selectedOptionLabel: "",
          },
        ],
        actions: [],
        links: [],
        clickables: [],
        openedTabs: [],
        loading: false,
        validationErrors: [],
        stepLabel: null,
      },
      "2026-12-03T10:00:05.000Z",
    );
    const rendered = describeObservation(obs);
    for (const label of smallLabels) {
      expect(rendered).toContain(label);
    }
  });
});
