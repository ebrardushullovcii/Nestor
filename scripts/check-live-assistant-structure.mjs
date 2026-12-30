import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { liveAssistantEntries } from "../eslint.live-assistant.mjs";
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

/**
 * Live Assistant's structure rules (docs/plans/live-assistant-rebuild.md §12),
 * the part ESLint can't see: where files live and what they're called, that
 * nothing exports by default or exports what no one uses, that files don't
 * import each other in a circle, and that the renderer feature neither reaches
 * into nor is reached from other features.
 */

/**
 * One folder per job, named the same in every layer that has code for it, so
 * work on a job opens the same folder in the core, main and the renderer. A
 * layer's root holds only its wiring (composition, IPC, events, the page) and
 * the few helpers that all its folders use.
 * Answering is several jobs, which differ by layer: ANSWERING in the core.
 */
const JOBS = [
  "transcription",
  "session",
  "prep",
  "meeting",
  "popup",
  "hotkeys",
  "review",
  "settings",
];
/** From what they said to the answer, in the order the core uses them. */
const ANSWERING = ["language", "pictures", "prompt", "answers", "questions"];
const pick = (...names) => {
  const unknown = names.filter((name) => !JOBS.includes(name));
  if (unknown.length) throw new Error(`Not a Live Assistant job: ${unknown}`);
  return names;
};
const AREAS = [
  { root: "packages/contracts/src/live-assistant", folders: [] },
  {
    root: "packages/live-assistant/src",
    folders: [
      ...ANSWERING,
      ...pick("transcription", "session", "prep", "review", "settings"),
    ],
  },
  { root: "packages/ai-providers/src/live-assistant", folders: [] },
  { root: "packages/db/src/live-assistant", folders: [] },
  {
    root: "apps/desktop/src/main/live-assistant",
    // `models` chooses and connects the AI, `jobs` is everything from Job
    // Finder, and `windows` is what goes for all of Nestor's windows.
    folders: [
      ...pick("transcription", "meeting", "popup", "hotkeys"),
      "pictures",
      "models",
      "jobs",
      "windows",
    ],
  },
  {
    root: "apps/desktop/src/renderer/src/features/live-assistant",
    // Answering is four parts here: the chat with its answers, the questions
    // heard in the call, the box to ask in, and choosing a model. The rest is
    // only on screen: the sidebar with its page, what a call still needs, small
    // shared helpers, the store, call setup and the schedule.
    folders: [
      ...JOBS.filter((name) => name !== "hotkeys"),
      "chat",
      "questions",
      "ask",
      "models",
      "readiness",
      "shared",
      "workspace",
      "state",
      "setup",
      "schedule",
    ],
  },
];
const RETIRED = [
  "apps/desktop/src/renderer/src/features/live-assistant/capture",
  "apps/desktop/src/renderer/src/features/live-assistant/history",
  "apps/desktop/src/main/services/live-assistant",
  "apps/desktop/src/main/routes/live-assistant.ts",
  "apps/desktop/src/main/setup/register-live-assistant-routes.ts",
  "packages/contracts/src/live-assistant.ts",
  "packages/contracts/src/interview-chat.ts",
  "packages/ai-providers/src/live-assistant.ts",
  "packages/db/src/live-assistant-repository.ts",
];
const LIVE_UI = "apps/desktop/src/renderer/src/features/live-assistant/";
const LIVE_CONTRACTS = "packages/contracts/src/live-assistant/";
/**
 * Circles from before this check. Never add one or a file to one: move what
 * both files need into a file of its own. Remove here what you untangle.
 */
const KNOWN_CYCLES = [
  [
    "suggestion",
    "sound",
    "history",
    "plans",
    "commands",
    "diagnostics",
    "events",
    "session",
    "interview",
    "coaching",
  ].map((name) => `${LIVE_CONTRACTS}${name}.ts`),
];
const RENDERER_FEATURES = "apps/desktop/src/renderer/src/features/";
const CONTRACT_NAME = /^(Live|LIVE_|DesktopLiveAssistant)/;
function liveAssistantFiles(files) {
  return files.filter(
    (file) =>
      liveAssistantEntries.includes(file) ||
      AREAS.some((area) => file.startsWith(`${area.root}/`)),
  );
}

