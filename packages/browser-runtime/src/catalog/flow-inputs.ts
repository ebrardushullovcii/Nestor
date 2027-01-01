import type { ApplyExecutionResultSchema } from "@nestor/contracts";
import {
  ApplyVisualCheckpointSchema,
  BrowserVisualEvidenceSummarySchema,
  BrowserVisualObservationSetSchema,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import type { ExecuteApplicationFlowInput } from "../shared/runtime-types";
import { buildScreeningQuestions } from "./screening-questions";

function buildApplyReplay(
  job: ExecuteApplicationFlowInput["job"],
  recoveryContext?: ExecuteApplicationFlowInput["recoveryContext"],
) {
  const lastUrl = job.applicationUrl ?? job.canonicalUrl;
  const checkpointUrls = Array.from(
    new Set([
      ...(recoveryContext?.latestCheckpoint?.url
        ? [recoveryContext.latestCheckpoint.url]
        : []),
      ...(recoveryContext?.checkpointUrls ?? []),
      ...(lastUrl ? [lastUrl] : []),
    ]),
  );

  return {
    sourceInstructionArtifactId: null,
    sourceDebugEvidenceRefIds: [],
    lastUrl:
      recoveryContext?.latestCheckpoint?.url ??
      recoveryContext?.checkpointUrls?.[0] ??
      lastUrl,
    checkpointUrls,
  };
}

export function inferConsentInterruptKind(
  description: string,
): "signup" | "existing_account_decision" | "manual_verification" | null {
  const normalizedDescription = description.toLowerCase();

  if (
    normalizedDescription.includes("sign up") ||
    normalizedDescription.includes("signup") ||
    normalizedDescription.includes("create an account")
  ) {
    return "signup";
  }

  if (normalizedDescription.includes("already have an account")) {
    return "existing_account_decision";
  }

  if (normalizedDescription.includes("manual verification")) {
    return "manual_verification";
  }

  return null;
}

function buildCatalogApplyVisualDiagnostics(input: {
  input: CatalogApplication;
  now: string;
}): Pick<
  ApplyExecutionResult,
  "visualEvidence" | "visualObservationSets" | "visualCheckpoints"
> {
  if (
    !input.input.captureVisualSnapshot ||
    !input.input.analyzeVisualSnapshot
  ) {
    return {
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
    };
  }

  const explicitCaptureVisualSnapshot = input.input.captureVisualSnapshot;
  const explicitAnalyzeVisualSnapshot = input.input.analyzeVisualSnapshot;
  void explicitCaptureVisualSnapshot;
  void explicitAnalyzeVisualSnapshot;

  const { job } = input.input;
  const normalizedDescription = job.description.toLowerCase();
  const blockers = [
    normalizedDescription.includes("sign up") ||
    normalizedDescription.includes("already have an account")
      ? "Application description indicates a consent or account-choice blocker."
      : null,
  ].filter((value): value is string => Boolean(value));
  const fieldControls = [
    "Approved resume upload is represented by the saved apply runtime contract.",
    normalizedDescription.includes("portfolio")
      ? "Portfolio field may be visible in the application form."
      : null,
    normalizedDescription.includes("email") ||
    normalizedDescription.includes("phone")
      ? "Contact-detail fields may be visible in the application form."
      : null,
  ].filter((value): value is string => Boolean(value));
  const validationErrors = [
    normalizedDescription.includes("required")
      ? "Application description includes required-field language."
      : null,
  ].filter((value): value is string => Boolean(value));
  const summary =
    blockers[0] ??
    fieldControls[0] ??
    "Catalog runtime produced deterministic apply visual context.";
  const evidence = BrowserVisualEvidenceSummarySchema.parse({
    snapshotId: `catalog_apply_visual_snapshot_${job.id}`,
    observationSetId: `catalog_apply_visual_observation_${job.id}`,
    summary,
    capturedAt: input.now,
    storagePath: null,
    retention: "temporary",
    redactionLevel: "sensitive",
    confidence: 0.52,
    reconciliationStatus: "not_compared",
  });
  const observationSet = BrowserVisualObservationSetSchema.parse({
    id: evidence.observationSetId,
    snapshotId: evidence.snapshotId,
    observedAt: input.now,
    url: job.applicationUrl ?? job.canonicalUrl,
    purpose: "apply_checkpoint",
    providerKind: "deterministic",
    providerLabel: "Catalog apply visual diagnostics",
    summary,
    blockers,
    fieldControls,
    validationErrors,
    recoveryNotes: [
      "Catalog runtime produced deterministic visual context without capturing screenshots.",
    ],
  });
  const checkpoint = ApplyVisualCheckpointSchema.parse({
    id: `catalog_apply_visual_checkpoint_${job.id}`,
    label: "Deterministic apply visual checkpoint",
    purpose: "apply_checkpoint",
    snapshotId: evidence.snapshotId,
    observationSetId: evidence.observationSetId,
    summary,
    capturedAt: input.now,
    retained: false,
    storagePath: null,
    blockers,
    fieldControls,
    validationErrors,
    buttonStates: [],
    questionContextIds: [],
    reconciliations: [],
  });

  return {
    visualEvidence: [evidence],
    visualObservationSets: [observationSet],
    visualCheckpoints: [checkpoint],
  };
}

export type CatalogApplication = Omit<
  ExecuteApplicationFlowInput,
  "prepareApplicationForm" | "mode"
>;

export type ResultDraft = (typeof ApplyExecutionResultSchema)["_input"];

type Checkpoint = NonNullable<ResultDraft["checkpoints"]>[number];

type Blocker = NonNullable<ResultDraft["blocker"]>;

/** What every answer of this run is built from. */
export function readCatalogApplication(input: CatalogApplication) {
  const now = new Date().toISOString();
  const { job, resumeArtifact, recoveryContext } = input;
  const latest = recoveryContext?.latestCheckpoint;
  const recovered = latest
    ? `Retry started from retained context after '${latest.label}'.`
    : null;
  const visual = buildCatalogApplyVisualDiagnostics({ input, now });
  const checkpoint = (
    id: string,
    label: string,
    detail: string,
    state: Checkpoint["state"],
  ): Checkpoint => ({
    id: `checkpoint_${job.id}_${id}`,
    at: now,
    label,
    detail,
    state,
  });
  return {
    now,
    job,
    resumeArtifact,
    visual,
    checkpoint,
    resumeLabel:
      resumeArtifact.source === "original_upload"
        ? "Original resume selected by the user"
        : "Approved tailored resume export",
    questions: buildScreeningQuestions({ job, profile: input.profile, now }),
    /** The parts that are the same whatever the answer is. */
    shared: {
      submittedAt: null,
      outcome: null,
      replay: buildApplyReplay(job, recoveryContext),
      visualEvidence: visual.visualEvidence,
      visualObservationSets: visual.visualObservationSets,
      visualCheckpoints: visual.visualCheckpoints,
    },
    resumed:
      latest && recovered
        ? [
            checkpoint(
              "recovery_resume",
              "Resumed from retained apply context",
              latest.detail ? `${recovered} ${latest.detail}` : recovered,
              "in_progress",
            ),
          ]
        : [],
    blocker: (
      code: Blocker["code"],
      summary: string,
      detail: string,
      questionIds: string[] = [],
    ): Blocker => ({
      code,
      summary,
      detail,
      questionIds,
      sourceDebugEvidenceRefIds: [],
      url: job.applicationUrl ?? job.canonicalUrl,
    }),
  };
}

export type CatalogRun = ReturnType<typeof readCatalogApplication>;
