#!/usr/bin/env node
// `pnpm dogfood`: automated whole-app verification gate for Nestor Desktop.
// Exercises active background load, permanent UI/state invariants, worst-case
// geometry, optional 30fps smoothness clip, and optional live-AI output audit.
// Exits non-zero (1) on ANY failing gate and writes `<out>/verdict.json` +
// `<out>/report.md` (consumed by `pnpm desktop:install`).
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  checkout,
  desktopDir,
  git,
  loadAiEnv,
  requireDesktop,
  tempRoot,
  workRoot,
} from "./common.mjs";
import {
  DOGFOOD_INVARIANT_IDS,
  DOGFOOD_STATUSES,
  runGateA_ActiveLoad,
  runGateB_ControlCrawler,
  runGateC_GeometryVisual,
  runGateD_SmoothnessClip,
  runGateE_OutputAudit,
} from "./dogfood-invariants.mjs";
import { pickSites, startReplicaSites } from "./perf-load.mjs";
import { startPerfModel } from "./perf-model.mjs";

const HELP = `dogfood: automated whole-app verification gate for Nestor Desktop

Usage:
  pnpm dogfood --quick [--out <dir>] [--app-dir <path>]
  pnpm dogfood --full [--data <real-profile-dir>] [--live-ai] [--video] [--minutes 5] [--out <dir>] [--app-dir <path>]

Modes:
  --quick             Fast automated gate on worst-case kitchen-sink seed + active replica load
  --full              Full pre-install gate (uses --data clone when provided, else kitchen-sink seed)

Options:
  --data <dir>        Safe private clone of a real profile data folder (VACUUM INTO snapshot;
                      network stays blocked and synthetic mutations are disabled)
  --load              Enable active background Search/Fit/Resume load (on by default)
  --live-ai           Use configured live AI provider (.env) and run Gate E PDF copy audit
  --video             Record 8-12s 30fps smoothness clip (Gate D) into <out>/clips/
  --minutes <n>       Active-load duration budget in minutes for --full (default 5)
  --out <dir>         Output directory for verdict.json, report.md, screenshots, clips
                      (default <workRoot>/dogfood/dogfood-<timestamp>-<sha>)
  --app-dir <path>    Path to built apps/desktop/out directory (default apps/desktop/out)
  --keep              Keep temporary cloned/seeded data directory for debugging
  -h, --help          Show this help text
`;

export function parseDogfoodArgs(argv = []) {
  const options = {
    mode: null,
    data: null,
    load: true,
    liveAi: false,
    video: false,
    minutes: 5,
    out: null,
    appDir: null,
    keep: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    const takeValue = () => {
      const next = argv[++i];
      if (!next || next.startsWith("-")) {
        throw new Error(`${arg} requires a value`);
      }
      return next;
    };
    if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "--quick") options.mode = "quick";
    else if (arg === "--full") options.mode = "full";
    else if (arg === "--load") options.load = true;
    else if (arg === "--live-ai") options.liveAi = true;
    else if (arg === "--video") options.video = true;
    else if (arg === "--keep") options.keep = true;
    else if (arg === "--data") options.data = path.resolve(takeValue());
    else if (arg === "--out") options.out = path.resolve(takeValue());
    else if (arg === "--app-dir") options.appDir = path.resolve(takeValue());
    else if (arg === "--minutes") {
      const n = Number(takeValue());
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("--minutes requires a positive number");
      }
      options.minutes = n;
    } else if (arg.startsWith("--data=")) {
      options.data = path.resolve(arg.slice("--data=".length));
    } else if (arg.startsWith("--out=")) {
      options.out = path.resolve(arg.slice("--out=".length));
    } else if (arg.startsWith("--app-dir=")) {
      options.appDir = path.resolve(arg.slice("--app-dir=".length));
    } else if (arg.startsWith("--minutes=")) {
      const n = Number(arg.slice("--minutes=".length));
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("--minutes requires a positive number");
      }
      options.minutes = n;
    } else {
      throw new Error(`Unknown option: ${arg}\n\n${HELP}`);
    }
  }

  if (!options.help && !options.mode) {
    options.mode = options.data || options.video || options.liveAi ? "full" : "quick";
  }

  return options;
}

