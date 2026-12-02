import {
  JobDiscoveryTargetSchema,
  SourceDebugRunRecordSchema,
  SourceDebugWorkerAttemptSchema,
  SourceInstructionVerificationSchema,
} from "@nestor/contracts";
import { describe, expect, test } from "vitest";
import { synthesizeSourceInstructionArtifact } from "./workspace-source-instruction-synthesis";

function createTarget() {
  return JobDiscoveryTargetSchema.parse({
    id: "target_synthesis_test",
    label: "Synthesis Test Board",
    startingUrl: "https://board.example.test/jobs",
    enabled: true,
    adapterKind: "auto",
    customInstructions: null,
    instructionStatus: "draft",
    validatedInstructionId: null,
    draftInstructionId: null,
    lastDebugRunId: null,
    lastVerifiedAt: null,
    staleReason: null,
  });
}

function createRun(targetId: string) {
  return SourceDebugRunRecordSchema.parse({
    id: "run_synthesis_1",
    targetId,
    targetLabel: "Synthesis Test Board",
    targetUrl: "https://board.example.test/jobs",
    targetHostname: "board.example.test",
    state: "completed",
    startedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:05:00.000Z",
    completedAt: "2026-12-01T10:05:00.000Z",
    phases: ["site_structure_mapping", "apply_path_validation", "replay_verification"],
    attemptIds: [],
    phaseSummaries: [],
    finalSummary: "Verified board flow on replay.",
  });
}

function createVerification(runId: string, outcome: "passed" | "failed") {
  return SourceInstructionVerificationSchema.parse({
    id: `verification_${runId}`,
    replayRunId: runId,
    verifiedAt: "2026-12-01T10:05:00.000Z",
    outcome,
    proofSummary:
      outcome === "passed" ? "Replay verified." : "Replay did not finish.",
    reason: outcome === "passed" ? null : "Replay failed.",
    versionInfo: {
      promptProfileVersion: "v1",
      toolsetVersion: "v1",
      adapterVersion: "v1",
      appSchemaVersion: "v1",
    },
  });
}

