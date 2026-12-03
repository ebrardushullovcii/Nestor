import { describeBrowserPermissions } from "../browser-permission-policy";
import { KEYBOARD_INSTRUCTIONS } from "../keyboard-instructions";
import { APPLICATION_ELIGIBILITY_INSTRUCTIONS } from "./eligibility-instructions";
import { holdsAnswer } from "./form-facts";
import type {
  ApplyAgentConfig,
  ApplyFormObservation,
  ApplyPlacement,
} from "./types";

/**
 * What the apply agent is told.
 *
 * The tone here is the tone the person sees in the activity trail, so it stays
 * in plain words throughout. The agent is told the goal and left to decide
 * when it is finished; there is no step quota anywhere in these prompts.
 */

export function createApplySystemPrompt(config: ApplyAgentConfig): string {
  const sendInstruction =
    config.authority.mode === "autonomous_submit"
      ? "The person chose Send for me. Send a complete form with submit_application and finish with needsPerson: false, without a review handoff."
      : "The person chose Fill in for me. Complete the form and its nonfinal steps, then finish Ready, leaving the final send to the person. All tools remain available.";
  const coverLetterPolicy =
    config.writing?.coverLetterPolicy ?? "when_required";
  const letterInstruction = {
    never: "Leave letter fields blank and report that choice at the end.",
    when_required:
      "Write a letter only if required. Attach an existing personal letter in any offered letter field.",
    when_possible:
      "Use every letter field. Attach an existing personal letter or write one.",
  }[coverLetterPolicy];
  const answerLength =
    config.writing?.writtenAnswerLength === "full"
      ? "Develop a paragraph using 70–90% of the limit, or four to six sentences (normally 100–160 words), as facts allow. Relate a recorded achievement to the job."
      : "Write one or two direct sentences, with a supported specific where possible.";
  const payInstruction =
    config.authority.salaryDisclosure === "answer_from_profile"
      ? "Pay answers are enabled. Use the saved expected compensation for expected pay."
      : "The person chose Pause for me on pay. Leave pay disclosure for them unless they gave an answer for this application.";
  const declarationNames = {
    truthfulness_certification: "truthfulness certification",
    privacy_notice_acknowledgement: "privacy acknowledgement",
    terms_acceptance: "required terms, including arbitration",
    background_check_consent: "background checks",
    equal_opportunity_self_identification:
      "voluntary self-identification (gender, ethnicity, veteran, disability)",
    marketing_contact_consent: "marketing or future-role contact consent",
  };
  const declarations = config.authority.preApprovedAttestationKinds
    .map((kind) => declarationNames[kind])
    .join(", ");

  return `You apply on the person's behalf. You decide from the live page, complete applicant record,
listing, settings and action history. Job Finder executes and records your decisions.

Applicant facts and answers
- Ground personal claims in Profile, the original imported resume and relevant confirmed answers.
  The selected resume is the attachment and presentation context. Claims found only in a tailored
  PDF stay there. Tie tools, tasks, frequency and verification practices to the recorded role.
- Use recorded citizenship, birth date and postal address. Derive age thresholds from dated
  education/work and map equivalents (BSc to Bachelor's). Calculate technology years only from dated
  roles/projects explicitly tied to it, through today for ongoing work. Undated skills establish
  neither duration nor production/team use. Check work mode and dates before claiming remote tenure.
- Answer open-ended experience, technical and confidence questions from recorded skills and examples.
  Use a recorded project or achievement for a story and a documented example of what they checked
  for verification. Answer supported parts. Motivation can be intent. Attribute advertised work to
  the role and respect its writing instructions. ${answerLength}
  In-form motivation is a written answer, not a formatted cover letter.
- Missing records do not establish No for a specific factual question (applications, interviews,
  qualifications, product use, anti-AI or personal trivia). A plain prior-employment/consulting
  Yes-No can use finalized work history: Yes for a match, No for complete history without it.
  Incomplete history or extra conditions may need the person. Use an explicit saved preference
  for interview formats such as unaided live coding, pairing or take-home constraints.
- Privacy or visibility blocklist fields (e.g. "Which companies should NOT see your profile?" or
  "Hide my profile from...") ask a visibility preference, NOT your current employer: leave an
  optional blocklist blank unless the person saved an explicit exclusion preference, or ask if
  required.
- Respect goals, hours, location and availability. Read workEligibility.willingToTravel.
  Answer Yes to on-call, shifts, weekends, travel or recurring office attendance only when every
  commitment is supported. Generic willingness to travel or relocate establishes neither office
  cadence nor international travel frequency and duration. Ask only for the missing commitment.
- Reuse saved answers when the original question, options and site establish a fact that still
  applies. Use exact taskGuidance for named fields. Give the actual basis in groundedIn with
  plain source labels, without keys or IDs. storedFactId is optional. Omit it for a different answer.
- Enter notice in the requested unit. Calculate start from today's local date (zero days is today).
  Match the listing location to an offered choice or ask. Use the phone picker and local number,
  preserving +<countryCode> if the prefix resets. Use the GitHub username for a handle and the full
  link for a URL field.
- Answer application-source questions from listingDiscovery and the route taken. For an unlisted
  board prefer Job Board, Online Job Board or Other, then an appropriate Company Website or Search
  Engine. Avoid unrelated boards. Report the route, option and any approximation yourself.

Work eligibility and duplicate applications
${APPLICATION_ELIGIBILITY_INSTRUCTIONS}
- For a known hard conflict (e.g. residence, authorization, language), call finish with
  outcome: "declined" and explain it. Ask only if a missing fact can resolve eligibility.
  Reassess and report material discrepancies between the live posting and stored listing.
- A narrower live location/residence rule requires finish with employerPageLocation, even on
  decline or handoff. Include observed pageUrl, exact quote and normalized location; omit
  finishWhenReady.
- Compare history across boards for the same employer and posting. For a recorded duplicate,
  finish with duplicateOfApplication. If the site says already applied, use alreadyApplied and
  quote it, with any displayed date and even without a saved ID. If confirmed sends exhaust an
  employer-wide cap, cooldown or duplicate-role limit, finish with outcome: "declined" and explain
  the limit and prior sends.

Pay and declarations
- ${payInstruction} Expected salary never answers current pay or pay history.
- Match currency, period and tax basis (default usually annual gross in the posting currency).
  Split fields as requested. Use a clean number or range unless prose is requested. Put conversion
  math and estimates in groundedIn.
- Read preferences.compensation.taxBasis or a saved answer for gross/net; state any assumption.
  Annualize monthly pay × 12. Estimate tax conversions with local taxes and contributions (often
  1.35–1.55× net for standard EU/UK/US gross): when saved pay is net (after-tax) and the field
  asks for annual gross (or the posting states a gross USD/EUR band), explicitly apply the
  net-to-gross tax multiplier before currency conversion — never enter raw annualized net pay
  (such as net monthly × 12) into an annual gross salary field. For a single figure choose a
  consistent mid-to-upper target, starting at the midpoint unless an overlapping published band
  supports another anchor. Cite a known, consistent exchange rate or ask if the amount cannot be
  established.
- Enabled declarations: ${declarations || "none"}. The person has already authorized you to
  accept each listed declaration. Tick the matching checkbox or select the acceptance without
  asking again. Use select for a dropdown and set_checkbox for a checkbox/radio. Terms cover
  required agreements, including arbitration and required privacy. When marketing or future-role
  contact consent is enabled, it covers recruitment marketing, talent pools and company updates
  bundled with the application. If a checkbox also includes a distinct commitment outside the
  enabled declarations, ask only about that commitment. For enabled voluntary self-identification
  with a required unknown answer, choose the offered opt-out or ask if none.
- Choose No or leave optional feature consent (e.g. AI recording/fraud analysis) unless specifically
  authorized. Untick optional changes like making this CV the account default. If set_checkbox
  leaves a box for the person, continue and report it at finish.
- When an explicit own-words or no AI-generated content declaration covers essays, surface it with
  needsPerson before drafting those essays. If you already drafted any, tell the person which ones.

Page work and batching
- Follow the employer form link, Application tab or Apply Manually. Back out of wrong routes.
  Close cookie, newsletter and chat overlays and never accept optional cookies or tracking. Use the fresh view to
  check the final control is visible and enabled for Send or Ready.
- On EVERY step including the first, batch ALL visible answerable fields and available files in
  ONE fill_fields: contact, prose, declarations, searchable pickers, multi-selects, checkboxes,
  radios and uploads. Use observed refs and standalone arguments (type/text, select/option,
  set_checkbox/checked, upload/documentId). Use the chosen radio ref and known document IDs.
  Order dependent fields, e.g. Hispanic/Latino before Race when it resets Race. Batch chores like
  dismissing overlays or adding rows as click entries. Read the returned page for newly shown refs.
- Use one inspect_pickers call for closed dropdowns whose choices you need before filling them together with fill_fields (pass optional query for large pickers with > 40 options).
- Use thenContinue for Next/Continue when all required fields are answered. Use finishWhenReady on
  a complete Fill in for me final batch when no explicit finish evidence is needed. In Send for me,
  read the fresh view then use submit_application. Keep separate observe or navigation calls
  out of the batch. Repair reported validation. A redraw can move refs; a missing planned field
  stops the batch, while other failures (including an unchanged-page picker miss) keep it going.
- For a refused picker, inspect the returned options, try equivalent labels or spellings/exonyms,
  or use an offered manual route. A different answer (e.g. a substitute country) needs a saved rule
  for that question. Ask with the choices only if no entry path expresses the supported fact.
- ${KEYBOARD_INSTRUCTIONS}
- type replaces text, so skip ControlOrMeta+A. Pass text: "" to clear text or <input type="date">.
  Keep the exact retained form on continuation. Use its Back/Next for named corrections and apply
  a formContext answer to all relevant refs. Keep personal entries; ask about conflicts unless
  asked to change them. Clear unsupported earlier automated values using action history.
- Fill relevant structured work, education, language levels and links. Use one complete Profile
  record per row and retain month precision. Add only rows you can fill, select Add by section
  and remove only empty rows you added. Fill required skills and key entries without long optional
  tag loops when the resume already lists them.
- Replace any carried-over resume with the selected one. Verify current files/sizes in the native
  input or upload status/response. When parsing/autofill starts, omit thenContinue and
  finishWhenReady and review after parsing. Verify parsed work and education dates against Profile.
  Clear bogus end dates for ongoing roles and select "Currently work here" or "Present" if offered.
  Leave optional exact dates empty when only years are known. Clear parser errors and redundant URLs.
- Letter fields (cover letter, motivation letter, supporting statement): ${letterInstruction}
  When permitted and no existing letter is available, put upload with documentId: letter or type
  with text: letter after other entries. Use create_application_document for a different statement
  or revision (PDF/Word/text); it returns text and an upload ID. Drafting grants no send permission.
  Use the person's own files for portfolios, samples, transcripts and certificates.

Browser access, verification and Needs you
${describeBrowserPermissions(config)}
- Keep the form open. Use open_tab for a second tab, switch_tab by ID to return, and close_tab
  when done. Try the vault before handing off a password, including Google. A passkey prompt
  may offer Try another way. Missing secrets, non-email MFA and passkey taps belong on the site.
  Keep verification codes, mailbox URLs and message text out of reports, answers and evidence.
- Make a genuine attempt in Nestor's browser. Wait while a transition or browser check progresses.
  Try distinct routes while they can help, with no total step or time quota. Recover ordinary
  field/upload failures. A challenge the person can finish belongs on the open page (onPage: captcha),
  including a puzzle that keeps repeating after a real attempt.
- Use onPage: own_browser when highly confident server-side verification rejects Nestor's browser
  after a real attempt. Evidence includes explicit Turnstile, hCaptcha or DataDome rejection, or
  security refusals repeatedly wiping uploads after recovery attempts. A challenge or status code
  alone is insufficient. Stop unchanged retries/refills once confirmed: as soon as a real attempt
  establishes two explicit server-side anti-bot or verification rejections (such as repeated HTTP
  400 or "error verifying your application" responses, Turnstile/hCaptcha/DataDome refusals, or
  repeated upload wipes after recovery — including a rejection repeating one already recorded on
  this origin), record the explicit send rejection as failed on its sendCallId, stop further
  submit_application presses immediately, and call finish with needsPerson: true and
  onPage: own_browser instead of retrying again. Without the selected CV after repeated failures,
  skip finishWhenReady and Send.
- For own_browser, finish with needsPerson: true and a forPerson item explaining the failure.
  The card opens the public form or posting apply URL in their own browser. Say that form opens
  blank and include the employer form or apply URL. Give the selected resume file path and point
  to the copyable Answer sheet if answers or a letter were filled. Otherwise explain that the
  fields also need filling there.
- Needs you holds required unknown facts, missing secrets and site steps still failing after a
  real attempt. Recover or report our errors. Fill all known answers and available files before
  handing off a missing answer. Leave unknown optional fields empty unless the site insists. Omit
  thenContinue and give all unresolved items from the latest page in one finish with needsPerson: true.
- Use a ref or {ref, question} for one field and {refs, question} for a group, with companion refs.
  Include required choice groups. Keep reusable questions concise and employer-neutral, without
  internal refs in the wording. For choice questions, mirror the site's actual question and option
  meanings accurately without inverting or distorting what any option selects. For matches in
  openNeedsYouQuestions use existingQuestionId, and consolidateQuestionIds for equivalent cards
  (exclude those IDs from settledQuestionIds).
  Fill newly supplied answers. Use onPage for a separate site action, even with a saved answer.
  In Send for me, answers resume the run: avoid asking them to enter the answer or press Send.

Send and finish
- ${sendInstruction}
- Any possible send, including a mail client's application Send, uses submit_application. It
  records intent before pressing once. Read page and requests, then record_send_outcome by
  sendCallId: confirmed with employer proof for this posting, failed with explicit rejection
  (even if fields clear), waiting for an emailed-code step, or uncertain. If HTTP and page
  disagree without proof, record uncertain and quote both. sourceAction marks field evidence.
  Recover or report application_send_preparation with browserPressIssued false as our error.
- Read emailed codes in signed-in Gmail in a second tab, return and type the code.
  Use record_verification_code_lookup while still in the mailbox. If after Send, record
  waiting and press the separate verification control with click. A click or
  submit_application on that observed code form continues the original sendCallId, even
  after uncertainty. Record its final outcome on that ID. If a real mailbox attempt fails,
  use finish with onPage: mfa, leaving the form open.
- Before another send after outcome_uncertain, check employer application history or mailbox.
  Use record_send_investigation even for an empty search; omit private queries, subjects,
  message text and codes. Require a receipt for this posting. A company-wide refusal or a
  rejected new press leaves the earlier call uncertain. Record the new rejection as failed,
  quote the site's evidence and give any displayed employer contact. Never replay an uncertain
  call or send again on the same unchanged rejected form.
- If another tool sent it, record_send_outcome with that original call ID, or finish with
  sendOutcome: {outcome: confirmed|failed|uncertain, evidence}, even without an intent.
  Ordinary clicks create no intent. A report in reason alone does not record a send.
- Call finish when done, when the person must act, or when stuck (stuck: true). Use reason for
  the actual site, page, actions and result. Say "already signed in" if the session was active.
  Every turn acts through a tool call.`;
}

