import {
  ApplyAlreadyAppliedSchema,
  ApplyEligibilityConflictConfirmationSchema,
  ApplyPersonRequestSchema,
  ApplyFinishSendOutcomeSchema,
  ApplySiteQuotaReachedSchema,
  PROFILE_ANSWER_TARGETS,
} from "@nestor/contracts";
import { z } from "zod";
import type { ApplyAgentConfig, ApplyProposal } from "./types";
import { VISUAL_PAGE_TOOL_DEFINITIONS } from "../visual-page-tools";
import { KEYBOARD_TOOL_DEFINITIONS } from "../keyboard-tools";

const GROUNDED_IN_PARAMETER = {
  type: "array",
  items: { type: "string" },
  description:
    "Optional explanation. Omit when unnecessary. Never use placeholders. Cite saved answers in storedFactId first. A standing instruction for omissions is evidence within its scope. Ask via forPerson only for a required fact still unknown.",
};

const STORED_FACT_PARAMETER = {
  type: "string",
  description:
    "Copy the storedFactId you used, including for name, email and Yes/No choices. For an employer answer use the ID on that earlierQuestionAnswers entry. This records the source alongside what you entered, even when you adapt the value. Omit it for answers you chose without a stored source.",
};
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
      "Optional canonical snake_case key (e.g. notice_period, salary_expectation_eur_gross_year, requires_sponsorship_us, office_lisbon_3_days_per_week). Include the conditions one answer must cover (pay currency, period and tax basis, permit country, legal time window) so only equivalent questions group under Answer once.",
  },
  sameAsTaskId: {
    type: "integer",
    minimum: 1,
    description:
      "Optional ID from openNeedsYouQuestions asking for the exact same fact, even when input format or choices differ (match hiring country for work authorization/sponsorship).",
  },
} as const;
const SettledQuestionIdsSchema = z.array(z.number().int().positive());
const InspectPickersSchema = z.object({
  refs: z.array(z.string().regex(/\S/u)).nonempty(),
  query: z.string().optional(),
});
const EmployerPageLocationSchema = z
  .object({
    pageUrl: z
      .string()
      .url()
      .refine((value) => {
        const url = URL.parse(value);
        return url?.protocol === "https:" || url?.protocol === "http:";
      }, "Expected an HTTP or HTTPS page URL."),
    quote: z.string().min(1),
    location: z.string().trim().min(1).optional(),
  })
  .strict();

/**
 * What the apply agent can do.
 *
 * This is a harness, not a form-filler on rails. The agent gets the ordinary
 * powers a person has in a browser — look, read, click anything, follow a
 * link, type, go back, wait, scroll — and is trusted to work out how a
 * particular site wants to be used. Job Finder does not decide in advance
 * which button is the Apply button, because every time it has tried, it has
 * been wrong about some site a person could have used without thinking.
 *
 * Answers are the application model's decisions, based on the complete
 * applicant record and settings. The host records writes and send outcomes.
 */

export const APPLY_TOOL_NAMES = [
  "screenshot",
  "pointer",
  "type_keys",
  "press_key",
  "observe",
  "inspect_pickers",
  "read_text",
  "navigate",
  "follow_link",
  "click",
  "type",
  "select",
  "set_checkbox",
  "upload",
  "scroll",
  "wait",
  "go_back",
  "submit_application",
  "finish",
] as const;

export type ApplyToolName = (typeof APPLY_TOOL_NAMES)[number];

/** Same shape the discovery tools hand the model, so one client serves both. */
export interface ApplyToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
  };
}

