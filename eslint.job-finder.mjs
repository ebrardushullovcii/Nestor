/**
 * Job Finder's own lint rules, after Live Assistant's: files with one subject
 * and functions short enough to read in one go. The numbers only stop a
 * runaway file or function: split one when it has two jobs, never because of
 * its length alone.
 */
const SCREENS = "apps/desktop/src/renderer/src/features/job-finder";
const CORE = "packages/job-finder/src";
const SAVED_DATA = "packages/db/src/job-store";
const size = (max) => [
  "error",
  { max, skipBlankLines: true, skipComments: true },
];

export const jobFinderLintConfigs = [
  {
    files: [`${SCREENS}/**/*.ts`, `${SCREENS}/**/*.tsx`, `${CORE}/**/*.ts`],
    ignores: ["**/*.test.ts", "**/*.test.tsx", `${CORE}/test-fixtures.ts`],
    rules: {
      "max-lines": size(400),
      "max-lines-per-function": size(150),
      complexity: ["error", 20],
      "max-depth": ["error", 4],
      "max-params": ["error", 4],
      "max-nested-callbacks": ["error", 4],
    },
  },
  {
    // A create…Store() groups the reads and writes of one kind of record, so
    // it is longer than one function. Files that are only table text are exempt.
    files: [`${SAVED_DATA}/**/*.ts`],
    ignores: [
      "**/*.test.ts",
      `${SAVED_DATA}/test-seeds.ts`,
      `${SAVED_DATA}/schema/added-columns.ts`,
      `${SAVED_DATA}/schema/application-schema.ts`,
    ],
    rules: {
      "max-lines": size(400),
      "max-lines-per-function": size(250),
    },
  },
];
