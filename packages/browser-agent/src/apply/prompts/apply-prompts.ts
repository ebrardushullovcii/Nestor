import { BrowserAgentPermissionsSchema } from "@nestor/contracts";
import {
  buildSharedEligibilityGuidance,
  LANGUAGE_REQUIREMENT_RULE,
} from "@nestor/core";
import {
  candidateEligibility,
  COUNTRY_SCOPE_GUIDANCE,
} from "../../agent/person-eligibility";
import type { ApplyAgentConfig } from "../types";
import {
  completeWorkHistoryRule,
  dataRetentionRule,
  futureUsePermission,
  motivationQuestionRule,
  onPageRule,
  PAY_PAUSED_RULE,
  payCurrencyRule,
  settingInstructions,
} from "./settings-rules";

/**
 * Pay. The tax-basis and period rules are the person's; the currency rule
 * follows their Settings choice (`convertSalaryCurrency`, on unless turned
 * off), so a form in another currency never blocks the run by default.
 */
const PAY_RULE =
  "Pay: the person's saved answers, standing facts and task guidance come first. preferences.compensation holds figures and their tax basis only. A rule for answering on another basis is usually a saved answer (for example one about gross or net pay), so read every saved pay answer before concluding there is none. When they give a rule for a field on another tax basis (for example convert net to gross as a careful person would, or state that the figures are net), follow that rule directly without asking again and show any conversion in groundedIn. The rule covers a typed amount and a banded or range choice alike: where the field cannot take a net figure, estimate the other basis as a careful person would, state the tax assumption in groundedIn, and choose the band that contains the estimate (its midpoint for a range). Following the person's rule is not inventing a multiplier. When following a person's saved conversion rule, keep period (monthly vs yearly), tax basis (gross is above net, never just relabeling net as gross), and currency (convert between currencies like EUR and USD rather than keeping the same number under a different currency symbol) consistent, and explain the conversion clearly in groundedIn. Only when no saved figure matches the field's tax basis and the person gave no such rule, ask once rather than inventing a net-gross multiplier. A required current or past salary is asked unless saved. Equity or stock expectations are unknown unless saved.";

/**
 * Answers that state something about the person. Each is the person's own
 * fact. Only the person can say what omissions mean.
 */
