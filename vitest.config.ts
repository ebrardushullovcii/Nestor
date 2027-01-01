import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultExclude = [
  "**/node_modules/**",
  "**/dist/**",
  "**/coverage/**",
  "**/.tmp/**",
  "**/apps/desktop/.tmp/**",
];
const contractsTestGlob = "packages/contracts/src/**/*.test.{ts,tsx,mts,cts}";
// Vitest CLI `--dir` only narrows the root project, not explicit `projects`.
const hasCliDirFlag = process.argv.some(
  (arg) => arg === "--dir" || arg.startsWith("--dir="),
);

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
      "@nestor/job-list-policy/ordering": path.resolve(
        currentDir,
        "packages/job-list-policy/src/ordering.ts",
      ),
      "@nestor/job-list-policy": path.resolve(
        currentDir,
        "packages/job-list-policy/src/index.ts",
      ),
      "@nestor/ai-providers/access-state": path.resolve(
        currentDir,
        "packages/ai-providers/src/provider-routing/ai-provider-access-state.ts",
      ),
      "@nestor/ai-providers/assistant-model-route": path.resolve(
        currentDir,
        "packages/ai-providers/src/provider-routing/assistant-model-route.ts",
      ),
      "@nestor/ai-providers/local-cli": path.resolve(
        currentDir,
        "packages/ai-providers/src/live-assistant/local-cli-entry.ts",
      ),
      "@nestor/ai-providers/model-catalog": path.resolve(
        currentDir,
        "packages/ai-providers/src/model-catalog/model-catalog-entry.ts",
      ),
      "@nestor/ai-providers/model-usage-scope": path.resolve(
        currentDir,
        "packages/ai-providers/src/model-requests/model-usage-scope.ts",
      ),
      "@nestor/ai-providers/route-env": path.resolve(
        currentDir,
        "packages/ai-providers/src/provider-routing/route-env.ts",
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
        "packages/job-finder/src/applying/application-preparation-progress.ts",
      ),
      "@nestor/job-finder/assistant-host": path.resolve(
        currentDir,
        "packages/job-finder/src/assistant/host-entry.ts",
      ),
      "@nestor/job-finder/profile-service": path.resolve(
        currentDir,
        "packages/job-finder/src/profile/profile-service.ts",
      ),
      "@nestor/job-finder/company-openings": path.resolve(
        currentDir,
        "packages/job-finder/src/job-search/company-openings.ts",
      ),
      "@nestor/job-finder/discovery-cpu": path.resolve(
        currentDir,
        "packages/job-finder/src/job-sites/discovery-cpu.ts",
      ),
      "@nestor/job-finder/discovery-ordering": path.resolve(
        currentDir,
        "packages/job-finder/src/matching/discovery-ordering.ts",
      ),
      "@nestor/job-finder/discovery-result-bands": path.resolve(
        currentDir,
        "packages/job-finder/src/matching/discovery-result-bands.ts",
      ),
      "@nestor/job-finder/resume-record-identity": path.resolve(
        currentDir,
        "packages/job-finder/src/resume-record-identity.ts",
      ),
      "@nestor/job-finder/resume-identity": path.resolve(
        currentDir,
        "packages/job-finder/src/resume-import/resume-identity.ts",
      ),
      "@nestor/job-finder": path.resolve(
        currentDir,
        "packages/job-finder/src/index.ts",
      ),
    },
  },
  test: {
    // Vitest reads VITEST_MAX_FORKS and VITEST_MIN_FORKS directly, even
    // in package runs without this config. Bare runs default to half the
    // cores. Leave the minimum to Vitest so it follows the effective cap.
    maxWorkers: "50%",
    setupFiles: [path.resolve(currentDir, "apps/desktop/src/test/setup.ts")],
    exclude: defaultExclude,
    ...(hasCliDirFlag
      ? { include: ["**/*.test.{ts,tsx,mts,cts}"] }
      : {
          projects: [
            {
              extends: true,
              test: {
                name: "contracts",
                include: [contractsTestGlob],
                exclude: defaultExclude,
                isolate: false,
                poolOptions: {
                  forks: {
                    singleFork: true,
                    isolate: false,
                  },
                },
              },
            },
            {
              extends: true,
              test: {
                name: "workspace",
                include: ["**/*.test.{ts,tsx,mts,cts}"],
                exclude: [...defaultExclude, contractsTestGlob],
              },
            },
          ],
        }),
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
