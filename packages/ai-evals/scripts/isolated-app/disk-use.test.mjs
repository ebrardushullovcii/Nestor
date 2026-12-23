// Run: node --test packages/ai-evals/scripts/isolated-app/disk-use.test.mjs
// This code deletes folders on its own, so these tests are about what it leaves.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  cloneFile,
  KEEP_DAYS,
  KEEP_FILE,
  KEEP_RUNS,
  sweepTemp,
  trimEvidence,
} from "./disk-use.mjs";

const DAY = 24 * 60 * 60 * 1000;
const quiet = () => "";

function scratch(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "nestor-disk-use-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(file, text = "x") {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Makes a folder and everything in it look last changed `days` ago. */
function age(dir, days) {
  const at = new Date(Date.now() - days * DAY);
  for (const name of readdirSync(dir, { recursive: true }))
    utimesSync(path.join(dir, name), at, at);
  utimesSync(dir, at, at);
}

const old = KEEP_DAYS + 1;

test("cloneFile makes a separate file with the same contents", (t) => {
  const root = scratch(t);
  const from = path.join(root, "from.sqlite");
  const to = path.join(root, "to.sqlite");
  writeFileSync(from, "the person's data");

  cloneFile(from, to);
  writeFileSync(to, "changed by the run");

  assert.equal(readFileSync(from, "utf8"), "the person's data");
  assert.throws(() => cloneFile(path.join(root, "missing"), to));
});

test("a run's folders go when its process ends, except the ones it keeps", () => {
  const module = pathToFileURL(path.join(import.meta.dirname, "disk-use.mjs"));
  const script = `
    import { createRunDir, keepRunDir } from ${JSON.stringify(module.href)};
    const dirs = [createRunDir("exit-test"), createRunDir("exit-test")];
    keepRunDir(dirs[1]);
    process.stdout.write(JSON.stringify(dirs));
    process.exit(3);`;

  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { encoding: "utf8" },
  );

  assert.equal(result.status, 3, result.stderr);
  const [dropped, kept] = JSON.parse(result.stdout);
  assert.equal(existsSync(dropped), false);
  assert.deepEqual(readdirSync(kept), [KEEP_FILE]);
  rmSync(kept, { recursive: true });
});

test("sweepTemp removes only folders of runs that are over", (t) => {
  const root = scratch(t);
  const elsewhere = path.join(scratch(t), "profile");
  write(path.join(elsewhere, "job-finder.sqlite"));
  const ended = spawnSync(process.execPath, ["-e", ""]).pid;
  const make = (name, days = 0) => {
    write(path.join(root, name, "job-finder.sqlite"));
    if (days) age(path.join(root, name), days);
    return name;
  };
  const gone = [
    make(`nestor-dogfood-data-p${ended}-aaaaaa`),
    make("nestor-dogfood-data-bbbbbb", old),
    make("nestor-agent-qa-cccccc", old),
    make("nestor-review-opus", old),
  ];
  const kept = [
    make(`nestor-dogfood-data-p${process.pid}-dddddd`),
    make(`nestor-dogfood-app-p${ended}-eeeeee`), // an app still runs from it
    make("nestor-dogfood-data-ffffff"), // no owner in its name, but recent
    make("nestor-agent-qa-L1VzZXJz.lock", old),
    make("nestor-council-notes", old), // not made by a run
    make("somebody-else", old),
  ];
  const keptByName = make(`nestor-dogfood-data-p${ended}-gggggg`);
  writeFileSync(path.join(root, keptByName, KEEP_FILE), "");
  symlinkSync(elsewhere, path.join(root, "nestor-dogfood-live"), "junction");

  const removed = sweepTemp({
    roots: [root],
    commands: () => `Electron /tmp/nestor-dogfood-app-p${ended}-eeeeee`,
  });

  assert.deepEqual(
    removed.map((dir) => path.basename(dir)).sort(),
    gone.sort(),
  );
  assert.deepEqual(
    readdirSync(root).sort(),
    [...kept, keptByName, "nestor-dogfood-live"].sort(),
  );
  assert.equal(existsSync(path.join(elsewhere, "job-finder.sqlite")), true);
});

test("trimEvidence takes old pictures and leaves every word", (t) => {
  const root = scratch(t);
  const run = (name, days) => {
    const dir = path.join(root, "dogfood", name);
    write(path.join(dir, "verdict.json"), "{}");
    write(path.join(dir, "report.md"), "# Report\n");
    write(path.join(dir, "escapes.jsonl"));
    write(path.join(dir, "screenshots/home.png"));
    write(path.join(dir, "clips/smoothness.mp4"));
    write(path.join(dir, "clips/smoothness-metrics.json"));
    write(path.join(dir, "pdfs/01-page-1.png"));
    write(path.join(dir, "pdfs/01.txt"));
    age(dir, days);
    return dir;
  };
  const newest = Array.from({ length: KEEP_RUNS }, (_, i) =>
    run(`newest-${i}`, old),
  );
  const older = run("older", old + 1);
  const exempt = run("exempt", old + 1);
  writeFileSync(path.join(exempt, KEEP_FILE), "");
  age(exempt, old + 1);

  assert.deepEqual(trimEvidence({ root, commands: quiet }).runs, [older]);

  assert.deepEqual(
    readdirSync(older, { recursive: true })
      .filter((name) => path.extname(name))
      .map((name) => name.replaceAll("\\", "/"))
      .sort(),
    [
      "clips/smoothness-metrics.json",
      "escapes.jsonl",
      "pdfs/01.txt",
      "report.md",
      "verdict.json",
    ],
  );
  assert.match(
    readFileSync(path.join(older, "report.md"), "utf8"),
    /^# Report\n\n_Pictures and video cleared on \d{4}-\d\d-\d\d/u,
  );
  for (const dir of [...newest, exempt])
    assert.equal(existsSync(path.join(dir, "screenshots/home.png")), true, dir);
  // A trimmed run has no pictures left, so it is not one of the newest ten.
  assert.deepEqual(trimEvidence({ root, commands: quiet }).runs, []);
});

test("trimEvidence removes test databases and never a real profile", (t) => {
  const root = scratch(t);
  const data = (name, kind, days = old) => {
    const dir = path.join(root, name);
    write(path.join(dir, "job-finder.sqlite"));
    if (kind)
      write(
        path.join(dir, "nestor-profile-provenance.json"),
        JSON.stringify({ kind }),
      );
    age(dir, days);
    return dir;
  };
  const synthetic = data("lab/run-1/user", "synthetic");
  const archived = data("label/verify/final-data", null);
  write(path.join(archived, "rows.json"), "[]");
  age(archived, old);
  const kept = [
    data("lab/run-2/user", "synthetic", 0),
    data("lab/in-use/user", "synthetic"),
    data("copied-profile", null),
    data("owner-profile", "app_setup"),
    data("imported-profile", "unknown"),
    data("checkout/fixtures/user", "synthetic"),
  ];
  write(path.join(root, "checkout/.git"), "gitdir: elsewhere");

  const { testData } = trimEvidence({
    root,
    commands: () => `Electron --user-data-dir=${kept[1]}`,
  });

  assert.deepEqual(testData.sort(), [synthetic, archived].sort());
  assert.equal(existsSync(synthetic), false);
  assert.deepEqual(readdirSync(archived), ["rows.json"]);
  for (const dir of kept)
    assert.equal(existsSync(path.join(dir, "job-finder.sqlite")), true, dir);
});
