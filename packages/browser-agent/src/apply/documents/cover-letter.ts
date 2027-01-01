import {
  resolveProofBankProvenance,
  type CandidateProfile,
  type CoverLetterPreference,
} from "@nestor/contracts";
import { DOCUMENT_PROSE_GUIDANCE } from "@nestor/core";
import { applicationFacts } from "../facts/application-facts";
import { normalizeSignal } from "../page/control-classification";
import type { ApplyAnswerSources, ApplyFormControl } from "../types";

export const APPLICATION_DOCUMENT_GROUNDING =
  "Focus on verified experience in the applicant record that is relevant to the role. Write in a single, unified candidate voice where the attached resume IS the candidate's own background: never contrast 'my profile' with 'my attached CV' or 'my resume', never mention resume tailoring, drafting, tailoring modes, or skill extensions, and never narrate how skills or experience were adapted from one document to another. Never assert a categorical negative, such as never having worked with a technology or not speaking a language, unless the applicant record explicitly states it. Mention explicit saved constraints such as remote work or location only when directly asked or strictly relevant to the role.";

/**
 * The letter that goes with an application.
 *
 * One application gets one letter. A form that asks for it as a file and a
 * form that asks for it in a box are the same request, and the person should
 * never end up having sent two different letters for the same job.
 *
 * Candidate claims come from the saved applicant record. The
 * posting supplies employer and role context, not candidate experience.
 * The preference shapes how the letter reads; it never adds a fact.
 */

/** True when this control is asking for the letter itself. */
export function isCoverLetterControl(control: ApplyFormControl): boolean {
  if (control.questionKind === "cover_letter") {
    return true;
  }
  // A file field beside a resume field that is not the resume is usually this.
  return (
    control.kind === "file" &&
    /\b(letter|motivation)\b/u.test(
      normalizeSignal(`${control.groupLabel} ${control.label}`),
    )
  );
}

/** Whether the saved applying preference allows this exact letter field. */
export function coverLetterPolicyAllows(
  control: ApplyFormControl,
  policy: "never" | "when_required" | "when_possible",
): boolean {
  if (policy === "never") return false;
  return policy === "when_possible" || control.required;
}

/** Whether the form wants the letter as a file or typed into a box. */
export function coverLetterDeliveryFor(
  control: ApplyFormControl,
): "file" | "text" {
  return control.kind === "file" ? "file" : "text";
}

/**
 * The file type a form insists on, when it says so.
 *
 * Read from the words around the field. A form that names one type and only
 * one is taken at its word; a form that lists several, or none, leaves the
 * choice open.
 */
export function requiredLetterFileType(
  control: ApplyFormControl,
): "pdf" | "docx" | null {
  const signal = normalizeSignal(
    `${control.groupLabel} ${control.label} ${control.placeholder}`,
  );
  const wantsPdf = /\bpdf\b/u.test(signal);
  const wantsDocx = /\b(docx|doc|word)\b/u.test(signal);
  if (wantsPdf && !wantsDocx) {
    return "pdf";
  }
  if (wantsDocx && !wantsPdf) {
    return "docx";
  }
  return null;
}

const LENGTH_GUIDANCE: Record<CoverLetterPreference["length"], string> = {
  short:
    "About 120 words (including greeting and sign-off). Two or three brief paragraphs that still clearly name the role, employer fit, and relevant experience.",
  standard: "About 250 words. Roughly one page.",
  detailed: "About 400 words, still one page.",
};

const TONE_GUIDANCE: Record<CoverLetterPreference["tone"], string> = {
  plain_professional:
    "Plain and professional. No flourishes, no superlatives, no filler openings.",
  warm: "Warm and human, but still professional. Never gushing.",
  direct: "Direct and brief. Lead with the point of every paragraph.",
  formal: "Formal and measured. Full sentences, no contractions.",
};

/** What the letter is allowed to be built from, written out for the model. */
export interface CoverLetterRequest {
  /** The instruction the model is given. */
  prompt: string;
  /** What the letter is grounded in, in the person's words. */
  groundedIn: string[];
  /** The language the letter should be written in, when one was settled. */
  language: string | null;
}

