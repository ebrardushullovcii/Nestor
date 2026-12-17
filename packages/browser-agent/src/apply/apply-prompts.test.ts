import { describe, expect, it } from "vitest";

import {
  applyObservationView,
  createApplySystemPrompt,
  createApplyUserPrompt,
  describeObservation,
  describeObservationUpdate,
  formatApplyObservationView,
} from "./apply-prompts";
import { observedCommittedCallingCode } from "./phone-answer";
import { buildApplyFormObservation } from "./page-hands";
import { applicationResumeFactsMessage } from "./model-facts";
import { LANGUAGE_REQUIREMENT_RULE } from "../shared-eligibility";
import { describeBrowserPermissions } from "../browser-permission-policy";
import type { ApplyAgentConfig } from "./types";

function promptConfig(
  mode: ApplyAgentConfig["authority"]["mode"] = "autonomous_submit",
): ApplyAgentConfig {
  return {
    // The task includes UTC milliseconds. A wall clock ending in :01.350Z
    // would otherwise look like a hard-coded pay multiplier in the prompt.
    now: () => new Date("2026-11-09T08:30:00.000Z"),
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

function taskConfig(
  mode: ApplyAgentConfig["authority"]["mode"],
): ApplyAgentConfig {
  const config = promptConfig(mode);
  config.sources.posting = {
    ...config.sources.posting,
    title: "Engineer",
    company: "Acme",
  };
  return config;
}

describe("createApplySystemPrompt", () => {
  it("gives a retry the original call to check before filling, distinct from a first application", () => {
    const config = promptConfig();
    config.sources.posting = { ...config.sources.posting, title: "Analyst", company: "Acme" };
    const first = createApplyUserPrompt(config);
    expect(first).not.toContain("Earlier sends");
    expect(first).toContain("Keep correct committed answers");
    expect(first).toContain("Only refill what is missing, wrong or rejected.");
    const retry = createApplyUserPrompt({
      ...config,
      reportedNonDeliveries: [{
        sendCallId: "call_original",
        attemptedAt: "2026-11-09T08:30:00Z",
        reportedAt: "2026-11-09T08:40:00Z",
        actionIssued: null,
        destination: { origin: "https://jobs.replica.test", safePath: "/apply/1" },
      }],
    });
    expect(retry).toContain("call_original");
    expect(retry).toContain("The person marked");
    expect(retry).toContain("Before filling or sending");
    expect(retry).toContain("record_send_outcome with the original sendCallId");
    expect(retry).toContain("never received, continue");
    expect(retry).not.toContain("Only refill");
  });

  it("distinguishes reusable board setup from a job submission, including a saved file when no source was registered", () => {
    const config = promptConfig();
    const sources = {
      ...config.sources,
      posting: { ...config.sources.posting, title: "Analyst", company: "Acme" },
    };
    expect(createApplySystemPrompt(config)).toContain(
      "Signup and profile saves never confirm submission",
    );
    const ordinary = createApplyUserPrompt({ ...config, sources });
    expect(ordinary).toContain("savedResume in submit_application");
    expect(ordinary).not.toContain("record_site_profile");
    const board = createApplyUserPrompt({
      ...config,
      sources,
      siteProfile: {
        label: "Example",
        url: "https://board.test/",
        save: () => true,
      },
    });
    for (const prompt of [ordinary, board]) {
      expect(prompt).toContain("use only the original CV, even when Apply sends that profile without a separate upload");
      expect(prompt).toContain("For an attachment or choice limited to this application, use the selected job resume");
      expect(prompt).toContain("Omit it for a new application upload or unclear reuse");
    }
    expect(board).toContain("record_site_profile");
    expect(board).toContain("savedResume in submit_application");
  });

  it("stays at or under 12 KiB (12,288 UTF-8 bytes) across realistic configs", () => {
    const allDeclarations: ApplyAgentConfig["authority"]["preApprovedAttestationKinds"] =
      [
        "truthfulness_certification",
        "privacy_notice_acknowledgement",
        "terms_acceptance",
        "background_check_consent",
        "equal_opportunity_self_identification",
        "marketing_contact_consent",
      ];
    const configs: ApplyAgentConfig[] = [
      {
        ...promptConfig("autonomous_submit"),
        authority: {
          ...promptConfig("autonomous_submit").authority,
          representMe: true,
          eligibilityConflictPolicy: "ask_once",
          preApprovedAttestationKinds: allDeclarations,
          salaryDisclosure: "answer_from_profile",
        },
        writing: {
          coverLetterPolicy: "when_possible",
          writtenAnswerLength: "full",
          preApprovedDeclarations: [...allDeclarations],
        },
        browserPermissions: {
          solveCaptchas: true,
          signIn: true,
          googleSignIn: true,
          createAccounts: true,
        },
      },
      {
        ...promptConfig("confirm_before_submit"),
        authority: {
          ...promptConfig("confirm_before_submit").authority,
          preApprovedAttestationKinds: allDeclarations,
          salaryDisclosure: "pause_for_user",
        },
        writing: {
          coverLetterPolicy: "when_required",
          writtenAnswerLength: "full",
          preApprovedDeclarations: [...allDeclarations],
        },
        browserPermissions: {
          solveCaptchas: false,
          signIn: false,
          googleSignIn: false,
          createAccounts: false,
        },
      },
      {
        ...promptConfig("prepare_only"),
        authority: {
          ...promptConfig("prepare_only").authority,
          preApprovedAttestationKinds: [],
          salaryDisclosure: "pause_for_user",
        },
        writing: {
          coverLetterPolicy: "never",
          writtenAnswerLength: "short",
          preApprovedDeclarations: [],
        },
      },
    ];

    for (const config of configs) {
      const bytes = Buffer.byteLength(createApplySystemPrompt(config), "utf8");
      // 12 KiB: the prompt sits in a cached prefix on 1M-context routes, so
      // proven safety and writing rules stay whole instead of being
      // compressed into shorthand to save a few hundred bytes.
      expect(bytes).toBeLessThanOrEqual(12_288);
    }
  });

  it("keeps at least 400 bytes of the 12 KiB budget free for every setting combination", () => {
    const allDeclarations: ApplyAgentConfig["authority"]["preApprovedAttestationKinds"] =
      [
        "truthfulness_certification",
        "privacy_notice_acknowledgement",
        "terms_acceptance",
        "background_check_consent",
        "equal_opportunity_self_identification",
        "marketing_contact_consent",
      ];
    let largest = 0;
    for (const mode of [
      "prepare_only",
      "confirm_before_submit",
      "autonomous_submit",
    ] as const)
      for (const representMe of [true, false])
        for (const [eligibilityConflictPolicy, eligibilityConflictConfirmed] of [
          ["skip", false],
          ["ask_once", false],
          ["always_apply", false],
          ["always_apply", true],
        ] as const)
          for (const coverLetterPolicy of [
            "never",
            "when_required",
            "when_possible",
          ] as const)
            for (const writtenAnswerLength of ["short", "full"] as const)
              for (const salaryDisclosure of [
                "answer_from_profile",
                "pause_for_user",
              ] as const)
                for (const convertSalaryCurrency of [true, false])
                  for (const on of [true, false]) {
                    const base = promptConfig(mode);
                    const bytes = Buffer.byteLength(
                      createApplySystemPrompt({
                        ...base,
                        authority: {
                          ...base.authority,
                          representMe,
                          // The larger wording rides with the larger setting.
                          workHistoryComplete: representMe,
                          eligibilityConflictPolicy,
                          eligibilityConflictConfirmed,
                          preApprovedAttestationKinds: allDeclarations,
                          salaryDisclosure,
                          convertSalaryCurrency,
                        },
                        writing: {
                          coverLetterPolicy,
                          writtenAnswerLength,
                          preApprovedDeclarations: [...allDeclarations],
                        },
                        browserPermissions: {
                          solveCaptchas: on,
                          signIn: on,
                          googleSignIn: on,
                          createAccounts: on,
                        },
                      }),
                      "utf8",
                    );
                    largest = Math.max(largest, bytes);
                  }
    // Detail that does not need to sit in the system prompt belongs in the
    // first task message, so the next fix does not have to rewrite this one.
    expect(12_288 - largest).toBeGreaterThanOrEqual(400);
    // Even with paired-browser continuation instructions active, stay <= 12 KiB.
    expect(
      Buffer.byteLength(
        createApplySystemPrompt({
          ...promptConfig("autonomous_submit"),
          companion: { state: "available" },
          authority: {
            ...promptConfig("autonomous_submit").authority,
            representMe: true,
            workHistoryComplete: true,
            eligibilityConflictPolicy: "always_apply",
            eligibilityConflictConfirmed: false,
            preApprovedAttestationKinds: allDeclarations,
            salaryDisclosure: "pause_for_user",
            convertSalaryCurrency: true,
          },
          writing: {
            coverLetterPolicy: "when_required",
            writtenAnswerLength: "full",
            preApprovedDeclarations: [...allDeclarations],
          },
          browserPermissions: {
            solveCaptchas: false,
            signIn: false,
            googleSignIn: false,
            createAccounts: false,
          },
        }),
        "utf8",
      ),
    ).toBeLessThanOrEqual(12_288);
  });

  // The owner's opt-in "My CV history is complete" setting (Dec 16, 2026):
  // prior-employment questions about unlisted employers were asked again.
  it("answers No for unlisted employers only when the person turned on complete CV history", () => {
    const off = promptConfig("autonomous_submit");
    const offSystem = createApplySystemPrompt(off);
    expect(offSystem).toContain(
      "Work history confirms named employers. Never assume it lists every job. Use standingFacts for unlisted employers. Ask if unknown.",
    );
    expect(offSystem).not.toContain("Work history COMPLETE");
    expect(createApplyUserPrompt(taskConfig("autonomous_submit"))).not.toContain(
      "My CV history is complete",
    );

    const on = taskConfig("autonomous_submit");
    on.authority.workHistoryComplete = true;
    const onSystem = createApplySystemPrompt(on);
    expect(onSystem).toContain(
      "Work history confirms named employers. Work history COMPLETE (setting): answer No to having worked at an employer absent from it, without asking.",
    );
    expect(onSystem).not.toContain("Never assume it lists every job");
    const task = createApplyUserPrompt(on);
    expect(task).toContain(
      "their original resume and Profile list every employer they have worked for",
    );
    expect(task).toContain("a role there, or at a subsidiary or former name the question lists, still means Yes");
    expect(task).toContain(
      "says nothing about past applications, interviews, referrals or people they know there",
    );
    expect(
      createApplyUserPrompt({ ...on, receiptOnly: true }),
    ).not.toContain("My CV history is complete");
  });

  // Live audit: a 2-year retention consent was asked again as 24 months, and a
  // saved Kosovo -> Albania picker rule was ignored after the code fallback
  // left (Dec 1), because only the model applies it now.
  it("compares retention periods by length and follows a saved picker rule for a list without the person's place", () => {
    for (const declarations of [
      [],
      ["marketing_contact_consent"],
    ] as ApplyAgentConfig["authority"]["preApprovedAttestationKinds"][]) {
      const config = taskConfig("autonomous_submit");
      config.authority.preApprovedAttestationKinds = declarations;
      const task = createApplyUserPrompt(config);
      expect(task).toContain(
        "Compare durations by length after converting units: 2 years, 24 months and 730 days are one period; 24 months and 36 months are different periods.",
      );
      expect(task).toContain(
        "Choose only an option naming the person's own place, unless the person saved a rule for a list that leaves it out (a saved answer to that case or a saved optionFallback): follow their rule without asking again.",
      );
    }
  });

  // Batch 3 (EverAI #726, Ensono #729): the task message carries the detail
  // the 12 KiB system prompt has no room for.
  it("tells the task to apply a saved pay rule to gross bands, retry location spellings and keep onPage for the person's own step", () => {
    for (const mode of [
      "prepare_only",
      "confirm_before_submit",
      "autonomous_submit",
    ] as const) {
      const system = createApplySystemPrompt(promptConfig(mode)).replace(
        /\s+/gu,
        " ",
      );
      expect(system).toContain(
        "Read preferences.compensation and saved pay answers/rules for gross/net",
      );
      const task = createApplyUserPrompt(taskConfig(mode));
      // A banded gross choice such as "Up to 70,000€" … "More than 130,000€"
      // with a saved "convert net to gross as a careful person would" rule
      // and an after_tax profile range is answered from the rule.
      expect(task).toContain(
        "preferences.compensation holds figures and their tax basis only.",
      );
      expect(task).toContain(
        "choose the band that contains the estimate (its midpoint for a range)",
      );
      expect(task).toContain(
        "Following the person's rule is not inventing a multiplier.",
      );
      expect(task).toContain(
        "try the common English or ASCII spelling without diacritics and the city with its country name before asking",
      );
      expect(task).toContain(
        "forPerson onPage is only for an action the person must take on the web page themselves",
      );
      expect(task).toContain(
        "Never use it to keep the tab open or to describe what Nestor will do after the person answers",
      );
    }
    const receipt = createApplyUserPrompt({
      ...taskConfig("autonomous_submit"),
      receiptOnly: true,
    });
    expect(receipt).not.toContain("forPerson onPage is only");
    expect(receipt).not.toContain("searchable location or city picker");
  });

  // An optional post-submit upsell (e.g. a video intro offering "Maybe
  // later") covered the confirmation and left the send uncertain until a
  // deferred receipt check. The guidance lives in the task message only.
  it("lets the task dismiss a clearly optional post-submit prompt once to read the result, never re-submitting", () => {
    const rule =
      "After submit_application, if a clearly optional prompt or upsell (such as a video intro, survey or profile nudge offering Skip, Maybe later or No thanks) covers the result without showing the application form again, you may dismiss it once with that option to read the confirmation or status behind it. Never press submit again.";
    for (const mode of [
      "prepare_only",
      "confirm_before_submit",
      "autonomous_submit",
    ] as const) {
      expect(createApplyUserPrompt(taskConfig(mode))).toContain(rule);
      expect(
        createApplySystemPrompt(promptConfig(mode)).replace(/\s+/gu, " "),
      ).not.toContain("Maybe later");
    }
    // A deferred receipt check can land on the same prompt.
    expect(
      createApplyUserPrompt({
        ...taskConfig("autonomous_submit"),
        receiptOnly: true,
      }),
    ).toContain(rule);
  });

  describe.each([
    "prepare_only",
    "confirm_before_submit",
    "autonomous_submit",
  ] as const)("%s", (mode) => {
    const prompt = createApplySystemPrompt(promptConfig(mode)).replace(
      /\s+/gu,
      " ",
    );

    it("keeps the proven safety, grounding and email-writing rules whole", () => {
      for (const phrase of [
        "no-progress submit/CTA/pointer/checkbox loops",
        "check final CTA enabled",
        "own_browser if blocked/refused",
        "Missing records do not prove No for specific factual questions (prior employment, interviews, applications, product use, qualifications)",
        "Work history confirms named employers. Never assume it lists every job.",
        "never fabricate samples/transcripts/certs",
        "Never guess Yes/No for required unrecorded personal checks",
        "willingness to relocate",
        "minimum-age / over-18 confirmations",
        "leave optional unknowns blank",
        "if parsing starts, omit thenContinue/finishWhenReady and review parsed fields.",
      ])
        expect(prompt).toContain(phrase);
      expect(prompt).toMatch(/- Cover letters: /u);
      expect(prompt).not.toContain("Letters: ");
      expect(prompt).toContain(
        "For email applications and cover letters (documents, inline form textareas and mailto bodies alike): always include a natural greeting, separate paragraphs (never collapse into a single run-on block), a direct answer to every prompt in the posting using verified profile work, a CV mention when attaching, and a clean sign-off with the person's name (plus saved email, phone, and website on email applications).",
      );
    });

    it("batches visible fields, preserves edit semantics and verifies parsed dates", () => {
      expect(prompt).toContain(
        "Batch visible fields, choices and uploads needing changes in one fill_fields call",
      );
      expect(prompt).toContain("Hispanic/Latino before Race");
      expect(prompt).toContain("inspect_pickers");
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain(
        "batch one select per missing option on the same ref",
      );
      expect(task).toContain("verify selectedItems");
      expect(prompt).toContain("type_keys/press_key");
      expect(prompt).toContain(
        "Use thenContinue for Next/Continue when required fields are answered",
      );
      expect(prompt).toContain(
        "Under Send for me, inspect the fresh view then call submit_application",
      );
      expect(prompt).toContain('type replaces text ("" clears it)');
      expect(prompt).toContain("Verify parsed resume dates");
      expect(prompt).toContain(
        'clear bogus end dates on ongoing roles; pick "Currently work here"/"Present"',
      );
      expect(prompt).toContain(
        "leave optional exact dates blank when only years are known",
      );
      expect(prompt).toContain("Skip long optional skill-tag loops");
      expect(prompt).toContain(
        "Add only rows you can fill; remove only empty rows you added.",
      );
      expect(prompt).toContain(
        "In Send for me, answers resume the run, so never ask the person to enter the answer or press Send.",
      );
    });

    it("grounds form answers, handles Needs you card lifecycle and asks only for missing commitments", () => {
      expect(prompt).toContain(
        "Compute tech/remote tenure only from dated roles",
      );
      expect(prompt).toContain(
        "Missing records do not prove No for specific factual questions",
      );
      expect(prompt).toContain("Copy storedFactId for each reuse, even Yes/No");
      expect(prompt).not.toContain("storedFactId optional");
      expect(prompt).toContain("proofBank[].provenance");
      expect(prompt).toContain("never transfer across employers");
      expect(prompt).toContain("workAuthorizationInOwnWords");
      expect(prompt).toContain("willingToTravel");
      expect(prompt).toContain("ask only for missing commitments");
      expect(prompt).toContain(
        "General willingness does not confirm specific dates, frequency or duration. Reuse matching commitments.",
      );
      expect(prompt).toContain(
        'Optional profile-visibility blocklists ("hide profile from...") are preferences, not current employer',
      );
      expect(prompt).toContain(
        "Keep reusable questions concise, employer-neutral, and faithful to choice options",
      );
      expect(prompt).toContain("{ref, question}");
      expect(prompt).toContain("{refs, question}");
      expect(prompt).toContain(
        "Reuse existingQuestionId / consolidateQuestionIds from openNeedsYouQuestions and pass settledQuestionIds for resolved pendingQuestions",
      );
    });

    it("grounds residence and sponsorship-free authorization in this role's location", () => {
      expect(prompt).toContain("For each role check country scope");
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain("Never carry over a Yes from another location at the same employer");
      expect(task).toContain("Remote - Europe role does not establish eligibility for a United Kingdom role");
      expect(task).toContain('"Hybrid or remotely" proves neither residence there nor permission');
      expect(task).toContain("Under always_apply, answer No for a known mismatch");
      expect(task).toContain("pause in Needs you via forPerson");
    });

    it("uses live eligibility and saved history to decline, and records narrower locations", () => {
      expect(prompt).toContain(
        "Distinguish physical residence from legal work authorization (authorization never satisfies current residence)",
      );
      expect(prompt).toContain('finish with outcome: "declined"');
      expect(prompt).toContain("employerPageLocation");
      expect(prompt).toContain("duplicateOfApplication");
      expect(prompt).toContain("alreadyApplied");
    });

    it("distinguishes missing facts from a negative answer across required choices", () => {
      const config = promptConfig(mode);
      config.sources.posting = {
        ...config.sources.posting,
        title: "Engineer",
        company: "Acme",
      };
      const task = createApplyUserPrompt(config);
      expect(task).toContain(
        "A language missing from spokenLanguages has unknown proficiency: ask, never decline for it.",
      );
      expect(task).toContain("required Yes/No about recording an interview");
      expect(task).toContain("ask once via forPerson");
      // "No" about the person's own circumstances is a claim, not a default.
      expect(task).toContain(
        `Any Yes/No about the person's own history, legal status, obligations, relationships or health is a factual claim, and "No" asserts it as much as "Yes": non-compete or conflict of interest, relatives or friends at the employer, prior termination, criminal record, health or disability.`,
      );
      expect(task).toContain(
        "otherwise ask once when required and leave it blank when optional",
      );
    });

    it("distinguishes interviews from employment dates and covers requested prior roles", () => {
      const config = taskConfig(mode);
      const task = createApplyUserPrompt(config);
      expect(task).toContain("availableStartDate is when employment can begin");
      expect(task).toContain("An interview date or a time to take a call needs its own evidence");
      expect(task).toContain("each requested role in the supplied history");
      expect(task).toContain("Keep current roles open-ended");
    });

    it("keeps legal declarations within their proven time and legal scope", () => {
      const prompt = createApplyUserPrompt(taskConfig(mode));
      expect(prompt).toContain("time window and legal scope cover the question");
      expect(prompt).toContain("No unspent/pending convictions");
      expect(prompt).toContain("pleas in the last 10 years or ever. Ask once");
    });

    it("answers self-identification only from saved answers and declines without one", () => {
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain(
        "Self-identification (gender, race/ethnicity, veteran, disability) comes only from confirmed saved answers; Profile has no such fields",
      );
      expect(task).toContain(
        '"No" (not a veteran, no disability) is a factual claim',
      );
      expect(task).toContain(
        "choose the offered decline or prefer-not-to-say option when the question is required, and leave it blank when optional",
      );
      expect(prompt).toContain(
        'Self-identification: saved answers only ("No" is a claim), else decline if required.',
      );
      expect(prompt).not.toContain("answered from your profile");
    });

    it("needs the person's recording decision for a box bundling recording with privacy consent", () => {
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain(
        "one checkbox bundling recording or an AI notetaker with privacy consent, needs its own recording decision (a saved answer, else ask once)",
      );
      expect(task).toContain(
        "privacy and terms settings never cover the recording",
      );
    });

    it("distinguishes batching questions from grouping controls for one answer", () => {
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain("one forPerson item per independent answer");
      expect(task).toContain("Use refs together only for one answer");
    });

    it("states one language rule in the task and the system prompt", () => {
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain(LANGUAGE_REQUIREMENT_RULE);
      expect(LANGUAGE_REQUIREMENT_RULE).toContain(
        "recorded proficiency in that language (spokenLanguages or a confirmed saved answer) is below the employer's required level",
      );
      expect(LANGUAGE_REQUIREMENT_RULE).toContain(
        "never decline, reject or score it as a blocker",
      );
      expect(prompt).toContain("unlisted language = unknown");
    });

    it("applies saved terms, separates optional consent and derives concise pay answers", () => {
      expect(prompt).toContain(
        "terms cover required agreements including arbitration and required privacy",
      );
      expect(prompt).toContain(
        "Leave optional extras (AI recording, default-CV switch) off unless authorized",
      );
      expect(prompt).toContain("clean number/range");
      expect(prompt).toContain("conversion math in groundedIn");
      expect(prompt).toContain("Annualize monthly × 12");
      // Both sources together: the profile range and any saved rule.
      expect(prompt).toContain(
        "Read preferences.compensation and saved pay answers/rules for gross/net",
      );
      // No invented net-to-gross multiplier: a missing basis is asked once.
      expect(prompt).not.toMatch(/1\.35|1\.55|net-to-gross/u);
      expect(prompt).toContain("net↔gross per saved rule, else ask once");
      expect(prompt).not.toContain("never convert net↔gross");
      expect(prompt).toContain(
        "Ask required current/past pay and equity unless saved.",
      );
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain(
        "Pay: the person's saved answers, standing facts and task guidance come first. preferences.compensation holds figures and their tax basis only. A rule for answering on another basis is usually a saved answer (for example one about gross or net pay), so read every saved pay answer before concluding there is none. When they give a rule for a field on another tax basis (for example convert net to gross as a careful person would, or state that the figures are net), follow that rule directly without asking again and show any conversion in groundedIn.",
      );
      // EverAI #726: a gross band the form cannot take as net is still
      // covered by the person's rule, with no multiplier from us.
      expect(task).toContain(
        "The rule covers a typed amount and a banded or range choice alike: where the field cannot take a net figure, estimate the other basis as a careful person would, state the tax assumption in groundedIn, and choose the band that contains the estimate (its midpoint for a range). Following the person's rule is not inventing a multiplier.",
      );
      // Opus R2 P2 #2 (Atlas Technica #734): keep period, tax basis (gross > net),
      // and currency conversion consistent without prescribing a hardcoded multiplier.
      expect(task).toContain(
        "When following a person's saved conversion rule, keep period (monthly vs yearly), tax basis (gross is above net, never just relabeling net as gross), and currency (convert between currencies like EUR and USD rather than keeping the same number under a different currency symbol) consistent, and explain the conversion clearly in groundedIn.",
      );
      // Dense-form efficiency guidance lives in the task message (0 bytes added to system prompt).
      expect(task).toContain(
        "The page view already lists every visible control across the full length of the document, including fields below the current viewport (inViewport: false)",
      );
      expect(task).toContain(
        "do not call observe immediately after a tool that already returned the fresh page view.",
      );
      expect(task).toContain(
        "Only when no saved figure matches the field's tax basis and the person gave no such rule, ask once rather than inventing a net-gross multiplier. A required current or past salary is asked unless saved. Equity or stock expectations are unknown unless saved.",
      );
      expect(task).not.toMatch(/1\.35|1\.55|net-to-gross/u);
      expect(task).not.toContain("never convert net to gross");
      expect(prompt).toContain("midpoint");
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
        "Accept enabled declarations without asking again",
      );
      const task = taskConfig(mode);
      task.authority.preApprovedAttestationKinds =
        config.authority.preApprovedAttestationKinds;
      for (const message of [enabled, createApplyUserPrompt(task)]) {
        expect(message).toContain("Future-use consent ON");
        expect(message).toContain(
          "Allow contact and data storage for future roles, including stated periods. Matching saved answers take priority",
        );
        expect(message).not.toContain("Future-use consent NOT pre-approved");
      }
      const instructions = createApplyUserPrompt(task);
      expect(instructions).toContain("A saved refusal overrides it for matching terms");
      expect(instructions).toContain("Use the permission for other periods without asking");
      expect(instructions).not.toContain("needs its own decision");
      expect(enabled).toContain(
        "Ask only for separate commitments outside them",
      );
    });

    it("keeps a required privacy notice under the settings and leaves future data retention to the person", () => {
      // System prompt: privacy and terms cover this application only.
      expect(prompt).toContain(
        "terms cover required agreements including arbitration and required privacy for this application",
      );
      expect(prompt).toContain("Future-use consent NOT pre-approved");
      expect(prompt).not.toContain("Allow contact and data storage");
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain(
        "A privacy notice that must be acknowledged to process this application follows the privacy and terms settings.",
      );
      expect(task).toContain(
        "Those settings alone never cover keeping data for future roles",
      );
      expect(task).toContain("Future-use consent NOT pre-approved");
      expect(task).toContain("Use a matching confirmed answer");
      expect(task).toContain("Leave required choices blank until answered");
      expect(task).not.toContain("Allow contact and data storage");
      expect(task).toContain(
        "leave it unchecked or choose its decline option when optional, and ask once via forPerson when required",
      );
      expect(task).toContain(
        "Default to global across employers for matching terms only",
      );
      expect(task).toContain(
        "A different duration, purpose, start or recipient needs its own decision",
      );
      expect(task).toContain(
        "Missing funding history or an unlisted skill level is unknown",
      );
      expect(task).toContain(
        "use their rule for omissions only within that scope",
      );
      expect(task).toContain("answer No for unlisted past employment covers new employer names too");
      expect(task).toContain(
        "ensure the selected label and the explanation agree",
      );
      expect(task).toContain("a skill mention alone gives no self-rating");
      expect(task).toContain("Read the posting and linked employer information yourself");
      expect(task).toContain("collecting the required ones on this page together");
      // A receipt check fills nothing, so it carries no form rules.
      const receipt = createApplyUserPrompt({
        ...taskConfig(mode),
        receiptOnly: true,
      });
      expect(receipt).not.toContain("Consent to keep the person's data");
      expect(receipt).not.toContain("phoneFacts.primary.callingCode");
    });

    it("asks for every recorded spoken language when a form asks which languages the person speaks", () => {
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain(
        "When a form asks which languages the person speaks, list every spokenLanguages entry, native languages included, each at its recorded level, not only the posting's language.",
      );
      // The conflict rule is unchanged beside it.
      expect(task).toContain(LANGUAGE_REQUIREMENT_RULE);
    });

    it("distinguishes shared and application-only documents and uses a unified candidate voice in the task prompt without growing the system prompt", () => {
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toContain("unified candidate voice");
      expect(task).toContain(
        'never contrast "my profile" with "my attached CV" or "my resume"',
      );
      expect(task).toContain("never mention tailoring, tailoring modes, or skill extensions");
      expect(task).toContain("verbatim copy-paste of multi-metric resume bullets");
      expect(task).toContain("Never make a job-specific file the shared default");
      expect(task).toContain("Do not claim a PDF was sent without evidence");
      expect(task).not.toContain("YC Work at a Startup");
      const receipt = createApplyUserPrompt({
        ...taskConfig(mode),
        receiptOnly: true,
      });
      expect(receipt).not.toContain("unified candidate voice");
      expect(receipt).not.toContain("Never make a job-specific file the shared default");
    });

    it("requires evidence before an own-browser handoff and reports only completed work", () => {
      expect(prompt).toContain("Make a genuine attempt in Nestor's browser");
      expect(prompt).toContain(
        "high confidence server-side verification rejects Nestor's browser after a real attempt",
      );
      expect(prompt).toContain(
        "explicit Turnstile/hCaptcha/DataDome or verification-refusal message, security refusals repeatedly wiping uploads, or repeating a prior origin refusal",
      );
      expect(prompt).toContain(
        "a challenge or status code alone is insufficient",
      );
      expect(prompt).toContain(
        "stop retrying/refilling wiped fields immediately",
      );
      expect(prompt).not.toContain("two explicit");
      expect(prompt).not.toContain("repeated HTTP 400");
      expect(prompt).toContain("onPage: own_browser");
      expect(prompt).toContain(
        "skip finishWhenReady/Send if the selected CV is missing after repeated failures",
      );
      expect(prompt).not.toContain("The filled page remains in Nestor");
      expect(prompt).toContain("onPage: captcha");
      expect(prompt).toContain(
        "If a visual image-grid/interactive CAPTCHA persists, reloads, or expires after a real attempt (see challenge attempt history), stop looping and hand off right away",
      );
      expect(prompt).toContain(
        "no answer sheet; only Open in browser/Nestor + Check again",
      );
      expect(prompt).toContain(
        "the blank form opens in their browser with form/apply URL, selected resume path, and copyable Answer sheet",
      );
      expect(prompt).toContain(
        "Turnstile/anti-bot wall resets repeatedly before the posting/form loads",
      );
      expect(prompt).toContain("never declined/stopped");
      expect(prompt).toContain(
        "never mark a prior uncertain send failed from an access wall",
      );
      expect(prompt).toContain("promise an Answer sheet before answers exist");
      expect(prompt).toContain(
        "never for unread Turnstile/anti-bot walls or another country's posting",
      );
      expect(prompt).toContain('"already signed in" if already authenticated');
    });

    it("keeps the scope and reset of site limits grounded in the employer's notice", () => {
      expect(prompt).toContain("scope: platform|employer|unknown");
      expect(prompt).toContain(
        "never use platform unless the limit clearly covers all employers",
      );
      expect(prompt).toContain("never invent resetAt for rolling limits");
    });

    it("distinguishes a pending send from a received application with a scheduled follow-up", () => {
      expect(prompt).toContain("scheduled only");
      expect(prompt).toContain("proof for this posting");
    });

    it("checks uncertain sends, reuses the same intent for email verification and respects the saved send choice", () => {
      expect(prompt).toContain(
        "Before a new send after uncertain, check employer history or mailbox and call record_send_investigation (logs check), then record_send_outcome on that sendCallId (settles to confirmed/failed; empty mailbox alone stays uncertain)",
      );
      expect(prompt).toContain("failed (unsent/challenge-held)");
      expect(prompt).not.toContain("challenge alone stays uncertain");
      expect(prompt).toContain("for this posting");
      expect(prompt).toContain("record_send_outcome by sendCallId");
      expect(prompt).toContain(
        "For emailed codes, open_tab to signed-in Gmail, stay there (wait 5–10s, recheck) until it arrives, call record_verification_code_lookup, switch_tab back once to type it, close_tab.",
      );
      expect(prompt).toContain(
        "clicking/submitting that code form continues that sendCallId",
      );
      expect(prompt).toContain(
        "Never put codes, mailbox URLs, or mailbox text in answers, reports, or evidence",
      );
      expect(prompt).toContain(
        mode === "autonomous_submit"
          ? "send with submit_application"
          : "finish Ready without pressing Send",
      );
      expect(prompt).toContain(
        "Use submit_application for any press that may send an application (including a mail client's application Send)—including in auxiliary tabs; never send via click or press_key (Ctrl+Enter/Cmd+Enter).",
      );
    });

    it("defaults Represent me to OFF while preserving enabled declarations, supports affirmative opt-in, and propagates eligibility conflict settings", () => {
      // Default / not opted in: Represent me is OFF, yet enabled declarations stay intact.
      expect(prompt).toContain("Represent me: OFF");
      expect(prompt).toContain(
        'hand "own words/no AI" & mandatory false "I did not use AI" certs to needsPerson (preserve draft/page)',
      );
      expect(prompt).toContain("answer AI-use questions accurately");
      expect(prompt).toContain(
        "Enabled declarations: truthfulness certification, privacy acknowledgement, required terms (including arbitration).",
      );

      // Affirmative opt-in: Represent me is ON.
      const onConfig = promptConfig(mode);
      onConfig.authority.representMe = true;
      const onPrompt = createApplySystemPrompt(onConfig);
      expect(onPrompt).toContain("Represent me: ON");
      expect(onPrompt).toContain(
        'draft in person\'s voice even under "own words/no generic AI" guidance',
      );
      const task = taskConfig(mode);
      task.authority.representMe = true;
      const instructions = createApplyUserPrompt(task);
      expect(instructions).toContain("even if a previous attempt asked them to write it");
      expect(instructions).toContain("required human-only response");
      expect(onPrompt).toContain("answer AI-use questions accurately");
      expect(onPrompt).toContain(
        'mandatory false "I did not use AI" cert -> preserve draft/page, needsPerson',
      );

      // Explicitly turned OFF: honored without discarding enabled declarations.
      const offConfig = promptConfig(mode);
      offConfig.authority.representMe = false;
      const offPrompt = createApplySystemPrompt(offConfig);
      expect(offPrompt).toContain("Represent me: OFF");
      expect(offPrompt).toContain("truthfulness certification");

      const askOnceConfig = promptConfig(mode);
      askOnceConfig.authority.eligibilityConflictPolicy = "ask_once";
      const askOncePrompt = createApplySystemPrompt(askOnceConfig);
      expect(askOncePrompt).toContain("Hard conflicts (ask once)");
      expect(askOncePrompt).toContain("eligibilityConflictConfirmation");
      expect(askOncePrompt).toContain("Never repeat it in forPerson");

      const alwaysConfig = promptConfig(mode);
      alwaysConfig.authority.eligibilityConflictPolicy = "always_apply";
      const alwaysPrompt = createApplySystemPrompt(alwaysConfig);
      expect(alwaysPrompt).toContain("Hard conflicts (always apply)");
      expect(alwaysPrompt).toContain("omit eligibilityConflictConfirmation");
      expect(alwaysPrompt).toContain("answer accurately and continue");

      const confirmedConfig = promptConfig(mode);
      confirmedConfig.authority.eligibilityConflictPolicy = "always_apply";
      confirmedConfig.authority.eligibilityConflictConfirmed = true;
      const confirmedPrompt = createApplySystemPrompt(confirmedConfig);
      expect(confirmedPrompt).toContain("Hard conflicts (confirmed)");
      expect(confirmedPrompt).toContain("omit eligibilityConflictConfirmation");
      expect(confirmedPrompt).toContain("never low fit/location ambiguity");

      // Plain motivation prompts are ordinary writing tasks even with Represent me OFF,
      // while Represent me ON also covers own-words prompts and settles earlier cards.
      const offTask = taskConfig(mode);
      offTask.authority.representMe = false;
      const offGuidance = createApplyUserPrompt(offTask);
      expect(offGuidance).toContain(
        'A plain motivation, interest or "why this company/role" question without an explicit "own words / no AI" restriction is an ordinary writing task',
      );
      expect(instructions).toContain("settledQuestionIds");
      expect(instructions).toContain("mandatory false no-AI declaration");

      const resumeFacts = applicationResumeFactsMessage(
        {
          pendingQuestions: [
            {
              id: 7,
              prompt: "Why do you want to work here?",
              input: "text",
              options: [],
              askReason: {
                kind: "no_source",
                detail: "Previously asked before Represent me was turned on.",
              },
              openedAt: "2026-12-16T00:00:00.000Z",
              scope: { country: "", siteOrigin: "https://acme.test" },
              description: null,
            },
          ],
        },
        "Opening view",
      );
      expect(resumeFacts).toContain(
        "current applying permissions (Represent me, complete CV history, salary disclosure)",
      );
      expect(resumeFacts).toContain("consent or representation drafting now enabled");
    });

    it("separates phone dialing codes from country-list fallbacks, allows backupPhone only when primary is unavailable, and instructs ask-once policy reuse", () => {
      expect(prompt).toContain("contactFacts");
      expect(prompt).toMatch(
        /verify page-prefilled\/parsed email, URLs, name, and phone character-for-character against contactFacts/iu,
      );
      // The detailed dialing-code rule is in the first task message.
      const task = createApplyUserPrompt(taskConfig(mode));
      expect(task).toMatch(
        /verify committed calling code on read-back; never keep a mismatched page-prefilled prefix or work around it by typing \+code into the local number box, and never stretch a location fallback to a phone code/iu,
      );
      expect(task).toMatch(
        /Only if primary calling code is unavailable or mislisted, use backupPhone \/ phoneFacts\.backup if its code is offered and confirmed on read-back \(never replace an available primary code\); else follow a saved dialing-code rule \(across sites\) or pause on that step and ask once in forPerson without advancing or submitting/iu,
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

  it("splits still-empty fields into required visible, optional visible and hidden", () => {
    const control = (
      index: number,
      overrides: Partial<
        Parameters<typeof buildApplyFormObservation>[0]["controls"][number]
      >,
    ) => ({
      index,
      tagName: "input",
      inputType: "text",
      role: "",
      id: `f${index}`,
      name: `f${index}`,
      label: `Field ${index}`,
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
      options: [],
      selectedOptionLabel: "",
      ...overrides,
    });
    const observe = (controls: ReturnType<typeof control>[]) =>
      buildApplyFormObservation(
        {
          url: "https://apply.example.test/form",
          title: "Apply",
          bodyText: "Apply",
          controls,
          actions: [],
          links: [],
          headings: [],
          clickables: [],
          openedTabs: [],
          loading: false,
          validationErrors: [],
          stepLabel: null,
        },
        "2026-12-04T10:00:00.000Z",
      );
    // Every required visible field is filled; what remains empty is optional
    // or a hidden backing input.
    const before = observe([
      control(0, { required: true, value: "" }),
      control(1, { required: false }),
      control(2, { required: true, visible: false }),
      control(3, { required: false, visible: false }),
    ]);
    const after = observe([
      control(0, { required: true, value: "Robin" }),
      control(1, { required: false }),
      control(2, { required: true, visible: false }),
      control(3, { required: false, visible: false }),
    ]);
    const view = applyObservationView(after);
    expect(view.emptyFields).toBe(3);
    expect(view.emptyCounts).toEqual({
      requiredVisible: 0,
      optionalVisible: 1,
      hidden: 2,
    });
    const update = describeObservationUpdate(after, before);
    expect(update).toContain(
      "Page update: 4 field handles; still empty: 0 required visible, 1 optional visible, 2 hidden or off-screen.",
    );
    expect(update).not.toMatch(/\b3 still empty\b/u);
    expect(
      applyObservationView(before).emptyCounts.requiredVisible,
    ).toBe(1);
  });

  it("extracts committed calling codes factually across phone widgets and ignores non-phone fields", () => {
    const rawControl = (
      index: number,
      overrides: Partial<
        Parameters<typeof buildApplyFormObservation>[0]["controls"][number]
      >,
    ) => ({
      index,
      tagName: "input",
      inputType: "text",
      role: "",
      id: `f${index}`,
      name: `f${index}`,
      label: "",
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
      options: [],
      selectedOptionLabel: "",
      ...overrides,
    });
    const makeObs = (controls: ReturnType<typeof rawControl>[]) =>
      buildApplyFormObservation(
        {
          url: "https://apply.example.test/form",
          title: "Apply",
          bodyText: "Apply",
          controls,
          actions: [],
          links: [],
          headings: [],
          clickables: [],
          openedTabs: [],
          loading: false,
          validationErrors: [],
          stepLabel: null,
        },
        "2026-12-04T10:00:00.000Z",
      );

    const obs = makeObs([
      rawControl(0, {
        role: "combobox",
        label: "Country Phone Code*",
        selectedItems: ["Kosovo (+386)"],
      }),
      rawControl(1, {
        role: "combobox",
        label: "Country Phone Code*",
        value: "+383",
        selectedItems: [],
      }),
      rawControl(2, {
        role: "combobox",
        label: "Country",
        groupLabel: "Phone*",
        value: "Kosovo +383",
        selectedOptionLabel: "Kosovo +383",
      }),
      rawControl(3, {
        tagName: "select",
        inputType: "select",
        label: "Prefijo telefónico",
        value: "ES",
        options: ["España (+34)"],
        selectedOptionLabel: "España (+34)",
      }),
      rawControl(4, {
        inputType: "tel",
        label: "Phone",
        value: "49 123 456",
        phoneCallingCode: "+383",
      }),
      rawControl(5, {
        inputType: "tel",
        label: "Phone",
        value: "61234567",
        nativePhoneCountry: { label: "Monaco (+377)", value: "MC" },
      }),
      rawControl(6, {
        label: "Additional notes",
        value: "Worked with +44 engineers",
      }),
      rawControl(7, {
        tagName: "select",
        inputType: "select",
        label: "Timezone",
        value: "West Africa (+1:00)",
        options: ["West Africa (+1:00)"],
        selectedOptionLabel: "West Africa (+1:00)",
      }),
      rawControl(8, {
        tagName: "select",
        inputType: "select",
        label: "Experience level",
        value: "5+",
        options: ["5+ years"],
        selectedOptionLabel: "5+ years",
      }),
      rawControl(9, {
        inputType: "tel",
        label: "Phone",
        value: "+383 44 123 456",
        nativePhoneCountry: { label: "Kosovo (+386)", value: "XK" },
      }),
      rawControl(10, {
        role: "combobox",
        label: "Country Phone Code*",
        selectedItems: ["Kosovo (+386)"],
        selectedOptionLabel: "Kosovo (+383)",
      }),
      rawControl(11, {
        role: "combobox",
        label: "Country Phone Code*",
        value: "+383",
      }),
      rawControl(12, {
        role: "combobox",
        label: "Country Phone Code*",
        value: "Kosovo (+383)",
      }),
      rawControl(13, {
        tagName: "select",
        inputType: "select",
        label: "Country Phone Code*",
        value: "+383",
        selectedOptionLabel: "",
      }),
      rawControl(14, {
        role: "combobox",
        readOnly: true,
        label: "Search country with dial code",
        value: "Kosovo (+383)",
      }),
      rawControl(15, {
        role: "combobox",
        readOnly: true,
        label: "Mobile",
        groupLabel: "Basic Info",
        value: "(+355)",
      }),
    ]);

    expect(obs.controls.map(observedCommittedCallingCode)).toEqual([
      "+386",
      null,
      "+383",
      "+34",
      "+383",
      "+377",
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "+383",
      "+355",
    ]);

    const rendered = describeObservation(obs);
    const lineFor = (text: string, ref: string) =>
      text.split("\n").find((line) => line.startsWith(`- ${ref} `))!;
    expect(lineFor(rendered, "c0")).toContain('committed calling code: "+386"');
    expect(lineFor(rendered, "c1")).not.toContain("committed calling code");
    expect(lineFor(rendered, "c2")).toContain('committed calling code: "+383"');
    expect(lineFor(rendered, "c3")).toContain('committed calling code: "+34"');
    expect(lineFor(rendered, "c4")).toContain('committed calling code: "+383"');
    expect(lineFor(rendered, "c5")).toContain('committed calling code: "+377"');
    expect(lineFor(rendered, "c6")).not.toContain("committed calling code");
    expect(lineFor(rendered, "c7")).not.toContain("committed calling code");
    expect(lineFor(rendered, "c8")).not.toContain("committed calling code");
    expect(lineFor(rendered, "c9")).not.toContain("committed calling code");
    expect(lineFor(rendered, "c9")).toContain('phone input: "+383 44 123 456"');

    const provObs = makeObs([
      rawControl(0, { label: "Full name", value: "Robin Ashford" }),
      rawControl(1, {
        role: "combobox",
        label: "Country Phone Code*",
        selectedItems: ["Kosovo (+386)"],
      }),
      rawControl(2, { label: "City", value: "" }),
      rawControl(3, {
        inputType: "password",
        label: "Password",
        autocomplete: "current-password",
        value: "secret",
      }),
      rawControl(4, {
        inputType: "file",
        label: "Resume",
        value: "resume.pdf",
      }),
      rawControl(5, {
        role: "combobox",
        label: "Country*",
        value: "345b23e4528c4432af57172241a5f5eb",
      }),
    ]);
    const provRendered = formatApplyObservationView(
      applyObservationView(provObs, {
        controlProvenance: new Map([
          ["c0", "agent-set"],
          ["c1", "page-prefilled"],
          ["c2", "page-prefilled"],
          ["c3", "page-prefilled"],
          ["c4", "agent-set"],
          ["c5", "page-prefilled"],
        ]),
      }),
    );
    expect(lineFor(provRendered, "c0")).toContain("agent-set");
    expect(lineFor(provRendered, "c1")).toContain("page-prefilled");
    expect(lineFor(provRendered, "c1")).toContain(
      'committed calling code: "+386"',
    );
    expect(lineFor(provRendered, "c2")).not.toContain("page-prefilled");
    expect(lineFor(provRendered, "c3")).not.toContain("page-prefilled");
    expect(lineFor(provRendered, "c4")).not.toContain("agent-set");
    expect(lineFor(provRendered, "c5")).not.toContain("page-prefilled");
  });

  it("renders Embedded frames metadata in observations so cross-origin zero-control iframes are immediately visible", () => {
    const obs = buildApplyFormObservation(
      {
        url: "https://careers.example.test/openings/1",
        title: "Apply — Example",
        bodyText: "Apply below",
        controls: [],
        actions: [],
        links: [],
        headings: [],
        clickables: [],
        openedTabs: [],
        loading: false,
        validationErrors: [],
        stepLabel: null,
        embeddedFrames: [
          {
            origin: "https://jobs.embed.example.test",
            name: "application-frame",
            width: 960,
            height: 720,
            crossOrigin: true,
            readable: false,
            controlCount: 0,
            actionCount: 0,
          },
          {
            origin: "https://widgets.embed.example.test",
            width: 500,
            height: 400,
            crossOrigin: true,
            readable: true,
            controlCount: 0,
            actionCount: 0,
          },
        ],
      },
      "2026-12-08T12:00:00.000Z",
    );
    const rendered = describeObservation(obs);
    expect(rendered).toContain("Embedded frames:");
    expect(rendered).toContain(
      '- https://jobs.embed.example.test "application-frame" (cross-origin, 960x720, unreadable from DOM)',
    );
    expect(rendered).toContain(
      "- https://widgets.embed.example.test (cross-origin, 500x400, 0 readable controls, 0 readable actions)",
    );
  });

  it("clarifies notice/duration unit conversion, never fabricating a day for YYYY-MM-DD, 1-attempt visual CAPTCHA handoff, and own_browser tab close", () => {
    const system = createApplySystemPrompt(promptConfig("autonomous_submit"));
    const task = createApplyUserPrompt(taskConfig("autonomous_submit"));
    expect(system).toContain("Start dates: 0d=today (convert units)");
    expect(system).not.toContain("keep tab, finish needsPerson:true, onPage: own_browser");
    expect(task).toContain("30 days or 4 weeks vs 1 month");
    expect(task).toContain("convert cleanly instead of hesitating or asking");
    expect(task).toContain("exact date fields (YYYY-MM-DD)");
    expect(task).toContain("never fabricate a day of the month—ask once instead");
    expect(task).toContain("Attempt solving a visual CAPTCHA genuinely once");
    expect(task).toContain("spawns a second repeating image grid");
    expect(task).toContain("For own_browser handoffs, Nestor closes the blocked tab on settle");
    expect(task).toContain("never say the posting, form, or tab was left open");
    const policy = describeBrowserPermissions({
      browserPermissions: {
        solveCaptchas: true,
        signIn: true,
        googleSignIn: true,
        createAccounts: true,
      },
    });
    expect(policy).toContain("make one genuine attempt at a visual challenge");
    expect(policy).toContain("spawns a second repeating image grid");
    expect(policy).toContain("stop immediately and hand off cleanly");
  });

  it("converts saved pay into a form's other currency by default, prevents relocation+sponsorship and covered-remote eligibility false positives, and routes stuck UI controls to onPage: other", () => {
    const task = createApplyUserPrompt(taskConfig("autonomous_submit"));
    expect(task).toContain("INR or Lacs per annum");
    expect(task).toContain("never type a foreign-currency string like 'EUR 45,000'");
    // The owner's setting, absent here, means convert and carry on.
    expect(task).toContain('"Convert salary currency" is ON');
    expect(task).toContain(
      "convert the saved figure into the field's currency and period at a current market exchange rate and continue without asking",
    );
    expect(task).toContain("Converted from saved €85,000/year at ~1.08 USD/EUR");
    expect(task).toContain("A conversion is never a reason to pause.");
    expect(task).not.toContain("never invent an exchange rate");
    expect(task).toContain(
      "where the posting explicitly offers visa sponsorship and/or relocation support",
    );
    expect(task).toContain(
      "the country where they perform the role is their home country",
    );
    expect(task).toContain("use onPage: other on the open tab");
    expect(task).toContain(
      "reserve onPage: own_browser strictly for server-side anti-bot/WAF rejections",
    );
    expect(task).toContain("call fill_fields and inspect_pickers in the same turn");
    expect(task).toContain(
      "finish in that SAME turn by passing sendOutcome directly inside finish",
    );
    expect(task).toContain(
      "For searchable school, university, degree, discipline, or employer pickers, try at most 1–2 real searches",
    );
  });
});

describe("the person's own letter", () => {
  it("tells Apply to put the saved letter on the form in place of an earlier one", () => {
    const config = taskConfig("confirm_before_submit");
    config.sources.approvedLetterText = "Dear Acme,\n\nMy corrected letter.\n\nSam";
    const task = createApplyUserPrompt(config);
    expect(task).toContain(
      'Approved application letter (JSON text): "Dear Acme,\\n\\nMy corrected letter.\\n\\nSam".',
    );
    expect(task).toContain("possibly after the form was filled");
    expect(task).toContain(
      'Where a letter field still holds other words or an earlier letter file, replace it before sending: type "letter" into a text field or upload documentId "letter" to a file field',
    );
  });

  it("a receipt check only reads the letter as data", () => {
    const config = taskConfig("confirm_before_submit");
    config.receiptOnly = true;
    config.sources.approvedLetterText = "Dear Acme";
    const task = createApplyUserPrompt(config);
    expect(task).toContain('Approved application letter (data only): "Dear Acme"');
    expect(task).not.toContain("replace it before sending");
  });
});

describe("the person's salary currency setting", () => {
  it("is on unless turned off: the system prompt and the pay rules convert and continue", () => {
    const config = taskConfig("autonomous_submit");
    expect(config.authority.convertSalaryCurrency).toBeUndefined();
    const system = createApplySystemPrompt(config);
    expect(system).toContain("Convert salary currency: ON");
    expect(system).toContain("never pause for it");
    const task = createApplyUserPrompt(config);
    expect(task).toContain("look it up once in a second tab");
    expect(task).toContain("Lacs per annum = yearly amount ÷ 100,000");
    expect(task).not.toContain("Leave the field blank and ask once via forPerson.");
    // The tax-basis and period rules are unchanged.
    expect(task).toContain(
      "When following a person's saved conversion rule, keep period (monthly vs yearly), tax basis (gross is above net, never just relabeling net as gross), and currency",
    );
  });

  it("turned off, asks once instead of converting", () => {
    const config = taskConfig("autonomous_submit");
    config.authority = { ...config.authority, convertSalaryCurrency: false };
    const system = createApplySystemPrompt(config);
    expect(system).toContain("Convert salary currency: OFF");
    const task = createApplyUserPrompt(config);
    expect(task).toContain('"Convert salary currency" is OFF');
    expect(task).toContain("never invent an exchange rate");
    expect(task).toContain("Leave the field blank and ask once via forPerson.");
    expect(task).toContain(
      "a tax-basis rule alone (such as converting net to gross in EUR) does not authorize converting into a different currency",
    );
    expect(task).not.toContain("continue without asking. If you are unsure");
  });

  it("explicitly on reads the same as the default", () => {
    const config = taskConfig("autonomous_submit");
    const fallback = createApplyUserPrompt(config);
    config.authority = { ...config.authority, convertSalaryCurrency: true };
    expect(createApplyUserPrompt(config)).toBe(fallback);
  });

  it("with pay paused, conversion on never tells Apply to convert and fill pay", () => {
    const config = taskConfig("autonomous_submit");
    // Unset (the default) and explicitly on read the same.
    expect(config.authority.convertSalaryCurrency).toBeUndefined();
    for (const convertSalaryCurrency of [true, undefined]) {
      const system = createApplySystemPrompt({
        ...config,
        authority: {
          ...config.authority,
          salaryDisclosure: "pause_for_user",
          ...(convertSalaryCurrency === undefined
            ? {}
            : { convertSalaryCurrency }),
        },
      });
      expect(system).toContain(
        "Pay: Pause (leave pay fields unless answered).",
      );
      expect(system).toContain(
        "Convert salary currency: ON (used only when Pay is ON).",
      );
      expect(system).not.toContain("never pause for it");
      expect(system).not.toContain("ON—convert");
    }
    // Pay answered from Profile keeps converting and carrying on.
    const onSystem = createApplySystemPrompt({
      ...config,
      authority: { ...config.authority, salaryDisclosure: "answer_from_profile" },
    });
    expect(onSystem).toContain("Pay: ON (expected only, not current/history).");
    expect(onSystem).toContain(
      "Convert salary currency: ON—convert; never pause for it.",
    );
    // Off asks once whichever way pay is set.
    const offPaused = createApplySystemPrompt({
      ...config,
      authority: {
        ...config.authority,
        salaryDisclosure: "pause_for_user",
        convertSalaryCurrency: false,
      },
    });
    expect(offPaused).toContain("Convert salary currency: OFF—ask once.");
    expect(offPaused).not.toContain("used only when Pay is ON");
  });

  it("under always_apply, instructs the model never to decline solely for posting text when the form takes honest answers", () => {
    const config = taskConfig("autonomous_submit");
    const system = createApplySystemPrompt({
      ...config,
      authority: {
        ...config.authority,
        eligibilityConflictPolicy: "always_apply",
      },
    });
    expect(system).toContain(
      "never decline/ask (omit eligibilityConflictConfirmation) just for posting text if form takes honest answers—answer accurately and continue; decline only if form blocks.",
    );
  });
});

describe("switching to the paired browser after a post-Submit challenge", () => {
  const available = () => {
    const config = taskConfig("autonomous_submit");
    config.companion = { state: "available" };
    return config;
  };

  it("documents continueInCompanion in the system prompt only when the paired browser is available", () => {
    expect(createApplySystemPrompt(available())).toContain(
      "plus continueInCompanion:true continues in a fresh paired-browser tab",
    );
    expect(createApplySystemPrompt(taskConfig("autonomous_submit"))).not.toContain(
      "continueInCompanion",
    );
  });

  it("tells the model how a blank challenge after Submit is settled, so it can record failed and switch", () => {
    const task = createApplyUserPrompt(available());
    // The old contradiction: switch needs a recorded failure, yet a blank
    // page "cannot establish failure", with no other evidence named.
    expect(task).not.toContain("A blank page alone cannot establish failure.");
    expect(task).toContain(
      "onPage: captcha with continueInCompanion:true when a required verification step (such as an hCaptcha or reCAPTCHA that opens after Submit) stays blank",
    );
    expect(task).toContain(
      "that press's request facts show no request reaching the employer's site (no finalSubmit and no POST/PUT/PATCH to the employer's host) and the unsent form is still on the page, the application is held behind the challenge and was not sent",
    );
    expect(task).toContain(
      "Record failed on that sendCallId with that evidence (record_send_outcome, or sendOutcome inside the same finish), then switch with continueInCompanion:true",
    );
    expect(task).toContain("The blank challenge is not the evidence");
    // Never a double send: anything that reached the employer stays put.
    expect(task).toContain(
      "If any request reached the employer, the page left the form, or the result is pending, the send is uncertain: record uncertain, keep it on its original receipt or verification path and do not switch.",
    );
  });

  it("is absent in the paired browser itself and in a run without it", () => {
    expect(createApplyUserPrompt(taskConfig("autonomous_submit"))).not.toContain(
      "continueInCompanion",
    );
    const active = taskConfig("autonomous_submit");
    active.companion = { state: "active" };
    expect(createApplyUserPrompt(active)).not.toContain(
      "continueInCompanion:true",
    );
  });
});

describe("the person's edited letter takes precedence", () => {
  it("over earlier letters, the replay snapshot and the no-edit rule of a person's Send", () => {
    const config = taskConfig("autonomous_submit");
    config.sources.approvedLetterText = "Dear Acme,\n\nMy corrected letter.\n\nSam";
    const task = createApplyUserPrompt(config);
    expect(task).toContain(
      "it takes precedence over any earlier letter in the earlier application state, the replayed answers, replay.preparedSnapshot (letterText and fieldAnswersMap) and any instruction not to edit fields before Send",
    );
    expect(task).toContain(
      "A letter file uploaded before this edit is an earlier letter file: replace it the same way",
    );
  });
});
