#!/usr/bin/env node
// `pnpm dogfood`: automated whole-app verification gate & isolated preset
// launcher for Nestor Desktop.
// Exercises active background load, permanent UI/state invariants, worst-case
// geometry, optional 30fps smoothness clip, optional live-AI output audit, and
// organized multi-state AI visual evidence bundles (`evidence-manifest.json`).
// Exits non-zero (1) on ANY failing gate and writes `<out>/verdict.json` +
// `<out>/report.md` (consumed by `pnpm desktop:install`).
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
  captureFullVisualEvidence,
  closeElectronAppSafely,
  collectPdfEvidenceBundle,
  runGateA_ActiveLoad,
  runGateB_ControlCrawler,
  runGateC_GeometryVisual,
  runGateD_SmoothnessClip,
  runGateE_OutputAudit,
  runGateF_RestartPersistence,
  runGateF_ShellAndCompanion,
} from "./dogfood-invariants.mjs";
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

const HELP = `dogfood: automated whole-app verification gate & preset launcher for Nestor Desktop

Usage:
  pnpm dogfood --quick [--preset <name>] [--out <dir>] [--app-dir <path>]
  pnpm dogfood --full [--preset <name> | --data <real-profile-dir>] [--live-ai] [--video] [--minutes 5] [--out <dir>] [--app-dir <path>]
  pnpm dogfood --open [--preset <name> | --data <real-profile-dir>] [--live-ai] [--keep] [--out <dir>] [--app-dir <path>]
  pnpm dogfood --seed-only [--preset <name>] [--out <dir>]

Modes:
  --quick             Fast automated gate (default preset: quick)
  --full              Full pre-install gate + AI visual evidence bundle + restart persistence (default preset: scale when --data is omitted)
  --open              Launch an isolated interactive Nestor window in any preset state (network stays blocked; never touches real profile)
  --seed-only         Seed a synthetic preset workspace on disk and print its path without launching Electron

Presets (--preset <name>):
  quick               Worst-case kitchen-sink seed (~255 jobs, 18 replica sites, all simultaneous Shortlisted banners)
  scale               Big fake-data stress seed (2,500+ jobs, 48 replica sites, 250+ shortlisted, 220+ applications, 25+ Needs you)
  needs-you-storm     Heavy Needs You (45+ open tasks), multi-job sibling-employer blockers, and 12+ uncertain sends
  daily-run           Daily Run enabled + cycle history + interrupted search sites (Continue reading) + live mid-cycle run
  fresh-start         Empty day-1 onboarding state (0 jobs, 0 sites, no resume, no API key)

Options:
  --preset <name>     Synthetic scale/state preset (${DOGFOOD_PRESETS.join(", ")})
  --data <dir>        Safe private clone of a real profile data folder (VACUUM INTO snapshot;
                      network stays blocked and synthetic mutations are disabled)
  --load              Enable active background Search/Fit/Resume load (on by default)
  --live-ai           Use configured live AI provider (.env) and run Gate E PDF copy audit
  --video             Record 8-12s 30fps smoothness clip (Gate D) into <out>/clips/
  --minutes <n>       Active-load duration budget in minutes for --full (default 5)
  --out <dir>         Output directory for verdict.json, report.md, evidence-manifest.json, screenshots, clips
                      (or target data directory for --seed-only)
  --app-dir <path>    Path to built apps/desktop/out directory (default apps/desktop/out)
  --keep              Keep temporary cloned/seeded data directory for debugging
  -h, --help          Show this help text
`;

