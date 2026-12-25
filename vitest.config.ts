import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@nestor/job-list-policy/text": path.resolve(
        currentDir,
        "packages/job-list-policy/src/shared.ts",
      ),
      "@nestor/job-list-policy/identity": path.resolve(
        currentDir,
        "packages/job-list-policy/src/job-identity.ts",
      ),
      "@nestor/job-list-policy/tie-break-reason": path.resolve(
        currentDir,
        "packages/job-list-policy/src/tie-break-reason.ts",
      ),
      "@nestor/job-list-policy/ordering": path.resolve(
        currentDir,
        "packages/job-list-policy/src/ordering.ts",
      ),
      "@nestor/job-list-policy/sources": path.resolve(
        currentDir,
        "packages/job-list-policy/src/sources.ts",
      ),
      "@nestor/job-list-policy": path.resolve(
        currentDir,
        "packages/job-list-policy/src/index.ts",
      ),
      "@nestor/ai-providers/access-state": path.resolve(
        currentDir,
        "packages/ai-providers/src/ai-provider-access-state.ts",
      ),
      "@nestor/ai-providers/assistant-model-route": path.resolve(
        currentDir,
        "packages/ai-providers/src/assistant-model-route.ts",
      ),
      "@nestor/ai-providers/local-cli": path.resolve(
        currentDir,
        "packages/ai-providers/src/live-assistant/local-cli-entry.ts",
      ),
      "@nestor/ai-providers/model-catalog": path.resolve(
        currentDir,
        "packages/ai-providers/src/model-catalog-entry.ts",
      ),
      "@nestor/ai-providers/model-usage-scope": path.resolve(
        currentDir,
        "packages/ai-providers/src/model-usage-scope.ts",
      ),
      "@nestor/ai-providers/route-env": path.resolve(
        currentDir,
        "packages/ai-providers/src/route-env.ts",
      ),
      "@nestor/ai-providers": path.resolve(
        currentDir,
        "packages/ai-providers/src/index.ts",
      ),
      "@renderer": path.resolve(currentDir, "apps/desktop/src/renderer/src"),
      "@nestor/browser-agent/listing-detail-extraction": path.resolve(currentDir, "packages/browser-agent/src/search/listing-detail-extraction.ts"),
      "@nestor/browser-agent/public-board-feed": path.resolve(
        currentDir,
        "packages/browser-agent/src/search/public-board-feed.ts",
      ),
      "@nestor/browser-agent": path.resolve(
        currentDir,
        "packages/browser-agent/src/index.ts",
      ),
      "@nestor/browser-runtime/apply-page": path.resolve(
        currentDir,
        "packages/browser-runtime/src/apply-page-mechanics.ts",
      ),
      "@nestor/browser-runtime": path.resolve(
        currentDir,
        "packages/browser-runtime/src/index.ts",
      ),
      "@nestor/contracts": path.resolve(
        currentDir,
        "packages/contracts/src/index.ts",
      ),
      "@nestor/db/applications": path.resolve(
        currentDir,
        "packages/db/src/job-store/applications.ts",
      ),
      "@nestor/db/job-store": path.resolve(
        currentDir,
        "packages/db/src/job-store/job-store.ts",
      ),
      "@nestor/db/launch-context": path.resolve(
        currentDir,
        "packages/db/src/launch-context.ts",
      ),
      "@nestor/db/workspace-commits": path.resolve(
        currentDir,
        "packages/db/src/workspace-commits.ts",
      ),
      "@nestor/db": path.resolve(currentDir, "packages/db/src/index.ts"),
      "@nestor/job-finder/job-commands": path.resolve(
        currentDir,
        "packages/job-finder/src/job-commands.ts",
      ),
      "@nestor/job-finder/tracker-commands": path.resolve(
        currentDir,
        "packages/job-finder/src/tracker-commands.ts",
      ),
      "@nestor/job-finder/daily-run": path.resolve(
        currentDir,
        "packages/job-finder/src/daily-run/index.ts",
      ),
      "@nestor/job-finder/resumes": path.resolve(
        currentDir,
        "packages/job-finder/src/resumes/index.ts",
      ),
      "@nestor/job-finder/needs-you": path.resolve(
        currentDir,
        "packages/job-finder/src/applications/needs-you-commands.ts",
      ),
      "@nestor/job-finder/applications": path.resolve(
        currentDir,
        "packages/job-finder/src/applications/index.ts",
      ),
      "@nestor/job-finder/replies": path.resolve(
        currentDir,
        "packages/job-finder/src/replies/index.ts",
      ),
      "@nestor/job-finder/application-identity": path.resolve(
        currentDir,
        "packages/job-finder/src/applications/application-identity.ts",
      ),
      "@nestor/job-finder/application-preparation-progress": path.resolve(
        currentDir,
        "packages/job-finder/src/internal/application-preparation-progress.ts",
      ),
      "@nestor/job-finder/assistant-host": path.resolve(
        currentDir,
        "packages/job-finder/src/assistant/host-entry.ts",
      ),
      "@nestor/job-finder/profile-service": path.resolve(
        currentDir,
        "packages/job-finder/src/profile-service.ts",
      ),
      "@nestor/job-finder/company-openings": path.resolve(
        currentDir,
        "packages/job-finder/src/company-openings.ts",
      ),
      "@nestor/job-finder/discovery-cpu": path.resolve(
        currentDir,
        "packages/job-finder/src/discovery-cpu.ts",
      ),
      "@nestor/job-finder/discovery-ordering": path.resolve(
        currentDir,
        "packages/job-finder/src/discovery-ordering.ts",
      ),
      "@nestor/job-finder/discovery-result-bands": path.resolve(
        currentDir,
        "packages/job-finder/src/discovery-result-bands.ts",
      ),
      "@nestor/job-finder/resume-record-identity": path.resolve(
        currentDir,
        "packages/job-finder/src/resume-record-identity.ts",
      ),
      "@nestor/job-finder/plan-safeguard-pauses": path.resolve(
        currentDir,
        "packages/job-finder/src/plan-safeguard-pauses.ts",
      ),
      "@nestor/job-finder/resume-identity": path.resolve(
        currentDir,
        "packages/job-finder/src/internal/resume-identity.ts",
      ),
      "@nestor/job-finder/apply-run-recovery": path.resolve(
        currentDir,
        "packages/job-finder/src/internal/workspace-apply-run-recovery.ts",
      ),
      "@nestor/job-finder/source-health": path.resolve(
        currentDir,
        "packages/job-finder/src/source-health.ts",
      ),
      "@nestor/job-finder/application-submission-runtime-main": path.resolve(
        currentDir,
        "packages/job-finder/src/application-submission-runtime-main.ts",
      ),
      "@nestor/job-finder": path.resolve(
        currentDir,
        "packages/job-finder/src/index.ts",
      ),
      "@nestor/knowledge-base": path.resolve(
        currentDir,
        "packages/knowledge-base/src/index.ts",
      ),
    },
  },
  test: {
    // A bare `vitest run` forks one worker per core less one. Several agents
    // doing that at once is what made five-second tests time out under load.
    // Half the cores unless the command line says otherwise.
    maxWorkers: process.env.NESTOR_VITEST_MAX_WORKERS ?? "50%",
    minWorkers: 1,
    setupFiles: [path.resolve(currentDir, "apps/desktop/src/test/setup.ts")],
    include: ["**/*.test.{ts,tsx}"],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/coverage/**",
      "**/.tmp/**",
      "**/apps/desktop/.tmp/**",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      reportOnFailure: true,
      include: [
        "apps/desktop/src/**/*.{js,jsx,mjs,cjs,ts,tsx}",
        "packages/*/src/**/*.{js,jsx,mjs,cjs,ts,tsx}",
      ],
      exclude: [
        "**/*.test.*",
        "**/*.d.*",
        "**/*fixtures.*",
        "**/test-fixtures/**",
        "**/.tmp/**",
        "**/coverage/**",
      ],
    },
  },
});