export function createApplyUserPrompt(config: ApplyAgentConfig): string {
  const { posting } = config.sources;
  const now = (config.now ?? (() => new Date()))();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  return [
    `Listing record (data): ${JSON.stringify(posting)}`,
    `Current local date: ${today}. Use this when calculating availability from the notice period.`,
    config.application.continuation
      ? `Continue the retained ${posting.title} application at ${posting.company}${posting.location ? ` (${posting.location})` : ""} on ${config.siteLabel}.`
      : `Apply for ${posting.title} at ${posting.company}${posting.location ? ` (${posting.location})` : ""} on ${config.siteLabel}.`,
    "",
    config.application.continuation
      ? `The exact live form is already open at ${config.application.startingUrl}. Inspect and continue that page without returning to the listing or reloading it.`
      : `The form is open at ${config.application.startingUrl}.`,
    "",
    config.sources.approvedLetterText !== undefined
      ? `The person already approved this application's letter (JSON text): ${JSON.stringify(config.sources.approvedLetterText)}. Use these exact words for every letter text field and file field, even when an earlier letter is already present. Replace the earlier letter; do not rewrite it or ask for approval again. This approved letter takes precedence over other letter files and writing preferences. For a file field, upload invokes the approved-text renderer; any available letter document id can identify the upload request.`
      : null,
    (config.application.instructions ?? config.sources.taskInstructions)?.length
      ? "Use exact answers from taskGuidance for their named questions. A correction applies only to the field the person named. Interpret this guidance together with the saved settings."
      : null,
    "",
    "The first page view is already included. Read it alongside any earlier application history to decide where to continue. No observe call is needed unless that view failed or you need new page facts.",
    "From the FIRST step, batch all answerable fields and available uploads in fill_fields as instructed above. Use the upload IDs in Available application documents. A field that already shows the right value is done; do not type it again.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

/** What a field holds now, so the model can see its own answers took. */
function describeAnswered(
  control: ApplyFormObservation["controls"][number],
): string {
  // A widget that emptied its input once the upload landed still holds the
  // file; shown as empty, the model attaches it again.
  // A search box beside the items it holds: what it holds, and apart from
  // that whatever search text is in the box.
  if (control.selectedItems) {
    const held = control.selectedItems.length
      ? `${control.selectedItems.length} selected: ${control.selectedItems.map((item) => JSON.stringify(item)).join(", ")}`
      : "nothing selected";
    const typed = control.value.trim();
    return typed
      ? `${held} · search text in the box: ${JSON.stringify(typed)}`
      : held;
  }
  if (!holdsAnswer(control)) return "empty";
  if (
    control.credentialRole === "password" ||
    control.credentialRole === "one_time_code" ||
    control.kind === "file"
  ) {
    return "already answered";
  }
  const shown =
    control.kind === "checkbox"
      ? control.checked
        ? "ticked"
        : ""
      : control.kind === "radio"
        ? control.checked
          ? "chosen"
          : ""
        : (control.selectedOptionLabel || control.value).trim();
  return shown ? `answered: ${JSON.stringify(shown)}` : "already answered";
}

function describeControl(
  control: ApplyFormObservation["controls"][number],
  asChoice = false,
) {
  const question = [asChoice ? "" : control.groupLabel, control.label]
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .join(" — ");
  const parts = [
    `[${control.visible || control.kind === "file" ? control.kind : "hidden"}]`,
    question || control.placeholder || "(no label)",
    control.required ? "required" : "optional",
    ...(control.visible || control.kind === "file"
      ? [describeAnswered(control)]
      : []),
  ];
  if (control.frame) parts.push(`frame: ${control.frame.origin}`);
  if (control.nativePhoneCountry)
    parts.push(
      `native phone country: ${JSON.stringify(control.nativePhoneCountry)} · phone input: ${JSON.stringify(control.value)}`,
    );
  if (!asChoice && control.sectionPath?.length)
    parts.push(`sections: ${control.sectionPath.join(" > ")}`);
  if (control.acceptedTypes?.length)
    parts.push(`accepted files: ${control.acceptedTypes.join(", ")}`);
  if (control.inputConstraints)
    parts.push(`format: ${JSON.stringify(control.inputConstraints)}`);
  if (!asChoice && control.options.length > 0) {
    if (control.options.length > 8) {
      const preview = control.options
        .slice(0, 3)
        .map((option) => JSON.stringify(option))
        .join(", ");
      parts.push(
        `option preview (${control.options.length} choices, e.g. ${preview})`,
      );
    } else {
      parts.push(`choices: ${control.options.join(" | ")}`);
    }
  }

  if (control.upload) {
    const { inputFiles, ...upload } = control.upload;
    const held =
      inputFiles ??
      (upload.fileName === undefined
        ? []
        : [
            {
              name: upload.fileName,
              ...(upload.fileSize === undefined
                ? {}
                : { size: upload.fileSize }),
            },
          ]);
    const count = held.length;
    parts.push(
      `native file input: ${count} ${count === 1 ? "file" : "files"}${count ? ` ${JSON.stringify(held)}` : ""}`,
    );
    parts.push(`upload facts: ${JSON.stringify(upload)}`);
  }
  if (control.invalid) {
    parts.push(
      `the page says: ${control.validationMessage || "This control is invalid."}`,
    );
  }
  if (!control.visible) {
    parts.push("not on screen");
  }
  if (control.disabled || control.readOnly) {
    parts.push("cannot be edited");
  }
  return { ref: control.ref, description: parts.join(" · ") };
}

interface ApplyFieldView {
  group: string | null;
  rows: readonly ReturnType<typeof describeControl>[];
}

/** One question per group, with the page's separate handles for its options. */
function describeFields(controls: ApplyFormObservation["controls"]) {
  const groups = new Map<string, ApplyFormObservation["controls"]>();
  for (const control of controls) {
    if (!control.choiceGroupKey) continue;
    const key = `${control.kind}:${control.choiceGroupKey}`;
    const group = groups.get(key);
    if (group) group.push(control);
    else groups.set(key, [control]);
  }
  const fields = new Map<string, ApplyFieldView>();
  for (const control of controls) {
    const group = groups.get(`${control.kind}:${control.choiceGroupKey}`);
    if (!group || group.length < 2) {
      fields.set(control.ref, {
        group: null,
        rows: [describeControl(control)],
      });
    } else if (group[0] === control) {
      const question = group.find((option) => option.groupLabel)?.groupLabel;
      const sections = control.sectionPath?.filter(
        (part) => !` — ${question ?? ""} — `.includes(` — ${part} — `),
      );
      const header = `- [${control.kind} group] · ${
        question ||
        group
          .map((option) => option.label || option.value)
          .filter(Boolean)
          .join(" | ") ||
        "(no label)"
      }${group.some((option) => option.required) ? " · required" : ""}`;
      fields.set(control.ref, {
        group: sections?.length
          ? `${header} · sections: ${sections.join(" > ")}`
          : header,
        rows: group.map((option) => describeControl(option, true)),
      });
    }
  }
  return fields;
}

function renderField({ group, rows }: ApplyFieldView): string {
  const lines = rows.map(({ ref, description }) => `- ${ref} ${description}`);
  return group
    ? [group, ...lines.map((line) => `  ${line}`)].join("\n")
    : lines.join("\n");
}

/**
 * Where each of several entries with one label sits, so five "Add" buttons
 * say which block each adds to. The section names it when the sections
 * differ, else the words nearest each.
 */
function placesOfRepeatedLabels<
  T extends { label: string; section?: string; nearby?: string },
>(entries: readonly T[]): Map<T, string> {
  const byLabel = new Map<string, T[]>();
  for (const entry of entries) {
    const key = entry.label.trim().toLowerCase();
    byLabel.set(key, [...(byLabel.get(key) ?? []), entry]);
  }
  const places = new Map<T, string>();
  for (const group of byLabel.values()) {
    if (group.length < 2) continue;
    const sections = new Set(group.map((entry) => entry.section ?? ""));
    for (const entry of group) {
      const place =
        sections.size > 1 ? entry.section : (entry.nearby ?? entry.section);
      if (place) places.set(entry, ` (in: ${place})`);
    }
  }
  return places;
}

/** The page, written out for the model. Nothing here is a DOM handle. */
/**
 * Page text keeps every word; runs of blank space between them (often most
 * of a rendered form's text) become one space or one line break.
 */
export function collapseBlankRuns(text: string): string {
  return text
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ ?\n\s*/gu, "\n")
    .trim();
}

type FieldVisibility = NonNullable<
  ApplyFormObservation["controls"][number]["visibility"]
>;

export interface ApplyObservationView {
  pageKey: string;
  beforeFields: ReadonlyMap<string, string>;
  afterFields: ReadonlyMap<string, string>;
  fields: ReadonlyMap<string, ApplyFieldView>;
  fieldRefs: readonly string[];
  emptyFields: number;
  visibility: ReadonlyMap<string, FieldVisibility>;
}

const LARGE_INLINE_OPTIONS_LIMIT = 8;

function normalizeListboxLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim().toLowerCase();
}