export function parseDogfoodArgs(argv = []) {
  const options = {
    mode: null,
    preset: null,
    explicitPreset: false,
    data: null,
    open: false,
    seedOnly: false,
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
    else if (arg === "--open") options.open = true;
    else if (arg === "--seed-only") options.seedOnly = true;
    else if (arg === "--load") options.load = true;
    else if (arg === "--live-ai") options.liveAi = true;
    else if (arg === "--video") options.video = true;
    else if (arg === "--keep") options.keep = true;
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

  if (options.help) return options;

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

  if (!options.mode) {
    options.mode =
      options.data ||
      options.video ||
      options.liveAi ||
      options.preset === "scale"
        ? "full"
        : "quick";
  }

  if (!options.data && !options.preset) {
    options.preset = options.mode === "full" ? "scale" : "quick";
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
      preset,
      siteUrls,
      resumeFile,
    });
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

function renderReportMarkdown(verdict) {
  const s = verdict.summary ?? summarizeGateStatuses(verdict.gates);
  const lines = [
    `# Nestor Dogfood Verdict — ${verdict.passed ? "PASS" : "FAIL"}`,
    "",
    `- **Commit SHA:** \`${verdict.sha}\` (dirty: \`${verdict.dirty}\`)`,
    `- **Mode:** \`${verdict.mode}\` | **Preset:** \`${verdict.preset ?? "real-profile"}\` | **Network:** \`${verdict.network}\``,
    `- **Host:** \`${verdict.host}\` (\`${verdict.platform}\`)`,
    `- **Data:** \`${verdict.dataKind}\` (DB: ${Math.round((verdict.dbBytes / (1024 * 1024)) * 100) / 100} MB)`,
    `- **AI Mode:** \`${verdict.aiMode}\` | **Active Load:** \`${verdict.loadOn}\``,
    `- **Window:** ${verdict.startedAt} → ${verdict.finishedAt}`,
    `- **Counts:** PASS=${s.PASS}, FAIL=${s.FAIL}, UNEXERCISED=${s.UNEXERCISED}, INCONCLUSIVE=${s.INCONCLUSIVE}, HARNESS_ERROR=${s.HARNESS_ERROR} (registered: ${DOGFOOD_INVARIANT_IDS.length})`,
    ...(verdict.evidenceManifest
      ? [`- **Evidence Manifest:** \`${verdict.evidenceManifest}\``]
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
  lines.push("");
  return lines.join("\n");
}

function buildEvidenceManifest({
  verdict,
  outDir,
  screenshots,
  clipsDir,
  pdfs,
  seedInfo,
}) {
  const clips = [];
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
    clips.push({
      id: "smoothness-10s-30fps",
      description:
        "Timestamp-accurate 30fps smoothness clip (scrolling + switching screens under active Search/Fit load)",
      mp4RelativePath: mp4Path
        ? path.relative(outDir, mp4Path).replaceAll("\\", "/")
        : null,
      mp4AbsolutePath: mp4Path,
      metricsRelativePath: path
        .relative(outDir, metricsPath)
        .replaceAll("\\", "/"),
      metricsAbsolutePath: metricsPath,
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
      stutterPct: metrics?.stutterPct ?? 0,
      perFrameGapsMs: metrics?.perFrameGapsMs ?? null,
      scrollMotionByScreen: metrics?.scrollMotionByScreen ?? [],
      shortlistedSwitchDuringClip: metrics?.shortlistedSwitchDuringClip ?? null,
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
        screen: s.screen,
        viewport: s.viewport,
        theme: s.theme,
        blankRegions: s.paintAudit.blankRegions,
      })),
  };

  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    sha: verdict.sha,
    dirty: verdict.dirty,
    mode: verdict.mode,
    preset: verdict.preset,
    dataKind: verdict.dataKind,
    network: verdict.network,
    platform: verdict.platform,
    host: verdict.host,
    outDir,
    seedSummary: seedInfo
      ? {
          preset: seedInfo.preset,
          jobs: seedInfo.jobs,
          sites: seedInfo.sites,
          unratedJobs: seedInfo.unratedJobs,
          shortlistedJobs: seedInfo.shortlistedJobs,
          applications: seedInfo.applications,
          openNeedsYouTasks: seedInfo.openNeedsYouTasks,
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
      generatedSamplesMd: existsSync(samplesPath)
        ? "generated-samples.md"
        : null,
    },
    screenshots,
    clips,
    pdfs,
  };
}

async function runSeedOnly(options) {
  const preset = options.preset ?? "quick";
  const targetDir =
    options.out ??
    mkdtempSync(path.join(tempRoot, `nestor-dogfood-seed-${preset}-`));
  mkdirSync(targetDir, { recursive: true });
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
      `  apps:        ${seedInfo.applications} | open Needs you: ${seedInfo.openNeedsYouTasks}\n` +
      `  summaryJson: ${summaryPath}\n`,
  );
  return { exitCode: 0, verdict: null, dataDir: targetDir, seedInfo };
}

