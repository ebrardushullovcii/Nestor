// What a test run may leave on this disk. A profile database is cloned, not
// copied; a run's temp folders go when it ends, or when the next run starts if
// it was killed; and after a few days old evidence shrinks to its words.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { isAlive, isWindows, tempRoot, workRoot } from "./common.mjs";
import { profileProvenance, provenanceName } from "./live-profile.mjs";

/** How long pictures, video, test databases and abandoned temp folders stay. */
export const KEEP_DAYS = 2;
/** The newest runs keep their pictures and video however old they are. */
export const KEEP_RUNS = 10;
/** A file with this name keeps the evidence folder it is in as it is. */
export const KEEP_FILE = "KEEP";

const keepMs = KEEP_DAYS * 24 * 60 * 60 * 1000;

/**
 * Copies a file. On the Mac the copy shares its disk blocks with the original
 * until either changes (an APFS clone), so a 460 MB profile database takes no
 * space. Node's own copy does not clone there, not even with COPYFILE_FICLONE.
 * A clone is not in memory yet, which made the app's first query a second
 * slower than after a copy, so it is read through once: the speed gates should
 * time the app, not the disk.
 */
export function cloneFile(from, to) {
  if (process.platform !== "darwin") {
    copyFileSync(from, to);
    return;
  }
  execFileSync("/bin/cp", ["-c", from, to]);
  const buffer = Buffer.allocUnsafe(8 * 1024 * 1024);
  const file = openSync(to, "r");
  try {
    while (readSync(file, buffer, 0, buffer.length, null) > 0);
  } finally {
    closeSync(file);
  }
}

const mine = new Set();
let watchingExit = false;

/**
 * A private temp folder for this process, removed when the process ends. Its
 * name holds the process ID, so the next run can tell when a run was killed.
 */
export function createRunDir(name) {
  const dir = mkdtempSync(
    path.join(tempRoot, `nestor-${name}-p${process.pid}-`),
  );
  mine.add(dir);
  // On Ctrl+C Playwright exits the process itself, so no finally block runs.
  if (!watchingExit) process.on("exit", () => mine.forEach(removeRunDir));
  watchingExit = true;
  return dir;
}

export function removeRunDir(dir) {
  mine.delete(dir);
  try {
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch {
    // Still open in a process that is shutting down; the next run clears it.
  }
}

/** Leaves a run's folder behind on purpose, for KEEP_DAYS. */
export function keepRunDir(dir) {
  mine.delete(dir);
  writeFileSync(path.join(dir, KEEP_FILE), "");
}

const RUN_DIR = /^nestor-.+-p(\d+)-[A-Za-z0-9]{6}$/;
// Folders that name no process: the QA launcher's, a reviewer's, and those from
// before createRunDir. No dots, because the launcher's lock is a folder too.
const UNOWNED_DIR = /^nestor-(?:dogfood|perf|agent-qa|review)-[^.]+$/;

/** When a folder or anything directly inside it last changed. */
function lastTouched(dir) {
  const changed = (file) =>
    lstatSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return Math.max(
    changed(dir),
    ...readdirSync(dir).map((name) => changed(path.join(dir, name))),
  );
}

/** Every command line now running. The app's processes name its data folder. */
export function runningCommands() {
  const options = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };
  return isWindows
    ? execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "(Get-CimInstance Win32_Process).CommandLine -join [char]10",
        ],
        { ...options, windowsHide: true },
      )
    : execFileSync("ps", ["-axww", "-o", "command="], options);
}

