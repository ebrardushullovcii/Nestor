import type { ProfileContext } from "../../shared/profile-context";
import type {
  ResumeImportWorkflowInput,
  ImportSource,
} from "./resume-import-workflow-types";
import {
  createUniqueId,
  uniqueStrings,
} from "../../shared/job-finder-text-and-ids";
import {
  ResumeDocumentBundleSchema,
  type ResumeImportRun,
  ResumeImportRunSchema,
} from "@nestor/contracts";
import {
  shouldRunResumeVisionAnalysis,
  VISION_IMAGE_GENERATION_WARNING_PATTERN,
} from "../reading/resume-import-vision-reading";
import { buildResumeAnalysisCacheIdentity } from "../reading/resume-analysis-cache";

export function prepareImportSource(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
): ImportSource {
  const now = new Date().toISOString();
  const runId = createUniqueId("resume_import_run");
  const bundle = ResumeDocumentBundleSchema.parse({
    ...input.documentBundle,
    id: createUniqueId("resume_bundle"),
    runId,
    sourceResumeId: input.profile.baseResume.id,
  });
  const visionNeeded = shouldRunResumeVisionAnalysis(bundle);
  const relevantImportWarnings = visionNeeded
    ? (input.importWarnings ?? [])
    : (input.importWarnings ?? []).filter(
        (warning) => !VISION_IMAGE_GENERATION_WARNING_PATTERN.test(warning),
      );
  // Import paths hash the newly copied app-owned bytes before entering this
  // workflow. Refresh paths do not reread the file, so they deliberately bypass
  // the cache rather than trusting a possibly stale persisted digest.
  const analysisCacheIdentity =
    input.trigger === "import"
      ? buildResumeAnalysisCacheIdentity({
          profile: input.profile,
          searchPreferences: input.searchPreferences,
          documentBundle: bundle,
          visionArtifact: visionNeeded ? input.visionArtifact : null,
          textProviderStatus: ctx.aiClient.getStatus("writing"),
          visionProviderStatus:
            visionNeeded && input.visionArtifact && ctx.visionProvider
              ? ctx.visionProvider.getStatus()
              : null,
        })
      : null;
  return {
    bundle,
    runId,
    now,
    visionNeeded,
    relevantImportWarnings,
    analysisCacheIdentity,
  };
}

export function createParsingRun(
  input: ResumeImportWorkflowInput,
  {
    runId,
    now,
    bundle,
    visionNeeded,
    relevantImportWarnings,
    analysisCacheIdentity,
  }: ImportSource,
): ResumeImportRun {
  return ResumeImportRunSchema.parse({
    id: runId,
    sourceResumeId: input.profile.baseResume.id,
    sourceResumeFileName: input.profile.baseResume.fileName,
    trigger: input.trigger,
    status: "parsing",
    startedAt: now,
    completedAt: null,
    primaryParserKind: bundle.primaryParserKind,
    parserKinds: bundle.parserKinds,
    analysisProviderKind: null,
    analysisProviderLabel: null,
    visionProviderKind: null,
    visionProviderLabel: null,
    modelRoles: {
      text: { status: "not_started" },
      vision: {
        status:
          visionNeeded && input.visionArtifact ? "not_started" : "skipped",
      },
      adjudication: { status: "not_started" },
    },
    warnings: uniqueStrings([...relevantImportWarnings, ...bundle.warnings]),
    errorMessage: null,
    analysisCacheIdentity,
    analysisCacheHit: false,
    analysisCacheSourceRunId: null,
    candidateCounts: {
      total: 0,
      autoApplied: 0,
      needsReview: 0,
      rejected: 0,
      abstained: 0,
    },
  });
}