/**
 * Safely clones a real profile directory into a private temp directory.
 * Uses SQLite `VACUUM INTO` for `job-finder.sqlite` so live WAL files are
 * snapshotted cleanly without mutating or locking the source profile.
 */
export function cloneProfileDataDir(sourceDir, targetDir) {
  if (!existsSync(sourceDir)) {
    throw new Error(`--data directory does not exist: ${sourceDir}`);
  }
  mkdirSync(targetDir, { recursive: true });
  cpSync(sourceDir, targetDir, {
    recursive: true,
    filter: (source) => {
      const rel = source.slice(sourceDir.length);
      if (
        /[\\/](?:Code Cache|Main Code Cache|GPUCache|Dawn\w*Cache|Cache|Crashpad|SingletonLock|SingletonCookie|SingletonSocket|lockfile)(?:$|[\\/])/iu.test(
          rel,
        )
      ) {
        return false;
      }
      if (/job-finder\.sqlite(?:-wal|-shm|-journal)?$/iu.test(rel)) {
        return false;
      }
      return true;
    },
  });

  const srcSqlite = path.join(sourceDir, "job-finder.sqlite");
  const dstSqlite = path.join(targetDir, "job-finder.sqlite");
  if (existsSync(srcSqlite)) {
    rmSync(dstSqlite, { force: true });
    let vacuumed = false;
    try {
      const db = new DatabaseSync(srcSqlite, { readOnly: true });
      try {
        const escaped = dstSqlite.replaceAll("'", "''");
        db.exec(`VACUUM INTO '${escaped}'`);
        vacuumed = existsSync(dstSqlite);
      } finally {
        db.close();
      }
    } catch {
      /* Fall back to direct file copy below if read-only VACUUM fails */
    }
    if (!vacuumed) {
      copyFileSync(srcSqlite, dstSqlite);
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(`${srcSqlite}${suffix}`)) {
          copyFileSync(`${srcSqlite}${suffix}`, `${dstSqlite}${suffix}`);
        }
      }
    }
  }

  return {
    clonedFrom: sourceDir,
    dbBytes: existsSync(dstSqlite) ? statSync(dstSqlite).size : 0,
  };
}

function createIsolatedAppCopy(sourceOutDir) {
  const resolvedOut = sourceOutDir ?? path.join(desktopDir, "out");
  if (!existsSync(path.join(resolvedOut, "main"))) {
    throw new Error(
      `No built desktop app at ${resolvedOut}. Run pnpm --filter @nestor/desktop build first (or pass --app-dir <path>).`,
    );
  }
  const dir = mkdtempSync(path.join(tempRoot, "nestor-dogfood-app-"));
  cpSync(resolvedOut, path.join(dir, "out"), { recursive: true });
  // Locate matching package.json & node_modules relative to sourceOutDir when using another worktree
  const candidateDesktop = path.resolve(resolvedOut, "..");
  const pkgSrc = existsSync(path.join(candidateDesktop, "package.json"))
    ? path.join(candidateDesktop, "package.json")
    : path.join(desktopDir, "package.json");
  const nmSrc = existsSync(path.join(candidateDesktop, "node_modules"))
    ? path.join(candidateDesktop, "node_modules")
    : path.join(desktopDir, "node_modules");
  cpSync(pkgSrc, path.join(dir, "package.json"));
  symlinkSync(nmSrc, path.join(dir, "node_modules"), "junction");
  return dir;
}

async function seedKitchenSink(dataDir, { siteUrls, resumeFile }) {
  const { createServer } = requireDesktop("vite");
  const src = (dir) => path.join(checkout, "packages", dir, "src");
  const server = await createServer({
    root: checkout,
    logLevel: "silent",
    server: { middlewareMode: true },
    appType: "custom",
    resolve: {
      alias: [
        {
          find: "@nestor/contracts",
          replacement: path.join(src("contracts"), "index.ts"),
        },
        {
          find: /^@nestor\/db\/job-store$/,
          replacement: path.join(src("db"), "job-store/job-store.ts"),
        },
        {
          find: /^@nestor\/db\/applications$/,
          replacement: path.join(src("db"), "job-store/applications.ts"),
        },
        {
          find: /^@nestor\/db$/,
          replacement: path.join(src("db"), "index.ts"),
        },
      ],
    },
  });
  try {
    const { seedDogfoodWorkspace } = await server.ssrLoadModule(
      path.join(import.meta.dirname, "dogfood-seed.ts"),
    );
    return await seedDogfoodWorkspace({
      file: path.join(dataDir, "job-finder.sqlite"),
      siteUrls,
      resumeFile,
    });
  } finally {
    await server.close();
  }
}