/** Application-relevant profile facts, without internal storage metadata. */
export function buildApplicationProfileGrounding(
  profile: CandidateProfile,
  reusableAnswers: ApplyAnswerSources["reusableAnswers"] = [],
): string {
  return `Profile facts:\n${JSON.stringify(applicationFacts({ profile, resumeText: null, posting: { title: "", company: "", location: "", description: "" }, reusableAnswers, documents: [] }, { payDisclosed: false }), null, 2)}`;
}

/**
 * Guesses the language of the posting from the words in it.
 *
 * Deliberately conservative: it only answers when the evidence is strong,
 * because writing a letter in the wrong language is worse than writing in the
 * language the posting was already read in.
 */
export function detectPostingLanguage(description: string): string | null {
  const text = ` ${normalizeSignal(description.slice(0, 4_000))} `;
  if (!text.trim()) {
    return null;
  }
  const markers: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["German", ["und", "wir", "sie", "eine", "fur", "mit", "bei", "das"]],
    ["French", ["et", "vous", "nous", "pour", "avec", "une", "les", "dans"]],
    ["Spanish", ["y", "usted", "para", "con", "una", "los", "las", "del"]],
    ["Dutch", ["en", "je", "voor", "met", "een", "van", "het", "wij"]],
    ["Portuguese", ["e", "voce", "para", "com", "uma", "dos", "das", "nao"]],
  ];
  let best: { language: string; hits: number } | null = null;
  for (const [language, words] of markers) {
    const hits = words.filter((word) => text.includes(` ${word} `)).length;
    if (hits >= 4 && (best === null || hits > best.hits)) {
      best = { language, hits };
    }
  }
  return best?.language ?? null;
}

