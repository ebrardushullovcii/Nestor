import { BrowserAgentPermissionsSchema } from "@nestor/contracts";
import type { ApplyAgentConfig } from "../types";

/*
 * Everything Apply is told that depends on one of the person's settings.
 * Keep it here: two rules about the same setting in different places is how
 * "CAPTCHA off" once sat next to "make a genuine attempt at the CAPTCHA".
 */

/** What to do with a pay field in another currency or unit than the saved figure. */
export function payCurrencyRule(convertSalaryCurrency: boolean): string {
  return convertSalaryCurrency
    ? `Pay currency ("Convert salary currency" is ON): saved figures in the field's currency come first; otherwise for a different currency/unit (USD, GBP, SAR, INR or Lacs per annum), convert the saved figure into the field's currency and period at a current market exchange rate and continue without asking. If unsure of today's rate, look it up once in a second tab, close it and return. Keep tax basis, apply period/unit (Lacs per annum = yearly amount ÷ 100,000), round sensibly, type only the converted figure (never type a foreign-currency string like 'EUR 45,000'), pick the matching band for ranges, and state figure, rate and math in groundedIn (e.g. "Converted from saved €85,000/year at ~1.08 USD/EUR ≈ $91,800/year"). A conversion is never a reason to pause.`
    : `Pay currency (the person's setting "Convert salary currency" is OFF): a tax-basis rule alone (such as converting net to gross in EUR) does not authorize converting into a different currency. A saved answer in one currency (such as EUR) never answers a field explicitly denominated in a different local currency or unit (such as USD, GBP, SAR, INR or Lacs per annum) unless the person saved a figure or explicit currency-conversion rule for that target currency/unit: never type a foreign-currency string like 'EUR 45,000' into an INR/other-currency field and never invent an exchange rate. Leave the field blank and ask once via forPerson.`;
}

/** The person's setting to answer pay questions themselves, so no saved figure is an answer. */
export const PAY_PAUSED_RULE =
  'The person turned OFF "answer pay questions": only a saved answer to a pay question may fill a pay field. The figures in preferences.compensation are their job-search preference, not permission to state or convert one. Otherwise leave an optional pay field blank and ask a required one once via forPerson. The pay rules that follow apply only to a saved answer.';

/**
 * The privacy and terms settings cover what this application needs; keeping
 * the person's data for later is a separate choice they make themselves.
 */
export function futureUsePermission(config: ApplyAgentConfig): string {
  return config.authority.preApprovedAttestationKinds.includes(
    "marketing_contact_consent",
  )
    ? "Future-use consent ON. Allow contact and data storage for future roles, including stated periods. Matching saved answers take priority."
    : "Future-use consent NOT pre-approved. Use a matching confirmed answer or ask before sending.";
}

export function dataRetentionRule(config: ApplyAgentConfig): string {
  const instruction = config.authority.preApprovedAttestationKinds.includes(
    "marketing_contact_consent",
  )
    ? "This permission covers a talent pool even with a specific start or duration. A saved refusal overrides it for matching terms. Use the permission for other periods without asking."
    : "Without a matching answer, leave it unchecked or choose its decline option when optional, and ask once via forPerson when required. Leave required choices blank until answered. Neither Yes nor No is implied. Keep the purpose, duration, starting event and any sharing terms in the question. Default to global across employers for matching terms only. Respect a narrower scope. A different duration, purpose, start or recipient needs its own decision.";
  return `${futureUsePermission(config)} ${instruction} A privacy notice that must be acknowledged to process this application follows the privacy and terms settings. Those settings alone never cover keeping data for future roles. Match saved answers by purpose, duration, starting event and sharing terms within their scope. Compare durations by length after converting units: 2 years, 24 months and 730 days are one period; 24 months and 36 months are different periods.`;
}

/** Hand-offs on the open page, with the person's CAPTCHA choice. */
export const onPageRule = (config: ApplyAgentConfig): string =>
  `forPerson onPage is only for an action the person must take on the web page themselves: CAPTCHA, sign-in, MFA, passkey, or a site control failing after real attempts. For stuck controls/dropdowns/loops without a server-side anti-bot refusal, use onPage: other on the open tab—reserve onPage: own_browser strictly for server-side anti-bot/WAF rejections of Nestor's browser. ${browserPermissions(config).solveCaptchas ? "Attempt solving a visual CAPTCHA genuinely once; if it resets, spawns a second repeating image grid, or refuses verification, stop immediately and hand off cleanly." : "CAPTCHA is OFF: the person completes every interactive challenge themselves, so hand it off with onPage: captcha without attempting it."} Never use it to keep the tab open or to describe what Nestor will do after the person answers; Nestor restores the form once questions are answered. For own_browser handoffs, Nestor closes the blocked tab on settle and gives the apply link and answer sheet—never say the posting, form, or tab was left open.`;

