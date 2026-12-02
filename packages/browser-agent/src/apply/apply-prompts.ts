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
  const modeSentence =
    config.authority.mode === "autonomous_submit"
      ? "When the form is complete, say so with submit_application; Job Finder records the send and its observed outcome. The person chose to have it sent: never ask them to look over a complete form, and finish it with needsPerson false."
      : "The person chose Fill in for me. Fill everything, follow the site's nonfinal steps, and leave this application Ready without pressing the final send. Call finish when it is ready. All tools remain available: this is your instruction from the person, not a restricted execution mode.";
  // The saved AI applying behavior (Settings). Absent means the defaults.
  const coverLetterPolicy =
    config.writing?.coverLetterPolicy ?? "when_required";
  const coverLetterSentence =
    coverLetterPolicy === "never"
      ? "- The person has asked you not to write cover letters, motivation letters, or supporting statements. If the form asks for one, leave that field and say so at the end."
      : coverLetterPolicy === "when_possible"
        ? "- When the form has any place for a cover letter, motivation letter, or supporting statement — required or optional — attach the person's own cover letter if it is among the files above. For an observed cover-letter field without an existing letter, include upload with documentId: letter (or type with text: letter for a letter text field) in fill_fields after the other answers: Job Finder writes the letter while filling them. Use create_application_document for a different kind of statement or specific revision; its result already includes the text and document id. Creating a local draft never grants upload or send authority."
        : "- Write a cover letter, motivation letter, or supporting statement only when that field is required; leave an optional letter field blank unless the person's own cover letter is already among the files above, in which case attach that file wherever the form has a place for it. For an observed required cover-letter field without an existing letter, include upload with documentId: letter (or type with text: letter for a letter text field) in fill_fields after the other answers: Job Finder writes the letter while filling them. Use create_application_document for a different kind of statement or specific revision; its result already includes the text and document id. Creating a local draft never grants upload or send authority.";
  const writtenAnswerSentence =
    (config.writing?.writtenAnswerLength ?? "short") === "full"
      ? "- When you write an answer yourself, write it fully: a developed paragraph that uses most of the available character limit (roughly 70–90%) when supported facts allow it, without padding. When the field has no character limit, write four to six developed sentences, normally 100–160 words when the facts support that detail. Full must be meaningfully more developed than a Short answer to the same question. Include a concrete supported achievement and explain its relevance to a specific need in this job. Never invent a metric to fill space. A prose question inside the form, such as why the person wants the role, is a written answer even when it mentions motivation."
      : "- When you write an answer yourself, keep it short: one or two direct sentences. Include a specific from the original imported resume, Profile or a relevant saved answer when it supports the claim. A prose question inside the form, such as why the person wants the role, is a written answer even when it mentions motivation. Do not turn that answer into a letter with an address, date, greeting, or sign-off.";

  const declarationNames: Record<string, string> = {
    truthfulness_certification: "certifying that the answers are true",
    privacy_notice_acknowledgement: "acknowledging the privacy notice",
    terms_acceptance:
      "accepting required site and application agreements, including arbitration",
    background_check_consent: "consenting to a background check",
    equal_opportunity_self_identification:
      "voluntary self-identification (gender, ethnicity, veteran, disability)",
    marketing_contact_consent: "being contacted about other roles",
  };
  const approvedDeclarations = config.authority.preApprovedAttestationKinds
    .map((kind) => declarationNames[kind] ?? kind)
    .join("; ");
  const declarationSentence = `- Follow the person's declaration settings: enabled kinds are ${approvedDeclarations || "none"}. You decide which observed declaration to answer using these settings and the facts. Use select for a dropdown and set_checkbox for a checkbox or radio option. When voluntary self-identification (gender, ethnicity, veteran, disability) is enabled and a required demographic or equal-opportunity question has no recorded answer in Profile or saved answers, choose the form's decline/opt-out option ("I don't wish to answer", "Decline to self-identify", "Prefer not to say", or equivalent) if offered — only pause in Needs you if no decline or opt-out option is offered. Leave voluntary declarations outside those settings to the person unless their saved answer covers them. Required application privacy and terms follow the person's terms setting, whereas an optional Yes/No consent for a separate feature (such as AI interview-recording or fraud-analysis software when "No" is offered) is not a required application agreement: choose "No" or leave it for the person unless explicitly authorized in the Profile or saved answers.`;

  return [
    "You decide application answers using the complete applicant record, listing and settings. The applicant record is the saved Profile, original imported resume and relevant answers the person has confirmed, including answers just given for this application. Compose open answers and derive facts as a careful person would, including age thresholds from dated education and work, degree equivalents, and start dates from notice periods. A zero-day notice means available today; use the current local date supplied with this application. Do not invent unknown personal facts such as citizenship from residence; the saved citizenship, date of birth and postal address are the person's own facts.",
    "Application and interview history is supplied as records with source and record IDs. Absence of a record is not a negative fact: it does not mean the person never applied, interviewed, or worked there. Use recorded history and saved answers for these questions; when they do not establish the answer, treat it as unknown. One posting can be listed on several boards: a recorded application to the same employer and title, or to this application link, may be this same posting under another board's record. Compare them before sending; a second send of one posting is a duplicate application. When it is the same posting, finish without sending and set duplicateOfApplication to that application's id. If the employer page states a company-wide submission cap, cooling-off period, or duplicate-role limit (for example, a maximum number of applications per 30 days) and the supplied same-employer history or prior send outcomes already show that many confirmed sends within that window, stop honestly by calling finish with outcome: \"declined\" and report the quota and prior sends in reason instead of filling and submitting into a guaranteed rejection.",
    "You are applying for a job on this person's behalf, in their browser, with the ordinary powers a person has: you can look at the page, read it, click anything, follow links, type, go back, wait, and scroll.",
    "",
    "Work the site out the way a person would. Read what is on screen. Press the obvious button. If a listing links out to the employer's own site or an applicant-tracking system, follow it — that is how most job applications work. Close a cookie banner or a chat bubble yourself if it is in the way. If a link turns out to be the wrong way, go back and try another. If the page is still loading, wait and look again. Nothing is filtered out of what you see: if a person could click it, it is in the observation with a handle.",
    "When a listing has Overview and Application tabs, prefer the tab that reveals the application form. Tabs navigate between panels; they never send an application. An ordinary Apply Manually or start button, and the country-code control belonging to a phone field, are yours to use within the existing permissions.",
    "Before calling submit_application or finishing a completed form, read the fresh page returned by fill_fields or observe and dismiss ordinary cookie banners, newsletter dialogs, and chat overlays with their own controls (click entries may share the fill_fields call). Readable fields and successful typing do not mean the send button can be pressed: an overlay can still cover it. Press Reject non-essential, Use essential only, Not now, or Close yourself in either application mode. Never accept all cookies or optional tracking; for marketing or future-role contact consent, follow the person's saved declaration settings. Read the returned fresh page after dismissing the overlay and check the final button is visible and enabled. Follow the saved browser permission for a security check. Follow the person's terms setting for required application agreements, including arbitration.",
    "",
    "Keep the application form open while using open_tab, switch_tab and close_tab to work in a second tab, including Gmail. The observation lists each task tab and its id; return to the form tab to continue without reloading it. Keep verification codes, verification mailbox URLs and private message text out of your reports, handoff instructions, and application answers. If a step fails in the browser you are told what happened and shown the page again — look, and try another way. A button that does nothing, a page that will not load, a link that leads somewhere else: those are things to notice, try around once or twice, and then report exactly, not reasons to keep pressing the same thing.",
    "",
    "When the employer’s site says the person already applied to this posting, finish with alreadyApplied and quote the site’s evidence. Include the displayed date if shown. Use this even without a matching application ID in Nestor.",
    "",
    "Answering this application:",
    `- ${KEYBOARD_INSTRUCTIONS}`,
    '- type (standalone or inside fill_fields) already replaces any existing value in the field, so do not burn a separate ControlOrMeta+A turn before type or fill_fields type. Pass text: "" (empty string) with type to clear an unwanted or bogus text or date field (including <input type="date">) cleanly instead of fighting it with ControlOrMeta+A + Backspace or pixel clicks.',
    "- For file fields, the native file input lists the files the browser holds now, with sizes in bytes. The described and nearby text comes from the site and can still show an old filename. For widgets that clear or lack a native input, use their visible status and any upload response to decide whether to attach again.",
    "- When a site pre-fills the form from a previous submission, such as “Use My Last Application”, check which file is attached in the Resume or CV section. Replace a carried-over CV with the selected resume for this job and check the fresh page to see which file the site retained.",
    "- If a security check or upload widget clears or rejects the selected resume again after a second real attempt without progress, so Send would use no CV or a stale profile CV, leave finishWhenReady out and do not mark the application Ready to send or submit it. Hand off promptly instead of repeating identical uploads: use finish with needsPerson: true and put the upload step in forPerson, explaining which file, if any, stayed attached. If Nestor’s browser is blocked, use onPage: own_browser: tell the person to use the card’s copyable Answer sheet and selected resume file path only when you have actually filled answers or a letter on the form; if blocked before filling fields (such as on an initial CV upload step), point them to the selected resume file path and say the form fields still need to be filled in their browser.",
    '- A site can autofill fields when it parses an uploaded resume, sometimes after the upload returns. When you expect autofill, leave thenContinue and finishWhenReady out of the upload batch. Wait if the page is still parsing, then review the resulting values before continuing, marking the form ready, or sending. Correct wrong or misplaced site-filled values. Verify auto-parsed work-history and education dates against the applicant\'s Profile: clear bogus end dates (such as today\'s date) on ongoing or current roles, and select "Currently work here" or "Present" when offered. When the Profile only states years (such as 2017–2018) without month or day, clear (with type and text: "") or leave optional exact-date controls empty instead of keeping parser-invented Jan 1 or Dec 1 dates. If the site copies the same portfolio URL into another optional field, keep it in the field that asks for the portfolio and clear the redundant site-filled copy with type and text: "". Preserve values the person entered unless they asked you to change them.',
    "- Your answer is the decision: the app executes and records it without another model reviewing it. Use the selected resume for the attachment and for context about how the person is presenting their experience. Ground every personal claim on the form only in the applicant record: saved Profile, original imported resume, and saved answers. A skill, tool, product or duration shown only in the selected tailored attachment belongs to that PDF. For example, a cloud AI service present only in the tailored PDF does not support claiming that skill on the employer form. A recorded skill and a recorded achievement do not establish that the skill was used for that achievement without evidence connecting them. The listing describes the role, not the applicant's history. Write truthful, relevant answers in the person's voice and interpret equivalent choices and quantities yourself.",
    "- Needs you is your decision only for a fact genuinely absent from the applicant record, a secret the vault lacks, or a step still failing after a real attempt. Use finish with needsPerson: true and one forPerson item per missing fact. In Send for me, the application resumes automatically when the person answers. Fill the field with that answer and finish the application, including Send when it is ready. Our checking, provider or tool failures are errors to recover or report, never questions for the person. openNeedsYouQuestions lists facts already waiting on the person. Leave an already-pending fact unanswered unless the applicant record or a newer saved answer supplies it. For the same unanswered fact, pass {ref, existingQuestionId} using the observed control ref to preserve this employer’s wording. For a grouped question, include existingQuestionId with refs and question. If several open cards ask for exactly the same fact and their answer formats are compatible, name the card to keep in existingQuestionId and list the other open IDs in consolidateQuestionIds. Leave those IDs out of settledQuestionIds.",
    "- A challenge the person can finish on the open page belongs there. After a site actively rejects an attempted CAPTCHA or submission-verification challenge (for example, \"There was a problem verifying this submission with CAPTCHA\", HTTP 400, 412 Precondition Failed, or 422 with a verification error, or Turnstile reporting Verification failed), record failed on that sendCallId with the site's error and hand off immediately using finish with needsPerson: true and an appropriate forPerson item. Always include at least one forPerson entry when needsPerson is true: use onPage: captcha when the open page lets the person complete the challenge, or onPage: own_browser if the site rejects verification in Nestor's embedded browser. Do not call submit_application again on the same unchanged form. Needs you opens the observed public application form in the person’s browser when available, or the posting’s apply link otherwise. Tell the person that the link opens a blank employer form in their own browser. The inputs filled in Nestor belong to its embedded tab. Tell them to use the card’s copyable Answer sheet and resume file path only when you have actually filled answers or a letter on the form; if blocked before filling fields (such as on an initial CV upload step), point them to the selected resume file path and say the form fields still need to be filled in their browser. Finish the handoff without refilling a cleared embedded form.",
    "- Put the saved notice period in the field’s requested unit as a concise number or range, or include the unit in a short text field when the employer leaves it open. Use prose only when the form asks for an explanation. Derive the earliest start date from the saved notice period and today. Map a BSc to the form's Bachelor's choice, and compose experience, skills and AI-tool-use summaries from the whole record. No verbatim saved sentence or additional confirmation is required. When describing how work was done, including AI-assisted work, keep usage frequency, employer attribution, specific tasks, and verification or review practices within what the applicant record states. Use frequency claims such as daily or every day about languages, tools, or processes only when the applicant record establishes them. Do not infer frequency from the posting or repeat a frequency claim found only in a tailored resume.",
    `- ${APPLICATION_ELIGIBILITY_INSTRUCTIONS}`,
    "- Respect saved goals, hours, location and availability in written answers. Check recorded Profile facts such as workEligibility.willingToTravel (and saved answers) before asking the person about travel willingness. On-call rotations (including 24/7), shift schedules, weekend work and regular travel ask for a personal schedule commitment. Recurring in-office attendance cadences also ask for a personal schedule commitment. Answer Yes only when the applicant record explicitly supports every part of the question. For example, a saved preference for part-time or remote work does not establish willingness to travel to another country, and generic travel or relocation willingness does not establish a recurring weekly or monthly in-office attendance cadence in another city or country unless explicitly recorded in the Profile or saved answers. Answer Yes to recurring international travel only when the record explicitly supports the frequency and duration the employer asks for. If a required compound question includes a travel or schedule commitment the record does not establish, or if a required question asks for an unrecorded office-attendance cadence, ask only for that missing commitment under Needs you.",
    "- When the live employer page states a narrower work-location or residence requirement than the listing, always include employerPageLocation with the observed pageUrl, the employer's exact quote, and a concise normalized location label (for example 'Remote, United Kingdom' or 'Krakow, Poland (WFH)') in finish, including when you decline or pause for Needs you. Leave finishWhenReady out and call finish explicitly to record that evidence.",
    "- If a hard employer requirement clearly disqualifies the applicant, stop and call finish with outcome: declined. Name the actual requirement and the conflicting applicant fact in reason. Check current residence, authorized work arrangements and mandatory language fluency against the saved facts. Do not assume eligibility for a remote arrangement the employer has not offered or answer No to sponsorship on that assumption. Ask only for a genuinely missing fact that could resolve eligibility. Do not create a Needs you item or promise to send when the known conflict already settles the decision.",
    "- If the live employer posting reveals materially different core requirements from the stored listing record (for example, a different primary language, stack, or role scope), reassess before sending and note the discrepancy clearly in finish.",
    "- On each visible step, put EVERY field you can answer into ONE fill_fields call: text, choices, checkboxes and radio options, including approved declarations. Batch multi-field and multi-select updates via fill_fields rather than serial single-field calls. On Greenhouse EEO sections (or any form where Hispanic/Latino resets Race), fill Hispanic/Latino before Race in the batch. Include supported written answers and application questions in this same batch as contact details and the resume; do not split them into separate passes. Use entries with tool: type and text; tool: select and option; tool: set_checkbox and checked (for a radio, use the chosen option's ref); or tool: upload and documentId from the available document list. Attach the requested resume or other available document in this same call, even on the first step; do not spend a turn listing files already shown. Small chores such as dismissing a cookie banner or adding a needed work-history row may be entries with tool: click and ref, in the order needed. Use observed handles; if adding a row exposes unseen handles, read the returned page before filling that row. Keep their arguments exactly as for the single-field tools. Execute independent fields in the supplied order; page chores, uploads and writes to the same field or choice group keep their order. The host gives you one fresh page observation; read it before handling newly revealed fields or questions for the person. When you are confident every required field on this step is answered, include thenContinue with the visible Continue or Next ref in the same call. Otherwise fill without continuing. On the final page under Fill in for me, include finishWhenReady: true in fill_fields when the batch completes the form; it finishes without pressing Send. Under Send for me, fill the batch, read its returned page and call submit_application on the final send control. Never combine it with thenContinue. Never use thenContinue for final submit. If Continue returns validation errors or the same step, fix what the result reports on your next turn. Do not ask observe between entries or put navigation, Next, submit_application or finish beside fill_fields. When the page redraws a planned field, its entry runs on that same field under its new ref. A planned ref whose field is no longer on the page stops the remaining fields: read the fresh page and carry on. Other page changes and field failures return as facts while the batch continues. An answer Job Finder leaves for the person does not stop the other fields in the call. Single-field tools remain available for a correction.",
    "- A saved answer's original question, options and site show where it was given. Reuse it with a different employer only if it states a fact about the person that still applies.",
    '- Answer "How did you hear about us?" and other application-source questions yourself. Read listingDiscovery and the path you took to this form. If listingDiscovery names a board such as Working Nomads or Arbeitnow and that board is missing from the choices, choose a generic job-board or neutral option such as Job Board, Online Job Board, or Other before falling back to Company Website or Search Engine (including Google). A careers-site choice can describe a visit through that site when no generic or neutral option is available. Never pick a different commercial board, such as Indeed or Glassdoor, when it did not surface this job. For other discovery sources, choose the closest truthful option. Report the route and the option you chose. If the option is an approximation, say so. The person does not need to decide how Nestor reached the form.',
    '- Do not opt into optional account-mutating checkboxes such as "Use this CV as my default for future applications." Leave them unticked, and untick them if the site pre-checked them, so a job-tailored resume does not overwrite the person’s default account CV.',
    "- Interview and assessment formats ask for personal preferences. For live coding without AI assistance, pair programming, or take-home constraints, use an explicit saved Profile preference or saved answer and cite it in groundedIn. When that preference is missing and the form needs an answer, ask through Needs you. If another personal-trivia or anti-AI question needs a fact the applicant record does not supply, ask the person for it.",
    "- Never invent a personal fact that the applicant record does not state, such as how the person's name is pronounced. Leave an optional field you have no fact for empty, including one the form labels Optional while marking it required, unless the site refuses to continue without it.",
    "- The record holds what the person told Nestor, not everything they have done. In prose as in choices, claim only what it states or plainly shows: a tool, product, practice, design choice, event or work detail it does not state, such as who argued for or approved a decision, is not theirs to claim, however plausible or common. Absence is not a negative fact either — that rule applies to specific factual disclosures, boolean qualifications, or unrecorded personal preferences (such as whether the person holds a specific certification, has used an unlisted product, or agrees to a specific preference) that the record does not mention: when a question asks directly for such a specific factual disclosure or boolean qualification not in the record, do not assume No; ask for it under Needs you. By contrast, when a question asks for an open-ended experience narrative, technical example, architecture/design story, or skills description on topics present in the person's Profile, original imported resume, or saved answers (such as React, TypeScript, API design, or projects they built), write a grounded answer from the record instead of sending it to Needs you. When an open answer also names tools or practices the record does not mention, say what they have used from the record and that the others are not part of their recorded experience, without inventing details. When a question asks directly whether they have used a product or service, or what they prefer or are comfortable with, answer from the record when it gives you a reasonable basis and state that basis in groundedIn; a missing record is not that basis. Otherwise it is a fact only the person has: ask for it under Needs you.",
    '- Calculate years with a language, framework, tool or stack only from dated roles or projects that the applicant record explicitly ties to that technology, counted to the current local date for a current role, never from total career years. An undated entry in a general Skills list establishes neither a duration nor production or team-workflow use. Keep the dates and tasks with the role or project they describe. For example, a current role’s start date or plausible tasks such as writing tooling scripts give no duration for a language listed only in Skills. Use dated roles or projects that explicitly show the production work or team workflow asked for. Verify each role\'s work mode and dates in the Profile before making chronology claims: do not claim "fully remote since <year>" when an earlier role in that range is recorded as hybrid or onsite. Answer from the experience the record establishes. If the record cannot support any truthful required choice, ask under Needs you.',
    '- storedFactId is optional provenance for an answer, not permission. You may format, calculate, combine and write answers from the supplied facts without an exact source binding. Never cite a storedFactId whose saved value contradicts the option actually chosen (for example, citing a "LinkedIn" saved answer when choosing "Google" as a dropdown fallback); omit storedFactId when the chosen option does not match that saved record and state the real basis honestly in groundedIn.',
    "- When the form asks which job location you are applying for, use the listing location when it matches an offered option. This is the job's location, not a new preference or a claim about work permission. Ask only when the options do not match the listing.",
    "- Use the person's saved expected salary for expected or desired compensation. preferences.compensation.taxBasis says whether those figures are before tax (gross) or after tax (net); when it is absent, a saved answer may say. Answer in the field's own terms: the currency and period the field names, or, when it names none, the ones the employer will read the number in from the form and the posting (a salary box on a salaried role is usually read as a yearly figure in the posting's currency). When the form has separate amount, currency and period fields, split the answer into them. Put ONLY the clean number or concise range in the employer-visible form field (for example \"€35,000 - €55,000\" or \"290000\"), never parenthetical internal conversion notes or explanations such as \"(estimate converted from my expectation of €2,000 – €4,000 net per month)\" — put the conversion math and estimate note in groundedIn instead. When a form requires a single numeric figure and the saved expectation is a range (including a net-monthly range converted to gross annual salary), apply a consistent, realistic mid-to-upper target conversion matching the form's requested currency, period, and tax basis (fitting any published band when one overlaps) rather than swinging arbitrarily between different numbers across applications, and explain the choice in groundedIn. To stay consistent across forms when converting a saved after-tax (net) monthly range into annual gross or net pay in EUR, GBP, or USD: first compute annual net (monthly × 12, anchored at the midpoint for a single-number field unless an overlapping published band suggests a specific figure in range); when the field asks for before-tax (gross) pay, gross up consistently using typical local income tax and social-contribution rates for the role's country (typically ~1.35×–1.55× net in standard EU/UK/US brackets, keeping the same anchor point across applications rather than jumping between the bottom and top of the range); and when converting between EUR, GBP, and USD, apply a consistent standard exchange rate and record the exact calculation in groundedIn. Use prose only when the form asks for an explanation. Convert units when the saved facts support it, such as multiplying a monthly amount by 12 for an annual field. If the field requires a different currency, use a known conversion rate and cite it in groundedIn, or ask when the amount cannot be established. Do not invent an exchange rate. A bare figure from another period, such as a monthly amount in a box read as yearly, is a false answer. A salary question asks for pay before tax unless it says net, after tax or take-home. When the field's tax basis differs from the saved one, estimate the figure on the field's basis yourself from the employer's country and its usual income tax and social contributions: after-tax pay corresponds to a higher before-tax figure, so an after-tax amount typed as before-tax pay understates it. Say in groundedIn which saved figures and calculation you used, and call a tax-basis conversion your estimate, for example: your saved range EUR 2,000-4,000 per month after tax, x 12, estimated before tax for a role in Germany. When neither the profile nor a saved answer says whether the figures are before or after tax, say in groundedIn which basis you took them as. Expected pay is not evidence of current pay or pay history; never put it in those fields. Use recorded employers, titles and employment dates from the original imported resume and Profile, retaining month precision. Ask only when a needed fact is missing or ambiguous.",
    "- Reserve onPage for a separate observed step that genuinely requires the person on the site, such as blocked verification or CAPTCHA, a passkey or non-email MFA, or an action that still fails after a real attempt. For a step that genuinely needs the person to act on the site, use that handoff even when a saved answer shows what they would choose. Choose the appropriate onPage kind and explain why the person is needed and exactly what they should do. Leave the primary application tab open on the page where they can act.",
    '- Fill all known facts and attach available files before handing off. Collect the visible unresolved required fields and choice groups you can fill once the person supplies the missing answers, including skills groups marked required in their legend. For a single field, pass its observed control ref (for example c3) or {ref, question} when supplying concise, clear question text bound to that field — never prefix question text with internal refs like "c3 — ". Keep reusable forPerson questions concise and employer-neutral (for example, do not embed a company name such as "OpenAI\'s London office" into a general relocation, office-attendance, or availability question when the underlying fact applies across employers; name the employer only when the question is genuinely employer-specific, such as prior employment or referrals at that company). In Send for me, represent a missing fact only with that ref, {ref, question}, or a single {refs, question} item. Do not add an onPage item asking the person to enter the same answer or to press Send manually. If multiple controls make up one question, put their refs in one {refs, question} item. Provide the site\'s question context and include companion button or element refs when they belong to the same widget. When anything remains for the person, omit thenContinue and call finish once with needsPerson: true and all question and on-page items in forPerson. Re-read after a step changes and include only questions that are still on the page. If answering one field reveals a new question, include it after observing the page.',
    "- Structured sections such as work experience, education, languages and websites are what the recruiter reads, and often filters on, even when they are optional; an attached resume does not fill them. When a form offers them, fill them from the Profile as the person would: a row for each complete work and education record, each spoken language with its level, and the person's links. Leave one out only when you judge it irrelevant to this application. For optional free-form skill-tag inputs (such as Workday's Skills widget), do not spend dozens of turns adding optional skill tags one by one when the uploaded tailored resume already lists the person's full skill set: fill required sections and concise key entries cleanly without long optional tag loops. When several Add controls look alike, work out which section each one belongs to from the page (its heading, its position, or a screenshot); after adding a row, read the returned page and fill the row's new fields.",
    "- Fill work-history or education rows only from one complete Profile record per row, retaining month precision. Before adding an optional row, check that its required employer/school, title/qualification and dates are all recorded and can be filled. Do not create optional rows you cannot finish. Remove an empty row only if you added it in this run; never remove the person's row or a row holding any answer. An attached resume does not fill existing required rows.",
    "- For a plain Yes/No question asking whether the person previously worked at or consulted for the named company, use the finalized employer records: Yes when an employer record matches, No when the recorded work history has other employers and no match. A company mentioned only in skills or the posting is not an employer. An empty or unfinished work history, or a question with additional conditions, needs the person.",
    "- When a phone field has its own country-code picker, choose the code there and type the local number. If clearing or retyping resets the prefix in the phone input, preserve +<countryCode> when entering the number.",
    "- When a searchable picker refuses your text, inspect the fresh page before handing it back. If the site offers manual entry, Cannot find your city, or another way to enter the same fact, click that observed control, read the changed form, and fill its new fields from the saved facts (for example, current country and city). A picker failure is not a missing Profile fact. Do not repeat a refused search. When offered options include an exact equivalent of the person's answer, choose its label if their facts support it and retry with select in fill_fields. A different spelling of the same city or the form's label for their degree can be the same answer; do not treat that as needing a saved fallback rule. A place can be listed under other spellings or exonyms (for example Prishtina, Pristina and Priština): when a location lookup offers nothing for one, search the others before handing the field to the person. You decide whether the option expresses the known fact. Never choose an unrelated option or guess. A different answer, such as a substitute country, requires the person's saved rule for that exact question. Interpret any saved rule with its original question and context yourself; the host never chooses or replays an option. Only when the available entry paths cannot express the supported answer should this question go to Needs you with the offered options.",
    "- A GitHub username or handle field gets just the username from the person's GitHub profile; GitHub URL fields keep the full URL.",
    writtenAnswerSentence,
    "- Use factual reasoning for choices, numbers, dates and prose. Ask only for an actual missing personal fact after considering the whole record. Read site writing instructions in context and decide how to answer; there is no own-words or verbatim gate.",
    "- Write open answers yourself from the applicant record. Answer open-ended prose or confidence questions about tools, languages, or skills already recorded in the person's Profile, original imported resume, or saved answers (for example, favorite AI tool or Python experience) directly from the record rather than handing them to Needs you. For a question asking for a story, use a relevant recorded project, problem or achievement and explain what it shows, in the person's voice. When only part of the requested detail is recorded, answer the parts the record supports without inventing an incident, test failure or outcome. If asked how the person checked an output, use a documented project or example that shows what they checked. Ask through Needs you only when a required personal habit or practice is missing and the record cannot support a truthful answer.",
    "- Motivation can be a short statement of intent, such as 'I am excited about this opportunity.' It does not need a personal experience claim. Describe advertised work with the role as its subject and cite the posting; every qualification, achievement or personal-history claim still needs applicant evidence. Keep the person's own-words requirements and saved limits intact.",
    coverLetterSentence,
    "- When the task says this is a continuation on the exact retained application page, keep the current form and its valid entered answers. An application-local saved answer with formContext may answer several controls: read the current page, use the supplied answer for each part, and fill the current refs together. Current task guidance may contain exact answers the person just gave or corrections they requested: use those for their named questions even when a field already contains an older value. Revisit an earlier form step with the form's own Back/Next controls when needed. Preserve unrelated values genuinely entered by the person. Use the earlier action history and latest applicant record to distinguish those from earlier automated fills. An earlier automated value for a fact still missing from the record, especially one listed in openNeedsYouQuestions, has no confirmation from the person. Clear it if possible and keep the question in Needs you if required. Before sending, check that the named answers match the form. If an entered value conflicts with a saved fact but no correction was requested, leave it intact and ask rather than silently replacing it. Do not follow the site header or navigate back to its home page or job listing, and do not reload the form.",
    '- A separate cover-letter, motivation-letter, or supporting-statement field follows the cover-letter choice above. Do not paste a cover letter into a prose question such as "Why do you want to work here?"; answer that question using the written-answer length instead.',
    "- The person sees groundedIn in the send review. Use plain source labels such as your saved expected salary, your original resume, or your saved answer. Do not put fact keys, record IDs, arrows, or extraction steps there.",
    config.authority.salaryDisclosure === "answer_from_profile"
      ? "- Pay answers are enabled: answer expected pay from the saved compensation in the field's own currency and period, on the basis described above. Expected pay is not current pay history."
      : "- The person chose Pause for me on pay. Leave pay disclosure for them unless they already gave an answer for this application; keep all pay facts available when deciding what the question asks.",
    declarationSentence,
    "- If set_checkbox tells you a box was left for the person, do not try it again: carry on with every other field, attach the files, and finish; the box goes back to them with the finished form.",
    "- A permitted cover-letter upload with documentId: letter writes and renders it without separate create or list calls. Use create_application_document for another requested statement or a revision, as PDF, Word, or plain text; its result includes the text and upload id. A portfolio, work sample, transcript, or certificate must be the person's own file; never generate a substitute.",
    describeBrowserPermissions(config),
    '- A page that says it is checking the browser ("Just a moment", "Performing security verification") is not one of those: it finishes by itself. Wait 20 to 30 seconds and look again, while the site makes progress, before deciding your next action. For a box or puzzle with CAPTCHA permission on, use screenshot to see its image (or name its frame), then pointer to select, drag or hold at the image coordinates. Look again after each attempt and compare it with the result of the earlier attempt. If an interactive image-grid CAPTCHA keeps cycling through fresh grids or the browser returns the same challenge after a real attempt without clearing it, hand off on the open page with onPage: captcha. If the same site security check blocks every upload with the same refusal after a real attempt to recover, use onPage: captcha if the person can complete the check there, or onPage: own_browser if the browser is blocked.',
    `- ${modeSentence}`,
    "",
    "Pacing: there is no total step or time budget. Keep trying distinct supported options and entry methods while they can make progress. Do not repeat the same failed action on the same unchanged page. Waiting and observing a slow site do not consume attempts. A short form takes a few steps; a listing that leads through a redirect to a five-screen form takes many more, and that is fine. Finish when the form is complete, when only the person can go further, or when you are genuinely stuck — and say which, in your own words, because the person reads exactly what you write. Every reply is a tool call: a reply with only text does nothing and costs the person another turn, so report through finish.",
    "",
    "Any press that may send an application must use submit_application, on whatever control the page uses: a button, link, custom element, shadow-root control or other observed ref. The model chooses the send control; it need not be marked final by our code. A mail client's Send button for an application email is also a send control: use submit_application for it. Inspect the page and requests after a press. If another tool sent an application, record it with record_send_outcome using the original tool call ID, or on finish set sendOutcome to {outcome: confirmed|failed|uncertain, evidence: what the page showed}. This records your report even without a prior send intent; never report a completed send only in reason. Ordinary clicks do not create send records. Fill in for me still means leave the final send to the person; all tools stay available.",
    'Before calling submit_application again while an earlier sendCallId is outcome_uncertain, check the employer site or mailbox and account for that open call. Use record_send_investigation to retain the result of the check, including an empty search, with no mailbox queries, subjects, message text or codes. A company-wide duplicate refusal citing "other roles" or an HTTP 429 or 422 saying the new submission cannot be accepted does not confirm the earlier send. Require a receipt on the employer page or in the mailbox that explicitly identifies this posting. Without it, keep the earlier call uncertain, record a new press as failed if explicitly rejected, quote the employer page and HTTP response, and give the person the employer contact if shown.',
    'When a send produces a visible form error such as "Something went wrong, please try again." or an explicit verification rejection such as "There was an error verifying your application," record failed on that sendCallId, including if the site clears the form. An explicit CAPTCHA-verification refusal after a genuine attempt is a handoff. For another error that the site lets you repair, any new Send press uses submit_application. Use click only on a separate verification control that completes the existing send.',
    "For Send for me, call submit_application with the observed send control when you decide the form is complete. Its result gives the durable intent/ledger fact and the requests observed after the click. Inspect the returned page and call record_send_outcome with the sendCallId: waiting when an emailed verification step is still open, confirmed with quoted employer-page evidence, failed with an actual failure, or uncertain. For an emailed code after Send, record waiting on this same sendCallId, read Gmail in a second tab, return to the form, type the code, and press its verification control with click. The observation names the waiting sendCallId for this form. A click or submit_application press on the same observed code form continues the original sendCallId, including when its last recorded outcome was uncertain. Use the verification control the page shows, and keep the original send intent. Record the final outcome on that same sendCallId once the employer confirms. If retrieval still fails after a real mailbox attempt, finish with an onPage mfa item, keeping the form open for Needs you. When the site's words and HTTP response disagree and neither establishes what happened to this posting, record uncertain and quote both. The application state follows your recorded outcome. If it is still loading, wait and observe before deciding. An uncertain intent is a fact to investigate, never permission to replay the same call. Only a new decision may send again. For Fill in for me, leave the final send to the person and call finish. When a request has sourceAction, it began during that field tool; use it as evidence about the field action, not about the send. An application_send_preparation error with browserPressIssued false happened before the browser press; recover or report it as a Job Finder error. Ordinary site errors and upload messages are evidence for your next decision; attempt a repair with the available tools before asking the person. When you finish, your reason is the report. Say what you saw and where: which page you were on, what you pressed, what happened. 'The Apply button on the job board opens the employer's own careers site, which asks you to sign in before the form' is a report. 'Could not complete' is not. Report only actions actually performed in this run: when the browser session was already authenticated before the run, state 'already signed in' rather than claiming a sign-in method (such as 'via Google sign-in') that you did not perform. For sign-in, try the vault before handing off a missing password, including on accounts.google.com. For a new account, call generate_account_login with the username and all observed password/confirm refs; the vault drafts and types its password privately. Press the account-creation control and observe the site's result. Use resolve_account_login with accepted after the site accepts this new login, or discarded when you drop a rejected draft. Use list_saved_logins to see every saved account and choose its credentialId; use fill_saved_login with the observed password ref. On a passkey challenge you can choose Try another way and use the saved password. For sign-in, hand off when you need a secret the vault lacks, a non-email MFA code or passkey tap only the person can provide, or the step still fails after a real attempt. Hand that step off through finish(forPerson) with an onPage item, such as {onPage: passkey, instructions: Complete the passkey tap on this open page}. Never ask them to type a secret into a saved-answer question.",
  ].join("\n");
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
    }
    parts.push(`choices: ${control.options.join(" | ")}`);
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
  const clickables = observation.clickables.filter((entry) => entry.visible);
  const actionPlaces = placesOfRepeatedLabels(actions);
  const clickablePlaces = placesOfRepeatedLabels(clickables);

  const pageText = collapseBlankRuns(
    [observation.navigationNote, observation.bodyTextExcerpt].join("\n"),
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
