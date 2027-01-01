import {
  AiStageOverridesSchema,
  ApplicationAttemptProgressSchema,
  ApplicationResumeArtifactSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  JobListingFactsSchema,
  JobSearchSettingsSchema,
  JobSiteProfileStateSchema,
  JobDiscoveryTargetSchema,
  ResumeDraftSchema,
  SavedOptionFallbackSchema,
  SubmissionOutcomeRecordSchema,
  TrackerFilterSchema,
  ProfileCopilotMessageSchema,
  ProfileRevisionSchema,
  ResumeDocumentBundleSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  ProfileEditsDraftSchema,
  ProfileSetupStateSchema,
  SourceInstructionArtifactSchema,
  ApplicationAuthorityEnvelopeSchema,
  SubmissionPreflightRecordSchema,
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionArmedMarkerSchema,
  ApprovedApplicationAnswerSnapshotSchema,
  PreparedApplicationFormSchema,
} from "@nestor/contracts";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * JSON the store keeps and reads back with a contracts schema changes
 * additively only: a new field is optional or has a default, and no field
 * that stored rows have is removed, renamed or tightened. `stored-json/`
 * holds sample rows from each schema's initial snapshot: `full` fills
 * every optional field, `minimal` leaves out everything that may be absent.
 * Never edit a fixture to make a schema change pass; a new shape gets new
 * fixtures beside the old ones. The one exception is a field the product no
 * longer reads or writes: list it in `RETIRED_FIELDS`, and the old row must
 * still parse with the field dropped.
 */
interface StoredJsonSchema {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: unknown }
    | { success: false; error: { issues: unknown[] } };
}

const STORED_JSON: Record<string, StoredJsonSchema> = {
  AiStageOverridesSchema,
  JobDiscoveryTargetSchema,
  ResumeDraftSchema,
  JobSearchSettingsSchema,
  JobSiteProfileStateSchema,
  TrackerFilterSchema,
  JobListingFactsSchema,
  ApplicationReviewCardSchema,
  ApplicationAttemptProgressSchema,
  SubmissionOutcomeRecordSchema,
  ApplicationResumeArtifactSchema,
  ApplyExecutionResultSchema,
  ProfileCopilotMessageSchema,
  ProfileRevisionSchema,
  ResumeDocumentBundleSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  ProfileEditsDraftSchema,
  ProfileSetupStateSchema,
  SourceInstructionArtifactSchema,
  ApplicationAuthorityEnvelopeSchema,
  SubmissionPreflightRecordSchema,
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionArmedMarkerSchema,
  ApprovedApplicationAnswerSnapshotSchema,
  PreparedApplicationFormSchema,
  SavedOptionFallbackSchema,
};

const FIXTURES: Record<string, string> = {
  AiStageOverridesSchema: "ai-stage-overrides",
  JobDiscoveryTargetSchema: "job-discovery-target",
  ResumeDraftSchema: "resume-draft",
  JobSearchSettingsSchema: "job-search-settings",
  JobSiteProfileStateSchema: "job-site-profile-state",
  TrackerFilterSchema: "tracker-filter",
  JobListingFactsSchema: "job-listing-facts",
  ApplicationReviewCardSchema: "application-review-card",
  ApplicationAttemptProgressSchema: "application-attempt-progress",
  SubmissionOutcomeRecordSchema: "submission-outcome-record",
  ApplicationResumeArtifactSchema: "application-resume-artifact",
  ApplyExecutionResultSchema: "apply-execution-result",
  ProfileCopilotMessageSchema: "profile-copilot-message",
  ProfileRevisionSchema: "profile-revision",
  ResumeDocumentBundleSchema: "resume-document-bundle",
  ResumeImportFieldCandidateSchema: "resume-import-field-candidate",
  ResumeImportRunSchema: "resume-import-run",
  ProfileEditsDraftSchema: "profile-edits-draft",
  ProfileSetupStateSchema: "profile-setup-state",
  SourceInstructionArtifactSchema: "source-instruction-artifact",
  ApplicationAuthorityEnvelopeSchema: "application-authority-envelope",
  SubmissionPreflightRecordSchema: "submission-preflight",
  SubmissionExecutionGrantSchema: "submission-execution-grant",
  SubmissionIdempotencyRecordSchema: "submission-idempotency-record",
  SubmissionArmedMarkerSchema: "submission-armed-marker",
  ApprovedApplicationAnswerSnapshotSchema:
    "approved-application-answer-snapshot",
  PreparedApplicationFormSchema: "prepared-application-form",
  SavedOptionFallbackSchema: "saved-option-fallback",
};

