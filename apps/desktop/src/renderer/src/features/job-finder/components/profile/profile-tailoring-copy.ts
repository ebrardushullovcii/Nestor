import type { ResumeApplicationMode, TailoringMode } from "@nestor/contracts";

/**
 * The resume approaches a person may choose, in the order guided setup offers
 * them. Keeping the resume as it is comes first: it is the one choice that is
 * not a rewrite, and leaving it out of a list made the other three look like
 * the complete set.
 *
 * Every title and description says what happens to the person's own words.
 * The previous names ("Light edit", "Balanced rewrite", "Strong rewrite")
 * graded an effort nobody could see: seven of nine testers listed "Balanced
 * rewrite" as a phrase they could not interpret, and the strongest option was
 * read as a promise of "small deliberate stretches" rather than as a choice
 * about their own text. The behaviour and the default are unchanged (ADR
 * 0018); only the words are.
 *
 * `value` is either a tailoring strength or the sentinel `original_resume`,
 * which is stored as the application default rather than as a strength.
 */
export const RESUME_APPROACH_OPTIONS = [
  {
    description:
      "Job Finder uses the exact file you imported. Nothing is rewritten and no tailored copy is made; you still review each job before any prepare-only application work.",
    label: "Original: keep my resume as it is",
    value: "original_resume",
  },
  {
    description:
      "Small wording changes for the job. Every fact you wrote stays exactly as you wrote it.",
    label: "Light: small edits, every fact kept",
    value: "conservative",
  },
  {
    description:
      "More of your wording is rewritten for the job. Every fact you wrote still stays exactly as you wrote it.",
    label: "Tailored: a fuller rewrite, every fact kept",
    value: "balanced",
  },
  {
    description:
      "Opt-in bold rewrite tailored to land the first interview: proposes job-specific claims including adjacent skills, frameworks, responsibilities, and inferred durations grounded in your timeline, marked clearly as unverified assumptions so you can edit or remove them in one pass. Your employers, dates, past titles, degrees, certifications, and Profile stay intact. Unlike Original, Light, and Tailored, Aggressive resumes require your approval of the exact draft before Apply can queue or send them.",
    label: "Aggressive: bold job claims, approval required",
    value: "aggressive",
  },
] as const satisfies readonly {
  description: string;
  label: string;
  value: TailoringMode | Extract<ResumeApplicationMode, "original_resume">;
}[];

/**
 * One vocabulary for the resume tailoring styles, shared by guided setup and
 * Preferences so the same setting never carries two names or two warnings.
 */
export const TAILORING_MODE_DESCRIPTIONS: Record<string, string> = {
  conservative:
    "Small wording changes for the job. Every fact you wrote stays exactly as you wrote it.",
  balanced:
    "More of your wording is rewritten for the job. Every fact you wrote still stays exactly as you wrote it.",
  aggressive:
    "Opt-in bold rewrite tailored to land the first interview: proposes job-specific claims including adjacent skills, frameworks, responsibilities, and inferred durations grounded in your timeline, marked clearly as unverified assumptions so you can edit or remove them in one pass. Your employers, dates, past titles, degrees, certifications, and Profile stay intact. Unlike Original, Light, and Tailored, Aggressive resumes require your approval of the exact draft before Apply can queue or send them.",
};

export const STRONG_REWRITE_WARNING =
  "Opt-in Aggressive mode proposes bold, job-specific claims to help you land the first interview: a close role title, adjacent skills and frameworks, supporting responsibilities, and inferred durations grounded in your timeline. Proposed claims are marked as unverified assumptions for one-pass review and are never saved to your Profile. It keeps your real employers, dates, past titles, degrees, certifications, and profession boundaries. Even when Applying is set to Send for me or queued in bulk, Nestor will not queue or send an Aggressive resume until you approve that exact draft; editing or rewriting clears approval until you confirm the updated draft.";
