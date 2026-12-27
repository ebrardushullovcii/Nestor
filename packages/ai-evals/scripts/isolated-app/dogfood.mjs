#!/usr/bin/env node
// `pnpm dogfood`: automated whole-app verification gate & isolated preset
// launcher for Nestor Desktop.
// Exercises active background load, permanent UI/state invariants, worst-case
// geometry, optional 30fps smoothness clip, optional live-AI output audit, and
// organized multi-state AI visual evidence bundles (`evidence-manifest.json`).
// Exits non-zero (1) on ANY failing gate and writes `<out>/verdict.json` +
// `<out>/report.md` (consumed by `pnpm desktop:install`).
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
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
  staleBuildSource,
  workRoot,
} from "./common.mjs";
import {
  clearOldRuns,
  cloneFile,
  createRunDir,
  KEEP_DAYS,
  keepRunDir,
  removeRunDir,
} from "./disk-use.mjs";
import {
  DOGFOOD_AREA_IDS,
  POPULATED_AREA_IDS,
  formatDogfoodAreasList,
  getInScopeInvariantIds,
  renderCouncilBriefMarkdown,
  resolveDefaultPresetForAreas,
  resolveDogfoodAreas,
} from "./dogfood-areas.mjs";
import {
  DOGFOOD_INVARIANT_IDS,
  DOGFOOD_INVARIANTS,
  DOGFOOD_STATUSES,
  captureFullVisualEvidence,
  recordLiveAssistantClip,
  captureOnboardingInitialEvidence,
  captureRealProfileRestingEvidence,
  closeElectronAppSafely,
  collectPdfEvidenceBundle,
  runGateA_ActiveLoad,
  runGateB_ControlCrawler,
  runGateC_GeometryVisual,
  runGateD_SmoothnessClip,
  runGateE_OutputAudit,
  runGateF_RestartPersistence,
  runGateF_ShellAndCompanion,
  runGateW_HumanWorkflows,
  waitForUiSettled,
} from "./dogfood-invariants.mjs";
import { readStatusFacts } from "./evaluators/status-rule-truth.mjs";
import { pickSites, startReplicaSites } from "./perf-load.mjs";
import { startPerfModel } from "./perf-model.mjs";

export const DOGFOOD_PRESETS = Object.freeze([
  "quick",
  "scale",
  "needs-you-storm",
  "daily-run",
  "fresh-start",
]);

const PRESET_REPLICA_SITE_COUNTS = Object.freeze({
  quick: 18,
  scale: 48,
  "needs-you-storm": 18,
  "daily-run": 24,
  "fresh-start": 0,
});

const HELP = `dogfood: automated whole-app & targeted verification gate for Nestor Desktop

Usage:
  pnpm dogfood --quick [--preset <name>] [--out <dir>] [--app-dir <path>]
  pnpm dogfood --area <id[,id...]> [--preset <name> | --data <real-profile-dir>] [--no-video] [--load-seconds 15] [--out <dir>]
  pnpm dogfood --full [--preset <name> | --data <real-profile-dir>] [--live-ai] [--no-video] [--no-onboarding] [--minutes 5] [--out <dir>]
  pnpm dogfood --list-areas
  pnpm dogfood --clean
  pnpm dogfood --open [--preset <name> | --data <real-profile-dir>] [--live-ai] [--keep] [--out <dir>]
  pnpm dogfood --seed-only [--preset <name>] [--out <dir>]

Modes:
  --quick                Fast automated cross-app invariant smoke (video off by default; NEVER install-eligible)
  --area <id[,id...]>    Targeted full-fidelity verification for 1+ canonical areas (video ON by default; NEVER install-eligible)
  --full                 Full pre-install gate across all canonical areas + visual evidence + 30fps video + restart persistence (video ON by default)
  --list-areas           Print all 13 canonical area IDs, default presets, and descriptions, then exit 0
  --clean                Clear what earlier runs left (every run does this first), then exit 0; see docs/TESTING.md, Disk use
  --open                 Launch an isolated interactive Nestor window in any preset state (network stays blocked; never touches real profile)
  --seed-only            Seed a synthetic preset workspace on disk and print its path without launching Electron

Presets (--preset <name>):
  quick                  Worst-case kitchen-sink seed (~255 jobs, 18 replica sites, all simultaneous Shortlisted banners)
  scale                  Big fake-data stress seed (2,500+ jobs, 48 replica sites, 250+ shortlisted, 220+ applications, 25+ Needs you)
  needs-you-storm        Heavy Needs You (45+ open tasks), multi-job sibling-employer blockers, and 12+ uncertain sends
  daily-run              Daily Run enabled + cycle history + interrupted search sites (Continue reading) + live mid-cycle run
  fresh-start            Empty day-1 onboarding state (0 jobs, 0 sites, no resume, no API key)

Options:
  --preset <name>        Synthetic scale/state preset (${DOGFOOD_PRESETS.join(", ")})
  --data <dir>           Safe private clone of a real profile data folder (VACUUM INTO snapshot;
                         network stays blocked and synthetic mutations are disabled)
  --load                 Enable active background Search/Fit/Resume load (on by default)
  --live-ai              Use configured live AI provider (.env) and run Gate E PDF copy audit
  --video / --no-video   Record 30fps smoothness clip (Gate D) into <out>/clips/ (default: ON for --full and --area, OFF for --quick)
  --replica-delay-ms <n> Per-request replica/model delay during Gate D clips on synthetic runs (default 120)
  --load-seconds <n>     Active-load duration in seconds for Gate A (default 15 for --area)
  --no-onboarding        Skip the fresh-start onboarding sub-session during synthetic --full runs
  --minutes <n>          Active-load duration budget in minutes for --full (default 5)
  --out <dir>            Output directory for verdict.json, report.md, evidence-manifest.json, council-brief.md, screenshots, clips
                         (or target data directory for --seed-only)
  --app-dir <path>       Path to built apps/desktop/out directory (default apps/desktop/out)
  --keep                 Keep the temporary cloned/seeded data directory for ${KEEP_DAYS} days
  -h, --help             Show this help text
`;

export function parseDogfoodArgs(argv = []) {
  const options = {
    mode: null,
    scope: null,
    areas: [],
    listAreas: false,
    clean: false,
    preset: null,
    explicitPreset: false,
    data: null,
    open: false,
    seedOnly: false,
    load: true,
    liveAi: false,
    video: null,
    replicaDelayMs: 120,
    loadSeconds: null,
    noOnboarding: false,
    minutes: 5,
    out: null,
    appDir: null,
    keep: false,
    help: false,
  };

  let explicitQuick = false;
  let explicitFull = false;
  let explicitVideo = false;
  let explicitNoVideo = false;
  const rawAreaArgs = [];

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
    else if (arg === "--list-areas") options.listAreas = true;
    else if (arg === "--clean") options.clean = true;
    else if (arg === "--quick") {
      explicitQuick = true;
      options.mode = "quick";
    } else if (arg === "--full") {
      explicitFull = true;
      options.mode = "full";
    } else if (arg === "--area") {
      rawAreaArgs.push(takeValue());
    } else if (arg.startsWith("--area=")) {
      rawAreaArgs.push(arg.slice("--area=".length));
    } else if (arg === "--open") options.open = true;
    else if (arg === "--seed-only") options.seedOnly = true;
    else if (arg === "--load") options.load = true;
    else if (arg === "--live-ai") options.liveAi = true;
    else if (arg === "--video") {
      explicitVideo = true;
      options.video = true;
    } else if (arg === "--no-video") {
      explicitNoVideo = true;
      options.video = false;
    } else if (arg === "--no-onboarding") {
      options.noOnboarding = true;
    } else if (arg === "--keep") options.keep = true;
    else if (arg === "--preset") {
      options.preset = takeValue();
      options.explicitPreset = true;
    } else if (arg.startsWith("--preset=")) {
      options.preset = arg.slice("--preset=".length);
      options.explicitPreset = true;
    } else if (arg === "--data") options.data = path.resolve(takeValue());
    else if (arg === "--out") options.out = path.resolve(takeValue());
    else if (arg === "--app-dir") options.appDir = path.resolve(takeValue());
    else if (arg === "--minutes") {
      const n = Number(takeValue());
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("--minutes requires a positive number");
      }
      options.minutes = n;
    } else if (arg === "--load-seconds") {
      const n = Number(takeValue());
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("--load-seconds requires a positive number");
      }
      options.loadSeconds = n;
    } else if (arg.startsWith("--load-seconds=")) {
      const n = Number(arg.slice("--load-seconds=".length));
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("--load-seconds requires a positive number");
      }
      options.loadSeconds = n;
    } else if (arg === "--replica-delay-ms") {
      const n = Number(takeValue());
      if (!Number.isFinite(n) || n < 0) {
        throw new Error("--replica-delay-ms requires a non-negative number");
      }
      options.replicaDelayMs = Math.round(n);
    } else if (arg.startsWith("--replica-delay-ms=")) {
      const n = Number(arg.slice("--replica-delay-ms=".length));
      if (!Number.isFinite(n) || n < 0) {
        throw new Error("--replica-delay-ms requires a non-negative number");
      }
      options.replicaDelayMs = Math.round(n);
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

  if (options.help || options.listAreas || options.clean) return options;

  if (explicitQuick && explicitFull) {
    throw new Error("Cannot combine --quick and --full");
  }
  if (explicitVideo && explicitNoVideo) {
    throw new Error("Cannot combine --video and --no-video");
  }
  if (rawAreaArgs.length > 0 && (explicitQuick || explicitFull)) {
    throw new Error("Cannot combine --area with --full or --quick");
  }
  if (options.seedOnly && options.open) {
    throw new Error("--seed-only and --open are mutually exclusive");
  }
  if (options.data && options.explicitPreset) {
    throw new Error("--preset cannot be combined with --data");
  }
  if (options.seedOnly && options.data) {
    throw new Error("--seed-only uses a synthetic --preset, not --data");
  }
  if (options.explicitPreset && !DOGFOOD_PRESETS.includes(options.preset)) {
    throw new Error(
      `Unknown preset "${options.preset}". Valid presets: ${DOGFOOD_PRESETS.join(", ")}`,
    );
  }

  if (rawAreaArgs.length > 0) {
    options.areas = resolveDogfoodAreas(rawAreaArgs);
    options.mode = "targeted";
    if (options.areas.includes("onboarding") && options.data) {
      throw new Error(
        "--area onboarding cannot be combined with --data (onboarding requires a fresh-start empty DB)",
      );
    }
    if (
      options.areas.length === 1 &&
      options.areas[0] === "onboarding" &&
      options.explicitPreset &&
      options.preset !== "fresh-start"
    ) {
      throw new Error(
        `--area onboarding requires preset "fresh-start" (received "${options.preset}")`,
      );
    }
  }

  // Never let `--video` silently switch mode to `full`!
  if (!options.mode) {
    options.mode =
      options.data || options.liveAi || options.preset === "scale"
        ? "full"
        : "quick";
  }

  options.scope = options.mode;

  if (options.mode === "full") {
    options.areas = [
      ...POPULATED_AREA_IDS,
      ...(!options.data && !options.noOnboarding ? ["onboarding"] : []),
    ];
  } else if (options.mode === "quick") {
    options.areas = [];
  }

  if (options.video === null) {
    options.video = options.mode === "full" || options.mode === "targeted";
  }

  if (options.mode === "targeted" && options.loadSeconds === null) {
    options.loadSeconds = 15;
  }

  if (!options.data && !options.preset) {
    options.preset =
      options.mode === "targeted"
        ? resolveDefaultPresetForAreas(options.areas)
        : options.mode === "full"
          ? "scale"
          : "quick";
  }

  return options;
}

