import { BrowserAgentPermissionsSchema } from "@nestor/contracts";
import {
  buildSharedEligibilityGuidance,
  LANGUAGE_REQUIREMENT_RULE,
} from "../shared-eligibility";

/**
 * Pay. The tax-basis and period rules are the person's; the currency rule
 * follows their Settings choice (`convertSalaryCurrency`, on unless turned
 * off), so a form in another currency never blocks the run by default.
 */
const PAY_RULE =
  "Pay: the person's saved answers, standing facts and task guidance come first. preferences.compensation holds figures and their tax basis only. A rule for answering on another basis is usually a saved answer (for example one about gross or net pay), so read every saved pay answer before concluding there is none. When they give a rule for a field on another tax basis (for example convert net to gross as a careful person would, or state that the figures are net), follow that rule directly without asking again and show any conversion in groundedIn. The rule covers a typed amount and a banded or range choice alike: where the field cannot take a net figure, estimate the other basis as a careful person would, state the tax assumption in groundedIn, and choose the band that contains the estimate (its midpoint for a range). Following the person's rule is not inventing a multiplier. When following a person's saved conversion rule, keep period (monthly vs yearly), tax basis (gross is above net, never just relabeling net as gross), and currency (convert between currencies like EUR and USD rather than keeping the same number under a different currency symbol) consistent, and explain the conversion clearly in groundedIn. Only when no saved figure matches the field's tax basis and the person gave no such rule, ask once rather than inventing a net-gross multiplier. A required current or past salary is asked unless saved. Equity or stock expectations are unknown unless saved.";

/** What to do with a pay field in another currency or unit than the saved figure. */
export function payCurrencyRule(convertSalaryCurrency: boolean): string {
  return convertSalaryCurrency
    ? `Pay currency ("Convert salary currency" is ON): saved figures in the field's currency come first; otherwise for a different currency/unit (USD, GBP, SAR, INR or Lacs per annum), convert the saved figure into the field's currency and period at a current market exchange rate and continue without asking. If unsure of today's rate, look it up once in a second tab, close it and return. Keep tax basis, apply period/unit (Lacs per annum = yearly amount ÷ 100,000), round sensibly, type only the converted figure (never type a foreign-currency string like 'EUR 45,000'), pick the matching band for ranges, and state figure, rate and math in groundedIn (e.g. "Converted from saved €85,000/year at ~1.08 USD/EUR ≈ $91,800/year"). A conversion is never a reason to pause.`
    : `Pay currency (the person's setting "Convert salary currency" is OFF): a tax-basis rule alone (such as converting net to gross in EUR) does not authorize converting into a different currency. A saved answer in one currency (such as EUR) never answers a field explicitly denominated in a different local currency or unit (such as USD, GBP, SAR, INR or Lacs per annum) unless the person saved a figure or explicit currency-conversion rule for that target currency/unit: never type a foreign-currency string like 'EUR 45,000' into an INR/other-currency field and never invent an exchange rate. Leave the field blank and ask once via forPerson.`;
}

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
  return rules.join(" ");
}
import {
  controlValueFingerprint,
  describeControlAnswered,
  holdsAnswer,
} from "./form-facts";
import { observedCommittedCallingCode } from "./phone-answer";
import type {
  ApplyAgentConfig,
  ApplyFormObservation,
  ApplyPlacement,
} from "./types";
import {
  candidateEligibility,
  COUNTRY_SCOPE_GUIDANCE,
} from "../search/shared/person-eligibility";

/**
 * The privacy and terms settings cover what this application needs; keeping
 * the person's data for later is a separate choice they make themselves.
 */
function futureUsePermission(config: ApplyAgentConfig): string {
  return config.authority.preApprovedAttestationKinds.includes(
    "marketing_contact_consent",
  )
    ? "Future-use consent ON. Allow contact and data storage for future roles, including stated periods. Matching saved answers take priority."
    : "Future-use consent NOT pre-approved. Use a matching confirmed answer or ask before sending.";
}

