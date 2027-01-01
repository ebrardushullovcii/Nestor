import {
  type ApplyExecutionResult,
  ApplyVisualCheckpointSchema,
  BrowserVisualEvidenceSummarySchema,
} from "@nestor/contracts";
import type { ExecuteApplicationFlowInput } from "../shared/runtime-types";

export async function buildApplyVisualDiagnostics(input: {
  job: ExecuteApplicationFlowInput["job"];
  mode: ExecuteApplicationFlowInput["mode"];
  targetUrl: string | null;
  captureVisualSnapshot?: ExecuteApplicationFlowInput["captureVisualSnapshot"];
  analyzeVisualSnapshot?: ExecuteApplicationFlowInput["analyzeVisualSnapshot"];
}): Promise<{
  visualEvidence: NonNullable<ApplyExecutionResult["visualEvidence"]>;
  visualObservationSets: NonNullable<
    ApplyExecutionResult["visualObservationSets"]
  >;
  visualCheckpoints: NonNullable<ApplyExecutionResult["visualCheckpoints"]>;
}> {
  if (!input.captureVisualSnapshot || !input.analyzeVisualSnapshot) {
    return {
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
    };
  }

  try {
    const snapshot = await input.captureVisualSnapshot({
      purpose: "apply_checkpoint",
      mode: "viewport",
      label: "Apply page visual checkpoint",
      reason:
        "Classify visible application page state before stopping the safe non-submitting apply flow.",
      region: null,
      retention: {
        retention: "temporary",
        redactionLevel: "sensitive",
        reason:
          "Temporary apply visual analysis input; screenshots are not persisted by default.",
        expiresAt: null,
      },
    });
    const observationSet = await input.analyzeVisualSnapshot({
      snapshot,
      context: {
        purpose: "apply_checkpoint",
        taskGoal:
          "Classify visible application form state, blockers, field/control hints, validation errors, and recovery context without directing browser actions.",
        pageUrl: snapshot.url ?? input.targetUrl,
        pageTitle: snapshot.pageTitle,
        visibleTextSample: null,
        domSignals: [
          input.mode === "prepare_only"
            ? "Safe apply flow is running in prepare-only mode."
            : "Safe apply flow is not authorized for live final submit.",
        ],
        sourceDebug: null,
        apply: {
          jobTitle: input.job.title,
          company: input.job.company,
          checkpointLabel: "Apply page visual checkpoint",
          recoveryMode: false,
        },
      },
    });
    const summary =
      observationSet.summary ??
      observationSet.blockers[0] ??
      observationSet.fieldControls[0] ??
      observationSet.validationErrors[0] ??
      observationSet.recoveryNotes[0] ??
      "Visual apply checkpoint captured no strong visible blocker.";
    const evidence = BrowserVisualEvidenceSummarySchema.parse({
      snapshotId: snapshot.id,
      observationSetId: observationSet.id,
      summary,
      capturedAt: snapshot.capturedAt,
      storagePath: snapshot.storagePath,
      retention: snapshot.retention.retention,
      redactionLevel: snapshot.retention.redactionLevel,
      confidence:
        observationSet.observations[0]?.confidence ??
        observationSet.reconciliations[0]?.confidence ??
        0.6,
      reconciliationStatus: observationSet.reconciliations[0]?.status ?? null,
    });
    const checkpoint = ApplyVisualCheckpointSchema.parse({
      id: `apply_visual_checkpoint_${input.job.id}_${snapshot.id}`,
      label: "Apply page visual checkpoint",
      purpose: snapshot.purpose,
      snapshotId: snapshot.id,
      observationSetId: observationSet.id,
      summary,
      capturedAt: snapshot.capturedAt,
      retained: snapshot.retention.retention !== "temporary",
      storagePath: snapshot.storagePath,
      blockers: observationSet.blockers,
      fieldControls: observationSet.fieldControls,
      validationErrors: observationSet.validationErrors,
      buttonStates: observationSet.buttonStates,
      questionContextIds: observationSet.questionContexts.map(
        (context) => context.id,
      ),
      reconciliations: observationSet.reconciliations,
    });

    return {
      visualEvidence: [evidence],
      visualObservationSets: [observationSet],
      visualCheckpoints: [checkpoint],
    };
  } catch {
    // Return empty results instead of fabricated evidence with dangling IDs
    return {
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
    };
  }
}
