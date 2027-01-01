import { readFileSync } from "node:fs";
import path from "node:path";
import {
  cyclesIn,
  declaredExports,
  identifierIndex,
  importGraph,
  importsOf,
  isStartedDirectly,
  isTest,
  KEBAB_FILE,
  reportStructure,
  resolveImport,
  shortestLoop,
  sourceFiles,
} from "./feature-structure.mjs";
import {
  BROWSER_AGENT_AREAS,
  BROWSER_RUNTIME_AREAS,
  DESKTOP_BROWSER_AREAS,
  JOB_FINDER_AREA_PARTS,
  JOB_FINDER_AREAS,
  JOB_FINDER_CORE_AREAS,
  JOB_FINDER_CORE_PARTS,
  JOB_STORE_AREAS,
} from "./job-finder-areas.mjs";

/**
 * Job Finder's structure rules, the part ESLint can't see: one folder per
 * screen or job, which folders may use which, no file circles and nothing
 * exported that no one uses. The same rules as Live Assistant's.
 */
const FEATURES = "apps/desktop/src/renderer/src/features/";
/** The screens, the package behind them, the saved data and the browser. */
const PLACES = [
  {
    root: `${FEATURES}job-finder/`,
    areas: JOB_FINDER_AREAS,
    home: FEATURES,
    // Every screen folder sits right under the root.
    rootFiles: [],
    subfolders: Object.entries(JOB_FINDER_AREA_PARTS).flatMap(([area, parts]) =>
      parts.map((part) => `${area}/${part}`),
    ),
    withTests: false,
  },
  {
    root: "packages/job-finder/src/",
    areas: JOB_FINDER_CORE_AREAS,
    home: "packages/job-finder/src/",
    // The package's entry points and the made-up data its tests share.
    rootFiles: [
      "index.ts",
      "job-commands.ts",
      "tracker-commands.ts",
      "resume-record-identity.ts",
      "source-instruction-review.ts",
      "test-fixtures.ts",
    ],
    subfolders: [
      "assistant/tools",
      ...Object.entries(JOB_FINDER_CORE_PARTS).flatMap(([area, parts]) =>
        parts.map((part) => `${area}/${part}`),
      ),
    ],
    // Its tests check single rules (sends, identity, merging) from outside.
    withTests: true,
  },
  {
    root: "packages/db/src/job-store/",
    areas: JOB_STORE_AREAS,
    home: "packages/db/src/job-store/",
    // The package's entry points, opening the file, and what tests share.
    rootFiles: [
      "job-store.ts",
      "applications.ts",
      "open-job-store.ts",
      "repository.ts",
      "test-seeds.ts",
      "job-store.test.ts",
      "stored-json.test.ts",
    ],
    // Larger records are grouped by the work they support.
    subfolders: [
      "applications/history",
      "applications/preparation",
      "applications/queue",
      "applications/send-guards",
      "applications/submission-details",
      "applications/submissions",
      "job-sites/profiles",
      "job-sites/search",
      "jobs/duplicates",
      "jobs/fit",
      "jobs/found",
      "jobs/list",
      "jobs/review",
      "needs-you/answers/group",
      "needs-you/answers/reuse",
      "needs-you/answers/saved",
      "needs-you/questions/requests",
      "needs-you/questions/reuse",
      "schema/legacy-workspace",
      "schema/migrations",
      "schema/reconciliation",
      "schema/tables",
      "sends/ledger",
      "sends/pacing",
      "sends/records",
      "needs-you/answers",
      "needs-you/cards",
      "needs-you/employers",
      "needs-you/questions",
      "needs-you/workbench",
      "tracker/replies",
    ],
    withTests: true,
    // Its tests save with one folder and read with another.
    testsReachAnywhere: true,
    // Its stores' types are inferred, so TypeScript must be able to name
    // every type inside them from another package.
    typesMayStandAlone: true,
  },
  {
    root: "packages/browser-runtime/src/",
    areas: BROWSER_RUNTIME_AREAS,
    home: "packages/browser-runtime/src/",
    // The package's two entry points.
    rootFiles: ["index.ts", "apply-page-mechanics.ts"],
    subfolders: [
      "attachments/attach-file",
      "attachments/upload-ledger",
      "companion/dual-host",
      "companion/network",
      "companion/page",
      "companion/picker",
      "companion/runtime",
      "companion/tab",
      "controls/choose-option",
      "controls/closed-shadow",
      "controls/picker-state",
      "controls/present-control",
      "page/page-trace",
      "requests/mutation-response",
      "requests/page-press",
      "runtime/application-flow",
      "runtime/discovery",
      "runtime/chrome-session",
      "runtime/application-pages",
      "page-mechanics/observation",
      "page-mechanics/actions",
      "controls/choose-option/list-state",
      "controls/choose-option/selection",
      "sending/submission-hands",
    ],
    withTests: true,
    typesMayStandAlone: true,
  },
  {
    root: "packages/browser-agent/src/",
    areas: BROWSER_AGENT_AREAS,
    home: "packages/browser-agent/src/",
    rootFiles: ["index.ts"],
    // The two biggest jobs, by what the model or the app is doing.
    subfolders: [
      "apply/actions",
      "apply/answers",
      "apply/attachments",
      "apply/attempts",
      "apply/conversation",
      "apply/documents",
      "apply/facts",
      "apply/fill-fields",
      "apply/form-state",
      "apply/needs-you",
      "apply/observing",
      "apply/prompts",
      "apply/result",
      "apply/run",
      "apply/sends",
      "apply/tabs",
      "apply/timing",
      "apply/tools",
      "search/collect",
      "search/feeds",
      "search/feeds/providers",
      "search/fit",
      "search/html",
      "search/model",
      "search/paging",
      "search/read",
      "search/screen",
      "search/shared",
      "search/site-search",
    ],
    withTests: true,
    typesMayStandAlone: true,
  },
  {
    root: "apps/desktop/src/main/services/browser/",
    areas: DESKTOP_BROWSER_AREAS,
    home: "apps/desktop/src/main/services/browser/",
    // The browser window, how it is loaded, and Job Finder's use of it.
    rootFiles: [
      "embedded-browser.ts",
      "embedded-browser-runtime.ts",
      "load-embedded-browser.ts",
    ],
    subfolders: [
      "companion/relay",
      "embedded/waiting-memory",
      "embedded/automation",
      "embedded/page-lifecycle",
      "embedded/tab-management",
      "embedded/window",
      "embedded/application-forms",
    ],
    withTests: true,
    typesMayStandAlone: true,
  },
];

