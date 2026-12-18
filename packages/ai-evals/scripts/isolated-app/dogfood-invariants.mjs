// Permanent `pnpm dogfood` invariants and gate runners (Gates A–E).
// Every owner-reported bug becomes a durable dogfood capability check registered
// in `DOGFOOD_INVARIANTS` so regressions cannot silently slip through.
// Offline QA sensors only — never runtime product vetoes (ADR 0079).
import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { requireDesktop } from "./common.mjs";
import {
  p95,
  readMainHealth,
  sampleApp,
  watchMainHealth,
  workState,
} from "./perf-sample.mjs";

const execFileAsync = promisify(execFile);

/**
 * Explicit 5-status honesty taxonomy: never convert missing targets,
 * 0 interactions, 0 extracted PDFs, or unavailable telemetry into PASS.
 */
export const DOGFOOD_STATUSES = Object.freeze([
  "PASS",
  "FAIL",
  "UNEXERCISED",
  "INCONCLUSIVE",
  "HARNESS_ERROR",
]);

/**
 * Registered permanent dogfood invariants (aligned to Dec 18 #1–#18 numbering).
 * Verified by `pnpm structure:check` so invariant IDs cannot be silently deleted.
 */
export const DOGFOOD_INVARIANTS = Object.freeze([
  // Gate A — Active-Load Responsiveness, Disk I/O & Dropdown Stability
  {
    id: "gate_a_workload_overlap",
    bugRef: "#6",
    gate: "A",
    title: "Background workload actively advances while user interacts",
  },
  {
    id: "gate_a_main_event_loop_stalls",
    bugRef: "#6",
    gate: "A",
    title: "Main-process event loop stalls & delay stay <= 500ms under active load",
  },
  {
    id: "gate_a_interaction_p95",
    bugRef: "#6",
    gate: "A",
    title: "Renderer interaction p95 latency stays <= 200ms with LoAF/rAF telemetry",
  },
  {
    id: "gate_a_window_responding",
    bugRef: "#6",
    gate: "A",
    title: "App window stays responding with real main-process IPC pings",
  },
  {
    id: "gate_a_dropdown_stability",
    bugRef: "#2",
    gate: "A",
    title: "Open <select> dropdowns on Applications & Shortlisted stay open and stick",
  },
  {
    id: "gate_a_daily_run_honest_progress",
    bugRef: "#13/#15",
    gate: "A",
    title: "Daily run reports honest state and survives Continue reading / controls",
  },
  // Gate B — Dead-Control, Isolation & State-Persistence Crawler
  {
    id: "gate_b_01_applying_controls",
    bugRef: "#1",
    gate: "B",
    title: "Applications -> Applying exposes Resume and Open browser",
  },
  {
    id: "gate_b_03_needs_you_uppercase_choice",
    bugRef: "#3",
    gate: "B",
    title: "Needs you accepts uppercase NO choice and persists without validation error",
  },
  {
    id: "gate_b_04_05_uncertain_sends_order_and_isolation",
    bugRef: "#4/#5",
    gate: "B",
    title:
      "Uncertain send rows keep uniform button order and per-row Check with AI isolation",
  },
  {
    id: "gate_b_07_shortlisted_click_to_edit",
    bugRef: "#7",
    gate: "B",
    title:
      "Real pointer click on resume preview opens Edit and focuses matching target",
  },
  {
    id: "gate_b_08_needs_you_skip_grammar",
    bugRef: "#8",
    gate: "B",
    title: "Needs you skip status text has grammatical singular/plural copy",
  },
  {
    id: "gate_b_09_shortlisted_changes_persistence",
    bugRef: "#9",
    gate: "B",
    title: "Shortlisted Changes tab stays active when switching jobs",
  },
  {
    id: "gate_b_12_profile_suggestions_clean_and_focus",
    bugRef: "#12",
    gate: "B",
    title:
      "Profile hides ghost null suggestions and Edit this focuses a real form control",
  },
  {
    id: "gate_b_18_settings_tab_scroll_spy",
    bugRef: "#18",
    gate: "B",
    title:
      "Settings tabs retain aria-current='location' after scroll settles",
  },
  // Gate C — Worst-Case Geometry & Visual Invariants
  {
    id: "gate_c_10_shortlisted_paper_height",
    bugRef: "#10",
    gate: "C",
    title:
      "Shortlisted resume paper keeps >= 55% viewport height and >= 380px with all banners",
  },
  {
    id: "gate_c_11_applications_stage_pills",
    bugRef: "#11",
    gate: "C",
    title:
      "Applications shows Assessment inline at 1280x720+ with no duplicate Interview pills",
  },
  {
    id: "gate_c_16_profile_background_structure",
    bugRef: "#16",
    gate: "C",
    title:
      "Profile Background has distinct Projects/Links/Languages headings with no X | X or duplicate URLs",
  },
  // Gate D — Short 30fps Smoothness Video Clip
  {
    id: "gate_d_smoothness_clip",
    bugRef: "#6",
    gate: "D",
    title:
      "Timestamp-accurate 30fps smoothness clip under active load stays within frame-gap budget",
  },
  // Gate E — Real Output & Copy Audit
  {
    id: "gate_e_resume_copy_audit",
    bugRef: "#14/#17",
    gate: "E",
    title:
      "Freshly generated resume PDFs contain no leaked prompt phrases or broken summaries/layout",
  },
]);

export const DOGFOOD_INVARIANT_IDS = Object.freeze(
  DOGFOOD_INVARIANTS.map((entry) => entry.id),
);