function checkLayout(file) {
  const area = AREAS.find((entry) => file.startsWith(`${entry.root}/`));
  const parts = area
    ? file.slice(area.root.length + 1).split("/")
    : [path.basename(file)];
  const problems = [];
  if (!KEBAB_FILE.test(parts.at(-1)))
    problems.push(`${file}: file names are kebab-case .ts/.tsx`);
  if (
    parts.length > 2 ||
    (parts.length === 2 && !area.folders.includes(parts[0]))
  )
    problems.push(
      `${file}: not in a declared folder (${area?.folders.join(", ") || "none"})`,
    );
  return problems;
}

function checkRendererBoundary(file, text) {
  const problems = [];
  const insideFeature = file.startsWith(LIVE_UI);
  for (const specifier of importsOf(text)) {
    const target = resolveImport(file, specifier);
    if (!target?.startsWith(RENDERER_FEATURES)) continue;
    const targetIsLive = target.startsWith(LIVE_UI);
    if (insideFeature && !targetIsLive)
      problems.push(
        `${file}: imports another feature (${specifier}); share it from components/ or lib/`,
      );
    if (!insideFeature && targetIsLive && file.includes("/features/"))
      problems.push(`${file}: imports Live Assistant internals (${specifier})`);
  }
  return problems;
}

function checkCycles(rootDir, files) {
  const production = files.filter((file) => !isTest(file));
  const texts = new Map(
    production.map((file) => [
      file,
      readFileSync(path.join(rootDir, file), "utf8"),
    ]),
  );
  const graph = importGraph(texts);
  const cycles = cyclesIn(graph);
  const problems = cycles
    .filter(
      (cycle) =>
        !KNOWN_CYCLES.some((known) =>
          cycle.every((file) => known.includes(file)),
        ),
    )
    .map(
      (cycle) =>
        `${shortestLoop(graph, cycle).join(" -> ")}: files import each other in a circle`,
    );
  const inCycle = new Set(cycles.flat());
  for (const file of KNOWN_CYCLES.flat())
    if (!inCycle.has(file))
      problems.push(
        `${file}: no longer in a circle; remove it from KNOWN_CYCLES`,
      );
  return problems;
}

function checkExports(file, text, index) {
  const problems = [];
  if (/^export\s+default\b/m.test(text))
    problems.push(`${file}: no default exports`);
  if (isTest(file)) return problems;
  for (const name of declaredExports(text)) {
    if (file.startsWith("packages/contracts/") && !CONTRACT_NAME.test(name))
      problems.push(
        `${file}: contract export ${name} must start with Live, LIVE_ or DesktopLiveAssistant`,
      );
    if (!index.some((entry) => entry.file !== file && entry.words.has(name)))
      problems.push(`${file}: ${name} is exported but nothing else uses it`);
  }
  return problems;
}

function checkRetired(rootDir, files) {
  const problems = RETIRED.filter((entry) =>
    existsSync(path.join(rootDir, entry)),
  ).map((entry) => `${entry}: retired location`);
  for (const file of files)
    if (
      /^(apps\/desktop\/src|packages\/[^/]+\/src)\//.test(file) &&
      path.basename(file).startsWith("interview-")
    )
      problems.push(
        `${file}: "interview-" names are retired; use live-assistant naming`,
      );
  return problems;
}

/** Every structure problem in Live Assistant code; empty when it conforms. */
export function checkLiveAssistantStructure(rootDir) {
  const files = sourceFiles(rootDir);
  const index = identifierIndex(rootDir, files);
  const liveFiles = liveAssistantFiles(files);
  const problems = [
    ...checkRetired(rootDir, files),
    ...checkCycles(rootDir, liveFiles),
  ];
  for (const file of liveFiles) {
    const text = readFileSync(path.join(rootDir, file), "utf8");
    problems.push(...checkLayout(file), ...checkExports(file, text, index));
  }
  for (const file of files.filter((entry) =>
    entry.startsWith(RENDERER_FEATURES),
  ))
    problems.push(
      ...checkRendererBoundary(
        file,
        readFileSync(path.join(rootDir, file), "utf8"),
      ),
    );
  return problems;
}

if (isStartedDirectly(import.meta.url))
  reportStructure(
    "Live Assistant",
    checkLiveAssistantStructure(path.resolve(import.meta.dirname, "..")),
  );