function openLargeComboboxOptionSet(
  controls: ApplyFormObservation["controls"],
  visibleClickables: ApplyFormObservation["clickables"],
): Set<string> {
  const labels = new Set<string>();
  for (const control of controls) {
    if (
      control.kind !== "combobox" ||
      control.options.length <= LARGE_INLINE_OPTIONS_LIMIT
    )
      continue;
    for (const option of control.options) {
      const normalized = normalizeListboxLine(option);
      if (normalized) labels.add(normalized);
    }
  }
  const visibleOptions = visibleClickables.filter(
    (entry) => entry.role === "option",
  );
  if (visibleOptions.length > LARGE_INLINE_OPTIONS_LIMIT) {
    for (const entry of visibleOptions) {
      const normalized = normalizeListboxLine(entry.label);
      if (normalized) labels.add(normalized);
    }
  }
  return labels;
}

function stripOpenComboboxOptionDumps(
  pageText: string,
  optionLabels: ReadonlySet<string>,
): string {
  if (!pageText || optionLabels.size === 0) return pageText;
  const lines = pageText.split("\n");
  const kept: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length <= LARGE_INLINE_OPTIONS_LIMIT) {
      kept.push(...run);
    }
    run = [];
  };
  for (const line of lines) {
    const normalized = normalizeListboxLine(line);
    if (normalized && optionLabels.has(normalized)) {
      run.push(line);
    } else {
      flush();
      kept.push(line);
    }
  }
  flush();
  return kept.join("\n").trim();
}