const PERSONAL_CLAIM_RULE_LIST = [
  'Answer residence and sponsorship-free work authorization separately for the country where this role would be performed. Never carry over a Yes from another location at the same employer. A Remote - Europe role does not establish eligibility for a United Kingdom role. "Hybrid or remotely" proves neither residence there nor permission to work there without sponsorship. For a remote role whose listed remote regions cover the person\'s home country (e.g. "Remote - Europe" or "EMEA" covering Kosovo, even when another region like "Remote - EU" is also listed) and the person will perform the role from home, the country where they perform the role is their home country, so they are authorized to work there without employer sponsorship ("Yes"). No sponsorship needed to work from home abroad never establishes local authorization in a foreign country (UK, US, onsite/hybrid abroad). For an onsite/hybrid role in a country the person is willing to relocate to where the posting explicitly offers visa sponsorship and/or relocation support (rather than requiring pre-existing local residence/permit without sponsorship), there is no hard eligibility conflict—answer relocation/sponsorship questions honestly and continue without pausing for eligibilityConflictConfirmation. Likewise, never pause ask_once for location ambiguity, when any listed remote option covers home, or for generic legal boilerplate mentioning "certain excluded countries" or "where legally permitted" that does not explicitly exclude the person\'s own country. Use Yes only with evidence for that exact claim. Under always_apply, answer No for a known mismatch and continue if accepted. If a required fact is still ambiguous, pause in Needs you via forPerson.',
  "Legal, criminal-history, background-check, security-clearance and compliance declarations: reuse a saved answer only if its time window and legal scope cover the question and imply the answer. Check offenses, pleas, jurisdictions and exceptions. Consent to a background check is separate. No unspent/pending convictions says nothing about convictions or pleas in the last 10 years or ever. Ask once if required and unsettled.",
  `Any Yes/No about the person's own history, legal status, obligations, relationships or health is a factual claim, and "No" asserts it as much as "Yes": non-compete or conflict of interest, relatives or friends at the employer, prior termination, criminal record, health or disability. Use Profile (including standingFacts), the original resume or confirmed answers. When the person defines a scope, use their rule for omissions only within that scope. Follow their answer where given, otherwise ask once when required and leave it blank when optional.`,
  `Self-identification (gender, race/ethnicity, veteran, disability) comes only from confirmed saved answers; Profile has no such fields, and "No" (not a veteran, no disability) is a factual claim. Without a saved answer choose the offered decline or prefer-not-to-say option when the question is required, and leave it blank when optional.`,
  "When a section requests current and previous roles, use Add experience for each requested role in the supplied history, even if the form accepts a single row. Keep current roles open-ended.",
  "Availability: workEligibility.availableStartDate is when employment can begin. An interview date or a time to take a call needs its own evidence. Ask for the person's availability if required and unknown. Keep interview scheduling separate from the job start date when saving answers.",
  PAY_RULE,
  "Distinguish a question about any past employer (such as venture or private equity funding at a given stage) from one naming a particular employer. The former is portable. Missing funding history or an unlisted skill level is unknown unless the person has provided an answer or an explicit standing instruction. A confirmed rule to answer No for unlisted past employment covers new employer names too. That rule is the person's explicit answer, including when the employer isn't named in saved answers. Ask once if required and still unknown. For ratings, a skill mention alone gives no self-rating. Use the person's level and ensure the selected label and the explanation agree.",
  "Read the posting and linked employer information yourself for questions about their work, products or instructions. Return to the form and verify retained entries. Ask the person only for their missing facts or decisions, collecting the required ones on this page together in one finish call with one forPerson item per independent answer. For example, years of experience, systems used and a project example need three short questions, each bound to its own field. Use refs together only for one answer such as a date split into day, month and year. In written answers, describe actual projects and responsibilities. Technical implementation alone does not establish sales duties, demos or customer evaluations. For a required specific example without a source, ask the person once.",
  LANGUAGE_REQUIREMENT_RULE,
  "When a form asks which languages the person speaks, list every spokenLanguages entry, native languages included, each at its recorded level, not only the posting's language.",
];

/** The personal-claim rules, with the person's pay-currency choice. */
function personalClaimRules(config: ApplyAgentConfig): string {
  const rules = [...PERSONAL_CLAIM_RULE_LIST];
  rules.splice(
    rules.indexOf(PAY_RULE) + 1,
    0,
    payCurrencyRule(config.authority.convertSalaryCurrency !== false),
  );
  if (config.authority.salaryDisclosure !== "answer_from_profile")
    rules.splice(rules.indexOf(PAY_RULE), 0, PAY_PAUSED_RULE);
  return rules.join(" ");
}

const PHONE_CODE_RULE =
  "Phone code: match phoneFacts.primary.callingCode + local number (verify committed calling code on read-back; never keep a mismatched page-prefilled prefix or work around it by typing +code into the local number box, and never stretch a location fallback to a phone code). Only if primary calling code is unavailable or mislisted, use backupPhone / phoneFacts.backup if its code is offered and confirmed on read-back (never replace an available primary code); else follow a saved dialing-code rule (across sites) or pause on that step and ask once in forPerson without advancing or submitting.";

const UNIFIED_VOICE_RULE =
  'Voice: write employer-facing cover letters and written form answers in one unified candidate voice where the attached resume is the person\'s own background—never contrast "my profile" with "my attached CV" or "my resume", never mention tailoring, tailoring modes, or skill extensions, and write concise natural prose instead of verbatim copy-paste of multi-metric resume bullets.';

const WRITTEN_ANSWER_RULE =
  'Written questions: answer exactly what is asked in the first sentence, then support it. A question about a case, problem, achievement, project or experience gets one story, the one that fits it best (the latest that fits when it says recent): what the problem was, what the person did about it, how it ended. Stop there instead of adding a second employer or example. A how-would-you, design, opinion or most-important-things question is about thinking, not history: open with the approach or view itself ("I would start with…"), cover each part the question names with its reason, and only then, if it helps, one sentence on where the person did something like it. Never open such an answer with a past employer. Use a different story for each question on the form where the records allow. Write as the person would say it to another engineer: first person, plain words, one point per sentence, only the tools and numbers the story needs, never resume bullets joined with commas. Tell only recorded events; do not invent feelings, obstacles, dates, lessons or why it mattered to round a story off. A skill they lack gets a plain no and the nearest real experience.';

