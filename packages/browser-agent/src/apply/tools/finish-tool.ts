import { PROFILE_ANSWER_TARGETS } from "@nestor/contracts";
import type { ApplyToolDefinition } from "./argument-values";

export const RECEIPT_CHECK_PARAMETER = {
  type: "object",
  description:
    "Optional, only with outcome 'uncertain'. When the site shows a pending or delayed delivery (with an explicit future release time/countdown, or a delayed acknowledgement / Undo window / async processing notice without an explicit countdown), set checkAt to the ISO-8601 timestamp with timezone offset when Nestor should automatically run a verification-only receipt check (without resending). Use the site's observed release time when shown, or a brief reasonable time after current local time when delivery is delayed without a countdown. Omit when the site shows no pending delivery or remains genuinely unclear without progress.",
  properties: {
    checkAt: {
      type: "string",
      format: "date-time",
      description:
        "ISO-8601 timestamp with timezone offset (for example '2026-12-14T12:21:15+01:00' or '2026-12-14T11:21:15Z') when Nestor should run the verification-only receipt check.",
    },
    reason: {
      type: "string",
      minLength: 1,
      maxLength: 300,
      description:
        "Optional concise observation of the pending delivery, delayed acknowledgement, or scheduled release window (no private mail or codes).",
    },
  },
  required: ["checkAt"],
  additionalProperties: false,
} as const;

const RECEIPT_CHECK_PARAMETER_COMPACT = {
  ...RECEIPT_CHECK_PARAMETER,
  description:
    "Optional, only with outcome 'uncertain' for pending/scheduled/delayed delivery (same contract as record_send_outcome.receiptCheck).",
  properties: Object.fromEntries(
    Object.entries(RECEIPT_CHECK_PARAMETER.properties).map(
      ([key, { description: _description, ...schema }]) => {
        void _description;
        return [key, schema];
      },
    ),
  ),
} as const;

const NEEDS_YOU_FACT_LINK_PROPERTIES = {
  eligibilityKind: {
    type: "string",
    enum: ["work_authorization", "visa_sponsorship"],
    description:
      "Set for the right to work or the need for employer immigration sponsorship. Omit when immigration is incidental to another decision, such as a travel commitment.",
  },
  eligibilityCountry: {
    type: "string",
    pattern: "^[A-Z]{2}$",
    description:
      "For eligibilityKind, give the hiring country as an uppercase two-letter code when known. Keep different jurisdictions separate.",
  },
  roleSpecific: {
    type: "boolean",
    description:
      "Set true for decisions specific to this role, including conditional work permission. Omit portable fact keys for those. Set false for eligibility that applies across roles. Reuse an open question only when the same answer applies to both roles.",
  },
  answerScope: {
    type: "string",
    enum: ["global", "employer"],
    description:
      '"global" for portable facts and availability under the same conditions (preserve city, cadence, dates). Default to global for future-use consent under matching terms, including the purpose, retention period, starting event and any sharing. "employer" for this company or role only, including prior employment here, referrals, essays and specific offers. Use standingFacts first. A rule for unlisted employers answers prior employment here too. Ask only if this employer-specific answer is still unknown. A commitment to a particular employer’s shifts or offer stays with that employer.',
  },
  profileTarget: {
    type: "string",
    enum: Object.keys(PROFILE_ANSWER_TARGETS),
    description:
      "Optional Profile field this answer fills directly when saved globally. Omit for a type mismatch or narrower scope. A commitment to a particular schedule or destination belongs with its terms, not the general travel or relocation field. For country-specific work authorization/sponsorship, prefer a country-scoped factKey over global workEligibility.requiresVisaSponsorship.",
  },
  factKey: {
    type: "string",
    minLength: 1,
    maxLength: 200,
    pattern: "\\S",
    description:
      "Optional canonical snake_case key (e.g. notice_period, salary_expectation_eur_gross_year, requires_sponsorship_us, office_lisbon_3_days_per_week). Include the conditions one answer must cover (pay currency, period and tax basis, permit country, legal time window) so only equivalent questions group under Answer once. State a duration in months whatever unit the form uses (data_retention_consent_24_months for 2 years or 730 days), so equal periods share one key and different periods do not. Reuse the factKey of an open question asking the same fact.",
  },
  sameAsTaskId: {
    type: "integer",
    minimum: 1,
    description:
      "Optional ID from openNeedsYouQuestions asking for the exact same fact, even when input format or choices differ (match hiring country for work authorization/sponsorship). Nestor shows this question on that card so the person answers once; this form then rereads their answer and fits it to its own field. A different currency, pay period, tax basis, country or time window is a different fact: give it its own factKey and no link.",
  },
} as const;

