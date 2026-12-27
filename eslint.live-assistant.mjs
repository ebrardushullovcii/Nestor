import { builtinModules } from "node:module";

/**
 * Live Assistant's own lint rules (docs/plans/live-assistant-rebuild.md §12):
 * short functions, files with one subject, and one-way package boundaries.
 * The file limit only stops a runaway file: split one when it has two jobs,
 * never because of its length. The rules use the typescript-eslint variant of
 * no-restricted-imports so they add to, never replace, the repository-wide
 * import rules.
 */

const sources = (folder) => [`${folder}/**/*.ts`, `${folder}/**/*.tsx`];
const FOLDERS = [
  "packages/contracts/src/live-assistant",
  "packages/live-assistant/src",
  "packages/ai-providers/src/live-assistant",
  "packages/db/src/live-assistant",
  "apps/desktop/src/main/live-assistant",
  "apps/desktop/src/renderer/src/features/live-assistant",
];
export const liveAssistantEntries = [
  "apps/desktop/src/preload/live-assistant.ts",
  "apps/desktop/src/preload/live-sound.ts",
  "apps/desktop/src/preload/pin.ts",
  "apps/desktop/src/preload/popup.ts",
  "apps/desktop/src/preload/popup-events.ts",
  "apps/desktop/src/preload/popup-events.test.ts",
  "apps/desktop/src/renderer/src/pin.ts",
  "apps/desktop/src/renderer/src/popup.tsx",
];
const LIVE_ASSISTANT_FILES = [
  ...FOLDERS.flatMap(sources),
  ...liveAssistantEntries,
];
const LIVE_ASSISTANT_TESTS = [
  ...FOLDERS.map((folder) => `${folder}/**/*.test.{ts,tsx}`),
  ...liveAssistantEntries.filter((file) => file.endsWith(".test.ts")),
];
const TESTS = ["**/*.test.ts", "**/*.test.tsx"];
const NODE_BUILTINS = [
  ...new Set(
    builtinModules.map((name) => name.replace(/^node:/, "").split("/")[0]),
  ),
];

const restrict = (patterns, paths = []) => ["error", { paths, patterns }];

export const liveAssistantLintConfigs = [
  {
    files: LIVE_ASSISTANT_FILES,
    ignores: TESTS,
    rules: {
      "max-lines": [
        "error",
        { max: 400, skipBlankLines: true, skipComments: true },
      ],
      "max-lines-per-function": [
        "error",
        { max: 80, skipBlankLines: true, skipComments: true },
      ],
      complexity: ["error", 12],
      "max-depth": ["error", 3],
      "max-params": ["error", 3],
      "max-nested-callbacks": ["error", 3],
    },
  },
  {
    files: LIVE_ASSISTANT_TESTS,
    rules: {
      "max-lines": [
        "error",
        { max: 300, skipBlankLines: true, skipComments: true },
      ],
      "max-nested-callbacks": ["error", 4],
    },
  },
  {
    files: sources("packages/live-assistant/src"),
    ignores: TESTS,
    rules: {
      "@typescript-eslint/no-restricted-imports": restrict(
        [
          {
            regex: "^node:",
            message:
              "The Live Assistant core is platform-neutral: no Node built-ins.",
          },
          {
            group: NODE_BUILTINS,
            message:
              "The Live Assistant core is platform-neutral: no Node built-ins.",
          },
          {
            regex:
              "^@nestor/(job-finder|browser-agent|browser-runtime|agent-runtime|os-integration|core)(/.*)?$",
            message:
              "The Live Assistant core depends only on contracts, plus types from db and ai-providers.",
          },
          {
            regex: "^@nestor/(db|ai-providers)$",
            allowTypeImports: true,
            message:
              "The core takes its store and models as injected ports: type imports only.",
          },
        ],
        [
          {
            name: "electron",
            message: "Electron lives in apps/desktop/src/main/live-assistant.",
          },
        ],
      ),
    },
  },
  {
    files: sources("packages/contracts/src/live-assistant"),
    rules: {
      "@typescript-eslint/no-restricted-imports": restrict([
        {
          regex: "^(?!zod$|\\.\\./base$|\\.\\./ai-settings$|\\./[a-z-]+$).*",
          message:
            "Live Assistant contracts import only zod, ../base, ../ai-settings and each other.",
        },
      ]),
    },
  },
  {
    files: sources("apps/desktop/src/main/live-assistant"),
    ignores: TESTS,
    rules: {
      "@typescript-eslint/no-restricted-imports": restrict([
        {
          regex: "^(@nestor/job-finder(/.*)?|.*/job-finder(/.*)?)$",
          message:
            "Live Assistant reaches Job Finder only through a narrow port in main (plan §10).",
        },
      ]),
    },
  },
];
