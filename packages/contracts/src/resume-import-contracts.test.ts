import { describe, expect, test } from "vitest";

import {
  ResumeImportFieldCandidateSchema,
  ResumeImportProgressEventSchema,
} from "./index";

describe("contracts resume import schemas", () => {
  test("parses customer-facing import progress without accepting unknown stages", () => {
    expect(
      ResumeImportProgressEventSchema.parse({
        stage: "reading_document",
        message: "Reading resume text, sections, and page layout.",
        occurredAt: "2026-07-16T10:00:00.000Z",
      }).stage,
    ).toBe("reading_document");

    expect(() =>
      ResumeImportProgressEventSchema.parse({
        stage: "guessing",
        message: "Working.",
        occurredAt: "2026-07-16T10:00:00.000Z",
      }),
    ).toThrow();
  });

  test("defaults omitted visual evidence branch to vision", () => {
    const candidate = ResumeImportFieldCandidateSchema.parse({
      id: "candidate_conflict_1",
      runId: "resume_import_run_1",
      target: { section: "identity", key: "headline", recordId: null },
      label: "Headline",
      sourceKind: "vision_omni",
      value: "Staff Platform Engineer",
      normalizedValue: "Staff Platform Engineer",
      valuePreview: "Staff Platform Engineer",
      evidenceText: "Staff Platform Engineer",
      sourceBlockIds: [],
      confidence: 0.78,
      notes: [],
      alternatives: [],
      visualEvidence: [
        {
          sourceFileKind: "pdf",
          pageNumber: 1,
          regionHint: "top headline",
          confidence: 0.78,
        },
      ],
      resolution: "needs_review",
      resolutionReason: "text_vs_visual_conflict_requires_review",
      createdAt: "2026-04-10T10:00:02.000Z",
      resolvedAt: null,
    });

    expect(candidate.visualEvidence?.[0]?.branch).toBe("vision");
  });
});