function buildLaunchEnv(appDir, dataDir, { liveAi, modelEnv }) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /(API_KEY|TOKEN|SECRET|PASSWORD)$/.test(key) ||
      key.startsWith("NESTOR_") ||
      [
        "NODE_OPTIONS",
        "ELECTRON_RUN_AS_NODE",
        "ELECTRON_RENDERER_URL",
      ].includes(key)
    ) {
      delete env[key];
    }
  }

  const aiEnv = liveAi ? loadAiEnv().loaded : (modelEnv ?? {});

  // DATA SAFETY: `pnpm dogfood` NEVER enables live web networking on a disposable
  // clone or synthetic workspace. `instance-patch.cjs` enforces `"replica"` by
  // cancelling ALL non-loopback requests (GET and non-GET alike).
  return {
    ...env,
    ...aiEnv,
    NESTOR_USER_DATA_DIR: dataDir,
    NESTOR_BROWSER_HOST: "embedded",
    NESTOR_VERIFY_NET: "replica",
    NESTOR_VERIFY_STATE: mkdtempSync(path.join(appDir, "state-")),
    NESTOR_VERIFY_EVIDENCE: mkdtempSync(path.join(appDir, "evidence-")),
  };
}

function summarizeGateStatuses(gates) {
  const summary = Object.fromEntries(DOGFOOD_STATUSES.map((s) => [s, 0]));
  for (const g of gates) {
    const status = DOGFOOD_STATUSES.includes(g.status)
      ? g.status
      : g.pass
        ? "PASS"
        : "FAIL";
    summary[status] += 1;
  }
  return summary;
}

function formatStatusCell(g) {
  const status = g.status ?? (g.pass ? "PASS" : "FAIL");
  if (status === "FAIL" || status === "HARNESS_ERROR") return `**${status}**`;
  if (status === "UNEXERCISED" || status === "INCONCLUSIVE") {
    return g.required === false ? `${status} (optional)` : `**${status}**`;
  }
  return status;
}