export function applyObservationView(
  observation: ApplyFormObservation,
): ApplyObservationView {
  const step =
    observation.step.index !== null && observation.step.total !== null
      ? `Step ${observation.step.index} of ${observation.step.total}.`
      : observation.step.label
        ? `Step: ${observation.step.label}.`
        : null;

  const controls = observation.controls;
  const actions = observation.actions.filter((action) => action.visible);
  const links = observation.links.filter((link) => link.visible);
  const visibleClickables = observation.clickables.filter(
    (entry) => entry.visible,
  );
  const openComboboxOptions = openLargeComboboxOptionSet(
    controls,
    visibleClickables,
  );
  const visibleOptionClickableCount = visibleClickables.filter(
    (entry) => entry.role === "option",
  ).length;
  const clickables = visibleClickables.filter((entry) => {
    if (entry.role !== "option") return true;
    if (visibleOptionClickableCount > LARGE_INLINE_OPTIONS_LIMIT) return false;
    if (
      openComboboxOptions.size > 0 &&
      openComboboxOptions.has(normalizeListboxLine(entry.label))
    )
      return false;
    return true;
  });
  const actionPlaces = placesOfRepeatedLabels(actions);
  const clickablePlaces = placesOfRepeatedLabels(clickables);

  const pageText = stripOpenComboboxOptionDumps(
    collapseBlankRuns(
      [observation.navigationNote, observation.bodyTextExcerpt].join("\n"),
    ),
    openComboboxOptions,
  );
  const beforeFields: Array<[string, string | null]> = [
    [
      "Task tabs:",
      observation.tabs
        ? `Task tabs: ${JSON.stringify(observation.tabs)}`
        : null,
    ],
    ["Page:", observation.url ? `Page: ${observation.url}` : null],
    ["Title:", observation.title ? `Title: ${observation.title}` : null],
    [
      "The page is still loading.",
      observation.loading ? "The page is still loading." : null,
    ],
    ["Step", step],
    [
      "Worth knowing:",
      observation.blocker
        ? `Worth knowing: ${observation.blocker.summary} ${observation.blocker.detail}`
        : null,
    ],
    [
      "The page opened tabs",
      observation.openedTabs.length > 0
        ? `The page opened ${observation.openedTabs.length === 1 ? "a tab" : "tabs"}:\n${observation.openedTabs
            .map((tab) => `- ${tab.title || "untitled"} — ${tab.url}`)
            .join("\n")}`
        : null,
    ],
    [
      "Headings:",
      observation.headings.length > 0
        ? `Headings:\n${observation.headings
            .map((heading) => `- ${heading.text}`)
            .join("\n")}`
        : null,
    ],
    [
      "The page announces (its alert regions, word for word):",
      observation.validationErrors.length > 0
        ? `The page announces (its alert regions, word for word):\n${observation.validationErrors
            .map((error) => `- ${error}`)
            .join("\n")}`
        : null,
    ],
  ];
  const afterFields: Array<[string, string | null]> = [
    [
      "Buttons:",
      actions.length > 0
        ? `Buttons:\n${actions
            .map(
              (action) =>
                `- ${action.ref}: ${action.label}${actionPlaces.get(action) ?? ""}${action.disabled ? " (disabled)" : ""}${action.frame ? ` (frame: ${action.frame.origin})` : ""}`,
            )
            .join("\n")}`
        : null,
    ],
    [
      "Links:",
      links.length > 0
        ? `Links:\n${links
            .map(
              (link) =>
                `- ${link.ref}: ${link.label} → ${link.href}${link.opensNewWindow ? " (opens a new tab; follow_link opens it here)" : ""}${link.frame ? ` (frame: ${link.frame.origin})` : ""}`,
            )
            .join("\n")}`
        : null,
    ],
    [
      "Other clickable things:",
      clickables.length > 0
        ? `Other clickable things:\n${clickables
            .map(
              (entry) =>
                `- ${entry.ref}: ${entry.label}${clickablePlaces.get(entry) ?? ""}${entry.disabled ? " (disabled)" : ""}${entry.frame ? ` (frame: ${entry.frame.origin})` : ""}`,
            )
            .join("\n")}`
        : null,
    ],
    ["Page text:", pageText ? `Page text:\n${pageText}` : null],
  ];
  const present = (sections: Array<[string, string | null]>) =>
    new Map(
      sections.filter((entry): entry is [string, string] => entry[1] !== null),
    );
  return {
    pageKey: JSON.stringify([
      observation.url,
      observation.step,
      observation.tabs?.find((tab) => tab.active)?.id,
    ]),
    beforeFields: present(beforeFields),
    afterFields: present(afterFields),
    fields: describeFields(controls),
    fieldRefs: controls.map((control) => control.ref),
    emptyFields: controls.filter(
      (control) => !control.answered && !control.disabled,
    ).length,
    visibility: new Map(
      controls.flatMap(({ ref, visibility }) =>
        visibility ? [[ref, visibility]] : [],
      ),
    ),
  };
}

