// `perf --soak`: hours of Job Finder work in one app session, to see whether
// memory creeps or spikes. Turns of a Daily run and of a search of every site
// with a new score for every saved job follow each other, each with a few
// applications and a person moving around the app. Scripted model, replica
// sites only.
import { appendFileSync, rmSync } from "node:fs";
import path from "node:path";
import { createRunDir, removeRunDir } from "./disk-use.mjs";
import {
  applyUrls,
  pickSites,
  startReplicaSites,
  syntheticResume,
} from "./perf-load.mjs";
import { startPerfModel } from "./perf-model.mjs";
import {
  countPages,
  heapUsage,
  mainHeapSnapshot,
  median,
  processTreeMemory,
  readMainStalls,
  rendererHeapSnapshot,
  sampleApp,
  snapshotSummary,
  watchMainStalls,
  workState,
} from "./perf-sample.mjs";

const SAMPLE_MS = 2000;
const TURN_LIMIT_MS = 20 * 60_000;
const SCREENS = [
  "Find jobs",
  "Home",
  "Shortlisted",
  "Needs you",
  "Applications",
];
// Distinct replica application forms before the addresses repeat.
const APPLY_POOL = 220;
const APPLY_PER_TURN = 10;

const startTurn = {
  // The Daily run searches, scores, shortlists, writes resumes and applies.
  // Its cap on sends leaves room for a few more each time.
  daily: async () => {
    const { sentToday } = await window.nestor.dailyRun.getState();
    await window.nestor.dailyRun.update({ dailySendCap: sentToday + 15 });
    await window.nestor.dailyRun.action({ action: "run_now" });
  },
  search: async () => {
    await window.nestor.jobs.run("start_search", {
      depth: "quick",
      postedWithin: "any",
      sites: { all: true, except: [] },
    });
    await window.nestor.jobs.run("rescore_saved_jobs", { scope: "found" });
  },
};

const readTurn = (page) =>
  page.evaluate(async () => {
    const { activeCycle, lastCycle, paused, pauseReason } =
      await window.nestor.dailyRun.getState();
    const cycle = activeCycle ?? lastCycle;
    return {
      dailyRunning: activeCycle !== null,
      daily: cycle
        ? `${cycle.status} ${cycle.phase}: ${cycle.foundCount} found, ${cycle.shortlistedCount} shortlisted, ${cycle.appliedCount} applied, ${cycle.sentCount} sent${cycle.error ? ` (${cycle.error.slice(0, 120)})` : ""}${paused ? ` paused: ${pauseReason}` : ""}`
        : "no run",
      fit: await window.nestor.jobs.run("fit_summary", { minFit: 60 }),
    };
  });