function renderReportMarkdown(verdict) {
  const s = verdict.summary ?? summarizeGateStatuses(verdict.gates);
  const lines = [
    `# Nestor Dogfood Verdict — ${verdict.passed ? "PASS" : "FAIL"}`,
    "",
    `- **Commit SHA:** \`${verdict.sha}\` (dirty: \`${verdict.dirty}\`)`,
    `- **Mode:** \`${verdict.mode}\` | **Network:** \`${verdict.network}\``,
    `- **Host:** \`${verdict.host}\` (\`${verdict.platform}\`)`,
    `- **Data:** \`${verdict.dataKind}\` (DB: ${Math.round((verdict.dbBytes / (1024 * 1024)) * 100) / 100} MB)`,
    `- **AI Mode:** \`${verdict.aiMode}\` | **Active Load:** \`${verdict.loadOn}\``,
    `- **Window:** ${verdict.startedAt} → ${verdict.finishedAt}`,
    `- **Counts:** PASS=${s.PASS}, FAIL=${s.FAIL}, UNEXERCISED=${s.UNEXERCISED}, INCONCLUSIVE=${s.INCONCLUSIVE}, HARNESS_ERROR=${s.HARNESS_ERROR} (registered: ${DOGFOOD_INVARIANT_IDS.length})`,
    "",
    "## Gate Results",
    "",
    "| Gate | Invariant | Bug | Status | Threshold | Detail |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const g of verdict.gates) {
    lines.push(
      `| ${g.gate ?? "?"} | \`${g.id}\` | ${g.bugRef ?? ""} | ${formatStatusCell(g)} | ${String(g.threshold ?? "").replaceAll("|", "\\|")} | ${String(g.detail ?? "").replaceAll("|", "\\|")} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export async function runDogfood(argv = process.argv.slice(2)) {
  const options = parseDogfoodArgs(argv);
  if (options.help) {
    process.stdout.write(HELP);
    return { exitCode: 0, verdict: null };
  }

  const runStartedAtMs = Date.now();
  const startedAt = new Date(runStartedAtMs).toISOString();
  const sha = git(["rev-parse", "HEAD"]) || "unknown";
  const dirty = Boolean(git(["status", "--porcelain"]));
  const shortSha = sha.slice(0, 9);
  const stamp = startedAt.replace(/[:.]/g, "-");
  const outDir =
    options.out ??
    path.join(workRoot, "dogfood", `dogfood-${stamp}-${shortSha}`);
  const screenshotsDir = path.join(outDir, "screenshots");
  const clipsDir = path.join(outDir, "clips");
  mkdirSync(screenshotsDir, { recursive: true });

  const isRealData = Boolean(options.data);
  const dataDir = mkdtempSync(path.join(tempRoot, "nestor-dogfood-data-"));
  const appDir = createIsolatedAppCopy(options.appDir);

  let replica = null;
  let model = null;
  let app = null;
  const gates = [];
  const rendererErrors = { pageErrors: [], consoleErrors: [] };
  let dbBytes = 0;

  try {
    let seedInfo = null;
    if (isRealData) {
      const cloned = cloneProfileDataDir(options.data, dataDir);
      dbBytes = cloned.dbBytes;
    } else {
      replica = await startReplicaSites(appDir);
      if (!options.liveAi) {
        model = await startPerfModel();
      }
      const resumeFile = path.join(dataDir, "riley-okafor-resume.pdf");
      copyFileSync(
        path.join(
          desktopDir,
          "test-fixtures/job-finder/resume-import-personas/priya-raman.pdf",
        ),
        resumeFile,
      );
      seedInfo = await seedKitchenSink(dataDir, {
        siteUrls: pickSites(replica.manifest, 18),
        resumeFile,
      });
      const sqlitePath = path.join(dataDir, "job-finder.sqlite");
      dbBytes = existsSync(sqlitePath) ? statSync(sqlitePath).size : 0;
    }

    const { _electron } = requireDesktop("playwright");
    app = await _electron.launch({
      executablePath: requireDesktop("electron"),
      args: ["-r", path.join(import.meta.dirname, "instance-patch.cjs"), appDir],
      cwd: desktopDir,
      env: buildLaunchEnv(appDir, dataDir, {
        liveAi: options.liveAi,
        modelEnv: model?.env,
      }),
      timeout: 60_000,
    });

    const page = await app.firstWindow();
    page.on("pageerror", (error) => {
      rendererErrors.pageErrors.push(
        error instanceof Error ? error.message : String(error),
      );
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        rendererErrors.consoleErrors.push(msg.text().slice(0, 300));
      }
    });

    await page.waitForLoadState("domcontentloaded");
    await page.waitForFunction(
      () =>
        Boolean(window.nestor?.jobFinder) &&
        (performance.getEntriesByName("job-finder:shell:mounted").length > 0 ||
          Boolean(document.querySelector("nav"))),
      null,
      { timeout: 60_000 },
    );

    // Save a Cover Letter on Shortlisted Job 1 so all 4 banners are active simultaneously!
    if (seedInfo?.kitchenSinkJobId) {
      await page
        .evaluate(async (jobId) => {
          await window.nestor?.jobFinder?.saveJobCoverLetter?.({
            jobId,
            text: "Dear Aurora Systems hiring team,\n\nI have led local-first Electron and SQLite desktop systems at Northwind Studio and would love to bring that performance craft to your Staff Platform Engineer role.\n\nBest,\nRiley Okafor",
          });
        }, seedInfo.kitchenSinkJobId)
        .catch(() => {});
    }

    // Gate A — Active-Load Responsiveness, Disk I/O & Dropdown Stability
    gates.push(
      ...(await runGateA_ActiveLoad({
        app,
        page,
        mode: options.mode,
        minutes: options.minutes,
        isSyntheticSeed: !isRealData,
        rendererErrors,
        screenshotsDir,
      })),
    );

    // Gate B — Dead-Control, Isolation & State-Persistence Crawler
    gates.push(
      ...(await runGateB_ControlCrawler({
        app,
        page,
        isSyntheticSeed: !isRealData,
        seedInfo,
        screenshotsDir,
      })),
    );

    // Gate C — Worst-Case Geometry & Visual Invariants
    gates.push(
      ...(await runGateC_GeometryVisual({
        app,
        page,
        isSyntheticSeed: !isRealData,
        screenshotsDir,
      })),
    );

    // Gate D — Short 30fps Smoothness Video Clip (--video)
    if (options.video) {
      gates.push(
        ...(await runGateD_SmoothnessClip({
          app,
          page,
          clipsDir,
          durationSeconds: 10,
        })),
      );
    }

    // Gate E — Real Output & Copy Audit (--live-ai)
    if (options.liveAi) {
      gates.push(
        ...(await runGateE_OutputAudit({
          dataDir,
          outDir,
          runStartedAtMs,
        })),
      );
    }
  } catch (error) {
    gates.push({
      id: "dogfood_harness_runtime",
      bugRef: "harness",
      gate: "0",
      status: "HARNESS_ERROR",
      pass: false,
      required: true,
      metric: null,
      threshold: "dogfood harness completes without uncaught error",
      detail: error instanceof Error ? error.stack || error.message : String(error),
      evidence: null,
    });
  } finally {
    await app?.close().catch(() => {});
    await model?.close().catch(() => {});
    await replica?.stop().catch(() => {});
    rmSync(appDir, { recursive: true, force: true });
    if (options.keep) {
      process.stdout.write(`Kept dogfood data dir: ${dataDir}\n`);
    } else {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }

  const finishedAt = new Date().toISOString();
  const summary = summarizeGateStatuses(gates);
  const blockingGates = gates.filter(
    (g) => g.status !== "PASS" && !(g.required === false && g.status === "UNEXERCISED"),
  );
  const passed = gates.length > 0 && blockingGates.length === 0;
  const verdict = {
    sha,
    dirty,
    mode: options.mode,
    network: "block",
    host: os.hostname(),
    platform: process.platform,
    dataKind: isRealData ? "real_profile_clone" : "synthetic_kitchen_sink",
    dbBytes,
    aiMode: options.liveAi ? "live" : "scripted",
    loadOn: options.load,
    passed,
    summary,
    rendererErrors: {
      pageErrorCount: rendererErrors.pageErrors.length,
      consoleErrorCount: rendererErrors.consoleErrors.length,
      pageErrors: rendererErrors.pageErrors.slice(0, 20),
      consoleErrors: rendererErrors.consoleErrors.slice(0, 20),
    },
    startedAt,
    finishedAt,
    gates,
  };

  const verdictPath = path.join(outDir, "verdict.json");
  const reportPath = path.join(outDir, "report.md");
  writeFileSync(verdictPath, JSON.stringify(verdict, null, 2), "utf8");
  writeFileSync(reportPath, renderReportMarkdown(verdict), "utf8");

  process.stdout.write(
    `\nDogfood ${passed ? "PASSED" : "FAILED"} ` +
      `(PASS=${summary.PASS}, FAIL=${summary.FAIL}, UNEXERCISED=${summary.UNEXERCISED}, INCONCLUSIVE=${summary.INCONCLUSIVE}, HARNESS_ERROR=${summary.HARNESS_ERROR})\n` +
      `  verdict: ${verdictPath}\n` +
      `  report:  ${reportPath}\n`,
  );
  if (!passed) {
    for (const failed of blockingGates) {
      process.stderr.write(
        `  ${failed.status} [${failed.id}] (${failed.bugRef}): ${failed.detail}\n`,
      );
    }
  }

  return { exitCode: passed ? 0 : 1, verdict, verdictPath, reportPath };
}

const invokedDirectly = (() => {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  try {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(entryPath);
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  runDogfood()
    .then(({ exitCode }) => {
      process.exit(exitCode);
    })
    .catch((error) => {
      process.stderr.write(
        `${error instanceof Error ? error.stack || error.message : String(error)}\n`,
      );
      process.exit(1);
    });
}
