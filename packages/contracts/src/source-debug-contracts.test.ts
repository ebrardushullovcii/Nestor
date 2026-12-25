import { describe, expect, test } from "vitest";
import {
  ApplicationAttemptSchema,
  BrowserVisualObservationSetSchema,
  DiscoveryRunResultSchema,
  SourceDebugEvidenceRefSchema,
  SourceDebugRunRecordSchema,
  SourceInstructionArtifactSchema,
  SourceInstructionVerificationSchema,
} from "./index";
import {
  createSubmittedAttempt,
  sourceDebugVersionInfo,
} from "./test-fixtures";

describe("contracts source-debug schemas", () => {
  test("applies discovery defaults, workMode coercion, and attempt record defaults", () => {
    const discovery = DiscoveryRunResultSchema.parse({
      source: "target_site",
      startedAt: "2026-03-20T10:00:00.000Z",
      completedAt: "2026-03-20T10:01:00.000Z",
      querySummary: "Designer | Remote | remote",
      warning: null,
      jobs: [
        {
          source: "target_site",
          sourceJobId: "target_job_1",
          canonicalUrl: "https://jobs.example.com/roles/target_job_1",
          title: "Senior Product Designer",
          company: "Signal Systems",
          location: "Remote",
          workMode: "remote",
          applyPath: "easy_apply",
          easyApplyEligible: true,
          postedAt: "2026-03-20T09:00:00.000Z",
          postedAtText: null,
          discoveredAt: "2026-03-20T10:01:00.000Z",
          salaryText: "$180k - $220k",
          summary: "Own the design system.",
          description: "Own the design system and workflow platform.",
          keySkills: ["Figma"],
          responsibilities: [],
          minimumQualifications: [],
          preferredQualifications: [],
          seniority: null,
          employmentType: null,
          department: null,
          team: null,
          employerWebsiteUrl: null,
          employerDomain: null,
          benefits: [],
        },
      ],
    });

    expect(discovery.inventoryCompleteness).toBe("unknown");
    expect(discovery.jobs[0]?.workMode).toEqual(["remote"]);

    const attempt = ApplicationAttemptSchema.parse(createSubmittedAttempt());
    expect(attempt.applicationRecordId).toBeNull();
  });

  test("parses retained source-debug visual evidence and rejects unsafe visual instructions", () => {
    const observationSet = BrowserVisualObservationSetSchema.parse({
      id: "visual_observation_1",
      snapshotId: "visual_snapshot_1",
      observedAt: "2026-03-20T10:01:00.000Z",
      url: "https://jobs.example.com/search",
      purpose: "source_debug",
      providerKind: "deterministic",
      providerLabel: "Deterministic browser visual analysis",
      summary: "Visible job cards appear below a search form.",
      observations: [
        {
          id: "visual_observation_item_1",
          kind: "visible_control",
          label: "Keyword search form",
          description:
            "A keyword search form is visible near the top of the jobs page.",
          confidence: 0.74,
        },
      ],
      visibleControls: ["Keyword search form near the page header"],
      jobCardClues: [
        "Several job-card shaped rows are visible below the filter area",
      ],
    });
    const evidence = SourceDebugEvidenceRefSchema.parse({
      id: "source_debug_visual_evidence_1",
      runId: "source_debug_run_1",
      attemptId: "source_debug_attempt_1",
      targetId: "target_1",
      phase: "search_filter_probe",
      kind: "screenshot",
      label: "Visual search evidence",
      capturedAt: "2026-03-20T10:01:00.000Z",
      url: "https://jobs.example.com/search",
      storagePath: "/tmp/source-debug/visual-search.png",
      excerpt: "Visible job cards appear below a search form.",
      visualSnapshotId: "visual_snapshot_1",
      visualObservationSetId: observationSet.id,
      visualMode: "viewport",
      visualRetention: {
        retention: "retained",
        redactionLevel: "standard",
        reason: "Explains the source-debug search/filter phase outcome.",
      },
      visualObservations: observationSet,
    });

    if (evidence.kind !== "screenshot") {
      throw new Error("Expected screenshot evidence.");
    }

    expect(evidence.visualObservations?.visibleControls[0]).toContain(
      "Keyword search",
    );

    expect(() =>
      BrowserVisualObservationSetSchema.parse({
        id: "visual_observation_descriptive",
        snapshotId: "visual_snapshot_descriptive",
        observedAt: "2026-03-20T10:01:00.000Z",
        purpose: "source_debug",
        providerKind: "deterministic",
        providerLabel: "Deterministic browser visual analysis",
        summary: "The [Apply Now] button is visible near a select dropdown.",
        observations: [
          {
            id: "visual_observation_item_descriptive",
            kind: "visible_control",
            label: "Input type is email",
            description:
              "A fill-in field appears below the title in a choose-your-skill section.",
            confidence: 0.74,
          },
        ],
        visibleControls: ["Shows a [Required] badge beside the email field"],
      }),
    ).not.toThrow();

    expect(() =>
      BrowserVisualObservationSetSchema.parse({
        id: "visual_observation_submit_label",
        snapshotId: "visual_snapshot_submit_label",
        observedAt: "2026-03-20T10:01:00.000Z",
        purpose: "apply_checkpoint",
        providerKind: "openai_compatible_vision",
        providerLabel: "Configured browser visual analysis",
        summary:
          "Submit application is visible; its disabled state is not indicated.",
      }),
    ).not.toThrow();

    for (const [id, purpose, providerKind, summary, pattern] of [
      [
        "visual_observation_submit_instruction",
        "apply_checkpoint",
        "openai_compatible_vision",
        "Click Submit application to finish.",
        /cannot direct browser actions/i,
      ],
      [
        "visual_observation_unsafe",
        "source_debug",
        "deterministic",
        "Click the button #apply-now to continue.",
        /cannot include selectors|cannot direct browser actions/i,
      ],
      [
        "visual_observation_attribute_selector",
        "source_debug",
        "deterministic",
        "The selector input[name='email'] appears in the form.",
        /cannot include selectors/i,
      ],
      [
        "visual_observation_click_apply",
        "source_debug",
        "deterministic",
        "Click Apply to continue.",
        /cannot direct browser actions/i,
      ],
      [
        "visual_observation_open_easy_apply",
        "source_debug",
        "deterministic",
        "Open Easy Apply from the listing.",
        /cannot direct browser actions/i,
      ],
      [
        "visual_observation_save_job",
        "source_debug",
        "deterministic",
        "Save this job before continuing.",
        /cannot direct saved-job behavior/i,
      ],
      [
        "visual_observation_site_rule",
        "source_debug",
        "deterministic",
        "LinkedIn-specific apply flow should use the board's special route.",
        /site-specific workflow rules/i,
      ],
    ] as const) {
      expect(() =>
        BrowserVisualObservationSetSchema.parse({
          id,
          snapshotId: id,
          observedAt: "2026-03-20T10:01:00.000Z",
          purpose,
          providerKind,
          providerLabel: "Browser visual analysis",
          summary,
        }),
      ).toThrow(pattern);
    }
  });

  test("rejects impossible validated source-instruction lifecycle states", () => {
    const validArtifact = {
      id: "source_instruction_valid",
      targetId: "target_1",
      status: "validated" as const,
      createdAt: "2026-03-20T10:01:00.000Z",
      updatedAt: "2026-03-20T10:02:00.000Z",
      acceptedAt: "2026-03-20T10:02:00.000Z",
      basedOnRunId: "source_debug_run_1",
      basedOnAttemptIds: ["source_debug_attempt_1"],
      notes: null,
      navigationGuidance: ["Use the jobs route first."],
      searchGuidance: [],
      detailGuidance: [],
      applyGuidance: [],
      warnings: [],
      intelligence: {
        provider: null,
        collection: {
          preferredMethod: "listing_route" as const,
          rankedMethods: ["listing_route" as const],
          startingRoutes: [],
          searchRouteTemplates: [],
          detailRoutePatterns: [],
          listingMarkers: [],
        },
        apply: {
          applyPath: "unknown" as const,
          authMarkers: [],
          consentMarkers: [],
          questionSurfaceHints: [],
          resumeUploadHints: [],
        },
        reliability: {
          selectorFingerprints: [],
          stableControlNames: [],
          failureFingerprints: [],
          verifiedAt: null,
          freshnessNotes: [],
        },
        overrides: {
          forceMethod: null,
          deniedRoutePatterns: [],
          extraStartingRoutes: [],
        },
      },
      versionInfo: sourceDebugVersionInfo,
      verification: {
        id: "source_instruction_verification_valid",
        replayRunId: "source_debug_run_1",
        verifiedAt: "2026-03-20T10:02:00.000Z",
        outcome: "passed" as const,
        proofSummary: "Replay verification reached jobs again.",
        reason: null,
        versionInfo: sourceDebugVersionInfo,
      },
    };

    expect(SourceInstructionArtifactSchema.safeParse(validArtifact).success).toBe(
      true,
    );

    const invalid = SourceInstructionArtifactSchema.safeParse({
      ...validArtifact,
      id: "source_instruction_invalid",
      acceptedAt: null,
      verification: {
        id: "source_instruction_verification_invalid",
        replayRunId: null,
        verifiedAt: null,
        outcome: "unverified",
        proofSummary: null,
        reason: null,
        versionInfo: sourceDebugVersionInfo,
      },
    });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.error.issues.map((issue) => issue.path)).toEqual([
        ["acceptedAt"],
        ["verification"],
      ]);
    }
  });

  test("rejects impossible source-debug run lifecycle states", () => {
    expect(() =>
      SourceDebugRunRecordSchema.parse({
        id: "source_debug_run_invalid",
        targetId: "target_1",
        state: "completed",
        startedAt: "2026-03-20T10:00:00.000Z",
        updatedAt: "2026-03-20T10:02:00.000Z",
        completedAt: null,
        activePhase: "replay_verification",
        phases: ["replay_verification"],
        targetLabel: "KosovaJob",
        targetUrl: "https://kosovajob.com/",
        targetHostname: "kosovajob.com",
        manualPrerequisiteSummary: null,
        finalSummary: "Done",
        attemptIds: ["source_debug_attempt_1"],
        phaseSummaries: [],
        instructionArtifactId: "source_instruction_1",
      }),
    ).toThrow();
  });

  test("requires evidence-specific fields for source-debug evidence refs", () => {
    expect(
      SourceDebugEvidenceRefSchema.parse({
        id: "source_debug_evidence_url",
        runId: "source_debug_run_1",
        attemptId: "source_debug_attempt_1",
        targetId: "target_1",
        phase: "job_detail_validation",
        kind: "url",
        label: "Validated job detail",
        capturedAt: "2026-03-20T10:01:15.000Z",
        url: "https://jobs.example.com/roles/1",
        storagePath: null,
        excerpt: "Stable target-site job detail URL.",
      }).kind,
    ).toBe("url");

    expect(() =>
      SourceDebugEvidenceRefSchema.parse({
        id: "source_debug_evidence_note_invalid",
        runId: "source_debug_run_1",
        attemptId: "source_debug_attempt_1",
        targetId: "target_1",
        phase: "job_detail_validation",
        kind: "note",
        label: "Missing excerpt",
        capturedAt: "2026-03-20T10:01:15.000Z",
        url: null,
        storagePath: null,
        excerpt: null,
      }),
    ).toThrow();
  });

  test("requires replay metadata for verified source-instruction outcomes", () => {
    expect(() =>
      SourceInstructionVerificationSchema.parse({
        id: "source_instruction_verification_invalid",
        replayRunId: null,
        verifiedAt: null,
        outcome: "passed",
        proofSummary: null,
        reason: null,
        versionInfo: sourceDebugVersionInfo,
      }),
    ).toThrow();
  });
});
