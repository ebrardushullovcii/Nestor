import type {
  ResumeImportTextStage,
  ResumeImportStageFallbackKind,
} from "@nestor/contracts";
import { NO_AI_PROVIDER_REASON } from "@nestor/ai-providers";

/**
 * A degraded extraction stage still returns usable fields, so nothing downstream
 * can tell that the configured model was never consulted. These sentences are
 * the user-facing record of that, and every one of them starts with the shared
 * marker below so a renderer can find them without re-deriving the wording.
 */
const RESUME_IMPORT_STAGE_FALLBACK_MESSAGE_PREFIX =
  "Job Finder could not use the AI model for";

const RESUME_IMPORT_STAGE_FALLBACK_SUBJECTS: Record<
  ResumeImportTextStage,
  string
> = {
  identity_summary: "your name, contact details, and summary",
  experience: "your work history",
  background: "your skills, education, and projects",
  shared_memory: "your reusable evidence and application answers",
};

function describeResumeImportFallbackCause(input: {
  kind: ResumeImportStageFallbackKind;
  reason?: string | null;
}): string {
  if (input.reason === NO_AI_PROVIDER_REASON) {
    return "no AI model is available right now";
  }
  return input.kind === "timeout"
    ? "the model did not answer in time"
    : "the model call failed";
}

export function describeResumeImportStageFallback(input: {
  stage: ResumeImportTextStage;
  kind: ResumeImportStageFallbackKind;
  reason?: string | null;
}): string {
  const cause = describeResumeImportFallbackCause(input);

  return `${RESUME_IMPORT_STAGE_FALLBACK_MESSAGE_PREFIX} ${RESUME_IMPORT_STAGE_FALLBACK_SUBJECTS[input.stage]} because ${cause}. It filled that part with its built-in text reader instead, so check those details before you rely on them, or import the file again to retry.`;
}

/**
 * When every model stage fell back, one sentence says so. Three sentences
 * that differed only in which part of the resume they named read as three
 * separate problems.
 */
export function describeWholeResumeImportFallback(input: {
  kind: ResumeImportStageFallbackKind;
  reason?: string | null;
}): string {
  const cause = describeResumeImportFallbackCause(input);
  return `${RESUME_IMPORT_STAGE_FALLBACK_MESSAGE_PREFIX} this import because ${cause}. It filled in your profile with its built-in text reader instead, so check the details before you rely on them, or import the file again later to retry.`;
}