function dataRetentionRule(config: ApplyAgentConfig): string {
  const instruction = config.authority.preApprovedAttestationKinds.includes(
    "marketing_contact_consent",
  )
    ? "This permission covers a talent pool even with a specific start or duration. A saved refusal overrides it for matching terms. Use the permission for other periods without asking."
    : "Without a matching answer, leave it unchecked or choose its decline option when optional, and ask once via forPerson when required. Leave required choices blank until answered. Neither Yes nor No is implied. Keep the purpose, duration, starting event and any sharing terms in the question. Default to global across employers for matching terms only. Respect a narrower scope. A different duration, purpose, start or recipient needs its own decision.";
  return `${futureUsePermission(config)} ${instruction} A privacy notice that must be acknowledged to process this application follows the privacy and terms settings. Those settings alone never cover keeping data for future roles. Match saved answers by purpose, duration, starting event and sharing terms within their scope. Compare durations by length after converting units: 2 years, 24 months and 730 days are one period; 24 months and 36 months are different periods.`;
}

const PHONE_CODE_RULE =
  "Phone code: match phoneFacts.primary.callingCode + local number (verify committed calling code on read-back; never keep a mismatched page-prefilled prefix or work around it by typing +code into the local number box, and never stretch a location fallback to a phone code). Only if primary calling code is unavailable or mislisted, use backupPhone / phoneFacts.backup if its code is offered and confirmed on read-back (never replace an available primary code); else follow a saved dialing-code rule (across sites) or pause on that step and ask once in forPerson without advancing or submitting.";

const UNIFIED_VOICE_RULE =
  'Voice: write employer-facing cover letters and written form answers in one unified candidate voice where the attached resume is the person\'s own background—never contrast "my profile" with "my attached CV" or "my resume", never mention tailoring, tailoring modes, or skill extensions, and write concise natural prose instead of verbatim copy-paste of multi-metric resume bullets.';

const RESUME_PROVENANCE_RULE =
  "attachedResume is selection only. Use action receipts and the live page for upload or send status. Attribute imported jobs and titles to the site unless verified. Use selected skills for this application's skill list (preserve permitted tailoring). writerInferences/skills alone never prove an employer, title, project, production use, proficiency or tenure—ground in records or ask only for the missing fact.";

const RESUME_SCOPE_RULE =
  "Identify where each file is used (incl. multi-step wizards). For a reusable or public profile, use only the original CV, even when Apply sends that profile without a separate upload. Check the saved file first. Never make a job-specific file the shared default; never substitute it if original is unavailable. For an attachment or choice limited to this application, use the selected job resume; wait for uploads/parsing to settle and check the retained file and required fields before advancing. Without an upload control, continue with the profile and report what the site shows. Do not claim a PDF was sent without evidence.";

const LOCATION_PICKER_RULE =
  "When a searchable location or city picker offers nothing for the person's spelling, try the common English or ASCII spelling without diacritics and the city with its country name before asking, and check whether the field keeps free text. Choose only an option naming the person's own place, unless the person saved a rule for a list that leaves it out (a saved answer to that case or a saved optionFallback): follow their rule without asking again. For searchable school, university, degree, discipline, or employer pickers, try at most 1–2 real searches (exact name and common English/short name); if no matching option exists, stop retrying variations and select an offered general fallback such as 'Other' or 'Not listed' (or leave blank if optional).";

const ON_PAGE_RULE =
  "forPerson onPage is only for an action the person must take on the web page themselves: CAPTCHA, sign-in, MFA, passkey, or a site control failing after real attempts. For stuck controls/dropdowns/loops without a server-side anti-bot refusal, use onPage: other on the open tab—reserve onPage: own_browser strictly for server-side anti-bot/WAF rejections of Nestor's browser. Attempt solving a visual CAPTCHA genuinely once; if it resets, spawns a second repeating image grid, or refuses verification, stop immediately and hand off cleanly. Never use it to keep the tab open or to describe what Nestor will do after the person answers; Nestor restores the form once questions are answered. For own_browser handoffs, Nestor closes the blocked tab on settle and gives the apply link and answer sheet—never say the posting, form, or tab was left open.";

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
export const PAIRED_BROWSER_SWITCH_RULE =
  "You are in Nestor's built-in browser with automatic switching enabled to the person's paired browser. To continue there, call finish with needsPerson:true, the onPage step and continueInCompanion:true: Nestor opens a fresh tab in the paired browser and continues this application there without replaying any action. Use onPage: own_browser with continueInCompanion:true for a verified browser rejection or a repeating access wall, and onPage: captcha with continueInCompanion:true when a required verification step (such as an hCaptcha or reCAPTCHA that opens after Submit) stays blank, never renders or cannot be completed here after a real attempt. Include instructions for the person in case the paired browser cannot open. Before any send press nothing else is needed. After a send press, settle that press first, from its request facts and the page: if a challenge opened after Submit, that press's request facts show no request reaching the employer's site (no finalSubmit and no POST/PUT/PATCH to the employer's host) and the unsent form is still on the page, the application is held behind the challenge and was not sent. Record failed on that sendCallId with that evidence (record_send_outcome, or sendOutcome inside the same finish), then switch with continueInCompanion:true; the failed press stays consumed and a send in the paired browser is a fresh decision. The blank challenge is not the evidence; the request facts and the still-unsent form are. If any request reached the employer, the page left the form, or the result is pending, the send is uncertain: record uncertain, keep it on its original receipt or verification path and do not switch. Do not repeat an unchanged challenge or submission.";