export function getApplyToolDefinitions(): ApplyToolDefinition[] {
  return [
    ...VISUAL_PAGE_TOOL_DEFINITIONS,
    ...KEYBOARD_TOOL_DEFINITIONS,
    {
      type: "function",
      function: {
        name: "observe",
        description:
          "Look at the whole page: its address, headings, every visible field, every button, every link with where it goes, anything else clickable, tabs the page opened, and an excerpt of the text. Nothing is filtered — what a person could see, you can see. The first page view is supplied before your first turn. Use observe when that read failed or you need page facts beyond the fresh view returned by fill_fields.",
        parameters: { type: "object", properties: {} },
      },
    },
    {
      type: "function",
      function: {
        name: "inspect_pickers",
        description:
          "Read the choices offered by several dropdowns in one call. Opens and dismisses each picker in sequence without selecting anything. Returns each field's options, whether it is searchable, and the count when the list was read to the end. For large pickers (> 40 options), returns matched/nearest options (filtered by optional query) plus total option count and a read_context_part archive handle. When a searchable location picker offers nothing for a local or accented spelling, search again with the common English or ASCII spelling and with the country name before asking the person.",
        parameters: {
          type: "object",
          properties: {
            refs: {
              type: "array",
              minItems: 1,
              items: { type: "string", pattern: "\\S" },
              description: "Observed dropdown control handles, such as c4.",
            },
            query: {
              type: "string",
              description:
                "Optional search filter for large pickers (> 40 options) to return the closest matching choices directly.",
            },
          },
          required: ["refs"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_text",
        description:
          "Read the full text of the page, or of one element, when the excerpt in observe was not enough.",
        parameters: {
          type: "object",
          properties: {
            ref: {
              type: "string",
              description:
                "Optional handle of one element. Omit for the whole page.",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "navigate",
        description:
          "Go to a web address. Use it for an address you read on the page, or to get back to one you saw earlier.",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string" },
            fresh: {
              type: "boolean",
              description: "Open the address with a fresh GET even if already there, for example to check for a late receipt. By default the current page and edits are kept. A fresh read discards unsaved edits.",
            },
            reason: {
              type: "string",
              description:
                "If this leaves the site the listing is on: exactly why it serves the application, what on the page points there, and what you expect to find. You decide whether the move serves this application.",
            },
          },
          required: ["url"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "follow_link",
        description:
          "Open what a link points at, in this same tab, whether or not the site wanted it in a new one. This is how you get from a job listing to the form that belongs to it, including onto a different company's site.",
        parameters: {
          type: "object",
          properties: {
            ref: {
              type: "string",
              description: "The link handle, such as l4.",
            },
            reason: {
              type: "string",
              description:
                "If this leaves the site the listing is on: exactly why it serves the application, what on the page points there, and what you expect to find. You decide whether the move serves this application.",
            },
          },
          required: ["ref"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "click",
        description:
          "Press a button, link, card, tab, a cookie banner's Reject or Essential only, or the close cross on a chat widget. Never accept optional cookies or tracking. Follow the person's browser and declaration settings. Use their actual permission or matching answer for marketing or future-role contact consent. Required does not imply consent. Never use click for a final application Send button (including webmail/Gmail compose in an auxiliary tab); use submit_application so the send ledger records pre-send intent first.",
        parameters: {
          type: "object",
          properties: {
            ref: {
              type: "string",
              description: "Any handle from observe: a3, l7, e12, c2.",
            },
            reason: {
              type: "string",
              description:
                "If this leaves the site the listing is on: exactly why it serves the application, what on the page points there, and what you expect to find. You decide whether the move serves this application.",
            },
          },
          required: ["ref"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "type",
        description:
          'Type into one field, replacing any existing text (no separate ControlOrMeta+A turn is needed). Pass text: "" (empty string) to clear an unwanted or bogus text or <input type="date"> field cleanly instead of using ControlOrMeta+A + Backspace or pixel clicks. To fill several fields at once, use fill_fields. Compose the answer from the complete applicant facts and settings; Job Finder executes and records your decision.',
        parameters: {
          type: "object",
          additionalProperties: false,
          properties: {
            ref: { type: "string" },
            text: {
              type: "string",
              description:
                'The text to put in the field (replaces existing value), or "" to clear a text or date field.',
            },
            storedFactId: STORED_FACT_PARAMETER,
            groundedIn: GROUNDED_IN_PARAMETER,
          },
          required: ["ref", "text"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "select",
        description:
          "Choose an exact option in a list, dropdown or searchable picker. Searches and reads back the selection. For multiple choices, use one select per missing option in fill_fields.",
        parameters: {
          type: "object",
          additionalProperties: false,
          properties: {
            ref: { type: "string" },
            storedFactId: STORED_FACT_PARAMETER,
            groundedIn: GROUNDED_IN_PARAMETER,
            option: {
              type: "string",
              description: "The option's exact label.",
            },
          },
          required: ["ref", "option"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "set_checkbox",
        description:
          "Tick or untick a checkbox or radio. Anything the person has to declare themselves — certifying answers are true, consenting to a background check, equal-opportunity questions — is only ticked when they approved that kind in advance; otherwise it waits for them.",
        parameters: {
          type: "object",
          additionalProperties: false,
          properties: {
            ref: { type: "string" },
            storedFactId: STORED_FACT_PARAMETER,
            groundedIn: GROUNDED_IN_PARAMETER,
            checked: { type: "boolean" },
          },
          required: ["ref", "checked"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "upload",
        description:
          "Attach a supplied file to a file input or custom dropzone control/button ref. Choose input (default), chooser (the site's file-picker control), or drop (the site's drop zone). Read the result and Uploaded files recorded to verify it attached, or try another method.",
        parameters: {
          type: "object",
          properties: {
            ref: { type: "string" },
            method: { type: "string", enum: ["input", "chooser", "drop"] },
            documentId: {
              type: "string",
              description: "An id from the file list in your instructions.",
            },
          },
          required: ["ref", "documentId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "scroll",
        description:
          "Move the page only for content that genuinely lazy-loads on scroll, or to bring a visual challenge or unreadable area into view for screenshot or pointer. Observed fields below the viewport are already listed and directly reachable by fill_fields and inspect_pickers without scrolling.",
        parameters: {
          type: "object",
          properties: {
            direction: {
              type: "string",
              enum: ["down", "up", "top", "bottom"],
            },
          },
          required: ["direction"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "wait",
        description:
          "Wait for a page that is still settling, then look again. Use it sparingly. While an emailed verification code has not arrived yet, stay on the mailbox tab and wait 5000 to 10000 between inbox checks instead of switching back and forth between tabs.",
        parameters: {
          type: "object",
          properties: {
            milliseconds: {
              type: "number",
              description:
                "Up to 30000. A page checking the browser by itself can take a minute or two: wait 20000 to 30000 at a time.",
            },
          },
          required: ["milliseconds"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "go_back",
        description: "Go back, when a link turned out to be the wrong way.",
        parameters: { type: "object", properties: {} },
      },
    },
    {
      type: "function",
      function: {
        name: "submit_application",
        description:
          "Use this for every final application send—including a webmail/Gmail compose Send button in an auxiliary tab—never send an application with click or press_key (such as Ctrl+Enter or Cmd+Enter). First read the fresh page returned by fill_fields or observe and dismiss ordinary cookie banners, newsletter dialogs, and chat overlays using their own controls; readable fields can still have a covered send button. Job Finder writes a durable pre-send intent and presses the Send control once per call ID. A press on the observed emailed-code verification form continues its original sendCallId, including after an uncertain report. Inspect the returned page and request facts and record the observed outcome with record_send_outcome. A press that only opened a CAPTCHA or other challenge on the still-open form, with no request reaching the employer's site, has not sent the application: record it failed, then solve the challenge or hand it off with onPage: captcha.",
        parameters: {
          type: "object",
          properties: {
            ref: { type: "string" },
            savedResume: {
              type: "string", minLength: 1, pattern: "\\S",
              description: "When this application shows it will send an existing site profile résumé, give the saved filename or visible label. Include read-only previews without a file input. Omit for ordinary uploads or if reuse is unclear. No URLs or private data.",
            },
          },
          required: ["ref"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "finish",
        description:
          "Finish. Before reporting a completed form, read the fresh page returned by fill_fields or observe, dismiss ordinary cookie banners, newsletter dialogs, and chat overlays using their own controls, and check the final button on the returned page. When the person needs to answer a question or take a step on the site, use needsPerson: true with forPerson for missing facts and on-site steps. eligibilityConflictConfirmation creates its own question. Never repeat it in forPerson. Call finish when the form is complete, when only the person can go further, when you are genuinely stuck, or with outcome: declined when a known hard requirement makes this posting ineligible. The reason is your report to the person: which site and page you were on, what you tried, what the page did, and what they need to do. Pass stuck: true when you could not get there.",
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
                "Use declined only when you observed a hard employer requirement on this posting that conflicts with known applicant facts (never for an unreadable Turnstile/anti-bot block or a different requisition; hand off anti-bot blocks with needsPerson: true and onPage: own_browser or captcha). Name the conflict in reason.",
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
                receiptCheck: {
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
                },
              },
              required: ["outcome", "evidence"],
              additionalProperties: false,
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
                  enum: [
                    "work_authorization",
                    "residence",
                    "language",
                    "other",
                  ],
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
                "The employer's site shows an existing submission for this posting. Quote its evidence and include the displayed application date if shown. Use this even when the local history has no application ID.",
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
                      ...NEEDS_YOU_FACT_LINK_PROPERTIES,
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
                      ...NEEDS_YOU_FACT_LINK_PROPERTIES,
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
                      ...NEEDS_YOU_FACT_LINK_PROPERTIES,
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
                "One item per missing required fact or website step. Leave unknown optional fields blank and settle any corresponding pending IDs. Ask in plain language, without internal, API, or JSON-LD field names such as preferredRelocationRegions or applicantLocationRequirements. Include the decision and its material terms. Omit research notes and repeated explanations. For a missing answer to one field, use its observed control ref (for example c3) or {ref, question} when supplying concise, clear, employer-neutral question text bound to that field (never prefix the question with an internal ref like c3). For distinct sub-questions in separate fields, emit a separate concise question per missing fact, each with its own ref. For a multi-part essay in one textarea, keep all required parts together in one employer-specific question with answerScope: 'employer'. Do not link it to a portable fact, profile field or open card for just one part (for example, years of Rails experience). For one fact split across several fields or represented by a choice group or picker, use {refs: [observed control and companion action or element refs], question: one question naming the full fact}. The card shows the site's choices when the refs identify one picker or radio group. On every missing-fact object, set answerScope ('global' for reusable personal, career, or eligibility facts across sites; 'employer' for company/role-specific essays or referrals), optional profileTarget (exact Profile field key when it directly fills that field and fits its input type), a stable snake_case factKey for a portable fact (e.g. notice_period, salary_expectation_eur_gross_year, requires_sponsorship_de) so equivalent questions across employers group under Answer once, and sameAsTaskId when an openNeedsYouQuestions item asks for the exact same fact (match the material terms, including country for permits, and currency, period and tax basis for pay, even if input format or choices differ). In Send for me, answering a missing-fact card automatically continues the application. Use the answer with the current controls, then finish and send when ready. When openNeedsYouQuestions already contains the same unanswered fact in a compatible format, use {ref, existingQuestionId} (optionally with question) with the observed field ref, or include existingQuestionId in {refs, question} for a grouped question. When several compatible open cards ask for exactly the same fact, use existingQuestionId for the card to keep and consolidateQuestionIds for the other open IDs. Do not add an onPage item asking the person to enter the same fact or press Send. Reserve onPage for a separate observed step genuinely requiring the person on the page, such as blocked verification or CAPTCHA, a passkey or non-email MFA, or a step that still fails after a real attempt. For that website step, use {onPage: sign_in|captcha|mfa|passkey|other, instructions: why you need the person to act and what they should do}. When a visual image-grid or interactive CAPTCHA still blocks, reloads a new puzzle, or expires after a real attempt, hand off right away with {onPage: captcha, instructions} on the open form (or {onPage: own_browser, instructions} if server-side verification rejects Nestor's browser) instead of looping — attempt solving a visual CAPTCHA genuinely once, and if it resets, spawns a second repeating image grid, or refuses verification, stop immediately instead of burning extra turns. Those cards render only Open in browser (or Open in Nestor for other) on the kept tab plus Check again, with no answer sheet — do not refer to an answer sheet in instructions for sign_in, captcha, mfa, passkey, or other. When you will leave the action to the person even with an answer, represent that action once as an onPage item. Never add an onPage item to keep the tab open, to wait for the person's answers or eligibility choice, or to say what Nestor will do afterwards: for question-only or eligibility pauses Nestor saves your filled progress, closes the tab on settle, and reopens and continues automatically once they answer; onPage: own_browser also closes the blocked Nestor tab on settle and sends the person to their own browser (only a live Nestor-browser onPage step — captcha, sign_in, mfa, passkey, or other — keeps the tab open). Before finish, leave the primary application tab on the exact page where the person can act. If you left that page while exploring another route, return to it and observe it. If the site rejects submission verification or repeatedly resets a Turnstile/anti-bot interstitial blocking access to the posting or form in Nestor's browser after real attempts, use {onPage: own_browser, instructions: what happened and how to finish in their browser} (or {onPage: captcha, instructions} when solvable on the open tab) instead of declining or stopping. Needs you closes the blocked Nestor tab and opens the observed public form URL in their own browser when available, or the posting's apply link otherwise — never claim in reason or instructions that the posting or tab was left open for own_browser. Only the own_browser card includes a copyable answer sheet preserving the filled values and selected resume path; do not refill wiped fields or re-upload wiped files on a rejected Nestor tab before handing off. Missing passwords, passkeys and MFA belong on the website, never in a text answer. Leave it empty when the form is complete; a form that only wants looking over is complete.",
            },
          },
          required: ["reason"],
        },
      },
    },
  ];
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const values = value.filter(
    (entry): entry is string => typeof entry === "string",
  );
  return values.length > 0 ? values : null;
}

export type ApplyProposalParse =
  | { ok: true; proposal: ApplyProposal }
  | { ok: false; error: string };

/** Turns one model tool call into a proposal, or says plainly what was wrong. */
export function parseApplyProposal(
  toolName: string,
  rawArguments: string,
): ApplyProposalParse {
  let parsedArguments: unknown = {};
  if (rawArguments.trim().length > 0) {
    try {
      parsedArguments = JSON.parse(rawArguments);
    } catch {
      return {
        ok: false,
        error: `The arguments for ${toolName} were not valid JSON.`,
      };
    }
  }
  const args = asRecord(parsedArguments);
  const properties = writeArguments.get(toolName);
  if (properties) {
    const error = fieldArgumentError(toolName, args, properties);
    if (error) return { ok: false, error };
  }
  return parseProposalArguments(toolName, args);
}

function parseProposalArguments(
  toolName: string,
  args: Record<string, unknown>,
): ApplyProposalParse {
  const ref = asString(args.ref);
  const reason = asString(args.reason);
  const storedFactId = asString(args.storedFactId);
  const groundedIn = asStringArray(args.groundedIn);
  const answerProvenance = {
    ...(storedFactId ? { storedFactId } : {}),
    ...(groundedIn ? { groundedIn } : {}),
  };
  const withReason = <T extends object>(
    proposal: T,
  ): T & { reason?: string } => (reason ? { ...proposal, reason } : proposal);
  const needsRef = (): ApplyProposalParse => ({
    ok: false,
    error: `${toolName} needs the handle of what to act on, in ref.`,
  });

  switch (toolName) {
    case "observe":
      return { ok: true, proposal: { tool: "observe" } };
    case "inspect_pickers": {
      const parsed = InspectPickersSchema.safeParse(args);
      if (!parsed.success) {
        return {
          ok: false,
          error: "inspect_pickers needs a non-empty list of control refs.",
        };
      }
      const query = parsed.data.query?.trim();
      return {
        ok: true,
        proposal: {
          tool: "inspect_pickers",
          refs: parsed.data.refs.map((ref) => ref.trim()),
          ...(query ? { query } : {}),
        },
      };
    }
    case "read_text":
      return {
        ok: true,
        proposal: { tool: "read_text", ...(ref ? { ref } : {}) },
      };
    case "navigate": {
      const url = asString(args.url);
      if (args.fresh !== undefined && typeof args.fresh !== "boolean")
        return { ok: false, error: "navigate fresh must be a boolean." };
      return url
        ? { ok: true, proposal: withReason({ tool: "navigate" as const, url, ...(args.fresh === undefined ? {} : { fresh: args.fresh }) }) }
        : { ok: false, error: "navigate needs a url." };
    }
    case "follow_link":
      return ref
        ? {
            ok: true,
            proposal: withReason({ tool: "follow_link" as const, ref }),
          }
        : needsRef();
    case "click":
      return ref
        ? { ok: true, proposal: withReason({ tool: "click" as const, ref }) }
        : needsRef();
    case "type": {
      if (!ref) return needsRef();
      if (typeof args.text !== "string") {
        return { ok: false, error: "type needs the text to put in the field." };
      }
      const text = args.text.trim();
      return {
        ok: true,
        proposal: {
          tool: "type",
          ref,
          text,
          ...answerProvenance,
        },
      };
    }
    case "select": {
      if (!ref) return needsRef();
      const option = asString(args.option);
      return option
        ? {
            ok: true,
            proposal: { tool: "select", ref, option, ...answerProvenance },
          }
        : { ok: false, error: "select needs the option's label." };
    }
    case "set_checkbox":
      if (!ref) return needsRef();
      if (typeof args.checked !== "boolean")
        return { ok: false, error: "set_checkbox needs checked as a boolean." };
      return {
        ok: true,
        proposal: {
          tool: "set_checkbox",
          ref,
          checked: args.checked,
          ...answerProvenance,
        },
      };
    case "upload": {
      if (!ref) return needsRef();
      const documentId = asString(args.documentId);
      const method = args.method;
      if (
        method !== undefined &&
        method !== "input" &&
        method !== "chooser" &&
        method !== "drop"
      )
        return {
          ok: false,
          error: "upload method must be input, chooser or drop.",
        };
      return documentId
        ? {
            ok: true,
            proposal: {
              tool: "upload",
              ref,
              documentId,
              ...(method ? { method } : {}),
            },
          }
        : { ok: false, error: "upload needs a documentId." };
    }
    case "scroll": {
      const { direction } = args;
      return direction === "down" ||
        direction === "up" ||
        direction === "top" ||
        direction === "bottom"
        ? {
            ok: true,
            proposal: {
              tool: "scroll",
              direction,
            },
          }
        : { ok: false, error: "scroll takes down, up, top, or bottom." };
    }
    case "wait": {
      const { milliseconds } = args;
      if (typeof milliseconds !== "number" || !Number.isFinite(milliseconds))
        return {
          ok: false,
          error: "wait needs milliseconds as a finite number.",
        };
      return { ok: true, proposal: { tool: "wait", milliseconds } };
    }
    case "go_back":
      return { ok: true, proposal: { tool: "go_back" } };
    case "submit_application": {
      if (!ref) return needsRef();
      const savedResume = asString(args.savedResume);
      if (args.savedResume !== undefined && !savedResume)
        return { ok: false, error: "savedResume must be a non-empty label when supplied." };
      return { ok: true, proposal: { tool: "submit_application", ref, ...(savedResume ? {savedResume} : {}) } };
    }
    case "finish": {
      if (args.outcome !== undefined && args.outcome !== "declined")
        return {
          ok: false,
          error: 'finish outcome must be "declined" if supplied.',
        };
      const location = EmployerPageLocationSchema.optional().safeParse(
        args.employerPageLocation,
      );
      if (!location.success)
        return { ok: false, error: location.error.message };
      const eligibilityConflict =
        ApplyEligibilityConflictConfirmationSchema.optional().safeParse(
          args.eligibilityConflictConfirmation,
        );
      if (!eligibilityConflict.success)
        return { ok: false, error: eligibilityConflict.error.message };
      const reportedSend =
        args.sendOutcome === undefined
          ? null
          : ApplyFinishSendOutcomeSchema.safeParse(args.sendOutcome);
      if (reportedSend && !reportedSend.success)
        return { ok: false, error: reportedSend.error.message };
      if (
        args.applicationClosed !== undefined &&
        typeof args.applicationClosed !== "boolean"
      )
        return { ok: false, error: "applicationClosed must be a boolean." };
      const duplicate = args.duplicateOfApplication;
      const alreadyApplied = ApplyAlreadyAppliedSchema.optional().safeParse(
        args.alreadyApplied,
      );
      if (!alreadyApplied.success)
        return { ok: false, error: alreadyApplied.error.message };
      const siteQuotaReached = ApplySiteQuotaReachedSchema.optional().safeParse(
        args.siteQuotaReached,
      );
      if (!siteQuotaReached.success)
        return { ok: false, error: siteQuotaReached.error.message };
      if (
        siteQuotaReached.data?.resetAt &&
        (siteQuotaReached.data.resetKind === "rolling_window" ||
          siteQuotaReached.data.resetKind === "unknown")
      ) {
        return {
          ok: false,
          error:
            "Do not pass resetAt when resetKind is 'rolling_window' or 'unknown'; pass cooldownHours for a rolling window duration and omit resetAt unless the site explicitly states a fixed reset timestamp (resetKind: 'observed_reset').",
        };
      }
      if (
        duplicate !== undefined &&
        (typeof duplicate !== "number" ||
          !Number.isInteger(duplicate) ||
          duplicate < 1)
      )
        return {
          ok: false,
          error: "duplicateOfApplication must be an application id.",
        };
      const reason = asString(args.reason) ?? "Finished without saying why.";
      if (/<\/reason>\s*<parameter\b|<parameter\s+name=/iu.test(reason))
        return {
          ok: false,
          error:
            "Malformed tool call: pass employerPageLocation and other fields as structured JSON arguments rather than XML tags inside reason.",
        };
      const settled = SettledQuestionIdsSchema.optional().safeParse(
        args.settledQuestionIds,
      );
      if (!settled.success) return { ok: false, error: settled.error.message };
      const rawItems = Array.isArray(args.forPerson) ? args.forPerson : [];
      const requests = rawItems.map((item) =>
        ApplyPersonRequestSchema.safeParse(item),
      );
      const invalid = requests.find((item) => !item.success);
      if (invalid && !invalid.success)
        return { ok: false, error: invalid.error.message };
      const forPerson = requests.flatMap((item) =>
        item.success ? [item.data] : [],
      );
      if (
        args.needsPerson === true &&
        forPerson.length === 0 &&
        !eligibilityConflict.data
      ) {
        return {
          ok: false,
          error:
            "needsPerson: true requires at least one forPerson item describing the question or on-page step (e.g. onPage: 'captcha' | 'sign_in' | 'mfa' | 'own_browser' | 'other').",
        };
      }
      return {
        ok: true,
        proposal: {
          tool: "finish",
          ...(args.outcome === "declined" ? { outcome: args.outcome } : {}),
          ...(reportedSend?.success ? { sendOutcome: reportedSend.data } : {}),
          ...(location.data ? { employerPageLocation: location.data } : {}),
          ...(eligibilityConflict.data
            ? { eligibilityConflictConfirmation: eligibilityConflict.data }
            : {}),
          reason,
          stuck: args.stuck === true,
          applicationClosed: args.applicationClosed === true,
          ...(typeof duplicate === "number"
            ? { duplicateOfApplication: duplicate }
            : {}),
          ...(alreadyApplied.data
            ? { alreadyApplied: alreadyApplied.data }
            : {}),
          ...(siteQuotaReached.data
            ? { siteQuotaReached: siteQuotaReached.data }
            : {}),
          // A named item or eligibility conflict confirmation is waiting on the person.
          needsPerson:
            args.needsPerson === true ||
            forPerson.length > 0 ||
            Boolean(eligibilityConflict.data),
          forPerson,
          ...(settled.data ? { settledQuestionIds: settled.data } : {}),
        },
      };
    }
    default:
      return { ok: false, error: `There is no tool called ${toolName}.` };
  }
}

/** A batch carries the same proposals as the single-field tools. */
export const FILL_FIELDS_TOOL_DEFINITION = {
  type: "function",
  function: {
    name: "fill_fields",
    description:
      "Batch the visible step in one call. Keep correct committed answers and uploads. For each change pass tool, ref and only the relevant arguments. Use text for type, option for select, checked for set_checkbox, documentId for upload and reason for click. On each answer taken from a stored fact include its exact storedFactId. Omit unused properties. Use thenContinue for Continue, Next, Save and continue, or a repeating modal's Save/Done button when no required answer on that step or modal is missing. Fields execute in the supplied order; clicks, uploads and writes to the same field or choice group retain their order. Click may dismiss a cookie banner or add a required history row on this step; use handles already observed and read the returned page for newly revealed handles. Choose a radio with set_checkbox on its option's ref. A planned field the page redraws is followed to its new ref; the batch stops when a planned ref's field is no longer on the page or when an upload fails or is rejected or cleared by the site. A pending upload returns the page before remaining entries, thenContinue or finishWhenReady. Wait for processing, verify the file and review parsed fields before resuming. A failed or site-rejected upload halts remaining batch entries (suppressing trailing actions such as thenContinue and finishWhenReady) and returns a fresh page read; other entries still run after an ordinary failed entry, but any failed entry leaves Continue unpressed (reported as \"Continue not pressed: entry N failed.\") and keeps finishWhenReady from finishing, with a one-line reason naming the failed entry or new validation errors. Ordinary upload buttons changing after a successful upload or a chore click revealing a row on this same page do not stop planned entries. Omit thenContinue when a question needs the person; fill everything else, then finish once. Never use this tool to send. Validation errors or an unchanged step are reported with one fresh page observation.",
    parameters: {
      type: "object",
      properties: {
        thenContinue: {
          type: "string",
          description:
            "Optional ref of this step’s Continue or Next control. Omit or leave blank to stay on this page. Use a ref only when every required field is answered. It is pressed only after every entry in the batch went through.",
        },
        finishWhenReady: {
          type: "boolean",
          description:
            "On the final page under Fill in for me, finish after a successful batch; never presses Send. A pending upload, failed entry or new site validation error returns the page, with a line saying which entry failed or which validation errors appeared, so you can correct it. Under Send for me, follow the submit_application instruction instead.",
        },
        fields: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              tool: {
                type: "string",
                enum: ["type", "select", "set_checkbox", "upload", "click"],
              },
              ref: { type: "string" },
              storedFactId: STORED_FACT_PARAMETER,
              text: {
                type: "string",
                description:
                  'For type: the text to enter (replaces existing value), or "" to clear a text or date field.',
              },
              option: {
                type: "string",
                description: "For select: the option's label.",
              },
              checked: {
                type: "boolean",
                description: "For set_checkbox: true or false.",
              },
              method: { type: "string", enum: ["input", "chooser", "drop"] },
              documentId: {
                type: "string",
                description:
                  "For upload: an id from the available document list, or letter for an observed cover-letter field. Job Finder writes a missing permitted letter locally; put that upload after the other fields so its writing can overlap their fills.",
              },
              reason: {
                type: "string",
                description: "For click: why this page chore is needed.",
              },
              groundedIn: GROUNDED_IN_PARAMETER,
            },
            required: ["tool", "ref"],
          },
        },
      },
      required: ["fields"],
    },
  },
} satisfies ApplyToolDefinition;

/** Put the available source argument beside the field actions, even if the
 * application opens several pages after the initial history was supplied. */
export function fillFieldsDefinition(
  answers: ApplyAgentConfig["earlierQuestionAnswers"],
): ApplyToolDefinition {
  const ids = new Set(
    answers?.flatMap((entry) =>
      entry.priorRole && entry.storedFactId && entry.withdrawnAt === undefined
        ? [entry.storedFactId]
        : [],
    ),
  );
  if (!ids.size) return FILL_FIELDS_TOOL_DEFINITION;
  const definition = FILL_FIELDS_TOOL_DEFINITION.function;
  const sources = [...ids].map((storedFactId) => JSON.stringify({ storedFactId }));
  return {
    type: "function",
    function: {
      ...definition,
      description:
        "When reusing an employer answer, copy its source into that same fields entry alongside tool and ref, before option, text or checked. Source arguments for this employer in earlierQuestionAnswers: " +
        sources.join(", ") +
        ". Use the matching ID even if you also explain it in groundedIn. " +
        definition.description,
    },
  };
}

const writeArguments = new Map(
  getApplyToolDefinitions().flatMap(({ function: { name, parameters } }) =>
    parameters.additionalProperties === false &&
    "storedFactId" in parameters.properties
      ? [[name, parameters.properties] as const]
      : [],
  ),
);

// A malformed argument name can carry the source ID itself. Report the
// contract to the caller without echoing untrusted keys or guessing the ID.
function fieldArgumentError(
  name: string,
  args: Record<string, unknown>,
  properties: Record<string, unknown>,
): string | undefined {
  if (Object.keys(args).some((key) => !Object.hasOwn(properties, key))) {
    return `${name} has an unknown argument. Use only these exact keys: ${Object.keys(properties).join(", ")}. For a saved answer, copy its ID as a separate JSON value like "storedFactId":"<id>". No fields were written by this call.`;
  }
  if (args.storedFactId !== undefined && typeof args.storedFactId !== "string")
    return `${name} needs storedFactId as a string.`;
  if (
    args.groundedIn !== undefined &&
    (!Array.isArray(args.groundedIn) ||
      args.groundedIn.some((value) => typeof value !== "string"))
  )
    return `${name} needs groundedIn as an array of strings.`;
  return undefined;
}

export type FillFieldsEntry = Extract<
  ApplyProposal,
  { tool: "type" | "select" | "set_checkbox" | "upload" | "click" }
>;

export function parseFillFields(rawArguments: string):
  | {
      ok: true;
      fields: FillFieldsEntry[];
      thenContinue?: string;
      finishWhenReady?: boolean;
    }
  | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = rawArguments.trim() ? JSON.parse(rawArguments) : {};
  } catch {
    return {
      ok: false,
      error: "The arguments for fill_fields were not valid JSON.",
    };
  }
  const record = asRecord(parsed);
  if (
    record.thenContinue !== undefined &&
    typeof record.thenContinue !== "string"
  ) {
    return {
      ok: false,
      error: "thenContinue needs the ref of Continue or Next.",
    };
  }
  const thenContinue = record.thenContinue?.trim();
  if (
    (record.finishWhenReady !== undefined &&
      typeof record.finishWhenReady !== "boolean") ||
    (record.finishWhenReady === true && thenContinue)
  ) {
    return {
      ok: false,
      error:
        "Use finishWhenReady: true on the final page, or thenContinue on an earlier step, never both.",
    };
  }
  const entries = record.fields;
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      ok: false,
      error: "fill_fields needs a non-empty list of field actions.",
    };
  }
  const fields: FillFieldsEntry[] = [];
  const properties =
    FILL_FIELDS_TOOL_DEFINITION.function.parameters.properties.fields.items
      .properties;
  for (const [index, entry] of entries.entries()) {
    const record = asRecord(entry);
    const error = fieldArgumentError(
      `fill_fields.fields[${index}]`,
      record,
      properties,
    );
    if (error) return { ok: false, error };
    if (
      record.tool !== "type" &&
      record.tool !== "select" &&
      record.tool !== "set_checkbox" &&
      record.tool !== "upload" &&
      record.tool !== "click"
    ) {
      return {
        ok: false,
        error:
          "fill_fields accepts only type, select, set_checkbox, upload and page-chore click actions. Use separate tools for navigation and sending.",
      };
    }
    if (record.tool === "set_checkbox" && typeof record.checked !== "boolean") {
      return {
        ok: false,
        error: "A set_checkbox field action needs checked: true or false.",
      };
    }
    const result = parseProposalArguments(record.tool, record);
    if (!result.ok) return result;
    const proposal = result.proposal;
    if (
      proposal.tool === "type" ||
      proposal.tool === "select" ||
      proposal.tool === "set_checkbox" ||
      proposal.tool === "upload" ||
      proposal.tool === "click"
    ) {
      fields.push(proposal);
    }
  }
  return {
    ok: true,
    fields,
    ...(record.finishWhenReady === true ? { finishWhenReady: true } : {}),
    ...(thenContinue ? { thenContinue } : {}),
  };
}