describe("synthesizeSourceInstructionArtifact", () => {
  test("keeps legacy runtime status text out of synthesized instructions", () => {
    const target = createTarget();
    const run = createRun(target.id);
    const stopNotice =
      "Stopped early after reading 0 listings from this site. How many were kept is shown with this search's results.";
    const blocker = "Connection went idle while reading listing cards.";
    const completionReason = "Runtime stopped while opening a job detail page.";
    const artifact = synthesizeSourceInstructionArtifact(
      target,
      { ...run, finalSummary: stopNotice },
      [
        SourceDebugWorkerAttemptSchema.parse({
          id: "attempt_stopped",
          runId: run.id,
          targetId: target.id,
          phase: "job_detail_validation",
          startedAt: "2026-12-01T10:00:00.000Z",
          outcome: "partial",
          completionMode: "stalled",
          completionReason,
          strategyLabel: "Job detail validation",
          strategyFingerprint: "job_detail_validation",
          resultSummary: stopNotice,
          blockerSummary: blocker,
          confirmedFacts: [
            stopNotice,
            blocker,
            `Detail note: ${completionReason}`,
            "Navigation note: The Jobs tab shows the listing cards.",
          ],
        }),
      ],
      "target_site",
      null,
    );

    expect(artifact.status).toBe("draft");
    expect(artifact.notes).toBeNull();
    expect(artifact.navigationGuidance).toEqual([
      "Navigation note: The Jobs tab shows the listing cards.",
    ]);
    expect(artifact.searchGuidance).toEqual([]);
    expect(artifact.applyGuidance).toEqual([]);
    expect(artifact.detailGuidance).not.toContain(
      `Detail note: ${completionReason}`,
    );
    expect(artifact.intelligence.collection.listingMarkers).toEqual([
      "The Jobs tab shows the listing cards.",
    ]);
  });

  test("replaces superseded draft notes on passed replay verification instead of concatenating contradictions", () => {
    const target = createTarget();
    const run = createRun(target.id);
    const structureAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_structure",
      runId: run.id,
      targetId: target.id,
      phase: "site_structure_mapping",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Site Structure Mapping",
      strategyFingerprint: "site_structure_mapping",
      resultSummary: "Listings load from /jobs with 20 cards per page.",
      confirmedFacts: [
        "Navigation note: Start future discovery from https://board.example.test/jobs/search rather than the homepage.",
        "Navigation note: Pagination shows 20 cards per page.",
      ],
    });
    const applyDraftAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_apply_draft",
      runId: run.id,
      targetId: target.id,
      phase: "apply_path_validation",
      startedAt: "2026-12-01T10:01:00.000Z",
      completedAt: "2026-12-01T10:02:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Apply Path Validation",
      strategyFingerprint: "apply_path_validation",
      resultSummary: "Confirmed 5-step on-site application wizard.",
      confirmedFacts: [
        "Apply note: Clicking Apply opens a 5-step on-site application wizard.",
      ],
    });
    const replayAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_replay",
      runId: run.id,
      targetId: target.id,
      phase: "replay_verification",
      startedAt: "2026-12-01T10:03:00.000Z",
      completedAt: "2026-12-01T10:05:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Replay Verification",
      strategyFingerprint: "replay_verification",
      resultSummary:
        "Replay verified: pagination now shows 25 cards per page and on-site apply flow is now 6 steps.",
      confirmedFacts: [
        "Navigation note: Pagination now shows 25 cards per page.",
        "Apply note: Clicking Apply opens an on-site application wizard that is now 6 steps, not an employer redirect.",
      ],
    });

    const artifact = synthesizeSourceInstructionArtifact(
      target,
      run,
      [structureAttempt, applyDraftAttempt, replayAttempt],
      "target_site",
      createVerification(run.id, "passed"),
      null,
    );

    expect(artifact.status).toBe("validated");
    expect(artifact.applyGuidance).toEqual([
      "Apply note: Clicking Apply opens an on-site application wizard that is now 6 steps, not an employer redirect.",
    ]);
    expect(artifact.applyGuidance.join(" ")).not.toContain("5-step");
    expect(artifact.navigationGuidance.join(" ")).not.toContain("5-step");
    expect(artifact.navigationGuidance.join(" ")).not.toContain(
      "20 cards per page",
    );
    expect(artifact.navigationGuidance).toContain(
      "Navigation note: Pagination now shows 25 cards per page.",
    );
    // Complementary non-contradictory draft guidance is preserved.
    expect(artifact.navigationGuidance).toContain(
      "Navigation note: Start future discovery from https://board.example.test/jobs/search rather than the homepage.",
    );
    expect(artifact.intelligence.apply.applyPath).toBe("easy_apply");
  });

  test("preserves draft notes when replay verification fails", () => {
    const target = createTarget();
    const run = createRun(target.id);
    const applyDraftAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_apply_draft",
      runId: run.id,
      targetId: target.id,
      phase: "apply_path_validation",
      startedAt: "2026-12-01T10:01:00.000Z",
      completedAt: "2026-12-01T10:02:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Apply Path Validation",
      strategyFingerprint: "apply_path_validation",
      resultSummary: "Confirmed on-site application form.",
      confirmedFacts: [
        "Apply note: Clicking Apply opens an on-site application wizard.",
      ],
    });
    const failedReplayAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_replay_failed",
      runId: run.id,
      targetId: target.id,
      phase: "replay_verification",
      startedAt: "2026-12-01T10:03:00.000Z",
      completedAt: "2026-12-01T10:04:00.000Z",
      outcome: "failed_runtime",
      completionMode: "structured_finish",
      strategyLabel: "Replay Verification",
      strategyFingerprint: "replay_verification",
      resultSummary: "Replay could not finish due to transient timeout.",
      confirmedFacts: [],
    });

    const artifact = synthesizeSourceInstructionArtifact(
      target,
      run,
      [applyDraftAttempt, failedReplayAttempt],
      "target_site",
      createVerification(run.id, "failed"),
      null,
    );

    expect(artifact.status).toBe("draft");
    expect(artifact.applyGuidance).toContain(
      "Apply note: Clicking Apply opens an on-site application wizard.",
    );
  });

  test("deduplicates unprefixed paraphrase pairs and consent markers while keeping replay wording", () => {
    const target = createTarget();
    const run = createRun(target.id);
    const structureAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_structure_paraphrase",
      runId: run.id,
      targetId: target.id,
      phase: "site_structure_mapping",
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Site Structure Mapping",
      strategyFingerprint: "site_structure_mapping",
      resultSummary: "Mapped listing cards and child detail frame.",
      confirmedFacts: [
        "Cards open in a new window when clicked from the listing.",
        "A CookieYes consent banner appears late and can cover page controls.",
        "The detail page content lives in a child frame.",
        "Reliable control: Location filter dropdown updates listings inline.",
      ],
      phaseEvidence: {
        warnings: [
          "A CookieYes consent banner appears late and can cover page controls.",
        ],
      },
    });
    const replayAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_replay_paraphrase",
      runId: run.id,
      targetId: target.id,
      phase: "replay_verification",
      startedAt: "2026-12-01T10:02:00.000Z",
      completedAt: "2026-12-01T10:04:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Replay Verification",
      strategyFingerprint: "replay_verification",
      resultSummary: "Replay verified listing navigation and detail frame timing.",
      confirmedFacts: [
        "Card links are marked to open in a new window.",
        "Consent banner (CookieYes) appears late on page load.",
        "Detail content sometimes needs 2-3 seconds before the injected frame loads.",
        "Reliable control: Location filter dropdown updates results inline.",
        "Apply note: On-site application wizard requires a job-seeker account (or Google sign-in) before anything is submitted (/sign-up/job-seeker).",
      ],
      phaseEvidence: {
        warnings: ["Consent banner (CookieYes) appears late on page load."],
      },
    });

    const artifact = synthesizeSourceInstructionArtifact(
      target,
      run,
      [structureAttempt, replayAttempt],
      "target_site",
      createVerification(run.id, "passed"),
      null,
    );

    expect(artifact.navigationGuidance).toContain(
      "Card links are marked to open in a new window.",
    );
    expect(artifact.navigationGuidance).not.toContain(
      "Cards open in a new window when clicked from the listing.",
    );
    expect(artifact.navigationGuidance).toContain(
      "Consent banner (CookieYes) appears late on page load.",
    );
    expect(artifact.navigationGuidance).not.toContain(
      "A CookieYes consent banner appears late and can cover page controls.",
    );
    expect(artifact.navigationGuidance).toContain(
      "Detail content sometimes needs 2-3 seconds before the injected frame loads.",
    );
    expect(artifact.navigationGuidance).not.toContain(
      "The detail page content lives in a child frame.",
    );
    expect(artifact.searchGuidance).toEqual([
      "Reliable control: Location filter dropdown updates results inline.",
    ]);
    expect(artifact.intelligence.apply.consentMarkers).toEqual([
      "Consent banner (CookieYes) appears late on page load.",
    ]);
    expect(artifact.intelligence.apply.applyPath).toBe("easy_apply");
    expect(artifact.intelligence.apply.authMarkers).toHaveLength(1);
    expect(artifact.detailGuidance).toContain(
      "Detail content sometimes needs 2-3 seconds before the injected frame loads.",
    );
    expect(artifact.applyGuidance).toHaveLength(1);
    expect(artifact.applyGuidance[0]).toContain("job-seeker account");
  });

  test("populates detailGuidance from job_detail_validation observations and observed detailRoutePatterns", () => {
    const target = createTarget();
    const run = createRun(target.id);
    const detailAttempt = SourceDebugWorkerAttemptSchema.parse({
      id: "attempt_detail_guidance",
      runId: run.id,
      targetId: target.id,
      phase: "job_detail_validation",
      startedAt: "2026-12-01T10:01:00.000Z",
      completedAt: "2026-12-01T10:02:00.000Z",
      outcome: "succeeded",
      completionMode: "structured_finish",
      strategyLabel: "Job Detail Validation",
      strategyFingerprint: "job_detail_validation",
      resultSummary: "Full job requirements render directly in the main description panel.",
      confirmedFacts: [
        "Detail note: Job description and salary band render without clicking Read more.",
      ],
      phaseEvidence: {
        routeSignals: ["https://board.example.test/jobs/90210"],
      },
    });

    const artifact = synthesizeSourceInstructionArtifact(
      target,
      run,
      [detailAttempt],
      "target_site",
      createVerification(run.id, "passed"),
      null,
    );

    expect(artifact.detailGuidance).toContain(
      "Detail note: Job description and salary band render without clicking Read more.",
    );
    expect(artifact.detailGuidance.join(" ")).toContain("/jobs/{id}");
  });
});
