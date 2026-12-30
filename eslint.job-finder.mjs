/**
 * Job Finder's own lint rules, after Live Assistant's: files with one subject
 * and functions short enough to read in one go. The numbers only stop a
 * runaway file or function: split one when it has two jobs, never because of
 * its length alone.
 */
const SCREENS = "apps/desktop/src/renderer/src/features/job-finder";
const CORE = "packages/job-finder/src";
const size = (max) => [
  "error",
  { max, skipBlankLines: true, skipComments: true },
];

/**
 * Files from before these rules that are still too long or too tangled. Split
 * one, take it off the list; never add one.
 */
const NOT_SPLIT_YET = [
  "applications/confirmed-submission-details.ts",
  "applications/pacing-and-quota.ts",
  "applications/reopen-confirmed-send.ts",
  "applications/uncertain-send-settlement.ts",
  "applying/application-letter-provider.ts",
  "applying/application-submission-orchestrator.ts",
  "applying/application-submission-runtime.ts",
  "applying/apply-submission-handoff.ts",
  "applying/current-send-outcomes.ts",
  "applying/prepared-application-snapshot.ts",
  "applying/questions.ts",
  "applying/resume-artifacts.ts",
  "applying/verified-upload-receipts.ts",
  "assistant/action-inventory.ts",
  "assistant/action-registry.ts",
  "assistant/command-tools.ts",
  "assistant/context-assembly.ts",
  "assistant/needs-you-commands.ts",
  "assistant/profile-patch-receipts.ts",
  "assistant/prompt.ts",
  "assistant/proposal-preview.ts",
  "assistant/remembered-need-lookup.ts",
  "assistant/resume-command-receipts.ts",
  "assistant/run-watch.ts",
  "assistant/scripted-model.ts",
  "assistant/tool-kit.ts",
  "assistant/tools/application-tools.ts",
  "assistant/tools/browser-tools.ts",
  "assistant/tools/jobs-tools.ts",
  "assistant/tools/settings-tools.ts",
  "assistant/tools/workspace-tools.ts",
  "assistant/work-state.ts",
  "daily-run/candidate-freshness.ts",
  "job-commands.ts",
  "job-search/browser-listing-read.ts",
  "job-search/browser-page-job.ts",
  "job-search/card-pay.ts",
  "job-search/card-waves.ts",
  "job-search/fit-apply-coordinator.ts",
  "job-search/follow-apply-links.ts",
  "job-sites/site-profile-service.ts",
  "job-sites/source-leads.ts",
  "job-sites/workspace-public-provider-source-check.ts",
  "job-sites/workspace-source-debug-helpers.ts",
  "job-sites/workspace-source-instruction-synthesis.ts",
  "matching/discovery-posting-preparation.ts",
  "matching/match-assessment-change-audit.ts",
  "matching/matching-compensation.ts",
  "matching/matching-review-queue.ts",
  "profile/profile-service.ts",
  "profile/workspace-assistant-edit-methods.ts",
  "profile/workspace-profile-setup-context.ts",
  "profile/workspace-profile-setup-review-methods.ts",
  "replies/board-check-service.ts",
  "replies/reply-check-scheduler.ts",
  "replies/reply-check-service.ts",
  "resume-import/profile-merge.ts",
  "resume-import/resume-analysis-cache.ts",
  "resume-import/resume-identity.ts",
  "resume-import/resume-import-candidate-utils.ts",
  "resume-import/resume-import-common.ts",
  "resume-import/resume-import-completeness.ts",
  "resume-import/resume-import-experience-markers.ts",
  "resume-import/resume-import-saved-record-anchor.ts",
  "resume-import/resume-import-shared-memory-candidates.ts",
  "resume-import/resume-import-source-validation.ts",
  "resume-import/resume-import-unchanged-source.ts",
  "resume-import/resume-record-identity.ts",
  "resume-import/resume-timeline-repair.ts",
  "resumes/read-resume-listing.ts",
  "resumes/resume-change-diff.ts",
  "resumes/resume-docx.ts",
  "resumes/resume-entry-ordering.ts",
  "resumes/resume-workspace-language.ts",
  "resumes/resume-workspace-patches.ts",
  "resumes/resume-workspace-primitives.ts",
  "resumes/resume-writer-review.ts",
  "resumes/write-resume.ts",
  "shared/change-diff.ts",
];

export const jobFinderLintConfigs = [
  {
    files: [`${SCREENS}/**/*.ts`, `${SCREENS}/**/*.tsx`, `${CORE}/**/*.ts`],
    ignores: [
      "**/*.test.ts",
      "**/*.test.tsx",
      `${CORE}/test-fixtures.ts`,
      ...NOT_SPLIT_YET.map((file) => `${CORE}/${file}`),
    ],
    rules: {
      "max-lines": size(400),
      "max-lines-per-function": size(150),
      complexity: ["error", 20],
      "max-depth": ["error", 4],
      "max-params": ["error", 4],
      "max-nested-callbacks": ["error", 4],
    },
  },
];
