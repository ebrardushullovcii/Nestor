import type { ExtractResumeImportStageTransportInput } from "../shared";
import type { AdjudicateResumeImportCandidatesInput } from "../model-resume-import/resume-import";
import {
  logFallbackError,
  summarizeError,
} from "../resume-response/resume-draft-completion";
import type { EnvironmentClientState } from "./environment-client-state";

const RESUME_IMPORT_STAGE_SUBJECTS: Record<string, string> = {
  identity_summary: "your name, contact details and summary",
  experience: "your work history",
  background: "your education, skills, languages and certifications",
  shared_memory: "your reusable evidence and application answers",
};

/**
 * A resume section the model could not read even after transport reconnects.
 * The message is what the person reads beside the import.
 */
export class ResumeImportStageUnreadError extends Error {
  constructor(stage: string, cause: string) {
    super(
      `Job Finder could not read ${RESUME_IMPORT_STAGE_SUBJECTS[stage] ?? "part of your resume"} because the AI model was not available (${cause}). Nothing was guessed for that part; import the file again to fill it in.`,
    );
    this.name = "ResumeImportStageUnreadError";
  }
}

export async function extractResumeImportStageViaEnvironment(
  state: EnvironmentClientState,
  input: ExtractResumeImportStageTransportInput,
) {
  const { primaryClient } = state;
  const startedAtMs = performance.now();
  // The model reads the resume (ADR 0041 & ADR 0079). Its candidates are
  // the import; no rule-read candidates are mixed in beside them. Transient
  // disconnects and idle silences reconnect through model-request-transport
  // without fixed attempt caps or 30s ceilings. A section that still fails
  // reports an error to the person instead of guessing.
  input.signal?.throwIfAborted();
  const primaryStartedAtMs = performance.now();
  try {
    const primary = await primaryClient.extractResumeImportStage(input);
    return {
      ...primary,
      timing: {
        durationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
        primaryProviderMs:
          primary.timing?.primaryProviderMs ??
          Math.max(0, Math.round(performance.now() - primaryStartedAtMs)),
        deterministicFallbackMs: null,
      },
    };
  } catch (error) {
    input.signal?.throwIfAborted();
    logFallbackError("extractResumeImportStage", error);
    throw new ResumeImportStageUnreadError(input.stage, summarizeError(error));
  }
}

export async function adjudicateResumeImportCandidatesViaEnvironment(
  state: EnvironmentClientState,
  input: AdjudicateResumeImportCandidatesInput,
) {
  const { primaryClient } = state;
  input.signal?.throwIfAborted();
  // Without the model's ruling every conflict stays in setup review for
  // the person; nothing is decided for them.
  if (!primaryClient.adjudicateResumeImportCandidates) {
    return {
      candidates: [],
      notes: [
        "The AI could not review the conflicting resume details, so they stayed in setup review.",
      ],
      warnings: [],
    };
  }
  try {
    return await primaryClient.adjudicateResumeImportCandidates(input);
  } catch (error) {
    input.signal?.throwIfAborted();
    logFallbackError("adjudicateResumeImportCandidates", error);
    return {
      candidates: [],
      notes: [
        "The AI could not review the conflicting resume details, so they stayed in setup review.",
        `AI import review failed: ${summarizeError(error)}`,
      ],
      warnings: [],
    };
  }
}
