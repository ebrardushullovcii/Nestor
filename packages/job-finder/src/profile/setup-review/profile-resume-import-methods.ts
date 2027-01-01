import {
  CandidateProfileSchema,
  ResumeDocumentBundleSchema,
  ResumeImportRunSchema,
  ResumeSourceDocumentSchema,
  type ResumeDocumentBundle,
  type ResumeImportVisionArtifact,
  type ResumeSourceDocument,
} from "@nestor/contracts";

import type { ProfileContext } from "../../shared/profile-context";
import { normalizeProfileBeforeSave } from "../../resume-import/profile-merge";

import { landProfileSetupAfterImport } from "../settings/profile-workspace-state";
import {
  NO_USABLE_RESUME_MESSAGE,
  isResumeImportActiveInProcess,
  runResumeImportWorkflow,
} from "../../resume-import/resume-import-workflow";

import type { createWorkspaceProfileSetupContextHelpers } from "./workspace-profile-setup-context";

import { uniqueStrings } from "../../shared/job-finder-text-and-ids";

import type { createProfileImportLifecycle } from "./profile-import-lifecycle";

export function createResumeImportMethod(
  ctx: ProfileContext,
  lifecycle: ReturnType<typeof createProfileImportLifecycle>,
  readAgain: () => Promise<void>,
) {
  const { repository } = ctx;
  const {
    trackImport,
    requireResumeReader,
    stopWaitingForAccess,
    waitForAccessIfRefused,
  } = lifecycle;
  return {
    async runResumeImport(
      this: void,
      input: {
        baseResume: ResumeSourceDocument;
        documentBundle: ResumeDocumentBundle;
        importWarnings?: readonly string[];
        visionArtifact?: ResumeImportVisionArtifact;
        signal?: AbortSignal;
      },
    ): Promise<void> {
      requireResumeReader();
      stopWaitingForAccess();
      return trackImport(input.signal, async (signal) => {
        const baseResume = ResumeSourceDocumentSchema.parse(input.baseResume);
        const documentBundle = ResumeDocumentBundleSchema.parse(
          input.documentBundle,
        );
        const searchPreferences = await repository.getSearchPreferences();
        const atStart = await repository.getProfileWithRevision();
        if (!baseResume.textContent && !input.visionArtifact?.pages.length) {
          if (
            documentBundle.sourceFileKind !== "pdf" &&
            Boolean(atStart.profile.baseResume.textContent?.trim())
          ) {
            const now = new Date().toISOString();
            const failedRun = ResumeImportRunSchema.parse({
              id: `resume_import_run_${Date.now()}`,
              sourceResumeId: baseResume.id,
              sourceResumeFileName: baseResume.fileName,
              trigger: "import",
              status: "failed",
              failureKind: "invalid_document",
              startedAt: now,
              completedAt: now,
              errorMessage: NO_USABLE_RESUME_MESSAGE,
              warnings: uniqueStrings([
                ...baseResume.analysisWarnings,
                ...documentBundle.warnings,
                ...(input.importWarnings ?? []),
              ]),
            });
            await repository.replaceResumeImportRunArtifacts({
              run: failedRun,
              documentBundles: [documentBundle],
              fieldCandidates: [],
            });
            throw new Error(NO_USABLE_RESUME_MESSAGE);
          }
          const warnings = uniqueStrings([
            ...baseResume.analysisWarnings,
            ...documentBundle.warnings,
            ...(input.importWarnings ?? []),
            "Paste plain-text resume content below if you want the agent to extract profile details from this file.",
          ]);
          await repository.commitProfileUpdate(
            (current) => {
              const normalized = normalizeProfileBeforeSave(current, {
                ...current,
                baseResume,
              });
              return CandidateProfileSchema.parse({
                ...normalized,
                baseResume: {
                  ...normalized.baseResume,
                  analysisWarnings: warnings,
                },
              });
            },
            { expectedRevision: atStart.revision },
          );
          return;
        }
        const importStartedAt = new Date().toISOString();
        await runResumeImportWorkflow(ctx, {
          profile: normalizeProfileBeforeSave(atStart.profile, {
            ...atStart.profile,
            baseResume,
          }),
          signal,
          searchPreferences,
          documentBundle,
          trigger: "import",
          expectedProfileRevision: atStart.revision,
          ...(input.importWarnings
            ? { importWarnings: input.importWarnings }
            : {}),
          ...(input.visionArtifact
            ? { visionArtifact: input.visionArtifact }
            : {}),
        });
        await landProfileSetupAfterImport(ctx, { importStartedAt });
      }).finally(() =>
        // Also after a read that threw: every section refused is a failed run.
        waitForAccessIfRefused(readAgain).catch(() => undefined),
      );
    },
  }.runResumeImport;
}

export function createResumeAnalysisMethod(
  ctx: ProfileContext,
  lifecycle: ReturnType<typeof createProfileImportLifecycle>,
  buildBundleFromStoredResume: ReturnType<
    typeof createWorkspaceProfileSetupContextHelpers
  >["buildBundleFromStoredResume"],
  readAgain: () => Promise<void>,
) {
  const { repository } = ctx;
  const {
    trackImport,
    requireResumeReader,
    stopWaitingForAccess,
    waitForAccessIfRefused,
  } = lifecycle;
  return {
    async analyzeProfileFromResume(this: void): Promise<void> {
      requireResumeReader();
      stopWaitingForAccess();
      return trackImport(undefined, async (signal) => {
        const [atStart, searchPreferences] = await Promise.all([
          repository.getProfileWithRevision(),
          repository.getSearchPreferences(),
        ]);
        const { profile } = atStart;
        if (!profile.baseResume.textContent) {
          await repository.commitProfileUpdate(
            (current) =>
              CandidateProfileSchema.parse({
                ...current,
                baseResume: {
                  ...current.baseResume,
                  extractionStatus: "needs_text",
                  lastAnalyzedAt: null,
                  analysisWarnings: [
                    "Paste plain-text resume content to let the agent extract candidate details.",
                  ],
                },
              }),
            { expectedRevision: atStart.revision },
          );
          throw new Error(
            "Resume text is required before the profile agent can extract candidate details.",
          );
        }
        const latestBundle =
          (
            await repository.listResumeImportDocumentBundles({
              sourceResumeId: profile.baseResume.id,
            })
          )[0] ?? buildBundleFromStoredResume(profile);
        await runResumeImportWorkflow(ctx, {
          profile,
          searchPreferences,
          documentBundle: latestBundle,
          trigger: "refresh",
          expectedProfileRevision: atStart.revision,
          signal,
        });
      }).finally(() =>
        // Also after a read that threw: every section refused is a failed run.
        waitForAccessIfRefused(readAgain).catch(() => undefined),
      );
    },
  }.analyzeProfileFromResume;
}

export function createResumeImportStateMethods(ctx: ProfileContext) {
  const { repository } = ctx;
  return {
    async getResumeImportState() {
      const [
        resumeImportRuns,
        resumeImportDocumentBundles,
        resumeImportFieldCandidates,
      ] = await Promise.all([
        repository.listResumeImportRuns(),
        repository.listResumeImportDocumentBundles(),
        repository.listResumeImportFieldCandidates(),
      ]);
      return {
        activeVisionRunIds: [...ctx.activeResumeVisionRunIds],
        resumeImportRuns,
        resumeImportDocumentBundles,
        resumeImportFieldCandidates,
      };
    },

    isResumeImportActive: () =>
      isResumeImportActiveInProcess(ctx) ||
      ctx.activeResumeVisionRunIds.size > 0,
  };
}