/** Fields removed from a schema on purpose; stored rows still carry them. */
const RETIRED_FIELDS: Record<string, readonly string[]> = {
  ResumeDraftSchema: ["claimConfirmations"],
  ApplicationAuthorityEnvelopeSchema: [
    "accountCreationAuthorized",
    "decisionPolicy.stopConditions",
    "decisionPolicy.answerPolicy.unknownRequiredQuestion",
    "decisionPolicy.answerPolicy.unknownEligibility",
    "decisionPolicy.answerPolicy.unknownLegalRequirement",
  ],
};

function omitRetiredPaths(
  value: Record<string, unknown>,
  retired: readonly string[],
): Record<string, unknown> {
  const clone = structuredClone(value);
  for (const field of retired) {
    const parts = field.split(".");
    let cursor: unknown = clone;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (cursor === null || typeof cursor !== "object") {
        cursor = null;
        break;
      }
      cursor = (cursor as Record<string, unknown>)[parts[i]!];
    }
    if (cursor !== null && typeof cursor === "object") {
      delete (cursor as Record<string, unknown>)[parts.at(-1)!];
    }
  }
  return clone;
}

const fixtureDir = path.join(__dirname, "stored-json");

describe("JSON the job store keeps", () => {
  it("covers every schema the store parses stored JSON with", () => {
    // These readers assemble an envelope or rehydrate pooled sourceRefs
    // before parsing, rather than calling Schema.parse(JSON.parse(...)).
    // The send guards parse each table's rows through that table's entry.
    const parsed = new Set<string>([
      "ProfileEditsDraftSchema",
      "ProfileSetupStateSchema",
      "ResumeDraftSchema",
    ]);
    const guards = readFileSync(
      path.join(
        __dirname,
        "applications",
        "send-guards",
        "send-guard-tables.ts",
      ),
      "utf8",
    );
    for (const match of guards.matchAll(/([A-Za-z]+Schema)\.parse\(value\)/g))
      parsed.add(match[1]!);
    for (const file of readdirSync(__dirname, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const source = readFileSync(path.join(__dirname, file), "utf8");
      for (const match of source.matchAll(
        /([A-Za-z]+Schema)(?:\.[a-z]+\(\))*\s*\.\s*(?:parse|safeParse)\(\s*JSON\.parse\(/g,
      ))
        parsed.add(match[1]!);
    }
    expect([...parsed].sort()).toEqual(Object.keys(STORED_JSON).sort());
  });

  for (const [name, schema] of Object.entries(STORED_JSON))
    for (const shape of ["full", "minimal"])
      it(`reads stored ${FIXTURES[name]} rows (${shape})`, () => {
        const row = JSON.parse(
          readFileSync(
            path.join(fixtureDir, `${FIXTURES[name]}.${shape}.json`),
            "utf8",
          ),
        ) as unknown;
        const result = schema.safeParse(row);
        expect(result.success ? [] : result.error.issues).toEqual([]);
        if (result.success) {
          if (row !== null && typeof row === "object") {
            const retired = RETIRED_FIELDS[name] ?? [];
            expect(result.data).toMatchObject(
              omitRetiredPaths(row as Record<string, unknown>, retired),
            );
            for (const field of retired)
              expect(result.data).not.toHaveProperty(field);
          } else expect(result.data).toEqual(row);
        }
      });
});
