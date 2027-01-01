/**
 * Job Finder's own lint rules, after Live Assistant's: files with one subject
 * and functions short enough to read in one go. The numbers only stop a
 * runaway file or function: split one when it has two jobs, never because of
 * its length alone.
 */
const SCREENS = "apps/desktop/src/renderer/src/features/job-finder";
const CORE = "packages/job-finder/src";
const SAVED_DATA = "packages/db/src/job-store";
const BROWSER_AGENT = "packages/browser-agent/src";
const BROWSER = "packages/browser-runtime/src";
const BROWSER_WINDOW = "apps/desktop/src/main/services/browser";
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
      `${SAVED_DATA}/schema/tables/added-columns.ts`,
      `${SAVED_DATA}/schema/tables/application-schema.ts`,
    ],
    rules: {
      "max-lines": size(400),
      "max-lines-per-function": size(250),
    },
  },
  {
    // A create…Methods() groups what one browser can do. Code that runs inside
    // a web page is sent there as one piece of text, so those functions stay
    // whole; so do the shared data shapes and the browser window's one face.
    files: [`${BROWSER}/**/*.ts`, `${BROWSER_WINDOW}/**/*.ts`],
    ignores: [
      "**/*.test.ts",
      `${BROWSER}/controls/choose-option/list-state/read-whole-list.ts`,
      `${BROWSER}/controls/custom-combobox-state.ts`,
      `${BROWSER}/controls/listbox-relation.ts`,
      `${BROWSER}/controls/present-control/read-click-target.ts`,
      `${BROWSER}/page-mechanics/observation/collect-document-snapshot.ts`,
      `${BROWSER}/sending/person-submission-observer.ts`,
      `${BROWSER}/shared/runtime-types.ts`,
      `${BROWSER_WINDOW}/embedded-browser.ts`,
    ],
    rules: {
      "max-lines": size(400),
      "max-lines-per-function": size(300),
    },
  },
  {
    // The AI at work in a browser. A tool's description and its steps stay
    // together. The applying types are only data shapes.
    files: [`${BROWSER_AGENT}/**/*.ts`],
    ignores: ["**/*.test.ts", `${BROWSER_AGENT}/apply/types.ts`],
    rules: {
      "max-lines": size(400),
      "max-lines-per-function": size(300),
    },
  },
];