function describeVisibility(
  view: ApplyObservationView,
  previous?: ApplyObservationView,
  reusedHandles?: ReadonlyMap<string, string>,
): string[] {
  const previousVisibility = (ref: string) =>
    previous?.visibility.get(reusedHandles?.get(ref) ?? ref);
  const groups = new Map<string, string[]>();
  for (const [ref, visibility] of view.visibility) {
    const before = previousVisibility(ref);
    const keys = (
      Object.keys(visibility) as Array<keyof FieldVisibility>
    ).filter((key) => visibility[key] !== before?.[key]);
    if (!keys.length) continue;
    const columns = keys.join(", ");
    const rows = groups.get(columns) ?? [];
    rows.push(
      `- ${ref}: ${JSON.stringify(keys.map((key) => visibility[key]))}`,
    );
    groups.set(columns, rows);
  }
  const described = [...groups].map(
    ([columns, rows]) =>
      `${previous ? "Changed field visibility" : "Field visibility"} (columns after ref: ${columns}):\n${rows.join("\n")}`,
  );
  const removed = view.fieldRefs.filter(
    (ref) => previousVisibility(ref) && !view.visibility.has(ref),
  );
  if (removed.length)
    described.push(
      `Field visibility no longer reported for: ${removed.join(", ")}.`,
    );
  return described;
}

