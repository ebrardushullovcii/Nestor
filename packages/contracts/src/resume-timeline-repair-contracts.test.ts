import { describe, expect, test } from "vitest";

import {
  JobFinderResumeTimelineRepairActionInputSchema,
  ResumeImportRunSchema,
  ResumeTimelineRepairProposalSchema,
} from "./index";

const experience = {
  id: "experience_1",
  companyName: "Acme",
  companyUrl: null,
  title: "Engineer",
  employmentType: null,
  location: null,
  workMode: [],
  startDate: "2024-06",
  endDate: "2023-01",
  isCurrent: false,
  isDraft: false,
  summary: null,
  achievements: [],
  skills: [],
  domainTags: [],
  peopleManagementScope: null,
  ownershipScope: null,
};

describe("resume timeline repair contracts", () => {
  test("parses allow-listed workspace actions and rejects non-allow-listed actions", () => {
    const validAction = {
      runId: "resume_import_run_1",
      proposalId: "timeline_repair_reversed_experience_1",
      action: "accept" as const,
    };

    expect(
      JobFinderResumeTimelineRepairActionInputSchema.parse(validAction),
    ).toEqual(validAction);

    const rejected = JobFinderResumeTimelineRepairActionInputSchema.safeParse({
      ...validAction,
      action: "submit",
    });
    expect(rejected.success).toBe(false);
    if (!rejected.success) {
      expect(rejected.error.issues.map((issue) => issue.path)).toEqual([
        ["action"],
      ]);
    }
  });

  test("parses legacy import runs with omitted timelineRepairProposals and empty candidateCounts", () => {
    const run = ResumeImportRunSchema.parse({
      id: "resume_import_run_legacy",
      sourceResumeId: "resume_1",
      sourceResumeFileName: "resume.pdf",
      trigger: "import",
      status: "review_ready",
      startedAt: "2026-07-31T10:00:00.000Z",
      completedAt: "2026-07-31T10:01:00.000Z",
      primaryParserKind: null,
      parserKinds: [],
      warnings: [],
      errorMessage: null,
      candidateCounts: {},
    });

    expect(run.timelineRepairProposals).toBeUndefined();
    expect(run.candidateCounts).toEqual({
      total: 0,
      autoApplied: 0,
      needsReview: 0,
      rejected: 0,
    });
  });

  test("rejects proposals without source evidence", () => {
    const validProposal = {
      id: "timeline_repair_missing_evidence",
      runId: "resume_import_run_1",
      issueKind: "missing_employer" as const,
      status: "pending" as const,
      certainty: "review_only" as const,
      title: "Review missing employer",
      explanation: "The employer was not extracted.",
      affectedExperienceIds: ["experience_1"],
      beforeExperiences: [experience],
      proposedExperiences: [experience],
      evidence: [
        {
          candidateId: "candidate_experience_1",
          sourceBlockIds: ["block_7"],
          excerpt: "Engineer, Acme | Jun 2024 - Jan 2023",
        },
      ],
      createdAt: "2026-07-31T10:00:00.000Z",
      resolvedAt: null,
      actionHistory: [],
    };

    expect(
      ResumeTimelineRepairProposalSchema.safeParse(validProposal).success,
    ).toBe(true);

    const missingEvidence = ResumeTimelineRepairProposalSchema.safeParse({
      ...validProposal,
      evidence: [],
    });
    expect(missingEvidence.success).toBe(false);
    if (!missingEvidence.success) {
      expect(missingEvidence.error.issues.map((issue) => issue.path)).toEqual([
        ["evidence"],
      ]);
    }
  });
});