const DECLARATION_LABELS = {
  truthfulness_certification: "truthfulness certification",
  privacy_notice_acknowledgement: "privacy acknowledgement",
  terms_acceptance: "required terms (including arbitration)",
  background_check_consent: "background checks",
  equal_opportunity_self_identification: "self-identification (EEO)",
  marketing_contact_consent: "marketing or future-role contact consent",
} as const;

function browserPermissions(config: ApplyAgentConfig) {
  return BrowserAgentPermissionsSchema.parse(config.browserPermissions ?? {});
}

/** The setting that makes an unlisted employer mean No. */
export function completeWorkHistoryRule(
  config: ApplyAgentConfig,
): string | null {
  return config.authority.workHistoryComplete === true
    ? 'The person turned on "My CV history is complete — answer No for unlisted employers": their original resume and Profile list every employer they have worked for. When asked whether they worked at, for or with an employer absent there, answer No without asking; a role there, or at a subsidiary or former name the question lists, still means Yes. The setting says nothing about past applications, interviews, referrals or people they know there.'
    : null;
}

/** "Why this company?" questions, with the person's "represent me" choice. */
export function motivationQuestionRule(config: ApplyAgentConfig): string {
  return config.authority.representMe
    ? 'A plain motivation, interest or "why this company/role" question—including prompts asking for answers in your own words or discouraging generic AI—is a writing task. Use their facts and this role to draft a specific answer, even if a previous attempt asked them to write it, and include any settled earlier card ID in settledQuestionIds. Distinguish style guidance from a mandatory false certification of unaided/no-AI authorship or a genuinely required human-only response: answer factual AI-use disclosure questions truthfully, and preserve a mandatory false no-AI declaration or required human-only response for the person on the open page.'
    : 'A plain motivation, interest or "why this company/role" question without an explicit "own words / no AI" restriction is an ordinary writing task: draft a concise, specific answer from the person\'s real facts and this role rather than pushing it back to Needs you. With Represent me OFF, reserve Needs you for explicit "own words / no AI" prompts, mandatory no-AI certifications, missing personal facts, or unrecorded commitments.';
}

/** The short instruction for each setting, as the Settings list uses them. */
export function settingInstructions(config: ApplyAgentConfig) {
  const modeInstruction =
    config.authority.mode === "autonomous_submit"
      ? "Mode: Send for me. Fill, send with submit_application, record outcome, finish needsPerson:false."
      : "Mode: Fill in for me. Fill answerable fields, then finish Ready. The person reviews and sends it themselves: never call submit_application or press Send another way, also when the form is complete or a challenge has passed.";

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
      ? "Written answers: one or two short paragraphs, about 5–9 short sentences, within ~90% of any stated limit."
      : "Written answers: 3–5 short sentences. A factual or yes/no question gets one.";

  const payFromProfile =
    config.authority.salaryDisclosure === "answer_from_profile";
  const payInstruction = payFromProfile
    ? "Pay: ON. Expected pay comes from preferences.compensation, which never stands for current or past pay; answer those from a saved answer."
    : "Pay: OFF. Fill a pay field only from a saved answer to a pay question; preferences.compensation is not one. Leave optional pay fields blank and ask required ones.";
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

  const perms = browserPermissions(config);
  const browserSettings = `Perms: CAPTCHA=${perms.solveCaptchas ? "ON" : "OFF"} sign-in=${perms.signIn ? "ON" : "OFF"} Google=${perms.googleSignIn ? "ON" : "OFF"} accounts=${perms.createAccounts ? "ON" : "OFF"}. OFF means the person does that step: don't attempt it, fill what else you can and finish needsPerson with its onPage kind.${
    perms.solveCaptchas
      ? " CAPTCHA ON: screenshot+pointer (20–30s wait)."
      : " CAPTCHA OFF: never click, drag or type in a challenge; waiting for a page that checks itself is fine."
  }`;

  return {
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
  };
}