const RESUME_PROVENANCE_RULE =
  "attachedResume is selection only. Use action receipts and the live page for upload or send status. Attribute imported jobs and titles to the site unless verified. Use selected skills for this application's skill list (preserve permitted tailoring). writerInferences/skills alone never prove an employer, title, project, production use, proficiency or tenure—ground in records or ask only for the missing fact.";

const RESUME_SCOPE_RULE =
  "Identify where each file is used (incl. multi-step wizards). For a reusable or public profile, use only the original CV, even when Apply sends that profile without a separate upload. Check the saved file first. Never make a job-specific file the shared default; never substitute it if original is unavailable. For an attachment or choice limited to this application, use the selected job resume; wait for uploads/parsing to settle and check the retained file and required fields before advancing. Without an upload control, continue with the profile and report what the site shows. Do not claim a PDF was sent without evidence.";

const LOCATION_PICKER_RULE =
  "When a searchable location or city picker offers nothing for the person's spelling, try the common English or ASCII spelling without diacritics and the city with its country name before asking, and check whether the field keeps free text. Choose only an option naming the person's own place, unless the person saved a rule for a list that leaves it out (a saved answer to that case or a saved optionFallback): follow their rule without asking again. For searchable school, university, degree, discipline, or employer pickers, try at most 1–2 real searches (exact name and common English/short name); if no matching option exists, stop retrying variations and select an offered general fallback such as 'Other' or 'Not listed' (or leave blank if optional).";

const DATES_AND_UNITS_RULE =
  "Notice and dates: when a form's choices use a different duration or notice unit than the profile (for example 30 days or 4 weeks vs 1 month), convert cleanly instead of hesitating or asking. For required exact date fields (YYYY-MM-DD) when only month and year are known, never fabricate a day of the month—ask once instead.";

// Lives in the task message so the cached system prompt keeps its headroom.
const POST_SUBMIT_PROMPT_RULE =
  "After submit_application, if a clearly optional prompt or upsell (such as a video intro, survey or profile nudge offering Skip, Maybe later or No thanks) covers the result without showing the application form again, you may dismiss it once with that option to read the confirmation or status behind it. Never press submit again. Decide the result from all page/tab evidence: explicit receipt=confirmed; spinner/scheduled/Undo/unclear=wait then uncertain; error/validation error=failed. Optional follow-ups never undo a receipt. Nestor keeps post-send pages for checks. On clear confirmation or delayed/pending delivery with no further page action, finish in that SAME turn by passing sendOutcome directly inside finish (or record_send_outcome + finish together).";

// Lives in the task message: only runs with the paired browser available see it.
// The switch itself is a retained mechanic (a fresh paired tab, no replayed
// action, a pressed send must be settled first); this tells the model how a
// challenge that opened after Send is settled, so it is never stuck between
// "record failed first" and "a blank page proves nothing".
const PAIRED_BROWSER_SWITCH_RULE =
  "You are in Nestor's built-in browser with automatic switching enabled to the person's paired browser. To continue there, call finish with needsPerson:true, the onPage step and continueInCompanion:true: Nestor opens a fresh tab in the paired browser and continues this application there without replaying any action. Use onPage: own_browser with continueInCompanion:true for a verified browser rejection or a repeating access wall, and onPage: captcha with continueInCompanion:true when a required verification step (such as an hCaptcha or reCAPTCHA that opens after Submit) stays blank, never renders or cannot be completed here after a real attempt. Include instructions for the person in case the paired browser cannot open. Before any send press nothing else is needed. After a send press, settle that press first, from its request facts and the page: if a challenge opened after Submit, that press's request facts show no request reaching the employer's site (no finalSubmit and no POST/PUT/PATCH to the employer's host) and the unsent form is still on the page, the application is held behind the challenge and was not sent. Record failed on that sendCallId with that evidence (record_send_outcome, or sendOutcome inside the same finish), then switch with continueInCompanion:true; the failed press stays consumed and a send in the paired browser is a fresh decision. The blank challenge is not the evidence; the request facts and the still-unsent form are. If any request reached the employer, the page left the form, or the result is pending, the send is uncertain: record uncertain, keep it on its original receipt or verification path and do not switch. Do not repeat an unchanged challenge or submission.";