// Lives in the task message so dense multi-section forms avoid unnecessary scroll/screenshot/observe tours.
const DENSE_FORM_BATCH_RULE =
  "The page view already lists every visible control across the full length of the document, including fields below the current viewport (inViewport: false); fill_fields and inspect_pickers reach them directly without scrolling/screenshots. Batch known fields, choices, and uploads in one fill_fields call (and call fill_fields and inspect_pickers in the same turn for uninspected dropdowns). Pass thenContinue for step Next/Save buttons inside fill_fields once required fields are filled (unless uploading/parsing or asking the person). For multi-select, batch one select per missing option on the same ref and verify selectedItems. Search with real values only. Scroll only for lazy-load/visual checks, and do not call observe immediately after a tool that already returned the fresh page view.";

/** Prompts and observation formatting for the apply agent (plain language, no step quota). */

const DECLARATION_LABELS = {
  truthfulness_certification: "truthfulness certification",
  privacy_notice_acknowledgement: "privacy acknowledgement",
  terms_acceptance: "required terms (including arbitration)",
  background_check_consent: "background checks",
  equal_opportunity_self_identification: "self-identification (EEO)",
  marketing_contact_consent: "marketing or future-role contact consent",
} as const;

export function formatLocalDateTimeWithOffset(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = pad(Math.floor(abs / 60));
  const minutes = pad(abs % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`;
}

export function localTimeZoneLabel(): string | null {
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
  const modeInstruction =
    config.authority.mode === "autonomous_submit"
      ? "Mode: Send for me. Fill, send with submit_application, record outcome, finish needsPerson:false."
      : "Mode: Fill in for me. Fill answerable fields, finish Ready without pressing Send.";

  const coverLetterPolicy =
    config.writing?.coverLetterPolicy ?? "when_required";
  const letterInstruction = {
    never: "Cover letters: never write; leave blank.",
    when_required:
      "Cover letters: attach letter if offered; write only if required.",
    when_possible: "Cover letters: attach letter or write if offered.",
  }[coverLetterPolicy];

  const answerLength =
    config.writing?.writtenAnswerLength === "full"
      ? "Written answers: 4–6 grounded sentences (~70–90% limit)."
      : "Written answers: 1–2 direct sentences grounded in a recorded specific.";

  const payFromProfile =
    config.authority.salaryDisclosure === "answer_from_profile";
  const payInstruction = payFromProfile
    ? "Pay: ON (expected only, not current/history)."
    : "Pay: Pause (leave pay fields unless answered).";
  // The person's currency choice; absent means convert and carry on. It
  // shapes only pay Apply may answer: paused pay stays the person's to give.
  const currencyInstruction =
    config.authority.convertSalaryCurrency === false
      ? "Convert salary currency: OFF—ask once."
      : payFromProfile
        ? "Convert salary currency: ON—convert; never pause for it."
        : "Convert salary currency: ON (used only when Pay is ON).";

  const representMe = config.authority.representMe === true;
  const declarations = config.authority.preApprovedAttestationKinds
    .map((kind) => DECLARATION_LABELS[kind])
    .join(", ");
  const representationInstruction = representMe
    ? `Represent me: ON—draft in person's voice even under "own words/no generic AI" guidance; answer AI-use questions accurately; mandatory false "I did not use AI" cert -> preserve draft/page, needsPerson.`
    : `Represent me: OFF—hand "own words/no AI" & mandatory false "I did not use AI" certs to needsPerson (preserve draft/page); answer AI-use questions accurately.`;
  // The person's own optional setting. Off keeps work history open-ended.
  const workHistoryInstruction =
    config.authority.workHistoryComplete === true
      ? "Work history COMPLETE (setting): answer No to having worked at an employer absent from it, without asking."
      : "Never assume it lists every job. Use standingFacts for unlisted employers. Ask if unknown.";

  const eligibilityPolicy =
    config.authority.eligibilityConflictPolicy ?? "skip";
  const eligibilityConflictInstruction =
    eligibilityPolicy === "always_apply"
      ? `Hard conflicts (${config.authority.eligibilityConflictConfirmed ? "confirmed" : "always apply"}): never decline/ask (omit eligibilityConflictConfirmation) just for posting text if form takes honest answers—answer accurately and continue; decline only if form blocks.`
      : eligibilityPolicy === "ask_once"
        ? `Hard conflicts (ask once): honest answer accepted -> finish.eligibilityConflictConfirmation {kind,requirement,applicantFact}. This creates the choice. Never repeat it in forPerson. Decline if blocked.`
        : `Hard conflicts (skip): decline genuine residence/permit/language conflicts (never low fit/location ambiguity).`;

  const perms = BrowserAgentPermissionsSchema.parse(
    config.browserPermissions ?? {},
  );
  const browserSettings = `Perms: CAPTCHA=${perms.solveCaptchas ? "ON" : "OFF"} sign-in=${perms.signIn ? "ON" : "OFF"} Google=${perms.googleSignIn ? "ON" : "OFF"} accounts=${perms.createAccounts ? "ON" : "OFF"}.`;

  // A named answer is employer-specific. A standing instruction about the
  // completeness of the original work history can have a wider scope.
  return `Act via tools.

Settings
- ${modeInstruction}
- ${payInstruction} Read preferences.compensation and saved pay answers/rules for gross/net (match currency/period/tax). Annualize monthly × 12, conversion math in groundedIn; net↔gross per saved rule, else ask once. ${currencyInstruction} Ask required current/past pay and equity unless saved. Output clean number/range (midpoint if range).
- Enabled declarations: ${declarations || "none"}. Accept enabled declarations without asking again. Ask only for separate commitments outside them. ${config.authority.preApprovedAttestationKinds.includes("terms_acceptance") ? "Enabled terms cover required agreements including arbitration and required privacy for this application only. " : ""}${futureUsePermission(config)} Self-identification: saved answers only ("No" is a claim), else decline if required. Leave optional extras (AI recording, default-CV switch) off unless authorized. ${representationInstruction}
- ${eligibilityConflictInstruction}
- ${letterInstruction} "letter"/create_application_document; never fabricate samples/transcripts/certs.
- ${answerLength} Motivation=written answer (no canned filler).
- ${browserSettings} CAPTCHA ON: screenshot+pointer (20–30s wait). Prefer signed-in Google/LinkedIn over creating a separate password account. Vault types passwords; no secrets/non-email MFA.
- Easy Apply: reuse the right account and profile. Signup and profile saves never confirm submission.

Facts
- Use Profile (citizenship, birth date, postal address), the original imported resume, and confirmed saved answers/applicationFacts. Match skill and experience answers to Profile and attachedResume. The person's confirmed facts take precedence over a tailored draft. Copy storedFactId for each reuse, even Yes/No.
- Tie metrics to experiences/proofBank[].provenance; never transfer across employers/unlinked proofs.
- Missing records do not prove No for specific factual questions (prior employment, interviews, applications, product use, qualifications). Work history confirms named employers. ${workHistoryInstruction} Optional profile-visibility blocklists ("hide profile from...") are preferences, not current employer—leave blank unless saved.
- ${buildSharedEligibilityGuidance()} For each role check country scope and explain the actual work/sponsorship arrangement when asked. Never invent authorization, visas, or work commitments (travel, shifts, on-call, office cadence); ask only for missing commitments. General willingness does not confirm specific dates, frequency or duration. Reuse matching commitments. Never guess Yes/No for required unrecorded personal checks like willingness to relocate, minimum-age / over-18 confirmations or non-enabled consent; leave optional unknowns blank.
- For email applications and cover letters (documents, inline form textareas and mailto bodies alike): always include a natural greeting, separate paragraphs (never collapse into a single run-on block), a direct answer to every prompt in the posting using verified profile work, a CV mention when attaching, and a clean sign-off with the person's name (plus saved email, phone, and website on email applications).
- Hard conflicts cover residence/permit/language only (never low fit/location ambiguity; unlisted language = unknown). To decline, finish with outcome: "declined" (never for unread Turnstile/anti-bot walls or another country's posting). Quota -> siteQuotaReached (scope: platform|employer|unknown; never use platform unless the limit clearly covers all employers; never invent resetAt for rolling limits; settle refused send failed); check employerPacing. Narrower place -> employerPageLocation, omit finishWhenReady.
- Confirmed send -> duplicateOfApplication; prior site send -> finish with alreadyApplied (quote+date).
- Verify page-prefilled/parsed email, URLs, name, and phone character-for-character against contactFacts; fix mismatches.
- Start dates: 0d=today (convert units). Verify parsed resume dates (clear bogus end dates on ongoing roles; pick "Currently work here"/"Present"; leave optional exact dates blank when only years are known). Compute tech/remote tenure only from dated roles. GitHub: handle/URL. Answer application-source from listingDiscovery and route taken (prefer Job Board/Online Job Board/Other over unrelated boards).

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
    : `- Make a genuine attempt in Nestor's browser; hand off on the open page (onPage: captcha|sign_in|mfa|passkey|other) after real attempt fails (no answer sheet; only Open in browser/Nestor + Check again).${config.companion?.state === "available" ? " Paired browser: onPage captcha/own_browser plus continueInCompanion:true continues in a fresh paired-browser tab (post-Submit: record failed first if unsent; uncertain -> no switch)." : ""} If a visual image-grid/interactive CAPTCHA persists, reloads, or expires after a real attempt (see challenge attempt history), stop looping and hand off right away (onPage: captcha, or own_browser if blocked/refused: Turnstile resets, 412/403). Same for unreadable iframes, no-progress submit/CTA/pointer/checkbox loops, bounces/detours (onPage: other). Location-disabled Apply/Send: decline (employerPageLocation) or hand off—never edit profile. Use onPage for a separate site action even with a saved answer.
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
    !config.receiptOnly && config.authority.workHistoryComplete === true
      ? 'The person turned on "My CV history is complete — answer No for unlisted employers": their original resume and Profile list every employer they have worked for. When asked whether they worked at, for or with an employer absent there, answer No without asking; a role there, or at a subsidiary or former name the question lists, still means Yes. The setting says nothing about past applications, interviews, referrals or people they know there.'
      : null,
    !config.receiptOnly ? dataRetentionRule(config) : null,
    !config.receiptOnly ? PHONE_CODE_RULE : null,
    !config.receiptOnly ? UNIFIED_VOICE_RULE : null,
    !config.receiptOnly ? RESUME_SCOPE_RULE : null,
    !config.receiptOnly ? RESUME_PROVENANCE_RULE : null,
    !config.receiptOnly
      ? config.authority.representMe
        ? 'A plain motivation, interest or "why this company/role" question—including prompts asking for answers in your own words or discouraging generic AI—is a writing task. Use their facts and this role to draft a specific answer, even if a previous attempt asked them to write it, and include any settled earlier card ID in settledQuestionIds. Distinguish style guidance from a mandatory false certification of unaided/no-AI authorship or a genuinely required human-only response: answer factual AI-use disclosure questions truthfully, and preserve a mandatory false no-AI declaration or required human-only response for the person on the open page.'
        : 'A plain motivation, interest or "why this company/role" question without an explicit "own words / no AI" restriction is an ordinary writing task: draft a concise, specific answer from the person\'s real facts and this role rather than pushing it back to Needs you. With Represent me OFF, reserve Needs you for explicit "own words / no AI" prompts, mandatory no-AI certifications, missing personal facts, or unrecorded commitments.'
      : null,
    !config.receiptOnly ? LOCATION_PICKER_RULE : null,
    !config.receiptOnly
      ? config.companion?.state === "active"
        ? "Use forPerson onPage only for an action the person must take on this open page. Keep the form open. Do not suggest another browser or an answer sheet. Ordinary unanswered questions belong in forPerson as questions."
        : ON_PAGE_RULE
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

export function createApplyUserPrompt(config: ApplyAgentConfig): string {
  return [createApplySharedGuidance(config), createApplyTaskPrompt(config)]
    .filter(Boolean)
    .join("\n");
}

/** What a field holds now, so the model can see its own answers took. */
function describeAnswered(
  control: ApplyFormObservation["controls"][number],
): string {
  return describeControlAnswered(control);
}

/** A field that no longer holds the model's last write to it. */
export interface FieldWriteChange {
  youSet: string;
  times: number;
}

function describeControl(
  control: ApplyFormObservation["controls"][number],
  asChoice = false,
  controlProvenance?: ReadonlyMap<string, "agent-set" | "page-prefilled">,
  writeChanges?: ReadonlyMap<string, FieldWriteChange>,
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
  const provenance = controlProvenance?.get(control.ref);
  if (
    provenance &&
    control.visible &&
    control.kind !== "file" &&
    control.credentialRole !== "password" &&
    control.credentialRole !== "one_time_code" &&
    control.valueReadability !== "opaque" &&
    control.valueReadability !== "unreadable" &&
    controlValueFingerprint(control) !== "" &&
    (holdsAnswer(control) ||
      (control.selectedItems !== undefined && control.selectedItems.length > 0))
  ) {
    parts.push(provenance);
  }
  const writeChange = writeChanges?.get(control.ref);
  if (writeChange)
    parts.push(
      `no longer holds your last write: you set ${writeChange.youSet ? JSON.stringify(writeChange.youSet) : "it empty"}${writeChange.times > 1 ? `; changed away from your writes ${writeChange.times} times` : ""}`,
    );
  if (control.frame) parts.push(`frame: ${control.frame.origin}`);
  if (control.nativePhoneCountry)
    parts.push(
      `native phone country: ${JSON.stringify(control.nativePhoneCountry)} · phone input: ${JSON.stringify(control.value)}`,
    );
  const callingCode = observedCommittedCallingCode(control);
  if (callingCode)
    parts.push(`committed calling code: ${JSON.stringify(callingCode)}`);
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
    const clearedConfirmed =
      count === 0 && Boolean(upload.selectedFileName) && holdsAnswer(control)
        ? " (cleared after selection; attachment confirmed on page/network)"
        : "";
    parts.push(
      `native file input: ${count} ${count === 1 ? "file" : "files"}${count ? ` ${JSON.stringify(held)}` : clearedConfirmed}`,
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
function describeFields(
  controls: ApplyFormObservation["controls"],
  controlProvenance?: ReadonlyMap<string, "agent-set" | "page-prefilled">,
  writeChanges?: ReadonlyMap<string, FieldWriteChange>,
) {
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
        rows: [
          describeControl(control, false, controlProvenance, writeChanges),
        ],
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
        rows: group.map((option) =>
          describeControl(option, true, controlProvenance, writeChanges),
        ),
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

/** Disambiguate repeated labels by section or nearby text. */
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

/** Collapse blank runs in page text into single spaces or line breaks. */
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
  /** emptyFields split by where they are, so hidden backing inputs are not read as missing answers. */
  emptyCounts: {
    requiredVisible: number;
    optionalVisible: number;
    hidden: number;
  };
  visibility: ReadonlyMap<string, FieldVisibility>;
}

const LARGE_INLINE_OPTIONS_LIMIT = 8;

function normalizeListboxLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim().toLowerCase();
}

function largeComboboxOptionSets(
  controls: ApplyFormObservation["controls"],
): ReadonlyArray<ReadonlySet<string>> {
  const smallControlLabels = new Set<string>();
  for (const control of controls) {
    if (
      control.options.length === 0 ||
      control.options.length > LARGE_INLINE_OPTIONS_LIMIT
    )
      continue;
    for (const option of control.options) {
      const normalized = normalizeListboxLine(option);
      if (normalized) smallControlLabels.add(normalized);
    }
  }
  const sets: Set<string>[] = [];
  for (const control of controls) {
    if (
      control.kind !== "combobox" ||
      control.options.length <= LARGE_INLINE_OPTIONS_LIMIT
    )
      continue;
    const labels = new Set<string>();
    for (const option of control.options) {
      const normalized = normalizeListboxLine(option);
      if (normalized && !smallControlLabels.has(normalized))
        labels.add(normalized);
    }
    if (labels.size > LARGE_INLINE_OPTIONS_LIMIT) sets.push(labels);
  }
  return sets;
}

function stripOpenComboboxOptionDumps(
  pageText: string,
  optionSets: ReadonlyArray<ReadonlySet<string>>,
): string {
  if (!pageText || optionSets.length === 0) return pageText;
  let text = pageText;
  for (const optionLabels of optionSets) {
    const lines = text.split("\n");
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
    text = kept.join("\n").trim();
  }
  return text;
}

export function applyObservationView(
  observation: ApplyFormObservation,
  options?: {
    controlProvenance?:
      | ReadonlyMap<string, "agent-set" | "page-prefilled">
      | undefined;
    writeChanges?: ReadonlyMap<string, FieldWriteChange> | undefined;
  },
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
  const clickables = observation.clickables.filter((entry) => entry.visible);
  const openComboboxOptionSets = largeComboboxOptionSets(controls);
  const actionPlaces = placesOfRepeatedLabels(actions);
  const clickablePlaces = placesOfRepeatedLabels(clickables);

  const pageText = stripOpenComboboxOptionDumps(
    collapseBlankRuns(
      [observation.navigationNote, observation.bodyTextExcerpt].join("\n"),
    ),
    openComboboxOptionSets,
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
      "Embedded frames:",
      observation.embeddedFrames && observation.embeddedFrames.length > 0
        ? `Embedded frames:\n${observation.embeddedFrames
            .map((frame) => {
              const origin =
                frame.origin && frame.origin !== "null"
                  ? frame.origin
                  : "opaque-origin";
              const namePart = frame.name ? ` "${frame.name}"` : "";
              const readability = !frame.readable
                ? "unreadable from DOM"
                : `${frame.controlCount} readable ${frame.controlCount === 1 ? "control" : "controls"}, ${frame.actionCount} readable ${frame.actionCount === 1 ? "action" : "actions"}`;
              return `- ${origin}${namePart} (${frame.crossOrigin ? "cross-origin, " : ""}${frame.width}x${frame.height}, ${readability})`;
            })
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
  const empty = controls.filter(
    (control) =>
      !control.answered &&
      !control.disabled &&
      control.valueReadability !== "opaque" &&
      control.valueReadability !== "unreadable",
  );
  // Shown the way describeControl shows it: a file input counts as visible.
  const shown = empty.filter(
    (control) => control.visible || control.kind === "file",
  );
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
    fields: describeFields(
      controls,
      options?.controlProvenance,
      options?.writeChanges,
    ),
    fieldRefs: controls.map((control) => control.ref),
    emptyFields: empty.length,
    emptyCounts: {
      requiredVisible: shown.filter((control) => control.required).length,
      optionalVisible: shown.filter((control) => !control.required).length,
      hidden: empty.length - shown.length,
    },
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
  const beforeUpdates = changedSections(
    view.beforeFields,
    previous.beforeFields,
  );
  const afterUpdates = changedSections(view.afterFields, previous.afterFields);
  const visibilityUpdates = describeVisibility(view, previous, reusedHandles);
  return [
    `Page update: ${view.fieldRefs.length} field handles; still empty: ${view.emptyCounts.requiredVisible} required visible, ${view.emptyCounts.optionalVisible} optional visible, ${view.emptyCounts.hidden} hidden or off-screen. Unchanged fields and page text remain as last shown.`,
    `Use updated sections and field descriptions in place of the earlier ones.${visibilityUpdates.length ? " Visibility updates replace only the listed columns for each handle." : ""}`,
    ...beforeUpdates,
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
    ...visibilityUpdates,
    ...afterUpdates,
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
      selectedItems: undefined,
      valueReadability: undefined,
      invalid: false,
      validationMessage: "",
    })),
    // Where a button sits can name text the page changes as it is typed in.
    actions: observation.actions.map(withoutPlacement),
    links: observation.links,
    clickables: observation.clickables.map(withoutPlacement),
  });
}