export async function measureSoak({
  minutes,
  jobs,
  sites,
  idleSeconds = 300,
  outDir,
  seed,
  appCopy,
  launch,
}) {
  const dataDir = createRunDir("perf-soak");
  const appDir = appCopy();
  const replica = await startReplicaSites(appDir);
  const model = await startPerfModel();
  const timelineFile = path.join(outDir, "soak-timeline.jsonl");
  const note = (kind, value) =>
    appendFileSync(
      timelineFile,
      `${JSON.stringify({ kind, at: Date.now(), ...value })}\n`,
    );
  let run;
  try {
    const seeded = await seed(dataDir, jobs, sites, {
      siteUrls: pickSites(replica.manifest, sites),
      resumeFile: syntheticResume(dataDir),
      applyUrls: applyUrls(replica.url, APPLY_POOL),
    });
    run = await launch(appDir, dataDir, { extraEnv: model.env });
    const { app, page } = run;
    const crashes = [];
    page.on("crash", () => crashes.push(`window at ${Date.now()}`));
    page.on("pageerror", (error) => crashes.push(String(error).slice(0, 200)));
    await countPages(app);
    await watchMainStalls(app);
    await page.waitForTimeout(10_000);
    // Heap by constructor at the start and the end: what stayed behind.
    const snapshot = async (name) => {
      const out = {};
      for (const [side, take, target] of [
        ["main", mainHeapSnapshot, app],
        ["window", rendererHeapSnapshot, page],
      ]) {
        const file = path.join(dataDir, `${side}-${name}.heapsnapshot`);
        await take(target, file);
        out[side] = await snapshotSummary(file);
        rmSync(file, { force: true });
      }
      return out;
    };
    const heaps = { start: await snapshot("start") };
    await page.waitForTimeout(20_000);
    const pid = app.process().pid;
    const reading = async () => {
      const [tree, sample] = [
        await processTreeMemory(pid),
        await sampleApp(app),
      ];
      return {
        at: Date.now(),
        mb: tree.privateWorkingSetMB,
        residentMB: tree.workingSetMB,
        byType: tree.byTypeMB,
        cpu: sample.cpuPercent,
        pages: sample.pagesMost,
      };
    };
    const idleBefore = await reading();
    const samples = [];
    let sampling = true;
    let samplerError = null;
    const sampler = (async () => {
      while (sampling) {
        const sample = await reading();
        samples.push(sample);
        note("memory", sample);
        await new Promise((resolve) => setTimeout(resolve, SAMPLE_MS));
      }
    })().catch((error) => {
      samplerError = error;
    });
    await page.evaluate(() =>
      window.nestor.jobs.run("patch_settings", {
        fields: { applicationAutomationMode: "autonomous_submit" },
        expected: { applicationAutomationMode: "confirm_before_submit" },
      }),
    );
    await page.evaluate(() =>
      window.nestor.dailyRun.update({ postedWithin: "any", minFit: 60 }),
    );
    const startedAt = Date.now();
    const turns = [];
    while (Date.now() - startedAt < minutes * 60_000 && !samplerError) {
      const kind = turns.length % 2 ? "search" : "daily";
      const from = turns.length * APPLY_PER_TURN;
      const ids = seeded.applyIds.slice(from, from + APPLY_PER_TURN);
      const turnAt = Date.now();
      const stallsBefore = (await readMainStalls(app)).length;
      const problems = [];
      await page
        .evaluate(startTurn[kind])
        .catch((error) => problems.push(String(error).slice(0, 300)));
      if (ids.length)
        await page
          .evaluate(
            (jobIds) =>
              window.nestor.jobFinder.applyJobs({
                selection: { ids: jobIds },
              }),
            ids,
          )
          .catch((error) => problems.push(String(error).slice(0, 300)));
      let finished = false;
      let state = null;
      for (let tick = 0; Date.now() - turnAt < TURN_LIMIT_MS; tick += 1) {
        if (tick % 6 === 0)
          await page
            .getByRole("button", {
              name: SCREENS[(tick / 6) % SCREENS.length],
              exact: true,
            })
            .first()
            .click({ timeout: 5000 })
            .catch(() => {});
        else await page.mouse.wheel(0, tick % 2 ? 500 : -500);
        await page.waitForTimeout(1000);
        if (tick % 10 !== 9) continue;
        state = await readTurn(page);
        const [search, apply] = await Promise.all([
          workState(page, "search"),
          workState(page, "apply"),
        ]);
        state.search = search.detail;
        state.apply = apply.detail;
        if (!state.dailyRunning && !search.running && !apply.running) {
          finished = true;
          break;
        }
      }
      // Work just done; the garbage collector gets a moment before the figure.
      await page.waitForTimeout(15_000);
      const during = samples.filter((s) => s.at >= turnAt);
      const stalls = (await readMainStalls(app)).slice(stallsBefore);
      const turn = {
        turn: turns.length + 1,
        kind,
        seconds: Math.round((Date.now() - turnAt) / 1000),
        finished,
        peakMB: Math.max(...during.map((s) => s.mb)),
        typicalMB: median(during.map((s) => s.mb)),
        afterMB: during.at(-1)?.mb ?? null,
        pagesMost: Math.max(...during.map((s) => s.pages)),
        stalls: stalls.length,
        longestStallMs: Math.max(0, ...stalls.map((s) => s.ms)),
        heap: await heapUsage(app, page),
        problems,
        state,
      };
      turns.push(turn);
      note("turn", turn);
      console.log(soakLine(turn));
    }
    const workedMinutes = Math.round((Date.now() - startedAt) / 60_000);
    await page.waitForTimeout(idleSeconds * 1000);
    sampling = false;
    await sampler;
    const idleAfter = await reading();
    // Read before the last snapshot, which stops the app for seconds itself.
    const stalls = await readMainStalls(app);
    heaps.end = await snapshot("end");
    const peak = samples.reduce((top, s) => (s.mb > top.mb ? s : top));
    return {
      minutes: workedMinutes,
      jobs,
      sites,
      turns,
      idleBefore,
      idleAfter,
      idleSeconds,
      peak,
      peakAtMinute: Math.round((peak.at - startedAt) / 60_000),
      heaps,
      crashes,
      samplerError: samplerError ? String(samplerError) : null,
      mainStalls: stalls.length,
      longestMainStallMs: Math.max(0, ...stalls.map((s) => s.ms)),
      modelCalls: { ...model.counts },
      timelineFile,
    };
  } finally {
    await run?.app.close().catch(() => {});
    await model.close();
    await replica.stop();
    removeRunDir(appDir);
    removeRunDir(dataDir);
  }
}

const soakLine = (t) =>
  `  ${t.turn} ${t.kind} ${t.seconds} s${t.finished ? "" : " (did not finish)"} | peak ${t.peakMB} MB, typical ${t.typicalMB}, after ${t.afterMB} | main heap ${t.heap.mainHeapMB}, window heap ${t.heap.rendererHeapMB} | most pages ${t.pagesMost} | stalls ${t.stalls}, longest ${t.longestStallMs} ms | daily ${t.state?.daily}; search ${t.state?.search}; apply ${t.state?.apply}; fit ${JSON.stringify(t.state?.fit)}${t.problems.length ? ` | problems: ${t.problems.join("; ")}` : ""}`;

export const printSoak = (r) =>
  [
    `\nSoak: ${r.minutes} minutes, ${r.turns.length} turns, ${r.jobs} jobs, ${r.sites} sites`,
    ...r.turns.map(soakLine),
    `  idle before ${r.idleBefore.mb} MB, peak ${r.peak.mb} MB at minute ${r.peakAtMinute} (${JSON.stringify(r.peak.byType)}), after ${Math.round(r.idleSeconds / 60)} idle minutes ${r.idleAfter.mb} MB (${JSON.stringify(r.idleAfter.byType)})`,
    ...["start", "end"].map(
      (at) =>
        `  heap ${at}: main ${r.heaps[at].main.totalMB} MB (${r.heaps[at].main.top?.slice(0, 6).join(", ")}); window ${r.heaps[at].window.totalMB} MB (${r.heaps[at].window.top?.slice(0, 6).join(", ")})`,
    ),
    `  main process: ${r.mainStalls} stalls over 100 ms, longest ${r.longestMainStallMs} ms`,
    `  crashes and page errors: ${r.crashes.length ? r.crashes.slice(0, 5).join("; ") : "none"}${r.samplerError ? `; sampling stopped: ${r.samplerError}` : ""}`,
    `  scripted model calls: ${JSON.stringify(r.modelCalls)}`,
    `  timeline: ${r.timelineFile}`,
  ].join("\n");
