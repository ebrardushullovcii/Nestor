import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { liveAssistantEntries } from "../eslint.live-assistant.mjs";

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
 * In the core, answering is five jobs of its own (ANSWERING).
 */
const JOBS = [
  "transcription",
  "answering",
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
    folders: pick(
      "transcription",
      "answering",
      "meeting",
      "popup",
      "hotkeys",
      "review",
    ),
  },
  {
    root: "apps/desktop/src/renderer/src/features/live-assistant",
    // Answering has two sides here: the questions and answers every screen
    // shows, and choosing a model. The rest is only on screen: the sidebar,
    // small shared helpers, the store, call setup and the schedule.
    folders: [
      ...JOBS.filter((name) => name !== "hotkeys" && name !== "answering"),
      "conversation",
      "models",
      "sidebar",
      "shell",
      "state",
      "setup",
      "schedule",
    ],
  },
];
const RETIRED = [
  "apps/desktop/src/renderer/src/features/live-assistant/capture",
  "apps/desktop/src/renderer/src/features/live-assistant/ask",
  "apps/desktop/src/renderer/src/features/live-assistant/history",
  "apps/desktop/src/main/services/live-assistant",
  "apps/desktop/src/main/routes/live-assistant.ts",
  "apps/desktop/src/main/setup/register-live-assistant-routes.ts",
  "packages/contracts/src/live-assistant.ts",
  "packages/contracts/src/interview-chat.ts",
  "packages/ai-providers/src/live-assistant.ts",
  "packages/db/src/live-assistant-repository.ts",
];
const LIVE_MAIN = "apps/desktop/src/main/live-assistant/";
const LIVE_UI = "apps/desktop/src/renderer/src/features/live-assistant/";
const LIVE_CONTRACTS = "packages/contracts/src/live-assistant/";
/**
 * Circles from before this check. Never add one or a file to one: move what
 * both files need into a file of its own. Remove here what you untangle.
 */
const KNOWN_CYCLES = [
  ["popup-place", "strip-menu", "popup-bounds"].map(
    (name) => `${LIVE_MAIN}popup/${name}.ts`,
  ),
  ["round-reminders", "live-assistant-host"].map(
    (name) => `${LIVE_MAIN}${name}.ts`,
  ),
  [
    "state/chat-commands.ts",
    "state/call-problem.ts",
    "state/apply-live-event.ts",
  ].map((name) => `${LIVE_UI}${name}`),
  ["conversation/answer-actions.tsx", "conversation/adjust-answer.tsx"].map(
    (name) => `${LIVE_UI}${name}`,
  ),
  ["setup/draft-job.tsx", "setup/call-details.tsx"].map(
    (name) => `${LIVE_UI}${name}`,
  ),
  [
    "state/use-navigation.ts",
    "sidebar/past-calls.tsx",
    "sidebar/round-list.tsx",
    "sidebar/job-list.tsx",
    "sidebar/workspace-navigation.tsx",
    "state/on-screen.ts",
    "state/use-call-workspace.ts",
  ].map((name) => `${LIVE_UI}${name}`),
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
const KEBAB_FILE = /^[a-z0-9]+(-[a-z0-9]+)*(\.test)?\.tsx?$/;
const CONTRACT_NAME = /^(Live|LIVE_|DesktopLiveAssistant)/;
const SOURCE = /\.(ts|tsx|mts|mjs)$/;

const isTest = (file) => /\.test\.tsx?$/.test(file);

function sourceFiles(rootDir) {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd: rootDir, encoding: "utf8" },
  )
    .split(/\r?\n/)
    .filter(
      (file) =>
        SOURCE.test(file) &&
        !file.includes("node_modules/") &&
        existsSync(path.join(rootDir, file)),
    );
}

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

/** Exported names declared in a file (re-exports from other files are not declarations). */
function declaredExports(text) {
  const names = [
    ...text.matchAll(
      /^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm,
    ),
  ].map((match) => match[1]);
  return names;
}

function importsOf(text) {
  return [...text.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map(
    (match) => match[1],
  );
}

function resolveImport(file, specifier) {
  if (specifier.startsWith("@renderer/"))
    return `apps/desktop/src/renderer/src/${specifier.slice("@renderer/".length)}`;
  if (specifier.startsWith("."))
    return path.posix.normalize(
      path.posix.join(path.posix.dirname(file), specifier),
    );
  return null;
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

/** The Live Assistant files each of them imports, types included. */
function importGraph(texts) {
  const graph = new Map();
  for (const [file, text] of texts) {
    const targets = importsOf(text).flatMap((specifier) => {
      const target = resolveImport(file, specifier);
      if (!target) return [];
      return [target, `${target}.ts`, `${target}.tsx`].filter(
        (name) => name !== file && texts.has(name),
      );
    });
    graph.set(file, new Set(targets));
  }
  return graph;
}

/** Everything that can be reached from a file by following its imports. */
function reachedFrom(graph, file) {
  const reached = new Set();
  const left = [...graph.get(file)];
  while (left.length) {
    const next = left.pop();
    if (reached.has(next)) continue;
    reached.add(next);
    left.push(...graph.get(next));
  }
  return reached;
}

/** Groups of files that import each other in a circle. */
function cyclesIn(graph) {
  const reach = new Map(
    [...graph.keys()].map((file) => [file, reachedFrom(graph, file)]),
  );
  const cycles = new Map();
  for (const [file, reached] of reach) {
    if (!reached.has(file)) continue;
    const group = [...reached].filter((other) => reach.get(other).has(file));
    cycles.set(group.sort().join(), group);
  }
  return [...cycles.values()];
}

/** The shortest way from a file back to itself. */
function loopFrom(graph, file) {
  const ways = [[file]];
  const seen = new Set();
  for (const way of ways)
    for (const next of graph.get(way.at(-1))) {
      if (next === file) return [...way, file];
      if (seen.has(next)) continue;
      seen.add(next);
      ways.push([...way, next]);
    }
  return [];
}

function shortestLoop(graph, cycle) {
  const loops = cycle.map((file) => loopFrom(graph, file));
  return loops.sort((a, b) => a.length - b.length)[0];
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

/** A file that only re-exports: naming a name there is not using it. */
const isBarrel = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
    .replace(/export[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .trim() === "";

/** Each production file's identifiers; tests and barrels don't count as users. */
function identifierIndex(rootDir, files) {
  return files
    .filter((file) => !isTest(file))
    .map((file) => ({
      file,
      text: readFileSync(path.join(rootDir, file), "utf8"),
    }))
    .filter((entry) => !isBarrel(entry.text))
    .map((entry) => ({
      file: entry.file,
      words: new Set(entry.text.match(/[A-Za-z_$][\w$]*/g)),
    }));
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

const invokedDirectly = (() => {
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) ===
      realpathSync(process.argv[1] ?? "")
    );
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  const problems = checkLiveAssistantStructure(
    path.resolve(import.meta.dirname, ".."),
  );
  for (const problem of problems) console.error(`  - ${problem}`);
  console.log(
    problems.length === 0
      ? "Live Assistant structure passed."
      : `Live Assistant structure FAILED (${problems.length}).`,
  );
  process.exit(problems.length === 0 ? 0 : 1);
}