async function runOpenInteractive(options) {
  const isRealData = Boolean(options.data);
  const preset = isRealData ? null : (options.preset ?? "scale");
  const dataDir =
    options.out ??
    mkdtempSync(
      path.join(tempRoot, `nestor-dogfood-open-${preset ?? "real"}-`),
    );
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
      args: ["-r", path.join(import.meta.dirname, "instance-patch.cjs"), appDir],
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
        .evaluate(async (jobId) => {
          await window.nestor?.jobFinder?.saveJobCoverLetter?.({
            jobId,
            text: "Dear Aurora Systems hiring team,\n\nI have led local-first Electron and SQLite desktop systems at Northwind Studio and would love to bring that performance craft to your Staff Platform Engineer role.\n\nBest,\nRiley Okafor",
          });
        }, seedInfo.kitchenSinkJobId)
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
    rmSync(appDir, { recursive: true, force: true });
    if (options.keep || options.out) {
      process.stdout.write(`Kept isolated dogfood data dir: ${dataDir}\n`);
    } else {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
}

export async function runDogfood(argv = process.argv.slice(2)) {
  const options = parseDogfoodArgs(argv);
  if (options.help) {
    process.stdout.write(HELP);
    return { exitCode: 0, verdict: null };
  }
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
  const preset = isRealData ? null : (options.preset ?? "quick");
  const dataDir = mkdtempSync(path.join(tempRoot, "nestor-dogfood-data-"));
  const appDir = createIsolatedAppCopy(options.appDir);

  let replica = null;
  let model = null;
  let app = null;
  const gates = [];
  const rendererErrors = { pageErrors: [], consoleErrors: [] };
  let dbBytes = 0;
  let seedInfo = null;
  let evidenceScreenshots = [];
  let pdfEvidence = [];

  try {
    if (isRealData) {
      const cloned = cloneProfileDataDir(options.data, dataDir);
      dbBytes = cloned.dbBytes;
    } else if (preset === "fresh-start") {
      seedInfo = await seedPresetWorkspace(dataDir, {
        preset,
        siteUrls: [],
        resumeFile: undefined,
      });
      const sqlitePath = path.join(dataDir, "job-finder.sqlite");
      dbBytes = existsSync(sqlitePath) ? statSync(sqlitePath).size : 0;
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
      const sqlitePath = path.join(dataDir, "job-finder.sqlite");
      dbBytes = existsSync(sqlitePath) ? statSync(sqlitePath).size : 0;
    }

    const { _electron } = requireDesktop("playwright");
    const launchElectronInstance = async (errorBucket) => {
      const launchedApp = await _electron.launch({
        executablePath: requireDesktop("electron"),
        args: ["-r", path.join(import.meta.dirname, "instance-patch.cjs"), appDir],
        cwd: desktopDir,
        env: buildLaunchEnv(appDir, dataDir, {
          liveAi: options.liveAi,
          modelEnv: preset === "fresh-start" ? undefined : model?.env,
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
      return { app: launchedApp, page: launchedPage };
    };

    const initialLaunch = await launchElectronInstance(rendererErrors);
    app = initialLaunch.app;
    let page = initialLaunch.page;

    // Save a Cover Letter on Shortlisted Job 1 so ALL simultaneous banners + cover letter are active!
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

    // Gate A — Active-Load Responsiveness, Memory, Focus, CLS & Dropdown Stability
    gates.push(
      ...(await runGateA_ActiveLoad({
        app,
        page,
        mode: options.mode,
        minutes: options.minutes,
        isSyntheticSeed: !isRealData,
        preset,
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

    // Gate C — Worst-Case Geometry, Raw-Text, Overflow, Wheel & Banner Invariants
    gates.push(
      ...(await runGateC_GeometryVisual({
        app,
        page,
        isSyntheticSeed: !isRealData,
        screenshotsDir,
      })),
    );

    // Full AI Visual Evidence Bundle (--full): light + dark + narrow + Live Assistant + Assistant history
    if (options.mode === "full") {
      if (preset === "daily-run") {
        await page
          .evaluate(async () => {
            await window.nestor?.dailyRun?.action?.({ action: "run_now" });
          })
          .catch(() => {});
        await page.waitForTimeout(450);
      }
      evidenceScreenshots = await captureFullVisualEvidence({
        app,
        page,
        outDir,
        screenshotsDir,
        isSyntheticSeed: !isRealData,
      });
    }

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

    // Gate F (Part 1) — Companion Sync/Staleness, Live Assistant Shell & Nav Survival (runs in --quick & --full)
    gates.push(
      ...(await runGateF_ShellAndCompanion({
        app,
        page,
        dataDir,
        appDir,
        isSyntheticSeed: !isRealData,
        preset,
        seedInfo,
        rendererErrors,
        screenshotsDir,
      })),
    );

    // Gate F (Part 2) — Clean Shutdown SQLite Integrity + Full Relaunch Persistence (--full)
    if (options.mode === "full") {
      const restartOutcome = await runGateF_RestartPersistence({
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
      });
      app = restartOutcome.app;
      page = restartOutcome.page;
      gates.push(...restartOutcome.results);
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

    // Collect rendered PDF page PNGs + extracted text for `--full` evidence manifest
    if (options.mode === "full") {
      pdfEvidence = await collectPdfEvidenceBundle({
        dataDir,
        outDir,
        runStartedAtMs,
      }).catch(() => []);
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
    await closeElectronAppSafely(app, { timeoutMs: 15_000 }).catch(() => {});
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
    rmSync(appDir, { recursive: true, force: true });
    if (options.keep) {
      process.stdout.write(`Kept dogfood data dir: ${dataDir}\n`);
    } else {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }

  // Propagate any blank/collapsed regions detected on `--full` evidence screenshots
  // straight into `gate_c_list_paint_and_packing` so silent paint drops during
  // evidence capture can never pass the verdict.
  const evidencePaintAnomalies = evidenceScreenshots
    .filter((s) => (s.paintAudit?.blankCount ?? 0) > 0)
    .map((s) => ({
      id: s.id,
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

  const finishedAt = new Date().toISOString();
  const summary = summarizeGateStatuses(gates);
  const blockingGates = gates.filter(
    (g) =>
      g.status !== "PASS" && !(g.required === false && g.status === "UNEXERCISED"),
  );
  const passed = gates.length > 0 && blockingGates.length === 0;
  const dataKind = isRealData
    ? "real_profile_clone"
    : preset === "quick"
      ? "synthetic_kitchen_sink"
      : `synthetic_${preset.replaceAll("-", "_")}`;

  const manifestPath =
    options.mode === "full" ? path.join(outDir, "evidence-manifest.json") : null;

  const verdict = {
    sha,
    dirty,
    mode: options.mode,
    preset,
    network: "block",
    host: os.hostname(),
    platform: process.platform,
    dataKind,
    dbBytes,
    aiMode: options.liveAi ? "live" : "scripted",
    loadOn: options.load,
    passed,
    summary,
    ...(manifestPath ? { evidenceManifest: "evidence-manifest.json" } : {}),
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
    gates,
  };

  const verdictPath = path.join(outDir, "verdict.json");
  const reportPath = path.join(outDir, "report.md");
  writeFileSync(verdictPath, JSON.stringify(verdict, null, 2), "utf8");
  writeFileSync(reportPath, renderReportMarkdown(verdict), "utf8");

  if (manifestPath) {
    const manifest = buildEvidenceManifest({
      verdict,
      outDir,
      screenshots: evidenceScreenshots,
      clipsDir,
      pdfs: pdfEvidence,
      seedInfo,
    });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  }

  process.stdout.write(
    `\nDogfood ${passed ? "PASSED" : "FAILED"} ` +
      `(PASS=${summary.PASS}, FAIL=${summary.FAIL}, UNEXERCISED=${summary.UNEXERCISED}, INCONCLUSIVE=${summary.INCONCLUSIVE}, HARNESS_ERROR=${summary.HARNESS_ERROR})\n` +
      `  verdict:  ${verdictPath}\n` +
      `  report:   ${reportPath}\n` +
      (manifestPath ? `  manifest: ${manifestPath}\n` : ""),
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
    manifestPath,
  };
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
