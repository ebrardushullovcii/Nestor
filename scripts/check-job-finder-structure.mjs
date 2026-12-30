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
import { JOB_FINDER_AREAS } from "./job-finder-areas.mjs";

/**
 * Job Finder's structure rules for the renderer, the part ESLint can't see:
 * one folder per screen or job, which folders may use which, no file circles
 * and nothing exported that no one uses. The same rules as Live Assistant's.
 */
const FEATURES = "apps/desktop/src/renderer/src/features/";
const ROOT = `${FEATURES}job-finder/`;

const areaOf = (file) => file.slice(ROOT.length).split("/")[0];

function checkLayout(file) {
  const parts = file.slice(ROOT.length).split("/");
  const problems = [];
  if (!KEBAB_FILE.test(parts.at(-1)))
    problems.push(`${file}: file names are kebab-case .ts/.tsx`);
  if (parts.length !== 2 || !(parts[0] in JOB_FINDER_AREAS))
    problems.push(`${file}: not in a folder of scripts/job-finder-areas.mjs`);
  return problems;
}

function checkImports(file, text) {
  const from = areaOf(file);
  const problems = [];
  for (const specifier of importsOf(text)) {
    const target = resolveImport(file, specifier);
    if (!target?.startsWith(FEATURES)) continue;
    if (!target.startsWith(ROOT)) {
      problems.push(
        `${file}: imports another feature (${specifier}); share it from components/ or lib/`,
      );
      continue;
    }
    const to = areaOf(target);
    if (to === from || to === "shared") continue;
    if (!JOB_FINDER_AREAS[from]?.includes(to))
      problems.push(
        `${file}: ${from} may not use ${to}; move what both need to a folder both may use`,
      );
  }
  return problems;
}

function checkExports(file, text, index) {
  const problems = [];
  if (/^export\s+default\b/m.test(text))
    problems.push(`${file}: no default exports`);
  if (isTest(file)) return problems;
  for (const name of declaredExports(text))
    if (!index.some((entry) => entry.file !== file && entry.words.has(name)))
      problems.push(`${file}: ${name} is exported but nothing else uses it`);
  return problems;
}

/** Every structure problem in Job Finder's screens; empty when they conform. */
export function checkJobFinderStructure(rootDir) {
  const files = sourceFiles(rootDir);
  const index = identifierIndex(rootDir, files);
  const own = files.filter((file) => file.startsWith(ROOT));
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
      ...checkLayout(file),
      ...checkImports(file, text),
      ...checkExports(file, text, index),
    ]),
  ];
}

if (isStartedDirectly(import.meta.url)) {
  const only = process.argv.slice(2);
  const problems = checkJobFinderStructure(
    path.resolve(import.meta.dirname, ".."),
  ).filter(
    (problem) =>
      !only.length || only.some((area) => problem.includes(`${ROOT}${area}/`)),
  );
  reportStructure("Job Finder", problems);
}
