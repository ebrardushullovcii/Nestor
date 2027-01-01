import type {
  ApplyExecutionResult,
  PreparedApplicationForm,
  PreparedFormAttachment,
} from "@nestor/contracts";
import { ensurePrepareOnlyMutationGuard } from "../../prepare-only/playwright-application-flow";
import { describePreparedFormAttachments } from "../../prepared-form/prepared-form-recovery";
import type { ExecuteApplicationFlowInput } from "../../shared/runtime-types";
import type { RuntimeState } from "../playwright-runtime-state";
import type { ApplicationFlowRun } from "./flow-run";
import { capturePreparedForm } from "../../prepared-form/capture-form";
import { loadVerifiedResumeBytes } from "../../prepare-only/preparation-result";

/** Keeps form-recovery closures decoupled from the flow's async frame. */
function createLiveReclaimCheck(
  check: ((result: ApplyExecutionResult) => boolean) | undefined,
  result: ApplyExecutionResult,
): (() => boolean) | undefined {
  return check ? () => check(result) : undefined;
}

function createResumeByteLoader(
  artifact: ExecuteApplicationFlowInput["resumeArtifact"],
): () => Promise<Uint8Array> {
  return () => loadVerifiedResumeBytes(artifact);
}

/** Durable identities of the files this form was filled with. */
function describeFiles(
  input: ExecuteApplicationFlowInput,
): PreparedFormAttachment[] {
  const { resumeArtifact } = input;
  const attachments = input.applicationAttachments ?? [];
  return [
    ...(resumeArtifact.sha256 &&
    (resumeArtifact.exportArtifactId || resumeArtifact.sourceDocumentId)
      ? [
          {
            kind: resumeArtifact.exportArtifactId
              ? ("resume_export" as const)
              : ("resume_source" as const),
            id: (resumeArtifact.exportArtifactId ??
              resumeArtifact.sourceDocumentId)!,
            name: resumeArtifact.fileName,
            sha256: resumeArtifact.sha256.toLowerCase(),
          },
        ]
      : []),
    ...attachments.map((file) => ({
      kind: "candidate_asset" as const,
      id: file.assetId,
      name: file.fileName,
      sha256: file.sha256.toLowerCase(),
    })),
  ];
}

/** The same files with a way to read them again. */
function listRecoveryFiles(input: ExecuteApplicationFlowInput) {
  const { resumeArtifact } = input;
  const attachments = input.applicationAttachments ?? [];
  return [
    {
      name: resumeArtifact.fileName,
      ...(resumeArtifact.sha256
        ? { sha256: resumeArtifact.sha256.toLowerCase() }
        : {}),
      load: createResumeByteLoader(resumeArtifact),
    },
    ...attachments.map((file) => ({
      name: file.fileName,
      sha256: file.sha256.toLowerCase(),
      load: file.loadVerifiedBytes,
    })),
  ];
}

/** Saves a copy of the filled form, so it can be opened again after a restart. */
async function saveFormSnapshot(
  runtime: RuntimeState,
  input: ExecuteApplicationFlowInput,
  key: string,
  available: PreparedFormAttachment[],
): Promise<void> {
  if (!runtime.preparedFormStore) return;
  const page = runtime.preparedApplicationPages.get(key)!;
  let snapshot = await capturePreparedForm(page).catch(() => null);
  let reason: PreparedApplicationForm["reason"] = snapshot
    ? null
    : "unsupported_form";
  const descriptors = snapshot
    ? describePreparedFormAttachments(snapshot, available)
    : null;
  if (snapshot && !descriptors) {
    snapshot = null;
    reason = "attachment_unavailable";
  }
  const saved: PreparedApplicationForm = {
    id: key,
    label: [
      input.job.location,
      input.job.title.slice(0, 120),
      input.job.company.slice(0, 80),
    ]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 280),
    savedAt: new Date().toISOString(),
    snapshot,
    attachments: snapshot ? (descriptors ?? []) : [],
    reason,
  };
  await runtime.preparedFormStore.save(saved);
  runtime.formRecovery.get(key)!.saved = saved;
}

/**
 * Remembers how to open this form again when its page closes: exactly from a
 * saved copy, or by letting the caller fill it in once more.
 */
export async function keepFormForReopening(
  run: ApplicationFlowRun,
  executionResult: ApplyExecutionResult,
): Promise<void> {
  const { runtime, input } = run;
  const key = input.applicationPageBindingKey;
  // Uncertain sends live in the ledger and are covered by the live
  // caller check. Execution outcomes here are application stages.
  if (!key || executionResult.outcome === "submitted") return;
  const liveReclaimCheck = createLiveReclaimCheck(
    input.canReclaimWaitingPage,
    executionResult,
  );
  // A question-only pause can keep a native form just like Ready.
  // Never reconstruct a login, site challenge or post-send handoff.
  const waitingForAnswer =
    executionResult.state === "paused" &&
    executionResult.outcome === null &&
    executionResult.submittedAt === null &&
    input.restorableByRefill === true &&
    (executionResult.blocker === null ||
      executionResult.blocker.code === "missing_candidate_answer");

  if (
    (executionResult.state === "ready" ||
      (waitingForAnswer && runtime.preparedFormStore)) &&
    runtime.preparedApplicationPages.has(key)
  ) {
    const available = describeFiles(input);
    runtime.formRecovery.set(key, {
      files: listRecoveryFiles(input),
      attachments: available,
      guard: (page) => ensurePrepareOnlyMutationGuard(page, false),
      ...(liveReclaimCheck ? { canReclaim: liveReclaimCheck } : {}),
    });
    runtime.recoveryUnavailable.delete(key);
    await saveFormSnapshot(runtime, input, key, available);
  }

  // A Ready or Needs-you form the caller can refill may have its page
  // closed to save memory only when no send outcome or live blocker is
  // active and the live caller check confirms durable recoverable state.
  if (
    input.restorableByRefill === true &&
    (executionResult.state === "ready" || executionResult.state === "paused") &&
    runtime.preparedApplicationPages.has(key)
  ) {
    const recovery = runtime.formRecovery.get(key);
    if (recovery) {
      recovery.refillable = true;
      if (waitingForAnswer && !recovery.saved?.snapshot)
        recovery.refillOnly = true;
      if (liveReclaimCheck) recovery.canReclaim = liveReclaimCheck;
    } else {
      runtime.formRecovery.set(key, {
        files: [],
        attachments: [],
        guard: (page) => ensurePrepareOnlyMutationGuard(page, false),
        refillable: true,
        ...(executionResult.state === "paused" ? { refillOnly: true } : {}),
        ...(liveReclaimCheck ? { canReclaim: liveReclaimCheck } : {}),
      });
    }
  }
}
