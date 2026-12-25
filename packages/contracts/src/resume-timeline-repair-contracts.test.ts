import { describe, expect, test } from "vitest";

import { ResumeTimelineRepairProposalSchema } from "./index";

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
  test("rejects proposals without source evidence", () => {
    expect(() =>
      ResumeTimelineRepairProposalSchema.parse({
        id: "timeline_repair_missing_evidence",
        runId: "resume_import_run_1",
        issueKind: "missing_employer",
        status: "pending",
        certainty: "review_only",
        title: "Review missing employer",
        explanation: "The employer was not extracted.",
        affectedExperienceIds: ["experience_1"],
        beforeExperiences: [experience],
        proposedExperiences: [experience],
        evidence: [],
        createdAt: "2026-07-31T10:00:00.000Z",
        resolvedAt: null,
        actionHistory: [],
      }),
    ).toThrow();
  });
});