/** Removes the temp folders of runs that are over. Returns what it removed. */
export function sweepTemp({
  roots = [...new Set([tempRoot, os.tmpdir()])],
  now = Date.now(),
  commands = runningCommands,
} = {}) {
  const removed = [];
  for (const root of roots)
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const run = RUN_DIR.exec(entry.name);
      // A link is not a directory here, so nothing behind one is ever removed.
      if (!entry.isDirectory() || !(run || UNOWNED_DIR.test(entry.name)))
        continue;
      const dir = path.join(root, entry.name);
      try {
        const over =
          run &&
          !isAlive(Number(run[1])) &&
          !existsSync(path.join(dir, KEEP_FILE));
        if (!over && now - lastTouched(dir) < keepMs) continue;
        if (commands().includes(entry.name)) continue;
        rmSync(dir, { recursive: true, force: true });
        removed.push(dir);
      } catch {
        // Another user's, or gone meanwhile.
      }
    }
  return removed;
}

const PICTURE = /\.(?:png|jpe?g|mp4|webm)$/i;
const DATABASE = /\.sqlite(?:-wal|-shm)?$/;

function filesIn(dir, pattern) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .filter((name) => pattern.test(name))
    .map((name) => path.join(dir, name));
}

/**
 * Shrinks old evidence in the work folder. A dogfood run loses its pictures and
 * video but keeps its verdict, report and metrics. An instance's archived
 * databases go, and so does any data folder the test API marked synthetic. A
 * data folder without that mark may be the owner's and is never touched.
 */
export function trimEvidence({
  root = workRoot,
  now = Date.now(),
  commands = runningCommands,
} = {}) {
  const runs = [];
  const testData = [];
  const walk = (dir, depth) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    const has = (name) => entries.some((entry) => entry.name === name);
    // .git: somebody's checkout.
    if (has(KEEP_FILE) || has(".git")) return;
    if (has("verdict.json")) runs.push(dir);
    else if (
      path.basename(dir) === "final-data" ||
      (has(provenanceName) && profileProvenance(dir).kind === "synthetic")
    )
      testData.push(dir);
    else if (depth > 0)
      for (const entry of entries)
        if (entry.isDirectory() && entry.name !== "node_modules")
          walk(path.join(dir, entry.name), depth - 1);
  };
  if (existsSync(root)) walk(root, 5);

  const trimmed = runs
    .map((dir) => ({
      dir,
      at: lastTouched(dir),
      pictures: ["screenshots", "clips", "pdfs"].flatMap((name) =>
        filesIn(path.join(dir, name), PICTURE),
      ),
    }))
    .filter((run) => run.pictures.length > 0)
    .sort((a, b) => b.at - a.at)
    .slice(KEEP_RUNS)
    .filter((run) => now - run.at >= keepMs);
  for (const { dir, pictures } of trimmed) {
    for (const file of pictures) rmSync(file, { force: true });
    const report = path.join(dir, "report.md");
    if (existsSync(report))
      appendFileSync(
        report,
        `\n_Pictures and video cleared on ${new Date(now).toISOString().slice(0, 10)} to save space._\n`,
      );
  }

  const dropped = testData.filter((dir) => {
    if (now - lastTouched(dir) < keepMs || commands().includes(dir))
      return false;
    if (path.basename(dir) !== "final-data") {
      rmSync(dir, { recursive: true, force: true });
      return true;
    }
    const databases = filesIn(dir, DATABASE);
    for (const file of databases) rmSync(file, { force: true });
    return databases.length > 0;
  });
  return { runs: trimmed.map((run) => run.dir), testData: dropped };
}

/**
 * Clears what earlier runs left and returns a line saying so, or "" when there
 * was nothing. Never throws: tidying up must not stop a run.
 */
export function clearOldRuns() {
  try {
    // Asked for once, and only when something might go: slow on Windows.
    let running;
    const commands = () => (running ??= runningCommands());
    const temp = sweepTemp({ commands }).length;
    const { runs, testData } = trimEvidence({ commands });
    return temp + runs.length + testData.length > 0
      ? `Cleared after earlier runs: temp folders ${temp}, test databases ${testData.length}, runs cut back to their reports ${runs.length}.`
      : "";
  } catch (error) {
    return `Could not clear old test runs: ${error.message}`;
  }
}
