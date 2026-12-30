/**
 * Job Finder's own lint rules for its screens, after Live Assistant's: files
 * with one subject and functions short enough to read in one go. The numbers
 * only stop a runaway file or function: split one when it has two jobs, never
 * because of its length alone.
 */
const FEATURE = "apps/desktop/src/renderer/src/features/job-finder";
const size = (max) => [
  "error",
  { max, skipBlankLines: true, skipComments: true },
];

export const jobFinderLintConfigs = [
  {
    files: [`${FEATURE}/**/*.ts`, `${FEATURE}/**/*.tsx`],
    ignores: ["**/*.test.ts", "**/*.test.tsx"],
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
