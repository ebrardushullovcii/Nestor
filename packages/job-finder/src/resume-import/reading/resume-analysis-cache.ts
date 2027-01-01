import { createHash } from "node:crypto";
import {
  ResumeAnalysisCacheIdentitySchema,
  ResumeDocumentBundleSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  type AgentProviderStatus,
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeAnalysisCacheIdentity,
  type ResumeDocumentBundle,
  type ResumeImportFieldCandidate,
  type ResumeImportRun,
  type ResumeImportVisionArtifact,
} from "@nestor/contracts";

import type { ProfileContext } from "../../shared/profile-context";
import { hasDocumentIdentityHold } from "../resume-identity";
import { createUniqueId } from "../../shared/job-finder-text-and-ids";

const RESUME_ANALYSIS_PROMPT_VERSION = "resume-analysis-prompts-v8";
const RESUME_ANALYSIS_SCHEMA_VERSION = "resume-analysis-schema-v1";
const RESUME_ANALYSIS_POLICY_VERSION = "resume-analysis-policy-v2";
const RESUME_VISION_RENDER_VERSION = "resume-vision-render-v1";

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableSerialize(entry)).join(",")}]`;
  }

  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableSerialize(entry)}`)
      .join(",")}}`;
  }

  return JSON.stringify(value);
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(stableSerialize(value)).digest("hex");
}

function providerFingerprint(status: AgentProviderStatus | null): string {
  return fingerprint(
    status
      ? {
          kind: status.kind,
          role: status.role,
          ready: status.ready,
          label: status.label,
          model: status.model,
          baseUrl: status.baseUrl,
          modelContextWindowTokens: status.modelContextWindowTokens,
        }
      : { kind: "unavailable" },
  );
}

function profileAnalysisContext(profile: CandidateProfile): unknown {
  const candidateContext: Record<string, unknown> = { ...profile };
  delete candidateContext.baseResume;
  return candidateContext;
}

export function buildResumeAnalysisCacheIdentity(input: {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  documentBundle: ResumeDocumentBundle;
  visionArtifact?: ResumeImportVisionArtifact | null | undefined;
  textProviderStatus: AgentProviderStatus;
  visionProviderStatus: AgentProviderStatus | null;
  promptVersion?: string;
  schemaVersion?: string;
  policyVersion?: string;
}): ResumeAnalysisCacheIdentity | null {
  const sourceSha256 = input.profile.baseResume.sha256?.trim().toLowerCase();
  const parserManifestVersion =
    input.documentBundle.parserManifest?.manifestVersion?.trim();
  if (
    !sourceSha256 ||
    !/^[a-f0-9]{64}$/.test(sourceSha256) ||
    !parserManifestVersion
  ) {
    return null;
  }

  const parserFingerprint = fingerprint({
    primaryParserKind: input.documentBundle.primaryParserKind,
    visionRenderVersion: RESUME_VISION_RENDER_VERSION,
    parserKinds: input.documentBundle.parserKinds,
    parserManifest: input.documentBundle.parserManifest
      ? {
          workerKind: input.documentBundle.parserManifest.workerKind,
          workerVersion: input.documentBundle.parserManifest.workerVersion,
          manifestVersion: input.documentBundle.parserManifest.manifestVersion,
          executorVersions:
            input.documentBundle.parserManifest.executorVersions,
        }
      : null,
    routeKind: input.documentBundle.route?.routeKind ?? null,
    visionPages:
      input.visionArtifact?.pages.map((page) => ({
        pageNumber: page.pageNumber,
        renderKind: page.renderKind,
        mimeType: page.mimeType,
        width: page.width,
        height: page.height,
        sha256: page.sha256,
      })) ?? [],
  });

  return ResumeAnalysisCacheIdentitySchema.parse({
    sourceSha256,
    parserFingerprint,
    textProviderKind: input.textProviderStatus.kind,
    textProviderFingerprint: providerFingerprint(input.textProviderStatus),
    visionProviderKind: input.visionProviderStatus?.kind ?? null,
    visionProviderFingerprint: providerFingerprint(input.visionProviderStatus),
    promptVersion: input.promptVersion ?? RESUME_ANALYSIS_PROMPT_VERSION,
    schemaVersion: input.schemaVersion ?? RESUME_ANALYSIS_SCHEMA_VERSION,
    policyVersion: input.policyVersion ?? RESUME_ANALYSIS_POLICY_VERSION,
    contextFingerprint: fingerprint({
      profile: profileAnalysisContext(input.profile),
      searchPreferences: input.searchPreferences,
    }),
  });
}

function resumeAnalysisCacheIdentitiesMatch(
  left: ResumeAnalysisCacheIdentity | null | undefined,
  right: ResumeAnalysisCacheIdentity | null | undefined,
): boolean {
  return Boolean(
    left && right && stableSerialize(left) === stableSerialize(right),
  );
}

/**
 * Matches the source bytes and analysis configuration (parser, providers,
 * prompt/schema/policy versions) without requiring the profile/preferences
 * context to be identical to before the first import.
 */
function resumeAnalysisSourceIdentitiesMatch(
  left: ResumeAnalysisCacheIdentity | null | undefined,
  right: ResumeAnalysisCacheIdentity | null | undefined,
): boolean {
  if (!left || !right) {
    return false;
  }

  return (
    left.sourceSha256 === right.sourceSha256 &&
    left.parserFingerprint === right.parserFingerprint &&
    left.textProviderKind === right.textProviderKind &&
    left.textProviderFingerprint === right.textProviderFingerprint &&
    left.visionProviderKind === right.visionProviderKind &&
    left.visionProviderFingerprint === right.visionProviderFingerprint &&
    left.promptVersion === right.promptVersion &&
    left.schemaVersion === right.schemaVersion &&
    left.policyVersion === right.policyVersion
  );
}

interface CompatibleResumeAnalysisCacheEntry {
  run: ResumeImportRun;
  bundle: ResumeDocumentBundle;
  candidates: readonly ResumeImportFieldCandidate[];
}

function isReusableCompletedImportRun(
  run: ResumeImportRun,
  identity: ResumeAnalysisCacheIdentity,
): boolean {
  const roles = run.modelRoles;
  const hasIncompleteTextStage =
    run.timing?.textStages.some(
      (stage) =>
        stage.status !== "completed" ||
        stage.providerKind !== identity.textProviderKind,
    ) ?? false;
  const hasIncompleteModelRole = [
    roles?.text.status,
    roles?.vision.status,
    roles?.adjudication.status,
  ].some(
    (status) =>
      status === "failed" || status === "timed_out" || status === "running",
  );

  return (
    run.analysisProviderKind === identity.textProviderKind &&
    (identity.visionProviderKind === null ||
      run.visionProviderKind === identity.visionProviderKind) &&
    !hasIncompleteTextStage &&
    !hasIncompleteModelRole &&
    !run.warnings.some((warning) =>
      /(?:fell back|provider[^.]*failed|stage[^.]*failed|timed out)/iu.test(
        warning,
      ),
    )
  );
}

export async function findCompatibleResumeAnalysisCacheEntry(
  ctx: Pick<ProfileContext, "repository">,
  identity: ResumeAnalysisCacheIdentity | null,
): Promise<CompatibleResumeAnalysisCacheEntry | null> {
  if (!identity) {
    return null;
  }

  const runs = await ctx.repository.listResumeImportRuns({
    statuses: ["applied", "review_ready"],
    limit: 100,
  });
  const cachedRun = runs.find(
    (run) =>
      !run.analysisCacheHit &&
      isReusableCompletedImportRun(run, identity) &&
      resumeAnalysisCacheIdentitiesMatch(run.analysisCacheIdentity, identity),
  );
  if (!cachedRun) {
    return null;
  }

  const [bundles, candidates] = await Promise.all([
    ctx.repository.listResumeImportDocumentBundles({ runId: cachedRun.id }),
    ctx.repository.listResumeImportFieldCandidates({ runId: cachedRun.id }),
  ]);
  const bundle = bundles[0];
  if (!bundle || candidates.length === 0) {
    return null;
  }

  return {
    run: ResumeImportRunSchema.parse(cachedRun),
    bundle: ResumeDocumentBundleSchema.parse(bundle),
    candidates: ResumeImportFieldCandidateSchema.array().parse(candidates),
  };
}

/**
 * Walk this file's history newest first. A later upload can hold the person's
 * decision even when it reused an older reading. Keep that decision if a
 * provider change causes us to reuse an earlier analysis, or to read afresh.
 * The file being replaced also supplies decisions about repeated facts, but
 * its analysis is never reused for different bytes.
 */
export async function readResumeSourceHistory(
  ctx: Pick<ProfileContext, "repository">,
  input: {
    identity: ResumeAnalysisCacheIdentity | null;
    sourceSha256: string | null | undefined;
    currentSourceResumeId: string | null;
    expectedFullText: string | null;
    supersededWarning: string;
  },
): Promise<{
  cachedAnalysis: CompatibleResumeAnalysisCacheEntry | null;
  priorSourceCandidates: ResumeImportFieldCandidate[];
}> {
  const priorSourceCandidates: ResumeImportFieldCandidate[] = [];
  const sourceDigest = input.sourceSha256?.trim().toLowerCase() ?? "";
  const hasDigest = /^[a-f0-9]{64}$/.test(sourceDigest);
  if (!hasDigest && !input.currentSourceResumeId) {
    return { cachedAnalysis: null, priorSourceCandidates };
  }
  const runs = await ctx.repository.listResumeImportRuns({
    statuses: ["applied", "review_ready"],
  });
  const seenAnalyses = new Set<string>();
  for (const run of runs) {
    const analysisId = run.analysisCacheSourceRunId ?? run.id;
    const sameBytes =
      hasDigest && run.analysisCacheIdentity?.sourceSha256 === sourceDigest;
    const currentSource = run.sourceResumeId === input.currentSourceResumeId;
    if (
      (!sameBytes && !currentSource) ||
      seenAnalyses.has(analysisId) ||
      run.warnings.includes(input.supersededWarning)
    )
      continue;

    const [[bundle], candidates] = await Promise.all([
      ctx.repository.listResumeImportDocumentBundles({ runId: run.id }),
      ctx.repository.listResumeImportFieldCandidates({ runId: run.id }),
    ]);
    if (!bundle || !candidates.length) continue;
    const sameText = (bundle.fullText ?? "") === (input.expectedFullText ?? "");
    // A run that cannot be reused still holds the person's decisions about
    // this file, so it always joins the history a fresh reading is checked
    // against.
    if (
      canReuseHistoryAnalysis(run, candidates, input.identity, {
        sameBytes,
        sameText,
      })
    ) {
      return {
        cachedAnalysis: { run, bundle, candidates },
        priorSourceCandidates,
      };
    }
    seenAnalyses.add(analysisId);
    priorSourceCandidates.push(...candidates);
  }
  return { cachedAnalysis: null, priorSourceCandidates };
}

export function cloneCachedResumeAnalysisArtifacts(input: {
  entry: CompatibleResumeAnalysisCacheEntry;
  runId: string;
  sourceResumeId: string;
  now: string;
}): {
  bundle: ResumeDocumentBundle;
  candidates: ResumeImportFieldCandidate[];
} {
  const bundle = ResumeDocumentBundleSchema.parse({
    ...input.entry.bundle,
    id: createUniqueId("resume_bundle"),
    runId: input.runId,
    sourceResumeId: input.sourceResumeId,
    createdAt: input.now,
  });
  const candidateIdMap = new Map(
    input.entry.candidates.map((candidate) => [
      candidate.id,
      createUniqueId("resume_candidate"),
    ]),
  );
  const candidates = input.entry.candidates.map((candidate) =>
    ResumeImportFieldCandidateSchema.parse({
      ...candidate,
      id: candidateIdMap.get(candidate.id),
      runId: input.runId,
      conflictChoices: candidate.conflictChoices?.map((choice) => ({
        ...choice,
        sourceCandidateIds: choice.sourceCandidateIds.map(
          (sourceCandidateId) =>
            candidateIdMap.get(sourceCandidateId) ?? sourceCandidateId,
        ),
      })),
      createdAt: input.now,
      resolvedAt: candidate.resolvedAt ? input.now : null,
    }),
  );

  return { bundle, candidates };
}

function canReuseHistoryAnalysis(
  run: ResumeImportRun,
  candidates: readonly ResumeImportFieldCandidate[],
  identity: ResumeAnalysisCacheIdentity | null,
  { sameBytes, sameText }: { sameBytes: boolean; sameText: boolean },
) {
  return (
    sameBytes &&
    !candidates.some(hasDocumentIdentityHold) &&
    sameText &&
    identity &&
    resumeAnalysisSourceIdentitiesMatch(run.analysisCacheIdentity, identity) &&
    isReusableCompletedImportRun(run, identity)
  );
}