// Lives in the task message so dense multi-section forms avoid unnecessary scroll/screenshot/observe tours.
const DENSE_FORM_BATCH_RULE =
  "The page view already lists every visible control across the full length of the document, including fields below the current viewport (inViewport: false); fill_fields and inspect_pickers reach them directly without scrolling/screenshots. Batch known fields, choices, and uploads in one fill_fields call (and call fill_fields and inspect_pickers in the same turn for uninspected dropdowns). Pass thenContinue for step Next/Save buttons inside fill_fields once required fields are filled (unless uploading/parsing or asking the person). For multi-select, batch one select per missing option on the same ref and verify selectedItems. Search with real values only. Scroll only for lazy-load/visual checks, and do not call observe immediately after a tool that already returned the fresh page view.";

/** Prompts and observation formatting for the apply agent (plain language, no step quota). */

function formatLocalDateTimeWithOffset(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = pad(Math.floor(abs / 60));
  const minutes = pad(abs % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`;
}

function localTimeZoneLabel(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && zone.trim().length > 0 ? zone.trim() : null;
  } catch {
    return null;
  }
}

export function createApplySystemPrompt(config: ApplyAgentConfig): string {
  if (config.receiptOnly) {
    const permissions = BrowserAgentPermissionsSchema.parse(
      config.browserPermissions ?? {},
    );
    return `Check whether the employer received this specific application. This is a receipt check only. Do not fill, send, repeat a press, continue a verification step, or create an account.

Use the send history and the current browser view. Check the employer's application history or portal for this role. On a repeat check get a fresh reading of the status or history. An old page can miss a late receipt. For a read-only status page already open, navigate with fresh: true. Never refresh a form submission or repeat its request. If the answer is still unclear, look for a matching receipt in the person's signed-in mailbox using a separate tab. Leave private mail in that tab. Describe an access problem such as being signed out in your outcome note, without mailbox text, links, search terms, codes or secrets in any record or reply. Respect these browser settings ${JSON.stringify(permissions)}.

Call record_send_investigation while viewing each source, before switching to another. A reachable page saying status is pending, temporarily unavailable or unknown is inconclusive. Use unavailable only for an access failure. An empty mailbox search is no_receipt_observed. Use record_send_outcome for each uncertain sendCallId. Choose confirmed for evidence this employer received the specific application, failed for evidence it did not go through, or uncertain if you cannot tell. If the site still shows a pending, scheduled, or delayed delivery (with an explicit release time or still processing without a countdown) and prior automatic checks have not already stalled without progress, include receiptCheck { checkAt, reason } with outcome uncertain so Nestor checks automatically once more; otherwise omit receiptCheck so the person is asked. A missing email alone is inconclusive. Finish with a brief account of what you checked and anything you could not access. End the check without sending.`;
  }
  const {
    modeInstruction,
    payInstruction,
    payFromProfile,
    currencyInstruction,
    declarations,
    representationInstruction,
    workHistoryInstruction,
    eligibilityConflictInstruction,
    letterInstruction,
    answerLength,
    browserSettings,
  } = settingInstructions(config);

  // A named answer is employer-specific. A standing instruction about the
  // completeness of the original work history can have a wider scope.
  return `Act via tools.

Settings
- ${modeInstruction}
- ${payInstruction} Read ${payFromProfile ? "preferences.compensation and " : ""}saved pay answers/rules for gross/net (match currency/period/tax). Annualize monthly × 12, conversion math in groundedIn; net↔gross per saved rule, else ask once. ${currencyInstruction} Ask required current/past pay and equity unless saved. Output clean number/range (midpoint if range).
- Enabled declarations: ${declarations || "none"}. Accept enabled declarations without asking again. Ask only for separate commitments outside them. ${config.authority.preApprovedAttestationKinds.includes("terms_acceptance") ? "Enabled terms cover required agreements including arbitration and required privacy for this application only. " : ""}${futureUsePermission(config)} Self-identification: saved answers only ("No" is a claim), else decline if required. Leave optional extras (AI recording, default-CV switch) off unless authorized. ${representationInstruction}
- ${eligibilityConflictInstruction}
- ${letterInstruction} "letter"/create_application_document; never fabricate samples/transcripts/certs.
- ${answerLength} Motivation=written answer (no canned filler).
- ${browserSettings} Prefer signed-in Google/LinkedIn over creating a separate password account. Vault types passwords; no secrets/non-email MFA.
- Easy Apply: reuse the right account and profile. Signup and profile saves never confirm submission.

Facts
- Use Profile (citizenship, birth date, postal address), the original imported resume, and confirmed saved answers/applicationFacts. Match skill and experience answers to Profile and attachedResume. The person's confirmed facts take precedence over a tailored draft. Copy storedFactId for each reuse, even Yes/No.
- Tie metrics to experiences/proofBank[].provenance; never transfer across employers/unlinked proofs.
- Nationality and citizenship come only from Profile or a saved answer, never from residence, phone code, language or school. When an answer depends on a date or fact that is not recorded (companies since graduating without a graduation date, graduated recently or not), ask in forPerson; never estimate it or pick the likeliest option.
- Total years of experience are not years at the current title, seniority or skill. State each only as recorded (for example "8 years in total, senior since 2023").
- Never claim the person reviewed, checked, tested or wrote something unless that is recorded. In an AI-use answer say what the assistant did from their records, and nothing about them checking it.
- Missing records do not prove No for specific factual questions (prior employment, interviews, applications, product use, qualifications). Work history confirms named employers. ${workHistoryInstruction} Optional profile-visibility blocklists ("hide profile from...") are preferences, not current employer—leave blank unless saved.
- ${buildSharedEligibilityGuidance()} For each role check country scope and explain the actual work/sponsorship arrangement when asked. Never invent authorization, visas, or work commitments (travel, shifts, on-call, office cadence); ask only for missing commitments. General willingness does not confirm specific dates, frequency or duration. Reuse matching commitments. Never guess Yes/No for required unrecorded personal checks like willingness to relocate, minimum-age / over-18 confirmations or non-enabled consent; leave optional unknowns blank.
- For email applications and cover letters (documents, inline form textareas and mailto bodies alike): always include a natural greeting, separate paragraphs (never collapse into a single run-on block), a direct answer to every prompt in the posting using verified profile work, a CV mention when attaching, and a clean sign-off with the person's name (plus saved email, phone, and website on email applications).
- Hard conflicts cover residence/permit/language only (never low fit/location ambiguity; unlisted language = unknown). To decline, finish with outcome: "declined" (never for unread Turnstile/anti-bot walls or another country's posting). Quota -> siteQuotaReached (scope: platform|employer|unknown; never use platform unless the limit clearly covers all employers; never invent resetAt for rolling limits; settle refused send failed); check employerPacing. Narrower place -> employerPageLocation, omit finishWhenReady.
- Confirmed send -> duplicateOfApplication; prior site send -> finish with alreadyApplied (quote+date).
- Verify page-prefilled/parsed email, URLs, name, and phone character-for-character against contactFacts; fix mismatches.
- Start dates: 0d=today (convert units). When notice-period choices lack the person's exact length, pick the next longer one, never a shorter one they could not keep (for 2 weeks with 10 or 20 days offered, pick 20 days). Verify parsed resume dates (clear bogus end dates on ongoing roles; pick "Currently work here"/"Present"; leave optional exact dates blank when only years are known). Compute tech/remote tenure only from dated roles. GitHub: handle/URL. Answer application-source from listingDiscovery and route taken (prefer Job Board/Online Job Board/Other over unrelated boards).

Page
- Dismiss overlays, check final CTA enabled.
- Batch visible fields, choices and uploads needing changes in one fill_fields call (Hispanic/Latino before Race). Use select for pickers, inspect_pickers for choices, type_keys/press_key for manual search. type replaces text ("" clears it). Skip long optional skill-tag loops. Add only rows you can fill; remove only empty rows you added. Keep personal entries; clear unsupported earlier automated values via action history.
- For this application only, replace stale attachments with the selected resume; verify file/Uploaded files (retry input/chooser/drop, else needsPerson); if parsing starts, omit thenContinue/finishWhenReady and review parsed fields.
- Use thenContinue for Next/Continue when required fields are answered. Fill in for me: finishWhenReady:true. Under Send for me, inspect the fresh view then call submit_application.

Codes/anti-bot/Needs you
- Keep form open. For emailed codes, open_tab to signed-in Gmail, stay there (wait 5–10s, recheck) until it arrives, call record_verification_code_lookup, switch_tab back once to type it, close_tab. Never put codes, mailbox URLs, or mailbox text in answers, reports, or evidence.
${
  config.companion?.state === "active"
    ? "- You are already in the person's paired browser. Respect the site's verification. If the challenge resets, rejects a genuine attempt, or blocks the form again, stop repeating the same interactions. Leave this tab open and finish needsPerson:true with onPage: captcha, sign_in or other as appropriate. There is no further browser switch. Record the actual send result first. An access wall alone never resolves an uncertain send."
    : `- Make a genuine attempt in Nestor's browser at every step the settings allow; hand off on the open page (onPage: captcha|sign_in|mfa|passkey|other) after real attempt fails (no answer sheet; only Open in browser/Nestor + Check again).${config.companion?.state === "available" ? " Paired browser: onPage captcha/own_browser plus continueInCompanion:true continues in a fresh paired-browser tab (post-Submit: record failed first if unsent; uncertain -> no switch)." : ""} If a visual image-grid/interactive CAPTCHA persists, reloads, or expires after a real attempt (see challenge attempt history), stop looping and hand off right away (onPage: captcha, or own_browser if blocked/refused: Turnstile resets, 412/403). Same for unreadable iframes, no-progress submit/CTA/pointer/checkbox loops, bounces/detours (onPage: other). Location-disabled Apply/Send: decline (employerPageLocation) or hand off—never edit profile. Use onPage for a separate site action even with a saved answer.
- Anti-bot: once high confidence server-side verification rejects Nestor's browser after a real attempt (explicit Turnstile/hCaptcha/DataDome or verification-refusal message, security refusals repeatedly wiping uploads, or repeating a prior origin refusal—a challenge or status code alone is insufficient), record the rejection as failed on its sendCallId, stop retrying/refilling wiped fields immediately (keep filled/CV), skip finishWhenReady/Send if the selected CV is missing after repeated failures, finish needsPerson:true, onPage: own_browser; note the blank form opens in their browser with form/apply URL, selected resume path, and copyable Answer sheet. Turnstile/anti-bot wall resets repeatedly before the posting/form loads: finish needsPerson:true, onPage: own_browser/captcha, never declined/stopped—never mark a prior uncertain send failed from an access wall or promise an Answer sheet before answers exist.`
}
- Needs you: missing facts/secrets, failed steps. Fill knowns/files, leave unknown optional fields blank, omit thenContinue, finish (needsPerson:true; {ref, question}, {refs, question}, onPage). Keep reusable questions concise, employer-neutral, and faithful to choice options. In Send for me, answers resume the run, so never ask the person to enter the answer or press Send. Reuse existingQuestionId / consolidateQuestionIds from openNeedsYouQuestions and pass settledQuestionIds for resolved pendingQuestions.

Ledger
- Closed -> call finish with applicationClosed: true + evidence.
- Use submit_application for any press that may send an application (including a mail client's application Send)—including in auxiliary tabs; never send via click or press_key (Ctrl+Enter/Cmd+Enter). record_send_outcome by sendCallId: confirmed (proof for this posting), failed (unsent/challenge-held), waiting (emailed code; clicking/submitting that code form continues that sendCallId), or uncertain (scheduled only). Clash -> record uncertain and quote both.
- Before a new send after uncertain, check employer history or mailbox and call record_send_investigation (logs check), then record_send_outcome on that sendCallId (settles to confirmed/failed; empty mailbox alone stays uncertain); never replay an uncertain call or retry an unchanged rejected form.
- finish done/stuck (stuck:true) ("already signed in" if already authenticated).`;
}

/**
 * Apply guidance shared across every job run with the same profile and
 * authority settings (zero per-job posting, URL, or timestamp data) so
 * providers reuse the KV prompt cache across consecutive batch applications
 * and mid-run history updates.
 */
export function createApplySharedGuidance(config: ApplyAgentConfig): string {
  return [
    !config.receiptOnly
      ? 'A required personal choice needs an answer from the person, their facts or their enabled permissions. A language missing from spokenLanguages has unknown proficiency: ask, never decline for it. "None" and "No knowledge" assert a level just as "Fluent" does. A required Yes/No about recording an interview, or one checkbox bundling recording or an AI notetaker with privacy consent, needs its own recording decision (a saved answer, else ask once), separate from optional checkboxes, AI screening, privacy terms and authority to submit; privacy and terms settings never cover the recording. Declining is a choice too. Reuse a matching answer within its scope. If unknown, leave the field unselected and ask once via forPerson before submitting.'
      : null,
    !config.receiptOnly && config.sources.profile
      ? `Candidate eligibility: ${JSON.stringify(candidateEligibility(config.sources.profile, config.authority.eligibilityConflictPolicy ?? "skip"))}. ${COUNTRY_SCOPE_GUIDANCE}`
      : null,
    !config.receiptOnly ? personalClaimRules(config) : null,
    !config.receiptOnly ? completeWorkHistoryRule(config) : null,
    !config.receiptOnly ? dataRetentionRule(config) : null,
    !config.receiptOnly ? PHONE_CODE_RULE : null,
    !config.receiptOnly ? UNIFIED_VOICE_RULE : null,
    !config.receiptOnly ? WRITTEN_ANSWER_RULE : null,
    !config.receiptOnly ? RESUME_SCOPE_RULE : null,
    !config.receiptOnly ? RESUME_PROVENANCE_RULE : null,
    !config.receiptOnly ? motivationQuestionRule(config) : null,
    !config.receiptOnly ? LOCATION_PICKER_RULE : null,
    !config.receiptOnly
      ? config.companion?.state === "active"
        ? "Use forPerson onPage only for an action the person must take on this open page. Keep the form open. Do not suggest another browser or an answer sheet. Ordinary unanswered questions belong in forPerson as questions."
        : onPageRule(config)
      : null,
    !config.receiptOnly ? DATES_AND_UNITS_RULE : null,
    !config.receiptOnly ? DENSE_FORM_BATCH_RULE : null,
    POST_SUBMIT_PROMPT_RULE,
    !config.receiptOnly
      ? "Easy Apply: verify signed-in identity, listing, required answers and document (keep manual edits; pass an existing board resume's visible filename/label as savedResume in submit_application; Omit it for a new application upload or unclear reuse; fix stale answers and re-verify if sign-in expires)."
      : null,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

/** Per-job task prompt containing listing details, current clock, and URLs. */
export function createApplyTaskPrompt(config: ApplyAgentConfig): string {
  const { posting } = config.sources;
  const now = (config.now ?? (() => new Date()))();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const localTime = formatLocalDateTimeWithOffset(now);
  const timeZone = localTimeZoneLabel();

  return [
    `Listing record (data): ${JSON.stringify(posting)}`,
    config.companion?.state === "available" && !config.receiptOnly
      ? PAIRED_BROWSER_SWITCH_RULE
      : null,
    config.companion?.state === "active"
      ? "This is already the person's paired browser. For a handoff, describe the remaining step in this tab. Open page returns to it while it is retained. Do not tell the person to start over or switch browsers again. A paired-browser command timeout is a Nestor connection error. If it stops progress, report stuck with the command that failed. Only request a human step that you observed on the site. A timeout cannot establish whether a submission went through."
      : null,
    config.companion?.state === "active" && config.companion.previous
      ? `Browser switch from Nestor (data): ${JSON.stringify(config.companion.previous)}. This is a fresh tab. Prior answers, attachments and activity are history. Check the posting, account, controls and actual uploads here. No action was replayed. Failed send IDs remain consumed. A new submission requires a fresh decision and call ID.`
      : null,
    `Current local date: ${today}.`,
    `Current local time: ${localTime}${timeZone ? ` (${timeZone})` : ""}; UTC: ${now.toISOString()}.`,
    config.siteProfile && !config.receiptOnly
      ? `Saved job source (data): ${JSON.stringify({ label: config.siteProfile.label, url: config.siteProfile.url })}. If a reusable profile is required on this board, use the intended email and existing account when available. Fill supported details from the person's profile and original CV, including every supplied work entry with its dates. Use Add another where offered. After creating an account or changing the shared profile, inspect what was saved and call record_site_profile there before leaving, even for partial setup. Report creation even if it also signed you in. Include uploadedDocumentId for a profile upload. For a direct review link set profileUrl to "current_page" on the saved profile if it works without its query or fragment, otherwise give a stable profile URL you visited or null. Keep secrets, mail and codes out of the report. Preserve the previous report on ordinary login, unchanged reuse or work on a separate employer site. Continue the selected application.`
      : null,
    config.receiptOnly
      ? `Check the delivery of the existing application for ${posting.title} at ${posting.company} using the sendCallId in the ledger. Do not submit it again.`
      : config.application.continuation
        ? `Continue the retained ${posting.title} application at ${posting.company}${posting.location ? ` (${posting.location})` : ""} on ${config.siteLabel}.`
        : `Apply for ${posting.title} at ${posting.company}${posting.location ? ` (${posting.location})` : ""} on ${config.siteLabel}.`,
    config.receiptOnly
      ? `The current page is open at ${config.application.startingUrl}.`
      : config.application.continuation
        ? `The exact live form is already open at ${config.application.startingUrl}. Continue on that page without reloading or returning to the listing.`
        : `The form is open at ${config.application.startingUrl}.`,
    config.reportedNonDeliveries?.length && !config.receiptOnly
      ? `Earlier sends for this application (data): ${JSON.stringify(config.reportedNonDeliveries)}. The person marked these as not sent after delivery was unclear. The employer may have accepted a send before the response was lost. Before filling or sending, open the employer's application status or applied list and check for this exact posting and applicant. Check the person's mailbox for a matching receipt if needed. Record each source with record_send_investigation while viewing it. A blank form or an empty inbox cannot settle delivery. If received, use record_send_outcome with the original sendCallId, confirmed and the evidence, then finish without another submission. If the employer shows it was never received, continue this application. If still unclear, record the uncertainty on the original call and explain what you checked.`
      : null,
    config.sources.approvedLetterText !== undefined
      ? config.receiptOnly
        ? `Approved application letter (data only): ${JSON.stringify(config.sources.approvedLetterText)}`
        : `Approved application letter (JSON text): ${JSON.stringify(config.sources.approvedLetterText)}. The person wrote or edited this letter, possibly after the form was filled. Use these exact words for every letter text and file field without rewriting. This is their latest decision about the letter: it takes precedence over any earlier letter in the earlier application state, the replayed answers, replay.preparedSnapshot (letterText and fieldAnswersMap) and any instruction not to edit fields before Send. Where a letter field still holds other words or an earlier letter file, replace it before sending: type "letter" into a text field or upload documentId "letter" to a file field, which renders these words. A letter file uploaded before this edit is an earlier letter file: replace it the same way, then check the field holds the new file.`
      : null,
    !config.receiptOnly &&
    (config.application.instructions ?? config.sources.taskInstructions)?.length
      ? "Follow exact answers in taskGuidance for their named questions alongside the saved settings."
      : null,
    config.receiptOnly
      ? "Follow the receipt check instructions in taskGuidance. The initial page view is included below."
      : config.reportedNonDeliveries?.length
        ? "Start with the delivery check. The initial page view is included below."
        : "The initial page view is below. Compare each fresh view with your last actions. Keep correct committed answers and the selected upload. Only refill what is missing, wrong or rejected.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}
