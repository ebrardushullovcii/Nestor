import type { ApplyAuthority, ApplyDocument } from "@nestor/browser-agent";
import type { ExecuteApplicationFlowInput } from "@nestor/browser-runtime";
import {
  AiBehaviorPreferenceSchema,
  convertsSalaryCurrency,
  type CandidateProfile,
} from "@nestor/contracts";
import {
  loadOriginalResumeBytes,
  originalResumeFileName,
} from "../documents/resume-file-identity";

/** The application facts, without the callback that is about to use them. */
export type ApplyPreparationInput = Omit<
  ExecuteApplicationFlowInput,
  "prepareApplicationForm"
>;

export function toApplyAuthority(
  executionInput: ApplyPreparationInput,
): ApplyAuthority {
  const submitAuthorized = executionInput.submitAuthorized === true;
  const mode =
    executionInput.applyAutomationMode ??
    (executionInput.mode === "submit_when_ready" && submitAuthorized
      ? "autonomous_submit"
      : "prepare_only");
  const applying = AiBehaviorPreferenceSchema.parse(
    executionInput.settings.aiBehavior ?? {},
  ).applying;
  return {
    mode,
    // Legacy metadata: mode is supplied as an instruction to the model.
    submitAuthorized: mode === "autonomous_submit" && submitAuthorized,
    representMe: executionInput.representMe ?? applying.representMe,
    ...(applying.workHistoryComplete ? { workHistoryComplete: true } : {}),
    eligibilityConflictPolicy:
      executionInput.eligibilityConflictPolicy ??
      applying.eligibilityConflictBehavior,
    eligibilityConflictConfirmed:
      executionInput.eligibilityConflictConfirmed === true,
    // The saved permission's list plus the routine declarations the person
    // allows in Settings (ADR 0027). Without the second, every "I certify"
    // box stopped the run, because nothing in the product ever wrote the
    // first.
    preApprovedAttestationKinds: [
      ...new Set([
        ...(executionInput.preApprovedAttestationKinds ?? []),
        ...applying.preApprovedDeclarations,
      ]),
    ],
    salaryDisclosure:
      executionInput.salaryDisclosure ??
      executionInput.settings.salaryDisclosure ??
      "pause_for_user",
    // The person's currency rule: absent means convert and carry on.
    convertSalaryCurrency: convertsSalaryCurrency(executionInput.settings),
    allowedOrigins: executionInput.applyAllowedOrigins ?? [],
  };
}

export function resolveApplicationDocumentMimeType(fileName: string): string {
  const extension = fileName.trim().toLowerCase().split(".").at(-1);
  switch (extension) {
    case "pdf":
      return "application/pdf";
    case "doc":
      return "application/msword";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "txt":
      return "text/plain";
    case "rtf":
      return "application/rtf";
    case "odt":
      return "application/vnd.oasis.opendocument.text";
    default:
      return "application/octet-stream";
  }
}

const RESUME_LEVEL_NAME = {
  original: "Original",
  light: "Light",
  tailored: "Tailored",
  aggressive: "Aggressive",
} as const;

/**
 * The resume's label tells the model which file it is and whether the person
 * approved it: a fact about the file, not a condition on using it.
 */
export function resumeDocumentLabel(
  artifact: ApplyPreparationInput["resumeArtifact"],
): string {
  const file =
    artifact.source === "original_upload"
      ? "original file"
      : artifact.level
        ? `${RESUME_LEVEL_NAME[artifact.level]} resume for this job`
        : "resume for this job";
  return `Your CV (${file}, ${artifact.approvedAt ? "approved" : "not marked approved"})`;
}

/** Standalone setup and Apply use the same original. Loading is deferred
 * until the model chooses an upload, including the normal byte check. */
export function originalProfileResume(
  base: CandidateProfile["baseResume"],
): ApplyDocument | undefined {
  if (!base.id || !base.storagePath || !base.sha256) return undefined;
  const fileName = originalResumeFileName(base);
  return {
    id: `document_profile_original_${base.sha256}`,
    fileName,
    mimeType: resolveApplicationDocumentMimeType(fileName),
    kind: "resume",
    sha256: base.sha256,
    label: "Original CV for a reusable job site profile",
    loadBytes: () => loadOriginalResumeBytes(base),
  };
}