function makeGateResult(
  id,
  { status, required = true, metric, threshold, detail, evidence = null },
) {
  const normalizedStatus = DOGFOOD_STATUSES.includes(status)
    ? status
    : "HARNESS_ERROR";
  const meta = DOGFOOD_INVARIANTS.find((item) => item.id === id);
  return {
    id,
    bugRef: meta?.bugRef ?? "n/a",
    gate: meta?.gate ?? "?",
    status: normalizedStatus,
    pass: normalizedStatus === "PASS",
    required: Boolean(required),
    metric,
    threshold,
    detail,
    evidence,
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function captureWindowPng(app, page, filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    const win = await app.browserWindow(page);
    const pngBase64 = await win.evaluate(async (browserWindow) =>
      (await browserWindow.webContents.capturePage()).toPNG().toString("base64"),
    );
    writeFileSync(filePath, Buffer.from(pngBase64, "base64"));
    return filePath;
  } catch {
    await page.screenshot({ path: filePath, fullPage: false });
    return filePath;
  }
}

/**
 * Clicks a sidebar/topbar destination button even when it includes live count badges
 * (e.g. "Needs you 5", "Find jobs 204", "Shortlisted 2 to review", "Applications 4 total").
 */
async function navTo(page, name) {
  const pattern = new RegExp(
    `^${escapeRegex(name)}(?:[:\\s]+\\d[\\d,]*(?:\\s+.*)?)?$`,
    "i",
  );
  const shellChrome = page.locator(
    'aside[aria-label="Job Finder sidebar"], header:not(main header)',
  );
  const button = shellChrome.getByRole("button", { name: pattern }).first();
  await button.waitFor({ state: "visible", timeout: 15_000 });
  await button.click();
  await page.waitForTimeout(350);
}

async function setWindowContentSize(app, page, width, height) {
  const win = await app.browserWindow(page);
  await win.evaluate(
    (browserWindow, { w, h }) => {
      browserWindow.setMinimumSize(Math.min(w, 960), Math.min(h, 640));
      browserWindow.setContentSize(w, h);
    },
    { w: width, h: height },
  );
  await page.waitForTimeout(450);
}

/**
 * Closes the Assistant sidebar cleanly when open (real profiles often persist it
 * open by default, which narrows `<main>` at 1280x720 into stacked detail-sheet mode).
 */
async function ensureAssistantClosed(page) {
  const toggle = page
    .locator(
      '[data-assistant-toggle], header:not(main header) button:has-text("Assistant")',
    )
    .first();
  const sidebar = page
    .locator('aside[data-assistant-sidebar], aside[aria-label="Assistant"]')
    .first();

  const isOpen = async () => {
    const pressed =
      (await toggle.count().catch(() => 0)) > 0 &&
      (await toggle.getAttribute("aria-pressed").catch(() => null)) === "true";
    const visible =
      (await sidebar.count().catch(() => 0)) > 0 &&
      (await sidebar.isVisible().catch(() => false));
    return pressed || visible;
  };

  if (!(await isOpen())) return false;

  const closeBtn = sidebar
    .getByRole("button", { name: /Close the assistant|Close/i })
    .first();
  if (
    (await closeBtn.count().catch(() => 0)) > 0 &&
    (await closeBtn.isVisible().catch(() => false))
  ) {
    await closeBtn.click({ timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(350);
  }

  if (
    (await isOpen()) &&
    (await toggle.count().catch(() => 0)) > 0 &&
    (await toggle.isVisible().catch(() => false))
  ) {
    await toggle.click({ timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(350);
  }

  return true;
}

/**
 * Inspects whether a stacked detail sheet (`[data-detail-sheet-panel]`) is currently
 * overlaid on top of list rows and whether it already renders a resume preview.
 */
async function getDetailSheetOverlayState(page) {
  return page
    .evaluate(() => {
      const panel = document.querySelector("[data-detail-sheet-panel]");
      const panelVisible = Boolean(
        panel && (panel.checkVisibility?.() ?? panel.offsetParent !== null),
      );
      const pos = panel ? getComputedStyle(panel).position : "";
      const covering = panelVisible && (pos === "absolute" || pos === "fixed");
      const hasIframe = Boolean(
        panel &&
          [...panel.querySelectorAll("iframe")].some(
            (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
          ),
      );
      const hasResumeWriting = Boolean(
        panel && panel.querySelector("[data-resume-writing]"),
      );
      const hasResumeBtn = Boolean(
        panel &&
          [...panel.querySelectorAll("button")].some(
            (b) =>
              /^Resume$/i.test((b.textContent ?? "").trim()) &&
              (b.checkVisibility?.() ?? b.offsetParent !== null),
          ),
      );
      return {
        covering,
        hasPreview: hasIframe || hasResumeWriting,
        hasIframe,
        hasResumeBtn,
      };
    })
    .catch(() => ({
      covering: false,
      hasPreview: false,
      hasIframe: false,
      hasResumeBtn: false,
    }));
}

async function dismissDetailSheetIfCovering(page) {
  const state = await getDetailSheetOverlayState(page);
  if (!state.covering) return false;
  const backBtn = page
    .locator(
      '[data-detail-sheet-panel] [data-detail-sheet-back] button, [data-detail-sheet-panel] button:has-text("Back to")',
    )
    .first();
  if (
    (await backBtn.count().catch(() => 0)) > 0 &&
    (await backBtn.isVisible().catch(() => false))
  ) {
    await backBtn.click({ timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(250);
    return true;
  }
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(250);
  return true;
}

async function clickNavFast(page, name) {
  const pattern = new RegExp(
    `^${escapeRegex(name)}(?:[:\\s]+\\d[\\d,]*(?:\\s+.*)?)?$`,
    "i",
  );
  const shellChrome = page.locator(
    'aside[aria-label="Job Finder sidebar"], header:not(main header)',
  );
  const button = shellChrome.getByRole("button", { name: pattern }).first();
  if (
    (await button.count().catch(() => 0)) > 0 &&
    (await button.isVisible().catch(() => false))
  ) {
    await button.click({ timeout: 2_500 }).catch(() => {});
    await page.waitForTimeout(60);
    return true;
  }
  return false;
}

async function moveMouseToScrollableMain(page) {
  const pt = await page
    .evaluate(() => {
      const main = document.querySelector("main");
      if (!main) return { x: 640, y: 360 };
      const candidates = [main, ...main.querySelectorAll("*")].filter((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 120) return false;
        const style = getComputedStyle(el);
        return (
          /(auto|scroll)/.test(style.overflowY) &&
          el.scrollHeight > el.clientHeight + 20
        );
      });
      candidates.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return rb.width * rb.height - ra.width * ra.height;
      });
      const target = candidates[0] ?? main;
      const rect = target.getBoundingClientRect();
      return {
        x: Math.round(rect.left + rect.width * 0.5),
        y: Math.round(rect.top + rect.height * 0.5),
      };
    })
    .catch(() => ({ x: 640, y: 360 }));
  await page.mouse.move(pt.x, pt.y).catch(() => {});
}

/** Pure helper building FFmpeg args for timestamp-accurate 30fps smoothness clips. */
export function buildFfmpegSmoothnessArgs(concatPath, mp4Path) {
  return [
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatPath,
    "-fps_mode",
    "cfr",
    "-r",
    "30",
    "-vf",
    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    mp4Path,
  ];
}

/**
 * Samples OS-level process disk read bytes (when genuinely supported) and window
 * responding state. On macOS, `lsof` offsets are NOT read bytes, so diskReadStatus
 * is honestly reported as "unavailable".
 */
async function sampleProcessIoAndResponding(rootPid) {
  if (process.platform === "win32") {
    try {
      const script = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, ReadTransferCount
$ids = @(${rootPid}); $added = $true
while ($added) { $added = $false; foreach ($p in $all) { if ($ids -contains $p.ParentProcessId -and -not ($ids -contains $p.ProcessId)) { $ids += $p.ProcessId; $added = $true } } }
$readBytes = ($all | Where-Object { $ids -contains $_.ProcessId } | Measure-Object ReadTransferCount -Sum).Sum
$mainProc = Get-Process -Id ${rootPid} -ErrorAction SilentlyContinue
@{ readBytes = [int64]$readBytes; responding = if ($mainProc) { [bool]$mainProc.Responding } else { $false } } | ConvertTo-Json -Compress`;
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true, timeout: 10_000 },
      );
      const parsed = JSON.parse(stdout.trim());
      return {
        readBytes: Number(parsed.readBytes ?? 0),
        diskReadStatus: "measured",
        responding: Boolean(parsed.responding),
        source: "win32_cim",
      };
    } catch {
      return {
        readBytes: null,
        diskReadStatus: "unavailable",
        responding: null,
        source: "win32_unavailable",
      };
    }
  }

  if (process.platform === "linux") {
    try {
      const ioText = readFileSync(`/proc/${rootPid}/io`, "utf8");
      const match = /read_bytes:\s*(\d+)/.exec(ioText);
      return {
        readBytes: match ? Number(match[1]) : null,
        diskReadStatus: match ? "measured" : "unavailable",
        responding: true,
        source: "proc_io",
      };
    } catch {
      return {
        readBytes: null,
        diskReadStatus: "unavailable",
        responding: null,
        source: "linux_unavailable",
      };
    }
  }

  // macOS: check process liveness via `ps`; do NOT mislabel `lsof` file offsets as disk read bytes.
  try {
    const { stdout } = await execFileAsync(
      "ps",
      ["-o", "pid=,stat=", "-p", String(rootPid)],
      { timeout: 5_000 },
    );
    const trimmed = stdout.trim();
    const alive = trimmed.length > 0;
    const isUninterruptible = /\bU/.test(trimmed);
    return {
      readBytes: null,
      diskReadStatus: "unavailable",
      responding: alive && !isUninterruptible,
      source: "darwin_ps",
    };
  } catch {
    return {
      readBytes: null,
      diskReadStatus: "unavailable",
      responding: false,
      source: "darwin_unavailable",
    };
  }
}

async function installRendererPerfObservers(page) {
  await page.evaluate(() => {
    if (window.__dogfoodPerfInstalled) return;
    window.__dogfoodPerfInstalled = true;
    const perf = (window.__dogfoodPerf = {
      events: [],
      longTasks: [],
      loafs: [],
      layoutShifts: [],
      cls: 0,
      rafScrollGapsMs: [],
      rafMeterRunning: false,
      rafHandle: null,
    });

    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.interactionId) {
            perf.events.push({
              start: Math.round(entry.startTime),
              dur: Math.round(entry.duration),
              name: entry.name,
            });
          }
        }
      }).observe({ type: "event", buffered: true, durationThreshold: 16 });
    } catch {
      /* Event Timing unsupported */
    }

    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          perf.longTasks.push({
            start: Math.round(entry.startTime),
            dur: Math.round(entry.duration),
          });
        }
      }).observe({ type: "longtask", buffered: true });
    } catch {
      /* Long Tasks unsupported */
    }

    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const scripts = Array.isArray(entry.scripts)
            ? entry.scripts
                .map((s) => ({
                  sourceURL: String(s.sourceURL || "").split("/").slice(-2).join("/"),
                  functionName: s.sourceFunctionName || s.invoker || "(anonymous)",
                  duration: Math.round(s.duration || 0),
                }))
                .sort((a, b) => b.duration - a.duration)
            : [];
          perf.loafs.push({
            start: Math.round(entry.startTime),
            duration: Math.round(entry.duration),
            blockingDuration: Math.round(entry.blockingDuration || 0),
            topScript: scripts[0] ?? null,
          });
        }
      }).observe({ type: "long-animation-frame", buffered: true });
    } catch {
      /* LoAF unsupported */
    }

    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput && typeof entry.value === "number") {
            perf.cls += entry.value;
            perf.layoutShifts.push({
              start: Math.round(entry.startTime),
              value: Math.round(entry.value * 10000) / 10000,
            });
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      /* Layout Shift unsupported */
    }

    window.__dogfoodStartRafMeter = () => {
      if (perf.rafMeterRunning) return;
      perf.rafMeterRunning = true;
      let prev = performance.now();
      const tick = (now) => {
        if (!perf.rafMeterRunning) return;
        const delta = now - prev;
        prev = now;
        if (delta > 0 && delta < 30_000) {
          perf.rafScrollGapsMs.push(Math.round(delta * 10) / 10);
        }
        perf.rafHandle = requestAnimationFrame(tick);
      };
      perf.rafHandle = requestAnimationFrame(tick);
    };

    window.__dogfoodStopRafMeter = () => {
      perf.rafMeterRunning = false;
      if (perf.rafHandle !== null) {
        cancelAnimationFrame(perf.rafHandle);
        perf.rafHandle = null;
      }
    };
  });
}

/** Measures a genuine main-process IPC round-trip hitting SQLite / scheduler state. */
async function measureMainIpcPing(page) {
  const start = Date.now();
  const result = await page.evaluate(async () => {
    if (typeof window.nestor?.jobs?.run === "function") {
      const counts = await window.nestor.jobs.run("stage_counts", {});
      return { channel: "jobs.run(stage_counts)", ok: Boolean(counts) };
    }
    if (typeof window.nestor?.dailyRun?.getState === "function") {
      const state = await window.nestor.dailyRun.getState();
      return { channel: "dailyRun.getState", ok: Boolean(state) };
    }
    if (typeof window.nestor?.ping === "function") {
      const ping = await window.nestor.ping();
      return { channel: "system:ping", ok: Boolean(ping) };
    }
    return { channel: "none", ok: false };
  });
  return {
    ms: Date.now() - start,
    channel: result.channel,
    ok: result.ok,
  };
}

/** Reads search progress counters directly from `window.nestor.jobs.run("search_status", {})`. */
async function readSearchSnapshot(page) {
  return page.evaluate(async () => {
    if (typeof window.nestor?.jobs?.run !== "function") {
      return {
        running: false,
        state: "unavailable",
        sourcesDone: 0,
        sourcesTotal: 0,
        found: 0,
        added: 0,
        detail: "unavailable",
      };
    }
    const status = await window.nestor.jobs.run("search_status", {});
    const search = status?.search ?? null;
    return {
      running: search?.state === "running",
      state: search?.state ?? "idle",
      sourcesDone: Number(search?.sourcesDone ?? 0),
      sourcesTotal: Number(search?.sourcesTotal ?? 0),
      found: Number(search?.found ?? 0),
      added: Number(search?.added ?? 0),
      detail: search
        ? `${search.state} ${search.sourcesDone}/${search.sourcesTotal} sites, ${search.found} found, ${search.added} added`
        : "no search",
    };
  });
}

// ============================================================================
// Gate A — Active-Load Responsiveness, Disk I/O & Dropdown Stability
// ============================================================================
export async function runGateA_ActiveLoad({
  app,
  page,
  mode = "quick",
  minutes = 1,
  isSyntheticSeed = true,
  rendererErrors = null,
  screenshotsDir,
}) {
  const results = [];
  await watchMainHealth(app);
  await installRendererPerfObservers(page);

  const pid = app.process().pid;
  const healthBefore = await readMainHealth(app);
  const stallsBefore = healthBefore.stalls.length;
  const unresponsiveBefore = healthBefore.unresponsiveEvents.length;
  const goneBefore = healthBefore.renderProcessGoneEvents.length;

  const eventsBefore = await page.evaluate(
    () => window.__dogfoodPerf?.events.length ?? 0,
  );
  const loafsBefore = await page.evaluate(
    () => window.__dogfoodPerf?.loafs.length ?? 0,
  );
  const rafBefore = await page.evaluate(
    () => window.__dogfoodPerf?.rafScrollGapsMs.length ?? 0,
  );
  const ioBefore = await sampleProcessIoAndResponding(pid);

  const searchBefore = await readSearchSnapshot(page).catch(() => ({
    running: false,
    state: "error",
    sourcesDone: 0,
    sourcesTotal: 0,
    found: 0,
    added: 0,
    detail: "error",
  }));

  // Trigger real background work: start Search across configured sites
  let searchStarted = false;
  let searchStartError = null;
  try {
    const startRes = await page.evaluate(async () => {
      if (window.nestor?.jobs?.run) {
        return await window.nestor.jobs.run("start_search", {
          depth: "quick",
          postedWithin: "any",
          sites: { all: true, except: [] },
        });
      }
      return null;
    });
    searchStarted = Boolean(startRes);
  } catch (error) {
    searchStartError = error instanceof Error ? error.message : String(error);
  }

  let workloadObservedRunning = false;
  let runningTicks = 0;
  let maxSourcesDone = searchBefore.sourcesDone;
  let maxFound = searchBefore.found;
  let maxAdded = searchBefore.added;
  const observedDetails = new Set();
  let notRespondingCount = 0;
  let maxIpcPingMs = 0;
  let ipcPingCount = 0;
  let ipcPingChannel = "none";
  let ipcPingFailures = 0;

  const activeWindowMs =
    mode === "full" ? Math.min(Math.max(minutes, 1) * 15_000, 90_000) : 8_000;
  const startedAt = Date.now();
  const navCycle = ["Find jobs", "Shortlisted", "Applications", "Home"];
  let cycleIdx = 0;

  await page.evaluate(() => window.__dogfoodStartRafMeter?.()).catch(() => {});

  try {
    while (Date.now() - startedAt < activeWindowMs) {
      try {
        const ping = await measureMainIpcPing(page);
        if (ping.ok) {
          ipcPingCount += 1;
          ipcPingChannel = ping.channel;
          maxIpcPingMs = Math.max(maxIpcPingMs, ping.ms);
        } else {
          ipcPingFailures += 1;
        }
      } catch {
        ipcPingFailures += 1;
      }

      const snap = await readSearchSnapshot(page).catch(() => null);
      if (snap) {
        if (snap.running) {
          workloadObservedRunning = true;
          runningTicks += 1;
        }
        maxSourcesDone = Math.max(maxSourcesDone, snap.sourcesDone);
        maxFound = Math.max(maxFound, snap.found);
        maxAdded = Math.max(maxAdded, snap.added);
        observedDetails.add(snap.detail);
      }

      const ioSample = await sampleProcessIoAndResponding(pid);
      if (ioSample.responding === false) notRespondingCount += 1;

      await navTo(page, navCycle[cycleIdx % navCycle.length]).catch(() => {});
      cycleIdx += 1;
      await page.mouse.wheel(0, cycleIdx % 2 === 0 ? 360 : -360).catch(() => {});
      await page.waitForTimeout(500);
    }
  } finally {
    await page.evaluate(() => window.__dogfoodStopRafMeter?.()).catch(() => {});
  }

  // Test BOTH Applications AND Shortlisted <select> dropdown stability under active load (#2)
  const dropdownScreens = [];
  for (const targetScreen of ["Applications", "Shortlisted"]) {
    await navTo(page, targetScreen).catch(() => {});
    await page.waitForTimeout(300);

    // Ensure background search is actively running during the dropdown hold
    const currentState = await workState(page, "search").catch(() => ({
      running: false,
    }));
    if (!currentState.running) {
      await page
        .evaluate(async () => {
          await window.nestor?.jobs?.run?.("start_search", {
            depth: "quick",
            postedWithin: "any",
            sites: { all: true, except: [] },
          });
        })
        .catch(() => {});
    }

    const selectLocator = page.locator("main select:visible").first();
    if ((await selectLocator.count()) === 0) {
      dropdownScreens.push({
        screen: targetScreen,
        tested: false,
        ok: false,
        blurCount: 0,
        selectionStuck: null,
        detail: `${targetScreen}: no visible <select> found`,
      });
      continue;
    }

    const holdCheck = await page.evaluate(async () => {
      const selects = [...document.querySelectorAll("main select")].filter(
        (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
      );
      const sel = selects[0];
      if (!sel) return null;
      const initialValue = sel.value;
      const enabledOptions = [...sel.options]
        .filter((opt) => !opt.disabled)
        .map((opt) => opt.value);
      let blurCount = 0;
      const onBlur = () => {
        blurCount += 1;
      };
      sel.addEventListener("blur", onBlur);
      sel.focus();
      const focusedInitially = document.activeElement === sel;
      await new Promise((resolve) => setTimeout(resolve, 3500));
      const stillConnected = sel.isConnected;
      const stillFocused = document.activeElement === sel;
      sel.removeEventListener("blur", onBlur);
      return {
        focusedInitially,
        stillConnected,
        stillFocused,
        blurCount,
        initialValue,
        enabledOptions,
        label: sel.getAttribute("aria-label") || sel.name || "select",
      };
    });

    if (!holdCheck) {
      dropdownScreens.push({
        screen: targetScreen,
        tested: false,
        ok: false,
        blurCount: 0,
        selectionStuck: null,
        detail: `${targetScreen}: <select> vanished before probe`,
      });
      continue;
    }

    // Exercise actual option change after the 3.5s hold and verify selection sticks, then restore
    let selectionStuck = true;
    const altValue = holdCheck.enabledOptions.find(
      (val) => val !== holdCheck.initialValue,
    );
    if (altValue !== undefined) {
      try {
        await selectLocator.focus();
        await selectLocator.selectOption(altValue);
        await page.waitForTimeout(500);
        const valueAfter = await selectLocator.inputValue().catch(() => null);
        selectionStuck = valueAfter === altValue;
        // Restore original option so downstream gates inspect unfiltered/default view
        await selectLocator.selectOption(holdCheck.initialValue).catch(() => {});
        await page.waitForTimeout(200);
      } catch {
        selectionStuck = false;
      }
    }

    const screenOk =
      holdCheck.focusedInitially &&
      holdCheck.stillConnected &&
      holdCheck.stillFocused &&
      holdCheck.blurCount === 0 &&
      selectionStuck;

    dropdownScreens.push({
      screen: targetScreen,
      tested: true,
      ok: screenOk,
      blurCount: holdCheck.blurCount,
      selectionStuck,
      detail: `${targetScreen} <select "${holdCheck.label}">: focus=${holdCheck.focusedInitially}->${holdCheck.stillFocused}, connected=${holdCheck.stillConnected}, blurs=${holdCheck.blurCount}, stick=${selectionStuck}`,
    });
  }

  // Test Daily run state via the REAL preload API `window.nestor.dailyRun.getState()` (#13/#15)
  let dailyRunStatus = "PASS";
  let dailyRunDetail = "Daily run verified on Home";
  let dailyRunMetric = null;
  try {
    await navTo(page, "Home");
    await page.waitForTimeout(400);
    const dailyBefore = await page.evaluate(async () => {
      const api = window.nestor?.dailyRun;
      if (typeof api?.getState !== "function") {
        return { hasApi: false };
      }
      const state = await api.getState();
      const cycle = state?.activeCycle ?? state?.lastCycle ?? null;
      return {
        hasApi: true,
        status: cycle?.status ?? null,
        phase: cycle?.phase ?? null,
        error: cycle?.error ?? null,
        enabled: state?.schedule?.enabled ?? null,
        paused: state?.paused ?? null,
        sentToday: state?.sentToday ?? null,
        scoringRemaining: state?.scoringRemaining ?? null,
      };
    });

    if (!dailyBefore.hasApi) {
      dailyRunStatus = "HARNESS_ERROR";
      dailyRunDetail =
        "window.nestor.dailyRun.getState is unavailable on preload bridge";
      dailyRunMetric = dailyBefore;
    } else {
      let continueClicked = false;
      const continueBtn = page
        .getByRole("button", { name: /Continue reading/i })
        .first();
      if ((await continueBtn.count()) > 0 && (await continueBtn.isVisible())) {
        await continueBtn.click().catch(() => {});
        continueClicked = true;
        await page.waitForTimeout(400);
      }

      const dailyAfter = await page.evaluate(async () => {
        const state = await window.nestor.dailyRun.getState();
        const cycle = state?.activeCycle ?? state?.lastCycle ?? null;
        return {
          status: cycle?.status ?? null,
          phase: cycle?.phase ?? null,
          error: cycle?.error ?? null,
          paused: state?.paused ?? null,
          enabled: state?.schedule?.enabled ?? null,
          scoringRemaining: state?.scoringRemaining ?? null,
        };
      });

      dailyRunMetric = {
        before: dailyBefore,
        after: dailyAfter,
        continueClicked,
      };

      if (dailyAfter.status === "failed") {
        dailyRunStatus = "FAIL";
        dailyRunDetail = `Daily run entered failed state: ${dailyAfter.error ?? "unknown error"}`;
      } else {
        dailyRunStatus = "PASS";
        dailyRunDetail = `dailyRun.getState() status=${dailyAfter.status ?? "idle"}, phase=${dailyAfter.phase ?? "idle"}, enabled=${dailyAfter.enabled}, paused=${dailyAfter.paused}, continueClicked=${continueClicked}`;
      }
    }
  } catch (error) {
    dailyRunStatus = "FAIL";
    dailyRunDetail = `Daily run probe error: ${error instanceof Error ? error.message : String(error)}`;
  }

  const healthAfter = await readMainHealth(app);
  const stallsAfter = healthAfter.stalls.slice(stallsBefore);
  const maxStallMs = Math.max(0, ...stallsAfter.map((s) => s.ms));
  const unresponsiveDuring = healthAfter.unresponsiveEvents.slice(unresponsiveBefore);
  const goneDuring = healthAfter.renderProcessGoneEvents.slice(goneBefore);
  const elDelay = healthAfter.eventLoopDelay;

  const rendererMetrics = await page.evaluate(
    ({ sinceEvents, sinceLoafs, sinceRaf }) => {
      const perf = window.__dogfoodPerf ?? {};
      const events = (perf.events ?? []).slice(sinceEvents);
      const durations = events.map((e) => e.dur);
      const longTasks = perf.longTasks ?? [];
      const loafs = (perf.loafs ?? []).slice(sinceLoafs);
      const rafGaps = (perf.rafScrollGapsMs ?? []).slice(sinceRaf);
      const topLoafScripts = loafs
        .filter((l) => l.topScript)
        .sort((a, b) => b.blockingDuration - a.blockingDuration)
        .slice(0, 5)
        .map((l) => ({
          duration: l.duration,
          blockingDuration: l.blockingDuration,
          script: `${l.topScript.functionName}@${l.topScript.sourceURL}`,
        }));
      return {
        count: durations.length,
        durations,
        longTaskCount: longTasks.length,
        longestTaskMs: longTasks.length
          ? Math.round(Math.max(...longTasks.map((t) => t.dur)))
          : 0,
        loafCount: loafs.length,
        maxLoafDurationMs: loafs.length
          ? Math.max(...loafs.map((l) => l.duration))
          : 0,
        maxLoafBlockingMs: loafs.length
          ? Math.max(...loafs.map((l) => l.blockingDuration))
          : 0,
        topLoafScripts,
        cls: Math.round((perf.cls ?? 0) * 10000) / 10000,
        layoutShiftCount: (perf.layoutShifts ?? []).length,
        rafSamples: rafGaps.length,
        rafMaxGapMs: rafGaps.length ? Math.max(...rafGaps) : null,
        rafDroppedOver50ms: rafGaps.filter((g) => g > 50).length,
      };
    },
    { sinceEvents: eventsBefore, sinceLoafs: loafsBefore, sinceRaf: rafBefore },
  );

  const interactionP95Ms = p95(rendererMetrics.durations);

  const ioAfter = await sampleProcessIoAndResponding(pid);
  const diskReadDeltaBytes =
    ioBefore.diskReadStatus === "measured" &&
    ioAfter.diskReadStatus === "measured" &&
    ioBefore.readBytes !== null &&
    ioAfter.readBytes !== null
      ? Math.max(0, ioAfter.readBytes - ioBefore.readBytes)
      : null;
  const diskReadDeltaMB =
    diskReadDeltaBytes !== null
      ? Math.round((diskReadDeltaBytes / (1024 * 1024)) * 10) / 10
      : "unavailable";
  const appMem = await sampleApp(app).catch(() => null);

  if (screenshotsDir) {
    await captureWindowPng(
      app,
      page,
      path.join(screenshotsDir, "gate-a-active-load.png"),
    ).catch(() => {});
  }

  // 1) Workload overlap: require observed ADVANCING workload progress AND > 0 interactions!
  const sourcesDelta = maxSourcesDone - searchBefore.sourcesDone;
  const foundDelta = maxFound - searchBefore.found;
  const addedDelta = maxAdded - searchBefore.added;
  const workloadAdvanced =
    sourcesDelta > 0 ||
    foundDelta > 0 ||
    addedDelta > 0 ||
    (runningTicks >= 2 && (maxSourcesDone > 0 || observedDetails.size > 1));

  let workloadStatus = "PASS";
  if (searchStartError) {
    workloadStatus = "FAIL";
  } else if (rendererMetrics.count === 0) {
    workloadStatus = "INCONCLUSIVE";
  } else if (!workloadAdvanced) {
    workloadStatus = "INCONCLUSIVE";
  }

  results.push(
    makeGateResult("gate_a_workload_overlap", {
      status: workloadStatus,
      required: true,
      metric: {
        searchStarted,
        workloadObservedRunning,
        runningTicks,
        sourcesDelta,
        foundDelta,
        addedDelta,
        interactions: rendererMetrics.count,
        observedStates: [...observedDetails].slice(0, 5),
      },
      threshold:
        "background search/fit progress advances during active user interaction (interactions > 0)",
      detail: searchStartError
        ? `start_search error: ${searchStartError}`
        : `advanced=${workloadAdvanced} (sourcesDelta=${sourcesDelta}, foundDelta=${foundDelta}, runningTicks=${runningTicks}), interactions=${rendererMetrics.count}`,
    }),
  );

  // 2) Main-process event loop stalls + monitorEventLoopDelay histogram
  const elMaxMs = elDelay?.maxMs ?? null;
  const stallsOk =
    maxStallMs <= 500 && (elMaxMs === null || elMaxMs <= 500);
  results.push(
    makeGateResult("gate_a_main_event_loop_stalls", {
      status: stallsOk ? "PASS" : "FAIL",
      required: true,
      metric: {
        maxStallMs,
        stallCount: stallsAfter.length,
        eventLoopDelayP95Ms: elDelay?.p95Ms ?? "unavailable",
        eventLoopDelayMaxMs: elDelay?.maxMs ?? "unavailable",
        eventLoopDelayMeanMs: elDelay?.meanMs ?? "unavailable",
      },
      threshold: "interval max stall <= 500ms AND eventLoopDelay max <= 500ms (warn > 250ms)",
      detail: `maxStall=${maxStallMs}ms (${stallsAfter.length} stalls > 100ms), monitorEventLoopDelay p95=${elDelay?.p95Ms ?? "unavailable"}ms max=${elDelay?.maxMs ?? "unavailable"}ms`,
    }),
  );

  // 3) Renderer interaction p95 + LoAF + CLS + rAF scroll jank
  let interactionStatus = "PASS";
  if (rendererMetrics.count === 0 || interactionP95Ms === null) {
    interactionStatus = "INCONCLUSIVE";
  } else if (interactionP95Ms > 200) {
    interactionStatus = "FAIL";
  }

  results.push(
    makeGateResult("gate_a_interaction_p95", {
      status: interactionStatus,
      required: true,
      metric: {
        interactionP95Ms: interactionP95Ms ?? "unavailable",
        interactions: rendererMetrics.count,
        longTasks: rendererMetrics.longTaskCount,
        longestTaskMs: rendererMetrics.longestTaskMs,
        loafCount: rendererMetrics.loafCount,
        maxLoafDurationMs: rendererMetrics.maxLoafDurationMs,
        maxLoafBlockingMs: rendererMetrics.maxLoafBlockingMs,
        topLoafScripts: rendererMetrics.topLoafScripts,
        cls: rendererMetrics.cls,
        rafSamples: rendererMetrics.rafSamples,
        rafMaxGapMs: rendererMetrics.rafMaxGapMs ?? "unavailable",
        rafDroppedOver50ms: rendererMetrics.rafDroppedOver50ms,
      },
      threshold: "interactions > 0 AND interaction p95 <= 200ms",
      detail:
        rendererMetrics.count === 0
          ? "0 renderer interactions recorded (INCONCLUSIVE — cannot declare PASS)"
          : `${rendererMetrics.count} interactions (p95 ${interactionP95Ms}ms), LoAFs=${rendererMetrics.loafCount} (maxBlocking=${rendererMetrics.maxLoafBlockingMs}ms), CLS=${rendererMetrics.cls}, rAF maxGap=${rendererMetrics.rafMaxGapMs ?? "unavailable"}ms`,
    }),
  );

  // 4) Window responding + BrowserWindow 'unresponsive' + render-process-gone + real main IPC ping
  const pageErrorCount = rendererErrors?.pageErrors?.length ?? 0;
  const consoleErrorCount = rendererErrors?.consoleErrors?.length ?? 0;
  let respondingStatus = "PASS";
  if (ipcPingCount === 0) {
    respondingStatus = "INCONCLUSIVE";
  } else if (
    notRespondingCount > 0 ||
    unresponsiveDuring.length > 0 ||
    goneDuring.length > 0 ||
    maxIpcPingMs >= 1500
  ) {
    respondingStatus = "FAIL";
  }

  results.push(
    makeGateResult("gate_a_window_responding", {
      status: respondingStatus,
      required: true,
      metric: {
        notRespondingCount,
        unresponsiveEvents: unresponsiveDuring.length,
        renderProcessGoneEvents: goneDuring.length,
        ipcPingChannel,
        ipcPingCount,
        ipcPingFailures,
        maxIpcPingMs,
        diskReadDeltaMB,
        workingSetMB: appMem?.workingSetMB ?? null,
        pageErrorCount,
        consoleErrorCount,
      },
      threshold:
        "notResponding == 0, unresponsive == 0, renderProcessGone == 0, real main IPC ping > 0 and max < 1500ms",
      detail: `notResponding=${notRespondingCount}, unresponsive=${unresponsiveDuring.length}, renderGone=${goneDuring.length}, ipcPing(${ipcPingChannel})=${ipcPingCount} max=${maxIpcPingMs}ms, diskReadDeltaMB=${diskReadDeltaMB}, pageErrors=${pageErrorCount}, consoleErrors=${consoleErrorCount}`,
    }),
  );

  // 5) Dropdown stability across BOTH Applications and Shortlisted (#2)
  const testedDropdowns = dropdownScreens.filter((s) => s.tested);
  const allTestedOk =
    testedDropdowns.length > 0 && testedDropdowns.every((s) => s.ok);
  let dropdownStatus = "PASS";
  if (testedDropdowns.length === 0) {
    dropdownStatus = isSyntheticSeed ? "FAIL" : "UNEXERCISED";
  } else if (isSyntheticSeed && testedDropdowns.length < 2) {
    dropdownStatus = "FAIL";
  } else if (!allTestedOk) {
    dropdownStatus = "FAIL";
  }

  results.push(
    makeGateResult("gate_a_dropdown_stability", {
      status: dropdownStatus,
      required: isSyntheticSeed || testedDropdowns.length > 0,
      metric: {
        testedScreens: testedDropdowns.length,
        screens: dropdownScreens,
      },
      threshold:
        "both Applications and Shortlisted <select> keep focus 3.5s under load and selection sticks",
      detail: dropdownScreens.map((s) => s.detail).join(" | "),
    }),
  );

  // 6) Daily run honest progress (#13/#15)
  results.push(
    makeGateResult("gate_a_daily_run_honest_progress", {
      status: dailyRunStatus,
      required: true,
      metric: dailyRunMetric,
      threshold:
        "window.nestor.dailyRun.getState() succeeds and never crashes into failed on control interaction",
      detail: dailyRunDetail,
    }),
  );

  return results;
}

// ============================================================================
// Gate B — Dead-Control, Isolation & State-Persistence Crawler
// ============================================================================
export async function runGateB_ControlCrawler({
  app,
  page,
  isSyntheticSeed = true,
  seedInfo = null,
  screenshotsDir,
}) {
  const results = [];

  // --- #1: Applications -> Applying exposes Resume and Open browser ---
  try {
    await navTo(page, "Applications");
    await page.waitForTimeout(450);

    const ensureApplyingChip = async () => {
      const applyingChip = page
        .locator("main button:visible")
        .filter({ hasText: /^Applying(?:\s*\d+)?$/i })
        .first();
      if ((await applyingChip.count()) > 0) {
        const pressed = await applyingChip.getAttribute("aria-pressed");
        if (pressed !== "true") {
          await applyingChip.click();
          await page.waitForTimeout(350);
        }
      }
    };

    // On synthetic seed, start the approved slowgrove replica job right now so Applying has a live
    // queued/running row when we inspect it (never already drained during Gate A).
    if (isSyntheticSeed && seedInfo?.applyingJobId) {
      await page
        .evaluate(async (jobId) => {
          await window.nestor?.jobFinder?.applyJobs?.({
            selection: { ids: [jobId] },
          });
        }, seedInfo.applyingJobId)
        .catch(() => {});
      await page.waitForTimeout(600);
    }

    await ensureApplyingChip();

    const rowLocator = page.locator("main [data-list-row-id]:visible");
    const hasApplyingRow = (await rowLocator.count()) > 0;

    if (hasApplyingRow) {
      await rowLocator.first().click();
      await page.waitForTimeout(450);
      const hasResume =
        (await page.locator("main [data-open-resume]:visible").count()) > 0 ||
        (await page
          .locator("main button:visible")
          .filter({ hasText: /^Resume$/i })
          .count()) > 0;
      const hasOpenBrowser =
        (await page.locator("main [data-open-browser]:visible").count()) > 0 ||
        (await page
          .locator("main button:visible")
          .filter({ hasText: /Open browser/i })
          .count()) > 0;
      const pass = hasResume && hasOpenBrowser;
      results.push(
        makeGateResult("gate_b_01_applying_controls", {
          status: pass ? "PASS" : "FAIL",
          required: true,
          metric: { hasApplyingRow: true, hasResume, hasOpenBrowser },
          threshold: "Resume and Open browser both exposed on Applying row",
          detail: `hasResume=${hasResume}, hasOpenBrowser=${hasOpenBrowser}`,
        }),
      );
    } else {
      results.push(
        makeGateResult("gate_b_01_applying_controls", {
          status: isSyntheticSeed ? "FAIL" : "UNEXERCISED",
          required: isSyntheticSeed,
          metric: { hasApplyingRow: false },
          threshold: "Applying row present with Resume and Open browser",
          detail: isSyntheticSeed
            ? "Expected seeded Applying row was not found even after local replica retry"
            : "No active Applying rows in real-profile clone (UNEXERCISED; covered by synthetic --quick seed)",
        }),
      );
    }
  } catch (error) {
    results.push(
      makeGateResult("gate_b_01_applying_controls", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Resume and Open browser exposed",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- #3, #4, #5, #8: Needs you checks ---
  try {
    await navTo(page, "Needs you");
    await page.waitForTimeout(500);
    if (screenshotsDir) {
      await captureWindowPng(
        app,
        page,
        path.join(screenshotsDir, "gate-b-needs-you.png"),
      ).catch(() => {});
    }

    // #8: Skip status text grammar check (read-only; runs on all modes)
    const bodyText = await page.locator("main").innerText().catch(() => "");
    const hasBadGrammar = /1 application is left as they are/i.test(bodyText);
    results.push(
      makeGateResult("gate_b_08_needs_you_skip_grammar", {
        status: hasBadGrammar ? "FAIL" : "PASS",
        required: true,
        metric: { hasBadGrammar },
        threshold: 'never renders "1 application is left as they are"',
        detail: hasBadGrammar
          ? 'Found ungrammatical "1 application is left as they are" on Needs you'
          : "No ungrammatical singular/plural skip status copy observed",
      }),
    );

    // #3: Uppercase NO choice question acceptance & persistence
    // DATA SAFETY: NEVER click synthetic NO/YES mutations on real user profile clones!
    if (!isSyntheticSeed) {
      results.push(
        makeGateResult("gate_b_03_needs_you_uppercase_choice", {
          status: "UNEXERCISED",
          required: false,
          metric: { skippedForRealDataSafety: true },
          threshold: "uppercase NO choice accepted & persisted (synthetic seed only)",
          detail:
            "Skipped synthetic NO choice mutation on real-profile clone for data safety (covered by --quick seed)",
        }),
      );
    } else {
      // Ensure the uppercase YES/NO question row is selected if multiple tasks exist
      const euRow = page
        .locator("main")
        .getByText(/valid work authorization in the EU/i)
        .first();
      if ((await euRow.count()) > 0 && (await euRow.isVisible())) {
        await euRow.click().catch(() => {});
        await page.waitForTimeout(300);
      }

      const openBefore = await page
        .evaluate(async () => {
          const res = await window.nestor?.jobFinder?.listNeedsYou?.({});
          const items = res?.items ?? res?.tasks ?? [];
          return items.map((t) => ({
            id: t.id,
            key: t.key ?? t.answerKey ?? null,
            prompt: t.prompt ?? "",
          }));
        })
        .catch(() => []);

      const noRadio = page
        .locator("main")
        .getByRole("radio", { name: /^NO$/ })
        .first();
      const noButton = page
        .locator("main")
        .getByRole("button", { name: /^NO$/ })
        .first();
      const noSelect = page
        .locator("main select")
        .filter({ has: page.locator('option[value="NO"]') })
        .first();

      let noChoiceTested = false;
      let controlKind = null;
      if ((await noRadio.count()) > 0 && (await noRadio.isVisible())) {
        noChoiceTested = true;
        controlKind = "radio";
        await noRadio.click();
      } else if ((await noButton.count()) > 0 && (await noButton.isVisible())) {
        noChoiceTested = true;
        controlKind = "button";
        await noButton.click();
      } else if ((await noSelect.count()) > 0 && (await noSelect.isVisible())) {
        noChoiceTested = true;
        controlKind = "select";
        await noSelect.selectOption("NO");
      }

      if (noChoiceTested) {
        await page.waitForTimeout(450);
        // Only click an explicit submit/save button for radio/select forms;
        // NEVER match the top-right "Saved answers" navigation button!
        const saveBtn = page
          .locator("main button:visible")
          .filter({
            hasText: /^(?:Save and continue|Save answer|Apply answer|Submit)$/i,
          })
          .first();
        let saveClicked = false;
        if ((await saveBtn.count()) > 0 && (await saveBtn.isVisible())) {
          await saveBtn.click();
          saveClicked = true;
          await page.waitForTimeout(550);
        }

        const afterText = await page.locator("body").innerText().catch(() => "");
        const rejected = /not a valid answer/i.test(afterText);

        const openAfter = await page
          .evaluate(async () => {
            const res = await window.nestor?.jobFinder?.listNeedsYou?.({});
            const items = res?.items ?? res?.tasks ?? [];
            return items.map((t) => ({
              id: t.id,
              key: t.key ?? t.answerKey ?? null,
              prompt: t.prompt ?? "",
            }));
          })
          .catch(() => []);

        const wasEuOpenBefore = openBefore.some((t) =>
          /valid work authorization in the EU/i.test(t.prompt),
        );
        const stillEuOpenAfter = openAfter.some((t) =>
          /valid work authorization in the EU/i.test(t.prompt),
        );
        const persisted = wasEuOpenBefore
          ? !stillEuOpenAfter
          : !rejected && (saveClicked || controlKind === "button");

        const ok = !rejected && persisted;
        results.push(
          makeGateResult("gate_b_03_needs_you_uppercase_choice", {
            status: ok ? "PASS" : "FAIL",
            required: true,
            metric: {
              noChoiceTested,
              controlKind,
              saveClicked,
              rejected,
              persisted,
              openBeforeCount: openBefore.length,
              openAfterCount: openAfter.length,
            },
            threshold:
              'accepts uppercase NO without "not a valid answer" AND persists answer',
            detail: rejected
              ? 'UI rejected uppercase NO choice with "not a valid answer"'
              : !persisted
                ? "Clicked NO, but EU work authorization task remained open"
                : `Uppercase NO choice (${controlKind}) accepted and persisted cleanly`,
          }),
        );
      } else {
        results.push(
          makeGateResult("gate_b_03_needs_you_uppercase_choice", {
            status: "FAIL",
            required: true,
            metric: { noChoiceTested: false },
            threshold: "uppercase NO choice question accepted and persisted",
            detail:
              "Seeded uppercase NO choice control was not visible on Needs you",
          }),
        );
      }
    }

    // #4 & #5: Check uncertain sends uniform button order & per-row Check with AI isolation
    const uncertainRegion = page.getByRole("region", {
      name: /Check uncertain sends/i,
    });
    if ((await uncertainRegion.count()) > 0) {
      const showBtn = uncertainRegion
        .getByRole("button", { name: /Show receipts/i })
        .first();
      if ((await showBtn.count()) > 0 && (await showBtn.isVisible())) {
        await showBtn.click();
        await page.waitForTimeout(300);
      }
      const rowOrders = await uncertainRegion.evaluate((region) => {
        const items = [...region.querySelectorAll("li")].filter(
          (li) =>
            li.querySelectorAll("button").length >= 2 &&
            (li.checkVisibility?.() ?? li.offsetParent !== null),
        );
        return items.map((li) =>
          [...li.querySelectorAll("button")].map((b) =>
            (b.textContent ?? "").trim().replace(/\s+/g, " "),
          ),
        );
      });

      const orderUniform =
        rowOrders.length >= 2 &&
        rowOrders.every(
          (labels) => JSON.stringify(labels) === JSON.stringify(rowOrders[0]),
        );

      if (!isSyntheticSeed) {
        // Real data safety: inspect order read-only, do NOT trigger Check with AI network/state mutation
        results.push(
          makeGateResult("gate_b_04_05_uncertain_sends_order_and_isolation", {
            status:
              rowOrders.length >= 2 && !orderUniform ? "FAIL" : "UNEXERCISED",
            required: rowOrders.length >= 2 && !orderUniform,
            metric: {
              rowCount: rowOrders.length,
              orderUniform,
              skippedCheckWithAiOnRealData: true,
            },
            threshold:
              "uniform button order across rows + per-row Check with AI isolation",
            detail:
              rowOrders.length < 2
                ? `Only ${rowOrders.length} uncertain-send row(s) in real-profile clone (UNEXERCISED)`
                : !orderUniform
                  ? `Button order mismatch across rows: ${JSON.stringify(rowOrders.slice(0, 2))}`
                  : "Button order uniform across rows; skipped live Check with AI click on real-profile clone for data safety",
          }),
        );
      } else {
        let checkExercised = false;
        let isolationPass = false;
        let isolationDetail = "Fewer than 2 uncertain-send rows rendered";
        if (rowOrders.length >= 2) {
          const firstCheckBtn = uncertainRegion
            .locator("li")
            .first()
            .getByRole("button", { name: /Check with AI/i })
            .first();
          if (
            (await firstCheckBtn.count()) > 0 &&
            (await firstCheckBtn.isVisible())
          ) {
            await firstCheckBtn.click();
            checkExercised = true;
            await page.waitForTimeout(150);
            const lockState = await uncertainRegion.evaluate((region) => {
              const items = [...region.querySelectorAll("li")].filter(
                (li) => li.querySelectorAll("button").length >= 2,
              );
              const row2Buttons = items[1]
                ? [...items[1].querySelectorAll("button")].map((b) => ({
                    label: (b.textContent ?? "").trim(),
                    disabled:
                      b.disabled || b.getAttribute("aria-disabled") === "true",
                  }))
                : [];
              const hideBtn = [...region.querySelectorAll("button")].find((b) =>
                /Hide receipts/i.test(b.textContent ?? ""),
              );
              const openAppsBtns = [...region.querySelectorAll("button")].filter(
                (b) => /Open in Applications/i.test(b.textContent ?? ""),
              );
              return {
                row2ButtonCount: row2Buttons.length,
                row2Disabled: row2Buttons.filter((b) => b.disabled),
                hideFound: Boolean(hideBtn),
                hideDisabled: hideBtn
                  ? hideBtn.disabled ||
                    hideBtn.getAttribute("aria-disabled") === "true"
                  : false,
                openAppsCount: openAppsBtns.length,
                openAppsDisabled: openAppsBtns.some(
                  (b) => b.disabled || b.getAttribute("aria-disabled") === "true",
                ),
              };
            });
            isolationPass =
              lockState.row2ButtonCount > 0 &&
              lockState.row2Disabled.length === 0 &&
              !lockState.hideDisabled &&
              lockState.openAppsCount >= 2 &&
              !lockState.openAppsDisabled;
            isolationDetail = `checkExercised=${checkExercised}, rowOrders=${JSON.stringify(rowOrders.slice(0, 2))}, row2Disabled=${lockState.row2Disabled.length}/${lockState.row2ButtonCount}, hideDisabled=${lockState.hideDisabled}, openAppsDisabled=${lockState.openAppsDisabled}`;
          } else {
            isolationDetail = "Row 1 Check with AI button was not visible";
          }
        }

        const ok = orderUniform && checkExercised && isolationPass;
        results.push(
          makeGateResult("gate_b_04_05_uncertain_sends_order_and_isolation", {
            status: ok ? "PASS" : "FAIL",
            required: true,
            metric: {
              rowCount: rowOrders.length,
              orderUniform,
              checkExercised,
              isolationPass,
            },
            threshold:
              "identical button order across rows + clicking Check with AI on Row 1 keeps Row 2 / Open in Applications / Hide receipts enabled",
            detail: isolationDetail,
          }),
        );
      }
    } else {
      results.push(
        makeGateResult("gate_b_04_05_uncertain_sends_order_and_isolation", {
          status: isSyntheticSeed ? "FAIL" : "UNEXERCISED",
          required: isSyntheticSeed,
          metric: { regionFound: false },
          threshold: "Check uncertain sends region verified",
          detail: isSyntheticSeed
            ? "Check uncertain sends region was not found on Needs you"
            : "No uncertain sends in real-profile clone (UNEXERCISED; covered by --quick seed)",
        }),
      );
    }
  } catch (error) {
    for (const id of [
      "gate_b_08_needs_you_skip_grammar",
      "gate_b_03_needs_you_uppercase_choice",
      "gate_b_04_05_uncertain_sends_order_and_isolation",
    ]) {
      if (!results.some((r) => r.id === id)) {
        results.push(
          makeGateResult(id, {
            status: "HARNESS_ERROR",
            required: true,
            metric: null,
            threshold: "Needs you invariant",
            detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
          }),
        );
      }
    }
  }

  // --- #7 & #9: Shortlisted click-to-edit + Changes tab persistence ---
  try {
    await ensureAssistantClosed(page);
    await navTo(page, "Shortlisted");
    await page.waitForTimeout(550);

    // Ensure Resume preview tab is active first (Aggressive drafts default to Changes!)
    const resumeTab = page
      .locator("main")
      .getByRole("button", { name: /^Resume$/i })
      .first();
    if ((await resumeTab.count()) > 0 && (await resumeTab.isVisible())) {
      await resumeTab.click();
      await page.waitForTimeout(400);
    }

    // #7: Real pointer click (NO `{ force: true }`) on `[data-resume-target-id]` inside preview iframe.
    // On real-profile clones, row #0 can be Waiting/queued (no iframe) while other shortlisted rows
    // have ready rendered resume previews — inspect up to the first 5 visible rows before reporting UNEXERCISED.
    // If a stacked detail sheet is already showing a preview iframe, inspect it directly instead of clicking behind it.
    const findIframeTarget = async () => {
      const hasVisibleIframe = async () =>
        (await page.locator("main iframe:visible").count()) > 0;
      const activateResumeTabIfVisible = async () => {
        const tab = page
          .locator("main")
          .getByRole("button", { name: /^Resume$/i })
          .first();
        if ((await tab.count()) > 0 && (await tab.isVisible())) {
          await tab.click();
          await page.waitForTimeout(400);
        }
      };

      if (await hasVisibleIframe()) {
        return { hasIframe: true, rowsChecked: 1, matchedRowIndex: 0 };
      }

      const sheetState = await getDetailSheetOverlayState(page);
      if (sheetState.covering) {
        if (sheetState.hasResumeBtn) {
          await activateResumeTabIfVisible();
          if (await hasVisibleIframe()) {
            return { hasIframe: true, rowsChecked: 1, matchedRowIndex: 0 };
          }
        }
        await dismissDetailSheetIfCovering(page);
      }

      const candidateRows = page.locator("main [data-list-row-id]:visible");
      const totalVisible = await candidateRows.count().catch(() => 0);
      const maxCheck = Math.min(5, totalVisible);
      let rowsChecked = 0;
      for (let idx = 0; idx < maxCheck; idx += 1) {
        rowsChecked = idx + 1;
        await dismissDetailSheetIfCovering(page);
        await candidateRows.nth(idx).click({ timeout: 5_000 }).catch(() => {});
        await page.waitForTimeout(450);
        await activateResumeTabIfVisible();
        if (await hasVisibleIframe()) {
          return { hasIframe: true, rowsChecked, matchedRowIndex: idx };
        }
      }
      return {
        hasIframe: false,
        rowsChecked: Math.max(rowsChecked, totalVisible > 0 ? 1 : 0),
        matchedRowIndex: null,
      };
    };

    const iframeSearch = await findIframeTarget();
    const hasIframe = iframeSearch.hasIframe;
    let clickToEditStatus = hasIframe ? "FAIL" : isSyntheticSeed ? "FAIL" : "UNEXERCISED";
    let clickToEditDetail = `No visible resume preview iframe on Shortlisted (checked ${iframeSearch.rowsChecked} visible row(s))`;
    if (hasIframe) {
      const frame = page.frameLocator("main iframe:visible").first();
      const targetEl = frame.locator("[data-resume-target-id]").first();
      if ((await targetEl.count()) > 0) {
        const targetId = await targetEl.getAttribute("data-resume-target-id");
        await page.evaluate(() => {
          window.__dogfoodFocusLog = [];
          const log = (type, el) => {
            window.__dogfoodFocusLog.push(
              `${type}:${el?.tagName ?? "null"}#${el?.id ?? ""}[${el?.getAttribute?.("data-resume-editor-target") ?? ""}]`,
            );
          };
          window.__dogfoodOnFocusIn = (e) => log("in", e.target);
          window.__dogfoodOnFocusOut = (e) => log("out", e.target);
          document.addEventListener("focusin", window.__dogfoodOnFocusIn, true);
          document.addEventListener("focusout", window.__dogfoodOnFocusOut, true);
        });
        await targetEl.scrollIntoViewIfNeeded().catch(() => {});
        // Real pointer click so hit-testing / overlays / pointer-events are genuinely verified
        await targetEl.click({ timeout: 5_000 });
        await page.waitForTimeout(450);
        const editorCheck = await page.evaluate((expectedId) => {
          if (window.__dogfoodOnFocusIn)
            document.removeEventListener("focusin", window.__dogfoodOnFocusIn, true);
          if (window.__dogfoodOnFocusOut)
            document.removeEventListener("focusout", window.__dogfoodOnFocusOut, true);
          const matching = expectedId
            ? document.querySelector(
                `[data-resume-editor-target="${CSS.escape(expectedId)}"]`,
              )
            : null;
          const editPane = document.querySelector('[data-resume-pane="edit"]');
          const details = document.querySelector('[data-resume-identity-details]');
          const active = document.activeElement;
          const editModeActive = Boolean(
            editPane && (editPane.checkVisibility?.() ?? editPane.offsetParent !== null),
          );
          const rect = matching?.getBoundingClientRect?.();
          const focusedMatches = Boolean(
            matching &&
              active &&
              (active === matching || matching.contains(active)),
          );
          return {
            editModeActive,
            hasMatchingTarget: Boolean(matching),
            detailsOpen: Boolean(details?.open),
            targetDisabled: Boolean(matching?.disabled),
            targetBox: rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : "none",
            focusLog: (window.__dogfoodFocusLog ?? []).slice(0, 12),
            focusedMatches,
            activeTag: active?.tagName ?? null,
          };
        }, targetId);
        const ok =
          editorCheck.editModeActive &&
          editorCheck.hasMatchingTarget &&
          editorCheck.focusedMatches;
        clickToEditStatus = ok ? "PASS" : "FAIL";
        clickToEditDetail = `row[${iframeSearch.matchedRowIndex}] real-click targetId=${targetId}, editModeActive=${editorCheck.editModeActive}, hasMatchingTarget=${editorCheck.hasMatchingTarget}, detailsOpen=${editorCheck.detailsOpen}, targetDisabled=${editorCheck.targetDisabled}, box=${editorCheck.targetBox}, focusedMatches=${editorCheck.focusedMatches} (active=${editorCheck.activeTag}, log=${JSON.stringify(editorCheck.focusLog)})`;
      } else {
        clickToEditStatus = "FAIL";
        clickToEditDetail =
          "Preview iframe rendered no [data-resume-target-id] nodes";
      }
    }

    results.push(
      makeGateResult("gate_b_07_shortlisted_click_to_edit", {
        status: clickToEditStatus,
        required: isSyntheticSeed || hasIframe,
        metric: {
          hasIframe,
          rowsChecked: iframeSearch.rowsChecked,
          matchedRowIndex: iframeSearch.matchedRowIndex,
          status: clickToEditStatus,
        },
        threshold:
          "real pointer click on [data-resume-target-id] -> Edit + focused matching target",
        detail: clickToEditDetail,
      }),
    );

    // #9: Switch to Changes tab (`/^Changes\b/i` matches "Changes (8)") on Job 1, click Job 2 -> stays active
    const changesTab = page
      .locator("main")
      .getByRole("button", { name: /^Changes\b/i })
      .first();
    const hasChangesTab =
      (await changesTab.count()) > 0 && (await changesTab.isVisible());
    if (hasChangesTab) {
      await changesTab.click();
      await page.waitForTimeout(300);
      await dismissDetailSheetIfCovering(page);
    }
    const listRows = page.locator("main [data-list-row-id]:visible");
    const rowCount = await listRows.count();
    if (hasChangesTab && rowCount >= 2) {
      await listRows.nth(1).click({ timeout: 5_000 });
      await page.waitForTimeout(450);
      const changesStillActive = await page
        .locator("main")
        .getByRole("button", { name: /^Changes\b/i })
        .first()
        .evaluate((btn) => {
          return (
            btn.getAttribute("aria-pressed") === "true" ||
            btn.getAttribute("aria-selected") === "true" ||
            btn.getAttribute("data-state") === "active"
          );
        })
        .catch(() => false);
      results.push(
        makeGateResult("gate_b_09_shortlisted_changes_persistence", {
          status: changesStillActive ? "PASS" : "FAIL",
          required: true,
          metric: { changesStillActive, rowCount },
          threshold: "Changes tab remains active after switching to Job 2",
          detail: changesStillActive
            ? "Changes tab stayed active on Job 2"
            : "Changes tab reset away from Changes after clicking Job 2",
        }),
      );
    } else {
      results.push(
        makeGateResult("gate_b_09_shortlisted_changes_persistence", {
          status: isSyntheticSeed ? "FAIL" : "UNEXERCISED",
          required: isSyntheticSeed,
          metric: { hasChangesTab, rowCount },
          threshold: "Changes tab persists across Shortlisted job switches",
          detail: isSyntheticSeed
            ? `Changes tab (${hasChangesTab}) or >= 2 Shortlisted rows (${rowCount}) missing in synthetic seed`
            : `Fewer than 2 Shortlisted drafts with Changes in real-profile clone (UNEXERCISED; covered by --quick seed)`,
        }),
      );
    }
  } catch (error) {
    for (const id of [
      "gate_b_07_shortlisted_click_to_edit",
      "gate_b_09_shortlisted_changes_persistence",
    ]) {
      if (!results.some((r) => r.id === id)) {
        results.push(
          makeGateResult(id, {
            status: "HARNESS_ERROR",
            required: true,
            metric: null,
            threshold: "Shortlisted invariant",
            detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
          }),
        );
      }
    }
  }

  // --- #12: Profile suggestions: hide ghost null cards + Edit this focuses real form input ---
  try {
    await navTo(page, "Profile");
    await page.waitForTimeout(500);
    if (screenshotsDir) {
      await captureWindowPng(
        app,
        page,
        path.join(screenshotsDir, "gate-b-profile-basics.png"),
      ).catch(() => {});
    }

    const suggestionsScan = await page.evaluate(() => {
      const mainText = document.querySelector("main")?.innerText ?? "";
      const hasRawNullCard =
        /\bSecondary email\b[\s\S]{0,120}\bnull\b/i.test(mainText) ||
        /\bSuggested:\s*(null|undefined)\b/i.test(mainText);
      const editButtons = [...document.querySelectorAll("main button")].filter(
        (b) =>
          /^Edit this\b/i.test((b.textContent ?? "").trim()) &&
          (b.checkVisibility?.() ?? b.offsetParent !== null),
      );
      return {
        hasRawNullCard,
        editButtonCount: editButtons.length,
      };
    });

    let profileStatus = "PASS";
    let editThisFocusedControl = null;
    let editThisDetail = "No visible Edit this suggestion button";

    if (suggestionsScan.hasRawNullCard) {
      profileStatus = "FAIL";
    }

    if (suggestionsScan.editButtonCount > 0) {
      const editBtn = page
        .locator("main")
        .getByRole("button", { name: /^Edit this\b/i })
        .first();
      await editBtn.click();
      await page.waitForTimeout(450);
      const focusInfo = await page.evaluate(() => {
        const el = document.activeElement;
        const tag = el?.tagName ?? null;
        const role = el?.getAttribute?.("role") ?? null;
        const isFormControl =
          tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
        const isTabButton = role === "tab";
        return {
          tag,
          role,
          name: el?.getAttribute?.("name") ?? el?.id ?? null,
          isFormControl,
          isTabButton,
        };
      });
      editThisFocusedControl =
        focusInfo.isFormControl && !focusInfo.isTabButton;
      editThisDetail = `activeElement=${focusInfo.tag} (name=${focusInfo.name}, role=${focusInfo.role})`;
      if (!editThisFocusedControl) {
        profileStatus = "FAIL";
      }
    } else if (isSyntheticSeed) {
      profileStatus = "FAIL";
      editThisFocusedControl = false;
      editThisDetail =
        "Expected valid Profile import suggestion with Edit this button in synthetic seed";
    } else if (!suggestionsScan.hasRawNullCard) {
      // Real data has 0 pending suggestions -> ghost null check passed, Edit this unexercised
      profileStatus = "UNEXERCISED";
      editThisDetail =
        "0 ghost null cards; no pending Edit this suggestions in real-profile clone (UNEXERCISED)";
    }

    results.push(
      makeGateResult("gate_b_12_profile_suggestions_clean_and_focus", {
        status: profileStatus,
        required: isSyntheticSeed || profileStatus === "FAIL",
        metric: {
          hasRawNullCard: suggestionsScan.hasRawNullCard,
          editButtonCount: suggestionsScan.editButtonCount,
          editThisFocusedControl,
        },
        threshold:
          "no ghost null/undefined suggestion cards; Edit this focuses a real form control",
        detail: `hasRawNullCard=${suggestionsScan.hasRawNullCard}; ${editThisDetail}`,
      }),
    );
  } catch (error) {
    results.push(
      makeGateResult("gate_b_12_profile_suggestions_clean_and_focus", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Profile suggestions clean and focusable",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- #18: Settings scroll-spy tabs keep aria-current="location" 1.5s after click ---
  try {
    await navTo(page, "Settings");
    await page.waitForTimeout(450);
    const tabsToCheck = ["Resumes", "Applying", "App & device"];
    const tabOutcomes = [];
    for (const label of tabsToCheck) {
      const link = page
        .locator('nav[aria-label="Settings sections"]')
        .getByRole("link", { name: label, exact: true })
        .first();
      if ((await link.count()) === 0) {
        tabOutcomes.push({ label, ok: false, current: null, missing: true });
        continue;
      }
      await link.click();
      await page.waitForTimeout(1500);
      const current = await page.evaluate(() => {
        const active = document.querySelector(
          'nav[aria-label="Settings sections"] a[aria-current="location"]',
        );
        return active?.textContent?.trim() ?? null;
      });
      tabOutcomes.push({ label, ok: current === label, current });
    }
    if (screenshotsDir) {
      await captureWindowPng(
        app,
        page,
        path.join(screenshotsDir, "gate-b-settings.png"),
      ).catch(() => {});
    }
    const allTabsSticky = tabOutcomes.every((t) => t.ok);
    results.push(
      makeGateResult("gate_b_18_settings_tab_scroll_spy", {
        status: allTabsSticky ? "PASS" : "FAIL",
        required: true,
        metric: tabOutcomes,
        threshold:
          'each clicked Settings section keeps aria-current="location" 1.5s after scroll settles',
        detail: tabOutcomes
          .map((t) => `${t.label}->${t.current ?? "none"}`)
          .join(", "),
      }),
    );
  } catch (error) {
    results.push(
      makeGateResult("gate_b_18_settings_tab_scroll_spy", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Settings tab scroll-spy stability",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  return results;
}

// ============================================================================
// Gate C — Worst-Case Geometry & Visual Invariants
// ============================================================================
export async function runGateC_GeometryVisual({
  app,
  page,
  isSyntheticSeed = true,
  screenshotsDir,
}) {
  const results = [];

  // Capture Home & Find jobs baseline at 1280x720 with Assistant sidebar closed
  await setWindowContentSize(app, page, 1280, 720);
  await ensureAssistantClosed(page);
  if (screenshotsDir) {
    await navTo(page, "Home").catch(() => {});
    await captureWindowPng(
      app,
      page,
      path.join(screenshotsDir, "gate-c-home-1280x720.png"),
    ).catch(() => {});
    await navTo(page, "Find jobs").catch(() => {});
    await captureWindowPng(
      app,
      page,
      path.join(screenshotsDir, "gate-c-find-jobs-1280x720.png"),
    ).catch(() => {});
  }

  // --- #10: Shortlisted worst-case paper visible height at 1280x720 & 1440x900 ---
  try {
    await ensureAssistantClosed(page);
    await navTo(page, "Shortlisted");
    await page.waitForTimeout(500);

    const activateResumeTab = async () => {
      const resumeBtn = page
        .locator("main")
        .getByRole("button", { name: /^Resume$/i })
        .first();
      if ((await resumeBtn.count()) > 0 && (await resumeBtn.isVisible())) {
        await resumeBtn.click({ timeout: 5_000 }).catch(() => {});
        await page.waitForTimeout(400);
      }
    };

    const hasVisiblePaperTarget = async () =>
      (await page.locator("main iframe:visible").count()) > 0 ||
      (await page.locator("main [data-resume-writing]:visible").count()) > 0;

    // If a stacked detail sheet is already open with a resume preview, measure it
    // directly instead of trying to click list rows behind the overlay.
    const sheetState = await getDetailSheetOverlayState(page);
    if (sheetState.covering && !isSyntheticSeed && (sheetState.hasPreview || sheetState.hasResumeBtn)) {
      await activateResumeTab();
    } else {
      if (sheetState.covering) {
        await dismissDetailSheetIfCovering(page);
      }
      // Explicitly click Aurora Systems (the kitchen-sink job with all banners) when on synthetic seed
      const auroraRow = page
        .locator("main [data-list-row-id]:visible")
        .filter({ hasText: /Aurora Systems/i })
        .first();
      const targetRow =
        isSyntheticSeed && (await auroraRow.count()) > 0
          ? auroraRow
          : page.locator("main [data-list-row-id]:visible").first();
      if ((await targetRow.count()) > 0) {
        await targetRow.click({ timeout: 5_000 });
        await page.waitForTimeout(450);
      }
      await activateResumeTab();

      // On real-profile clones, row #0 can be queued/waiting without an iframe;
      // check up to 5 visible rows so we measure an actual rendered resume preview.
      if (!isSyntheticSeed && !(await hasVisiblePaperTarget())) {
        const candidateRows = page.locator("main [data-list-row-id]:visible");
        const maxCheck = Math.min(5, await candidateRows.count().catch(() => 0));
        for (let idx = 1; idx < maxCheck; idx += 1) {
          await dismissDetailSheetIfCovering(page);
          await candidateRows.nth(idx).click({ timeout: 5_000 }).catch(() => {});
          await page.waitForTimeout(450);
          await activateResumeTab();
          if (await hasVisiblePaperTarget()) break;
        }
      }
    }

    // Verify worst-case banners are actually rendered on Aurora Systems in synthetic seed
    // (eligibility + stopReason + aggressiveReview + employerNeedsYou + cover letter!)
    const banners = await page.evaluate(() => {
      const vis = (sel) => {
        const el = document.querySelector(sel);
        return Boolean(el && (el.checkVisibility?.() ?? el.offsetParent !== null));
      };
      const mainText = document.querySelector("main")?.innerText ?? "";
      return {
        eligibility: vis("main [data-shortlist-eligibility]"),
        stopReason: vis("main [data-apply-failed]"),
        aggressiveReview: vis("main [data-aggressive-approval-banner]"),
        employerNeedsYou: vis("main [data-employer-needs-you-callout]"),
        staleQueued: vis("main [data-resume-stale-banner]"),
        coverLetterMentioned: /Cover letter/i.test(mainText),
      };
    });

    const measurements = [];
    for (const [w, h] of [
      [1280, 720],
      [1440, 900],
    ]) {
      await setWindowContentSize(app, page, w, h);
      await page.waitForTimeout(450);
      const shotPath = screenshotsDir
        ? path.join(screenshotsDir, `gate-c-shortlisted-${w}x${h}.png`)
        : null;
      if (shotPath) {
        await captureWindowPng(app, page, shotPath).catch(() => {});
      }
      const geom = await page.evaluate(() => {
        const vh = window.innerHeight;
        const iframe = [...document.querySelectorAll("main iframe")].find(
          (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
        );
        const target =
          iframe ??
          document.querySelector("main [data-resume-writing]") ??
          null;
        if (!target) return { found: false, vh, visibleHeight: 0, ratio: 0 };
        const rect = target.getBoundingClientRect();
        let top = Math.max(0, rect.top);
        let bottom = Math.min(vh, rect.bottom);
        // Clip against every overflow-clipping ancestor so scrolled-off paper isn't overcounted
        for (
          let cur = target.parentElement;
          cur && cur !== document.body;
          cur = cur.parentElement
        ) {
          const style = getComputedStyle(cur);
          if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
            const pRect = cur.getBoundingClientRect();
            top = Math.max(top, pRect.top);
            bottom = Math.min(bottom, pRect.bottom);
          }
        }
        const visibleHeight = Math.max(0, Math.round(bottom - top));
        return {
          found: true,
          vh,
          visibleHeight,
          ratio: vh > 0 ? Math.round((visibleHeight / vh) * 1000) / 1000 : 0,
        };
      });
      measurements.push({ viewport: `${w}x${h}`, ...geom, screenshot: shotPath });
    }

    const anyFound = measurements.some((m) => m.found);
    const heightOk = measurements.every(
      (m) => m.found && m.visibleHeight >= 380 && m.ratio >= 0.55,
    );
    const bannersAllActive =
      banners.eligibility &&
      banners.stopReason &&
      banners.aggressiveReview &&
      banners.employerNeedsYou;

    let paperStatus = "PASS";
    if (!anyFound) {
      paperStatus = isSyntheticSeed ? "FAIL" : "UNEXERCISED";
    } else if (!heightOk || (isSyntheticSeed && !bannersAllActive)) {
      paperStatus = "FAIL";
    }

    results.push(
      makeGateResult("gate_c_10_shortlisted_paper_height", {
        status: paperStatus,
        required: isSyntheticSeed || anyFound,
        metric: {
          banners,
          measurements: measurements.map(
            ({ viewport, visibleHeight, vh, ratio }) => ({
              viewport,
              visibleHeight,
              vh,
              ratio,
            }),
          ),
        },
        threshold:
          ">= 55% of viewport height AND >= 380px at 1280x720+ with all worst-case banners active",
        detail: `${measurements
          .map(
            (m) =>
              `${m.viewport}: ${m.visibleHeight}px / ${m.vh}px (${Math.round(m.ratio * 100)}%)`,
          )
          .join("; ")} | banners(elig=${banners.eligibility}, stop=${banners.stopReason}, aggr=${banners.aggressiveReview}, empNY=${banners.employerNeedsYou}, stale=${banners.staleQueued}, cover=${banners.coverLetterMentioned})`,
        evidence: measurements[0]?.screenshot ?? null,
      }),
    );
  } catch (error) {
    results.push(
      makeGateResult("gate_c_10_shortlisted_paper_height", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: ">= 55% viewport height and >= 380px",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- #11: Applications stage pills at 1280x720 ---
  try {
    await setWindowContentSize(app, page, 1280, 720);
    await navTo(page, "Applications");
    await page.waitForTimeout(500);
    const appShot = screenshotsDir
      ? path.join(screenshotsDir, "gate-c-applications-1280x720.png")
      : null;
    if (appShot) {
      await captureWindowPng(app, page, appShot).catch(() => {});
    }

    // FilterChip renders `<span>Assessment</span><span>1</span>`, so textContent is "Assessment1" (no space).
    const stageCheck = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll("main button")].filter(
        (b) => b.checkVisibility?.() ?? b.offsetParent !== null,
      );
      const labels = buttons.map((b) =>
        (b.innerText || b.textContent || "").trim().replace(/\s+/g, " "),
      );
      const assessmentInline = labels.some((l) =>
        /^Assessment(?:\s*\d[\d,]*)?$/i.test(l),
      );
      const interviewPills = labels.filter((l) =>
        /^Interviews?(?:\s*\d[\d,]*)?$/i.test(l),
      );
      const moreStagesBtn = buttons.find((b) =>
        /More stages/i.test(b.textContent ?? ""),
      );
      return {
        assessmentInline,
        interviewPills,
        hasMoreStages: Boolean(moreStagesBtn),
      };
    });

    const noDuplicateInterview = stageCheck.interviewPills.length <= 1;
    let stageStatus = "PASS";
    if (!noDuplicateInterview) {
      stageStatus = "FAIL";
    } else if (!stageCheck.assessmentInline) {
      stageStatus = isSyntheticSeed ? "FAIL" : "UNEXERCISED";
    }

    results.push(
      makeGateResult("gate_c_11_applications_stage_pills", {
        status: stageStatus,
        required: isSyntheticSeed || !noDuplicateInterview,
        metric: stageCheck,
        threshold:
          "Assessment visible inline (not hidden in More stages) + at most 1 Interview pill at 1280x720+",
        detail: `assessmentInline=${stageCheck.assessmentInline}, interviewPills=${JSON.stringify(stageCheck.interviewPills)}, hasMoreStages=${stageCheck.hasMoreStages}`,
        evidence: appShot,
      }),
    );
  } catch (error) {
    results.push(
      makeGateResult("gate_c_11_applications_stage_pills", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Applications stage pills inline & deduplicated",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- #16: Profile -> Background structure (Projects, Links, Languages, no X | X, no duplicate URLs) ---
  try {
    await navTo(page, "Profile");
    await page.waitForTimeout(350);
    const bgTab = page
      .locator("main")
      .getByRole("tab", { name: /^Background$/i })
      .or(page.locator("main").getByRole("button", { name: /^Background$/i }))
      .first();
    if ((await bgTab.count()) > 0 && (await bgTab.isVisible())) {
      await bgTab.click();
      await page.waitForTimeout(450);
    }
    const bgShot = screenshotsDir
      ? path.join(screenshotsDir, "gate-c-profile-background-1280x720.png")
      : null;
    if (bgShot) {
      await captureWindowPng(app, page, bgShot).catch(() => {});
    }

    const bgAudit = await page.evaluate(() => {
      const main = document.querySelector("main");
      if (!main) return null;
      const headings = [...main.querySelectorAll("h1,h2,h3,h4,legend")]
        .filter((h) => h.checkVisibility?.() ?? h.offsetParent !== null)
        .map((h) => (h.textContent ?? "").trim());
      const hasProjects = headings.some((h) => /\bProjects\b/i.test(h));
      const hasLinks = headings.some((h) => /\bLinks\b/i.test(h));
      const hasLanguages = headings.some((h) => /\bLanguages\b/i.test(h));

      // Detect "X | X" repeated title/subtitle text patterns
      const text = main.innerText ?? "";
      const repeatedPipeMatches = [];
      for (const line of text.split(/\r?\n/)) {
        const parts = line
          .split(/\s+[|·]\s+/)
          .map((p) => p.trim())
          .filter(Boolean);
        if (
          parts.length >= 2 &&
          parts[0].length > 2 &&
          parts[0].toLowerCase() === parts[1].toLowerCase()
        ) {
          repeatedPipeMatches.push(line.trim());
        }
      }

      // Detect duplicate identical link URLs
      const urlInputs = [
        ...main.querySelectorAll(
          'input[type="url"], input[name*="url" i], a[href^="http"]',
        ),
      ]
        .filter((el) => el.checkVisibility?.() ?? el.offsetParent !== null)
        .map((el) =>
          (el.tagName === "A" ? el.getAttribute("href") : el.value ?? "")
            .trim()
            .replace(/\/+$/, "")
            .toLowerCase(),
        )
        .filter((u) => u.startsWith("http"));
      const seen = new Set();
      const duplicateUrls = [];
      for (const u of urlInputs) {
        if (seen.has(u)) duplicateUrls.push(u);
        seen.add(u);
      }

      return {
        hasProjects,
        hasLinks,
        hasLanguages,
        repeatedPipeMatches,
        duplicateUrls,
      };
    });

    const ok =
      Boolean(bgAudit) &&
      bgAudit.hasProjects &&
      bgAudit.hasLinks &&
      bgAudit.hasLanguages &&
      bgAudit.repeatedPipeMatches.length === 0 &&
      bgAudit.duplicateUrls.length === 0;
    results.push(
      makeGateResult("gate_c_16_profile_background_structure", {
        status: ok ? "PASS" : "FAIL",
        required: true,
        metric: bgAudit,
        threshold:
          "distinct Projects/Links/Languages headings, 0 'X | X' duplicates, 0 duplicate link URLs",
        detail: bgAudit
          ? `headings(Projects=${bgAudit.hasProjects}, Links=${bgAudit.hasLinks}, Languages=${bgAudit.hasLanguages}), repeatedPipe=${bgAudit.repeatedPipeMatches.length}, duplicateUrls=${bgAudit.duplicateUrls.length}`
          : "Main container not found",
        evidence: bgShot,
      }),
    );
  } catch (error) {
    results.push(
      makeGateResult("gate_c_16_profile_background_structure", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Profile Background headings & deduplication",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  return results;
}

// ============================================================================
// Cross-platform Media & PDF Binary Resolution (Mac Homebrew / stripped PATH /
// Windows Chocolatey, Scoop, Winget)
// ============================================================================
function isRunnableBinary(binPath, probeArgs = ["-version"]) {
  try {
    execFileSync(binPath, probeArgs, { stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

function findWingetBinary(exeName, packagePrefixes) {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const linksCandidate = path.join(
    localAppData,
    "Microsoft",
    "WinGet",
    "Links",
    exeName,
  );
  if (existsSync(linksCandidate)) return linksCandidate;

  const pkgsDir = path.join(localAppData, "Microsoft", "WinGet", "Packages");
  if (!existsSync(pkgsDir)) return null;
  try {
    for (const pkg of readdirSync(pkgsDir)) {
      if (
        !packagePrefixes.some((prefix) =>
          pkg.toLowerCase().startsWith(prefix.toLowerCase()),
        )
      ) {
        continue;
      }
      const pkgRoot = path.join(pkgsDir, pkg);
      const directBin = path.join(pkgRoot, "bin", exeName);
      if (existsSync(directBin)) return directBin;
      for (const sub of readdirSync(pkgRoot, { withFileTypes: true })) {
        if (!sub.isDirectory()) continue;
        const nestedBin = path.join(pkgRoot, sub.name, "bin", exeName);
        if (existsSync(nestedBin)) return nestedBin;
        const deepBin = path.join(
          pkgRoot,
          sub.name,
          "Library",
          "bin",
          exeName,
        );
        if (existsSync(deepBin)) return deepBin;
      }
    }
  } catch {
    /* ignore inaccessible WinGet directories */
  }
  return null;
}

/**
 * Resolves `ffmpeg` reliably even under stripped non-interactive PATHs (e.g.
 * macOS Apple Silicon `/opt/homebrew/bin/ffmpeg` or Windows Chocolatey/Scoop/Winget).
 */
export function resolveFfmpegPath() {
  const envPath = process.env.FFMPEG_PATH?.trim();
  if (envPath && existsSync(envPath) && isRunnableBinary(envPath)) {
    return envPath;
  }

  if (isRunnableBinary("ffmpeg")) {
    return "ffmpeg";
  }

  const candidates =
    process.platform === "win32"
      ? [
          "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
          "C:\\ffmpeg\\bin\\ffmpeg.exe",
          path.join(os.homedir(), "scoop", "shims", "ffmpeg.exe"),
          findWingetBinary("ffmpeg.exe", ["Gyan.FFmpeg", "BtbN.FFmpeg", "FFmpeg"]),
        ]
      : [
          "/opt/homebrew/bin/ffmpeg",
          "/usr/local/bin/ffmpeg",
          "/opt/local/bin/ffmpeg",
          "/usr/bin/ffmpeg",
        ];

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate) && isRunnableBinary(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Resolves `pdftoppm` (Poppler) for rendering PDF pages to PNGs in visual evidence bundles. */
export function resolvePdftoppmPath() {
  const envPath = process.env.PDFTOPPM_PATH?.trim();
  if (envPath && existsSync(envPath) && isRunnableBinary(envPath, ["-v"])) {
    return envPath;
  }

  if (isRunnableBinary("pdftoppm", ["-v"])) {
    return "pdftoppm";
  }

  const candidates =
    process.platform === "win32"
      ? [
          "C:\\ProgramData\\chocolatey\\bin\\pdftoppm.exe",
          path.join(os.homedir(), "scoop", "shims", "pdftoppm.exe"),
          findWingetBinary("pdftoppm.exe", ["oschwartz10612.Poppler", "Poppler"]),
        ]
      : [
          "/opt/homebrew/bin/pdftoppm",
          "/usr/local/bin/pdftoppm",
          "/opt/local/bin/pdftoppm",
          "/usr/bin/pdftoppm",
        ];

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate) && isRunnableBinary(candidate, ["-v"])) {
      return candidate;
    }
  }
  return null;
}

// ============================================================================
// AI Visual Evidence Bundle Collector (`--full` multi-state screenshots)
// ============================================================================
export async function captureFullVisualEvidence({
  app,
  page,
  outDir,
  screenshotsDir,
  isSyntheticSeed = true,
}) {
  mkdirSync(screenshotsDir, { recursive: true });
  const records = [];
  const recordShot = async ({ id, screen, state, viewport, fileName }) => {
    const absPath = path.join(screenshotsDir, fileName);
    await captureWindowPng(app, page, absPath).catch(() => {});
    if (existsSync(absPath)) {
      records.push({
        id,
        screen,
        state,
        viewport,
        relativePath: path.relative(outDir, absPath).replaceAll("\\", "/"),
        absolutePath: absPath,
        bytes: statSync(absPath).size,
      });
    }
  };

  const viewports = [
    [1280, 720],
    [1440, 900],
  ];

  // Keep Assistant sidebar closed for standard full-screen evidence; step 8 opens it explicitly.
  await ensureAssistantClosed(page);

  // 1) Home (1280x720 + 1440x900)
  await navTo(page, "Home").catch(() => {});
  await page.waitForTimeout(350);
  for (const [w, h] of viewports) {
    await setWindowContentSize(app, page, w, h);
    await recordShot({
      id: `home-${w}x${h}`,
      screen: "Home",
      state: "default",
      viewport: `${w}x${h}`,
      fileName: `evidence-home-${w}x${h}.png`,
    });
  }

  // 2) Find jobs — active search / loading state + scrolled state at 1280x720, plus 1440x900
  await setWindowContentSize(app, page, 1280, 720);
  await navTo(page, "Find jobs").catch(() => {});
  await page
    .evaluate(async () => {
      await window.nestor?.jobs?.run?.("start_search", {
        depth: "quick",
        postedWithin: "any",
        sites: { all: true, except: [] },
      });
    })
    .catch(() => {});
  await page.waitForTimeout(350);
  await recordShot({
    id: "find-jobs-active-1280x720",
    screen: "Find jobs",
    state: "active-search",
    viewport: "1280x720",
    fileName: "evidence-find-jobs-active-1280x720.png",
  });
  await page.mouse.wheel(0, 900).catch(() => {});
  await page.waitForTimeout(350);
  await recordShot({
    id: "find-jobs-scrolled-1280x720",
    screen: "Find jobs",
    state: "scrolled",
    viewport: "1280x720",
    fileName: "evidence-find-jobs-scrolled-1280x720.png",
  });
  await setWindowContentSize(app, page, 1440, 900);
  await recordShot({
    id: "find-jobs-1440x900",
    screen: "Find jobs",
    state: "active-search",
    viewport: "1440x900",
    fileName: "evidence-find-jobs-1440x900.png",
  });

  // 3) Shortlisted — worst-case banners (Resume), Changes view, and Edit view at 1280x720 & 1440x900
  await navTo(page, "Shortlisted").catch(() => {});
  await page.waitForTimeout(450);
  if (isSyntheticSeed) {
    const auroraRow = page
      .locator("main [data-list-row-id]:visible")
      .filter({ hasText: /Aurora Systems/i })
      .first();
    if ((await auroraRow.count()) > 0) {
      await auroraRow.click().catch(() => {});
      await page.waitForTimeout(400);
    }
  }
  const clickShortlistMode = async (pattern) => {
    const btn = page.locator("main").getByRole("button", { name: pattern }).first();
    if ((await btn.count()) > 0 && (await btn.isVisible())) {
      await btn.click().catch(() => {});
      await page.waitForTimeout(350);
      return true;
    }
    return false;
  };
  for (const [w, h] of viewports) {
    await setWindowContentSize(app, page, w, h);
    await clickShortlistMode(/^Resume$/i);
    await recordShot({
      id: `shortlisted-banners-${w}x${h}`,
      screen: "Shortlisted",
      state: "worst-case-banners",
      viewport: `${w}x${h}`,
      fileName: `evidence-shortlisted-banners-${w}x${h}.png`,
    });
    if (await clickShortlistMode(/^Changes\b/i)) {
      await recordShot({
        id: `shortlisted-changes-${w}x${h}`,
        screen: "Shortlisted",
        state: "changes-view",
        viewport: `${w}x${h}`,
        fileName: `evidence-shortlisted-changes-${w}x${h}.png`,
      });
    }
    if (await clickShortlistMode(/^Edit$/i)) {
      await recordShot({
        id: `shortlisted-edit-${w}x${h}`,
        screen: "Shortlisted",
        state: "edit-view",
        viewport: `${w}x${h}`,
        fileName: `evidence-shortlisted-edit-${w}x${h}.png`,
      });
    }
    await clickShortlistMode(/^Resume$/i);
  }

  // 4) Needs you — open choices + expanded uncertain sends at 1280x720 & 1440x900
  await navTo(page, "Needs you").catch(() => {});
  await page.waitForTimeout(450);
  const showReceiptsBtn = page
    .getByRole("region", { name: /Check uncertain sends/i })
    .getByRole("button", { name: /Show receipts/i })
    .first();
  if ((await showReceiptsBtn.count()) > 0 && (await showReceiptsBtn.isVisible())) {
    await showReceiptsBtn.click().catch(() => {});
    await page.waitForTimeout(300);
  }
  for (const [w, h] of viewports) {
    await setWindowContentSize(app, page, w, h);
    await recordShot({
      id: `needs-you-${w}x${h}`,
      screen: "Needs you",
      state: "open-choices-and-uncertain-sends",
      viewport: `${w}x${h}`,
      fileName: `evidence-needs-you-${w}x${h}.png`,
    });
  }

  // 5) Applications — inline stages + open/focused status dropdown at 1280x720 & 1440x900
  await navTo(page, "Applications").catch(() => {});
  await page.waitForTimeout(450);
  await setWindowContentSize(app, page, 1280, 720);
  await recordShot({
    id: "applications-1280x720",
    screen: "Applications",
    state: "inline-stages",
    viewport: "1280x720",
    fileName: "evidence-applications-1280x720.png",
  });
  const firstAppRow = page.locator("main [data-list-row-id]:visible").first();
  if ((await firstAppRow.count()) > 0) {
    await firstAppRow.click().catch(() => {});
    await page.waitForTimeout(300);
  }
  const appSelect = page.locator("main select:visible").first();
  if ((await appSelect.count()) > 0) {
    await appSelect.focus().catch(() => {});
    await page.waitForTimeout(250);
    await recordShot({
      id: "applications-dropdown-1280x720",
      screen: "Applications",
      state: "status-dropdown-focused",
      viewport: "1280x720",
      fileName: "evidence-applications-dropdown-1280x720.png",
    });
  }
  await setWindowContentSize(app, page, 1440, 900);
  await recordShot({
    id: "applications-1440x900",
    screen: "Applications",
    state: "inline-stages",
    viewport: "1440x900",
    fileName: "evidence-applications-1440x900.png",
  });

  // 6) Profile — Basics + Background at 1280x720 & 1440x900
  await navTo(page, "Profile").catch(() => {});
  await page.waitForTimeout(400);
  const basicsTab = page
    .locator("main")
    .getByRole("tab", { name: /^Basics$/i })
    .or(page.locator("main").getByRole("button", { name: /^Basics$/i }))
    .first();
  if ((await basicsTab.count()) > 0 && (await basicsTab.isVisible())) {
    await basicsTab.click().catch(() => {});
    await page.waitForTimeout(300);
  }
  for (const [w, h] of viewports) {
    await setWindowContentSize(app, page, w, h);
    await recordShot({
      id: `profile-basics-${w}x${h}`,
      screen: "Profile",
      state: "basics",
      viewport: `${w}x${h}`,
      fileName: `evidence-profile-basics-${w}x${h}.png`,
    });
  }
  const bgTab = page
    .locator("main")
    .getByRole("tab", { name: /^Background$/i })
    .or(page.locator("main").getByRole("button", { name: /^Background$/i }))
    .first();
  if ((await bgTab.count()) > 0 && (await bgTab.isVisible())) {
    await bgTab.click().catch(() => {});
    await page.waitForTimeout(350);
  }
  for (const [w, h] of viewports) {
    await setWindowContentSize(app, page, w, h);
    await recordShot({
      id: `profile-background-${w}x${h}`,
      screen: "Profile",
      state: "background",
      viewport: `${w}x${h}`,
      fileName: `evidence-profile-background-${w}x${h}.png`,
    });
  }

  // 7) Settings — tabs settled at 1280x720 & 1440x900
  await navTo(page, "Settings").catch(() => {});
  await page.waitForTimeout(450);
  for (const [w, h] of viewports) {
    await setWindowContentSize(app, page, w, h);
    await recordShot({
      id: `settings-${w}x${h}`,
      screen: "Settings",
      state: "tabs-settled",
      viewport: `${w}x${h}`,
      fileName: `evidence-settings-${w}x${h}.png`,
    });
  }

  // 8) Assistant panel open at 1280x720 & 1440x900 (open explicitly for this shot, then close cleanly)
  await navTo(page, "Home").catch(() => {});
  await page.waitForTimeout(300);
  const assistantToggle = page
    .locator(
      '[data-assistant-toggle], header:not(main header) button:has-text("Assistant")',
    )
    .first();
  if ((await assistantToggle.count()) > 0 && (await assistantToggle.isVisible())) {
    const isOpenNow =
      (await assistantToggle.getAttribute("aria-pressed")) === "true";
    if (!isOpenNow) {
      await assistantToggle.click({ timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(450);
    }
    for (const [w, h] of viewports) {
      await setWindowContentSize(app, page, w, h);
      await recordShot({
        id: `assistant-open-${w}x${h}`,
        screen: "Assistant",
        state: "panel-open",
        viewport: `${w}x${h}`,
        fileName: `evidence-assistant-open-${w}x${h}.png`,
      });
    }
    await ensureAssistantClosed(page);
  }

  await setWindowContentSize(app, page, 1280, 720);
  return records;
}

// ============================================================================
// Gate D — Short 30fps Smoothness Video Clip (--video)
// ============================================================================
export async function runGateD_SmoothnessClip({
  app,
  page,
  clipsDir,
  durationSeconds = 10,
}) {
  mkdirSync(clipsDir, { recursive: true });
  const framesDir = path.join(clipsDir, "frames-tmp");
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });

  await ensureAssistantClosed(page);
  await setWindowContentSize(app, page, 1280, 720);

  // Kick background search so video captures smoothness under active load
  await page
    .evaluate(async () => {
      await window.nestor?.jobs?.run?.("start_search", {
        depth: "quick",
        postedWithin: "any",
        sites: { all: true, except: [] },
      });
    })
    .catch(() => {});

  // Position on Find jobs BEFORE starting screencast so frame 0 begins immediately in motion
  await navTo(page, "Find jobs").catch(() => {});
  await moveMouseToScrollableMain(page);

  const cdp = await page.context().newCDPSession(page);
  const capturedFrames = [];
  let frameIndex = 0;

  cdp.on("Page.screencastFrame", async (event) => {
    const idx = frameIndex++;
    const tsMs =
      typeof event.metadata?.timestamp === "number"
        ? event.metadata.timestamp * 1000
        : Date.now();
    const frameFile = path.join(
      framesDir,
      `frame-${String(idx).padStart(5, "0")}.jpg`,
    );
    try {
      writeFileSync(frameFile, Buffer.from(event.data, "base64"));
      capturedFrames.push({ file: frameFile, tsMs });
    } catch {
      /* ignore transient frame write error */
    }
    await cdp
      .send("Page.screencastFrameAck", { sessionId: event.sessionId })
      .catch(() => {});
  });

  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 80,
    everyNthFrame: 1,
  });

  const startedAt = Date.now();
  const targetMs = Math.max(8, Math.min(12, durationSeconds)) * 1000;

  const scrollSmoothlyUntil = async (deadlineMs) => {
    let step = 0;
    while (Date.now() < deadlineMs) {
      // Smooth continuous scroll down (8 steps) then back up (8 steps) every ~85ms
      const deltaY = Math.floor(step / 8) % 2 === 0 ? 140 : -140;
      await page.mouse.wheel(0, deltaY).catch(() => {});
      step += 1;
      const waitMs = Math.min(85, Math.max(0, deadlineMs - Date.now()));
      if (waitMs > 0) {
        await page.waitForTimeout(waitMs);
      }
    }
  };

  try {
    // 1) Find jobs (3.5s continuous smooth scrolling down & back up)
    await scrollSmoothlyUntil(startedAt + Math.round(targetMs * 0.35));

    // 2) Shortlisted (3.0s continuous smooth scrolling)
    if (Date.now() - startedAt < targetMs) {
      await clickNavFast(page, "Shortlisted");
      await moveMouseToScrollableMain(page);
      await scrollSmoothlyUntil(startedAt + Math.round(targetMs * 0.65));
    }

    // 3) Applications (3.5s continuous smooth scrolling, then stop screencast cleanly right away)
    if (Date.now() - startedAt < targetMs) {
      await clickNavFast(page, "Applications");
      await moveMouseToScrollableMain(page);
      await scrollSmoothlyUntil(startedAt + targetMs);
    }
  } finally {
    await cdp.send("Page.stopScreencast").catch(() => {});
    await cdp.detach().catch(() => {});
  }

  const endedAt = Date.now();
  const wallDurationMs = endedAt - startedAt;

  // Sort by capture timestamp in case of async delivery jitter
  capturedFrames.sort((a, b) => a.tsMs - b.tsMs);

  const gapsMs = [];
  for (let i = 1; i < capturedFrames.length; i += 1) {
    gapsMs.push(
      Math.max(0, Math.round(capturedFrames[i].tsMs - capturedFrames[i - 1].tsMs)),
    );
  }
  const capturedSpanMs =
    capturedFrames.length >= 2
      ? Math.round(
          capturedFrames[capturedFrames.length - 1].tsMs -
            capturedFrames[0].tsMs,
        )
      : 0;
  const maxGapMs = gapsMs.length ? Math.max(...gapsMs) : 0;
  const stutterFrames = gapsMs.filter((g) => g > 100).length;
  const stutterPct = gapsMs.length
    ? Math.round((stutterFrames / gapsMs.length) * 1000) / 10
    : 0;

  // Preserve real wall-clock timestamps via FFmpeg concat demuxer + `-fps_mode cfr -r 30`
  // so a genuine UI freeze is NEVER compressed out of the video!
  const mp4Path = path.join(clipsDir, "smoothness-10s-30fps.mp4");
  const concatPath = path.join(framesDir, "frames.txt");
  const ffmpegBin = resolveFfmpegPath();
  let encodedMp4 = false;
  let encoderNote = ffmpegBin
    ? `ffmpeg resolved at ${ffmpegBin} but no frames were captured`
    : "ffmpeg not found (checked FFMPEG_PATH, PATH, /opt/homebrew/bin, /usr/local/bin, Windows common paths); kept timestamped JPEG frames";

  if (capturedFrames.length > 0 && ffmpegBin) {
    const concatLines = [];
    for (let i = 0; i < capturedFrames.length; i += 1) {
      const escapedFile = capturedFrames[i].file
        .replaceAll("\\", "/")
        .replaceAll("'", "'\\''");
      const deltaMs =
        i + 1 < capturedFrames.length
          ? Math.max(1, capturedFrames[i + 1].tsMs - capturedFrames[i].tsMs)
          : Math.max(33, wallDurationMs - capturedSpanMs);
      const durationSec = Math.max(0.001, Math.min(deltaMs / 1000, 15));
      concatLines.push(`file '${escapedFile}'`);
      concatLines.push(`duration ${durationSec.toFixed(4)}`);
    }
    // FFmpeg concat demuxer requires repeating the final file entry to honor its duration
    const lastEscaped = capturedFrames[capturedFrames.length - 1].file
      .replaceAll("\\", "/")
      .replaceAll("'", "'\\''");
    concatLines.push(`file '${lastEscaped}'`);
    writeFileSync(concatPath, `${concatLines.join("\n")}\n`, "utf8");

    try {
      execFileSync(
        ffmpegBin,
        buildFfmpegSmoothnessArgs(concatPath, mp4Path),
        {
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
          maxBuffer: 8 * 1024 * 1024,
          timeout: 30_000,
        },
      );
      encodedMp4 = existsSync(mp4Path);
      if (encodedMp4) {
        encoderNote = `encoded timestamp-accurate 30fps CFR clip via ${ffmpegBin}: ${mp4Path}`;
        rmSync(framesDir, { recursive: true, force: true });
      } else {
        encoderNote = `ffmpeg (${ffmpegBin}) exited without producing ${mp4Path}; kept timestamped JPEG frames`;
      }
    } catch (error) {
      const stderrTail =
        error && typeof error === "object" && "stderr" in error && error.stderr
          ? String(error.stderr).trim().split(/\r?\n/).slice(-6).join(" | ")
          : "";
      const baseMsg = error instanceof Error ? error.message : String(error);
      encoderNote = `ffmpeg (${ffmpegBin}) encoding failed (${stderrTail ? `${baseMsg}: ${stderrTail}` : baseMsg}); kept timestamped JPEG frames`;
    }
  }

  const manifestPath = path.join(clipsDir, "smoothness-metrics.json");
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        frames: capturedFrames.length,
        wallDurationMs,
        capturedSpanMs,
        maxGapMs,
        stutterFrames,
        stutterPct,
        ffmpegBin,
        mp4Path: encodedMp4 ? mp4Path : null,
        encoderNote,
      },
      null,
      2,
    ),
  );

  const minExpectedSpanMs = Math.round(targetMs * 0.6);
  let clipStatus = "PASS";
  if (maxGapMs > 1500) {
    clipStatus = "FAIL";
  } else if (capturedFrames.length < 30 || capturedSpanMs < minExpectedSpanMs) {
    clipStatus = "INCONCLUSIVE";
  }

  return [
    makeGateResult("gate_d_smoothness_clip", {
      status: clipStatus,
      required: true,
      metric: {
        frames: capturedFrames.length,
        wallDurationMs,
        capturedSpanMs,
        maxGapMs,
        stutterPct,
        encodedMp4,
        ffmpegBin,
      },
      threshold: `frames >= 30, capturedSpan >= ${minExpectedSpanMs}ms, and max frame gap <= 1500ms`,
      detail: `${capturedFrames.length} frames over ${capturedSpanMs}ms (wall ${wallDurationMs}ms), maxGap=${maxGapMs}ms, stutter(>100ms)=${stutterPct}% (${encoderNote})`,
      evidence: encodedMp4 ? mp4Path : manifestPath,
    }),
  ];
}

// ============================================================================
// Gate E — Real Output & Copy Audit (--live-ai)
// ============================================================================
const LEAKED_PROMPT_PATTERNS = [
  { name: "leaked_applying_recorded", re: /\bapplying recorded\b/i },
  { name: "leaked_extending_recorded", re: /\bextending recorded\b/i },
  { name: "leaked_profile_record", re: /\bprofile record\b/i },
  {
    name: "broken_pronoun_stripped_start",
    re: /\bsystems originally helped\b/i,
  },
];

const COUNCIL_REVIEW_FLAGS = [
  {
    name: "third_person_summary_verb",
    re: /(?:^|\n)\s*(?:Builds|Ships|Uses|Develops|Leads|Designs)\b/,
  },
];

/** Pure offline resume-text QA check (exported for testing & reuse). */
export function auditResumeText(text) {
  const normalized = String(text ?? "");
  const hardFailures = [];
  for (const { name, re } of LEAKED_PROMPT_PATTERNS) {
    const match = re.exec(normalized);
    if (match) {
      hardFailures.push({ rule: name, excerpt: match[0] });
    }
  }
  const councilFlags = [];
  for (const { name, re } of COUNCIL_REVIEW_FLAGS) {
    const match = re.exec(normalized);
    if (match) {
      councilFlags.push({ rule: name, excerpt: match[0].trim() });
    }
  }
  // Flag short verbless summary fragment lines right after a "Summary" heading
  const summarySection = /Summary\s*\n+([^\n]+)/i.exec(normalized);
  if (summarySection) {
    const firstLine = summarySection[1].trim();
    if (
      firstLine.split(/\s+/).length >= 4 &&
      !/\b(?:am|is|are|was|were|build|built|building|ship|shipped|lead|led|design|designed|develop|developed|engineer|engineered|architect|architected|own|owned|create|created|deliver|delivered|scale|scaled|with|specializing|focused)\b/i.test(
        firstLine,
      )
    ) {
      councilFlags.push({
        rule: "possible_verbless_summary_fragment",
        excerpt: firstLine.slice(0, 120),
      });
    }
  }
  return { hardFailures, councilFlags };
}

function collectPdfFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        /^(?:Cache|Code Cache|GPUCache|Dawn\w*Cache|Crashpad|node_modules)$/i.test(
          entry.name,
        )
      ) {
        continue;
      }
      collectPdfFiles(full, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".pdf")) {
      out.push(full);
    }
  }
  return out;
}

async function extractPdfText(pdfPath) {
  const pdfjs = await import(
    requireDesktop.resolve("pdfjs-dist/legacy/build/pdf.mjs")
  );
  const data = new Uint8Array(readFileSync(pdfPath));
  const loadingTask = pdfjs.getDocument({ data, useSystemFonts: true });
  const doc = await loadingTask.promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    pages.push(
      content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    );
  }
  await doc.destroy();
  return pages.join("\n\n");
}

function renderPdfPagesToPngs(pdfPath, pdfsDir, stem, outDir) {
  const pdftoppmBin = resolvePdftoppmPath();
  if (!pdftoppmBin) {
    return {
      pagePngs: [],
      renderNote: "pdftoppm not found; kept extracted text only",
    };
  }
  mkdirSync(pdfsDir, { recursive: true });
  const prefix = path.join(pdfsDir, `${stem}-page`);
  try {
    execFileSync(pdftoppmBin, ["-png", "-r", "150", pdfPath, prefix], {
      stdio: "ignore",
      timeout: 30_000,
    });
    const pngFiles = readdirSync(pdfsDir)
      .filter((f) => f.startsWith(`${stem}-page-`) && f.endsWith(".png"))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return {
      pagePngs: pngFiles.map((fileName, idx) => {
        const absPath = path.join(pdfsDir, fileName);
        return {
          page: idx + 1,
          relativePath: path.relative(outDir, absPath).replaceAll("\\", "/"),
          absolutePath: absPath,
          bytes: statSync(absPath).size,
        };
      }),
      renderNote: `rendered ${pngFiles.length} page PNG(s) via ${pdftoppmBin}`,
    };
  } catch (error) {
    return {
      pagePngs: [],
      renderNote: `pdftoppm failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Extracts text and renders page PNGs for generated PDFs into `<out>/pdfs/`
 * for multimodal AI reviewers and councils. Clearly marks `fresh: true/false`.
 */
export async function collectPdfEvidenceBundle({
  dataDir,
  outDir,
  runStartedAtMs = 0,
  maxPdfs = 8,
}) {
  const allPdfs = collectPdfFiles(dataDir)
    .map((p) => {
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(p).mtimeMs;
      } catch {
        /* ignore */
      }
      return {
        path: p,
        mtimeMs,
        fresh: mtimeMs >= runStartedAtMs,
        isBaseFixture: path.basename(p).toLowerCase() === "riley-okafor-resume.pdf",
      };
    })
    .sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.mtimeMs - a.mtimeMs);

  const selected = allPdfs
    .filter((item) => item.fresh || !item.isBaseFixture)
    .slice(0, maxPdfs);

  const pdfsDir = path.join(outDir, "pdfs");
  const records = [];
  for (let i = 0; i < selected.length; i += 1) {
    const item = selected[i];
    const base = path.basename(item.path, ".pdf").replace(/[^A-Za-z0-9._-]+/g, "_");
    const stem = `${String(i + 1).padStart(2, "0")}-${base}`;
    mkdirSync(pdfsDir, { recursive: true });
    let text = "";
    let extractionError = null;
    try {
      text = await extractPdfText(item.path);
    } catch (error) {
      extractionError = error instanceof Error ? error.message : String(error);
    }
    const textPath = path.join(pdfsDir, `${stem}.txt`);
    writeFileSync(textPath, text, "utf8");
    const audit = auditResumeText(text);
    const rendered = renderPdfPagesToPngs(item.path, pdfsDir, stem, outDir);
    records.push({
      fileName: path.basename(item.path),
      sourcePath: item.path,
      fresh: item.fresh,
      textRelativePath: path.relative(outDir, textPath).replaceAll("\\", "/"),
      textAbsolutePath: textPath,
      extractionError,
      pagePngs: rendered.pagePngs,
      renderNote: rendered.renderNote,
      hardFailures: audit.hardFailures,
      councilFlags: audit.councilFlags,
    });
  }
  return records;
}

export async function runGateE_OutputAudit({
  dataDir,
  outDir,
  runStartedAtMs = 0,
}) {
  // Audit ONLY PDFs created or modified AFTER this dogfood run started
  const allPdfs = collectPdfFiles(dataDir);
  const freshPdfs = allPdfs
    .filter((p) => {
      try {
        return statSync(p).mtimeMs >= runStartedAtMs;
      } catch {
        return false;
      }
    })
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .slice(0, 10);

  const pdfsDir = path.join(outDir, "pdfs");
  const sampleSections = [
    "# Generated Resume Output Audit",
    "",
    `Scanned ${freshPdfs.length} fresh PDF(s) (created/modified after ${new Date(runStartedAtMs).toISOString()}) out of ${allPdfs.length} total PDF(s) under \`${dataDir}\`.`,
    "",
  ];

  const allFailures = [];
  const allFlags = [];
  let extractedCount = 0;
  let renderedPageCount = 0;

  for (let idx = 0; idx < freshPdfs.length; idx += 1) {
    const pdfPath = freshPdfs[idx];
    const base = path.basename(pdfPath, ".pdf").replace(/[^A-Za-z0-9._-]+/g, "_");
    const stem = `fresh-${String(idx + 1).padStart(2, "0")}-${base}`;
    try {
      const text = await extractPdfText(pdfPath);
      extractedCount += 1;
      const audit = auditResumeText(text);
      const rendered = renderPdfPagesToPngs(pdfPath, pdfsDir, stem, outDir);
      renderedPageCount += rendered.pagePngs.length;
      for (const f of audit.hardFailures) {
        allFailures.push({ file: path.basename(pdfPath), ...f });
      }
      for (const fl of audit.councilFlags) {
        allFlags.push({ file: path.basename(pdfPath), ...fl });
      }
      sampleSections.push(
        `## ${path.basename(pdfPath)}`,
        "",
        `- Hard failures: ${audit.hardFailures.length ? audit.hardFailures.map((f) => `${f.rule} ("${f.excerpt}")`).join(", ") : "none"}`,
        `- Council review flags: ${audit.councilFlags.length ? audit.councilFlags.map((f) => `${f.rule} ("${f.excerpt}")`).join(", ") : "none"}`,
        `- Page PNGs: ${rendered.pagePngs.length ? rendered.pagePngs.map((p) => `\`${p.relativePath}\``).join(", ") : rendered.renderNote}`,
        "",
        "```text",
        text.slice(0, 4000),
        "```",
        "",
      );
    } catch (error) {
      sampleSections.push(
        `## ${path.basename(pdfPath)}`,
        "",
        `Extraction error: ${error instanceof Error ? error.message : String(error)}`,
        "",
      );
    }
  }

  const samplesPath = path.join(outDir, "generated-samples.md");
  writeFileSync(samplesPath, sampleSections.join("\n"), "utf8");

  let auditStatus = "PASS";
  if (allFailures.length > 0) {
    auditStatus = "FAIL";
  } else if (freshPdfs.length === 0 || extractedCount === 0) {
    auditStatus = "UNEXERCISED";
  }

  return [
    makeGateResult("gate_e_resume_copy_audit", {
      status: auditStatus,
      required: true,
      metric: {
        totalPdfsFound: allPdfs.length,
        freshPdfsScanned: freshPdfs.length,
        extractedCount,
        renderedPageCount,
        hardFailures: allFailures.length,
        councilFlags: allFlags.length,
      },
      threshold:
        "freshPdfsScanned >= 1, extractedCount >= 1, and 0 leaked internal prompt phrases or broken starts",
      detail:
        allFailures.length > 0
          ? `FAIL: ${allFailures.map((f) => `${f.file}: ${f.rule} ("${f.excerpt}")`).join("; ")}`
          : freshPdfs.length === 0 || extractedCount === 0
            ? `UNEXERCISED: 0 fresh PDFs generated/extracted after run start (${allPdfs.length} pre-existing PDFs ignored)`
            : `Scanned ${extractedCount}/${freshPdfs.length} fresh PDFs (${renderedPageCount} page PNGs); 0 hard failures, ${allFlags.length} council review flag(s)`,
      evidence: samplesPath,
    }),
  ];
}