/**
 * Safely clones a real profile directory into a private temp directory.
 * Uses SQLite `VACUUM INTO` for `job-finder.sqlite` so live WAL files are
 * snapshotted cleanly without mutating or locking the source profile. With no
 * live WAL the database is cloned, which takes no disk space on the Mac.
 */
export function cloneProfileDataDir(sourceDir, targetDir) {
  if (!existsSync(sourceDir)) {
    throw new Error(`--data directory does not exist: ${sourceDir}`);
  }
  mkdirSync(targetDir, { recursive: true });
  cpSync(sourceDir, targetDir, {
    recursive: true,
    preserveTimestamps: true,
    filter: (source) => {
      const rel = source.slice(sourceDir.length);
      if (
        /[\\/](?:Code Cache|Main Code Cache|GPUCache|Dawn\w*Cache|Cache|Crashpad|SingletonLock|SingletonCookie|SingletonSocket|lockfile|main-window-state\.json)(?:$|[\\/])/iu.test(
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

  // Strip saved per-origin Chromium zoom levels in the disposable clone so a
  // user's personal monitor zoom (e.g. 110% in Windows Preferences) never
  // distorts standard 1280x720 dogfood CSS viewports.
  const clonedPrefsPath = path.join(targetDir, "Preferences");
  if (existsSync(clonedPrefsPath)) {
    try {
      const prefs = JSON.parse(readFileSync(clonedPrefsPath, "utf8"));
      if (prefs && typeof prefs === "object") {
        delete prefs.per_host_zoom_levels;
        if (prefs.partition && typeof prefs.partition === "object") {
          delete prefs.partition.per_host_zoom_levels;
        }
        writeFileSync(clonedPrefsPath, JSON.stringify(prefs), "utf8");
      }
    } catch {
      /* Ignore unreadable Preferences in clone */
    }
  }

  const srcSqlite = path.join(sourceDir, "job-finder.sqlite");
  const dstSqlite = path.join(targetDir, "job-finder.sqlite");
  let cloneStrategy = "none";
  if (existsSync(srcSqlite)) {
    rmSync(dstSqlite, { force: true });
    const srcWal = `${srcSqlite}-wal`;
    const srcJournal = `${srcSqlite}-journal`;
    const hasLiveWal = existsSync(srcWal) && statSync(srcWal).size > 0;
    const hasLiveJournal =
      existsSync(srcJournal) && statSync(srcJournal).size > 0;
    let copiedFast = false;
    if (!hasLiveWal && !hasLiveJournal) {
      cloneFile(srcSqlite, dstSqlite);
      copiedFast = existsSync(dstSqlite);
      if (copiedFast) cloneStrategy = "copy_quiescent";
    }
    if (!copiedFast) {
      let vacuumed = false;
      try {
        const db = new DatabaseSync(srcSqlite, { readOnly: true });
        try {
          const escaped = dstSqlite.replaceAll("'", "''");
          db.exec(`VACUUM INTO '${escaped}'`);
          vacuumed = existsSync(dstSqlite);
          if (vacuumed) cloneStrategy = "vacuum_into";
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
        cloneStrategy = "copy_fallback";
      }
    }
  }

  const clonePromotedShortlisted = [];
  let existingShortlistedMessyCount = 0;
  if (existsSync(dstSqlite)) {
    try {
      const cloneDb = new DatabaseSync(dstSqlite);
      try {
        // Preserve any existing messy-history jobs in Shortlisted / Approved
        // untouched so real-profile dogfood tests authentic state rather than
        // sanitizing it away.
        const hasApplicationsTable = Boolean(
          cloneDb
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'applications'",
            )
            .get(),
        );
        if (hasApplicationsTable) {
          existingShortlistedMessyCount = Number(
            cloneDb
              .prepare(
                `SELECT count(*) AS n
                 FROM jobs j
                 WHERE j.stage IN ('shortlisted', 'resume')
                   AND EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)`,
              )
              .get()?.n ?? 0,
          );
        }
        const existingReadyShortlisted =
          cloneDb
            .prepare(
              `SELECT count(*) AS n
               FROM jobs j
               JOIN resumes r ON r.job_id = j.id
               WHERE j.stage IN ('shortlisted', 'resume')
                 AND r.state = 'ready'
                 AND r.draft_json IS NOT NULL
                 AND length(r.draft_json) > 100`,
            )
            .get()?.n ?? 0;
        if (Number(existingReadyShortlisted) < 3) {
          // Promote up to 6 authentic existing drafted jobs from `found`/`hidden`
          // inside this disposable clone so real-profile dogfood exercises
          // populated Shortlisted views, Edit, Changes, Cover letter, and live
          // switching. Do NOT exclude messy-history jobs (e.g. historical
          // stopped/failed applications) — only exclude already-submitted rows.
          const notSubmittedFilter = hasApplicationsTable
            ? "AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id AND (a.state = 'submitted' OR a.submitted_at IS NOT NULL))"
            : "";
          const tailored = cloneDb
            .prepare(
              `SELECT r.job_id AS id, j.stage AS previousStage, r.level, j.company, j.title
               FROM resumes r
               JOIN jobs j ON j.id = r.job_id
               WHERE j.stage IN ('found', 'hidden')
                 AND r.state = 'ready'
                 AND r.draft_json IS NOT NULL
                 AND length(r.draft_json) > 100
                 AND r.level IN ('tailored', 'light')
                 ${notSubmittedFilter}
               ORDER BY (j.stage = 'found') DESC, r.updated_at DESC
               LIMIT 3`,
            )
            .all();
          const remainingSlots = Math.max(3, 6 - tailored.length);
          const aggressive = cloneDb
            .prepare(
              `SELECT r.job_id AS id, j.stage AS previousStage, r.level, j.company, j.title
               FROM resumes r
               JOIN jobs j ON j.id = r.job_id
               WHERE j.stage IN ('found', 'hidden')
                 AND r.state = 'ready'
                 AND r.draft_json IS NOT NULL
                 AND length(r.draft_json) > 100
                 AND r.level = 'aggressive'
                 ${notSubmittedFilter}
               ORDER BY (j.stage = 'found') DESC, r.updated_at DESC
               LIMIT ?`,
            )
            .all(remainingSlots);
          const picks = [...tailored, ...aggressive].slice(0, 6);
          if (picks.length > 0) {
            const nowMs = Date.now();
            const updateJob = cloneDb.prepare(
              "UPDATE jobs SET stage = 'shortlisted', stage_at = ? WHERE id = ?",
            );
            // A resume in To review has not been approved yet. An approval kept
            // from an earlier shortlisting would open it on Resume instead of
            // Changes, and hide faults of a page that loads behind Changes.
            const awaitApproval = cloneDb
              .prepare("SELECT 1 FROM pragma_table_info('resumes') WHERE name = 'approved_at'")
              .get()
              ? cloneDb.prepare(
                  "UPDATE resumes SET approved_at = NULL WHERE job_id = ? AND level = 'aggressive'",
                )
              : null;
            for (const pick of picks) {
              updateJob.run(nowMs, pick.id);
              awaitApproval?.run(pick.id);
              clonePromotedShortlisted.push({
                id: pick.id,
                company: pick.company,
                title: pick.title,
                level: pick.level,
                previousStage: pick.previousStage,
              });
            }
          }
        }
      } finally {
        cloneDb.close();
      }
    } catch {
      /* Non-fatal: leave clone DB untouched if schema differs */
    }
  }

  return {
    clonedFrom: sourceDir,
    dbBytes: existsSync(dstSqlite) ? statSync(dstSqlite).size : 0,
    cloneStrategy,
    clonePromotedShortlisted,
    existingShortlistedMessyCount,
  };
}

function createIsolatedAppCopy(sourceOutDir) {
  const resolvedOut = sourceOutDir ?? path.join(desktopDir, "out");
  if (!existsSync(path.join(resolvedOut, "main"))) {
    throw new Error(
      `No built desktop app at ${resolvedOut}. Run pnpm --filter @nestor/desktop build first (or pass --app-dir <path>).`,
    );
  }
  // The verdict names the commit the run started on, so the app it launches
  // must be built from that code: refuse a build older than its sources.
  const stale = staleBuildSource(resolvedOut);
  if (stale) {
    throw new Error(
      `The built app at ${resolvedOut} (${stale.builtAt}) is older than ${stale.file} (${stale.sourceAt}), so this run would grade old code under the current commit. Run pnpm --filter @nestor/desktop build first.`,
    );
  }
  const dir = createRunDir("dogfood-app");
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
  // Expose bundled browser-extension/dist so Companion sync & build-info.json work in isolated runs
  const extSrc = existsSync(path.join(candidateDesktop, "browser-extension"))
    ? path.join(candidateDesktop, "browser-extension")
    : existsSync(path.join(desktopDir, "browser-extension"))
      ? path.join(desktopDir, "browser-extension")
      : null;
  if (extSrc) {
    symlinkSync(extSrc, path.join(dir, "browser-extension"), "junction");
  }
  return dir;
}

async function seedPresetWorkspace(
  dataDir,
  { preset = "quick", siteUrls, resumeFile },
) {
  const { createServer } = requireDesktop("vite");
  const src = (dir) => path.join(checkout, "packages", dir, "src");
  const server = await createServer({
    root: checkout,
    logLevel: "silent",
    // The server only transpiles `dogfood-seed.ts` once and is closed again, so
    // it needs no file watcher. Leaving the watcher on made Vite crawl the whole
    // monorepo while loading the seed module: about 15s per seed on Windows
    // against about 3s without it, paid again by the onboarding sub-session.
    server: { middlewareMode: true, watch: null },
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
    const file = path.join(dataDir, "job-finder.sqlite");
    const seedInfo = await seedDogfoodWorkspace({
      file,
      preset,
      siteUrls,
      resumeFile,
    });
    // The stored facts as the seed left them. Gate W compares them later to
    // tell which seeded applications the run has not touched since.
    return { ...seedInfo, statusFacts: readStatusFacts(file) ?? [] };
  } finally {
    await server.close();
  }
}

function copySyntheticBaseResume(dataDir) {
  const resumeFile = path.join(dataDir, "riley-okafor-resume.pdf");
  copyFileSync(
    path.join(
      desktopDir,
      "test-fixtures/job-finder/resume-import-personas/priya-raman.pdf",
    ),
    resumeFile,
  );
  return resumeFile;
}

const PROVIDER_DEFAULT_HOSTS = Object.freeze({
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  gemini: "generativelanguage.googleapis.com",
  google: "generativelanguage.googleapis.com",
  opencode: "opencode.ai",
  opencode_go: "opencode.ai",
  opencode_zen: "opencode.ai",
  meta_ai: "api.meta.ai",
  openrouter: "openrouter.ai",
  deepseek: "api.deepseek.com",
});

const AI_BASE_URL_ENV_KEYS = [
  "NESTOR_AI_BASE_URL",
  "NESTOR_AI_ASSISTANT_BASE_URL",
  "NESTOR_AI_VISION_BASE_URL",
  "NESTOR_RESUME_VISION_BASE_URL",
  "NESTOR_BROWSER_VISION_BASE_URL",
  "OPENAI_BASE_URL",
  "ANTHROPIC_BASE_URL",
  "GEMINI_BASE_URL",
  "OPENROUTER_BASE_URL",
  "DEEPSEEK_BASE_URL",
];

/**
 * Extracts explicit remote AI API hostnames from `aiEnv` for `--live-ai` runs.
 * Standard provider hostnames are added ONLY for the configured provider when
 * no custom base URL is set.
 */
export function extractAllowedAiHosts(aiEnv = {}) {
  const hosts = new Set();
  const addUrlHost = (raw) => {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.hostname) {
        hosts.add(parsed.hostname.toLowerCase());
        return true;
      }
    } catch {
      /* ignore invalid URL */
    }
    return false;
  };

  let hasCustomBaseUrl = false;
  for (const key of AI_BASE_URL_ENV_KEYS) {
    if (addUrlHost(aiEnv[key])) {
      hasCustomBaseUrl = true;
    }
  }
  for (const [key, value] of Object.entries(aiEnv ?? {})) {
    if (
      /^(?:NESTOR_.*|OPENAI|ANTHROPIC|GEMINI|GOOGLE|OPENROUTER|DEEPSEEK|OPENCODE|META_AI)_BASE_URL$/i.test(
        key,
      )
    ) {
      if (addUrlHost(value)) {
        hasCustomBaseUrl = true;
      }
    }
  }

  if (!hasCustomBaseUrl) {
    const providerHint = String(
      aiEnv.NESTOR_AI_PROVIDER ?? aiEnv.AI_PROVIDER ?? "",
    )
      .trim()
      .toLowerCase();
    if (providerHint && PROVIDER_DEFAULT_HOSTS[providerHint]) {
      hosts.add(PROVIDER_DEFAULT_HOSTS[providerHint]);
    } else {
      if (aiEnv.OPENAI_API_KEY?.trim()) hosts.add(PROVIDER_DEFAULT_HOSTS.openai);
      if (aiEnv.ANTHROPIC_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.anthropic);
      if (aiEnv.GEMINI_API_KEY?.trim() || aiEnv.GOOGLE_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.gemini);
      if (aiEnv.OPENROUTER_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.openrouter);
      if (aiEnv.DEEPSEEK_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.deepseek);
      if (aiEnv.NESTOR_AI_API_KEY?.trim())
        hosts.add(PROVIDER_DEFAULT_HOSTS.opencode_go);
    }
  }

  return [...hosts];
}

/**
 * A new Electron makes a Mac ask the owner for their password before it reads
 * the saved key, and the run stands still. Made-up data doesn't need the real one.
 */
const madeUpKeychain = (isRealData) =>
  isRealData ? [] : ["--use-mock-keychain"];

export function buildLaunchEnv(
  appDir,
  dataDir,
  { liveAi, modelEnv, aiEnvOverride } = {},
) {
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

  const aiEnv = liveAi
    ? (aiEnvOverride ?? loadAiEnv().loaded)
    : (modelEnv ?? {});
  const allowAiHosts = liveAi ? extractAllowedAiHosts(aiEnv) : [];

  // DATA SAFETY: `pnpm dogfood` NEVER enables live web networking on a disposable
  // clone or synthetic workspace. `instance-patch.cjs` enforces `"replica"` across
  // both Chromium webRequest and Node `globalThis.fetch`, blocking ALL non-loopback
  // requests (GET and non-GET alike) except explicit AI API hosts when `--live-ai` is active.
  const launchEnv = {
    ...env,
    ...aiEnv,
    NESTOR_USER_DATA_DIR: dataDir,
    NESTOR_BROWSER_HOST: "embedded",
    NESTOR_VERIFY_NET: "replica",
    NESTOR_VERIFY_STATE: mkdtempSync(path.join(appDir, "state-")),
    NESTOR_VERIFY_EVIDENCE: mkdtempSync(path.join(appDir, "evidence-")),
  };
  delete launchEnv.NESTOR_VERIFY_ALLOW_AI_HOSTS;
  if (liveAi && allowAiHosts.length > 0) {
    launchEnv.NESTOR_VERIFY_ALLOW_AI_HOSTS = allowAiHosts.join(",");
  }
  return launchEnv;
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

const STATUS_SEVERITY = Object.freeze({
  HARNESS_ERROR: 5,
  FAIL: 4,
  INCONCLUSIVE: 3,
  UNEXERCISED: 2,
  PASS: 1,
});

/**
 * Reconciles executed gate results against the full registered `DOGFOOD_INVARIANTS`
 * list so invariant counts always reconcile 100% (closing the 34 vs 33 mismatch).
 */
export function reconcileVerdictGates({
  executedGates = [],
  mode = "full",
  areas = [],
  liveAi = false,
  videoIncluded = false,
} = {}) {
  const byId = new Map();
  const extraNonRegistered = [];
  for (const g of executedGates) {
    if (!g?.id) continue;
    if (!DOGFOOD_INVARIANT_IDS.includes(g.id)) {
      extraNonRegistered.push(g);
      continue;
    }
    const existing = byId.get(g.id);
    if (!existing) {
      byId.set(g.id, g);
    } else {
      const prevSev = STATUS_SEVERITY[existing.status] ?? 0;
      const nextSev = STATUS_SEVERITY[g.status] ?? 0;
      if (nextSev > prevSev) {
        byId.set(g.id, {
          ...g,
          detail: `${existing.detail} | [merged] ${g.detail}`,
        });
      }
    }
  }

  const inScopeSet =
    mode === "targeted" && Array.isArray(areas) && areas.length > 0
      ? getInScopeInvariantIds(areas)
      : new Set(DOGFOOD_INVARIANT_IDS);

  const gates = [];
  const outOfScopeInvariants = [];

  for (const meta of DOGFOOD_INVARIANTS) {
    const existing = byId.get(meta.id);
    if (!inScopeSet.has(meta.id)) {
      outOfScopeInvariants.push({
        id: meta.id,
        bugRef: meta.bugRef,
        gate: meta.gate,
        status: "SKIPPED_OUT_OF_SCOPE",
        reason: "out_of_area_scope",
      });
      continue;
    }
    if (existing) {
      gates.push(existing);
      continue;
    }
    // Emit explicit honest optional UNEXERCISED records for registered invariants
    // that were intentionally disabled by CLI flags (`--live-ai` off, `--no-video`, `--quick`).
    let reason = "not_executed";
    let required = false;
    let detail = "Not executed in this run";
    if (meta.id === "gate_e_resume_copy_audit" && !liveAi) {
      reason = "live_ai_not_enabled";
      detail = "Skipped: --live-ai not enabled (pass --live-ai to audit fresh live-generated PDFs)";
    } else if (meta.id === "gate_d_smoothness_clip" && !videoIncluded) {
      reason = "video_not_enabled";
      detail = "Skipped: smoothness clip disabled (--quick or --no-video)";
    } else if (meta.id === "gate_f_restart_persistence" && mode === "quick") {
      reason = "quick_mode_skips_restart";
      detail = "Skipped in --quick mode (exercised in --full and --area shell)";
    } else {
      reason = "missing_from_run";
      required = true;
      detail = "Registered in-scope invariant did not emit a result";
    }
    gates.push({
      id: meta.id,
      bugRef: meta.bugRef,
      gate: meta.gate,
      status: required ? "HARNESS_ERROR" : "UNEXERCISED",
      pass: false,
      required,
      reason,
      metric: null,
      threshold: meta.title,
      detail,
      evidence: null,
    });
  }

  for (const extra of extraNonRegistered) {
    gates.push(extra);
  }

  return {
    gates,
    outOfScopeInvariants,
    registeredInvariantCount: DOGFOOD_INVARIANTS.length,
    inScopeInvariantCount: gates.filter((g) => DOGFOOD_INVARIANT_IDS.includes(g.id)).length,
  };
}

/**
 * Pure installer-eligibility predicate written into `verdict.json` v3 and
 * verified independently by `apps/desktop/scripts/install-desktop.mjs`.
 */
export function computeInstallEligibility({
  mode,
  scope,
  passed,
  dirty,
  allAreasCovered,
  videoIncluded,
} = {}) {
  return Boolean(
    passed === true &&
      dirty === false &&
      mode === "full" &&
      scope === "full" &&
      allAreasCovered === true &&
      videoIncluded === true,
  );
}

/**
 * Lightweight local HTTP delay proxy used during Gate D smoothness clips on
 * synthetic runs so Search/Fit stay actively running throughout the entire
 * 8-10s clip instead of draining in < 1s. Always binds loopback `127.0.0.1`
 * only and adds 0ms when `getDelayMs()` returns 0.
 */
async function startDelayProxy(
  upstreamOrigin,
  getDelayMs,
  { rewriteUpstreamPort = null } = {},
) {
  const upstream = new URL(upstreamOrigin);
  const upstreamPort = Number(upstream.port);
  let proxyPort = 0;

  const server = http.createServer((req, res) => {
    const delayMs = Math.max(0, Number(getDelayMs?.() ?? 0));
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const forward = () => {
        const headers = { ...req.headers, host: `${upstream.hostname}:${upstreamPort}` };
        delete headers["accept-encoding"];
        const proxyReq = http.request(
          {
            hostname: upstream.hostname,
            port: upstreamPort,
            path: req.url,
            method: req.method,
            headers,
          },
          (proxyRes) => {
            const ct = String(proxyRes.headers["content-type"] ?? "");
            const shouldRewrite =
              rewriteUpstreamPort &&
              /(?:text\/|application\/json|application\/javascript)/i.test(ct);
            if (!shouldRewrite) {
              res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
              proxyRes.pipe(res);
              return;
            }
            const resChunks = [];
            proxyRes.on("data", (c) => resChunks.push(c));
            proxyRes.on("end", () => {
              const rawText = Buffer.concat(resChunks).toString("utf8");
              const rewritten = rawText.replace(
                new RegExp(`http://127\\.0\\.0\\.\\d+:${rewriteUpstreamPort}`, "g"),
                `http://127.0.0.1:${proxyPort}`,
              );
              const outBuf = Buffer.from(rewritten, "utf8");
              const outHeaders = { ...proxyRes.headers };
              outHeaders["content-length"] = String(outBuf.length);
              delete outHeaders["transfer-encoding"];
              res.writeHead(proxyRes.statusCode ?? 200, outHeaders);
              res.end(outBuf);
            });
          },
        );
        proxyReq.on("error", (err) => {
          if (!res.headersSent) {
            res.writeHead(502);
            res.end(`dogfood delay proxy error: ${err.message}`);
          }
        });
        if (body.length > 0) proxyReq.write(body);
        proxyReq.end();
      };
      if (delayMs > 0) {
        setTimeout(forward, delayMs);
      } else {
        forward();
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  proxyPort = server.address().port;
  return {
    port: proxyPort,
    origin: `http://127.0.0.1:${proxyPort}`,
    rewriteUrl(rawUrl) {
      return String(rawUrl).replace(
        new RegExp(`http://127\\.0\\.0\\.\\d+:${upstreamPort}`, "g"),
        `http://127.0.0.1:${proxyPort}`,
      );
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function renderReportMarkdown(verdict, { pdfs = [] } = {}) {
  const s = verdict.summary ?? summarizeGateStatuses(verdict.gates);
  const lines = [
    `# Nestor Dogfood Verdict — ${verdict.passed ? "PASS" : "FAIL"}`,
    "",
    `- **Commit SHA:** \`${verdict.sha}\` (dirty: \`${verdict.dirty}\`)`,
    `- **Mode / Scope:** \`${verdict.mode}\` / \`${verdict.scope ?? verdict.mode}\` | **Install Eligible:** \`${Boolean(verdict.installEligible)}\` | **Video:** \`${Boolean(verdict.videoIncluded)}\``,
    `- **Areas (${(verdict.areas ?? []).length}):** ${(verdict.areas ?? []).map((a) => `\`${a}\``).join(", ") || "quick-smoke"} (allAreasCovered: \`${Boolean(verdict.allAreasCovered)}\`)`,
    `- **Preset:** \`${verdict.preset ?? "real-profile"}\` | **Network:** \`${verdict.network}\``,
    `- **Host:** \`${verdict.host}\` (\`${verdict.platform}\`)`,
    `- **Data:** \`${verdict.dataKind}\` (DB: ${Math.round((verdict.dbBytes / (1024 * 1024)) * 100) / 100} MB)`,
    `- **AI Mode:** \`${verdict.aiMode}\` | **Active Load:** \`${verdict.loadOn}\``,
    `- **Window:** ${verdict.startedAt} → ${verdict.finishedAt}`,
    ...(verdict.phaseTimingsMs
      ? [
          `- **Phase Timings:** ${Object.entries(verdict.phaseTimingsMs)
            .map(([k, ms]) => `${k}=${(Number(ms || 0) / 1000).toFixed(1)}s`)
            .join(", ")}`,
        ]
      : []),
    `- **Counts:** PASS=${s.PASS}, FAIL=${s.FAIL}, UNEXERCISED=${s.UNEXERCISED}, INCONCLUSIVE=${s.INCONCLUSIVE}, HARNESS_ERROR=${s.HARNESS_ERROR} (inScope: ${verdict.inScopeInvariantCount ?? verdict.gates.length}, outOfScope: ${(verdict.outOfScopeInvariants ?? []).length}, registered: ${verdict.registeredInvariantCount ?? DOGFOOD_INVARIANT_IDS.length})`,
    ...(verdict.evidenceManifest
      ? [`- **Evidence Manifest:** \`${verdict.evidenceManifest}\``]
      : []),
    ...(verdict.councilBrief
      ? [`- **Blind Council Brief:** \`${verdict.councilBrief}\``]
      : []),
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
  const historicalPdfs = Array.isArray(pdfs)
    ? pdfs.filter((p) => p && p.fresh === false)
    : [];
  const historicalWithFindings = historicalPdfs.filter(
    (p) =>
      (Array.isArray(p.hardFailures) && p.hardFailures.length > 0) ||
      (Array.isArray(p.councilFlags) && p.councilFlags.length > 0) ||
      (Array.isArray(p.ligatureSplits) && p.ligatureSplits.length > 0) ||
      Boolean(p.extractionError),
  );
  if (historicalPdfs.length > 0) {
    lines.push("");
    lines.push("## Historical PDF Quality Notes (Pre-Existing, fresh: false)");
    lines.push("");
    lines.push(
      `Inspected ${historicalPdfs.length} pre-existing app-generated PDF(s) already stored in the database before this run (\`fresh: false\`; informational, does not override this commit's Gate E verdict unless \`--live-ai\` generates fresh PDFs).`,
    );
    lines.push("");
    if (historicalWithFindings.length === 0) {
      lines.push(
        `- 0 automated hard failures, ligature splits, or council flags across ${historicalPdfs.length} historical PDF(s) (historical pre-existing PDF, fresh: false).`,
      );
    } else {
      for (const pdf of historicalWithFindings) {
        const findingParts = [];
        if (Array.isArray(pdf.hardFailures) && pdf.hardFailures.length > 0) {
          findingParts.push(
            `hardFailures=[${pdf.hardFailures.map((f) => `${f.rule}("${f.excerpt}")`).join(", ")}]`,
          );
        }
        if (Array.isArray(pdf.ligatureSplits) && pdf.ligatureSplits.length > 0) {
          findingParts.push(
            `ligatureSplits=${pdf.ligatureSplits.length} (${pdf.ligatureSplits
              .slice(0, 5)
              .map((l) => `"${l.excerpt}"`)
              .join(", ")})`,
          );
        }
        if (Array.isArray(pdf.councilFlags) && pdf.councilFlags.length > 0) {
          findingParts.push(
            `councilFlags=[${pdf.councilFlags.map((f) => `${f.rule}("${f.excerpt}")`).join(", ")}]`,
          );
        }
        if (pdf.extractionError) {
          findingParts.push(`extractionError="${pdf.extractionError}"`);
        }
        lines.push(
          `- \`${pdf.fileName ?? "resume.pdf"}\` (historical pre-existing PDF, fresh: false${pdf.modifiedAt ? `, modified ${String(pdf.modifiedAt).slice(0, 10)}` : ""}): ${findingParts.join("; ")}`,
        );
      }
    }
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * Scans `screenshotsDir` for any extra PNG files on disk (such as `gate-*.png`)
 * not already present in `indexedScreenshots`, returning deterministic metadata
 * so `evidence-manifest.json` transparently indexes 100% of captured PNGs.
 */
export function collectSupplementaryCaptures({
  screenshotsDir,
  outDir,
  indexedScreenshots = [],
}) {
  if (!screenshotsDir || !existsSync(screenshotsDir)) return [];
  const indexedPaths = new Set();
  const indexedNames = new Set();
  for (const shot of Array.isArray(indexedScreenshots) ? indexedScreenshots : []) {
    if (!shot) continue;
    if (shot.relativePath) {
      indexedPaths.add(String(shot.relativePath).replaceAll("\\", "/"));
    }
    if (shot.absolutePath) {
      indexedNames.add(path.basename(String(shot.absolutePath)));
    } else if (shot.relativePath) {
      indexedNames.add(path.basename(String(shot.relativePath)));
    }
  }
  const pngFiles = readdirSync(screenshotsDir)
    .filter((f) => f.toLowerCase().endsWith(".png"))
    .sort((a, b) => a.localeCompare(b));
  const supplementary = [];
  for (const fileName of pngFiles) {
    const absPath = path.join(screenshotsDir, fileName);
    const relPath = path.relative(outDir, absPath).replaceAll("\\", "/");
    if (indexedPaths.has(relPath) || indexedNames.has(fileName)) {
      continue;
    }
    let bytes = 0;
    let sha256 = null;
    try {
      const buf = readFileSync(absPath);
      bytes = buf.length;
      sha256 = createHash("sha256").update(buf).digest("hex");
    } catch {
      continue;
    }
    supplementary.push({
      id: fileName.replace(/\.png$/i, ""),
      fileName,
      category: fileName.startsWith("gate-") ? "gate" : "supplementary",
      relativePath: relPath,
      absolutePath: absPath,
      bytes,
      sha256,
    });
  }
  return supplementary;
}

function buildEvidenceManifest({
  verdict,
  outDir,
  screenshots,
  screenshotsDir = path.join(outDir, "screenshots"),
  clipsDir,
  pdfs,
  seedInfo,
  councilBriefPath = null,
  liveAssistantClip = null,
}) {
  const clips = liveAssistantClip ? [liveAssistantClip] : [];
  const metricsPath = path.join(clipsDir, "smoothness-metrics.json");
  if (existsSync(metricsPath)) {
    let metrics = null;
    try {
      metrics = JSON.parse(readFileSync(metricsPath, "utf8"));
    } catch {
      /* ignore */
    }
    const mp4Path =
      metrics?.mp4Path && existsSync(metrics.mp4Path) ? metrics.mp4Path : null;
    const frameTimestampsPath =
      metrics?.frameTimestampsPath && existsSync(metrics.frameTimestampsPath)
        ? metrics.frameTimestampsPath
        : path.join(clipsDir, "frame-timestamps.json");
    clips.push({
      id: "smoothness-10s-30fps",
      description:
        "Timestamp-accurate 30fps smoothness clip (60Hz CDP mouseWheel scrolling + detail/resume switches under active Search/Fit load)",
      mp4RelativePath: mp4Path
        ? path.relative(outDir, mp4Path).replaceAll("\\", "/")
        : null,
      mp4AbsolutePath: mp4Path,
      metricsRelativePath: path
        .relative(outDir, metricsPath)
        .replaceAll("\\", "/"),
      metricsAbsolutePath: metricsPath,
      frameTimestampsRelativePath: existsSync(frameTimestampsPath)
        ? path.relative(outDir, frameTimestampsPath).replaceAll("\\", "/")
        : null,
      wheelTransport: metrics?.wheelTransport ?? null,
      encodedMp4: Boolean(mp4Path),
      encodedMp4Bytes:
        metrics?.encodedMp4Bytes ?? (mp4Path ? statSync(mp4Path).size : 0),
      ffmpegBin: metrics?.ffmpegBin ?? null,
      frames: metrics?.frames ?? 0,
      wallDurationMs: metrics?.wallDurationMs ?? 0,
      capturedSpanMs: metrics?.capturedSpanMs ?? 0,
      interFrameMaxGapMs: metrics?.interFrameMaxGapMs ?? null,
      trailingGapMs: metrics?.trailingGapMs ?? null,
      maxGapMs: metrics?.maxGapMs ?? 0,
      midScrollMaxGapMs: metrics?.midScrollMaxGapMs ?? null,
      transitionMaxGapMs: metrics?.transitionMaxGapMs ?? null,
      midScrollOver100msCount: metrics?.midScrollOver100msCount ?? null,
      routeSwitchTelemetry: metrics?.routeSwitchTelemetry ?? null,
      routeSwitchMaxClickToPaintMs:
        metrics?.routeSwitchTelemetry?.maxClickToPaintMs ?? null,
      inputEventsCount: Array.isArray(metrics?.inputEvents)
        ? metrics.inputEvents.length
        : (metrics?.inputEventsCount ?? null),
      stutterPct: metrics?.stutterPct ?? 0,
      perFrameGapsMs: metrics?.perFrameGapsMs ?? null,
      scrollMotionByScreen: metrics?.scrollMotionByScreen ?? [],
      shortlistedSwitchDuringClip: metrics?.shortlistedSwitchDuringClip ?? null,
      switchSettledCount:
        metrics?.switchSettledCount ??
        metrics?.shortlistedSwitchDuringClip?.switchSettledCount ??
        null,
      workloadDuringClip: metrics?.workloadDuringClip ?? [],
      searchStartError: metrics?.searchStartError ?? null,
      encoderNote: metrics?.encoderNote ?? null,
    });
  }

  const samplesPath = path.join(outDir, "generated-samples.md");
  const auditGateIds = [
    "gate_b_transition_stability",
    "gate_c_control_occlusion",
    "gate_c_list_paint_and_packing",
    "gate_c_scroll_void",
    "gate_c_control_geometry_and_dividers",
    "gate_c_text_contrast",
    "gate_f_in_flight_nav_survival",
  ];
  const geometryAndPaintAudit = {
    gates: Object.fromEntries(
      auditGateIds
        .map((id) => {
          const g = verdict.gates.find((entry) => entry.id === id);
          return g
            ? [
                id,
                {
                  status: g.status,
                  detail: g.detail,
                  metric: g.metric,
                },
              ]
            : null;
        })
        .filter(Boolean),
    ),
    screenshotPaintAnomalies: screenshots
      .filter((s) => (s.paintAudit?.blankCount ?? 0) > 0)
      .map((s) => ({
        id: s.id,
        area: s.area ?? null,
        screen: s.screen,
        viewport: s.viewport,
        theme: s.theme,
        blankRegions: s.paintAudit.blankRegions,
      })),
  };

  return {
    schemaVersion: 3,
    generatedAt: new Date().toISOString(),
    sha: verdict.sha,
    dirty: verdict.dirty,
    mode: verdict.mode,
    scope: verdict.scope,
    areas: verdict.areas,
    allAreasCovered: verdict.allAreasCovered,
    videoIncluded: verdict.videoIncluded,
    installEligible: verdict.installEligible,
    preset: verdict.preset,
    dataKind: verdict.dataKind,
    network: verdict.network,
    platform: verdict.platform,
    host: verdict.host,
    outDir,
    councilBriefPath: councilBriefPath
      ? path.relative(outDir, councilBriefPath).replaceAll("\\", "/")
      : null,
    seedSummary: seedInfo
      ? {
          preset: seedInfo.preset,
          jobs: seedInfo.jobs,
          sites: seedInfo.sites,
          unratedJobs: seedInfo.unratedJobs,
          shortlistedJobs: seedInfo.shortlistedJobs,
          applications: seedInfo.applications,
          openNeedsYouTasks: seedInfo.openNeedsYouTasks,
          scheduleEvents: seedInfo.scheduleEvents ?? 0,
          scheduleUndated: seedInfo.scheduleUndated ?? 0,
          partialSearchSites: seedInfo.partialSearchSites,
          dailyRunEnabled: seedInfo.dailyRunEnabled,
          seedMs: seedInfo.seedMs,
        }
      : null,
    summary: {
      passed: verdict.passed,
      counts: verdict.summary,
      rendererErrors: {
        pageErrorCount: verdict.rendererErrors.pageErrorCount,
        consoleErrorCount: verdict.rendererErrors.consoleErrorCount,
      },
    },
    geometryAndPaintAudit,
    reports: {
      verdictJson: "verdict.json",
      reportMd: "report.md",
      screenTruthSummaryJson: "screen-truth-summary.json",
      episodicCoverageJson: "episodic-coverage.json",
      councilBriefMd: councilBriefPath
        ? path.relative(outDir, councilBriefPath).replaceAll("\\", "/")
        : null,
      generatedSamplesMd: existsSync(samplesPath)
        ? "generated-samples.md"
        : null,
    },
    screenshots,
    supplementaryCaptures: collectSupplementaryCaptures({
      screenshotsDir,
      outDir,
      indexedScreenshots: screenshots,
    }),
    clips,
    pdfs,
  };
}

async function runSeedOnly(options) {
  const preset = options.preset ?? "quick";
  const targetDir = options.out ?? createRunDir(`dogfood-seed-${preset}`);
  mkdirSync(targetDir, { recursive: true });
  if (!options.out) keepRunDir(targetDir);
  const resumeFile =
    preset === "fresh-start" ? undefined : copySyntheticBaseResume(targetDir);
  const seedInfo = await seedPresetWorkspace(targetDir, {
    preset,
    resumeFile,
  });
  const sqlitePath = path.join(targetDir, "job-finder.sqlite");
  const dbBytes = existsSync(sqlitePath) ? statSync(sqlitePath).size : 0;
  const summary = {
    preset,
    dataDir: targetDir,
    sqlitePath,
    dbBytes,
    ...seedInfo,
  };
  const summaryPath = path.join(targetDir, "seed-summary.json");
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2), "utf8");
  process.stdout.write(
    `Seeded dogfood preset "${preset}" in ${seedInfo.seedMs}ms\n` +
      `  dataDir:     ${targetDir}\n` +
      `  sqlite:      ${sqlitePath} (${Math.round((dbBytes / (1024 * 1024)) * 100) / 100} MB)\n` +
      `  jobs:        ${seedInfo.jobs} (unrated=${seedInfo.unratedJobs}, shortlisted=${seedInfo.shortlistedJobs})\n` +
      `  sites:       ${seedInfo.sites} (partial=${seedInfo.partialSearchSites})\n` +
      `  apps:        ${seedInfo.applications} | open Needs you: ${seedInfo.openNeedsYouTasks} | schedule: ${seedInfo.scheduleEvents ?? 0} events, ${seedInfo.scheduleUndated ?? 0} undated\n` +
      `  summaryJson: ${summaryPath}\n`,
  );
  return { exitCode: 0, verdict: null, dataDir: targetDir, seedInfo };
}

async function runOpenInteractive(options) {
  const isRealData = Boolean(options.data);
  const preset = isRealData ? null : (options.preset ?? "scale");
  const dataDir =
    options.out ?? createRunDir(`dogfood-open-${preset ?? "real"}`);
  mkdirSync(dataDir, { recursive: true });
  const appDir = createIsolatedAppCopy(options.appDir);

  let replica = null;
  let model = null;
  let app = null;

  try {
    let seedInfo = null;
    if (isRealData) {
      cloneProfileDataDir(options.data, dataDir);
    } else if (preset === "fresh-start") {
      seedInfo = await seedPresetWorkspace(dataDir, {
        preset,
        siteUrls: [],
        resumeFile: undefined,
      });
    } else {
      replica = await startReplicaSites(appDir);
      if (!options.liveAi) {
        model = await startPerfModel();
      }
      const resumeFile = copySyntheticBaseResume(dataDir);
      const siteCount = PRESET_REPLICA_SITE_COUNTS[preset] ?? 18;
      seedInfo = await seedPresetWorkspace(dataDir, {
        preset,
        siteUrls: pickSites(replica.manifest, siteCount),
        resumeFile,
      });
    }

    const { _electron } = requireDesktop("playwright");
    app = await _electron.launch({
      executablePath: requireDesktop("electron"),
      args: [
        ...madeUpKeychain(isRealData),
        "--disable-backgrounding-occluded-windows",
        "-r",
        path.join(import.meta.dirname, "instance-patch.cjs"),
        appDir,
      ],
      cwd: desktopDir,
      env: buildLaunchEnv(appDir, dataDir, {
        liveAi: options.liveAi,
        modelEnv: model?.env,
      }),
      timeout: 60_000,
    });

    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await page.waitForFunction(
      () =>
        Boolean(window.nestor?.jobFinder) &&
        (performance.getEntriesByName("job-finder:shell:mounted").length > 0 ||
          Boolean(document.querySelector("nav"))),
      null,
      { timeout: 60_000 },
    );

    if (seedInfo?.kitchenSinkJobId) {
      await page
        .evaluate(
          async ({ jobId, text }) => {
            await window.nestor?.jobFinder?.saveJobCoverLetter?.({
              jobId,
              text,
            });
          },
          {
            jobId: seedInfo.kitchenSinkJobId,
            text:
              seedInfo.kitchenSinkCoverLetterText ??
              "Dear Aurora Systems hiring team,\n\nI have led local-first Electron and SQLite desktop systems at Northwind Studio and would love to bring that performance craft to your Frontend Desktop Engineer — Cross-Platform Electron & TypeScript Core role.\n\nBest,\nRiley Okafor",
          },
        )
        .catch(() => {});
    }

    if (preset === "daily-run") {
      await page
        .evaluate(async () => {
          await window.nestor?.dailyRun?.action?.({ action: "run_now" });
        })
        .catch(() => {});
    }

    process.stdout.write(
      `\nOpened isolated Nestor window (network=block; real profile untouched)\n` +
        `  preset:  ${preset ?? "real_profile_clone"}\n` +
        `  dataDir: ${dataDir}\n` +
        (seedInfo
          ? `  seeded:  ${seedInfo.jobs} jobs, ${seedInfo.sites} sites, ${seedInfo.shortlistedJobs} shortlisted, ${seedInfo.applications} apps, ${seedInfo.openNeedsYouTasks} Needs you (${seedInfo.seedMs}ms)\n`
          : "") +
        `  Close the Nestor window or press Ctrl+C to stop and clean up.\n`,
    );

    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        resolve();
      };
      const onSignal = () => {
        void app?.close().catch(() => {});
        finish();
      };
      process.on("SIGINT", onSignal);
      process.on("SIGTERM", onSignal);
      app.on("close", finish);
    });

    return { exitCode: 0, verdict: null, dataDir, seedInfo };
  } finally {
    await closeElectronAppSafely(app, { timeoutMs: 15_000 }).catch(() => {});
    await model?.close().catch(() => {});
    await replica?.stop().catch(() => {});
    removeRunDir(appDir);
    if (options.keep || options.out) {
      if (!options.out) keepRunDir(dataDir);
      process.stdout.write(`Kept isolated dogfood data dir: ${dataDir}\n`);
    } else {
      removeRunDir(dataDir);
    }
  }
}

export async function runDogfood(argv = process.argv.slice(2)) {
  const options = parseDogfoodArgs(argv);
  if (options.help) {
    process.stdout.write(HELP);
    return { exitCode: 0, verdict: null };
  }
  if (options.listAreas) {
    process.stdout.write(formatDogfoodAreasList());
    return { exitCode: 0, verdict: null };
  }
  const cleared = clearOldRuns();
  if (cleared || options.clean) {
    process.stdout.write(`${cleared || "Nothing to clear."}\n`);
  }
  if (options.clean) return { exitCode: 0, verdict: null };
  if (options.seedOnly) {
    return runSeedOnly(options);
  }
  if (options.open) {
    return runOpenInteractive(options);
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
  const isFull = options.mode === "full";
  const isTargeted = options.mode === "targeted";
  const isQuick = options.mode === "quick";
  const populatedAreas = isQuick
    ? null
    : options.areas.filter((areaId) => areaId !== "onboarding");
  const runStandaloneOnboarding =
    isTargeted &&
    options.areas.length === 1 &&
    options.areas[0] === "onboarding";
  const runOnboardingSubSession =
    !isRealData &&
    !runStandaloneOnboarding &&
    ((isFull && !options.noOnboarding) ||
      (isTargeted && options.areas.includes("onboarding")));
  const collectVisualBundle = isFull || isTargeted;
  const activeRunAreas = isQuick
    ? null
    : runStandaloneOnboarding
      ? ["onboarding"]
      : populatedAreas;

  const preset = isRealData ? null : (options.preset ?? "quick");
  const dataDir = createRunDir("dogfood-data");
  let onboardingDataDir = null;
  const phaseTimingsMs = {
    setup: 0,
    resting: 0,
    gateA: 0,
    gateB: 0,
    gateC: 0,
    gateW: 0,
    evidence: 0,
    gateD: 0,
    gateF: 0,
    onboarding: 0,
  };
  const timePhase = async (phaseKey, fn) => {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      phaseTimingsMs[phaseKey] =
        (phaseTimingsMs[phaseKey] ?? 0) + (Date.now() - t0);
    }
  };
  const waitForOnboardingLandmark = async (targetPage) => {
    await targetPage
      .waitForFunction(
        () =>
          /\/profile\/setup\b/.test(
            `${window.location.pathname}${window.location.hash}`,
          ) ||
          Boolean(
            document.querySelector(
              "main [data-profile-setup], main [data-guided-setup], main h1, main h2, nav",
            ),
          ),
        null,
        { timeout: 3_000 },
      )
      .catch(() => {});
    await waitForUiSettled(targetPage, { frames: 2 });
  };
  const setupPhaseStartMs = Date.now();
  const appDir = createIsolatedAppCopy(options.appDir);

  let replica = null;
  let replicaProxy = null;
  let model = null;
  let modelProxy = null;
  let activeClipDelayMs = 0;
  let app = null;
  let onboardingApp = null;
  const gates = [];
  const rendererErrors = { pageErrors: [], consoleErrors: [] };
  let dbBytes = 0;
  let seedInfo = null;
  let evidenceScreenshots = [];
  let liveAssistantClip = null;
  let pdfEvidence = [];
  let gateWWorkflows = [];
  let screenTruthSummary = null;

  try {
    if (isRealData) {
      const cloned = cloneProfileDataDir(options.data, dataDir);
      dbBytes = cloned.dbBytes;
      if (cloned.clonePromotedShortlisted?.length) {
        seedInfo = {
          clonePromotedShortlisted: cloned.clonePromotedShortlisted,
        };
      }
    } else if (preset === "fresh-start" || runStandaloneOnboarding) {
      seedInfo = await seedPresetWorkspace(dataDir, {
        preset: "fresh-start",
        siteUrls: [],
        resumeFile: undefined,
      });
      const sqlitePath = path.join(dataDir, "job-finder.sqlite");
      dbBytes = existsSync(sqlitePath) ? statSync(sqlitePath).size : 0;
    } else {
      replica = await startReplicaSites(appDir);
      if (options.replicaDelayMs > 0) {
        const replicaUrl = new URL(replica.url);
        replicaProxy = await startDelayProxy(
          replicaUrl.origin,
          () => activeClipDelayMs,
          { rewriteUpstreamPort: Number(replicaUrl.port) },
        );
      }
      if (!options.liveAi) {
        model = await startPerfModel();
        if (options.replicaDelayMs > 0 && model?.env?.NESTOR_AI_BASE_URL) {
          const modelOrigin = new URL(model.env.NESTOR_AI_BASE_URL).origin;
          modelProxy = await startDelayProxy(
            modelOrigin,
            () => activeClipDelayMs,
          );
        }
      }
      const resumeFile = copySyntheticBaseResume(dataDir);
      const siteCount = PRESET_REPLICA_SITE_COUNTS[preset] ?? 18;
      const rawSiteUrls = pickSites(replica.manifest, siteCount);
      const siteUrls = replicaProxy
        ? rawSiteUrls.map((u) => replicaProxy.rewriteUrl(u))
        : rawSiteUrls;
      seedInfo = await seedPresetWorkspace(dataDir, {
        preset,
        siteUrls,
        resumeFile,
      });
      const sqlitePath = path.join(dataDir, "job-finder.sqlite");
      dbBytes = existsSync(sqlitePath) ? statSync(sqlitePath).size : 0;
    }

    const effectiveModelEnv =
      preset === "fresh-start" || runStandaloneOnboarding
        ? undefined
        : model?.env
          ? modelProxy
            ? { ...model.env, NESTOR_AI_BASE_URL: `${modelProxy.origin}/v1` }
            : model.env
          : undefined;

    const { _electron } = requireDesktop("playwright");
    const launchElectronInstance = async (
      errorBucket,
      { targetDataDir = dataDir, disableModel = false } = {},
    ) => {
      const launchedApp = await _electron.launch({
        executablePath: requireDesktop("electron"),
        args: [
          ...madeUpKeychain(isRealData),
          "--disable-backgrounding-occluded-windows",
          "-r",
          path.join(import.meta.dirname, "instance-patch.cjs"),
          appDir,
        ],
        cwd: desktopDir,
        env: buildLaunchEnv(appDir, targetDataDir, {
          liveAi: disableModel ? false : options.liveAi,
          modelEnv: disableModel ? undefined : effectiveModelEnv,
        }),
        timeout: 60_000,
      });
      const launchedPage = await launchedApp.firstWindow();
      launchedPage.on("pageerror", (error) => {
        const msg = error instanceof Error ? error.message : String(error);
        errorBucket.pageErrors.push(msg);
        if (errorBucket !== rendererErrors) {
          rendererErrors.pageErrors.push(msg);
        }
      });
      launchedPage.on("console", (msg) => {
        if (msg.type() === "error") {
          const text = msg.text().slice(0, 300);
          errorBucket.consoleErrors.push(text);
          if (errorBucket !== rendererErrors) {
            rendererErrors.consoleErrors.push(text);
          }
        }
      });
      await launchedPage.waitForLoadState("domcontentloaded");
      await launchedPage.waitForFunction(
        () =>
          Boolean(window.nestor?.jobFinder) &&
          (performance.getEntriesByName("job-finder:shell:mounted").length > 0 ||
            Boolean(document.querySelector("nav"))),
        null,
        { timeout: 60_000 },
      );
      // Normalize Chromium zoom to 100% so real-profile clones inheriting a user's
      // personal `main-window-state.json` zoomFactor (e.g., 110%) still render exact
      // CSS viewport dimensions during automated geometry checks.
      const launchedWin = await launchedApp
        .browserWindow(launchedPage)
        .catch(() => null);
      if (launchedWin) {
        await launchedWin
          .evaluate((bw) => {
            bw.webContents?.setZoomLevel?.(0);
            bw.webContents?.setZoomFactor?.(1);
          })
          .catch(() => {});
      }
      return { app: launchedApp, page: launchedPage };
    };

    const initialLaunch = await launchElectronInstance(rendererErrors);
    app = initialLaunch.app;
    let page = initialLaunch.page;

    // For standalone onboarding (`--area onboarding`), capture the true Day-1 landing
    // screen right after first boot BEFORE Gate A/C navigates away!
    let standaloneInitialOnboardingRecord = null;
    if (runStandaloneOnboarding && collectVisualBundle) {
      await waitForOnboardingLandmark(page);
      standaloneInitialOnboardingRecord = await captureOnboardingInitialEvidence({
        app,
        page,
        outDir,
        screenshotsDir,
      }).catch(() => null);
    }

    // Save a Cover Letter on Shortlisted Job 1 so ALL simultaneous banners + cover letter are active!
    if (seedInfo?.kitchenSinkJobId) {
      await page
        .evaluate(
          async ({ jobId, text }) => {
            await window.nestor?.jobFinder?.saveJobCoverLetter?.({
              jobId,
              text,
            });
          },
          {
            jobId: seedInfo.kitchenSinkJobId,
            text:
              seedInfo.kitchenSinkCoverLetterText ??
              "Dear Aurora Systems hiring team,\n\nI have led local-first Electron and SQLite desktop systems at Northwind Studio and would love to bring that performance craft to your Frontend Desktop Engineer — Cross-Platform Electron & TypeScript Core role.\n\nBest,\nRiley Okafor",
          },
        )
        .catch(() => {});
    }
    phaseTimingsMs.setup += Date.now() - setupPhaseStartMs;

    // Capture clean resting real-profile screenshots BEFORE Gate A launches
    // offline network-blocked Search stress so simulated offline site failures
    // never overwrite the real profile's true resting DB state in the visual evidence pack.
    let restingEvidenceScreenshots = [];
    if (isRealData && collectVisualBundle && !runStandaloneOnboarding) {
      restingEvidenceScreenshots = await timePhase("resting", () =>
        captureRealProfileRestingEvidence({
          app,
          page,
          outDir,
          screenshotsDir,
          areas: activeRunAreas,
          dataDir,
        }).catch(() => []),
      );
    }

    // Gate A — Active-Load Responsiveness, Memory, Focus, CLS & Dropdown Stability
    gates.push(
      ...(await timePhase("gateA", () =>
        runGateA_ActiveLoad({
          app,
          page,
          mode: options.mode,
          minutes: options.minutes,
          loadSeconds: options.loadSeconds,
          isSyntheticSeed: !isRealData,
          preset,
          rendererErrors,
          screenshotsDir,
          areas: activeRunAreas,
        }),
      )),
    );

    // Gate B — Dead-Control, Isolation & State-Persistence Crawler
    if (!runStandaloneOnboarding) {
      gates.push(
        ...(await timePhase("gateB", () =>
          runGateB_ControlCrawler({
            app,
            page,
            isSyntheticSeed: !isRealData,
            seedInfo,
            screenshotsDir,
            areas: activeRunAreas,
            dataDir,
          }),
        )),
      );
    }

    // Gate C — Worst-Case Geometry, Raw-Text, Overflow, Wheel, Banner & Contrast Invariants
    gates.push(
      ...(await timePhase("gateC", () =>
        runGateC_GeometryVisual({
          app,
          page,
          isSyntheticSeed: !isRealData,
          seedInfo,
          screenshotsDir,
          areas: activeRunAreas,
          dataDir,
        }),
      )),
    );

    // Gate W — Real Click-Through Human Workflows & SQLite Truth-Equation Sweep
    // Runs on BOTH synthetic seeds AND disposable real-profile clones (`--data`)!
    if (
      !runStandaloneOnboarding &&
      (!activeRunAreas ||
        activeRunAreas.some((a) =>
          [
            "home",
            "find-jobs",
            "shortlisted",
            "needs-you",
            "applications",
            "schedule",
            "settings",
          ].includes(a),
        ))
    ) {
      const gateWOutcome = await timePhase("gateW", () =>
        runGateW_HumanWorkflows({
          app,
          page,
          dataDir,
          isSyntheticSeed: !isRealData,
          preset,
          seedInfo,
          screenshotsDir,
          areas: activeRunAreas,
        }),
      );
      gates.push(...gateWOutcome.results);
      gateWWorkflows = gateWOutcome.workflows ?? [];
      screenTruthSummary = gateWOutcome.screenTruthSummary ?? null;
    }

    // Full AI Visual Evidence Bundle (--full and --area): light + dark + narrow + sub-tabs + overlays
    if (collectVisualBundle) {
      const postLoadEvidenceScreenshots = await timePhase("evidence", async () => {
        if (
          preset === "daily-run" &&
          (!activeRunAreas || activeRunAreas.includes("find-jobs"))
        ) {
          await page
            .evaluate(async () => {
              await window.nestor?.dailyRun?.action?.({ action: "run_now" });
            })
            .catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        return await captureFullVisualEvidence({
          app,
          page,
          outDir,
          screenshotsDir,
          isSyntheticSeed: !isRealData,
          areas: activeRunAreas,
          dataDir,
          initialOnboardingRecord: standaloneInitialOnboardingRecord,
          capturePhase: isRealData ? "post_active_load_stress" : null,
        });
      });
      evidenceScreenshots = [
        ...restingEvidenceScreenshots,
        ...postLoadEvidenceScreenshots,
      ];
    }

    // Gate D — 30fps Smoothness Video Clip (default ON for --full and --area; OFF for --quick or --no-video)
    if (options.video && !runStandaloneOnboarding) {
      activeClipDelayMs = isRealData ? 0 : options.replicaDelayMs;
      try {
        gates.push(
          ...(await timePhase("gateD", () =>
            runGateD_SmoothnessClip({
              app,
              page,
              clipsDir,
              durationSeconds: isTargeted ? 8 : 10,
              areas: activeRunAreas,
              dataDir,
            }),
          )),
        );
        if (!activeRunAreas || activeRunAreas.includes("live-assistant"))
          liveAssistantClip = await timePhase("gateD_live", () =>
            recordLiveAssistantClip({ app, page, clipsDir, dataDir }),
          ).catch((error) => {
            console.warn(`[dogfood] Live Assistant "clip": ${String(error).split("\n")[0]}`);
            return null;
          });
      } finally {
        activeClipDelayMs = 0;
      }
    }

    // Gate F (Part 1) — Companion Sync/Staleness, Live Assistant Shell & Nav Survival
    if (!runStandaloneOnboarding) {
      gates.push(
        ...(await timePhase("gateF", () =>
          runGateF_ShellAndCompanion({
            app,
            page,
            dataDir,
            appDir,
            isSyntheticSeed: !isRealData,
            preset,
            seedInfo,
            rendererErrors,
            screenshotsDir,
            areas: activeRunAreas,
          }),
        )),
      );
    }

    // Gate F (Part 2) — Clean Shutdown SQLite Integrity + Full Relaunch Persistence (--full or --area shell)
    if (
      isFull ||
      (isTargeted && Array.isArray(populatedAreas) && populatedAreas.includes("shell"))
    ) {
      const restartOutcome = await timePhase("gateF", () =>
        runGateF_RestartPersistence({
          app,
          page,
          dataDir,
          isSyntheticSeed: !isRealData,
          preset,
          relaunchApp: async () => {
            const relaunchErrors = { pageErrors: [], consoleErrors: [] };
            const relaunched = await launchElectronInstance(relaunchErrors);
            return { ...relaunched, relaunchErrors };
          },
        }),
      );
      app = restartOutcome.app;
      page = restartOutcome.page;
      gates.push(...restartOutcome.results);
    }

    // Gate E — Real Output & Copy Audit (--live-ai)
    if (
      options.liveAi &&
      (!isTargeted || (Array.isArray(populatedAreas) && populatedAreas.includes("shortlisted")))
    ) {
      gates.push(
        ...(await timePhase("gateE", () =>
          runGateE_OutputAudit({
            dataDir,
            outDir,
            runStartedAtMs,
          }),
        )),
      );
    }

    // Collect rendered PDF page PNGs + extracted text for visual evidence manifest
    if (
      collectVisualBundle &&
      !runStandaloneOnboarding &&
      (!isTargeted || (Array.isArray(populatedAreas) && populatedAreas.includes("shortlisted")))
    ) {
      pdfEvidence = await timePhase("evidence", () =>
        collectPdfEvidenceBundle({
          dataDir,
          outDir,
          runStartedAtMs,
          liveAi: Boolean(options.liveAi),
        }).catch(() => []),
      );
    }

    // Lightweight Day-1 Onboarding (`fresh-start`) sub-session for synthetic `--full`
    // (unless `--no-onboarding`) or mixed `--area ...,onboarding`.
    if (runOnboardingSubSession) {
      await timePhase("onboarding", async () => {
        await closeElectronAppSafely(app, { timeoutMs: 15_000 }).catch(() => {});
        app = null;
        onboardingDataDir = createRunDir("dogfood-onboarding");
        await seedPresetWorkspace(onboardingDataDir, {
          preset: "fresh-start",
          siteUrls: [],
          resumeFile: undefined,
        });
        const onboardingErrors = { pageErrors: [], consoleErrors: [] };
        const onboardingLaunch = await launchElectronInstance(onboardingErrors, {
          targetDataDir: onboardingDataDir,
          disableModel: true,
        });
        onboardingApp = onboardingLaunch.app;
        const onboardingPage = onboardingLaunch.page;
        // Wait for onboarding landmark + 2 rAFs before capturing Day-1 screen.
        await waitForOnboardingLandmark(onboardingPage);
        const initialOnboardingRecord = await captureOnboardingInitialEvidence({
          app: onboardingApp,
          page: onboardingPage,
          outDir,
          screenshotsDir,
        }).catch(() => null);

        gates.push(
          ...(await runGateA_ActiveLoad({
            app: onboardingApp,
            page: onboardingPage,
            mode: "targeted",
            loadSeconds: 4,
            isSyntheticSeed: true,
            preset: "fresh-start",
            rendererErrors: onboardingErrors,
            screenshotsDir,
            screenshotTag: "onboarding",
            areas: ["onboarding"],
          })),
        );
        gates.push(
          ...(await runGateC_GeometryVisual({
            app: onboardingApp,
            page: onboardingPage,
            isSyntheticSeed: true,
            screenshotsDir,
            screenshotTag: "onboarding",
            areas: ["onboarding"],
            dataDir: onboardingDataDir,
          })),
        );
        const onboardingShots = await captureFullVisualEvidence({
          app: onboardingApp,
          page: onboardingPage,
          outDir,
          screenshotsDir,
          isSyntheticSeed: true,
          areas: ["onboarding"],
          dataDir: onboardingDataDir,
          initialOnboardingRecord,
        });
        evidenceScreenshots.push(...onboardingShots);

        await closeElectronAppSafely(onboardingApp, { timeoutMs: 15_000 }).catch(
          () => {},
        );
        onboardingApp = null;
      });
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
      detail:
        error instanceof Error ? error.stack || error.message : String(error),
      evidence: null,
    });
  } finally {
    await closeElectronAppSafely(onboardingApp, { timeoutMs: 15_000 }).catch(
      () => {},
    );
    await closeElectronAppSafely(app, { timeoutMs: 15_000 }).catch(() => {});
    await modelProxy?.close().catch(() => {});
    await replicaProxy?.close().catch(() => {});
    await model?.close().catch(() => {});
    await replica?.stop().catch(() => {});
    try {
      const blockedChunks = [];
      for (const entry of readdirSync(appDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith("evidence-")) continue;
        const blockedPath = path.join(appDir, entry.name, "blocked-requests.jsonl");
        if (!existsSync(blockedPath)) continue;
        const content = readFileSync(blockedPath, "utf8").trim();
        if (content) blockedChunks.push(content);
      }
      if (blockedChunks.length > 0) {
        writeFileSync(
          path.join(outDir, "blocked-requests.jsonl"),
          `${blockedChunks.join("\n")}\n`,
          "utf8",
        );
      }
    } catch {
      // Best-effort audit preservation only
    }
    removeRunDir(appDir);
    if (options.keep) {
      keepRunDir(dataDir);
      process.stdout.write(`Kept dogfood data dir: ${dataDir}\n`);
      if (onboardingDataDir) {
        keepRunDir(onboardingDataDir);
        process.stdout.write(
          `Kept onboarding dogfood data dir: ${onboardingDataDir}\n`,
        );
      }
    } else {
      removeRunDir(dataDir);
      if (onboardingDataDir) removeRunDir(onboardingDataDir);
    }
  }

  // Propagate any blank/collapsed regions detected on visual evidence screenshots
  // straight into `gate_c_list_paint_and_packing` so silent paint drops during
  // evidence capture can never pass the verdict.
  const evidencePaintAnomalies = evidenceScreenshots
    .filter((s) => (s.paintAudit?.blankCount ?? 0) > 0)
    .map((s) => ({
      id: s.id,
      area: s.area ?? null,
      screen: s.screen,
      viewport: s.viewport,
      theme: s.theme,
      blankRegions: s.paintAudit.blankRegions,
    }));
  if (evidencePaintAnomalies.length > 0) {
    const paintGate = gates.find((g) => g.id === "gate_c_list_paint_and_packing");
    if (paintGate) {
      paintGate.status = "FAIL";
      paintGate.pass = false;
      paintGate.metric = {
        ...(paintGate.metric ?? {}),
        evidencePaintAnomalies,
      };
      const summaryText = evidencePaintAnomalies
        .map(
          (a) =>
            `${a.id}:${a.blankRegions.map((b) => `${b.kind}(${b.reason || "blank"})`).join(",")}`,
        )
        .join("; ");
      paintGate.detail = `${paintGate.detail}; evidenceBlankShots=${evidencePaintAnomalies.length} (${summaryText})`;
    }
  }

  const videoIncluded = Boolean(options.video && !runStandaloneOnboarding);
  const reconciled = reconcileVerdictGates({
    executedGates: gates,
    mode: options.mode,
    areas: options.areas,
    liveAi: options.liveAi,
    videoIncluded,
  });
  const finalGates = reconciled.gates;

  const finishedAt = new Date().toISOString();
  const summary = summarizeGateStatuses(finalGates);
  const blockingGates = finalGates.filter(
    (g) =>
      g.status !== "PASS" && !(g.required === false && g.status === "UNEXERCISED"),
  );
  const passed = finalGates.length > 0 && blockingGates.length === 0;
  const allAreasCovered = Boolean(
    isFull &&
      POPULATED_AREA_IDS.every((id) => options.areas.includes(id)) &&
      (isRealData || options.noOnboarding || options.areas.includes("onboarding")),
  );
  const installEligible = computeInstallEligibility({
    mode: options.mode,
    scope: options.scope,
    passed,
    dirty,
    allAreasCovered,
    videoIncluded,
  });

  const dataKind = isRealData
    ? "real_profile_clone"
    : preset === "quick"
      ? "synthetic_kitchen_sink"
      : `synthetic_${preset.replaceAll("-", "_")}`;

  const manifestPath = collectVisualBundle
    ? path.join(outDir, "evidence-manifest.json")
    : null;
  const councilBriefPath = collectVisualBundle
    ? path.join(outDir, "council-brief.md")
    : null;

  const verdict = {
    schemaVersion: 3,
    sha,
    dirty,
    mode: options.mode,
    scope: options.scope,
    areas: options.areas,
    allAreasCovered,
    videoIncluded,
    installEligible,
    preset,
    network: "block",
    host: os.hostname(),
    platform: process.platform,
    dataKind,
    dbBytes,
    aiMode: options.liveAi ? "live" : "scripted",
    loadOn: options.load,
    passed,
    registeredInvariantCount: reconciled.registeredInvariantCount,
    inScopeInvariantCount: reconciled.inScopeInvariantCount,
    outOfScopeInvariants: reconciled.outOfScopeInvariants,
    summary,
    screenTruthSummary: "screen-truth-summary.json",
    episodicCoverage: "episodic-coverage.json",
    ...(manifestPath ? { evidenceManifest: "evidence-manifest.json" } : {}),
    ...(councilBriefPath ? { councilBrief: "council-brief.md" } : {}),
    ...(seedInfo
      ? {
          seedSummary: {
            preset: seedInfo.preset,
            jobs: seedInfo.jobs,
            sites: seedInfo.sites,
            unratedJobs: seedInfo.unratedJobs,
            shortlistedJobs: seedInfo.shortlistedJobs,
            applications: seedInfo.applications,
            openNeedsYouTasks: seedInfo.openNeedsYouTasks,
            scheduleEvents: seedInfo.scheduleEvents ?? 0,
            scheduleUndated: seedInfo.scheduleUndated ?? 0,
            partialSearchSites: seedInfo.partialSearchSites,
            seedMs: seedInfo.seedMs,
          },
        }
      : {}),
    rendererErrors: {
      pageErrorCount: rendererErrors.pageErrors.length,
      consoleErrorCount: rendererErrors.consoleErrors.length,
      pageErrors: rendererErrors.pageErrors.slice(0, 20),
      consoleErrors: rendererErrors.consoleErrors.slice(0, 20),
    },
    startedAt,
    finishedAt,
    totalDurationMs: Date.now() - runStartedAtMs,
    phaseTimingsMs,
    gates: finalGates,
  };

  const verdictPath = path.join(outDir, "verdict.json");
  const reportPath = path.join(outDir, "report.md");
  const screenTruthSummaryPath = path.join(outDir, "screen-truth-summary.json");
  const episodicCoveragePath = path.join(outDir, "episodic-coverage.json");

  const gateWResult =
    finalGates.find((g) => g.id === "gate_w_human_workflows") ?? null;
  const finalScreenTruthSummary = buildFinalScreenTruthSummary({
    screenTruthSummary,
    gateWResult,
    finishedAt,
    sha,
    dataKind,
  });
  const episodicCoverage = {
    schemaVersion: 1,
    sha,
    timestamp: finishedAt,
    mode: options.mode,
    scope: options.scope,
    dataKind,
    preset,
    areas: options.areas,
    workflows: gateWWorkflows,
  };

  writeFileSync(
    screenTruthSummaryPath,
    JSON.stringify({ sha, dataKind, ...finalScreenTruthSummary }, null, 2),
    "utf8",
  );
  writeFileSync(
    episodicCoveragePath,
    JSON.stringify(episodicCoverage, null, 2),
    "utf8",
  );
  writeFileSync(verdictPath, JSON.stringify(verdict, null, 2), "utf8");
  writeFileSync(
    reportPath,
    renderReportMarkdown(verdict, { pdfs: pdfEvidence }),
    "utf8",
  );

  if (manifestPath && councilBriefPath) {
    const manifest = buildEvidenceManifest({
      verdict,
      outDir,
      screenshots: evidenceScreenshots,
      screenshotsDir,
      clipsDir,
      pdfs: pdfEvidence,
      seedInfo,
      councilBriefPath,
      liveAssistantClip,
    });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    const councilBriefMd = annotateCouncilBriefWithTruthStatus(
      renderCouncilBriefMarkdown({
        verdict,
        manifest,
        screenshots: manifest.screenshots,
        clips: manifest.clips,
        pdfs: manifest.pdfs,
        screenTruthSummary: finalScreenTruthSummary,
      }),
      finalScreenTruthSummary,
    );
    writeFileSync(councilBriefPath, councilBriefMd, "utf8");
  }

  const timingBreakdown = Object.entries(phaseTimingsMs)
    .map(([k, ms]) => `${k}=${(ms / 1000).toFixed(1)}s`)
    .join(", ");
  process.stdout.write(
    `\nDogfood ${passed ? "PASSED" : "FAILED"} ` +
      `(mode=${options.mode}, scope=${options.scope}, areas=${options.areas.length || "quick"}, installEligible=${installEligible}, video=${videoIncluded}; ` +
      `PASS=${summary.PASS}, FAIL=${summary.FAIL}, UNEXERCISED=${summary.UNEXERCISED}, INCONCLUSIVE=${summary.INCONCLUSIVE}, HARNESS_ERROR=${summary.HARNESS_ERROR})\n` +
      `  timings:  total=${((Date.now() - runStartedAtMs) / 1000).toFixed(1)}s (${timingBreakdown})\n` +
      `  verdict:  ${verdictPath}\n` +
      `  report:   ${reportPath}\n` +
      `  truth:    ${screenTruthSummaryPath}\n` +
      `  episodic: ${episodicCoveragePath}\n` +
      (manifestPath ? `  manifest: ${manifestPath}\n` : "") +
      (councilBriefPath ? `  council:  ${councilBriefPath}\n` : ""),
  );
  if (!passed) {
    for (const failed of blockingGates) {
      process.stderr.write(
        `  ${failed.status} [${failed.id}] (${failed.bugRef}): ${failed.detail}\n`,
      );
    }
  }

  return {
    exitCode: passed ? 0 : 1,
    verdict,
    verdictPath,
    reportPath,
    screenTruthSummaryPath,
    episodicCoveragePath,
    manifestPath,
    councilBriefPath,
  };
}

/**
 * Builds the authoritative `screen-truth-summary.json` payload.
 * NEVER returns `ok: true` when `gate_w_human_workflows` errored (`HARNESS_ERROR`),
 * failed (`FAIL`), or did not execute (`NOT_EXECUTED` / `UNEXERCISED`).
 */
export function buildFinalScreenTruthSummary({
  screenTruthSummary = null,
  gateWResult = null,
  finishedAt = new Date().toISOString(),
  sha = "unknown",
  dataKind = "unknown",
} = {}) {
  const status = gateWResult?.status ?? "NOT_EXECUTED";
  const detail =
    gateWResult && status !== "PASS"
      ? String(gateWResult.detail || status)
      : "Gate W truth sweep did not execute for this area/mode scope.";

  if (!screenTruthSummary) {
    const issueKind =
      status === "NOT_EXECUTED"
        ? "gate_w_not_executed"
        : `gate_w_${String(status).toLowerCase()}`;
    return {
      generatedAt: finishedAt,
      sha,
      dataKind,
      ok: false,
      status,
      error: detail,
      checkedEquations: [],
      missingObservations: [],
      issues: [{ kind: issueKind, detail }],
      sqlite: null,
      screens: {},
      note: detail,
    };
  }

  const gateWFailed = status !== "PASS";
  const existingIssues = Array.isArray(screenTruthSummary.issues)
    ? screenTruthSummary.issues
    : [];
  const nextIssues =
    gateWFailed && existingIssues.length === 0
      ? [
          ...existingIssues,
          { kind: `gate_w_${String(status).toLowerCase()}`, detail },
        ]
      : existingIssues;

  return {
    ...screenTruthSummary,
    status,
    ok: Boolean(screenTruthSummary.ok) && !gateWFailed,
    ...(gateWFailed ? { error: detail, issues: nextIssues } : {}),
  };
}

/**
 * Surfaces exact Gate W status & error in `council-brief.md` whenever
 * `screen-truth-summary.json` is not passing (e.g. `HARNESS_ERROR`, `FAIL`, `NOT_EXECUTED`).
 */
export function annotateCouncilBriefWithTruthStatus(
  councilBriefMd,
  screenTruthSummary,
) {
  if (
    typeof councilBriefMd !== "string" ||
    !screenTruthSummary ||
    screenTruthSummary.ok
  ) {
    return councilBriefMd;
  }
  const status = screenTruthSummary.status ?? "FAIL";
  const errorText = String(
    screenTruthSummary.error || screenTruthSummary.note || status,
  )
    .replace(/\s+/g, " ")
    .trim();
  const statusLine = `- **Gate W Truth Status:** \`${status}\` — ${errorText}`;
  const marker = "- **Truth Equations Verdict:**";
  const idx = councilBriefMd.indexOf(marker);
  if (idx === -1) return `${councilBriefMd}\n${statusLine}\n`;
  const lineEnd = councilBriefMd.indexOf("\n", idx);
  if (lineEnd === -1) return `${councilBriefMd}\n${statusLine}`;
  return `${councilBriefMd.slice(0, lineEnd + 1)}${statusLine}\n${councilBriefMd.slice(lineEnd + 1)}`;
}

const invokedDirectly = (() => {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  try {
    return (
      path.resolve(fileURLToPath(import.meta.url)) === path.resolve(entryPath)
    );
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