const NEEDS_YOU_FACT_LINK_PROPERTIES_COMPACT = Object.fromEntries(
  Object.entries(NEEDS_YOU_FACT_LINK_PROPERTIES).map(
    ([key, { description: _description, ...schema }]) => {
      void _description;
      return [key, schema];
    },
  ),
);

/** Ending the run, with everything the person needs to know. */
export const FINISH_TOOLS: readonly ApplyToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "finish",
      description:
        "Finish. Before reporting a completed form, read the fresh page returned by fill_fields or observe, dismiss ordinary cookie banners, newsletter dialogs, and chat overlays using their own controls, and check the final button on the returned page. When the person needs to answer a question or take a step on the site, use needsPerson: true with forPerson for missing facts and on-site steps. eligibilityConflictConfirmation creates its own question. Never repeat it in forPerson. Call finish when the form is complete, when only the person can go further, when you are genuinely stuck, or with outcome: declined only when allowed by the Eligibility conflicts setting (under always apply, decline only if the form itself blocks or rejects honest answers). The reason is your report to the person: which site and page you were on, what you tried, what the page did, and what they need to do. Pass stuck: true when you could not get there.",
      parameters: {
        type: "object",
        properties: {
          reason: {
            type: "string",
            description:
              'Why you are finishing, in one plain everyday sentence for the person. Never cite internal profile, API, or JSON-LD/schema field names (such as applicantLocationRequirements, jobLocationType, preferredRelocationRegions, workEligibility, or storedFactId) — translate structured facts into plain words. Report only actions actually performed during this run (say "already signed in" when the session was already authenticated before the run, rather than claiming a sign-in method not performed). For a question-only or eligibility-choice pause with no onPage step, do not say the browser tab was left open: Nestor saves your filled progress and closes the tab on settle, then reopens and continues automatically once the person answers. Likewise for onPage: own_browser, Nestor closes the blocked tab on settle and sends the person to their own browser—never say the posting, form, or tab was left open.',
          },
          outcome: {
            type: "string",
            enum: ["declined"],
            description:
              "Use declined only when permitted by the Eligibility conflicts setting and you observed a hard employer requirement on this posting that conflicts with known applicant facts — under always apply / confirmed, NEVER decline merely for posting text when the form accepts truthful answers (decline only if the form itself blocks truthful answers), and never for an unreadable Turnstile/anti-bot block or a different requisition (hand off anti-bot blocks with needsPerson: true and onPage: own_browser or captcha). Name the conflict in reason.",
          },
          sendOutcome: {
            type: "object",
            description:
              "Preferred when finishing right after a clear submit_application result — pass sendOutcome directly inside finish to settle and finish in one turn without a separate record_send_outcome turn. Report any send, including one made by click or another tool. confirmed, failed or uncertain records your evidence even if no send intent exists. Never describe a send only in reason. It records one send call; record every other send call still without an outcome with record_send_outcome before finishing.",
            properties: {
              sendCallId: {
                type: "string",
                description:
                  "The send call this reports. Defaults to your latest send call.",
              },
              outcome: {
                type: "string",
                enum: ["confirmed", "failed", "uncertain"],
              },
              evidence: { type: "string" },
              receiptCheck: RECEIPT_CHECK_PARAMETER_COMPACT,
            },
            required: ["outcome", "evidence"],
            additionalProperties: false,
          },
          continueInCompanion: {
            type: "boolean",
            description:
              "When Companion is available, choose true with onPage: own_browser for a genuine browser rejection or onPage: captcha when a verification page fails to render. Include instructions in case the switch fails. After a send this requires a recorded failure. Leave pending or unclear sends on their original page. A fresh tab opens without repeating any action.",
          },
          stuck: { type: "boolean" },
          applicationClosed: {
            type: "boolean",
            description:
              "True when the site says this posting is closed or no longer accepts applications. Include the site's evidence in reason.",
          },
          employerPageLocation: {
            type: "object",
            description:
              "A work-location or current-residence requirement you observed on this posting's employer page. Give the observed page URL, quote the employer's exact words in quote, and provide a concise normalized location label (such as 'Remote, United Kingdom' or 'Krakow, Poland (WFH)') in location.",
            properties: {
              pageUrl: { type: "string", format: "uri" },
              quote: { type: "string", minLength: 1 },
              location: {
                type: "string",
                minLength: 1,
                description:
                  "Concise normalized location label for the job record (without leading 'Location:' labels or policy prose).",
              },
            },
            required: ["pageUrl", "quote"],
            additionalProperties: false,
          },
          eligibilityConflictConfirmation: {
            type: "object",
            description:
              "Use ONLY when the Eligibility conflicts setting says ASK ONCE, you observed a genuine hard employer requirement (residence, work permit/authorization, or a required spoken language above the person's recorded proficiency; an unlisted language is unknown, so ask instead) that conflicts with known applicant facts, AND the form still accepts honest, accurate answers. This field alone displays the choice to apply once, always apply to chosen jobs, or skip. Omit needsPerson and forPerson unless there is also a separate missing fact or on-site step. Never use for a low fit score, location ambiguity, or missing profile facts (put missing facts in forPerson).",
            properties: {
              kind: {
                type: "string",
                enum: ["work_authorization", "residence", "language", "other"],
              },
              requirement: {
                type: "string",
                minLength: 1,
                description:
                  "The employer's explicit eligibility requirement observed on this posting or form, as a plain everyday sentence. Never cite raw JSON-LD, schema, or API field names such as applicantLocationRequirements, jobLocationType, or workplaceType.",
              },
              applicantFact: {
                type: "string",
                minLength: 1,
                description:
                  'The conflicting fact from the person\'s profile or saved answers, written as a complete sentence addressed to the person in the plain everyday words the person would use (for example: "You live in Kosovo and do not hold a UK work permit." or "You live in Kosovo and are willing to relocate to Poland."). Never write a subjectless fragment like "lives in Kosovo". Never use internal field or record names such as preferredRelocationRegions, workEligibility, storedFactId, or raw JSON-LD/API keys such as applicantLocationRequirements.',
              },
            },
            required: ["kind", "requirement", "applicantFact"],
            additionalProperties: false,
          },
          duplicateOfApplication: {
            type: "integer",
            description:
              "When you finish without sending because this same posting was already sent, the id of that recorded application in the application history. Put your evidence that it is the same posting in reason. Nothing is sent and Send is not offered for this one.",
          },
          alreadyApplied: {
            type: "object",
            description:
              "The employer's site, or a sentOutsideNestor record, shows an existing submission for this posting. Quote its evidence and include the application date if shown. Use this even when the local history has no application ID.",
            properties: {
              evidence: { type: "string", minLength: 1, pattern: "\\S" },
              appliedDate: { type: "string", minLength: 1, pattern: "\\S" },
            },
            required: ["evidence"],
            additionalProperties: false,
          },
          siteQuotaReached: {
            type: "object",
            description:
              "The site explicitly refused this application due to a platform-wide or employer-specific application quota. Report scope truthfully from what the site states: 'platform' only when the limit applies across all employers on this host/account; 'employer' when it applies to a specific employer (pass employer); 'unknown' when the message does not clearly establish whether other employers are affected. Report resetKind accurately: 'observed_reset' when the site states a specific reset date/time (pass resetAt as ISO-8601 with timezone) or exact wait duration (pass cooldownHours); 'rolling_window' when the site states a rolling cap window such as '10 per week' (168h) or '2 in 90 days' (2160h) — pass cooldownHours for the full window duration and omit resetAt so no exact reset time is fabricated; 'unknown' when no reset timing or window is stated.",
            properties: {
              origin: { type: "string", minLength: 1 },
              quote: { type: "string", minLength: 1, pattern: "\\S" },
              scope: {
                type: "string",
                enum: ["platform", "employer", "unknown"],
              },
              employer: {
                type: ["string", "null"],
                description:
                  "Employer name when scope is 'employer' (or the current employer when scope is 'unknown'). Omit or pass null for platform-wide limits.",
              },
              resetKind: {
                type: "string",
                enum: ["observed_reset", "rolling_window", "unknown"],
              },
              resetAt: {
                type: ["string", "null"],
                description:
                  "Exact ISO-8601 timestamp with timezone (e.g. 2026-12-21T00:00:00Z) ONLY when the site explicitly states a fixed reset date/time (resetKind: 'observed_reset'). Leave null or omit for rolling windows and unknown resets.",
              },
              resetHint: {
                type: ["string", "null"],
                description:
                  "Short human-readable reset or window wording observed on the site (e.g. 'Resets Monday at 00:00 UTC', '10 applications per week', '2 applications in 90 days').",
              },
              cooldownHours: {
                type: ["integer", "null"],
                minimum: 1,
                maximum: 87600,
                description:
                  "Observed wait or full rolling window duration in hours (e.g. 24 for 1 day, 168 for 1 week, 720 for 30 days, 2160 for 90 days). Omit or pass null only when the site states neither a duration nor a window.",
              },
            },
            required: ["origin", "quote", "scope", "resetKind"],
            additionalProperties: false,
          },
          needsPerson: {
            type: "boolean",
            description:
              "True for a missing fact or site step in forPerson. Omit for an eligibilityConflictConfirmation alone.",
          },
          settledQuestionIds: {
            type: "array",
            items: { type: "integer", minimum: 1 },
            description:
              "IDs from pendingQuestions handled or no longer needed on this application, including optional fields left blank. Report these IDs even when other fields still need help. Leave cards open when you have not established that they can be closed.",
          },
          forPerson: {
            type: "array",
            items: {
              oneOf: [
                { type: "string" },
                {
                  type: "object",
                  properties: {
                    ref: { type: "string", minLength: 1 },
                    question: {
                      type: "string",
                      minLength: 1,
                      pattern: "\\S",
                    },
                    existingQuestionId: { type: "integer", minimum: 1 },
                    ...NEEDS_YOU_FACT_LINK_PROPERTIES,
                  },
                  required: ["ref"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    ref: { type: "string", minLength: 1 },
                    question: {
                      type: "string",
                      minLength: 1,
                      pattern: "\\S",
                    },
                    existingQuestionId: { type: "integer", minimum: 1 },
                    consolidateQuestionIds: {
                      type: "array",
                      items: { type: "integer", minimum: 1 },
                      description:
                        "Other open question IDs asking for the same fact to merge into existingQuestionId. Requires existingQuestionId.",
                    },
                    ...NEEDS_YOU_FACT_LINK_PROPERTIES_COMPACT,
                  },
                  required: [
                    "ref",
                    "existingQuestionId",
                    "consolidateQuestionIds",
                  ],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    refs: {
                      type: "array",
                      items: { type: "string", minLength: 1 },
                      minItems: 2,
                    },
                    question: { type: "string", minLength: 1 },
                    existingQuestionId: { type: "integer", minimum: 1 },
                    ...NEEDS_YOU_FACT_LINK_PROPERTIES_COMPACT,
                  },
                  required: ["refs", "question"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    refs: {
                      type: "array",
                      items: { type: "string", minLength: 1 },
                      minItems: 2,
                    },
                    question: { type: "string", minLength: 1 },
                    existingQuestionId: { type: "integer", minimum: 1 },
                    consolidateQuestionIds: {
                      type: "array",
                      items: { type: "integer", minimum: 1 },
                      description:
                        "Other open question IDs asking for the same fact to merge into existingQuestionId. Requires existingQuestionId.",
                    },
                    ...NEEDS_YOU_FACT_LINK_PROPERTIES_COMPACT,
                  },
                  required: [
                    "refs",
                    "question",
                    "existingQuestionId",
                    "consolidateQuestionIds",
                  ],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    onPage: {
                      type: "string",
                      enum: [
                        "sign_in",
                        "captcha",
                        "mfa",
                        "passkey",
                        "other",
                        "own_browser",
                      ],
                      description:
                        "A step the person must perform on the web page themselves: CAPTCHA, sign-in, MFA, passkey, or a site control that still fails after real attempts. Never a note to keep the tab open or a description of what Nestor will do after the person answers.",
                    },
                    instructions: { type: "string" },
                  },
                  required: ["onPage", "instructions"],
                  additionalProperties: false,
                },
              ],
            },
            description:
              "One item per missing required fact or website step (leave unknown optional fields blank and settle their pending IDs). Use plain language without internal, API, or JSON-LD field names such as preferredRelocationRegions or applicantLocationRequirements; include material terms and omit repeated notes. Single field: ref or {ref, question} (never prefix with ref like c3); emit a separate concise question per missing fact for distinct sub-questions. Keep a multi-part essay in one textarea together as one employer-specific question with answerScope: 'employer' (Do not link it to a portable fact, profile field, or open card for just one part). One fact split across fields or a choice group/picker: {refs, question}. Set answerScope, optional profileTarget, factKey, sameAsTaskId, and existingQuestionId / consolidateQuestionIds per the item schema (all four object variants share the same fact-link semantics). Never add an onPage item to keep the tab open, to wait for the person's answers or eligibility choice, or to say what Nestor will do afterwards: question-only and eligibility pauses save filled progress, closes the tab on settle, and reopens and continues automatically once they answer; own_browser also closes the blocked Nestor tab on settle. Reserve {onPage, instructions} for a genuine on-page step (leave the primary tab on that exact page). When a visual image-grid or interactive CAPTCHA still blocks, reloads a new puzzle, or expires after a real attempt, hand off right away with {onPage: captcha, instructions} on the open form (or {onPage: own_browser, instructions} if server-side verification rejects Nestor's browser or repeatedly resets a Turnstile/anti-bot interstitial blocking access to the posting or form). Non-own_browser cards render only Open in browser/Nestor plus Check again, with no answer sheet — do not refer to an answer sheet in instructions for sign_in, captcha, mfa, passkey, or other. Only the own_browser card includes a copyable answer sheet preserving filled values and selected resume path (never claim the posting or tab was left open for own_browser, and do not refill wiped fields/files first). Missing passwords, passkeys and MFA belong on-page. Leave empty when complete.",
          },
        },
        required: ["reason"],
      },
    },
  },
];
