import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** What the Live Assistant and Job Finder structure checks share. */

export const KEBAB_FILE = /^[a-z0-9]+(-[a-z0-9]+)*(\.test)?\.tsx?$/;
const SOURCE = /\.(ts|tsx|mts|mjs)$/;

export const isTest = (file) => /\.test\.tsx?$/.test(file);

export function sourceFiles(rootDir) {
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

/** Exported names declared in a file (re-exports from other files are not declarations). */
export function declaredExports(text) {
  const names = [
    ...text.matchAll(
      /^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm,
    ),
  ].map((match) => match[1]);
  return names;
}

export function importsOf(text) {
  return [...text.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map(
    (match) => match[1],
  );
}

export function resolveImport(file, specifier) {
  if (specifier.startsWith("@renderer/"))
    return `apps/desktop/src/renderer/src/${specifier.slice("@renderer/".length)}`;
  if (specifier.startsWith("."))
    return path.posix.normalize(
      path.posix.join(path.posix.dirname(file), specifier),
    );
  return null;
}

/** The given files each of them imports, types included. */
export function importGraph(texts) {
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
export function cyclesIn(graph) {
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

export function shortestLoop(graph, cycle) {
  const loops = cycle.map((file) => loopFrom(graph, file));
  return loops.sort((a, b) => a.length - b.length)[0];
}

/** A file that only re-exports: naming a name there is not using it. */
const isBarrel = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
    .replace(/export[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .trim() === "";

/**
 * Each production file's identifiers; barrels don't count as users, and tests
 * only when asked.
 */
export function identifierIndex(rootDir, files, { withTests = false } = {}) {
  return files
    .filter((file) => withTests || !isTest(file))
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

/** Whether this script was started by itself, not imported. */
export function isStartedDirectly(moduleUrl) {
  try {
    return (
      realpathSync(fileURLToPath(moduleUrl)) ===
      realpathSync(process.argv[1] ?? "")
    );
  } catch {
    return false;
  }
}

/** Prints the problems and ends the process with the result. */
export function reportStructure(name, problems) {
  for (const problem of problems) console.error(`  - ${problem}`);
  console.log(
    problems.length === 0
      ? `${name} structure passed.`
      : `${name} structure FAILED (${problems.length}).`,
  );
  process.exit(problems.length === 0 ? 0 : 1);
}