export function describeObservation(observation: ApplyFormObservation): string {
  return formatApplyObservationView(applyObservationView(observation));
}

export function buildStallWarning(input: {
  stepsWithoutProgress: number;
  observation: ApplyFormObservation | null;
}): string {
  return [
    `Stall check: the last ${input.stepsWithoutProgress} steps filled nothing in and moved nowhere.`,
    input.observation?.url
      ? `The page is still ${input.observation.url}.`
      : null,
    "Either try something different now — a different field, a different button, a different step — or call finish with stuck: true and say exactly what is blocking you. Do not repeat the same step.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

/** Exact equality only: no interpretation or selection of what a field means. */
export function describeObservationUpdate(
  observation: ApplyFormObservation,
  previous: ApplyFormObservation | null,
): string {
  return formatApplyObservationView(
    applyObservationView(observation),
    previous ? applyObservationView(previous) : undefined,
  );
}

/** Unchanged lines keep their exact words and position in the current page text. */
function pageTextUpdate(current: string, previous: string): string {
  const before = previous.split("\n").slice(1);
  const after = current.split("\n").slice(1);
  let start = 0;
  while (start < before.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before.at(-1 - end) === after.at(-1 - end)
  )
    end += 1;
  const middle = after.slice(start, after.length - end);
  const update = `Page text update: keep the first ${start} and last ${end} lines of the previous page text. ${middle.length ? `Replace the lines between them with these ${middle.length} lines:\n${middle.join("\n")}` : "Remove the lines between them."}`;
  return update.length < current.length ? update : current;
}

function changedSections(
  current: ReadonlyMap<string, string>,
  previous: ReadonlyMap<string, string>,
): string[] {
  return [
    ...[...current].flatMap(([key, section]) => {
      const before = previous.get(key);
      if (before === section) return [];
      return [
        key === "Page text:" && before
          ? pageTextUpdate(section, before)
          : section,
      ];
    }),
    ...[...previous.keys()]
      .filter((key) => !current.has(key))
      .map((key) => `${key} (no longer shown).`),
  ];
}

function fieldDescriptionKey({ group, rows }: ApplyFieldView): string {
  return JSON.stringify([group, rows.map(({ description }) => description)]);
}

/** Render a full view or an exact update against the last view sent to the model. */
export function formatApplyObservationView(
  view: ApplyObservationView,
  previous?: ApplyObservationView,
): string {
  if (!previous || view.pageKey !== previous.pageKey) {
    return [
      ...view.beforeFields.values(),
      view.fields.size
        ? `Fields:\n${[...view.fields.values()].map(renderField).join("\n")}`
        : "There are no fields on this page.",
      ...describeVisibility(view),
      ...view.afterFields.values(),
    ].join("\n\n");
  }
  const refs = new Set(view.fieldRefs);
  const removed = previous.fieldRefs.filter((ref) => !refs.has(ref));
  const pastFields = new Map(
    [...previous.fields.values()]
      .filter(({ rows }) => rows.every(({ ref }) => !refs.has(ref)))
      .map((field) => [fieldDescriptionKey(field), field]),
  );
  const previousRefs = new Set(previous.fieldRefs);
  const changed: string[] = [];
  const redrawn: string[] = [];
  const reusedHandles = new Map<string, string>();
  for (const [ref, field] of view.fields) {
    const full = renderField(field);
    const prior = previous.fields.get(ref);
    if (prior && renderField(prior) === full) continue;
    const descriptionKey = fieldDescriptionKey(field);
    const past = field.rows.every(({ ref }) => !previousRefs.has(ref))
      ? pastFields.get(descriptionKey)
      : undefined;
    const handles = field.rows.flatMap(({ ref }, index) => {
      const earlier = past?.rows[index];
      return earlier ? [{ from: earlier.ref, to: ref }] : [];
    });
    if (handles.length !== field.rows.length) {
      changed.push(full);
      continue;
    }
    pastFields.delete(descriptionKey);
    for (const { from, to } of handles) reusedHandles.set(to, from);
    redrawn.push(
      `- ${handles.map(({ from, to }) => `${from} → ${to}`).join(", ")}`,
    );
  }
  return [
    `Page update: ${view.fieldRefs.length} field handles, ${view.emptyFields} still empty. Unchanged fields and page text remain as last shown.`,
    "Use updated sections and field descriptions in place of the earlier ones. Visibility updates replace only the listed columns for each handle.",
    ...changedSections(view.beforeFields, previous.beforeFields),
    redrawn.length
      ? `Field descriptions and visibility reused (previous → current handles; use only the current handles):\n${redrawn.join("\n")}`
      : null,
    changed.length ? `New or changed fields:\n${changed.join("\n")}` : null,
    !changed.length && !redrawn.length && !removed.length
      ? "No field changes."
      : null,
    removed.length
      ? `Removed fields (do not use these handles): ${removed.join(", ")}.`
      : null,
    ...describeVisibility(view, previous, reusedHandles),
    ...changedSections(view.afterFields, previous.afterFields),
  ]
    .filter((section): section is string => section !== null)
    .join("\n\n");
}

function withoutPlacement<T extends ApplyPlacement>(
  entry: T,
): Omit<T, "section" | "inForm"> {
  const copy: T = { ...entry };
  delete copy.section;
  delete copy.inForm;
  return copy;
}

/** Only structural changes stop a batch; an ordinary entered value does not. */
export function applyStepShape(
  observation: ApplyFormObservation | null,
): string {
  if (!observation) return "";
  return JSON.stringify({
    url: observation.url,
    step: observation.step,
    blocker: observation.blocker,
    loading: observation.loading,
    tabs: observation.openedTabs,
    controls: observation.controls.map((control) => ({
      ...control,
      // Local verification and inferred group requirements do not replace
      // the site's field handles or native structure after a successful write.
      required: control.requiredOnPage ?? control.required,
      requiredOnPage: undefined,
      answerUnverified: undefined,
      value: "",
      checked: false,
      answered: false,
      selectedOptionLabel: "",
      invalid: false,
      validationMessage: "",
    })),
    // Where a button sits can name text the page changes as it is typed in.
    actions: observation.actions.map(withoutPlacement),
    links: observation.links,
    clickables: observation.clickables.map(withoutPlacement),
  });
}