export function buildCoverLetterRequest(input: {
  sources: ApplyAnswerSources;
  preference: CoverLetterPreference;
  today?: string;
}): CoverLetterRequest {
  const { sources, preference } = input;
  const language =
    preference.language ?? detectPostingLanguage(sources.posting.description);
  // Review evidence is readable source facts; full writer input stays in the prompt.
  const profile = sources.profile;
  const groundedIn = [
    profile.summary ? `Profile summary: ${profile.summary}` : null,
    ...profile.experiences
      .filter((entry) => !entry.isDraft)
      .map((entry) =>
        [entry.title, entry.companyName, entry.summary, ...entry.achievements]
          .filter(Boolean)
          .map((part) => part!.replace(/[.\s]+$/u, ""))
          .join(". "),
      ),
    ...resolveProofBankProvenance(profile).map(({ entry, provenance }) =>
      [
        provenance.attribution === "unattributed"
          ? "Unattributed proof point (no employer linked)"
          : provenance.source === "inferred"
            ? `Proof (inferred: ${provenance.label})`
            : `Proof (${provenance.label})`,
        entry.title,
        entry.claim,
        entry.heroMetric,
        entry.supportingContext,
      ]
        .filter(Boolean)
        .map((part) => part!.replace(/[.\s]+$/u, ""))
        .join(". "),
    ),
    ...profile.projects.map((entry) =>
      [entry.name, entry.role, entry.summary, entry.outcome]
        .filter(Boolean)
        .map((part) => part!.replace(/[.\s]+$/u, ""))
        .join(". "),
    ),
    profile.skills.length ? `Saved skills: ${profile.skills.join(", ")}` : null,
    profile.baseResume.textContent ? "Original imported resume" : null,
    `Job context: ${sources.posting.title} at ${sources.posting.company}`,
    preference.sample ? "Saved sample letter (voice only)" : null,
  ].filter((value): value is string => Boolean(value));

  const prompt = [
    `Write a cover letter for ${sources.posting.title} at ${sources.posting.company}.`,
    "",
    "Rules:",
    "- Ground claims about skills, experience, achievements and qualifications in the saved Profile, original imported resume or a relevant confirmed answer. The posting describes the employer and role.",
    "- Keep every achievement and metric bound to the exact employer, role, or project shown in experiences, projects, or proofBank[].provenance. Never transfer an accomplishment from one employer to another, never attribute an unattributed proof point to an employer unless an experience record, original imported resume, or confirmed answer explicitly makes that connection, and when combining achievements from different employers or personal projects in the same sentence or paragraph, name each employer or project explicitly in its own clause. Within a paragraph dedicated to a single employer or project, name that employer once naturally and let follow-up sentences flow without repeating 'At [Employer], I...' at the start of every sentence.",
    "- Describe each employer's business, customers, and domain only as the person's data shows them: never present a past employer as working in the target employer's industry without support, and when the person's recorded background really is in the same field, state it plainly rather than framing it as a transfer from another industry. You may explain interest in the advertised work, but never turn a job requirement into a claim that the person has done it. Leave unsupported candidate claims out.",
    "- Use only the current saved profile name and contact details, even if the resume or sample has older or rejected details. Include the current saved email when one exists. Omit a missing contact detail; never recover it from the resume.",
    `- ${APPLICATION_DOCUMENT_GROUNDING}`,
    "- Compare this role’s employment type, hours and location with the person’s goals and availability. Do not repeat an incompatible generic career goal or promise hours or relocation they have not agreed to. Do not ask the employer to accommodate incompatible hours, location or employment type unless the person has agreed to that wording for this application. If the role needs a change of intent, leave that change out rather than claiming it; the letter goes to the employer, so it never contains notes, flags or questions for the person.",
    "- No invented employers, dates, numbers, qualifications, or enthusiasm for things not in the posting.",
    "- Always frame the letter with a natural greeting that names the employer when known (for example, 'Dear [Company] Hiring Team,') and a clean closing phrase and sign-off with the person's name (such as 'Sincerely,' or a tone-appropriate equivalent), even for short letters.",
    "- Make the target role, employer, and the person's grounded motivation clear early in natural prose: open directly with the specific responsibility, problem, or career transition that connects what the person has actually done to what this employer needs — skip canned openers ('I am writing to apply for...', 'Your posting describes...') and do not summarize the job ad back to the employer.",
    "- Choose two or three supported examples and connect each directly to a stated need in the posting where you introduce it, in fresh, concise, conversational prose instead of verbatim copy-paste of multi-metric resume bullets, dense 40-word metric-packed sentences, or repeating formulaic bridges ('This work relates to your need for...', 'aligns closely with your need for...'). Present each accomplishment, duty, and tool once so every paragraph moves the letter forward — never restate earlier accomplishments, duties, or tools in a later summary paragraph or closing, and do not recap the full career or skills list.",
    "- Keep tense consistent within each role (past tense for ended roles; present tense for ongoing responsibilities at a current role and past tense for completed projects) and state exact spoken-language proficiency levels unambiguously whenever languages are relevant (never omit a recorded non-fluent level such as B1 intermediate or A2 basic when discussing bilingual work).",
    "- Close briefly and naturally in one or two fresh sentences that express genuine, grounded interest in this role and employer without repeating earlier accomplishments and without a laundry-list skills recap ('I would welcome the opportunity to discuss how my experience with A, B, C, and D...').",
    `- ${DOCUMENT_PROSE_GUIDANCE} Use the original imported resume and saved Profile to clarify how facts and qualifiers relate.`,
    "- Use the role dates and today’s date for any duration. If the dates do not establish it, omit the duration.",
    `- ${TONE_GUIDANCE[preference.tone]}`,
    `- ${LENGTH_GUIDANCE[preference.length]}`,
    language
      ? `- Write it in ${language}.`
      : "- Write it in the language the posting is written in.",
    "- No placeholder text of any kind. No square brackets. If a fact is missing, leave it out rather than marking it.",
    preference.sample
      ? "- A letter the person wrote themselves is included below as an example of how they sound. Match the voice, not the content."
      : null,
    "",
    `Posting:\n${sources.posting.description}`,
    "",
    `Today: ${input.today ?? new Date().toISOString().slice(0, 10)}`,
    buildApplicationProfileGrounding(sources.profile, sources.reusableAnswers),
    sources.preferences
      ? `Saved work and location preferences:\n${JSON.stringify(sources.preferences)}`
      : null,
    preference.sample
      ? `\nTheir own letter, for voice only:\n${preference.sample}`
      : null,
    "",
    "Return only the letter text.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  return { prompt, groundedIn, language };
}