const areaOf = (place, file) => file.slice(place.root.length).split("/")[0];

function checkLayout(place, file) {
  const inside = file.slice(place.root.length);
  const parts = inside.split("/");
  const problems = [];
  if (!KEBAB_FILE.test(parts.at(-1).replace(".test-support.", ".")))
    problems.push(`${file}: file names are kebab-case .ts/.tsx`);
  const folder = parts.slice(0, -1).join("/");
  if (
    !(folder in place.areas) &&
    !place.subfolders.includes(folder) &&
    !place.rootFiles.includes(inside)
  )
    problems.push(`${file}: not in a folder of scripts/job-finder-areas.mjs`);
  return problems;
}

function checkImports(place, file, text) {
  if (place.testsReachAnywhere && isTest(file)) return [];
  if (place.rootFiles.includes(file.slice(place.root.length))) return [];
  const from = areaOf(place, file);
  const problems = [];
  for (const specifier of importsOf(text)) {
    const target = resolveImport(file, specifier);
    if (!target?.startsWith(place.home)) continue;
    if (!target.startsWith(place.root)) {
      problems.push(
        `${file}: imports another feature (${specifier}); share it from components/ or lib/`,
      );
      continue;
    }
    const to = areaOf(place, target);
    if (to === from || to === "shared") continue;
    if (isTest(file) && place.rootFiles.includes(`${to}.ts`)) continue;
    if (!place.areas[from]?.includes(to))
      problems.push(
        `${file}: ${from} may not use ${to}; move what both need to a folder both may use`,
      );
  }
  return problems;
}

function checkExports(place, file, text, index) {
  const problems = [];
  if (/^export\s+default\b/m.test(text))
    problems.push(`${file}: no default exports`);
  if (isTest(file) || /test-(fixtures|support)\.ts$/.test(file))
    return problems;
  const checked = place.typesMayStandAlone
    ? text.replace(/^export (?=interface|type)/gm, "")
    : text;
  for (const name of declaredExports(checked))
    if (!index.some((entry) => entry.file !== file && entry.words.has(name)))
      problems.push(`${file}: ${name} is exported but nothing else uses it`);
  return problems;
}

function checkPlace(place, rootDir, files, index) {
  const own = files.filter((file) => file.startsWith(place.root));
  const texts = new Map(
    own.map((file) => [file, readFileSync(path.join(rootDir, file), "utf8")]),
  );
  const production = new Map([...texts].filter(([file]) => !isTest(file)));
  const graph = importGraph(production);
  return [
    ...cyclesIn(graph).map(
      (cycle) =>
        `${shortestLoop(graph, cycle).join(" -> ")}: files import each other in a circle`,
    ),
    ...[...texts].flatMap(([file, text]) => [
      ...checkLayout(place, file),
      ...checkImports(place, file, text),
      ...checkExports(place, file, text, index),
    ]),
  ];
}

/** Every structure problem in Job Finder; empty when it conforms. */
export function checkJobFinderStructure(rootDir) {
  const files = sourceFiles(rootDir);
  return PLACES.flatMap((place) =>
    checkPlace(
      place,
      rootDir,
      files,
      identifierIndex(rootDir, files, { withTests: place.withTests }),
    ),
  );
}

if (isStartedDirectly(import.meta.url)) {
  const only = process.argv.slice(2);
  const problems = checkJobFinderStructure(
    path.resolve(import.meta.dirname, ".."),
  ).filter(
    (problem) =>
      !only.length ||
      only.some((area) =>
        PLACES.some((place) => problem.includes(`${place.root}${area}/`)),
      ),
  );
  reportStructure("Job Finder", problems);
}
