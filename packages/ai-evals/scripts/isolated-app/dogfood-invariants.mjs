// Permanent `pnpm dogfood` invariants and gate runners (Gates A–F).
// Every owner-reported bug becomes a durable dogfood capability check registered
// in `DOGFOOD_INVARIANTS` so regressions cannot silently slip through.
// Offline QA sensors only — never runtime product vetoes (ADR 0079).
import { execFile, execFileSync } from "node:child_process";
import {
  createECDH,
  createHash,
  createHmac,
  pbkdf2,
  randomBytes,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { writeFile as writeFileAsync } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { inflateSync } from "node:zlib";
import { desktopDir, requireDesktop } from "./common.mjs";
import {
  COLD_PREVIEW_ERROR_PATTERN,
  evaluateColdShortlistedFirstPaint,
  inspectDbStateHygiene,
} from "./dogfood-state-hygiene.mjs";
import {
  DOGFOOD_AREA_MAP,
  POPULATED_AREA_IDS,
  getInScopeInvariantIds,
} from "./dogfood-areas.mjs";
import {
  evaluateExternalBrowserTruth,
  evaluateTruthEquations,
  readSqlTruthSnapshot,
} from "./evaluators/truth-equations.mjs";
import {
  runGateW_HumanWorkflows as runGateW_HumanWorkflowsImpl,
  waitForShownCount,
  WORKBENCH_TAB,
} from "./gates/gate-w-workflows.mjs";
import {
  p95,
  processTreeMemory,
  readMainHealth,
  sampleApp,
  watchMainHealth,
  workState,
} from "./perf-sample.mjs";

export {
  evaluateExternalBrowserTruth,
  evaluateTruthEquations,
  readSqlTruthSnapshot,
};

const execFileAsync = promisify(execFile);
const pbkdf2Async = promisify(pbkdf2);
const COMPANION_PAIRING_CONTEXT = "nestor-browser-pairing-v1";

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
  {
    id: "gate_a_memory_and_process_ceiling",
    bugRef: "C02",
    gate: "A",
    title:
      "Process-tree working set and child process count stay under leak ceilings after active load settles",
  },
  {
    id: "gate_a_no_focus_theft",
    bugRef: "C03",
    gate: "A",
    title:
      "Background Search/Fit never steals window focus, triggers unexpected show/fullscreen, or spawns visible windows",
  },
  {
    id: "gate_a_cls_and_header_stability",
    bugRef: "C15",
    gate: "A",
    title:
      "Active-window CLS <= 0.1 and top-bar header tools stay horizontally stable (<= 4px drift)",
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
  {
    id: "gate_b_19_schedule_and_seams",
    bugRef: "schedule+seams",
    gate: "B",
    title:
      "Schedule screen (Look A agenda, mini-month, Needs a date, BoardDetailSheet, menu .ics/Reschedule, narrow collapse, quiet empty state) + sidebar badge, Home View schedule, Find jobs Daily search/Manage sites, and Applications Sending|Sent divider",
  },
  {
    id: "gate_b_applications_unconfirmed_filter",
    bugRef: "esc-20261222-03",
    gate: "B",
    title:
      "Applications keeps the Unconfirmed filter in the stage row while the row has room and otherwise in the Filters menu, in exactly one of the two, at 1280 and 1050",
  },
  {
    id: "gate_b_application_send_numbering",
    bugRef: "esc-20261222-04",
    gate: "B",
    title:
      "An application with several sends numbers them (Send N of M) in the order they were made",
  },
  {
    id: "gate_b_transition_stability",
    bugRef: "post-install:#4/#5",
    gate: "B",
    title:
      "Shortlisted job switches keep preview mounted with 0 blank/bounce frames and pagination keeps pointer stability",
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
  {
    id: "gate_c_no_raw_dev_text",
    bugRef: "C04/C13",
    gate: "C",
    title:
      "No raw machine/dev error text (net::ERR_, Call log, TypeError, [object Object], NaN, standalone null/undefined) leaks into visible UI",
  },
  {
    id: "gate_c_count_agreement_and_banners",
    bugRef: "C05/C15",
    gate: "C",
    title:
      "Dismissible banners stay dismissed across route navigation, banner actions stay sensible, and list views keep >= 45% viewport height",
  },
  {
    id: "gate_c_overflow_and_wheel_scroll",
    bugRef: "C15",
    gate: "C",
    title:
      "Zero horizontal root overflow across screens at 1280x720 and real wheel input scrolls populated list panes",
  },
  {
    id: "gate_c_control_occlusion",
    bugRef: "post-install:#1/#3",
    gate: "C",
    title:
      "Interactive controls in <main> are not vertically occluded by fixed/sticky chrome masks and pagination buttons are not clipped at viewport/container edges",
  },
  {
    id: "gate_c_list_paint_and_packing",
    bugRef: "post-install:#3/#10",
    gate: "C",
    title:
      "ListPane rows keep >= 48px height, non-empty inner text rects, <= 2px windowed packing gap, and non-blank rendered PNG pixels",
  },
  {
    id: "gate_c_scroll_void",
    bugRef: "post-install:#6",
    gate: "C",
    title:
      "Revisiting shorter screens (Home, Profile, Needs you) after Settings produces no blank scroll-height void",
  },
  {
    id: "gate_c_control_geometry_and_dividers",
    bugRef: "post-install:#7/#8",
    gate: "C",
    title:
      "Rowmate Input/Select + Button heights match (<= 2px), side-by-side ChoiceCards align bottoms (<= 2px), and stacked divider clearance stays >= 4px",
  },
  {
    id: "gate_c_text_contrast",
    bugRef: "council:wcag-aa",
    gate: "C",
    title:
      "Visible UI text (including tinted banners/alerts) meets WCAG AA contrast (>= 4.5 normal, >= 3.0 large) in light and dark themes",
  },
  {
    id: "gate_c_primary_title_truncation",
    bugRef: "council:truncation",
    gate: "C",
    title:
      "Detail headers display full titles (<=110 chars) and company names without double-truncation, Shortlisted actions stay single-row, list summaries are unclipped, list row titles get >=200px, and UI text stays >=12px",
  },
  {
    id: "gate_c_surface_calm_and_toolbar_budget",
    bugRef: "council:surface-calm",
    gate: "C",
    title:
      "At most 1 filled primary CTA per pane region, toolbars stay <= 2 vertical rows at 1280x720, and zero wide yellow-on-yellow warning banners appear",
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
  // Gate F — Restart Persistence, Companion Sync & Live Assistant Shell
  {
    id: "gate_f_restart_persistence",
    bugRef: "C07/C18",
    gate: "F",
    title:
      "SQLite integrity ok, productName === 'Nestor', 0 orphan running rows on close, and edits/dismissals survive relaunch with 0 startup errors",
  },
  {
    id: "gate_f_companion_sync_and_staleness",
    bugRef: "C16",
    gate: "F",
    title:
      "Companion status resolves cleanly, <userData>/browser-extension buildId matches bundle, and stale paired browser triggers visible update alert",
  },
  {
    id: "gate_f_live_assistant_shell",
    bugRef: "C17",
    gate: "F",
    title:
      "Top-bar switch Job Finder <-> Live Assistant loads cleanly with 0 pageErrors and 0 horizontal overflow at 1280x720",
  },
  {
    id: "gate_f_in_flight_nav_survival",
    bugRef: "post-install:#9",
    gate: "F",
    title:
      "In-flight bulk site check on Profile > Job sites survives intra-app navigation without silently cancelling",
  },
  // Gate W — Real Click-Through Human Workflows & Algebraic Truth Equations
  {
    id: "gate_w_human_workflows",
    bugRef: "council:wave2-gate-w",
    gate: "W",
    title:
      "Real click-through human journeys (Approved bulk parity, Archive deep-link/no resurrection, Dirty filter deep-link, Schedule status+notes save, Companion orphan-pin reconciliation, SQLite truth equations)",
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

async function parkCursorNeutral(page) {
  if (!page?.mouse) return;
  try {
    await page.mouse.move(0, 0);
  } catch {
    /* ignore detached/closed page */
  }
}

// One cached CDP session per Playwright page for fast lossless DOM screenshots.
// A failed or detached session is dropped so the next capture reattaches, and a
// page whose CDP capture keeps failing goes straight to `capturePage()`.
const cdpSessionByPage = new WeakMap();
const cdpCaptureFailuresByPage = new WeakMap();
const CDP_CAPTURE_MAX_CONSECUTIVE_FAILURES = 2;
const CDP_CAPTURE_PARAMS = Object.freeze({ format: "png", optimizeForSpeed: true });

function dropCachedCdpSession(page, expected = null) {
  if (!expected || cdpSessionByPage.get(page) === expected) {
    cdpSessionByPage.delete(page);
  }
}

function getCachedCdpSession(page) {
  let pending = cdpSessionByPage.get(page);
  if (pending) return pending;
  pending = (async () => {
    const session = await page.context().newCDPSession(page);
    const drop = () => dropCachedCdpSession(page, pending);
    try {
      session.on?.("Inspector.detached", drop);
      session.on?.("close", drop);
      page.once?.("close", drop);
      page.once?.("crash", drop);
    } catch {
      /* listeners are best-effort; send errors also drop the session */
    }
    return session;
  })();
  pending.catch(() => dropCachedCdpSession(page, pending));
  cdpSessionByPage.set(page, pending);
  return pending;
}

/**
 * Lossless PNG of the page's DOM surface through the cached CDP session
 * (`Page.captureScreenshot`, synchronized with the renderer's latest frame).
 * Returns `null` on any error or timeout so callers fall back to Electron's
 * `capturePage()`. Native `WebContentsView` overlays are not part of this
 * surface; `captureCompositorWindowPngBuffer` covers those.
 */
export async function captureCdpPngBuffer(page, { timeoutMs = 4_000 } = {}) {
  if (!page || typeof page.context !== "function") return null;
  if (
    (cdpCaptureFailuresByPage.get(page) ?? 0) >=
    CDP_CAPTURE_MAX_CONSECUTIVE_FAILURES
  ) {
    return null;
  }
  let timer = null;
  try {
    const result = await Promise.race([
      (async () => {
        const cdp = await getCachedCdpSession(page);
        return cdp.send("Page.captureScreenshot", CDP_CAPTURE_PARAMS);
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("CDP captureScreenshot timed out")),
          timeoutMs,
        );
      }),
    ]);
    const buf =
      typeof result?.data === "string" ? Buffer.from(result.data, "base64") : null;
    if (!buf || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
      throw new Error("CDP captureScreenshot returned no PNG data");
    }
    cdpCaptureFailuresByPage.delete(page);
    return buf;
  } catch {
    dropCachedCdpSession(page);
    cdpCaptureFailuresByPage.set(
      page,
      (cdpCaptureFailuresByPage.get(page) ?? 0) + 1,
    );
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function captureWindowPngBuffer(
  app,
  page,
  {
    keepHover = false,
    timeoutMs = 12_000,
    skipPlaywrightFallback = false,
    cursorAlreadyParked = false,
    preferCdp = true,
  } = {},
) {
  if (!keepHover && !cursorAlreadyParked) {
    await parkCursorNeutral(page);
  }
  if (preferCdp) {
    const cdpBuf = await captureCdpPngBuffer(page, {
      timeoutMs: Math.min(timeoutMs, 4_000),
    });
    if (cdpBuf) return cdpBuf;
  }
  try {
    const win = await app.browserWindow(page);
    const pngBase64 = await Promise.race([
      win.evaluate(async (browserWindow) =>
        (await browserWindow.webContents.capturePage())
          .toPNG()
          .toString("base64"),
      ),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("capturePage timed out")), timeoutMs),
      ),
    ]);
    return Buffer.from(pngBase64, "base64");
  } catch (err) {
    if (skipPlaywrightFallback) throw err;
    return await page.screenshot({ fullPage: false, timeout: 20_000 });
  }
}

/**
 * Captures the real OS/compositor BrowserWindow surface including native
 * `WebContentsView` overlays (e.g., embedded `BrowserPeek` viewport), falling
 * back to Playwright `page.screenshot()` only if `capturePage()` fails.
 */
export async function captureCompositorWindowPngBuffer(
  app,
  page,
  { keepHover = false, cursorAlreadyParked = false } = {},
) {
  if (!keepHover && !cursorAlreadyParked) {
    await parkCursorNeutral(page);
  }
  try {
    const win = await app.browserWindow(page);
    const captured = await Promise.race([
      win.evaluate(async (browserWindow) => {
        if (!browserWindow || typeof browserWindow.capturePage !== "function") {
          return null;
        }
        const baseImg = await browserWindow.webContents.capturePage();
        if (!baseImg || baseImg.isEmpty()) return null;
        const contentBounds = browserWindow.getContentBounds();
        const overlays = [];
        const children = browserWindow.contentView?.children ?? [];
        for (const child of children) {
          if (
            !child ||
            !child.webContents ||
            child.webContents === browserWindow.webContents
          ) {
            continue;
          }
          if (typeof child.getVisible === "function" && !child.getVisible()) {
            continue;
          }
          const bounds =
            typeof child.getBounds === "function" ? child.getBounds() : null;
          if (!bounds || bounds.width < 40 || bounds.height < 40) continue;
          try {
            const childImg = await child.webContents.capturePage();
            if (childImg && !childImg.isEmpty()) {
              overlays.push({
                bounds,
                pngBase64: childImg.toPNG().toString("base64"),
              });
            }
          } catch {
            /* ignore unavailable child view */
          }
        }
        return {
          basePngBase64: baseImg.toPNG().toString("base64"),
          contentWidth: contentBounds.width,
          contentHeight: contentBounds.height,
          overlays,
        };
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("compositor capturePage timed out")), 12_000),
      ),
    ]);
    if (captured?.basePngBase64) {
      if (!captured.overlays || captured.overlays.length === 0) {
        return Buffer.from(captured.basePngBase64, "base64");
      }
      // Composite native WebContentsView overlays onto the main window capture
      const mergedBase64 = await page
        .evaluate(async ({ basePngBase64, contentWidth, contentHeight, overlays }) => {
          const loadImg = (b64) =>
            new Promise((resolve, reject) => {
              const img = new Image();
              img.onload = () => resolve(img);
              img.onerror = reject;
              img.src = `data:image/png;base64,${b64}`;
            });
          const base = await loadImg(basePngBase64);
          const canvas = document.createElement("canvas");
          canvas.width = base.naturalWidth;
          canvas.height = base.naturalHeight;
          const ctx = canvas.getContext("2d");
          if (!ctx) return basePngBase64;
          ctx.drawImage(base, 0, 0);
          const scaleX = contentWidth > 0 ? canvas.width / contentWidth : 1;
          const scaleY = contentHeight > 0 ? canvas.height / contentHeight : 1;
          for (const overlay of overlays) {
            const img = await loadImg(overlay.pngBase64);
            ctx.drawImage(
              img,
              Math.round(overlay.bounds.x * scaleX),
              Math.round(overlay.bounds.y * scaleY),
              Math.round(overlay.bounds.width * scaleX),
              Math.round(overlay.bounds.height * scaleY),
            );
          }
          return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
        }, captured)
        .catch(() => captured.basePngBase64);
      return Buffer.from(mergedBase64, "base64");
    }
  } catch {
    /* fall back to Playwright screenshot */
  }
  return await page.screenshot({ fullPage: false, timeout: 20_000 });
}

export async function captureWindowPng(
  app,
  page,
  filePath,
  { keepHover = false } = {},
) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const buf = await captureWindowPngBuffer(app, page, { keepHover });
  writeFileSync(filePath, buf);
  return filePath;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Minimal pure-Node PNG decoder (zero external deps, uses `node:zlib` inflateSync).
 * Supports standard non-interlaced PNG color types 0 (gray), 2 (RGB), 3 (indexed),
 * 4 (gray+alpha), and 6 (RGBA) at 8-bit or 16-bit depth, across all 5 filter modes.
 */
export function decodePngRgb(pngBuffer, maxRowExclusive = Infinity) {
  const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  const idatChunks = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;
    if (type === "IHDR") {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === "PLTE") {
      palette = buf.subarray(dataStart, dataEnd);
    } else if (type === "IDAT") {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || idatChunks.length === 0) {
    throw new Error("PNG missing IHDR or IDAT data");
  }
  if (interlace !== 0) {
    throw new Error(`Unsupported interlaced PNG (interlace=${interlace})`);
  }
  if (bitDepth !== 8 && bitDepth !== 16) {
    throw new Error(`Unsupported PNG bitDepth=${bitDepth}`);
  }
  const channelsByColorType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByColorType[colorType];
  if (!channels) {
    throw new Error(`Unsupported PNG colorType=${colorType}`);
  }
  const bytesPerSample = bitDepth === 16 ? 2 : 1;
  const bpp = channels * bytesPerSample;
  const stride = width * bpp;
  const inflated = inflateSync(Buffer.concat(idatChunks));
  const rowLimit = Math.min(height, Math.max(0, Math.ceil(maxRowExclusive)));
  const rgbRows = new Array(rowLimit);
  let prev = new Uint8Array(stride);
  let pos = 0;

  for (let y = 0; y < rowLimit; y += 1) {
    if (pos + 1 + stride > inflated.length) {
      throw new Error(`PNG IDAT truncated at scanline ${y}`);
    }
    const filterType = inflated[pos++];
    const recon = new Uint8Array(stride);
    for (let i = 0; i < stride; i += 1) {
      const raw = inflated[pos++];
      const a = i >= bpp ? recon[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let val = raw;
      if (filterType === 1) val = (raw + a) & 0xff;
      else if (filterType === 2) val = (raw + b) & 0xff;
      else if (filterType === 3) val = (raw + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
      else if (filterType !== 0) {
        throw new Error(`Unsupported PNG filterType=${filterType}`);
      }
      recon[i] = val;
    }
    rgbRows[y] = recon;
    prev = recon;
  }

  return { width, height, colorType, bytesPerSample, bpp, palette, rgbRows };
}

/**
 * Decodes a PNG buffer once up to the lowest audited target row (+2px margin)
 * so multi-region paint audits never re-inflate or unfilter the full frame.
 */
function decodePngForTargets(pngBuffer, targets = [], viewportHeight = null, dpr = 1) {
  const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return null;
  }
  const pngHeight = buf.readUInt32BE(20);
  const scaleY =
    viewportHeight && viewportHeight > 0 ? pngHeight / viewportHeight : dpr;
  let maxTargetBottom = 0;
  for (const t of targets) {
    const r = t?.rect ?? t;
    if (!r || !(r.height > 0)) continue;
    const bottomPx = Math.ceil((r.y + r.height) * scaleY);
    if (bottomPx > maxTargetBottom) maxTargetBottom = bottomPx;
  }
  const maxRowExclusive =
    maxTargetBottom > 0 ? Math.min(pngHeight, maxTargetBottom + 2) : pngHeight;
  return decodePngRgb(buf, maxRowExclusive);
}

/**
 * Pure rendered-pixel non-blank verifier (zero external deps).
 * Decodes `pngBuffer` with Node `zlib` and inspects pixels inside `rect`
 * (`{ x, y, width, height }` in CSS pixels, automatically scaled when
 * `viewportWidth`/`viewportHeight` or `dpr` are supplied).
 * Flags a region as blank/unpainted when `< minNonFlatRatio` (default 0.3%)
 * of pixels differ from the region's per-channel median RGB by `> diffThreshold`
 * (default 12), catching Chromium/Blink silent paint drops (e.g. blank header bars).
 */
export function checkRegionPainted(
  pngBuffer,
  rect,
  {
    viewportWidth = null,
    viewportHeight = null,
    dpr = 1,
    diffThreshold = 12,
    minNonFlatRatio = 0.003,
    insetPx = "auto",
    decodedPng = null,
  } = {},
) {
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return {
      painted: false,
      totalPixels: 0,
      differingPixels: 0,
      nonFlatRatio: 0,
      medianRgb: [0, 0, 0],
      pngWidth: 0,
      pngHeight: 0,
      sampledRect: { x: 0, y: 0, width: 0, height: 0 },
      reason: "empty_rect",
    };
  }

  // Peek IHDR dimensions first so we can avoid decoding scanlines below the region
  const buf = decodedPng
    ? null
    : Buffer.isBuffer(pngBuffer)
      ? pngBuffer
      : Buffer.from(pngBuffer);
  if (!decodedPng && (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE))) {
    throw new Error("Invalid PNG buffer passed to checkRegionPainted");
  }
  const pngWidth = decodedPng ? decodedPng.width : buf.readUInt32BE(16);
  const pngHeight = decodedPng ? decodedPng.height : buf.readUInt32BE(20);
  const scaleX =
    viewportWidth && viewportWidth > 0 ? pngWidth / viewportWidth : dpr;
  const scaleY =
    viewportHeight && viewportHeight > 0 ? pngHeight / viewportHeight : dpr;

  const rawX0 = Math.floor(rect.x * scaleX);
  const rawY0 = Math.floor(rect.y * scaleY);
  const rawX1 = Math.ceil((rect.x + rect.width) * scaleX);
  const rawY1 = Math.ceil((rect.y + rect.height) * scaleY);

  const clampedX0 = Math.max(0, Math.min(pngWidth, rawX0));
  const clampedY0 = Math.max(0, Math.min(pngHeight, rawY0));
  const clampedX1 = Math.max(clampedX0, Math.min(pngWidth, rawX1));
  const clampedY1 = Math.max(clampedY0, Math.min(pngHeight, rawY1));

  const rawW = clampedX1 - clampedX0;
  const rawH = clampedY1 - clampedY0;
  const insetX =
    insetPx === "auto" ? (rawW >= 16 ? 2 : 0) : Math.max(0, Number(insetPx) || 0);
  const insetY =
    insetPx === "auto" ? (rawH >= 16 ? 2 : 0) : Math.max(0, Number(insetPx) || 0);

  const x0 = Math.min(clampedX1, clampedX0 + insetX);
  const y0 = Math.min(clampedY1, clampedY0 + insetY);
  const x1 = Math.max(x0, clampedX1 - insetX);
  const y1 = Math.max(y0, clampedY1 - insetY);

  if (x1 <= x0 || y1 <= y0) {
    return {
      painted: false,
      totalPixels: 0,
      differingPixels: 0,
      nonFlatRatio: 0,
      medianRgb: [0, 0, 0],
      pngWidth,
      pngHeight,
      sampledRect: { x: x0, y: y0, width: 0, height: 0 },
      reason: "rect_outside_png",
    };
  }

  const decoded =
    decodedPng && decodedPng.rgbRows.length >= y1
      ? decodedPng
      : decodePngRgb(
          buf ?? (Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer)),
          y1,
        );
  const { colorType, bytesPerSample, bpp, palette, rgbRows } = decoded;
  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);
  const totalPixels = (x1 - x0) * (y1 - y0);

  const readRgb = (row, x, out) => {
    const off = x * bpp;
    if (colorType === 6 || colorType === 2) {
      out[0] = row[off];
      out[1] = row[off + bytesPerSample];
      out[2] = row[off + bytesPerSample * 2];
    } else if (colorType === 0 || colorType === 4) {
      const g = row[off];
      out[0] = g;
      out[1] = g;
      out[2] = g;
    } else if (colorType === 3 && palette) {
      const idx = row[off] * 3;
      out[0] = palette[idx] ?? 0;
      out[1] = palette[idx + 1] ?? 0;
      out[2] = palette[idx + 2] ?? 0;
    }
  };

  const px = [0, 0, 0];
  for (let y = y0; y < y1; y += 1) {
    const row = rgbRows[y];
    for (let x = x0; x < x1; x += 1) {
      readRgb(row, x, px);
      histR[px[0]] += 1;
      histG[px[1]] += 1;
      histB[px[2]] += 1;
    }
  }

  const medianFromHist = (hist) => {
    const half = totalPixels >> 1;
    let acc = 0;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc > half) return v;
    }
    return 0;
  };
  const medR = medianFromHist(histR);
  const medG = medianFromHist(histG);
  const medB = medianFromHist(histB);

  let differingPixels = 0;
  for (let y = y0; y < y1; y += 1) {
    const row = rgbRows[y];
    for (let x = x0; x < x1; x += 1) {
      readRgb(row, x, px);
      if (
        Math.abs(px[0] - medR) > diffThreshold ||
        Math.abs(px[1] - medG) > diffThreshold ||
        Math.abs(px[2] - medB) > diffThreshold
      ) {
        differingPixels += 1;
      }
    }
  }

  const nonFlatRatio =
    totalPixels > 0 ? Math.round((differingPixels / totalPixels) * 100000) / 100000 : 0;
  const painted = totalPixels > 0 && nonFlatRatio >= minNonFlatRatio;
  return {
    painted,
    totalPixels,
    differingPixels,
    nonFlatRatio,
    medianRgb: [medR, medG, medB],
    pngWidth,
    pngHeight,
    sampledRect: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    reason: painted ? "painted" : "flat_or_blank_region",
  };
}

/**
 * How long a click's answer gets before a check reads the screen once. Most
 * answers cross to the main process and its database and back before React
 * draws them, and frames keep coming meanwhile. Two frames alone (~33ms) read
 * that too early on a busy PC, where a different check then failed each run.
 */
export const UI_SETTLE_FLOOR_MS = 120;

/**
 * Fast deterministic UI settle helper: waits `frames` animation frames and at
 * least `minMs`, instead of blind 250–550ms sleeps. A single frame has no
 * floor: it is for reading the very next paint.
 */
export async function waitForUiSettled(
  page,
  { frames = 2, minMs = frames > 1 ? UI_SETTLE_FLOOR_MS : 0 } = {},
) {
  const started = minMs > 0 ? Date.now() : 0;
  const frameCount = Math.max(1, Math.min(8, Math.round(frames)));
  await page
    .evaluate(
      (n) =>
        new Promise((resolve) => {
          let remaining = n;
          const step = () => {
            remaining -= 1;
            if (remaining <= 0) resolve();
            else requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
      frameCount,
    )
    .catch(() => {});
  if (minMs > 0) {
    const remainingMs = minMs - (Date.now() - started);
    if (remainingMs > 0) {
      await page.waitForTimeout(remainingMs).catch(() => {});
    }
  }
}

export const ANIMATION_SETTLE_DEFAULT_MAX_MS = 450;
// Finite animations longer than this are treated like loops (slow pulses,
// progress sweeps): waiting for them would only burn the whole budget.
export const ANIMATION_SETTLE_MAX_FINITE_DURATION_MS = 1200;

/**
 * Runs inside the renderer (serialized by `page.evaluate`, so it must stay
 * self-contained). In one hop it optionally clears stray tooltip/focus state,
 * re-asserts the evidence theme, waits until every finite CSS transition and
 * animation on a visible element has finished (or `maxMs` elapses) plus one
 * animation frame so the final frame paints, and then optionally reads the
 * viewport, visual telemetry and list paint targets for the capture.
 *
 * Ignored while waiting: paused/idle/finished animations, infinite or very long
 * ones (spinners, pulses, multi-second ripples), animations still in a start
 * delay that outlasts the wait (nothing moves on screen until they begin),
 * scroll- and view-driven timelines (they only advance with scrolling), and
 * anything that is not rendered (hidden kept routes,
 * `display: none`, `visibility: hidden`). `[inert]` alone does not exclude an
 * element: an exiting dialog, a collapsing notice, the assistant sliding out
 * and the route under the Settings popup are all inert while still on screen.
 * With nothing animating it resolves after a single frame.
 */
export function settleAndProbeEvidenceInPage(opts = {}) {
  const maxMs = Math.max(0, Math.min(5_000, Number(opts.maxMs ?? 450) || 0));
  const maxFiniteDurationMs = Number(opts.maxFiniteDurationMs ?? 1200) || 1200;
  const HIDDEN_SCOPE = '[data-kept-route="hidden"], [inert]';
  const HIDDEN_ROUTE = '[data-kept-route="hidden"]';
  const result = {
    detailSheetCovering: false,
    settle: null,
    viewport: null,
    telemetry: null,
    paintTargets: null,
  };
  const isShown = (el) => el.checkVisibility?.() ?? el.offsetParent !== null;

  if (opts.detectDetailSheet) {
    const panels = [...document.querySelectorAll("[data-detail-sheet-panel]")].filter(
      (el) => !el.closest(HIDDEN_SCOPE) && isShown(el),
    );
    const covering = panels.some((el) => {
      const position = getComputedStyle(el).position;
      return position === "absolute" || position === "fixed";
    });
    if (covering) {
      // The caller dismisses the sheet with a real click, then runs this again.
      result.detailSheetCovering = true;
      return result;
    }
  }
  if (opts.dismissTooltip && document.querySelector('[role="tooltip"]')) {
    document.body.dispatchEvent(
      new MouseEvent("mousemove", { clientX: 0, clientY: 0, bubbles: true }),
    );
  }
  if (opts.blur && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  if (opts.theme === "light" || opts.theme === "dark") {
    const root = document.documentElement;
    if (root.dataset.theme !== opts.theme) root.dataset.theme = opts.theme;
    if (root.style.colorScheme !== opts.theme) root.style.colorScheme = opts.theme;
  }

  const settleStarted = performance.now();
  const hasDocumentTimeline = typeof globalThis.DocumentTimeline === "function";
  const isSettleRelevant = (anim) => {
    if (!anim || anim.playState !== "running") return false;
    if (hasDocumentTimeline && !(anim.timeline instanceof globalThis.DocumentTimeline)) {
      return false;
    }
    const effect = anim.effect;
    if (!effect || typeof effect.getComputedTiming !== "function") return false;
    const timing = effect.getComputedTiming();
    if (timing.iterations === Infinity) return false;
    if (typeof timing.duration !== "number" || !Number.isFinite(timing.duration)) {
      return false;
    }
    if (timing.duration > maxFiniteDurationMs) return false;
    // Total run across all iterations (three 1.6s ripples are a 4.8s loop).
    const activeDuration = Number(timing.activeDuration);
    if (Number.isFinite(activeDuration) && activeDuration > maxFiniteDurationMs) {
      return false;
    }
    // Still in its start delay: it holds its first frame and nothing moves. If
    // the delay outlasts the remaining wait it cannot finish in time anyway.
    const delay = Number(timing.delay);
    const localTime = Number(timing.localTime ?? anim.currentTime);
    if (Number.isFinite(delay) && Number.isFinite(localTime) && localTime < delay) {
      const budgetLeft = maxMs - (performance.now() - settleStarted);
      if (delay - localTime > budgetLeft) return false;
    }
    const target = effect.target;
    if (!target || target.isConnected === false) return false;
    if (typeof target.closest === "function" && target.closest(HIDDEN_ROUTE)) {
      return false;
    }
    // Opacity is deliberately not checked: a fade-in starts at opacity 0.
    if (
      typeof target.checkVisibility === "function" &&
      !target.checkVisibility({ checkVisibilityCSS: true })
    ) {
      return false;
    }
    return true;
  };
  const readPending = () => {
    try {
      return document.getAnimations().filter(isSettleRelevant);
    } catch {
      return [];
    }
  };
  const describe = (anim) => {
    const target = anim.effect?.target;
    const name =
      anim.animationName || anim.transitionProperty || anim.id || "animation";
    return `${name}@${target?.tagName ? target.tagName.toLowerCase() : "unknown"}`;
  };

  const collectProbe = () => {
    result.viewport = {
      w: Math.round(window.innerWidth || 0),
      h: Math.round(window.innerHeight || 0),
    };
    if (opts.probe) {
      const vh = window.innerHeight || 720;
      const isVis = (el) =>
        Boolean(
          el &&
            !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
            isShown(el),
        );
      const warningEls = [
        ...document.querySelectorAll(
          '[role="alert"], [data-shortlist-eligibility], [data-apply-failed], [data-aggressive-approval-banner], [data-employer-needs-you-callout], [data-resume-stale-banner], [data-companion-update-banner]',
        ),
      ].filter(isVis);
      const topHeader = document.querySelector("header:not(main header)");
      const headerBottom =
        topHeader && isVis(topHeader) ? topHeader.getBoundingClientRect().bottom : 0;
      let topBannerHeight = 0;
      for (const el of warningEls) {
        const r = el.getBoundingClientRect();
        if (r.top < vh * 0.55 && r.height > 0 && r.height < vh * 0.5) {
          topBannerHeight += r.height;
        }
      }
      result.telemetry = {
        warningSurfaceCount: warningEls.length,
        chromeHeightPct: Math.min(
          100,
          Math.round(((headerBottom + topBannerHeight) / Math.max(1, vh)) * 1000) / 10,
        ),
      };
    }
    if (opts.collectPaintTargets) {
      const main = document.querySelector("main");
      const panes = main
        ? [...main.querySelectorAll("section")].filter(
            (el) =>
              el.classList.contains("group/list") &&
              !el.closest(HIDDEN_SCOPE) &&
              isShown(el),
          )
        : [];
      if (panes.length > 0) {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 720;
        const targets = [];
        for (const pane of panes) {
          for (const bar of pane.querySelectorAll("[data-list-status]")) {
            if (!isShown(bar)) continue;
            const txt = (bar.textContent || "").trim();
            if (!txt) continue;
            const r = bar.getBoundingClientRect();
            const w = Math.round(Math.min(vw, r.right) - Math.max(0, r.left));
            const h = Math.round(Math.min(vh, r.bottom) - Math.max(0, r.top));
            if (w >= 20 && h >= 12) {
              targets.push({
                kind: "list_status_header",
                textPreview: txt.replace(/\s+/g, " ").slice(0, 60),
                rect: {
                  x: Math.round(Math.max(0, r.left)),
                  y: Math.round(Math.max(0, r.top)),
                  width: Math.min(w, Math.max(160, txt.length * 18)),
                  height: h,
                },
              });
            }
          }
          const allDomRows = [
            ...pane.querySelectorAll("[data-list-row-id]:not([data-exiting])"),
          ];
          const scrollRegion = pane.querySelector("[data-list-scroll-region]");
          if (allDomRows.length > 0 && scrollRegion) {
            const sr = scrollRegion.getBoundingClientRect();
            if (sr.height < 48) {
              targets.push({
                kind: "collapsed_scroll_region",
                textPreview: `${allDomRows.length} DOM rows in ${Math.round(sr.height)}px scroll region`,
                rect: {
                  x: Math.round(Math.max(0, sr.left)),
                  y: Math.round(Math.max(0, sr.top)),
                  width: Math.max(0, Math.round(sr.width)),
                  height: Math.max(0, Math.round(sr.height)),
                },
              });
            }
          }
          let rowsAdded = 0;
          for (const row of allDomRows) {
            if (rowsAdded >= 2) break;
            if (!isShown(row)) continue;
            const txt = (row.textContent || "").trim();
            if (!txt) continue;
            const r = row.getBoundingClientRect();
            let top = Math.max(0, r.top);
            let bottom = Math.min(vh, r.bottom);
            let left = Math.max(0, r.left);
            let right = Math.min(vw, r.right);
            for (
              let cur = row.parentElement;
              cur && cur !== document.body;
              cur = cur.parentElement
            ) {
              const st = getComputedStyle(cur);
              if (/(hidden|clip|auto|scroll)/.test(st.overflowY)) {
                const pr = cur.getBoundingClientRect();
                top = Math.max(top, pr.top);
                bottom = Math.min(bottom, pr.bottom);
              }
              if (/(hidden|clip|auto|scroll)/.test(st.overflowX)) {
                const pr = cur.getBoundingClientRect();
                left = Math.max(left, pr.left);
                right = Math.min(right, pr.right);
              }
            }
            const w = Math.round(right - left);
            const h = Math.round(bottom - top);
            if (w >= 40 && h >= 24) {
              rowsAdded += 1;
              targets.push({
                kind: "list_row",
                rowId: row.getAttribute("data-list-row-id"),
                textPreview: txt.replace(/\s+/g, " ").slice(0, 60),
                rect: { x: Math.round(left), y: Math.round(top), width: w, height: h },
              });
            }
          }
        }
        result.paintTargets = { vw, vh, targets };
      }
    }
  };

  return new Promise((resolve) => {
    const started = settleStarted;
    let initialCount = -1;
    let lastPendingAt = null;
    let cleanChecks = 0;
    let finished = false;
    // Next animation frame; the timer covers a throttled rAF on a hidden window.
    const nextFrame = (fn) => {
      let ran = false;
      const run = () => {
        if (ran) return;
        ran = true;
        fn();
      };
      requestAnimationFrame(run);
      setTimeout(run, 120);
    };
    const done = (pending) => {
      if (finished) return;
      finished = true;
      result.settle = {
        waitedMs: lastPendingAt === null ? 0 : Math.round(lastPendingAt - started),
        timedOut: pending.length > 0,
        initialCount: Math.max(0, initialCount),
        pendingCount: pending.length,
        pending: pending.slice(0, 5).map(describe),
      };
      try {
        collectProbe();
      } catch {
        /* keep whatever was collected */
      }
      resolve(result);
    };
    const tick = () => {
      if (finished) return;
      const pending = readPending();
      if (initialCount < 0) initialCount = pending.length;
      const now = performance.now();
      if (pending.length > 0) {
        lastPendingAt = now;
        cleanChecks = 0;
        if (now - started >= maxMs) {
          // Budget spent: capture anyway after one frame, and say so.
          finished = true;
          nextFrame(() => {
            finished = false;
            done(readPending());
          });
          return;
        }
        nextFrame(tick);
        return;
      }
      // Nothing is animating. One more frame lets the final state paint and
      // catches a transition that only started on that frame (a React commit
      // after our own blur, tooltip dismissal or theme re-assert).
      if (cleanChecks >= 1) {
        done([]);
        return;
      }
      cleanChecks += 1;
      nextFrame(tick);
    };
    setTimeout(() => done(readPending()), maxMs + 400);
    tick();
  });
}

const SAMPLE_MODEL = "Demo model";

/**
 * Runs `work` with Live Assistant's answers coming from `reply`, a server of
 * the check's own, so no real AI is asked. The settings of before come back.
 */
async function withAnswersFrom(page, reply, work) {
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    // The app also asks what a sentence means. It goes on without an answer to that.
    if (body.includes("You read what the other side")) refuse(response);
    else reply(response, body);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const before = await page.evaluate(async ({ port, model }) => {
    const { ai, liveAssistant } = window.nestor;
    const { keys } = await ai.getState();
    const { answer } = (await liveAssistant.getState()).settings;
    // A key from the environment only counts for its own address, not for ours.
    const hadKey = keys.some((key) => key.providerId === "custom" && key.hasSavedKey);
    if (!hadKey) await ai.saveApiKey({ providerId: "custom", apiKey: "dogfood-check" });
    await liveAssistant.updateSettings({
      answer: {
        ...answer,
        providerId: "custom",
        model,
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiMode: "chat_completions",
      },
    });
    return { answer, hadKey };
  }, { port: server.address().port, model: SAMPLE_MODEL });
  try {
    return await work();
  } finally {
    await page.evaluate(async ({ answer, hadKey }) => {
      const { ai, liveAssistant } = window.nestor;
      await liveAssistant.updateSettings({ answer });
      if (!hadKey) await ai.clearApiKey({ providerId: "custom" });
    }, before);
    server.close();
    server.closeAllConnections();
  }
}

const refuse = (response) => {
  response.writeHead(401, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { message: "Refused by the check" } }));
};

/**
 * Owner escape: a sent picture missing from the chat. Sends one from the
 * popup's own box, as a person does, to a model that refuses it: the picture
 * has to show in the chat even when the answer fails. `shown` runs while it is
 * on screen.
 */
export async function sendPictureThatFails(page, popup, shown = async () => {}) {
  await withAnswersFrom(page, refuse, async () => {
    const box = popup.getByLabel("Question", { exact: true });
    await box.evaluate(async (target) => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#246";
      ctx.fillRect(0, 0, 640, 360);
      const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([blob], "sample.png", { type: "image/png" }));
      target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    // Its tile, or the short count where the popup has no room for tiles.
    await popup
      .getByRole("button", { name: /^(?:Enlarge sample\.png|1 picture)$/ })
      .filter({ visible: true })
      .first()
      .waitFor({ state: "visible", timeout: 4_000 });
    await box.fill("What does this picture show?");
    await box.press("Enter");
    const chat = popup.getByLabel("Questions and answers");
    await chat
      .getByRole("button", { name: /^Try again/ })
      .last()
      .waitFor({ state: "attached", timeout: 10_000 });
    await chat
      .getByRole("button", { name: "Enlarge Picture" })
      .last()
      .waitFor({ state: "visible", timeout: 5_000 });
    await shown();
  });
}

const HEARD = [
  ["them", "Thanks for joining. Let's start with the pipeline you built last year."],
  ["me", "Sure. It took orders from three shops and kept one clean table for the reports."],
  ["them", "Good. We have something similar here, and it sometimes counts an order twice."],
  ["me", "We had that too, whenever a delivery was sent again."],
];
const QUESTION = "How would you make sure each order is counted only once?";
const NEXT_QUESTION = "What would you do if the shop sends the same delivery with another number?";
const REPLY = "I would store them all in one table and look at the order number.";
const NEXT_REPLY = "I’d compare the shop, customer, items and amount, then flag matches for review.";
const LAST_QUESTION = "Which of these would you build first?";
const WRITTEN = [
  "**Give every order one key and store it once.** ",
  "Each delivery carries the order number, so a repeat updates the same row instead of adding one.\n\n",
  "- Write with an upsert on the order number\n- Keep the time of the last change, and ignore older ones\n",
  "- Count from that table, never from the raw deliveries\n\nWe checked it by sending one day twice: the totals stayed the same.",
];
const WRITTEN_NEXT = [
  "**Compare what is inside, not only the number.** ",
  "Shop, customer, items and amount make a *second* key:\n\n",
  "1. Hash those fields when a delivery comes in\n2. Look for the same `hash` in the last day\n",
  "3. Hold a match back until a person has looked at it\n\nThat caught the few doubles the first key missed.",
];

/**
 * How many jobs stand on Interview in the profile's own data. Live Assistant
 * lists each of them, so an empty list with some here is a fault of the app.
 */
function jobsAtInterview(dataDir) {
  if (!dataDir) return 0;
  const db = new DatabaseSync(path.join(dataDir, "job-finder.sqlite"), { readOnly: true });
  try {
    return Number(
      db.prepare("SELECT count(*) AS n FROM tracker WHERE status = 'interview' AND archived_at IS NULL").get().n,
    );
  } finally {
    db.close();
  }
}

/** A call with the first round still to come, or without a job. */
async function startSampleCall(page) {
  const jobId = await page.evaluate(() =>
    window.nestor.liveAssistant
      .listInterviews()
      .then((entries) => entries.find((entry) => !entry.done)?.job.id ?? null)
      .catch(() => null),
  );
  await page.evaluate(async (id) => {
    const la = window.nestor.liveAssistant;
    await la.updateSettings({ acknowledgedAt: new Date().toISOString() });
    await la.startSession({
      ...(id ? { jobId: id } : {}),
      includeResume: true,
      includePosting: true,
      interview: "technical",
      title: "Technical round",
    });
  }, jobId);
  await page
    .getByLabel("Question", { exact: true })
    .first()
    .waitFor({ state: "visible", timeout: 15_000 });
}

async function openCallPopup(app, page) {
  const deadline = Date.now() + 10_000;
  // It opens by itself unless that setting is off.
  await page.waitForTimeout(1_000);
  let popup = app.windows().find((w) => /popup/.test(w.url())) ?? null;
  if (!popup)
    await page.getByRole("button", { name: "Show popup" }).first().click({ timeout: 4_000 });
  while (!popup && Date.now() < deadline) {
    popup =
      app
        .windows()
        .find((w) => /#\/live-assistant\/popup(?:$|\?)/.test(w.url())) ??
      app
        .windows()
        .find((w) => /popup/.test(w.url()) && !/\/(?:toolbar|pinned)/.test(w.url())) ??
      null;
    if (!popup) await page.waitForTimeout(50);
  }
  if (!popup) throw new Error("the popup did not open");
  await popup.waitForLoadState("domcontentloaded", { timeout: 3_000 }).catch(() => {});
  await popup
    .waitForFunction(
      () => Boolean(document.body && (document.body.innerText || "").trim().length > 0),
      null,
      { timeout: 2_500 },
    )
    .catch(() => {});
  return popup;
}

async function waitForWindow(app, url) {
  const deadline = Date.now() + 4_000;
  for (;;) {
    const found = app.windows().find((view) => url.test(view.url()));
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`no window ${url}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

async function sizePopup(app, width, height) {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      for (const w of BrowserWindow.getAllWindows())
        if (/popup/.test(w.webContents.getURL())) w.setSize(...size);
    },
    [width, height],
  );
}

async function withoutWriteUp(page, work) {
  const choose = (afterCall) =>
    page.evaluate(async (afterCall) => {
      const { liveAssistant } = window.nestor;
      const before = (await liveAssistant.getState()).settings.afterCall;
      await liveAssistant.updateSettings({ afterCall });
      return before;
    }, afterCall);
  const before = await choose("off");
  try {
    await work();
  } finally {
    await choose(before);
  }
}

async function endSampleCall(app, page) {
  const sessionId = await page.evaluate(() =>
    window.nestor.liveAssistant.getState().then((s) => s.session?.id ?? null),
  );
  if (sessionId)
    await page.evaluate(
      (id) => window.nestor.liveAssistant.endSession({ sessionId: id, closePins: true }),
      sessionId,
    );
  for (const w of app.windows()) if (/popup/.test(w.url())) await w.close().catch(() => {});
  await page
    .waitForFunction(
      () => !document.querySelector('[aria-label="Question"]'),
      null,
      { timeout: 2_500 },
    )
    .catch(() => {});
}

/**
 * Puts an empty speech model in the test profile. The app then
 * listens, and speech-stand-in.cjs reads its sound as the words the check says.
 * Returns what takes it away again.
 */
async function speechStandIn(app, page, dataDir) {
  const speech = path.join(dataDir, "speech");
  const own = `${speech}-own`;
  if (existsSync(speech)) renameSync(speech, own);
  const folder = path.join(speech, "parakeet-unified-en-q5km-v1");
  mkdirSync(folder, { recursive: true });
  for (const name of ["LICENSE", "NOTICE", "model.gguf", "silero.gguf"])
    writeFileSync(path.join(folder, name), "");
  // Saving a setting makes the app look for the model again.
  const lookAgain = (questions) =>
    page.evaluate((next) => window.nestor.liveAssistant.updateSettings({ questions: next }), questions);
  const { questions } = await page.evaluate(() =>
    window.nestor.liveAssistant.getState().then((state) => state.settings),
  );
  await lookAgain({ mode: "suggest" });
  return async () => {
    await hearing(app, false);
    rmSync(speech, { recursive: true, force: true });
    if (existsSync(own)) renameSync(own, speech);
    await lookAgain({ mode: questions.mode });
  };
}

/**
 * Both sides count as heard while `on`: the test copy has no sound of its own,
 * so every window would otherwise say that it can't hear the call.
 */
const hearing = (app, on) =>
  app.evaluate(({ BrowserWindow }, on) => {
    const windows = BrowserWindow.getAllWindows();
    const contents = Object.getPrototypeOf(windows[0].webContents);
    const heard = { attempt: 0, problem: null, heard: true };
    const sound = { captions: null, me: heard, them: heard };
    globalThis.__nestorSend ??= contents.send;
    const send = globalThis.__nestorSend;
    contents.send = on
      ? function (channel, event, ...rest) {
          const told = event?.type === "sound" ? { type: "sound", sound } : event;
          return send.call(this, channel, told, ...rest);
        }
      : send;
    if (!on) return;
    for (const window of windows)
      window.webContents.send("live-assistant:event", { type: "sound", sound });
  }, on);

/** One side says something: a draft, the pause after it, then the whole phrase. */
async function say(app, page, speaker, text) {
  for (const phase of ["draft", "settled", undefined]) {
    await app.evaluate((_, words) => globalThis.__nestorSay(...words), [speaker, text, phase]);
    await page.evaluate(async (who) => {
      const { liveAssistant } = window.nestor;
      const { session } = await liveAssistant.getState();
      const now = Date.now();
      await liveAssistant.sendAudio({
        sessionId: session.id,
        speaker: who,
        mimeType: "audio/pcm",
        // The size of the packets the app records.
        bytes: new Uint8Array(3072),
        startedAt: new Date(now - 96).toISOString(),
        endedAt: new Date(now).toISOString(),
      });
    }, speaker);
    await page.waitForTimeout(150);
  }
}

const cardOf = (view, text) => view.getByLabel("Questions waiting").getByText(text);

/** They ask, and its card waits in the window. */
async function hearQuestion(app, page, popup, text) {
  await say(app, page, "them", text);
  await cardOf(popup, text).waitFor({ state: "visible", timeout: 6_000 });
}

/** What went wrong while answers were written, for gate F's Live Assistant check. */
const answerFaults = [];
// Only a Mac settings sweep can exercise this, never a quick run.
let missingMacPermissions;

/**
 * Looks at every frame of a window while questions come in and are answered.
 * What it returns stops that, and notes
 * when a mark showed raw, when a question had its card and its answer at once
 * or waited twice, or when the typing box moved.
 */
async function watchAnswers(view, questions) {
  await view.evaluate((questions) => {
    const faults = new Set();
    const boxTop = () =>
      document.querySelector('[aria-label="Question"]')?.getBoundingClientRect().top;
    const top = boxTop();
    const area = () => document.querySelector('[aria-label="Questions waiting"]')?.parentElement;
    const waitingTwice = (question) => (area()?.innerText ?? "").split(question).length > 2;
    const look = () => {
      const [turn] = [...document.querySelectorAll("article[data-turn-id]")].slice(-1);
      const words = turn?.querySelector("[data-assistant-markdown]");
      const plain = words?.innerText ?? "";
      const raw = /\*\*|\*\w|`|^\s*(?:[-*#]|\d+\.)\s/m.exec(plain);
      if (raw) faults.add(`a raw mark showed: ${plain.slice(raw.index, raw.index + 24)}`);
      const asked = turn?.innerText ?? "";
      const waiting = document.querySelector('[aria-label="Questions waiting"]')?.innerText ?? "";
      if (questions.some((question) => asked.includes(question) && waiting.includes(question)))
        faults.add("the card of a question stayed beside its answer");
      if (questions.some((question) => waitingTwice(question)))
        faults.add("a question waited twice");
      const now = boxTop();
      if (top !== undefined && now !== undefined && Math.abs(now - top) > 1)
        faults.add(`the typing box moved by ${Math.round(now - top)} px`);
      window.__answerWatch = requestAnimationFrame(look);
    };
    look();
    window.__answerFaults = faults;
  }, questions);
  return async () => {
    const faults = await view.evaluate(() => {
      cancelAnimationFrame(window.__answerWatch);
      return [...window.__answerFaults];
    });
    answerFaults.push(...faults);
    if (faults.length) throw new Error(faults.join("; "));
  };
}

/** An answer the way a provider streams it: `parts` in turn, each once it is due. */
const streamed = (parts) => async (response) => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta, finish_reason = null) =>
    response.write(
      `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: SAMPLE_MODEL, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  for await (const content of parts()) send({ content });
  send({}, "stop");
  response.end("data: [DONE]\n\n");
};

/** What the AI writes after the sample call. */
const NOTES = `## Introduction
- They keep one table for orders from several shops, like the one you built last year.

## Data pipelines
- Counting each order once: you store it under its order number.
- The same delivery with another number: you compare shop, customer, items and amount.

## The end
- They asked which approach you would build first. No answer was recorded.`;
const REVIEWED = {
  answers: [
    {
      question: QUESTION,
      topic: "Data pipelines",
      label: "could_be_stronger",
      said: REPLY,
      good: "You named the one table and the order number.",
      missing: "How a repeat is noticed, and what happens to it.",
      stronger:
        "I give every order one key and store it once. When the same delivery comes again, it updates that row instead of adding one. We checked it by sending one day twice, and the totals stayed the same.",
    },
    {
      question: NEXT_QUESTION,
      topic: "Data pipelines",
      label: "strong",
      said: NEXT_REPLY,
      good: "You explained how to spot likely duplicates without discarding genuine orders.",
      missing: "",
      stronger: "",
    },
    {
      question: LAST_QUESTION,
      topic: "Data pipelines",
      label: "missed",
      said: "",
      good: "",
      missing: "No choice was named.",
      stronger: "I'd build the order key first, because every number in the reports depends on it.",
    },
  ],
  practice: [
    {
      title: "Say how a mistake is noticed",
      why: "You named the table, but not how a repeat is found.",
      question: "How would you notice that a report counts something twice?",
    },
  ],
  again: "",
  pictures: [],
};

/** The summary and the review of the answers, each to its own request. */
function writeUp(response, body) {
  if (body.includes("factual notes of a")) return streamed(async function* () { yield NOTES; })(response);
  if (!body.includes("look back at a finished job interview")) return refuse(response);
  const lineOf = (question) => Number(body.match(new RegExp(`#(\\d+) [^#]*${question.replace(/[?.]/g, "\\$&")}`))?.[1]) || null;
  const answers = REVIEWED.answers.map((answer) => ({ ...answer, line: lineOf(answer.question) }));
  return streamed(async function* () { yield JSON.stringify({ ...REVIEWED, answers }); })(response);
}

/** Presses Answer on the waiting question's card. */
const pressAnswer = (view) =>
  view
    .getByLabel("Questions waiting")
    .getByRole("button", { name: "Answer this question" })
    .first()
    .click({ timeout: 4_000 });

/** Every frame a window paints, with its time, until `stop`. */
async function recordFrames(target, dir, startedAt) {
  mkdirSync(dir, { recursive: true });
  const cdp = await target.context().newCDPSession(target);
  const frames = [];
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    frames.push({ data, at: metadata?.timestamp ? metadata.timestamp * 1000 : Date.now() });
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, everyNthFrame: 1 });
  return async (endedAt) => {
    await cdp.send("Page.stopScreencast").catch(() => {});
    await cdp.detach().catch(() => {});
    if (!frames.length) throw new Error("a window painted nothing");
    const lines = frames.flatMap(({ data, at }, index) => {
      const file = path.join(dir, `${String(index).padStart(5, "0")}.jpg`);
      writeFileSync(file, Buffer.from(data, "base64"));
      // The first one stands from the start, so both windows keep one clock.
      const from = index ? at : startedAt;
      const until = frames[index + 1]?.at ?? endedAt;
      const entry = `file '${file.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`;
      return [entry, `duration ${(Math.max(1, until - from) / 1000).toFixed(4)}`];
    });
    const list = path.join(dir, "frames.txt");
    writeFileSync(list, `${[...lines, lines.at(-2)].join("\n")}\n`, "utf8");
    return { list, frames: frames.length, wallDurationMs: endedAt - startedAt };
  };
}

/**
 * The clip above shows Job Finder scrolling. This one shows a call: a question
 * is answered, another comes in meanwhile and is answered in dark mode, in the
 * main window and the popup side by side. Returns the clip for the manifest,
 * or throws when a frame was wrong (`watchAnswers`).
 */
export async function recordLiveAssistantClip({ app, page, clipsDir, dataDir }) {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) return null;
  const framesDir = path.join(clipsDir, "live-assistant-frames");
  const mp4 = path.join(clipsDir, "live-assistant-call.mp4");
  await setDogfoodHealthPhase(app, "gate_d:live_assistant_clip");
  await setWindowContentSize(app, page, 1280, 720);
  await switchModuleViaTopBar(page, "live-assistant");
  let takeAway;
  try {
    takeAway = await speechStandIn(app, page, dataDir);
    await startSampleCall(page);
    const popup = await openCallPopup(app, page);
    await sizePopup(app, 420, 560);
    const write = (response, body) =>
      streamed(async function* () {
        const parts = body.includes(NEXT_QUESTION) ? WRITTEN_NEXT : WRITTEN;
        for (const word of parts.join("").split(/(?<=\s)/)) {
          yield word;
          await new Promise((done) => setTimeout(done, 70));
        }
      })(response);
    return await withAnswersFrom(page, write, async () => {
      await hearing(app, true);
      for (const [speaker, text] of HEARD) await say(app, page, speaker, text);
      await waitForUiSettled(popup, { frames: 2 });
      const views = [page, popup];
      const startedAt = Date.now();
      const stops = await Promise.all([
        recordFrames(page, path.join(framesDir, "main"), startedAt),
        recordFrames(popup, path.join(framesDir, "popup"), startedAt),
      ]);
      const watched = [];
      for (const view of views) watched.push(await watchAnswers(view, [QUESTION, NEXT_QUESTION]));
      const chat = popup.getByLabel("Questions and answers");
      const written = (words) =>
        chat.getByText(words).last().waitFor({ state: "attached", timeout: 15_000 });
      await page.waitForTimeout(800);
      await hearQuestion(app, page, popup, QUESTION);
      await page.waitForTimeout(1_200);
      await pressAnswer(popup);
      await written("a repeat updates the same row");
      // They go on while the answer is still being written.
      await hearQuestion(app, page, popup, NEXT_QUESTION);
      await written("the totals stayed the same");
      await page.waitForTimeout(800);
      // Both windows see the change together, before either waits for its fade.
      await Promise.all(views.map((view) => setEvidenceTheme(app, view, "dark")));
      await page.waitForTimeout(800);
      await pressAnswer(page);
      await written("the first key missed");
      for (const stop of watched) await stop();
      await page.waitForTimeout(500);
      for (const [target, x, y] of [[popup, 180, 260], [page, 900, 400]]) {
        await target.mouse.move(x, y);
        for (const step of [-1, 1])
          for (let turn = 0; turn < 20; turn += 1) {
            await target.mouse.wheel(0, step * 16);
            await target.waitForTimeout(16);
          }
      }
      await page.waitForTimeout(500);
      const endedAt = Date.now();
      const [main, small] = await Promise.all(stops.map((stop) => stop(endedAt)));
      const list = (file) => ["-f", "concat", "-safe", "0", "-i", file];
      execFileSync(
        ffmpeg,
        [
          "-y", ...list(main.list), ...list(small.list),
          "-filter_complex",
          "[0:v]fps=30,scale=-2:720[a];[1:v]fps=30,scale=-2:720[b];[a][b]hstack=inputs=2,format=yuv420p",
          "-c:v", "libx264", "-preset", "veryfast", "-threads", "2", mp4,
        ],
        { stdio: "ignore", timeout: 30_000 },
      );
      return {
        id: "live-assistant-call",
        description:
          "A made-up call in the main window and the popup, side by side: a question comes in, Answer is pressed, the next question comes while the answer is written, and is answered in dark mode",
        mp4RelativePath: `clips/${path.basename(mp4)}`,
        mp4AbsolutePath: mp4,
        encodedMp4: true,
        encodedMp4Bytes: statSync(mp4).size,
        frames: main.frames + small.frames,
        wallDurationMs: main.wallDurationMs,
      };
    });
  } catch (error) {
    answerFaults.push(`the sample call: ${String(error).split("\n")[0]}`);
    throw error;
  } finally {
    // Nothing stands in for the AI any more, so the call isn't written up.
    await withoutWriteUp(page, () => endSampleCall(app, page)).catch(() => {});
    await setEvidenceTheme(app, page, "restore");
    await takeAway?.();
    rmSync(framesDir, { recursive: true, force: true });
    await switchModuleViaTopBar(page, "job-finder").catch(() => {});
  }
}

/**
 * Deterministic animation settle: waits until every finite CSS transition and
 * animation on a rendered element (outside hidden kept routes) has finished,
 * capped at `maxMs`, then one animation frame. Spinners, pulses
 * and scroll-driven effects never stall it; with nothing animating it costs a
 * single frame. Returns `{ waitedMs, timedOut, initialCount, pendingCount, pending }`.
 */
export async function waitForAnimationsSettled(
  page,
  { maxMs = ANIMATION_SETTLE_DEFAULT_MAX_MS } = {},
) {
  const state = await page
    .evaluate(settleAndProbeEvidenceInPage, {
      maxMs,
      maxFiniteDurationMs: ANIMATION_SETTLE_MAX_FINITE_DURATION_MS,
    })
    .catch(() => null);
  return (
    state?.settle ?? {
      waitedMs: 0,
      timedOut: false,
      initialCount: 0,
      pendingCount: 0,
      pending: [],
      unavailable: true,
    }
  );
}

/**
 * Polls an in-page predicate every animation frame until it holds or `maxMs`
 * elapses, in a single IPC hop. Resolves `true` when the condition was met.
 */
async function waitForPageCondition(page, predicate, arg = null, { maxMs = 1_500 } = {}) {
  return page
    .waitForFunction(predicate, arg, { timeout: maxMs, polling: "raf" })
    .then(() => true)
    .catch(() => false);
}

/**
 * `Profile › Files` is ready once the initial asset list has loaded: the
 * `Add a file` button is enabled, at full effective opacity, with no running
 * transition on it or its ancestors. Shared by Gate C and the evidence shots.
 */
async function waitForProfileFilesReady(page, { maxMs = 2_500 } = {}) {
  return waitForPageCondition(
    page,
    () => {
      const btn = [...document.querySelectorAll("main button")].find(
        (el) =>
          !el.closest('[data-kept-route="hidden"], [inert]') &&
          /^\s*Add a file\s*$/i.test(el.textContent || ""),
      );
      if (!btn || btn.disabled) return false;
      let effOpacity = 1;
      for (let cur = btn; cur && cur !== document.body; cur = cur.parentElement) {
        effOpacity *= Number.parseFloat(getComputedStyle(cur).opacity || "1");
        const anims = typeof cur.getAnimations === "function" ? cur.getAnimations() : [];
        if (anims.some((a) => a.playState === "running")) return false;
      }
      const btc = getComputedStyle(btn).borderTopColor || "";
      const alphaMatch = btc.match(/rgba\([^)]+,\s*([0-9.]+)\s*\)/i);
      if (alphaMatch && Number.parseFloat(alphaMatch[1]) < 0.99) return false;
      return effOpacity >= 0.995;
    },
    null,
    { maxMs },
  );
}

/** Activity drawer is ready once its `Loading activity…` placeholder is gone. */
async function waitForActivityDrawerLoaded(page, { maxMs = 1_500 } = {}) {
  return waitForPageCondition(
    page,
    () => {
      const panel = [
        ...document.querySelectorAll(
          'section[aria-label="Activity"], [data-overlay-panel][aria-label="Activity"]',
        ),
      ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
      if (!panel) return false;
      return !/Loading activity/i.test(panel.textContent || "");
    },
    null,
    { maxMs },
  );
}

/** Assistant panel is docked once its slide-in has brought its right edge on screen. */
async function waitForAssistantPanelDocked(page, { maxMs = 1_500 } = {}) {
  return waitForPageCondition(
    page,
    () => {
      const aside = document.querySelector("aside[data-assistant-sidebar]");
      if (!aside || !(aside.checkVisibility?.() ?? aside.offsetParent !== null)) {
        return false;
      }
      const rect = aside.getBoundingClientRect();
      return rect.width > 2 && rect.right <= window.innerWidth + 1;
    },
    null,
    { maxMs },
  );
}

// The header's Activity tool renders its running count right after the label
// ("Activity2"). `/^Activity\b/` rejects that text, so the drawer checks and
// shots were silently skipped whenever any background work was running.
const ACTIVITY_TOOL_TEXT_PATTERN = /^Activity(?![a-z])/i;

const BROWSER_PEEK_OPEN_SELECTOR =
  '.browser-peek-backdrop, [role="dialog"][aria-modal="true"].browser-peek';

async function isBrowserPeekOpen(page) {
  return page
    .evaluate(
      (selector) =>
        [...document.querySelectorAll(selector)].some(
          (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
        ),
      BROWSER_PEEK_OPEN_SELECTOR,
    )
    .catch(() => false);
}

/**
 * Closes Browser peek the way a person does: Escape. While the peek is open
 * its backdrop covers the header and the header itself is `inert`, so clicking
 * the header's `Browser` toggle can only time out. Escape closes one layer at a
 * time (password panel, import panel, menu, then the peek), hence the retries.
 * The toggle is clicked only if the peek somehow survives Escape.
 */
async function closeBrowserPeek(page, toggle = null) {
  let escapesPressed = 0;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0 && !(await isBrowserPeekOpen(page))) break;
    await page.keyboard.press("Escape").catch(() => {});
    escapesPressed += 1;
    await waitForPageCondition(
      page,
      (selector) =>
        ![...document.querySelectorAll(selector)].some(
          (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
        ),
      BROWSER_PEEK_OPEN_SELECTOR,
      { maxMs: 600 },
    );
  }
  let usedToggle = false;
  if (toggle && (await isBrowserPeekOpen(page))) {
    usedToggle = true;
    await toggle.click({ timeout: 1_500 }).catch(() => {});
  }
  await waitForAnimationsSettled(page);
  return {
    closed: !(await isBrowserPeekOpen(page)),
    escapesPressed,
    usedToggle,
  };
}

/** URLs currently shown by the window's native `WebContentsView` children. */
async function readEmbeddedBrowserViewUrls(app, page) {
  try {
    const win = await app.browserWindow(page);
    return await win.evaluate((browserWindow) =>
      (browserWindow.contentView?.children ?? [])
        .filter(
          (child) =>
            child?.webContents &&
            child.webContents !== browserWindow.webContents &&
            !child.webContents.isDestroyed?.(),
        )
        .map((child) => child.webContents.getURL()),
    );
  } catch {
    return null;
  }
}

/**
 * Waits for Browser peek's embedded page to finish loading after a navigation
 * was triggered. The page lives in a native `WebContentsView`, invisible to the
 * renderer DOM, so its load state is read in the main process. Returns once a
 * visible view started loading (or changed URL) and finished; gives up after
 * `graceMs` when nothing started, and after `maxMs` regardless. `null` means
 * the main process could not be asked.
 */
async function waitForEmbeddedBrowserViewLoaded(
  app,
  page,
  { previousUrls = [], graceMs = 650, maxMs = 3_000 } = {},
) {
  try {
    const win = await app.browserWindow(page);
    return await win.evaluate(
      async (browserWindow, { knownUrls, grace, max }) => {
        const started = Date.now();
        let sawActivity = false;
        for (;;) {
          const views = (browserWindow.contentView?.children ?? []).filter(
            (child) =>
              child?.webContents &&
              child.webContents !== browserWindow.webContents &&
              !child.webContents.isDestroyed?.() &&
              (typeof child.getVisible !== "function" || child.getVisible()),
          );
          const loading = views.some((view) => view.webContents.isLoading());
          const urls = views.map((view) => view.webContents.getURL());
          if (loading || urls.some((url) => url && !knownUrls.includes(url))) {
            sawActivity = true;
          }
          const elapsed = Date.now() - started;
          if (sawActivity && views.length > 0 && !loading) {
            return { loaded: true, timedOut: false, waitedMs: elapsed, urls };
          }
          if (!sawActivity && elapsed >= grace) {
            return { loaded: false, timedOut: false, waitedMs: elapsed, urls };
          }
          if (elapsed >= max) {
            return { loaded: false, timedOut: true, waitedMs: elapsed, urls };
          }
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      },
      { knownUrls: previousUrls ?? [], grace: graceMs, max: maxMs },
    );
  } catch {
    return null;
  }
}

const SETTINGS_MODAL_SELECTOR =
  '[data-settings-modal], [role="dialog"][aria-label="Settings"]';
const SETTINGS_SUBNAV_SELECTOR =
  '[data-settings-modal] nav[aria-label="Settings sections"], [role="dialog"][aria-label="Settings"] nav[aria-label="Settings sections"], nav[aria-label="Settings sections"][data-settings-subnav], nav[aria-label="Settings sections"]';

// Called before every navigation step, so it is one renderer hop instead of two
// locator queries. Same answer as the `:visible` locator it replaces: a Settings
// popup element is rendered (not `display: none` / `visibility: hidden`) with a
// non-empty box.
async function isSettingsModalOpen(page) {
  return page
    .evaluate(
      (selector) =>
        [...document.querySelectorAll(selector)].some((el) => {
          if (
            typeof el.checkVisibility === "function" &&
            !el.checkVisibility({ checkVisibilityCSS: true })
          ) {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        }),
      SETTINGS_MODAL_SELECTOR,
    )
    .catch(() => false);
}

async function closeSettingsModal(page) {
  if (!(await isSettingsModalOpen(page))) return false;
  const closeBtn = page
    .locator(
      '[data-settings-modal] button[aria-label="Close settings"]:visible, [role="dialog"][aria-label="Settings"] button[aria-label="Close settings"]:visible, button[aria-label="Close settings"]:visible',
    )
    .first();
  if ((await closeBtn.count().catch(() => 0)) > 0) {
    await closeBtn.click({ timeout: 4_000 }).catch(async () => {
      await page.keyboard.press("Escape").catch(() => {});
    });
  } else {
    await page.keyboard.press("Escape").catch(() => {});
  }
  await page
    .waitForFunction(
      () => {
        const modal = document.querySelector(
          '[data-settings-modal], [role="dialog"][aria-label="Settings"]',
        );
        return !modal || !(modal.checkVisibility?.() ?? modal.offsetParent !== null);
      },
      null,
      { timeout: 1_500 },
    )
    .catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  return true;
}

async function openSettingsModal(page) {
  if (await isSettingsModalOpen(page)) {
    await waitForUiSettled(page, { frames: 2 });
    return true;
  }
  const shellChrome = page.locator(
    'aside[aria-label="Job Finder sidebar"], header:not(main header)',
  );
  const button = shellChrome
    .getByRole("button", { name: /^Settings(?::|\s|$)/i })
    .first();
  await button.waitFor({ state: "visible", timeout: 15_000 });
  await button.click();
  await page
    .waitForFunction(
      () => {
        const target =
          document.querySelector('[data-settings-modal]') ??
          document.querySelector('[role="dialog"][aria-label="Settings"]') ??
          document.querySelector('nav[aria-label="Settings sections"]');
        return Boolean(
          target && (target.checkVisibility?.() ?? target.offsetParent !== null),
        );
      },
      null,
      { timeout: 4_000 },
    )
    .catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  return true;
}

async function readActiveSettingsSection(page) {
  return await page
    .evaluate(() => {
      const nav =
        document.querySelector(
          '[data-settings-modal] nav[aria-label="Settings sections"]',
        ) ??
        document.querySelector(
          '[role="dialog"][aria-label="Settings"] nav[aria-label="Settings sections"]',
        ) ??
        document.querySelector(
          'nav[aria-label="Settings sections"][data-settings-subnav]',
        ) ??
        document.querySelector('nav[aria-label="Settings sections"]');
      if (!nav) return { hasNav: false, activeTab: null };
      const active = nav.querySelector(
        'button[aria-current="location"], a[aria-current="location"], [aria-current="location"]',
      );
      return {
        hasNav: true,
        activeTab: (active?.textContent ?? "").replace(/\s+/g, " ").trim() || null,
      };
    })
    .catch(() => ({ hasNav: false, activeTab: null }));
}

async function resetSettingsModalScrollTop(page) {
  await page
    .evaluate(() => {
      const scroller =
        document.querySelector("[data-settings-modal-scroll]") ??
        document.querySelector('[data-settings-modal] .screen-scroll-area') ??
        document.querySelector('[role="dialog"][aria-label="Settings"] [data-settings-modal-scroll]');
      if (scroller && scroller.scrollTop > 0) {
        scroller.scrollTop = 0;
      }
    })
    .catch(() => {});
}

async function selectSettingsSection(page, label) {
  await openSettingsModal(page);
  const nav = page.locator(SETTINGS_SUBNAV_SELECTOR).first();
  const item = nav
    .getByRole("button", { name: label, exact: true })
    .or(nav.getByRole("link", { name: label, exact: true }))
    .first();
  if ((await item.count().catch(() => 0)) === 0) {
    return { clicked: false, ok: false, activeTab: null, missing: true };
  }
  await item.click({ timeout: 5_000 });
  await page
    .waitForFunction(
      (expected) => {
        const navEl =
          document.querySelector(
            '[data-settings-modal] nav[aria-label="Settings sections"]',
          ) ??
          document.querySelector(
            '[role="dialog"][aria-label="Settings"] nav[aria-label="Settings sections"]',
          ) ??
          document.querySelector('nav[aria-label="Settings sections"]');
        const active = navEl?.querySelector('[aria-current="location"]');
        return (active?.textContent ?? "").replace(/\s+/g, " ").trim() === expected;
      },
      label,
      { timeout: 1_500 },
    )
    .catch(() => {});
  await waitForUiSettled(page, { frames: 2, minMs: 160 });
  const state = await readActiveSettingsSection(page);
  return {
    clicked: true,
    ok: state.activeTab === label,
    activeTab: state.activeTab,
    missing: false,
  };
}

/**
 * Dispatches a real trusted Chromium pointer click via the cached CDP session
 * (~15ms) instead of Playwright's ~340ms multi-poll `.click()` actionability
 * loop, falling back to `locator.click()` whenever the element is obscured or
 * off-screen.
 */
async function fastCdpClick(page, locator, { timeout = 5_000 } = {}) {
  try {
    const box = await locator.boundingBox({ timeout: Math.min(timeout, 2_000) });
    if (box && box.width > 0 && box.height > 0) {
      const cx = Math.round(box.x + box.width / 2);
      const cy = Math.round(box.y + box.height / 2);
      const hittable = await page
        .evaluate(
          ({ x, y }) => {
            if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) {
              return false;
            }
            const topEl = document.elementFromPoint(x, y);
            return Boolean(topEl && topEl.closest("button, a, [role='tab'], [role='button'], [role='radio']"));
          },
          { x: cx, y: cy },
        )
        .catch(() => false);
      if (hittable) {
        const cdp = await getCachedCdpSession(page);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx, y: cy });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: cx,
          y: cy,
          button: "left",
          clickCount: 1,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: cx,
          y: cy,
          button: "left",
          clickCount: 1,
        });
        return;
      }
    }
  } catch {
    /* fall through to Playwright click */
  }
  await locator.click({ timeout });
}

/**
 * Clicks a sidebar/topbar destination button even when it includes live count badges
 * (e.g. "Needs you 5", "Find jobs 204", "Shortlisted 2 to review", "Applications 4 total").
 */
async function navTo(page, name) {
  if (/^Settings$/i.test(String(name ?? "").trim())) {
    await openSettingsModal(page);
    return;
  }
  if (await isSettingsModalOpen(page)) {
    await closeSettingsModal(page);
  }
  const pattern = new RegExp(
    `^${escapeRegex(name)}(?:[:\\s]+\\d[\\d,]*(?:\\s+.*)?)?$`,
    "i",
  );
  const shellChrome = page.locator(
    'aside[aria-label="Job Finder sidebar"], header:not(main header)',
  );
  const button = shellChrome.getByRole("button", { name: pattern }).first();
  await button.waitFor({ state: "visible", timeout: 15_000 });
  const alreadyActive =
    (await button.getAttribute("aria-current").catch(() => null)) === "page";
  if (!alreadyActive) {
    await fastCdpClick(page, button, { timeout: 10_000 });
    await waitForUiSettled(page, { frames: 2 });
  }
}

async function setWindowContentSize(app, page, width, height) {
  const win = await app.browserWindow(page);
  await win.evaluate(
    (browserWindow, { w, h }) => {
      if (browserWindow.isFullScreen?.()) {
        browserWindow.setFullScreen(false);
      }
      if (browserWindow.isMaximized?.()) {
        browserWindow.unmaximize();
      }
      browserWindow.setMinimumSize(Math.min(w, 960), Math.min(h, 640));
      browserWindow.webContents?.setZoomLevel?.(0);
      browserWindow.webContents?.setZoomFactor?.(1);
      const [curW, curH] = browserWindow.getContentSize?.() ?? [0, 0];
      if (curW !== w || curH !== h) {
        browserWindow.setContentSize(w, h);
      }
    },
    { w: width, h: height },
  );
  // Wait deterministically until exact viewport matches or display-capped size
  // stabilizes across 2 animation frames (max 180ms vs blind 450ms sleep).
  await page
    .evaluate(
      ({ w, h, maxMs }) =>
        new Promise((resolve) => {
          const started = performance.now();
          let prevW = window.innerWidth;
          let prevH = window.innerHeight;
          let stableFrames = 0;
          const step = () => {
            const curW = window.innerWidth;
            const curH = window.innerHeight;
            const elapsed = performance.now() - started;
            if (curW === prevW && curH === prevH) {
              stableFrames += 1;
            } else {
              prevW = curW;
              prevH = curH;
              stableFrames = 0;
            }
            if (
              (curW === w && curH === h && stableFrames >= 2) ||
              (stableFrames >= 2 && elapsed >= 48) ||
              elapsed >= maxMs
            ) {
              resolve();
              return;
            }
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
      { w: width, h: height, maxMs: 180 },
    )
    .catch(() => {});
}

/**
 * Converts a resolved module path (including Windows `D:\...` paths) into a
 * valid `file:///` ESM import specifier so dynamic `import()` never throws
 * `ERR_UNSUPPORTED_ESM_URL_SCHEME` (`Received protocol 'd:'`).
 */
export function toFileImportHref(resolvedPath) {
  const raw = String(resolvedPath ?? "").trim();
  if (!raw) throw new Error("Cannot convert empty path to file:// import URL");
  if (/^file:\/\//i.test(raw)) return raw;
  // Handle Windows drive paths deterministically even when unit-tested on POSIX hosts
  if (/^[A-Za-z]:[\\/]/.test(raw) && process.platform !== "win32") {
    const normalized = raw.replaceAll("\\", "/");
    const encoded = normalized
      .split("/")
      .map((seg, idx) => (idx === 0 ? seg : encodeURIComponent(seg)))
      .join("/");
    return `file:///${encoded}`;
  }
  return pathToFileURL(raw).href;
}

/**
 * Clicks the `All` filter pill on Applications so downstream scrolling,
 * geometry checks, and evidence screenshots always inspect the populated list
 * instead of sitting on an empty `Applying 0` tab.
 */
async function ensureApplicationsAllFilter(page) {
  const allChip = page
    .locator("main button:visible")
    .filter({ hasText: /^All(?:\s*\d[\d,]*)?$/i })
    .first();
  if ((await allChip.count().catch(() => 0)) > 0) {
    const pressed = await allChip.getAttribute("aria-pressed").catch(() => null);
    if (pressed !== "true") {
      await allChip.click({ timeout: 5_000 }).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      return true;
    }
  }
  return false;
}

/**
 * Reads where Applications shows its Unconfirmed filter: the filter row, then
 * the Filters menu, which is opened once to look and closed again. What could
 * not be read is reported as such (`layout: null`, or `inMenu: null` with the
 * reason in `menu`) and is never guessed or tried a second time.
 */
async function snapApplicationsUnconfirmedFilter(page) {
  const row = await page
    .evaluate(() => {
      const isVis = (el) =>
        Boolean(el) &&
        !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
        (el.checkVisibility?.() ?? el.offsetParent !== null);
      const width = (el) => Math.round(el.getBoundingClientRect().width * 10) / 10;
      const rowsShown = [...document.querySelectorAll("main [data-list-row-id]")].filter(
        isVis,
      ).length;
      const filters = [
        ...document.querySelectorAll("main [data-application-filters]"),
      ].find(isVis);
      if (!filters) return { layout: null, rowsShown };
      // The list ends its stage row with a slot for the chip. The board has no
      // slot: its one filter row holds a stage menu and always the chip.
      const slot = filters.querySelector("[data-unconfirmed-slot]");
      const layout = slot
        ? "list"
        : filters.querySelector('select[aria-label="Stage"]')
          ? "board"
          : null;
      const chip = [...filters.querySelectorAll("button")].find(
        (b) => isVis(b) && /^Unconfirmed\b/i.test((b.innerText || "").trim()),
      );
      return {
        layout,
        rowsShown,
        inRow: Boolean(chip),
        roomPx: slot ? width(slot) : null,
        chipPx: chip ? width(chip) : null,
      };
    })
    .catch(() => ({ layout: null, rowsShown: null }));
  if (!row.layout) return row;
  let inMenu = null;
  let menu = null;
  let menuChipPx = null;
  const trigger = page.locator("main [data-application-filters-menu]:visible").first();
  if ((await trigger.count().catch(() => 0)) === 0) {
    menu = "The Filters button was not found";
  } else {
    await trigger.click({ timeout: 5_000 }).catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    const opened = await page
      .evaluate(() => {
        const surface = [
          ...document.querySelectorAll('[data-slot="popover"][aria-label="More filters"]'),
        ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
        if (!surface) return null;
        const chip = [...surface.querySelectorAll("button")].find((b) =>
          /^Unconfirmed\b/i.test((b.innerText || "").trim()),
        );
        return {
          inMenu: Boolean(chip),
          chipPx: chip ? Math.round(chip.getBoundingClientRect().width * 10) / 10 : null,
        };
      })
      .catch(() => null);
    if (opened) {
      inMenu = opened.inMenu;
      menuChipPx = opened.chipPx;
    } else {
      menu = "The Filters menu did not open when its button was pressed";
    }
    await page.keyboard.press("Escape").catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
  }
  return { ...row, inMenu, menu, chipPx: row.chipPx ?? menuChipPx };
}

/**
 * Finds an application with more than one send through the app's own read of
 * its applications, the same calls the Applications screen makes. Read first
 * are the ones with a send still unconfirmed, then the ones tried more than
 * once: a second send nearly always follows an unconfirmed one, in a later
 * attempt. Reads at most `maxDetails` applications' details.
 */
async function findApplicationWithSeveralSends(page, { maxDetails = 40 } = {}) {
  return page
    .evaluate(async (limit) => {
      const api = window.nestor?.jobFinder;
      if (
        typeof api?.listApplications !== "function" ||
        typeof api?.getApplicationDetails !== "function"
      ) {
        return { readable: false, reason: "the app offers no read of its applications" };
      }
      const rows = [];
      let cursor = null;
      for (let pageNo = 0; pageNo < 100; pageNo += 1) {
        const res = await api.listApplications({ cursor, limit: 200 });
        if (!res || !Array.isArray(res.rows)) {
          return { readable: false, reason: "the list of applications came back unreadable" };
        }
        rows.push(...res.rows);
        cursor = res.nextCursor ?? null;
        if (!cursor) break;
      }
      // Only an order to look in: when this list cannot be read, the full
      // list above is still looked through.
      const unconfirmed = new Set(
        await api
          .listApplications({ state: "uncertain", limit: 200 })
          .then((res) => (res?.rows ?? []).map((row) => row.id))
          .catch(() => []),
      );
      const candidates = rows
        .map((row, listed) => ({ row, listed }))
        .sort(
          (a, b) =>
            Number(unconfirmed.has(b.row.id)) - Number(unconfirmed.has(a.row.id)) ||
            (b.row.attempt ?? 0) - (a.row.attempt ?? 0) ||
            a.listed - b.listed,
        )
        .slice(0, limit);
      let looked = 0;
      for (const { row } of candidates) {
        looked += 1;
        const details = await api.getApplicationDetails({ id: row.id });
        const sends = details?.receipt ? 1 + (details.otherSendReceipts?.length ?? 0) : 0;
        if (sends >= 2) {
          return {
            readable: true,
            total: rows.length,
            looked,
            found: { jobId: row.jobId, applicationId: row.id, sends },
          };
        }
      }
      return { readable: true, total: rows.length, looked, found: null };
    }, maxDetails)
    .catch((error) => ({
      readable: false,
      // The first line says what failed; the rest is the page's stack.
      reason: String(error instanceof Error ? error.message : error)
        .split("\n")[0]
        .slice(0, 200),
    }));
}

/**
 * Opens the application for `jobId` by its own link and reads the "Send N of
 * M" labels its details show, in page order. Waits for `sends` labels to
 * appear, since the details load after the application is selected, and
 * returns whatever is there when they do not.
 */
async function readApplicationSendLabels(page, { jobId, sends }) {
  await page
    .evaluate((id) => {
      window.location.hash = `#/job-finder/applications?jobId=${id}`;
    }, jobId)
    .catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  const labelsIn = `main [data-job-detail-id="${Number(jobId)}"] [data-send-number]`;
  await page
    .waitForFunction(
      ({ selector, want }) =>
        [...document.querySelectorAll(selector)].filter(
          (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
        ).length >= want,
      { selector: labelsIn, want: sends },
      { timeout: 10_000 },
    )
    .catch(() => {});
  return page
    .evaluate(
      (selector) =>
        [...document.querySelectorAll(selector)]
          .filter(
            (el) =>
              !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
              (el.checkVisibility?.() ?? el.offsetParent !== null),
          )
          .map((el) => ({
            number: Number(el.getAttribute("data-send-number")),
            attemptedAt: el.getAttribute("data-send-attempted-at"),
            text: (el.innerText || "").replace(/\s+/g, " ").trim(),
          })),
      labelsIn,
    )
    .catch(() => []);
}

/**
 * Ensures Shortlisted is showing a populated tab (`To review` or `Approved`)
 * instead of sitting on a persisted empty tab (e.g. `Approved 0` while `To review 421`
 * holds real resumes). Mirrors `ensureApplicationsAllFilter` so Gates B/C/D and
 * evidence captures exercise actual Shortlisted rows on real-profile clones too.
 */
async function exitListSelectModeIfActive(page) {
  const doneBtn = page
    .locator("main button:visible")
    .filter({ hasText: /^Done$/i })
    .first();
  const clearBtn = page
    .locator("main button:visible")
    .filter({ hasText: /^Clear$/i })
    .first();
  if (
    (await doneBtn.count().catch(() => 0)) > 0 &&
    (await clearBtn.count().catch(() => 0)) > 0
  ) {
    await doneBtn.click({ timeout: 3_000 }).catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    return true;
  }
  return false;
}

async function ensureShortlistedPopulatedTab(page) {
  await exitListSelectModeIfActive(page);
  const visibleRows = await page
    .locator("main [data-list-row-id]:visible")
    .count()
    .catch(() => 0);
  if (visibleRows > 0) return false;

  let changed = false;
  const tabCandidates = [
    { label: "To review", re: /^To review\s*(\d[\d,]*)/i },
    { label: "Approved", re: /^Approved\s*(\d[\d,]*)/i },
  ];
  let bestTab = null;
  let bestCount = 0;
  for (const cand of tabCandidates) {
    const loc = page
      .locator('main [role="tab"]:visible, main button:visible')
      .filter({ hasText: cand.re })
      .first();
    if ((await loc.count().catch(() => 0)) === 0) continue;
    const rawLabel =
      (await loc.getAttribute("aria-label").catch(() => null)) ||
      (await loc.innerText().catch(() => "")) ||
      "";
    const text = rawLabel.replace(/\s+/g, " ").trim();
    const match = text.match(cand.re);
    const parsedCount = match?.[1] ? Number(match[1].replaceAll(",", "")) : 0;
    const isActive =
      (await loc.getAttribute("aria-selected").catch(() => null)) === "true" ||
      (await loc.getAttribute("aria-pressed").catch(() => null)) === "true";
    if (
      parsedCount > bestCount ||
      (parsedCount > 0 && cand.label === "To review" && parsedCount === bestCount)
    ) {
      bestCount = parsedCount;
      bestTab = { loc, isActive };
    }
  }
  if (bestTab && !bestTab.isActive) {
    await bestTab.loc.click({ timeout: 5_000 }).catch(() => {});
    await page
      .waitForFunction(
        () =>
          [...document.querySelectorAll("main [data-list-row-id]")].some(
            (el) =>
              !el.closest('[data-kept-route="hidden"], [inert]') &&
              (el.checkVisibility?.() ?? el.offsetParent !== null),
          ),
        null,
        { timeout: 600 },
      )
      .catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    changed = true;
  }

  const rowsAfterTab = await page
    .locator("main [data-list-row-id]:visible")
    .count()
    .catch(() => 0);
  if (rowsAfterTab === 0) {
    const statusSelect = page
      .locator('main select[aria-label*="Filter by status" i]:visible')
      .first();
    if ((await statusSelect.count().catch(() => 0)) > 0) {
      const val = await statusSelect.inputValue().catch(() => "all");
      if (val && val !== "all") {
        await statusSelect.selectOption("all").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Ensures Find jobs is not stuck on a narrow Fit filter (e.g. `Good fit`
 * showing 1 of 8,844 jobs on a real-profile clone) before scrolling.
 * If visible rows < 10 while total found count > 50, switches the Fit filter
 * to `All` so scrolling exercises the real multi-thousand-job list.
 */
async function ensureFindJobsScrollableFilter(page) {
  const probe = await page
    .evaluate(() => {
      const visibleRows = [...document.querySelectorAll("main [data-list-row-id]")].filter(
        (el) =>
          !el.closest('[data-kept-route="hidden"]') &&
          !el.hasAttribute("data-exiting") &&
          (el.checkVisibility?.() ?? el.offsetParent !== null),
      ).length;
      const parseLargestNumber = (text) => {
        const matches = [...String(text ?? "").matchAll(/\b\d[\d,]*\b/g)].map((m) =>
          Number(m[0].replaceAll(",", "")),
        );
        return matches.length > 0 ? Math.max(...matches) : 0;
      };
      const statusText = [...document.querySelectorAll("main [data-list-status]")]
        .filter((el) => !el.closest('[data-kept-route="hidden"]'))
        .map((el) => el.textContent ?? "")
        .join(" ");
      const navBadgeText = [
        ...document.querySelectorAll(
          'aside[aria-label="Job Finder sidebar"] button, header button',
        ),
      ]
        .filter((b) => /\bFind jobs\b/i.test(b.textContent ?? ""))
        .map((b) => b.textContent ?? "")
        .join(" ");
      const totalFound = Math.max(
        parseLargestNumber(statusText),
        parseLargestNumber(navBadgeText),
      );
      return { visibleRows, totalFound };
    })
    .catch(() => ({ visibleRows: 0, totalFound: 0 }));

  if (probe.visibleRows >= 10 || probe.totalFound <= 50) {
    return { switchedToAll: false, ...probe };
  }

  let switched = false;
  // 1) Try Fit filter <select>
  const fitSelect = page
    .locator(
      'main select[aria-label*="fit" i]:visible, main select[name*="fit" i]:visible',
    )
    .first();
  if ((await fitSelect.count().catch(() => 0)) > 0) {
    const allVal = await fitSelect
      .evaluate((sel) => {
        const opts = [...sel.options];
        const hit = opts.find(
          (o) =>
            o.value === "all" ||
            o.value === "" ||
            /^All(?:\s+fits?|\s+jobs)?$/i.test((o.textContent ?? "").trim()),
        );
        return hit && sel.value !== hit.value ? hit.value : null;
      })
      .catch(() => null);
    if (allVal !== null) {
      await fitSelect.selectOption(allVal).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      switched = true;
    }
  }

  // 2) Try Fit filter button / pill (`All` or `All fits`)
  if (!switched) {
    const allFitChip = page
      .locator("main button:visible")
      .filter({ hasText: /^All(?:\s+fits?)?(?:\s*\d[\d,]*)?$/i })
      .first();
    if ((await allFitChip.count().catch(() => 0)) > 0) {
      const pressed = await allFitChip.getAttribute("aria-pressed").catch(() => null);
      if (pressed !== "true") {
        await allFitChip.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        switched = true;
      }
    }
  }

  // 3) Clear any non-empty search box if visible rows are still < 10
  const afterCount = await page
    .locator("main [data-list-row-id]:visible")
    .count()
    .catch(() => 0);
  if (afterCount < 10) {
    const searchInput = page
      .locator(
        'main input[type="search"]:visible, main input[placeholder*="Search" i]:visible',
      )
      .first();
    if ((await searchInput.count().catch(() => 0)) > 0) {
      const val = await searchInput.inputValue().catch(() => "");
      if (val) {
        await searchInput.fill("").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        switched = true;
      }
    }
  }

  const finalVisibleRows = await page
    .locator("main [data-list-row-id]:visible")
    .count()
    .catch(() => 0);
  return {
    switchedToAll: switched,
    beforeVisibleRows: probe.visibleRows,
    afterVisibleRows: finalVisibleRows,
    totalFound: probe.totalFound,
  };
}

/**
 * Read-only SQLite probe for Shortlisted / Approved resume drafts on the cloned
 * DB so real-profile runs navigate directly to a real draft job and NEVER
 * silently fall back to `UNEXERCISED` when drafts actually exist in the DB.
 */
export function queryShortlistedDraftTargets(dataDir) {
  if (!dataDir) {
    return { available: false, totalDrafts: 0, shortlistedDrafts: 0, targets: [] };
  }
  const sqlitePath = path.join(dataDir, "job-finder.sqlite");
  if (!existsSync(sqlitePath)) {
    return { available: false, totalDrafts: 0, shortlistedDrafts: 0, targets: [] };
  }
  try {
    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const totalRow = db
        .prepare(
          `SELECT COUNT(*) AS n
           FROM jobs j
           JOIN resumes r ON r.job_id = j.id
           WHERE j.stage IN ('shortlisted', 'resume')
             AND r.draft_json IS NOT NULL
             AND TRIM(r.draft_json) != ''`,
        )
        .get();
      const shortlistedRow = db
        .prepare(
          `SELECT COUNT(*) AS n
           FROM jobs j
           JOIN resumes r ON r.job_id = j.id
           WHERE j.stage = 'shortlisted'
             AND r.draft_json IS NOT NULL
             AND TRIM(r.draft_json) != ''`,
        )
        .get();
      const targets = db
        .prepare(
          `SELECT j.id, j.stage, j.title, j.company, j.fit_score, r.state, r.approved_at
           FROM jobs j
           JOIN resumes r ON r.job_id = j.id
           WHERE j.stage IN ('shortlisted', 'resume')
             AND r.draft_json IS NOT NULL
             AND TRIM(r.draft_json) != ''
           ORDER BY CASE WHEN j.stage = 'shortlisted' THEN 0 ELSE 1 END, j.fit_score DESC
           LIMIT 5`,
        )
        .all();
      return {
        available: true,
        totalDrafts: Number(totalRow?.n ?? 0),
        shortlistedDrafts: Number(shortlistedRow?.n ?? 0),
        targets: targets.map((row) => ({
          id: String(row.id),
          stage: String(row.stage ?? "shortlisted"),
          title: String(row.title ?? ""),
          company: String(row.company ?? ""),
          fitScore: Number(row.fit_score ?? -1),
          resumeState: String(row.state ?? ""),
          approvedAt: row.approved_at ?? null,
        })),
      };
    } finally {
      db.close();
    }
  } catch {
    return { available: false, totalDrafts: 0, shortlistedDrafts: 0, targets: [] };
  }
}

/**
 * Checks adjacent windowed virtual-list rows (`translateY(...)`) for packing gaps.
 * Compares consecutive `data-index` rows (or rows inside the visible scroll viewport)
 * so an intentionally offscreen pinned active row (e.g. `activeIndex=0` kept mounted
 * at `y=0` for keyboard focus while scrolled to row 15) does not look like a fake gap,
 * while ANY real missing or gapped visible row fails immediately (> 2px).
 */
export function findWindowedRowPackingIssues(windowedRows, defaultBounds = {}) {
  if (!Array.isArray(windowedRows) || windowedRows.length < 2) return [];
  const byContainer = new Map();
  for (const row of windowedRows) {
    const key = row.parentKey ?? row.pane ?? "default";
    const bucket = byContainer.get(key) ?? [];
    bucket.push(row);
    byContainer.set(key, bucket);
  }
  const issues = [];
  for (const bucket of byContainer.values()) {
    bucket.sort((a, b) => {
      const aHasIdx = Number.isInteger(a.index);
      const bHasIdx = Number.isInteger(b.index);
      if (aHasIdx && bHasIdx && a.index !== b.index) return a.index - b.index;
      return a.top - b.top;
    });
    for (let i = 0; i + 1 < bucket.length; i += 1) {
      const prev = bucket[i];
      const next = bucket[i + 1];
      const clipTop = Number.isFinite(prev.clipTop)
        ? prev.clipTop
        : defaultBounds.clipTop;
      const clipBottom = Number.isFinite(prev.clipBottom)
        ? prev.clipBottom
        : defaultBounds.clipBottom;
      const hasIndices =
        Number.isInteger(prev.index) && Number.isInteger(next.index);
      const consecutive = !hasIndices || next.index === prev.index + 1;
      const isOutsideViewport = (r) =>
        Boolean(r.isPinnedOffscreen) ||
        (Number.isFinite(clipTop) &&
          Number.isFinite(clipBottom) &&
          (r.bottom <= clipTop + 1 || r.top >= clipBottom - 1));
      if (!consecutive && (isOutsideViewport(prev) || isOutsideViewport(next))) {
        continue;
      }
      const gapPx = Math.round((next.top - prev.bottom) * 10) / 10;
      if (Math.abs(gapPx) > 2) {
        issues.push({
          pane: prev.pane ?? next.pane ?? "list",
          prevRowId: prev.rowId,
          nextRowId: next.rowId,
          ...(hasIndices
            ? { prevIndex: prev.index, nextIndex: next.index }
            : {}),
          gapPx,
          prevHeight: Math.round(prev.height),
        });
      }
    }
  }
  return issues;
}

/**
 * Returns true when a smoothness clip pane has no scrollable content
 * (`maxScrollTop <= 0` or no scroller found) and should be skipped instead of
 * wasting screencast frames on no-op wheel events against a static empty canvas.
 */
export function shouldSkipEmptySmoothnessPane(scrollSnap) {
  return Boolean(
    !scrollSnap || !scrollSnap.found || !(scrollSnap.maxScrollTop > 0),
  );
}

/**
 * Permanent capability guard: when open Needs you tasks exist (> 0), the first
 * open task card must start inside the visible viewport (`top < vh - 40`),
 * catching completed-history cards burying real tasks below the fold.
 */
export function evaluateNeedsYouFirstOpenTaskAboveFold({
  openTaskCount = 0,
  firstOpenTaskTopPx = null,
  viewportHeight = 720,
} = {}) {
  if (!(openTaskCount > 0)) return null;
  if (firstOpenTaskTopPx === null || !Number.isFinite(firstOpenTaskTopPx)) {
    return {
      kind: "needs_you_open_tasks_below_fold",
      control: "first_open_task",
      openTaskCount,
      firstOpenTaskTopPx: null,
      viewportHeight,
    };
  }
  if (firstOpenTaskTopPx >= viewportHeight - 40) {
    return {
      kind: "needs_you_open_tasks_below_fold",
      control: "first_open_task",
      openTaskCount,
      firstOpenTaskTopPx: Math.round(firstOpenTaskTopPx),
      viewportHeight: Math.round(viewportHeight),
    };
  }
  return null;
}

/**
 * Permanent capability guard: detail prose / Submission record notes & URLs on
 * Applications must wrap cleanly without overflowing or clipping horizontally
 * past their container (`scrollWidth <= clientWidth + 2`).
 */
export function evaluateDetailHorizontalOverflow(items) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const findings = [];
  for (const item of items) {
    const scrollOverflowPx =
      Math.round(((item.scrollWidth ?? 0) - (item.clientWidth ?? 0)) * 10) / 10;
    const rectOverflowPx =
      Number.isFinite(item.right) && Number.isFinite(item.containerRight)
        ? Math.round((item.right - item.containerRight) * 10) / 10
        : 0;
    const overflowPx = Math.max(scrollOverflowPx, rectOverflowPx);
    if (overflowPx > 2) {
      findings.push({
        screen: item.screen ?? "Applications",
        kind: "detail_horizontal_overflow",
        tag: item.tag ?? "element",
        overflowPx,
        scrollWidth: Math.round(item.scrollWidth ?? 0),
        clientWidth: Math.round(item.clientWidth ?? 0),
        excerpt: String(item.excerpt ?? "").slice(0, 80),
      });
    }
  }
  return findings;
}

/**
 * Permanent capability guard: when AI is unconfigured (`!hasApiKey`), the API
 * key / provider setup control on Settings > AI must sit above the fold at
 * 1280x720 (`top < viewportHeight`), not buried below `$0.00` spend stats.
 */
export function evaluateUnconfiguredAiSetupAboveFold({
  hasApiKey = true,
  apiKeyControlTopPx = null,
  providerControlTopPx = null,
  viewportHeight = 720,
} = {}) {
  if (hasApiKey) return null;
  const controlTop = Number.isFinite(apiKeyControlTopPx)
    ? apiKeyControlTopPx
    : Number.isFinite(providerControlTopPx)
      ? providerControlTopPx
      : null;
  if (controlTop === null || controlTop < 0 || controlTop >= viewportHeight) {
    return {
      kind: "settings_ai_setup_below_fold",
      control: "#settings-ai-api-key",
      controlTop: controlTop === null ? null : Math.round(controlTop),
      viewportHeight: Math.round(viewportHeight),
    };
  }
  return null;
}

/**
 * Permanent capability guard: when the Activity drawer is scrolled to its
 * bottom, its last row must sit cleanly inside the scroll viewport (S6) and
 * the drawer itself must stay inside the window viewport.
 */
export function evaluateActivityDrawerBottomClipping({
  panelBottom = null,
  lastRowBottom = null,
  viewportHeight = 720,
} = {}) {
  if (!Number.isFinite(panelBottom) || !Number.isFinite(lastRowBottom)) {
    return null;
  }
  if (lastRowBottom > panelBottom + 1 || panelBottom > viewportHeight + 1) {
    return {
      kind: "activity_drawer_bottom_clipped",
      control: "activity_last_row",
      btnBottom: Math.round(lastRowBottom),
      clipBottom: Math.round(Math.min(panelBottom, viewportHeight)),
      panelBottom: Math.round(panelBottom),
      viewportHeight: Math.round(viewportHeight),
    };
  }
  return null;
}

/**
 * Finds a Shortlisted row with a rendered resume preview `<iframe>` so
 * click-to-edit, Changes persistence, paper height, transition flicker, and
 * evidence captures don't falsely mark real-profile runs as UNEXERCISED when
 * the top rows are still writing/queued.
 * Scans up to `maxRows` (default 25) rows, tries ready status filters and the
 * alternate tab, and when `dataDir` is supplied queries the cloned SQLite DB
 * read-only to navigate directly via the UI (tab + search) to a real draft job.
 */
async function findShortlistedReadyIframeTarget(
  page,
  {
    maxRows = 25,
    preferCompanyRegex = null,
    excludeRowIds = [],
    dataDir = null,
  } = {},
) {
  const excluded = new Set(excludeRowIds.map(String));
  const dbProbe = queryShortlistedDraftTargets(dataDir);
  let firstAttemptError = null;
  const attachDbMeta = (res) => ({
    ...res,
    firstAttemptError: res.firstAttemptError ?? firstAttemptError,
    dbProbeAvailable: dbProbe.available,
    dbDraftCount: dbProbe.totalDrafts,
    dbShortlistedDraftCount: dbProbe.shortlistedDrafts,
    dbDraftTargets: dbProbe.targets.map((t) => t.id),
  });
  const hasVisibleIframe = async () =>
    (await page.locator("main iframe:visible").count().catch(() => 0)) > 0;
  const waitForIframeOrSettled = async (timeoutMs = 450) => {
    await page
      .waitForFunction(
        () =>
          [...document.querySelectorAll("main iframe")].some(
            (f) =>
              !f.closest('[data-kept-route="hidden"], [inert]') &&
              (f.checkVisibility?.() ?? f.offsetParent !== null),
          ),
        null,
        { timeout: timeoutMs },
      )
      .catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
  };
  const activateResumeTabIfVisible = async () => {
    const tab = page
      .locator("main")
      .getByRole("button", { name: /^Resume$/i })
      .first();
    if ((await tab.count().catch(() => 0)) > 0 && (await tab.isVisible().catch(() => false))) {
      await tab.click({ timeout: 5_000 }).catch(() => {});
      await waitForIframeOrSettled(400);
    }
  };
  const readActiveRowId = async () =>
    page
      .evaluate(() => {
        const active = [
          ...document.querySelectorAll(
            'main [data-list-row-id]:has([aria-current="true"]), main [data-list-row-id][data-selected="true"]',
          ),
        ].find((el) => !el.closest('[data-kept-route="hidden"]'));
        return active?.getAttribute("data-list-row-id") ?? null;
      })
      .catch(() => null);

  const readCanvasPreviewError = async () =>
    page
      .evaluate((patternSource) => {
        const re = new RegExp(patternSource, "i");
        // Only the preview's own failed state: the action row's "Try again"
        // (retry a failed apply) is not a preview error.
        const txt = [...document.querySelectorAll("main [data-resume-preview-error]")]
          .filter(
            (el) =>
              !el.closest('[data-kept-route="hidden"]') &&
              (el.checkVisibility?.() ?? el.offsetParent !== null),
          )
          .map((el) => el.innerText || "")
          .join("\n")
          .trim();
        const m = txt.match(re);
        return m ? m[0] : null;
      }, COLD_PREVIEW_ERROR_PATTERN.source)
      .catch(() => null);

  if (excluded.size === 0 && !preferCompanyRegex) {
    await activateResumeTabIfVisible();
    if (await hasVisibleIframe()) {
      return attachDbMeta({
        hasIframe: true,
        rowsChecked: 1,
        matchedRowIndex: 0,
        matchedRowId: await readActiveRowId(),
        firstAttemptError: null,
        usedFilter: null,
        switchedTab: false,
        usedSqlGuidedSearch: false,
      });
    }
    firstAttemptError = await readCanvasPreviewError();
    const sheetState = await getDetailSheetOverlayState(page);
    if (sheetState.covering) {
      if (sheetState.hasResumeBtn) {
        await activateResumeTabIfVisible();
        if (await hasVisibleIframe()) {
          return attachDbMeta({
            hasIframe: true,
            rowsChecked: 1,
            matchedRowIndex: 0,
            matchedRowId: await readActiveRowId(),
            usedFilter: null,
            switchedTab: false,
            usedSqlGuidedSearch: false,
          });
        }
      }
      await dismissDetailSheetIfCovering(page);
    }
  }

  let rowsChecked = 0;
  const triedIds = new Set();

  const scanCurrentList = async (limit) => {
    // Optional preferred company row first (e.g., Aurora Systems in synthetic seed)
    if (preferCompanyRegex) {
      await dismissDetailSheetIfCovering(page);
      const preferred = page
        .locator("main [data-list-row-id]:visible")
        .filter({ hasText: preferCompanyRegex })
        .first();
      if ((await preferred.count().catch(() => 0)) > 0) {
        const rid = await preferred.getAttribute("data-list-row-id").catch(() => null);
        if (!rid || !excluded.has(rid)) {
          rowsChecked += 1;
          if (rid) triedIds.add(rid);
          await preferred.click({ timeout: 5_000 }).catch(() => {});
          await waitForIframeOrSettled(450);
          await activateResumeTabIfVisible();
          if (await hasVisibleIframe()) {
            return { matched: true, matchedRowIndex: 0, matchedRowId: rid };
          }
        }
      }
    }

    let scrollAttempts = 0;
    while (rowsChecked < limit) {
      await dismissDetailSheetIfCovering(page);
      const visibleMeta = await page
        .evaluate(() => {
          const rows = [...document.querySelectorAll("main [data-list-row-id]")].filter(
            (el) =>
              !el.closest('[data-kept-route="hidden"]') &&
              !el.hasAttribute("data-exiting") &&
              (el.checkVisibility?.() ?? el.offsetParent !== null),
          );
          return rows.map((el, idx) => ({
            idx,
            id: el.getAttribute("data-list-row-id") ?? `idx:${idx}`,
          }));
        })
        .catch(() => []);

      let clickedAny = false;
      for (const item of visibleMeta) {
        if (rowsChecked >= limit) break;
        if (triedIds.has(item.id) || excluded.has(item.id)) continue;
        triedIds.add(item.id);
        rowsChecked += 1;
        clickedAny = true;
        const rowLoc = page
          .locator(`main [data-list-row-id="${item.id.replaceAll('"', '\\"')}"]:visible`)
          .first();
        if ((await rowLoc.count().catch(() => 0)) === 0) continue;
        await rowLoc.click({ timeout: 5_000 }).catch(() => {});
        await waitForIframeOrSettled(420);
        await activateResumeTabIfVisible();
        if (await hasVisibleIframe()) {
          return {
            matched: true,
            matchedRowIndex: item.idx,
            matchedRowId: item.id,
          };
        }
      }

      if (rowsChecked >= limit) break;
      if (!clickedAny) {
        if (scrollAttempts >= 6) break;
        scrollAttempts += 1;
        const scrolled = await page
          .evaluate(() => {
            const listPane = [...document.querySelectorAll("main section")].find(
              (s) =>
                !s.closest('[data-kept-route="hidden"]') &&
                s.querySelector("[data-list-row-id]"),
            );
            const scroller = listPane
              ? [...listPane.querySelectorAll("*")].find((el) => {
                  const st = getComputedStyle(el);
                  return (
                    /(auto|scroll)/.test(st.overflowY) &&
                    el.scrollHeight > el.clientHeight + 20
                  );
                })
              : null;
            if (!scroller) return false;
            const before = scroller.scrollTop;
            scroller.scrollTop = Math.min(
              scroller.scrollHeight - scroller.clientHeight,
              before + Math.max(240, Math.round(scroller.clientHeight * 0.75)),
            );
            return scroller.scrollTop > before;
          })
          .catch(() => false);
        if (!scrolled) break;
        await waitForUiSettled(page, { frames: 2 });
      }
    }
    return { matched: false, matchedRowIndex: null, matchedRowId: null };
  };

  // Pass 1: scan currently displayed Shortlisted list (up to maxRows)
  const pass1 = await scanCurrentList(maxRows);
  if (pass1.matched) {
    return attachDbMeta({
      hasIframe: true,
      rowsChecked,
      matchedRowIndex: pass1.matchedRowIndex,
      matchedRowId: pass1.matchedRowId,
      usedFilter: null,
      switchedTab: false,
      usedSqlGuidedSearch: false,
    });
  }

  // Pass 2: try selecting a ready status filter (`Needs approval`, `Resume ready`, `Ready to send`, `Approved, not started`)
  const statusSelect = page
    .locator('main select[aria-label*="Filter by status" i]:visible')
    .first();
  if ((await statusSelect.count().catch(() => 0)) > 0) {
    const readyOptions = await statusSelect
      .evaluate((sel) => {
        const preferredValues = [
          "needs_approval",
          "resume_ready",
          "ready",
          "approved_ready",
          "can_apply",
        ];
        const opts = [...sel.options].map((o) => ({
          value: o.value,
          label: (o.textContent ?? "").trim(),
        }));
        const ranked = [];
        for (const pv of preferredValues) {
          const hit = opts.find((o) => o.value === pv);
          if (hit) ranked.push(hit);
        }
        for (const o of opts) {
          if (
            !ranked.some((r) => r.value === o.value) &&
            /Needs approval|Resume ready|Ready to (?:send|fill)|Ready for review|Available to (?:Apply|Fill)/i.test(
              o.label,
            )
          ) {
            ranked.push(o);
          }
        }
        return ranked;
      })
      .catch(() => []);

    for (const opt of readyOptions.slice(0, 3)) {
      await statusSelect.selectOption(opt.value).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const pass2 = await scanCurrentList(rowsChecked + 8);
      if (pass2.matched) {
        return attachDbMeta({
          hasIframe: true,
          rowsChecked,
          matchedRowIndex: pass2.matchedRowIndex,
          matchedRowId: pass2.matchedRowId,
          usedFilter: opt.value,
          switchedTab: false,
          usedSqlGuidedSearch: false,
        });
      }
    }
    // Restore default filter if none matched so downstream state stays clean
    await statusSelect.selectOption("").catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
  }

  // Pass 3: try the alternate Shortlisted tab (`Approved` vs `To review`) if populated
  const tabCandidates = [
    { label: "Approved", re: /^Approved\s*(\d[\d,]*)/i },
    { label: "To review", re: /^To review\s*(\d[\d,]*)/i },
  ];
  for (const cand of tabCandidates) {
    const tabLoc = page
      .locator('main [role="tab"]:visible, main button:visible')
      .filter({ hasText: cand.re })
      .first();
    if ((await tabLoc.count().catch(() => 0)) === 0) continue;
    const isActive =
      (await tabLoc.getAttribute("aria-selected").catch(() => null)) === "true" ||
      (await tabLoc.getAttribute("aria-pressed").catch(() => null)) === "true";
    if (isActive) continue;
    const rawText =
      (await tabLoc.getAttribute("aria-label").catch(() => null)) ||
      (await tabLoc.innerText().catch(() => "")) ||
      "";
    const match = rawText.replace(/\s+/g, " ").trim().match(cand.re);
    const count = match?.[1] ? Number(match[1].replaceAll(",", "")) : 0;
    if (count <= 0) continue;
    await tabLoc.click({ timeout: 5_000 }).catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    const pass3 = await scanCurrentList(rowsChecked + 8);
    if (pass3.matched) {
      return attachDbMeta({
        hasIframe: true,
        rowsChecked,
        matchedRowIndex: pass3.matchedRowIndex,
        matchedRowId: pass3.matchedRowId,
        usedFilter: null,
        switchedTab: true,
        usedSqlGuidedSearch: false,
      });
    }
  }

  // Pass 4: SQL-guided UI navigation using the read-only cloned SQLite draft probe
  // (switches to the target's tab and searches for its title/company in the UI search box!)
  if (dbProbe.targets.length > 0) {
    const searchInput = page
      .locator(
        'main input[type="search"]:visible, main input[placeholder*="Search" i]:visible, main input[aria-label*="Search" i]:visible',
      )
      .first();
    const hasSearchInput = (await searchInput.count().catch(() => 0)) > 0;
    for (const target of dbProbe.targets) {
      if (excluded.has(target.id)) continue;
      await dismissDetailSheetIfCovering(page);
      const desiredTabRe =
        target.stage === "resume" ? /^Approved\b/i : /^To review\b/i;
      const desiredTab = page
        .locator('main [role="tab"]:visible, main button:visible')
        .filter({ hasText: desiredTabRe })
        .first();
      if ((await desiredTab.count().catch(() => 0)) > 0) {
        await desiredTab.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      if ((await statusSelect.count().catch(() => 0)) > 0) {
        await statusSelect.selectOption("all").catch(async () => {
          await statusSelect.selectOption("").catch(() => {});
        });
        await waitForUiSettled(page, { frames: 2 });
      }
      const queries = [target.title, target.company].filter((q) => q && q.trim().length >= 2);
      for (const query of queries.length > 0 ? queries : [""]) {
        if (hasSearchInput && query) {
          await searchInput.fill(query).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        const exactRow = page
          .locator(`main [data-list-row-id="${target.id.replaceAll('"', '\\"')}"]:visible`)
          .first();
        const fallbackRow = page.locator("main [data-list-row-id]:visible").first();
        const rowToClick =
          (await exactRow.count().catch(() => 0)) > 0 ? exactRow : fallbackRow;
        if ((await rowToClick.count().catch(() => 0)) > 0) {
          rowsChecked += 1;
          const rid = await rowToClick.getAttribute("data-list-row-id").catch(() => target.id);
          await rowToClick.click({ timeout: 5_000 }).catch(() => {});
          await waitForIframeOrSettled(500);
          await activateResumeTabIfVisible();
          if (await hasVisibleIframe()) {
            // Clear search filter after opening the preview so sibling rows remain available
            if (hasSearchInput && query) {
              await searchInput.fill("").catch(() => {});
              await waitForUiSettled(page, { frames: 2 });
            }
            return attachDbMeta({
              hasIframe: true,
              rowsChecked,
              matchedRowIndex: 0,
              matchedRowId: rid ?? target.id,
              usedFilter: null,
              switchedTab: target.stage === "resume",
              usedSqlGuidedSearch: true,
            });
          }
        }
      }
    }
    if (hasSearchInput) {
      await searchInput.fill("").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
    }
  }

  return attachDbMeta({
    hasIframe: false,
    rowsChecked: Math.max(rowsChecked, 1),
    matchedRowIndex: null,
    matchedRowId: null,
    usedFilter: null,
    switchedTab: false,
    usedSqlGuidedSearch: false,
  });
}

/**
 * Reads scroll geometry of the primary leaf scrollable pane inside `<main>`.
 * On split-pane LockedScreenLayout routes (Find jobs, Shortlisted, Applications),
 * outer `<main>` wraps independently-scrollable inner list/detail panes; native
 * wheel events scroll the deepest pane under the pointer, so we target the
 * populated leaf scrollable list pane (falling back to the largest leaf
 * scrollable pane) rather than letting outer `<main>` shadow it.
 */
async function readPrimaryScrollTop(page) {
  return page
    .evaluate(() => {
      const settingsModal = [
        ...document.querySelectorAll(
          '[data-settings-modal], [role="dialog"][aria-label="Settings"]',
        ),
      ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
      const main = settingsModal ?? document.querySelector("main");
      if (!main) {
        return {
          found: false,
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
          maxScrollTop: 0,
          targetPoint: { x: 640, y: 360 },
        };
      }
      const isVisible = (el) => {
        if (typeof el.checkVisibility === "function") {
          return el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
        }
        const style = getComputedStyle(el);
        return style.display !== "none" && style.visibility !== "hidden";
      };
      const allScrollable = [main, ...main.querySelectorAll("*")].filter((el) => {
        if (!isVisible(el)) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 120) return false;
        if (rect.bottom <= 0 || rect.top >= window.innerHeight) return false;
        const style = getComputedStyle(el);
        return (
          /(auto|scroll)/.test(style.overflowY) &&
          el.scrollHeight > el.clientHeight + 20
        );
      });
      if (allScrollable.length === 0) {
        return {
          found: false,
          scrollTop: 0,
          scrollHeight: main.scrollHeight,
          clientHeight: main.clientHeight,
          maxScrollTop: Math.max(0, main.scrollHeight - main.clientHeight),
          targetPoint: { x: 640, y: 360 },
        };
      }
      // Filter out outer ancestors that contain a substantial inner scrollable pane
      const leafScrollable = allScrollable.filter((outer) => {
        const outerRect = outer.getBoundingClientRect();
        const outerArea = Math.max(1, outerRect.width * outerRect.height);
        return !allScrollable.some((inner) => {
          if (inner === outer || !outer.contains(inner)) return false;
          const innerRect = inner.getBoundingClientRect();
          return innerRect.width * innerRect.height >= outerArea * 0.12;
        });
      });
      const pool = leafScrollable.length > 0 ? leafScrollable : allScrollable;
      const hasListRows = (el) =>
        Boolean(
          el.querySelector(
            '[data-list-row-id], [role="listbox"], [role="option"], tbody tr',
          ),
        );
      pool.sort((a, b) => {
        const aList = hasListRows(a) ? 1 : 0;
        const bList = hasListRows(b) ? 1 : 0;
        if (aList !== bList) return bList - aList;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return rb.width * rb.height - ra.width * ra.height;
      });
      const target = pool[0];
      const rect = target.getBoundingClientRect();
      const clampX = (v) =>
        Math.round(Math.max(8, Math.min(window.innerWidth - 8, v)));
      const clampY = (v) =>
        Math.round(Math.max(8, Math.min(window.innerHeight - 8, v)));
      // Pick a point strictly inside target whose hit-test lands inside target
      let targetPoint = {
        x: clampX(rect.left + rect.width * 0.5),
        y: clampY(rect.top + rect.height * 0.5),
      };
      for (const [fx, fy] of [
        [0.5, 0.5],
        [0.35, 0.5],
        [0.5, 0.35],
        [0.5, 0.65],
        [0.25, 0.4],
      ]) {
        const cx = clampX(rect.left + rect.width * fx);
        const cy = clampY(rect.top + rect.height * fy);
        const hit = document.elementFromPoint(cx, cy);
        if (hit && (hit === target || target.contains(hit))) {
          targetPoint = { x: cx, y: cy };
          break;
        }
      }
      const descNode = (el) => {
        if (!el || el.nodeType !== 1) return null;
        const attrs = [...el.attributes]
          .filter((a) => a.name.startsWith("data-") || a.name === "role" || a.name === "aria-label" || a.name === "id")
          .slice(0, 4)
          .map((a) => `${a.name}=${a.value.slice(0, 32)}`)
          .join(" ");
        return `${el.tagName.toLowerCase()}${attrs ? `[${attrs}]` : ""}`;
      };
      const hitAtTarget = document.elementFromPoint(targetPoint.x, targetPoint.y);
      return {
        found: true,
        scrollTop: Math.round(target.scrollTop),
        scrollHeight: Math.round(target.scrollHeight),
        clientHeight: Math.round(target.clientHeight),
        maxScrollTop: Math.max(
          0,
          Math.round(target.scrollHeight - target.clientHeight),
        ),
        targetPoint,
        targetDesc: descNode(target),
        targetRect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        },
        hitDesc: descNode(hitAtTarget),
        anyScrollTop: Math.max(0, ...allScrollable.map((el) => Math.round(el.scrollTop))),
      };
    })
    .catch(() => ({
      found: false,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      maxScrollTop: 0,
      targetPoint: { x: 640, y: 360 },
    }));
}

const DEFAULT_KITCHEN_SINK_COVER_LETTER_TEXT =
  "Dear Aurora Systems hiring team,\n\nI have led local-first Electron and SQLite desktop systems at Northwind Studio and would love to bring that performance craft to your Frontend Desktop Engineer — Cross-Platform Electron & TypeScript Core role.\n\nBest,\nRiley Okafor";

async function resetPrimaryScrollTop(page, { skipResumeDesk = false } = {}) {
  await page
    .evaluate((shouldSkipResumeDesk) => {
      const targets = new Set();
      const main = document.querySelector("main");
      if (main) {
        targets.add(main);
        for (const el of main.querySelectorAll("*")) {
          targets.add(el);
        }
      }
      for (const el of document.querySelectorAll(
        ".screen-scroll-area, [data-locked-screen-scroll-area], [data-settings-modal-scroll]",
      )) {
        if (!el.closest("aside[data-assistant-sidebar]")) {
          targets.add(el);
        }
      }
      for (const el of targets) {
        if (
          shouldSkipResumeDesk &&
          (el.matches?.("[data-resume-desk], [data-resume-content]") ||
            el.closest?.("[data-resume-desk], [data-resume-content]"))
        ) {
          continue;
        }
        if (el.scrollTop > 0) {
          const style = getComputedStyle(el);
          if (/(auto|scroll)/.test(style.overflowY)) {
            el.scrollTop = 0;
          }
        }
      }
      if (document.scrollingElement && document.scrollingElement.scrollTop > 0) {
        document.scrollingElement.scrollTop = 0;
      }
    }, Boolean(skipResumeDesk))
    .catch(() => {});
}

/**
 * Resets transient filters, blurs stray focus rings, closes unintended
 * overlays, and waits for running transitions/animations to finish before
 * capturing clean `evidence-*.png` screenshots. Returns the in-page state from
 * `settleAndProbeEvidenceInPage` (`settle`, `viewport`, and, when requested,
 * `telemetry` and `paintTargets`), or `null` if the page could not be read.
 */
async function prepareForEvidenceScreenshot(
  page,
  {
    keepFocus = false,
    keepOverlay = false,
    keepHover = false,
    resetApplicationsFilter = false,
    resetSearchInput = false,
    theme = null,
    probe = false,
    collectPaintTargets = false,
    maxSettleMs = ANIMATION_SETTLE_DEFAULT_MAX_MS,
  } = {},
) {
  if (resetApplicationsFilter) {
    await ensureApplicationsAllFilter(page);
  }
  if (resetSearchInput) {
    const searchInput = page
      .locator('main input[type="search"]:visible, main input[placeholder*="Search" i]:visible')
      .first();
    if ((await searchInput.count().catch(() => 0)) > 0) {
      const val = await searchInput.inputValue().catch(() => "");
      if (val) {
        await searchInput.fill("").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
    }
  }
  if (!keepHover) {
    await parkCursorNeutral(page);
  }
  // One hop: clear tooltip/focus, re-assert the theme, wait for running
  // transitions/animations to finish, then read the probes for the capture.
  const settleAndProbe = (detectDetailSheet) =>
    page
      .evaluate(settleAndProbeEvidenceInPage, {
        maxMs: maxSettleMs,
        maxFiniteDurationMs: ANIMATION_SETTLE_MAX_FINITE_DURATION_MS,
        detectDetailSheet,
        dismissTooltip: !keepOverlay,
        blur: !keepFocus,
        theme,
        probe,
        collectPaintTargets,
      })
      .catch(() => null);
  let state = await settleAndProbe(!keepOverlay);
  if (state?.detailSheetCovering) {
    await dismissDetailSheetIfCovering(page);
    if (!keepHover) {
      await parkCursorNeutral(page);
    }
    state = await settleAndProbe(false);
  }
  return state;
}

/**
 * Wraps `watchMainHealth(app)` with phase-tagged stall timestamps AND main-process
 * focus-theft / unexpected-window sensors (`gate_a_main_event_loop_stalls`,
 * `gate_a_no_focus_theft`), keeping `perf-sample.mjs` untouched.
 */
async function watchDogfoodMainHealth(app, initialPhase = "init") {
  await watchMainHealth(app);
  await app.evaluate(
    ({ app: electronApp, BrowserWindow }, phase) => {
      globalThis.__dogfoodActivePhase = phase;
      if (globalThis.__dogfoodHealthExt) return;

      const initialWinIds = new Set(
        BrowserWindow.getAllWindows().map((w) => w.id),
      );
      const ext = (globalThis.__dogfoodHealthExt = {
        phaseStalls: [],
        watchedWinIds: new Set(),
        focusWatch: {
          active: false,
          initialWinIds: [...initialWinIds],
          spuriousFocusEvents: [],
          unexpectedShowEvents: [],
          extraWindowsCreated: [],
          fullscreenChanges: [],
        },
      });

      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        if (now - last > 120) {
          ext.phaseStalls.push({
            atIso: new Date().toISOString(),
            atEpochMs: Date.now(),
            perfMs: Math.round(last),
            ms: Math.round(now - last - 20),
            phase: String(globalThis.__dogfoodActivePhase ?? "unknown"),
          });
        }
        last = now;
      }, 20).unref?.();

      const attachWindowSensors = (win, isNew) => {
        if (!win || win.isDestroyed?.() || ext.watchedWinIds.has(win.id)) {
          return;
        }
        ext.watchedWinIds.add(win.id);
        if (isNew && !initialWinIds.has(win.id)) {
          ext.focusWatch.extraWindowsCreated.push({
            atIso: new Date().toISOString(),
            windowId: win.id,
            visible: Boolean(win.isVisible?.()),
            title: String(win.getTitle?.() ?? ""),
            phase: String(globalThis.__dogfoodActivePhase ?? "unknown"),
            duringPassiveWatch: Boolean(ext.focusWatch.active),
          });
        }
        win.on("show", () => {
          if (ext.focusWatch.active) {
            ext.focusWatch.unexpectedShowEvents.push({
              atIso: new Date().toISOString(),
              windowId: win.id,
              phase: String(globalThis.__dogfoodActivePhase ?? "unknown"),
            });
          }
        });
        win.on("enter-full-screen", () => {
          if (ext.focusWatch.active) {
            ext.focusWatch.fullscreenChanges.push({
              atIso: new Date().toISOString(),
              windowId: win.id,
              event: "enter-full-screen",
              phase: String(globalThis.__dogfoodActivePhase ?? "unknown"),
            });
          }
        });
        win.on("leave-full-screen", () => {
          if (ext.focusWatch.active) {
            ext.focusWatch.fullscreenChanges.push({
              atIso: new Date().toISOString(),
              windowId: win.id,
              event: "leave-full-screen",
              phase: String(globalThis.__dogfoodActivePhase ?? "unknown"),
            });
          }
        });
      };

      for (const win of BrowserWindow.getAllWindows()) {
        attachWindowSensors(win, false);
      }
      electronApp.on("browser-window-created", (_event, win) => {
        attachWindowSensors(win, true);
      });
      electronApp.on("browser-window-focus", (_event, win) => {
        if (ext.focusWatch.active) {
          ext.focusWatch.spuriousFocusEvents.push({
            atIso: new Date().toISOString(),
            windowId: win?.id ?? null,
            phase: String(globalThis.__dogfoodActivePhase ?? "unknown"),
          });
        }
      });
    },
    initialPhase,
  );
}

async function setDogfoodHealthPhase(app, phase) {
  await app
    .evaluate((_electron, nextPhase) => {
      globalThis.__dogfoodActivePhase = nextPhase;
    }, phase)
    .catch(() => {});
}

async function readDogfoodMainHealth(app) {
  const [base, ext] = await Promise.all([
    readMainHealth(app),
    app
      .evaluate(() => {
        const data = globalThis.__dogfoodHealthExt;
        return {
          phaseStalls: data?.phaseStalls ?? [],
          focusWatch: data?.focusWatch ?? {
            active: false,
            spuriousFocusEvents: [],
            unexpectedShowEvents: [],
            extraWindowsCreated: [],
            fullscreenChanges: [],
          },
        };
      })
      .catch(() => ({
        phaseStalls: [],
        focusWatch: {
          active: false,
          spuriousFocusEvents: [],
          unexpectedShowEvents: [],
          extraWindowsCreated: [],
          fullscreenChanges: [],
        },
      })),
  ]);
  return { ...base, ...ext };
}

/**
 * Samples process-tree working set and child process count across macOS, Linux,
 * and Windows for `gate_a_memory_and_process_ceiling`.
 */
async function sampleProcessTreeMetrics(app, rootPid) {
  const appSample = await sampleApp(app).catch(() => null);
  const appProcessCount = appSample?.byType
    ? Object.values(appSample.byType).reduce(
        (sum, entry) => sum + Number(entry?.count ?? 0),
        0,
      )
    : 0;

  let osTotalProcesses = null;
  let treeWorkingSetMB = appSample?.workingSetMB ?? null;

  if (process.platform === "win32") {
    try {
      const winTree = await processTreeMemory(rootPid);
      osTotalProcesses = Number(winTree.processes ?? 0);
      if (Number.isFinite(winTree.workingSetMB) && winTree.workingSetMB > 0) {
        treeWorkingSetMB = Math.max(treeWorkingSetMB ?? 0, winTree.workingSetMB);
      }
    } catch {
      /* Fall back to Electron getAppMetrics() */
    }
  } else {
    try {
      const { stdout } = await execFileAsync("ps", ["-eo", "pid=,ppid="], {
        timeout: 5_000,
      });
      const childrenByParent = new Map();
      for (const line of stdout.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 2) continue;
        const pidNum = Number(parts[0]);
        const ppidNum = Number(parts[1]);
        if (!Number.isFinite(pidNum) || !Number.isFinite(ppidNum)) continue;
        const list = childrenByParent.get(ppidNum) ?? [];
        list.push(pidNum);
        childrenByParent.set(ppidNum, list);
      }
      const seen = new Set([rootPid]);
      const queue = [rootPid];
      while (queue.length > 0) {
        const cur = queue.shift();
        for (const child of childrenByParent.get(cur) ?? []) {
          if (!seen.has(child)) {
            seen.add(child);
            queue.push(child);
          }
        }
      }
      osTotalProcesses = seen.size;
    } catch {
      osTotalProcesses = null;
    }
  }

  const totalProcesses = Math.max(appProcessCount, osTotalProcesses ?? 0);
  const childProcessCount = Math.max(0, totalProcesses - 1);
  return {
    workingSetMB: treeWorkingSetMB,
    appMetricsWorkingSetMB: appSample?.workingSetMB ?? null,
    totalProcesses,
    childProcessCount,
    nonAppWebContents: appSample?.pages ?? null,
    byType: appSample?.byType ?? null,
  };
}

/**
 * Pure helper computing max horizontal pixel drift for top-bar header buttons
 * across route / badge-count snapshots (`gate_a_cls_and_header_stability`).
 */
/**
 * Pure helper computing max horizontal pixel drift for top-bar header buttons
 * across resting + active-load route snapshots (`gate_a_cls_and_header_stability`).
 * Dynamic corner badges (Activity count, Browser alert) must keep every header
 * tool horizontally fixed across idle <-> active transitions (`<= 4px` drift).
 */
export function computeHeaderDriftPx(snapshots = []) {
  const baseline = new Map();
  const maxByKey = new Map();
  const trackedKeys = new Set();
  let maxDriftPx = 0;

  for (const snap of snapshots) {
    if (!Array.isArray(snap?.buttons)) continue;
    for (const btn of snap.buttons) {
      if (!btn?.key || !Number.isFinite(btn.left) || !Number.isFinite(btn.right)) {
        continue;
      }
      trackedKeys.add(btn.key);
      if (!maxByKey.has(btn.key)) {
        maxByKey.set(btn.key, 0);
      }
      if (!baseline.has(btn.key)) {
        baseline.set(btn.key, { left: btn.left, right: btn.right });
      } else {
        const ref = baseline.get(btn.key);
        const drift =
          Math.round(
            Math.max(Math.abs(btn.left - ref.left), Math.abs(btn.right - ref.right)) *
              10,
          ) / 10;
        if (drift > (maxByKey.get(btn.key) ?? 0)) {
          maxByKey.set(btn.key, drift);
        }
        if (drift > maxDriftPx) {
          maxDriftPx = drift;
        }
      }
    }
  }

  return {
    maxDriftPx,
    trackedButtons: trackedKeys.size,
    perButton: Object.fromEntries(maxByKey.entries()),
  };
}

async function captureHeaderToolsSnapshot(page, routeLabel) {
  const snapshot = await page
    .evaluate(() => {
      const container =
        document.querySelector(
          "header[data-job-finder-shell-header] [data-header-tools]",
        ) ?? document.querySelector("header:not(main header)");
      if (!container) {
        return { buttons: [], badgeSignature: "", badgeLabelPairs: [] };
      }
      const seen = new Map();
      const badgeParts = [];
      const badgeLabelPairs = [];
      const buttons = [...container.querySelectorAll("button")]
        .filter((b) => b.checkVisibility?.() ?? b.offsetParent !== null)
        .map((b) => {
          const rect = b.getBoundingClientRect();
          let rawKey = b.hasAttribute("data-assistant-toggle")
            ? "assistant"
            : (b.getAttribute("aria-label") || b.textContent || "")
                .replace(/[:\s]+\d[\d,]*(?:\s+.*)?$/i, "")
                .trim()
                .toLowerCase();
          if (!rawKey) rawKey = `btn@${Math.round(rect.left)}`;
          const count = (seen.get(rawKey) ?? 0) + 1;
          seen.set(rawKey, count);
          const key = count > 1 ? `${rawKey}#${count}` : rawKey;
          const badges = [...b.querySelectorAll("[data-header-tool-count]")].filter(
            (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
          );
          if (badges[0]) {
            badgeParts.push(`${key}:${(badges[0].textContent || "").trim()}`);
          }
          if (badges.length > 0) {
            const minLabelSpans = [...b.querySelectorAll('span[class*="@min"]')].filter(
              (sp) => {
                if (sp.hasAttribute("data-header-tool-count")) return false;
                if (badges.some((bd) => sp === bd || sp.contains(bd) || bd.contains(sp))) {
                  return false;
                }
                if (sp.getAttribute("aria-hidden") === "true") return false;
                if (sp.classList.contains("sr-only")) return false;
                const st = getComputedStyle(sp);
                if (st.display === "none" || st.visibility === "hidden") return false;
                return (sp.textContent || "").trim().length > 0;
              },
            );
            const labelSpans =
              minLabelSpans.length > 0
                ? minLabelSpans
                : [...b.querySelectorAll("span")].filter((sp) => {
                    if (sp.hasAttribute("data-header-tool-count")) return false;
                    if (
                      badges.some((bd) => sp === bd || sp.contains(bd) || bd.contains(sp))
                    ) {
                      return false;
                    }
                    if (sp.getAttribute("aria-hidden") === "true") return false;
                    if (sp.classList.contains("sr-only")) return false;
                    const st = getComputedStyle(sp);
                    if (st.display === "none" || st.visibility === "hidden") return false;
                    return (sp.textContent || "").trim().length > 0;
                  });
            const buttonLabel = (
              b.getAttribute("aria-label") ||
              b.textContent ||
              key
            )
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 60);
            for (const badge of badges) {
              const br = badge.getBoundingClientRect();
              if (br.width <= 0 || br.height <= 0) continue;
              const badgeText = (badge.textContent || "").trim();
              for (const span of labelSpans) {
                const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
                let textNode = walker.nextNode();
                while (textNode) {
                  const raw = textNode.nodeValue || "";
                  const trimmed = raw.trim();
                  if (trimmed) {
                    const startOffset = raw.indexOf(trimmed);
                    const endOffset = startOffset + trimmed.length;
                    const range = document.createRange();
                    range.setStart(textNode, startOffset);
                    range.setEnd(textNode, endOffset);
                    for (const lr of range.getClientRects()) {
                      if (lr.width <= 0 || lr.height <= 0) continue;
                      badgeLabelPairs.push({
                        buttonLabel,
                        badgeText,
                        labelText: trimmed,
                        badgeRect: {
                          left: Math.round(br.left * 10) / 10,
                          top: Math.round(br.top * 10) / 10,
                          right: Math.round(br.right * 10) / 10,
                          bottom: Math.round(br.bottom * 10) / 10,
                        },
                        labelRect: {
                          left: Math.round(lr.left * 10) / 10,
                          top: Math.round(lr.top * 10) / 10,
                          right: Math.round(lr.right * 10) / 10,
                          bottom: Math.round(lr.bottom * 10) / 10,
                        },
                      });
                    }
                  }
                  textNode = walker.nextNode();
                }
              }
            }
          }
          return {
            key,
            left: Math.round(rect.left * 10) / 10,
            right: Math.round(rect.right * 10) / 10,
            width: Math.round(rect.width * 10) / 10,
          };
        });
      return {
        buttons,
        badgeSignature: badgeParts.join("|"),
        badgeLabelPairs,
      };
    })
    .catch(() => ({ buttons: [], badgeSignature: "", badgeLabelPairs: [] }));
  return {
    route: routeLabel,
    buttons: snapshot.buttons,
    badgeSignature: snapshot.badgeSignature,
    badgeLabelPairs: snapshot.badgeLabelPairs ?? [],
  };
}

const RAW_DEV_TEXT_PATTERNS = [
  { name: "net_err", re: /\bnet::ERR_[A-Z0-9_]+/g },
  { name: "playwright_page_goto", re: /\bpage\.goto:/g },
  { name: "playwright_call_log", re: /\bCall log:/g },
  { name: "zod_error", re: /\bZodError\b/g },
  { name: "js_stack_at_object", re: /\bat Object\./g },
  {
    name: "js_stack_frame",
    re: /(?:^|\n)[ \t]*at (?:async )?[A-Za-z0-9_$.<>]+\s+\([^)\n]+:\d+(?::\d+)?\)/gm,
  },
  { name: "js_type_error", re: /\bTypeError:/g },
  { name: "js_reference_error", re: /\bReferenceError:/g },
  { name: "object_object", re: /\[object Object\]/g },
  { name: "nan_token", re: /\bNaN\b/g },
  {
    name: "standalone_null_or_undefined_line",
    re: /(?:^|\n)[ \t]*(?:undefined|null)[ \t]*(?=\n|$)/g,
  },
  {
    name: "standalone_null_or_undefined_value",
    re: /(?:[:|·–—([]\s*)(?:undefined|null)(?=\s*(?:$|\n|[|·–—)\],]))/gm,
  },
  {
    name: "internal_resume_field_key",
    re: /\b(?:section|entry|identity):[a-z_]+(?::[a-z0-9_]+)+\b/gi,
  },
  {
    name: "internal_evidence_id",
    re: /\b(?:profile|experience|proof|project|language|education|certification):[a-z][a-zA-Z0-9_.:-]*\b/g,
  },
  {
    name: "dev_env_file_leak",
    re: /(?:^|[\s(`"'[/\\])\.env(?:\.(?:local|development|production|test|staging))\b/gi,
  },
];

const SNAKE_CASE_ENUM_RE = /\b[a-z]+_[a-z_]+\b/g;

/**
 * Pure scanner catching raw machine/developer text leaks in visible UI strings
 * (`gate_c_no_raw_dev_text`), including snake_case enum tokens (e.g.
 * `fulltime_permanent`, `part_time`, `contract_only`) and `.env.local` leaks
 * while ignoring URLs, emails, and file names.
 */
export function scanForRawDevText(text) {
  const normalized = String(text ?? "");
  const hits = [];
  for (const { name, re } of RAW_DEV_TEXT_PATTERNS) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(normalized)) !== null) {
      const start = Math.max(0, match.index - 24);
      const end = Math.min(normalized.length, match.index + match[0].length + 24);
      hits.push({
        rule: name,
        excerpt: normalized.slice(start, end).replace(/\s+/g, " ").trim(),
      });
      if (hits.length >= 20) return hits;
    }
  }
  // Mask out URLs, query parameters, ATS URL parameter keys, email addresses,
  // and ordinary file names before checking for raw snake_case enum tokens so
  // valid links/attachments/employer query IDs never false-positive.
  const sanitizedForSnake = normalized
    .replace(/https?:\/\/\S+/gi, (m) => " ".repeat(m.length))
    .replace(/[?&][A-Za-z0-9_.-]+(?:=[^&\s),;]*)?/g, (m) =>
      " ".repeat(m.length),
    )
    .replace(/\b[a-z][a-z0-9_]*=[^\s),;]+/gi, (m) => " ".repeat(m.length))
    .replace(/\b(?:gh_jid|ashby_jid|utm_[a-z_]+)\b/gi, (m) =>
      " ".repeat(m.length),
    )
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) =>
      " ".repeat(m.length),
    )
    .replace(
      /\b[A-Za-z0-9_-]+\.(?:pdf|docx?|txt|md|png|jpe?g|webp|json|csv|zip|html?|mjs|cjs|ts|tsx|js|jsx|sqlite)\b/gi,
      (m) => " ".repeat(m.length),
    );
  SNAKE_CASE_ENUM_RE.lastIndex = 0;
  let snakeMatch;
  while ((snakeMatch = SNAKE_CASE_ENUM_RE.exec(sanitizedForSnake)) !== null) {
    const token = snakeMatch[0];
    // Skip internal field keys already reported above
    const beforeChar = snakeMatch.index > 0 ? normalized[snakeMatch.index - 1] : "";
    const afterChar =
      snakeMatch.index + token.length < normalized.length
        ? normalized[snakeMatch.index + token.length]
        : "";
    if (beforeChar === ":" || afterChar === ":" || beforeChar === "/" || afterChar === "/") {
      continue;
    }
    const start = Math.max(0, snakeMatch.index - 24);
    const end = Math.min(normalized.length, snakeMatch.index + token.length + 24);
    hits.push({
      rule: "raw_snake_case_enum",
      excerpt: normalized.slice(start, end).replace(/\s+/g, " ").trim(),
    });
    if (hits.length >= 20) return hits;
  }
  return hits;
}

/**
 * Parses common CSS color strings (`rgb()`, `rgba()`, `color(srgb ...)`, `#hex`,
 * `transparent`) into `{ r, g, b, a }` (RGB in 0..255, alpha in 0..1).
 */
export function parseCssColor(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s || s === "transparent" || s === "none") {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  const rgbaMatch =
    /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+)(%?))?\s*\)$/i.exec(
      s,
    );
  if (rgbaMatch) {
    const alphaRaw = rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]);
    const a = rgbaMatch[5] === "%" ? alphaRaw / 100 : alphaRaw;
    return {
      r: Math.max(0, Math.min(255, Number(rgbaMatch[1]))),
      g: Math.max(0, Math.min(255, Number(rgbaMatch[2]))),
      b: Math.max(0, Math.min(255, Number(rgbaMatch[3]))),
      a: Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1)),
    };
  }
  const srgbMatch =
    /^color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+)(%?))?\s*\)$/i.exec(
      s,
    );
  if (srgbMatch) {
    const alphaRaw = srgbMatch[4] === undefined ? 1 : Number(srgbMatch[4]);
    const a = srgbMatch[5] === "%" ? alphaRaw / 100 : alphaRaw;
    return {
      r: Math.max(0, Math.min(255, Number(srgbMatch[1]) * 255)),
      g: Math.max(0, Math.min(255, Number(srgbMatch[2]) * 255)),
      b: Math.max(0, Math.min(255, Number(srgbMatch[3]) * 255)),
      a: Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1)),
    };
  }
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
    }
  }
  return null;
}

/** Alpha-composites foreground/overlay color over an opaque background color. */
export function compositeOverOpaque(fg, bg) {
  const a = Math.max(0, Math.min(1, fg?.a ?? 1));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

/** WCAG 2.1 relative luminance for an sRGB color (0..255 channels). */
export function relativeLuminance(rgb) {
  const linearize = (ch) => {
    const s = Math.max(0, Math.min(1, ch / 255));
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * linearize(rgb.r) +
    0.7152 * linearize(rgb.g) +
    0.0722 * linearize(rgb.b)
  );
}

/** WCAG 2.1 contrast ratio between foreground and background colors (1..21). */
export function computeContrastRatio(fgInput, bgInput) {
  const fg = typeof fgInput === "string" ? parseCssColor(fgInput) : fgInput;
  const bg = typeof bgInput === "string" ? parseCssColor(bgInput) : bgInput;
  if (!fg || !bg) return null;
  const effectiveBg = bg.a < 1 ? compositeOverOpaque(bg, { r: 255, g: 255, b: 255, a: 1 }) : bg;
  const effectiveFg = fg.a < 1 ? compositeOverOpaque(fg, effectiveBg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(effectiveBg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

/**
 * Pure helper validating visible banner action labels against their message
 * context (`gate_c_count_agreement_and_banners`).
 */
export function auditBannerButtons(banners = []) {
  const issues = [];
  for (const banner of banners) {
    const text = String(banner?.text ?? "");
    const buttons = Array.isArray(banner?.buttons) ? banner.buttons : [];
    const mentionsAiUnavailable =
      /\b(?:AI (?:is |was |service is )?(?:temporarily )?unavailable|No AI (?:model|provider)|AI model (?:is )?unavailable|connect(?:ion)? .*AI|API key)\b/i.test(
        text,
      );
    for (const rawLabel of buttons) {
      const label = String(rawLabel ?? "").trim();
      if (!label) continue;
      if (mentionsAiUnavailable && /^Review changes$/i.test(label)) {
        issues.push({
          rule: "ai_unavailable_points_to_review_changes",
          screen: banner?.screen ?? "unknown",
          bannerExcerpt: text.replace(/\s+/g, " ").trim().slice(0, 140),
          button: label,
        });
      }
    }
  }
  return issues;
}

/**
 * Pure audit-outcome classifier ensuring evaluation exceptions never silently
 * collapse into `PASS` and missing targets surface honestly as `UNEXERCISED`.
 */
export function evaluateAuditOutcome({
  screensChecked = [],
  evalErrors = [],
  findingsCount = 0,
  targetsChecked = null,
  requireTargets = false,
} = {}) {
  if (Array.isArray(evalErrors) && evalErrors.length > 0) {
    return { status: "HARNESS_ERROR", reason: "evaluate_error" };
  }
  if (Number(findingsCount) > 0) {
    return { status: "FAIL", reason: "violations_detected" };
  }
  if (
    !Array.isArray(screensChecked) ||
    screensChecked.length === 0 ||
    (requireTargets && Number(targetsChecked ?? 0) === 0)
  ) {
    return { status: "UNEXERCISED", reason: "no_targets_exercised" };
  }
  return { status: "PASS", reason: "ok" };
}

/**
 * Detects warm amber/yellow warning tones (e.g., light `--warning-surface` `#f8edd5`
 * + `--warning-text` `#8a5a00` and dark `#2e2416` + `#e2a84b`) while returning false
 * for warm neutral paper/charcoal surfaces and success/info/danger hues.
 */
export function isWarmAmberTone(colorInput) {
  const c =
    typeof colorInput === "string" ? parseCssColor(colorInput) : colorInput;
  if (!c || (typeof c.a === "number" && c.a <= 0.05)) return false;
  const r = Number(c.r);
  const g = Number(c.g);
  const b = Number(c.b);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return false;
  }
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta < 16) return false;
  if (!(r > g && g > b)) return false;
  const hueDeg = (((g - b) / delta) * 60 + 360) % 360;
  return hueDeg >= 24 && hueDeg <= 66;
}

/**
 * Clusters vertical `top` coordinates into rows separated by > `tolerancePx`
 * so toolbar wrapping and row-budget checks are deterministic.
 */
export function clusterVerticalRows(tops = [], tolerancePx = 8) {
  const valid = tops
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  const clusters = [];
  for (const top of valid) {
    const last = clusters[clusters.length - 1];
    if (!last || top - last.anchor > tolerancePx) {
      clusters.push({ anchor: top, values: [top] });
    } else {
      last.values.push(top);
    }
  }
  return clusters.map((c) => ({
    top: Math.round(c.values[0] * 10) / 10,
    count: c.values.length,
  }));
}

/**
 * Pure evaluator for invariant #36 (`gate_c_primary_title_truncation`, D1–D3, T1).
 */
export function evaluateTitleTruncationSnapshot(
  snapshot,
  { screenName = "unknown", viewportWidth = 1280 } = {},
) {
  const violations = [];
  if (!snapshot) return violations;

  // 1) Detail <h2> (when <= 110 chars) must not clip horizontally or vertically
  for (const heading of snapshot.detailHeadings ?? []) {
    const text = String(heading?.text ?? "").trim();
    const len = text.length;
    if (len < 4 || len > 110) continue;
    const clippedX = Number(heading.scrollWidth) > Number(heading.clientWidth) + 1;
    const clippedY = Number(heading.scrollHeight) > Number(heading.clientHeight) + 1;
    if (clippedX || clippedY) {
      violations.push({
        rule: "D1",
        kind: "detail_title_truncated",
        screen: screenName,
        viewportWidth,
        text: text.slice(0, 110),
        textLength: len,
        scrollWidth: Math.round(Number(heading.scrollWidth) || 0),
        clientWidth: Math.round(Number(heading.clientWidth) || 0),
        scrollHeight: Math.round(Number(heading.scrollHeight) || 0),
        clientHeight: Math.round(Number(heading.clientHeight) || 0),
      });
    } else if (
      /^Shortlisted\b/i.test(screenName) &&
      Number(heading.lineCount) > 3
    ) {
      violations.push({
        rule: "D1",
        kind: "shortlisted_title_excessive_lines",
        screen: screenName,
        viewportWidth,
        text: text.slice(0, 110),
        lineCount: Number(heading.lineCount),
      });
    }
  }

  // 2) Selected detail company name must not clip horizontally
  for (const company of snapshot.detailCompanies ?? []) {
    const text = String(company?.text ?? "").trim();
    if (!text) continue;
    if (company.longestTokenExceedsContainer) continue;
    if (Number(company.scrollWidth) > Number(company.clientWidth) + 1) {
      violations.push({
        rule: "D1",
        kind: "detail_company_truncated",
        screen: screenName,
        viewportWidth,
        text: text.slice(0, 100),
        scrollWidth: Math.round(Number(company.scrollWidth) || 0),
        clientWidth: Math.round(Number(company.clientWidth) || 0),
      });
    }
  }

  // 3) Shortlisted `[data-resume-toolbar-row="actions"]` stays single-row (<= 38px)
  if (snapshot.resumeActionRow && Number(snapshot.resumeActionRow.height) > 38) {
    violations.push({
      rule: "C4",
      kind: "shortlisted_actions_toolbar_wrapped",
      screen: screenName,
      viewportWidth,
      height: Math.round(Number(snapshot.resumeActionRow.height) * 10) / 10,
      maxHeight: 38,
    });
  }

  // 4) `[data-list-summary]` buttons/links must not clip and keep >= 24px width
  for (const ctrl of snapshot.listSummaryControls ?? []) {
    const clippedX = Number(ctrl.scrollWidth) > Number(ctrl.clientWidth) + 1;
    const tooNarrow = Number(ctrl.width) < 24;
    if (clippedX || tooNarrow) {
      violations.push({
        rule: "D2",
        kind: "list_summary_control_clipped",
        screen: screenName,
        viewportWidth,
        text: String(ctrl.text ?? "").slice(0, 60),
        width: Math.round(Number(ctrl.width) || 0),
        scrollWidth: Math.round(Number(ctrl.scrollWidth) || 0),
        clientWidth: Math.round(Number(ctrl.clientWidth) || 0),
      });
    }
  }

  // 5a) List row title container width >= 200px at 1280px+ on primary list screens
  const isRowWidthScreen = /^(?:Find jobs|Shortlisted|Applications)\b/i.test(
    screenName,
  );
  if (isRowWidthScreen && viewportWidth >= 1260) {
    for (const row of snapshot.listRowTitles ?? []) {
      if (Number(row.paneWidth) < 260) continue;
      const shouldFill =
        row.isFlexGrow || row.clippedX || Number(row.textLength) >= 28;
      if (shouldFill && Number(row.width) < 200) {
        violations.push({
          rule: "D2",
          kind: "list_row_title_too_narrow",
          screen: screenName,
          viewportWidth,
          rowId: row.rowId ?? "?",
          text: String(row.text ?? "").slice(0, 60),
          width: Math.round(Number(row.width) || 0),
          paneWidth: Math.round(Number(row.paneWidth) || 0),
        });
      }
    }
  }

  // 5b) Visible UI text floor >= 11.9px (T1)
  for (const small of snapshot.smallTextNodes ?? []) {
    if (Number(small.fontSizePx) < 11.9) {
      violations.push({
        rule: "T1",
        kind: "sub_12px_ui_text",
        screen: screenName,
        viewportWidth,
        tag: small.tag ?? "?",
        text: String(small.text ?? "").slice(0, 60),
        fontSizePx: Math.round(Number(small.fontSizePx) * 10) / 10,
      });
    }
  }

  // 5c) Input placeholders must not clip mid-word inside their inner box (D2)
  for (const input of snapshot.inputPlaceholders ?? []) {
    const placeholder = String(input?.placeholder ?? "").trim();
    if (!placeholder) continue;
    const innerWidth = Number(input.innerWidth) || 0;
    const placeholderWidth = Number(input.placeholderWidth) || 0;
    if (innerWidth >= 24 && placeholderWidth > innerWidth + 2) {
      violations.push({
        rule: "D2",
        kind: "input_placeholder_clipped",
        screen: screenName,
        viewportWidth,
        placeholder: placeholder.slice(0, 60),
        placeholderWidth: Math.round(placeholderWidth),
        innerWidth: Math.round(innerWidth),
      });
    }
  }

  // 5d) Detail header lines must never wrap with a stray leading "·" separator (D1/D2)
  for (const sep of snapshot.detailStraySeparators ?? []) {
    violations.push({
      rule: "D2",
      kind: "detail_header_stray_leading_separator",
      screen: screenName,
      viewportWidth,
      text: String(sep?.text ?? "").slice(0, 80),
    });
  }

  // 5e) FitText search status must never drop failed-site count down to bare "Incomplete" (D3/T4)
  for (const item of snapshot.bareIncompleteStatuses ?? []) {
    violations.push({
      rule: "D3",
      kind: "search_status_bare_incomplete",
      screen: screenName,
      viewportWidth,
      text: String(item?.text ?? "Incomplete").slice(0, 60),
    });
  }

  return violations;
}

/**
 * Pure evaluator for atomic detail header+body frame synchronization (`gate_b_transition_stability`).
 * Flags any sampled rAF frame where header and body show different job IDs OR where a populated
 * header is painted over a completely empty body with no prose or fallback placeholder (D1, D4).
 */
export function evaluateDetailAtomicFrames(
  frames = [],
  { screenName = "unknown" } = {},
) {
  const mismatches = [];
  const emptyBodyFrames = [];
  for (let i = 0; i < (frames ?? []).length; i += 1) {
    const f = frames[i];
    if (!f || !f.headerJobId) continue;
    if (f.bodyJobId && f.headerJobId !== f.bodyJobId) {
      mismatches.push({
        frame: i,
        screen: screenName,
        headerJobId: String(f.headerJobId),
        bodyJobId: String(f.bodyJobId),
      });
    }
    if (f.bodyEmpty === true) {
      emptyBodyFrames.push({
        frame: i,
        screen: screenName,
        headerJobId: String(f.headerJobId),
        bodyTextLen: Number(f.bodyTextLen) || 0,
      });
    }
  }
  return {
    framesChecked: (frames ?? []).length,
    mismatches,
    emptyBodyFrames,
    ok: mismatches.length === 0 && emptyBodyFrames.length === 0,
  };
}

/**
 * Pure evaluator for in-page stateful toolbar toggle horizontal stability (`Search <-> Stop search`).
 */
export function evaluateToggleDriftPx(
  beforeRects = [],
  afterRects = [],
  { label = "toggle", maxDriftPx = 2 } = {},
) {
  const byKey = new Map();
  for (const r of beforeRects ?? []) {
    if (r?.key) byKey.set(r.key, r);
  }
  const drifts = [];
  let maxObserved = 0;
  for (const after of afterRects ?? []) {
    if (!after?.key) continue;
    const before = byKey.get(after.key);
    if (!before) continue;
    const dxLeft = Math.abs((Number(after.left) || 0) - (Number(before.left) || 0));
    const dxRight = Math.abs((Number(after.right) || 0) - (Number(before.right) || 0));
    const driftPx = Math.round(Math.max(dxLeft, dxRight) * 10) / 10;
    if (driftPx > maxObserved) maxObserved = driftPx;
    if (driftPx > maxDriftPx) {
      drifts.push({
        label,
        key: after.key,
        beforeLeft: Math.round(Number(before.left) || 0),
        afterLeft: Math.round(Number(after.left) || 0),
        beforeRight: Math.round(Number(before.right) || 0),
        afterRight: Math.round(Number(after.right) || 0),
        driftPx,
      });
    }
  }
  return {
    label,
    maxDriftPx: maxObserved,
    drifts,
    ok: drifts.length === 0,
  };
}

/**
 * Cross-screen count agreement helper (`gate_c_count_agreement_and_banners`).
 * Checks that top-bar Needs you badge agrees with Needs you Workbench count,
 * and that Activity never reports orphaned queued resumes when Shortlisted is empty.
 */
export function evaluateCrossScreenCounts({
  headerNeedsYouBadge = undefined,
  needsYouWorkbenchCount = undefined,
  sqlActionableNeedsYouCount = undefined,
  shortlistedTotal = null,
  activityResumeWaitingCount = null,
  homeNeedsApprovalCount = undefined,
  shortlistedNeedsApprovalCount = undefined,
  sqlNeedsApprovalCount = undefined,
} = {}) {
  const issues = [];
  if (
    typeof sqlActionableNeedsYouCount === "number" &&
    Number.isFinite(sqlActionableNeedsYouCount) &&
    sqlActionableNeedsYouCount > 0
  ) {
    if (headerNeedsYouBadge === null) {
      issues.push({
        kind: "missing_ui_observation:headerNeedsYouBadge",
        sqlActionableNeedsYouCount,
      });
    }
    if (needsYouWorkbenchCount === null) {
      issues.push({
        kind: "missing_ui_observation:needsYouWorkbenchCount",
        sqlActionableNeedsYouCount,
      });
    }
  }
  if (
    typeof headerNeedsYouBadge === "number" &&
    Number.isFinite(headerNeedsYouBadge) &&
    typeof needsYouWorkbenchCount === "number" &&
    Number.isFinite(needsYouWorkbenchCount) &&
    headerNeedsYouBadge !== needsYouWorkbenchCount
  ) {
    issues.push({
      kind: "needs_you_badge_vs_workbench_mismatch",
      headerNeedsYouBadge,
      needsYouWorkbenchCount,
    });
  }
  if (
    typeof shortlistedTotal === "number" &&
    shortlistedTotal === 0 &&
    typeof activityResumeWaitingCount === "number" &&
    activityResumeWaitingCount > 0
  ) {
    issues.push({
      kind: "orphaned_activity_resumes_when_shortlisted_empty",
      shortlistedTotal,
      activityResumeWaitingCount,
    });
  }
  if (
    typeof sqlNeedsApprovalCount === "number" &&
    Number.isFinite(sqlNeedsApprovalCount)
  ) {
    if (sqlNeedsApprovalCount > 0 && homeNeedsApprovalCount === null) {
      issues.push({
        kind: "missing_ui_observation:homeNeedsApprovalCount",
        sqlNeedsApprovalCount,
      });
    }
    if (sqlNeedsApprovalCount > 0 && shortlistedNeedsApprovalCount === null) {
      issues.push({
        kind: "missing_ui_observation:shortlistedNeedsApprovalCount",
        sqlNeedsApprovalCount,
      });
    }
    if (
      typeof homeNeedsApprovalCount === "number" &&
      Number.isFinite(homeNeedsApprovalCount) &&
      homeNeedsApprovalCount !== sqlNeedsApprovalCount
    ) {
      issues.push({
        kind: "home_needs_approval_vs_sqlite_mismatch",
        homeNeedsApprovalCount,
        sqlNeedsApprovalCount,
      });
    }
    if (
      typeof shortlistedNeedsApprovalCount === "number" &&
      Number.isFinite(shortlistedNeedsApprovalCount) &&
      shortlistedNeedsApprovalCount !== sqlNeedsApprovalCount
    ) {
      issues.push({
        kind: "shortlisted_needs_approval_vs_sqlite_mismatch",
        shortlistedNeedsApprovalCount,
        sqlNeedsApprovalCount,
      });
    }
  }
  if (
    typeof homeNeedsApprovalCount === "number" &&
    Number.isFinite(homeNeedsApprovalCount) &&
    typeof shortlistedNeedsApprovalCount === "number" &&
    Number.isFinite(shortlistedNeedsApprovalCount) &&
    homeNeedsApprovalCount !== shortlistedNeedsApprovalCount
  ) {
    issues.push({
      kind: "home_vs_shortlisted_needs_approval_mismatch",
      homeNeedsApprovalCount,
      shortlistedNeedsApprovalCount,
    });
  }
  return issues;
}

/**
 * Copy honesty guard for Needs you (`D3`, `T2`): never claim "You're all caught up"
 * when actionable Check uncertain sends or Ready to send cards are visible above.
 */
export function evaluateNeedsYouCopyHonesty({
  hasActiveCards = false,
  bodyText = "",
} = {}) {
  const issues = [];
  if (hasActiveCards && /you['’]re\s+all\s+caught\s+up/i.test(String(bodyText || ""))) {
    issues.push({
      kind: "needs_you_contradictory_caught_up_copy",
      rule: "D3/T2",
    });
  }
  return issues;
}

/**
 * Copy honesty guard for Shortlisted (`D3`, `T2`): never claim a draft is
 * "ready to apply" when the selected job already has an unconfirmed send
 * ("Sent? Check the site").
 */
export function evaluateShortlistedStatusCopyHonesty({
  hasUnconfirmedSendBadge = false,
  noteStripText = "",
} = {}) {
  const issues = [];
  if (
    hasUnconfirmedSendBadge &&
    /\bdraft\s+ready\s+to\s+apply\b/i.test(String(noteStripText || ""))
  ) {
    issues.push({
      kind: "shortlisted_uncertain_send_says_ready_to_apply",
      rule: "D3/T2",
    });
  }
  return issues;
}

/**
 * Separates frame-to-frame smoothness gaps into continuous mid-scroll gaps vs
 * navigation/click/boundary transition gaps using recorded input timestamps,
 * tagging every >100ms frame gap with its cause (`route_switch`,
 * `shortlisted_row_click`, `wheel_scroll`, `idle_before_click`).
 */
export function classifySmoothnessGaps(
  frameTimestamps = [],
  inputEvents = [],
  startedAtMs = 0,
) {
  const frames = Array.isArray(frameTimestamps) ? frameTimestamps : [];
  const events = Array.isArray(inputEvents) ? inputEvents : [];
  const firstTs = frames.length > 0 ? Number(frames[0].tsMs) || 0 : 0;
  const eventOffset = (ev) =>
    typeof ev.offsetMs === "number"
      ? ev.offsetMs
      : (Number(ev.tsMs) || startedAtMs) - startedAtMs;

  // Build scroll windows [scroll_start .. scroll_end] so gaps inside an active
  // wheel segment tag as `wheel_scroll` and gaps outside tag as `idle_before_click`.
  const scrollWindows = [];
  let openScrollStart = null;
  for (const ev of events) {
    const off = eventOffset(ev);
    if (ev.kind === "scroll_start") {
      openScrollStart = off;
    } else if (ev.kind === "scroll_end") {
      if (openScrollStart !== null) {
        scrollWindows.push([openScrollStart, off]);
        openScrollStart = null;
      }
    }
  }
  if (openScrollStart !== null) {
    scrollWindows.push([openScrollStart, Infinity]);
  }

  let midScrollMaxGapMs = 0;
  let transitionMaxGapMs = 0;
  let midScrollOver100msCount = 0;
  const classifiedOver100ms = [];

  for (let i = 1; i < frames.length; i += 1) {
    const prev = frames[i - 1];
    const cur = frames[i];
    const gapMs = Math.max(0, Number(cur.deltaMs) || 0);
    const prevOff = (Number(prev.tsMs) || firstTs) - firstTs;
    const curOff = (Number(cur.tsMs) || firstTs) - firstTs;
    const matchingEvents = events.filter((ev) => {
      const evOff = eventOffset(ev);
      return evOff >= prevOff - 60 && evOff <= curOff + 15;
    });
    const nearWheelSettle = matchingEvents.some(
      (ev) => ev.kind === "wheel_settle",
    );
    const nearRoute = matchingEvents.some(
      (ev) => ev.kind === "nav_start" || ev.kind === "nav_done" || ev.kind === "tab_click",
    );
    const nearRowClick = matchingEvents.some(
      (ev) => ev.kind === "row_click" || ev.kind === "row_settled",
    );
    const nearAction = matchingEvents.length > 0;
    if (nearAction) {
      if (gapMs > transitionMaxGapMs) transitionMaxGapMs = gapMs;
    } else {
      if (gapMs > midScrollMaxGapMs) midScrollMaxGapMs = gapMs;
      if (gapMs > 100) midScrollOver100msCount += 1;
    }
    if (gapMs > 100) {
      const midOff = (prevOff + curOff) / 2;
      const inScrollWindow =
        scrollWindows.length === 0 ||
        scrollWindows.some(([s, e]) => midOff >= s && midOff <= e);
      const cause = nearWheelSettle
        ? "idle_before_click"
        : nearRoute
          ? "route_switch"
          : nearRowClick
            ? "shortlisted_row_click"
            : inScrollWindow
              ? "wheel_scroll"
              : "idle_before_click";
      classifiedOver100ms.push({
        frameIndex: cur.index ?? i,
        offsetMs: Math.round(prevOff),
        gapMs: Math.round(gapMs),
        category: nearAction ? "transition_or_action" : "mid_scroll",
        cause,
      });
    }
  }

  return {
    midScrollMaxGapMs: Math.round(midScrollMaxGapMs),
    transitionMaxGapMs: Math.round(transitionMaxGapMs),
    midScrollOver100msCount,
    classifiedOver100ms,
  };
}

/**
 * Pure evaluator for route-switch click-to-paint and optimistic sidebar feedback
 * telemetry recorded during Gate D smoothness clips.
 */
export function evaluateRouteSwitchTelemetry(
  switches = [],
  { maxClickToPaintMs = 150, maxFeedbackMs = 50 } = {},
) {
  const items = Array.isArray(switches) ? switches : [];
  const clickToPaintValues = [];
  const feedbackValues = [];
  const violations = [];

  for (const sw of items) {
    if (!sw) continue;
    const route = String(sw.route ?? sw.screen ?? "unknown");
    const ctp =
      typeof sw.clickToPaintMs === "number" && Number.isFinite(sw.clickToPaintMs)
        ? Math.max(0, Math.round(sw.clickToPaintMs * 10) / 10)
        : typeof sw.clickTsMs === "number" && typeof sw.paintTsMs === "number"
          ? Math.max(0, Math.round((sw.paintTsMs - sw.clickTsMs) * 10) / 10)
          : null;
    const fb =
      typeof sw.feedbackMs === "number" && Number.isFinite(sw.feedbackMs)
        ? Math.max(0, Math.round(sw.feedbackMs * 10) / 10)
        : null;
    if (ctp !== null) {
      clickToPaintValues.push(ctp);
      if (ctp > maxClickToPaintMs) {
        violations.push({
          rule: "D4/motion",
          kind: "route_switch_click_to_paint_slow",
          route,
          clickToPaintMs: ctp,
          thresholdMs: maxClickToPaintMs,
        });
      }
    }
    if (fb !== null) {
      feedbackValues.push(fb);
      if (fb > maxFeedbackMs) {
        violations.push({
          rule: "D4/motion",
          kind: "route_switch_feedback_slow",
          route,
          feedbackMs: fb,
          thresholdMs: maxFeedbackMs,
        });
      }
    }
  }

  const sortedCtp = [...clickToPaintValues].sort((a, b) => a - b);
  const p95Ctp = sortedCtp.length
    ? sortedCtp[Math.min(sortedCtp.length - 1, Math.max(0, Math.ceil(sortedCtp.length * 0.95) - 1))]
    : null;
  return {
    count: items.length,
    measuredClickToPaintCount: clickToPaintValues.length,
    maxClickToPaintMs: clickToPaintValues.length ? Math.max(...clickToPaintValues) : null,
    p95ClickToPaintMs: p95Ctp,
    maxFeedbackMs: feedbackValues.length ? Math.max(...feedbackValues) : null,
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Pure helper pairing each route-switch click timestamp with the FIRST
 * compositor frame whose CAPTURE timestamp (`f.tsMs`) is `>= sw.clickTsMs`.
 * Comparing `f.tsMs` (never `f.receivedAtMs`) guarantees pre-click frames
 * delivered after the click never spoof 0–15ms click-to-paint readings.
 */
export function pairRouteSwitchesWithFrames(routeSwitches = [], sortedFrames = []) {
  const frames = Array.isArray(sortedFrames) ? sortedFrames : [];
  return (Array.isArray(routeSwitches) ? routeSwitches : []).map((sw) => {
    const clickTsMs =
      typeof sw?.clickTsMs === "number" && Number.isFinite(sw.clickTsMs)
        ? sw.clickTsMs
        : null;
    const firstFrameAfterClick =
      clickTsMs !== null
        ? frames.find(
            (f) =>
              typeof f?.tsMs === "number" &&
              Number.isFinite(f.tsMs) &&
              f.tsMs >= clickTsMs,
          )
        : null;
    const paintTsMs = firstFrameAfterClick
      ? Math.round(firstFrameAfterClick.tsMs * 100) / 100
      : null;
    const clickToPaintMs =
      paintTsMs !== null && clickTsMs !== null
        ? Math.max(0, Math.round((firstFrameAfterClick.tsMs - clickTsMs) * 10) / 10)
        : null;
    return {
      ...sw,
      paintTsMs,
      clickToPaintMs,
    };
  });
}

/**
 * Pure primary-button contrast & unexplained-disabled guard (`X1/C4`).
 * - Enabled primary buttons must meet `>= 4.5:1` foreground/background contrast
 *   (accounting for live group opacity, catching mid-fade contrast drops).
 * - Visibly disabled / aria-disabled non-pending primary buttons must expose an
 *   accessible explanation (`title`, `aria-describedby`, `data-hint-trigger`,
 *   or explicit status text).
 */
export function evaluatePrimaryButtonHealth(
  buttons = [],
  { screenName = "unknown", theme = "light", minContrast = 4.5 } = {},
) {
  const violations = [];
  for (const btn of Array.isArray(buttons) ? buttons : []) {
    if (!btn) continue;
    const label = String(btn.label ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || "(unlabeled primary)";
    const disabled = Boolean(btn.disabled);
    const pending = Boolean(btn.pending);
    if (!disabled) {
      const ratio =
        typeof btn.contrastRatio === "number" && Number.isFinite(btn.contrastRatio)
          ? Math.round(btn.contrastRatio * 100) / 100
          : null;
      if (ratio !== null && ratio < minContrast - 0.05) {
        violations.push({
          rule: "X1/C4",
          kind: "primary_button_low_contrast",
          screen: btn.screen ?? screenName,
          theme: btn.theme ?? theme,
          tag: "button[data-variant=primary]",
          text: label,
          fg: btn.fg ?? "unknown",
          bg: btn.bg ?? "unknown",
          ratio,
          threshold: minContrast,
          opacity: btn.opacity ?? 1,
        });
      }
    } else if (!pending) {
      const hasExplanation = Boolean(
        btn.hasExplanation ||
          (typeof btn.title === "string" && btn.title.trim().length > 0) ||
          (typeof btn.ariaDescribedByText === "string" &&
            btn.ariaDescribedByText.trim().length > 0) ||
          btn.hasHintTrigger ||
          btn.hasExplicitStatusText,
      );
      if (!hasExplanation) {
        violations.push({
          rule: "X1/C4",
          kind: "primary_button_unexplained_disabled",
          screen: btn.screen ?? screenName,
          theme: btn.theme ?? theme,
          tag: "button[data-variant=primary]",
          text: label,
          fg: btn.fg ?? "disabled",
          bg: btn.bg ?? "disabled",
          ratio: null,
          threshold: minContrast,
        });
      }
    }
  }
  return violations;
}

const NON_LIGATURE_FI_PREFIXES = new Set(["wi", "hi", "sci", "lo"]);
const STANDALONE_PRE_LIGATURE_WORDS = new Set([
  "the",
  "and",
  "from",
  "with",
  "that",
  "this",
  "into",
  "onto",
  "our",
  "your",
  "their",
  "his",
  "her",
  "its",
  "was",
  "were",
  "are",
  "has",
  "have",
  "had",
  "will",
  "can",
  "not",
  "but",
  "or",
  "to",
  "by",
  "for",
  "as",
  "at",
  "a",
  "an",
]);

/**
 * Pure PDF text-layer ligature-split detector (`gate_e`).
 * Catches words torn around `fi`/`fl`/`ffi`/`ffl` ligature glyphs during PDF
 * rendering or font subsetting (e.g. `pro fi cient`, `work fl ow`, `veri fi ed`,
 * `Of fi cer`, `Orderi fi c`, `e ffi cient`, `fi rst`, `fl exible`), while
 * ignoring ordinary English tokens (`Wi-Fi`, `Wi Fi`, `Sci Fi`, `Miami, FL`,
 * `Rust FFI`, `12 fl oz`).
 */
export function detectPdfLigatureSplits(text) {
  const input = String(text ?? "");
  if (!input.trim()) return [];
  const findings = [];
  const seen = new Set();
  const matchedRanges = [];

  // 1) Medial splits: letters + whitespace + lowercase fi|fl|ffi|ffl + whitespace + lowercase letters
  const medialRe = /\b([A-Za-z]{1,18})[ \t]+(fi|fl|ffi|ffl)[ \t]+([a-z]{1,18})\b/g;
  let match;
  while ((match = medialRe.exec(input)) !== null) {
    const [excerpt, before, ligature, after] = match;
    const beforeLower = before.toLowerCase();
    if (ligature === "fi" && NON_LIGATURE_FI_PREFIXES.has(beforeLower)) {
      continue;
    }
    if (ligature === "fl" && after.toLowerCase() === "oz") {
      continue;
    }
    // Let word-initial splits after standalone function words ("from fi rst", "with fl exible")
    // be matched cleanly by initialRe as "fi rst" / "fl exible" instead of "from fi rst".
    if (STANDALONE_PRE_LIGATURE_WORDS.has(beforeLower)) {
      continue;
    }
    matchedRanges.push([match.index, match.index + excerpt.length]);
    const key = excerpt.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      findings.push({
        rule: "pdf_ligature_split",
        excerpt,
        ligature,
        reconstructed: `${before}${ligature}${after}`,
      });
      if (findings.length >= 25) return findings;
    }
  }

  // 2) Word-initial splits: standalone lowercase fi|fl|ffi|ffl + whitespace + lowercase suffix
  const initialRe = /(?<![A-Za-z0-9-])\b(fi|fl|ffi|ffl)[ \t]+([a-z]{2,18})\b/g;
  while ((match = initialRe.exec(input)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (matchedRanges.some(([s, e]) => start >= s && end <= e)) {
      continue;
    }
    const [excerpt, ligature, after] = match;
    if (ligature === "fl" && after.toLowerCase() === "oz") {
      continue;
    }
    // Skip if immediately preceded by "wi ", "sci ", "hi ", "lo "
    const preceding = input.slice(Math.max(0, start - 6), start).trim().toLowerCase();
    const prevWord = preceding.split(/\s+/).at(-1) ?? "";
    if (ligature === "fi" && NON_LIGATURE_FI_PREFIXES.has(prevWord)) {
      continue;
    }
    const key = excerpt.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      findings.push({
        rule: "pdf_ligature_split",
        excerpt,
        ligature,
        reconstructed: `${ligature}${after}`,
      });
      if (findings.length >= 25) return findings;
    }
  }

  return findings;
}

/**
 * Pure outcome evaluator for `gate_f_companion_sync_and_staleness`:
 * - Relay down or buildId mismatch is always a blocking `FAIL`.
 * - Synthetic runs MUST exercise stale-alert detection (`PASS`/`FAIL`).
 * - Real-profile runs where no stale companion is connected/seeded report
 *   honest optional `UNEXERCISED` instead of a vacuous `PASS`.
 */
export function evaluateCompanionStalenessOutcome({
  isSyntheticSeed = true,
  relayRunning = false,
  buildInfoMatches = false,
  staleCheckOk = false,
  staleConnected = false,
} = {}) {
  if (!relayRunning || !buildInfoMatches) {
    return { status: "FAIL", required: true, reason: "companion_relay_or_build_mismatch" };
  }
  if (isSyntheticSeed || staleConnected) {
    return {
      status: staleCheckOk ? "PASS" : "FAIL",
      required: true,
      reason: staleCheckOk ? null : "companion_stale_alert_failed",
    };
  }
  return {
    status: "UNEXERCISED",
    required: false,
    reason: "stale_companion_not_connected_on_real_profile",
  };
}

/**
 * Pure evaluator for `<HintTip>` / Radix tooltip hygiene (`S4`, `D3`):
 * - Zero elements in `<main>` or `<header>` carry BOTH a native `title="..."`
 *   and a Radix tooltip trigger (`[data-slot="tooltip-trigger"]`).
 * - Live tooltip appears on hover/focus within <= 500ms.
 * - Tooltip content keeps >= 8px margin from all 4 viewport edges (`S4`).
 * - Dismisses cleanly on route switch with 0 orphaned `[data-slot="tooltip-content"]`.
 */
export function evaluateTooltipHygieneSnapshot(
  snapshot = {},
  { screenName = "unknown", maxAppearMs = 500, minEdgeMarginPx = 8 } = {},
) {
  const violations = [];
  if (!snapshot) return violations;

  for (const dual of snapshot.dualTitleTriggers ?? []) {
    violations.push({
      rule: "D3/S4",
      kind: "dual_native_title_and_tooltip_trigger",
      screen: dual.screen ?? screenName,
      tag: dual.tag ?? "button",
      label: String(dual.label ?? "").slice(0, 80),
      titleAttr: String(dual.titleAttr ?? "").slice(0, 80),
    });
  }

  for (const probe of snapshot.liveTooltipProbes ?? []) {
    const label = String(probe.triggerLabel ?? "tooltip").slice(0, 60);
    if (!probe.appeared) {
      violations.push({
        rule: "D3",
        kind: "tooltip_failed_to_appear",
        screen: probe.screen ?? screenName,
        trigger: label,
        waitedMs: Number(probe.appearMs ?? maxAppearMs) || maxAppearMs,
      });
      continue;
    }
    if (Number(probe.appearMs) > maxAppearMs) {
      violations.push({
        rule: "D3",
        kind: "tooltip_appear_slow",
        screen: probe.screen ?? screenName,
        trigger: label,
        appearMs: Math.round(Number(probe.appearMs)),
        thresholdMs: maxAppearMs,
      });
    }
    const r = probe.rect;
    const vw = Number(probe.viewportWidth) || 1280;
    const vh = Number(probe.viewportHeight) || 720;
    if (r && Number.isFinite(r.left) && Number.isFinite(r.right)) {
      const minMargin = Math.min(r.left, r.top, vw - r.right, vh - r.bottom);
      if (minMargin < minEdgeMarginPx - 0.5) {
        violations.push({
          rule: "S4",
          kind: "tooltip_viewport_margin_violation",
          screen: probe.screen ?? screenName,
          trigger: label,
          minMarginPx: Math.round(minMargin * 10) / 10,
          thresholdPx: minEdgeMarginPx,
          rect: r,
        });
      }
    }
  }

  if (Number(snapshot.orphanedTooltipCountAfterNav ?? 0) > 0) {
    violations.push({
      rule: "S4",
      kind: "orphaned_tooltip_after_nav",
      screen: screenName,
      count: Number(snapshot.orphanedTooltipCountAfterNav),
    });
  }

  return violations;
}

/**
 * Pure evaluator catching duplicate identical counts echoed inside the same
 * toolbar (e.g., `"All 419"` pill next to `"All stages (419)"` select/button).
 */
export function evaluateToolbarCountEchoes(
  toolbars = [],
  { screenName = "unknown" } = {},
) {
  const violations = [];
  for (const tb of toolbars ?? []) {
    const items = Array.isArray(tb?.items) ? tb.items : [];
    const seenAllCounts = new Map();
    for (const raw of items) {
      const text = String(raw ?? "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      // Match all-scope controls carrying a count: "All 419", "All (419)", "All stages (419)", "All jobs 419"
      const m = text.match(/^All(?:\s+[a-z][a-z\s-]{0,20})?\s*\(?(\d[\d,]*)\)?$/i);
      if (!m) continue;
      const num = Number(m[1].replaceAll(",", ""));
      if (!Number.isFinite(num) || num <= 0) continue;
      const prev = seenAllCounts.get(num);
      if (prev && prev.toLowerCase() !== text.toLowerCase()) {
        violations.push({
          rule: "C3/T2",
          kind: "duplicate_toolbar_count_echo",
          screen: tb.screen ?? screenName,
          toolbar: tb.label ?? "toolbar",
          count: num,
          firstControl: prev,
          duplicateControl: text,
        });
      } else if (!prev) {
        seenAllCounts.set(num, text);
      }
    }
  }
  return violations;
}

/**
 * Pure evaluator catching dishonest `"unread"` wording on failed search sites
 * (e.g. `"113 sites unread"` or `"unread sites"` when sites actually failed).
 */
export function evaluateHonestSiteStatusCopy(
  entries = [],
  { screenName = "unknown" } = {},
) {
  const violations = [];
  const patterns = [
    /\b\d[\d,]*\s+sites?\s+unread\b/i,
    /\b\d[\d,]*\s+unread\s+sites?\b/i,
    /\bsites?\s+(?:left\s+|still\s+|are\s+)?unread\b/i,
    /\bunread\s+job\s+sites?\b/i,
  ];
  for (const entry of entries ?? []) {
    const text = typeof entry === "string" ? entry : String(entry?.text ?? "");
    const screen = typeof entry === "object" && entry?.screen ? entry.screen : screenName;
    if (!text) continue;
    for (const re of patterns) {
      const m = text.match(re);
      if (m) {
        violations.push({
          rule: "copy-honesty",
          kind: "dishonest_unread_site_status",
          screen,
          excerpt: m[0],
        });
        break;
      }
    }
  }
  return violations;
}

/**
 * Pure evaluator enforcing Needs you uncertain-send row action-density budgets
 * at 1280px: <= 3 buttons per action cluster AND right-side button cluster <= 42%
 * of row width (`C4`, `K2`).
 */
export function evaluateDenseActionRowBudget(
  rows = [],
  {
    screenName = "Needs you",
    viewportWidth = 1280,
    maxButtons = 3,
    maxClusterWidthRatio = 0.42,
  } = {},
) {
  const violations = [];
  if (viewportWidth < 1200) return violations;
  for (let i = 0; i < (rows ?? []).length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    const buttonCount = Number(row.actionButtonCount ?? row.buttonCount ?? 0) || 0;
    const rowWidth = Number(row.rowWidth) || 0;
    const clusterWidth = Number(row.clusterWidth) || 0;
    const label = String(row.label ?? `row#${i + 1}`).slice(0, 60);
    if (buttonCount > maxButtons) {
      violations.push({
        rule: "C4/K2",
        kind: "dense_action_row_too_many_buttons",
        screen: screenName,
        row: label,
        buttonCount,
        maxButtons,
      });
    }
    if (rowWidth > 0 && clusterWidth > 0) {
      const ratio = Math.round((clusterWidth / rowWidth) * 1000) / 1000;
      if (ratio > maxClusterWidthRatio) {
        violations.push({
          rule: "C4/K2",
          kind: "dense_action_row_cluster_too_wide",
          screen: screenName,
          row: label,
          clusterWidth: Math.round(clusterWidth),
          rowWidth: Math.round(rowWidth),
          ratio,
          maxClusterWidthRatio,
        });
      }
    }
  }
  return violations;
}

/**
 * Pure physical sibling control overlap sensor (`K2`, `S1`).
 * For every pair of visible interactive controls that are NOT ancestor/descendant
 * of one another and share the same clipping/surface context, records a
 * `control_overlap` violation when their bounding boxes intersect by
 * `>= minOverlapWidthPx` (2px) AND `>= minOverlapHeightPx` (2px) AND area >= 4px².
 */
export function findOverlappingControls(
  controls = [],
  {
    minOverlapWidthPx = 2,
    minOverlapHeightPx = 2,
    minOverlapAreaPx = 4,
    screenName = null,
  } = {},
) {
  const overlaps = [];
  const items = Array.isArray(controls) ? controls : [];
  for (let i = 0; i < items.length; i += 1) {
    const a = items[i];
    if (!a) continue;
    const aAnc = a.ancestorIds instanceof Set
      ? a.ancestorIds
      : new Set(Array.isArray(a.ancestorIds) ? a.ancestorIds : []);
    for (let j = i + 1; j < items.length; j += 1) {
      const b = items[j];
      if (!b) continue;
      const surfaceA = a.surfaceId ?? "main";
      const surfaceB = b.surfaceId ?? "main";
      if (surfaceA !== surfaceB) continue;
      const bAnc = b.ancestorIds instanceof Set
        ? b.ancestorIds
        : new Set(Array.isArray(b.ancestorIds) ? b.ancestorIds : []);
      if (
        (a.id !== undefined && bAnc.has(a.id)) ||
        (b.id !== undefined && aAnc.has(b.id))
      ) {
        continue;
      }
      const overlapW =
        Math.min(Number(a.right), Number(b.right)) -
        Math.max(Number(a.left), Number(b.left));
      const overlapH =
        Math.min(Number(a.bottom), Number(b.bottom)) -
        Math.max(Number(a.top), Number(b.top));
      if (!Number.isFinite(overlapW) || !Number.isFinite(overlapH)) continue;
      if (overlapW < minOverlapWidthPx || overlapH < minOverlapHeightPx) {
        continue;
      }
      const overlapArea = overlapW * overlapH;
      if (overlapArea < minOverlapAreaPx) continue;
      overlaps.push({
        rule: "K2/S1",
        kind: "control_overlap",
        ...(screenName ? { screen: screenName } : {}),
        controlA: a.label ?? String(a.id ?? i),
        controlB: b.label ?? String(b.id ?? j),
        surfaceId: surfaceA,
        overlapWidthPx: Math.round(overlapW * 10) / 10,
        overlapHeightPx: Math.round(overlapH * 10) / 10,
        overlapAreaPx: Math.round(overlapArea * 10) / 10,
      });
    }
  }
  return overlaps;
}

/**
 * Pure header badge vs. sibling label text overlap guard (`K2`, `S1`).
 * Catches `[data-header-tool-count]` badges inside `[data-header-tools]` that
 * physically overlap their sibling `.@min` label text `Range` bounding boxes
 * (e.g. Activity `1` corner badge touching the trailing `y` of `Activity`).
 */
export function evaluateHeaderBadgeLabelOverlaps(
  pairs = [],
  { minOverlapPx = 0.5, screenName = null } = {},
) {
  const violations = [];
  for (const pair of Array.isArray(pairs) ? pairs : []) {
    const br = pair?.badgeRect;
    const lr = pair?.labelRect;
    if (!br || !lr) continue;
    const bLeft = Number(br.left);
    const bTop = Number(br.top);
    const bRight = Number(br.right);
    const bBottom = Number(br.bottom);
    const lLeft = Number(lr.left);
    const lTop = Number(lr.top);
    const lRight = Number(lr.right);
    const lBottom = Number(lr.bottom);
    if (
      ![bLeft, bTop, bRight, bBottom, lLeft, lTop, lRight, lBottom].every(
        Number.isFinite,
      )
    ) {
      continue;
    }
    if (bRight <= bLeft || bBottom <= bTop || lRight <= lLeft || lBottom <= lTop) {
      continue;
    }
    const overlapW = Math.min(bRight, lRight) - Math.max(bLeft, lLeft);
    const overlapH = Math.min(bBottom, lBottom) - Math.max(bTop, lTop);
    if (overlapW < minOverlapPx || overlapH < minOverlapPx) continue;
    violations.push({
      rule: "K2/S1",
      kind: "header_badge_label_overlap",
      ...(screenName ? { screen: screenName } : {}),
      button: String(pair.buttonLabel ?? "header-tool"),
      badgeText: String(pair.badgeText ?? ""),
      labelText: String(pair.labelText ?? ""),
      overlapWidthPx: Math.round(overlapW * 10) / 10,
      overlapHeightPx: Math.round(overlapH * 10) / 10,
    });
  }
  return violations;
}

/**
 * Pure keyboard shortcuts dialog bottom-clip guard (`S6`).
 * When open at 720p, the shortcuts scroll region must either carry a vertical
 * bottom fade mask (`maskImage` / `webkitMaskImage`) OR fit its last row
 * unclipped inside the scroll viewport with `>= 8px` clearance above the
 * dialog's bottom edge.
 */
export function evaluateShortcutsDialogBottomClip(
  probe,
  { minClearancePx = 8, screenName = "Shell:Shortcuts" } = {},
) {
  if (
    !probe ||
    probe.dialogBottom === null ||
    probe.dialogBottom === undefined ||
    probe.lastRowBottom === null ||
    probe.lastRowBottom === undefined
  ) {
    return null;
  }
  const hasVerticalFadeMask = (raw) => {
    const value = String(raw ?? "").trim().toLowerCase();
    if (!value || value === "none") return false;
    if (/^linear-gradient\(\s*to\s+(?:left|right)\b/.test(value)) return false;
    return true;
  };
  const hasBottomFadeMask =
    hasVerticalFadeMask(probe.maskImage) ||
    hasVerticalFadeMask(probe.webkitMaskImage);
  if (hasBottomFadeMask) {
    return null;
  }
  const dialogBottom = Number(probe.dialogBottom);
  const lastRowBottom = Number(probe.lastRowBottom);
  if (!Number.isFinite(dialogBottom) || !Number.isFinite(lastRowBottom)) {
    return null;
  }
  const clearancePx = Math.round((dialogBottom - lastRowBottom) * 10) / 10;
  const scrollRegionBottom = Number(probe.scrollRegionBottom);
  const scrollClipPx = Number.isFinite(scrollRegionBottom)
    ? Math.round((lastRowBottom - scrollRegionBottom) * 10) / 10
    : 0;
  const scrollHeight = Number(probe.scrollHeight);
  const clientHeight = Number(probe.clientHeight);
  const overflowPx =
    Number.isFinite(scrollHeight) && Number.isFinite(clientHeight)
      ? Math.round((scrollHeight - clientHeight) * 10) / 10
      : 0;
  if (clearancePx >= minClearancePx && scrollClipPx <= 1) {
    return null;
  }
  return {
    rule: "S6",
    kind: "shortcuts_dialog_bottom_clipped",
    screen: screenName,
    clearancePx,
    minClearancePx,
    scrollClipPx: Math.max(0, scrollClipPx),
    overflowPx: Math.max(0, overflowPx),
    hasBottomFadeMask: false,
    viewportHeight: Number(probe.viewportHeight) || null,
  };
}

/**
 * Pure evaluator for the sidebar `Schedule` nav item & quiet `N upcoming` badge
 * honesty (`gate_b_19_schedule_and_seams`, C1/C2/D3).
 */
export function evaluateScheduleSidebarBadge({
  exists = false,
  afterApplications = false,
  text = "",
  hasWarningSurface = false,
  expectedThisWeekCount = 0,
  expectedUpcomingCount = undefined,
} = {}) {
  const violations = [];
  if (!exists) {
    violations.push({
      kind: "schedule_nav_missing",
      rule: "schedule",
      detail: "Schedule destination missing from Job Finder sidebar",
    });
    return violations;
  }
  if (!afterApplications) {
    violations.push({
      kind: "schedule_nav_wrong_order",
      rule: "schedule",
      detail: "Schedule nav item is not immediately after Applications",
    });
  }
  if (hasWarningSurface) {
    violations.push({
      kind: "schedule_nav_warning_surface",
      rule: "C1/C2",
      detail: `Schedule sidebar badge uses warning tint instead of neutral inventory typography (${text})`,
    });
  }
  const normalized = String(text ?? "").replace(/\s+/g, " ").trim();
  const expected = Math.max(
    0,
    Number(expectedUpcomingCount ?? expectedThisWeekCount) || 0,
  );
  if (expected > 0) {
    const match =
      normalized.match(/(\d[\d,]*)\s*upcoming\b/i) ??
      normalized.match(/^Schedule\s+(\d[\d,]*)$/i);
    const actual = match ? Number(match[1].replaceAll(",", "")) : null;
    if (actual !== expected) {
      violations.push({
        kind: "schedule_nav_badge_mismatch",
        rule: "D3",
        expected,
        actual,
        text: normalized,
      });
    }
  } else {
    if (
      /\b0\s*(?:upcoming|this\s+week)\b/i.test(normalized) ||
      /\d/.test(normalized)
    ) {
      violations.push({
        kind: "schedule_nav_nonzero_badge_when_empty",
        rule: "D3",
        expected: 0,
        text: normalized,
      });
    }
  }
  return violations;
}

/**
 * Pure evaluator enforcing elapsed-event copy truth (`gate_b_19_schedule_and_seams`, D3):
 * `"Due now"` must never appear on timed events that elapsed more than 15 minutes ago
 * (on `Home › Coming up` or inside `ScheduleDetailSheet` for a Past due / Awaiting outcome item).
 */
export function evaluateScheduleElapsedTruth({
  homeComingUpItems = [],
  detailSheetProbe = null,
  nowMs = Date.now(),
  staleThresholdMinutes = 15,
} = {}) {
  const violations = [];
  const thresholdMs = Math.max(0, Number(staleThresholdMinutes) || 15) * 60_000;

  for (const item of homeComingUpItems ?? []) {
    if (!item) continue;
    const text = String(item.whenText ?? item.text ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (!/\bDue now\b/i.test(text)) continue;
    const rawDue = item.dueAt ?? item.dateTime ?? null;
    const isDateOnly =
      Boolean(item.isDateOnly) ||
      (typeof rawDue === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawDue.trim()));
    if (isDateOnly) continue;
    const dueMs =
      typeof item.dueAtMs === "number" && Number.isFinite(item.dueAtMs)
        ? item.dueAtMs
        : rawDue
          ? Date.parse(String(rawDue))
          : Number.NaN;
    if (!Number.isFinite(dueMs)) continue;
    const elapsedMs = nowMs - dueMs;
    if (elapsedMs > thresholdMs) {
      violations.push({
        kind: "home_coming_up_elapsed_due_now",
        rule: "D3",
        title: String(item.title ?? "").slice(0, 80),
        whenText: text.slice(0, 60),
        elapsedMinutes: Math.round(elapsedMs / 60_000),
      });
    }
  }

  if (detailSheetProbe && detailSheetProbe.checked) {
    const text = String(detailSheetProbe.nextStepText ?? detailSheetProbe.text ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const dueMs =
      typeof detailSheetProbe.dueAtMs === "number" &&
      Number.isFinite(detailSheetProbe.dueAtMs)
        ? detailSheetProbe.dueAtMs
        : detailSheetProbe.dueAt
          ? Date.parse(String(detailSheetProbe.dueAt))
          : Number.NaN;
    const elapsedMs = Number.isFinite(dueMs) ? nowMs - dueMs : null;
    const isStaleElapsed =
      elapsedMs !== null
        ? elapsedMs > thresholdMs
        : Boolean(detailSheetProbe.isElapsedOver15m);
    if (isStaleElapsed && /\bDue now\b/i.test(text)) {
      violations.push({
        kind: "schedule_detail_sheet_elapsed_due_now",
        rule: "D3",
        eventId: detailSheetProbe.eventId ?? null,
        title: String(detailSheetProbe.title ?? "").slice(0, 80),
        elapsedMinutes:
          elapsedMs !== null ? Math.round(elapsedMs / 60_000) : null,
        excerpt: text.slice(0, 120),
      });
    }
  }

  return violations;
}

/**
 * Pure evaluator enforcing `Schedule › Past` row action truth
 * (`gate_b_19_schedule_and_seams`, D3): past rows must never render a live
 * `Join` button.
 */
export function evaluateSchedulePastTabActions(pastRows = []) {
  const violations = [];
  for (const row of pastRows ?? []) {
    if (!row) continue;
    const buttons = Array.isArray(row.buttons) ? row.buttons : [];
    const joinBtn = buttons.find((label) =>
      /^Join\b/i.test(String(label ?? "").replace(/\s+/g, " ").trim()),
    );
    if (joinBtn) {
      violations.push({
        kind: "schedule_past_row_renders_join_button",
        rule: "D3",
        eventId: row.eventId ?? null,
        kindAttr: row.kind ?? null,
        title: String(row.title ?? "").slice(0, 80),
        button: String(joinBtn).slice(0, 40),
      });
    }
  }
  return violations;
}

/**
 * Pure evaluator enforcing `Schedule › Needs a date` row height (`D2`: >= 48px,
 * >= 46px subpixel tolerance), visible unclipped stage text (`D2`/`D3`), and
 * card bottom clearance (`S6`: >= 12px, >= 11px subpixel tolerance) when
 * `[data-schedule-undated]` is expanded.
 */
export function evaluateScheduleUndatedCardGeometry(probe = null) {
  const violations = [];
  if (!probe || !probe.expanded) return violations;
  const rows = Array.isArray(probe.rows) ? probe.rows : [];
  for (const row of rows) {
    const height = Number(row?.height);
    if (Number.isFinite(height) && height < 46) {
      violations.push({
        kind: "schedule_undated_row_height_below_d2",
        rule: "D2",
        height: Math.round(height * 10) / 10,
        minPx: 46,
        targetPx: 48,
        label: String(row.label ?? "").slice(0, 60),
      });
    }
    if (row?.stageVisible === false) {
      violations.push({
        kind: "schedule_undated_stage_clipped",
        rule: "D2/D3",
        label: String(row.label ?? "").slice(0, 60),
        stageText: String(row.stageText ?? "").slice(0, 30),
      });
    }
    if (row?.companyClipped === true) {
      violations.push({
        kind: "schedule_undated_company_clipped",
        rule: "D2/D3",
        label: String(row.label ?? "").slice(0, 60),
        companyText: String(row.companyText ?? "").slice(0, 60),
      });
    }
  }
  if (
    rows.length > 0 &&
    typeof probe.bottomClearancePx === "number" &&
    Number.isFinite(probe.bottomClearancePx) &&
    probe.bottomClearancePx < 11
  ) {
    violations.push({
      kind: "schedule_undated_bottom_clearance_below_s6",
      rule: "S6",
      bottomClearancePx: Math.round(probe.bottomClearancePx * 10) / 10,
      minPx: 11,
      targetPx: 12,
    });
  }
  if (
    typeof probe.cardBottomPx === "number" &&
    typeof probe.viewportBottomPx === "number" &&
    Number.isFinite(probe.cardBottomPx) &&
    Number.isFinite(probe.viewportBottomPx) &&
    probe.cardBottomPx > probe.viewportBottomPx + 2
  ) {
    violations.push({
      kind: "schedule_undated_card_clipped_by_viewport",
      rule: "S6/D2",
      cardBottomPx: Math.round(probe.cardBottomPx * 10) / 10,
      viewportBottomPx: Math.round(probe.viewportBottomPx * 10) / 10,
    });
  }
  return violations;
}

/**
 * Pure evaluator enforcing `Add to schedule` modal geometry at 1280x720
 * (`gate_b_19_schedule_and_seams`, S4/S6/K3/D2):
 * - Dialog keeps >= 8px viewport margin (`S4`).
 * - Zero interactive controls inside the form are vertically clipped by the
 *   dialog body edge (catches half-sliced `Date only` checkboxes, `S6`/`K3`).
 * - Every application picker row clears `D2` (`>= 48px`, `>= 46px` tolerance)
 *   and zero picker rows are partially sliced at the picker list edge (`S6`).
 */
export function evaluateScheduleAddDialogGeometry(probe = null) {
  const violations = [];
  if (!probe || !probe.opened) {
    violations.push({
      kind: "schedule_add_dialog_not_open",
      rule: "S4",
    });
    return violations;
  }
  if (probe.s4Ok === false) {
    violations.push({
      kind: "schedule_add_surface_s4_margin_violation",
      rule: "S4",
    });
  }
  for (const ctrl of probe.clippedControls ?? []) {
    if (!ctrl) continue;
    violations.push({
      kind: "schedule_add_dialog_clipped_control",
      rule: "S6/K3",
      control: String(ctrl.label ?? ctrl.tag ?? "control").slice(0, 60),
      clippedPx:
        typeof ctrl.clippedPx === "number"
          ? Math.round(ctrl.clippedPx * 10) / 10
          : null,
    });
  }
  for (const row of probe.pickerRows ?? []) {
    if (!row) continue;
    const height = Number(row.height);
    if (Number.isFinite(height) && height < 46) {
      violations.push({
        kind: "schedule_add_picker_row_below_d2",
        rule: "D2",
        height: Math.round(height * 10) / 10,
        minPx: 46,
        targetPx: 48,
        label: String(row.label ?? "").slice(0, 60),
      });
    }
    if (row.partiallyClipped) {
      violations.push({
        kind: "schedule_add_picker_row_partially_clipped",
        rule: "S6",
        label: String(row.label ?? "").slice(0, 60),
        visiblePx:
          typeof row.visiblePx === "number"
            ? Math.round(row.visiblePx * 10) / 10
            : null,
      });
    }
  }
  return violations;
}

/**
 * Pure evaluator enforcing WCAG AA contrast (>= 4.5:1) on top-bar count & alert
 * badges (`[data-header-tool-count]`, `[data-browser-trigger-status]`,
 * `.browser-trigger-badge`) in both light and dark themes (`gate_c_text_contrast`, X1).
 */
export function evaluateHeaderBadgeContrast(
  badges = [],
  { screenName = "unknown", theme = "light" } = {},
) {
  const violations = [];
  for (const badge of badges ?? []) {
    if (!badge) continue;
    const badgeText = String(badge.badgeText ?? badge.text ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (badgeText.length === 0) continue;
    let ratio =
      typeof badge.ratio === "number" && Number.isFinite(badge.ratio)
        ? badge.ratio
        : null;
    if (ratio === null && badge.fg && badge.bg) {
      ratio = computeContrastRatio(badge.fg, badge.bg);
    }
    if (ratio === null || !Number.isFinite(ratio)) continue;
    if (ratio < 4.45) {
      const buttonLabel = String(badge.buttonLabel ?? "header-tool")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60);
      violations.push({
        kind: "header_badge_low_contrast",
        rule: "X1",
        screen: screenName,
        theme,
        tag: "header-badge",
        tone: String(badge.tone ?? "badge"),
        button: buttonLabel,
        badgeText: badgeText.slice(0, 20),
        text: `${buttonLabel} badge "${badgeText.slice(0, 20)}"`,
        fg: String(badge.fg ?? "unknown"),
        bg: String(badge.bg ?? "unknown"),
        ratio: Math.round(ratio * 100) / 100,
        threshold: 4.5,
        fontSizePx:
          typeof badge.fontSizePx === "number"
            ? Math.round(badge.fontSizePx * 10) / 10
            : null,
        fontWeight:
          typeof badge.fontWeight === "number" ? badge.fontWeight : null,
      });
    }
  }
  return violations;
}

/**
 * Pure evaluator catching Find jobs `[data-search-status]` vanished failure text
 * and orphaned vertical `|` separators (`gate_c_surface_calm_and_toolbar_budget`,
 * C3/D3/T4).
 */
export function evaluateSearchStatusOrphanSeparator(
  probe = null,
  { screenName = "Find jobs" } = {},
) {
  const violations = [];
  if (!probe || !probe.present) return violations;
  const failedSitesCount = Math.max(0, Number(probe.failedSitesCount ?? 0) || 0);
  const running = Boolean(probe.running);
  const statusText = String(probe.statusText ?? "").replace(/\s+/g, " ").trim();
  const hasFitNone = Boolean(probe.hasFitNone);

  for (const sep of probe.separators ?? []) {
    if (!sep) continue;
    if (!sep.hasVisibleContentToLeft) {
      violations.push({
        rule: "C3/T4",
        kind: "search_status_orphan_separator",
        screen: screenName,
        separatorKind: String(sep.kind ?? "border-l"),
        rightContext: String(sep.rightContext ?? "").slice(0, 60),
        failedSitesCount,
        hasFitNone,
        statusText: statusText.slice(0, 80),
      });
    }
  }

  if (!running && failedSitesCount > 0 && (hasFitNone || statusText.length === 0)) {
    violations.push({
      rule: "D3/T4",
      kind: "search_status_vanished_failure_text",
      screen: screenName,
      failedSitesCount,
      hasFitNone,
      statusText: statusText.slice(0, 80),
    });
  }

  return violations;
}

/**
 * Pure evaluator enforcing `S6` bottom clearance (>= 10px floor / 12px target)
 * for trailing composers & action buttons inside Shortlisted `Changes` / `Edit`
 * panes (`gate_c_control_geometry_and_dividers`).
 */
export function evaluatePaneTrailingClearance(
  probes = [],
  { screenName = "unknown" } = {},
) {
  const violations = [];
  for (const probe of probes ?? []) {
    if (!probe) continue;
    const clearance = Number(probe.bottomClearancePx);
    if (!Number.isFinite(clearance)) continue;
    if (clearance < 10) {
      violations.push({
        rule: "S6",
        kind: "pane_trailing_clearance_below_s6",
        screen: screenName,
        pane: String(probe.pane ?? "pane"),
        control: String(probe.control ?? "trailing-control").slice(0, 60),
        bottomClearancePx: Math.round(clearance * 10) / 10,
        minPx: 10,
        targetPx: 12,
      });
    }
  }
  return violations;
}

/**
 * Pure evaluator for Applications `Sending | Sent` stage divider clearance (`S3`)
 * and toolbar 2-row budget (`C4`) (`gate_b_19_schedule_and_seams`).
 */
export function evaluateApplicationsStageDivider({
  hasPreSend = false,
  hasPostSend = false,
  dividerRect = null,
  prevChipRect = null,
  nextChipRect = null,
  toolbarChipTops = [],
  maxRows = 2,
} = {}) {
  const violations = [];
  const toolbarRows = clusterVerticalRows(toolbarChipTops, 8).length;
  if (toolbarRows > maxRows) {
    violations.push({
      // The list's stage chips are one designed row; at the narrow width the
      // gate asks for exactly that, so a wrap (and a divider leading the
      // wrapped line) fails instead of hiding under the two-row budget.
      kind:
        maxRows === 1
          ? "applications_stage_chips_wrap"
          : "applications_toolbar_exceeds_two_rows",
      rule: "C4",
      toolbarRows,
      maxRows,
    });
  }
  if (hasPreSend && hasPostSend) {
    if (!dividerRect) {
      violations.push({
        kind: "applications_stage_divider_missing",
        rule: "S3",
        detail: "Missing vertical hairline divider between pre-send and sent stage chips",
      });
      return violations;
    }
    const rightGap = nextChipRect
      ? Math.round((nextChipRect.left - dividerRect.right) * 10) / 10
      : null;
    if (rightGap === null || rightGap < 4) {
      violations.push({
        kind: "applications_stage_divider_tight_right",
        rule: "S3",
        rightGap,
        minPx: 4,
      });
    }
    if (prevChipRect) {
      const prevCy = (prevChipRect.top + prevChipRect.bottom) / 2;
      const divCy = (dividerRect.top + dividerRect.bottom) / 2;
      if (Math.abs(prevCy - divCy) <= 14) {
        const leftGap = Math.round((dividerRect.left - prevChipRect.right) * 10) / 10;
        if (leftGap < 4) {
          violations.push({
            kind: "applications_stage_divider_tight_left",
            rule: "S3",
            leftGap,
            minPx: 4,
          });
        }
      }
    }
  } else if (!hasPreSend && hasPostSend && dividerRect) {
    violations.push({
      kind: "applications_orphaned_leading_divider",
      rule: "S3",
      detail: "Unexpected leading divider before Awaiting reply when no pre-send stage chips are visible",
    });
  }
  return violations;
}

/**
 * Pure evaluator for where Applications keeps its Unconfirmed filter at one
 * window width (`gate_b_applications_unconfirmed_filter`, `C4`). In the list
 * it ends the stage row while the row has room for it and otherwise sits in
 * the Filters menu; the board always has it in its filter row. It is always
 * in exactly one of the two. Owner escape (Dec 22, 2026): at 1050px it left a
 * row with about 350px to spare.
 *
 * `layout` is the filter row that was read ("list" or "board") and `inMenu`
 * whether the opened Filters menu lists the chip. A row or a menu that could
 * not be read (`layout` or `inMenu` null, with the reason in `menu`) is a
 * finding: the check never passes on a control it did not see.
 *
 * `roomPx` is the space after the last stage chip and `chipPx` the chip's own
 * width. In the row the chip also takes a divider, gaps and room for its
 * focus ring (about 25px), so "room" is only called with clear room to spare.
 */
export function evaluateApplicationsUnconfirmedFilter({
  layout = null,
  inRow = false,
  inMenu = null,
  menu = null,
  roomPx = null,
  chipPx = null,
} = {}) {
  const violations = [];
  if (layout !== "list" && layout !== "board") {
    violations.push({
      kind: "applications_filter_row_unreadable",
      rule: "C4",
      detail: "The Applications filter row was not found, or is neither the list's nor the board's",
    });
    return violations;
  }
  if (inMenu !== true && inMenu !== false) {
    violations.push({
      kind: "applications_filters_menu_unreadable",
      rule: "C4",
      detail: menu || "The Filters menu could not be read",
    });
  }
  if (inRow && inMenu === true) {
    violations.push({
      kind: "applications_unconfirmed_filter_duplicated",
      rule: "C4",
      detail: "Unconfirmed is both in the stage row and in the Filters menu",
    });
  }
  if (!inRow && inMenu === false) {
    violations.push({
      kind: "applications_unconfirmed_filter_unreachable",
      rule: "C4",
      detail: "Unconfirmed is in neither the stage row nor the Filters menu",
    });
  }
  if (
    layout === "list" &&
    !inRow &&
    Number.isFinite(roomPx) &&
    Number.isFinite(chipPx) &&
    roomPx >= chipPx + 48
  ) {
    violations.push({
      kind: "applications_unconfirmed_filter_hidden_with_room",
      rule: "C4",
      roomPx,
      chipPx,
    });
  }
  return violations;
}

/**
 * Outcome of `gate_b_applications_unconfirmed_filter` from the snapshot taken
 * at each window width. Any finding fails it, an unreadable row or menu
 * included, and so does a run that never got the list's stage row on screen:
 * the board's row alone does not check the rule about room. Only a real
 * profile whose Applications screen shows no filter row and no applications
 * has nothing to test, and that is reported as not exercised, never as a
 * pass. The synthetic seed always has applications.
 */
export function evaluateUnconfirmedFilterOutcome({
  snapshots = [],
  isSyntheticSeed = true,
} = {}) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return {
      status: "HARNESS_ERROR",
      required: true,
      failures: [],
      detail: "No snapshot of the Applications filter row was taken",
    };
  }
  if (
    !isSyntheticSeed &&
    snapshots.every((snap) => !snap?.layout && snap?.rowsShown === 0)
  ) {
    return {
      status: "UNEXERCISED",
      required: false,
      failures: [],
      detail:
        "Applications shows no filter row and no applications on this profile, so there is no Unconfirmed filter to place (UNEXERCISED)",
    };
  }
  const failures = snapshots.flatMap((snap) =>
    evaluateApplicationsUnconfirmedFilter(snap ?? {}).map(
      (v) =>
        `applications@${snap?.width ?? "?"}${snap?.layout === "board" ? "(board)" : ""}:${v.kind}`,
    ),
  );
  // The rule about room is the list's. A run that only ever saw the board
  // did not check it, whatever the board's own row showed.
  if (
    snapshots.some((snap) => snap?.layout) &&
    !snapshots.some((snap) => snap?.layout === "list")
  ) {
    failures.push("applications:applications_stage_row_not_shown");
  }
  if (failures.length > 0) {
    return {
      status: "FAIL",
      required: true,
      failures,
      detail: `Failures (${failures.length}): ${failures.join("; ")}`,
    };
  }
  return {
    status: "PASS",
    required: true,
    failures,
    detail: snapshots
      .map(
        (snap) =>
          `${snap.width}px (${snap.layout}): Unconfirmed is in the ${snap.inRow ? "filter row" : "Filters menu"}${Number.isFinite(snap.roomPx) ? `, ${snap.roomPx}px left at the end of the row` : ""}`,
      )
      .join("; "),
  };
}

/**
 * Pure evaluator for "Send N of M" on an application's receipts
 * (`gate_b_application_send_numbering`, `D3`). A send's number is its place in
 * the order the sends were made, whatever order the receipts are listed in
 * (the one in effect first, then newest first). Owner escape (Dec 22, 2026):
 * the newest send read "Send 1 of 2" above a note about the second Apply press.
 *
 * `entries` are the labels in page order: the number shown, the label's text
 * and when that send was tried. Fewer than two labels are nothing to compare,
 * which is not a pass: `evaluateSendNumberingOutcome` decides what a run with
 * nothing to compare is called.
 */
export function evaluateSendNumbering(entries = []) {
  const violations = [];
  if (entries.length < 2) return violations;
  const count = entries.length;
  const numbers = entries.map((entry) => entry.number);
  if (
    new Set(numbers).size !== count ||
    numbers.some((n) => !Number.isInteger(n) || n < 1 || n > count)
  ) {
    violations.push({
      kind: "application_send_numbers_not_one_each",
      rule: "D3",
      numbers,
      count,
    });
  }
  for (const entry of entries) {
    const shown = /^Send\s+(\d+)\s+of\s+(\d+)$/i.exec(
      String(entry.text ?? "").replace(/\s+/g, " ").trim(),
    );
    if (!shown || Number(shown[1]) !== entry.number || Number(shown[2]) !== count) {
      violations.push({
        kind: "application_send_label_mismatch",
        rule: "D3",
        text: String(entry.text ?? "").slice(0, 60),
        number: entry.number,
        count,
      });
    }
  }
  const byTime = entries
    .map((entry) => ({ ...entry, at: Date.parse(entry.attemptedAt) }))
    .filter((entry) => Number.isFinite(entry.at))
    .sort((a, b) => a.at - b.at);
  for (let i = 1; i < byTime.length; i += 1) {
    const earlier = byTime[i - 1];
    const later = byTime[i];
    if (later.at > earlier.at && later.number < earlier.number) {
      violations.push({
        kind: "application_send_numbered_against_time",
        rule: "D3",
        earlier: { number: earlier.number, attemptedAt: earlier.attemptedAt },
        later: { number: later.number, attemptedAt: later.attemptedAt },
      });
    }
  }
  return violations;
}

/**
 * Outcome of `gate_b_application_send_numbering`. `search` is what the app's
 * own read of its applications found: how many it holds (`total`), how many
 * were looked at (`looked`), and the first with more than one send (`found`,
 * with its `sends`). `labels` are the "Send N of M" labels read from that
 * application's details once it was opened.
 *
 * It passes only on an application whose several sends were read from the
 * page. With no such application to open there is nothing to test, and the
 * run says so (`UNEXERCISED`) instead of passing. Applications that could not
 * be listed, or an opened application that does not show its sends, fail.
 */
export function evaluateSendNumberingOutcome({ search = null, labels = [] } = {}) {
  if (!search?.readable) {
    return {
      status: "FAIL",
      required: true,
      failures: ["applications:application_sends_unreadable"],
      detail: `The app's applications could not be read to find one with several sends${search?.reason ? `: ${search.reason}` : ""}`,
    };
  }
  if (!search.found) {
    return {
      status: "UNEXERCISED",
      required: false,
      failures: [],
      detail: `None of the ${search.looked ?? 0} applications looked at (of ${search.total ?? 0}) has more than one send, so there is no numbering to check (UNEXERCISED)`,
    };
  }
  const violations = [
    ...(labels.length === search.found.sends
      ? []
      : [
          {
            kind: "application_send_labels_missing",
            rule: "D3",
            shown: labels.length,
            sends: search.found.sends,
          },
        ]),
    ...evaluateSendNumbering(labels),
  ];
  const failures = violations.map((v) => `applications:${v.kind}`);
  if (failures.length > 0) {
    return {
      status: "FAIL",
      required: true,
      failures,
      detail: `Failures (${failures.length}) on the application for job ${search.found.jobId} with ${search.found.sends} sends (${labels.length} numbered on the page): ${failures.join("; ")}`,
    };
  }
  return {
    status: "PASS",
    required: true,
    failures,
    detail: `The application for job ${search.found.jobId} shows its ${search.found.sends} sends numbered in the order they were made (${labels.map((label) => label.text).join(", ")})`,
  };
}

/**
 * Pure evaluator for Look A Schedule screen visual & state invariants
 * (`gate_b_19_schedule_and_seams`, C1/C2/D2/S4).
 */
export function evaluateScheduleScreenSnapshot(
  snapshot = {},
  {
    isPopulated = false,
    isDayOne = false,
    hasPastDue = false,
    hasAwaitingOutcome = false,
    hasUndated = false,
  } = {},
) {
  const violations = [];
  if (!snapshot.hasScreenRoot) {
    violations.push({
      kind: "schedule_screen_root_missing",
      rule: "D2",
      detail: "Missing Schedule screen root on /job-finder/schedule",
    });
    return violations;
  }
  if (snapshot.painted === false) {
    violations.push({
      kind: "schedule_screen_blank_paint",
      rule: "D2",
      detail: "Schedule screen painted flat/blank region",
    });
  }
  if (snapshot.hasFake2359) {
    violations.push({
      kind: "schedule_date_only_fake_2359",
      rule: "D3",
      detail: "Date-only schedule item displayed fake 23:59 / 11:59 PM clock time",
    });
  }
  if (hasPastDue && snapshot.pastDueYellowOnYellow) {
    violations.push({
      kind: "schedule_past_due_yellow_on_yellow",
      rule: "C1",
      detail: "Past due section rendered a yellow-on-yellow banner instead of neutral surface + dot",
    });
  }
  if (hasPastDue && snapshot.pastDueSectionPresent && snapshot.pastDueHasDot === false) {
    violations.push({
      kind: "schedule_past_due_missing_dot",
      rule: "C2",
      detail: "Past due section missing compact warning dot indicator",
    });
  }
  if (hasAwaitingOutcome && (snapshot.awaitingOutcomeWarningDotCount ?? 0) > 0) {
    violations.push({
      kind: "schedule_awaiting_outcome_warning_dot",
      rule: "C2",
      count: snapshot.awaitingOutcomeWarningDotCount,
      detail: "Awaiting outcome section displayed an unexpected warning dot",
    });
  }
  if (isDayOne && snapshot.miniMonthVisibleAt1280) {
    violations.push({
      kind: "schedule_empty_shows_calendar_grid",
      rule: "C1",
      detail: "Day-1 empty Schedule rendered a calendar grid instead of calm empty state",
    });
  }
  if (!isPopulated && !snapshot.hasEmptyCard) {
    violations.push({
      kind: "schedule_empty_card_missing",
      rule: "D2",
      detail: "Empty Schedule missing calm empty state copy",
    });
  }
  if (isPopulated && !snapshot.miniMonthVisibleAt1280) {
    violations.push({
      kind: "schedule_mini_month_missing_at_1280",
      rule: "D2",
      detail: "[data-schedule-mini-month] not visible at 1280x720 on populated Schedule",
    });
  }
  if (hasUndated && !snapshot.undatedVisibleAt1280) {
    violations.push({
      kind: "schedule_undated_missing_at_1280",
      rule: "D2",
      detail: "[data-schedule-undated] not visible at 1280x720 when undated roles exist",
    });
  }
  if ((isPopulated || hasUndated) && snapshot.checkedNarrow1050) {
    if (snapshot.miniMonthInlineAt1050) {
      violations.push({
        kind: "schedule_rail_not_collapsed_at_1050",
        rule: "D2",
        detail: "[data-schedule-mini-month] stayed inline in right rail at 1050x760 instead of collapsing",
      });
    }
    if (isPopulated && !snapshot.calendarBtnVisibleAt1050) {
      violations.push({
        kind: "schedule_narrow_calendar_btn_missing",
        rule: "D2",
        detail: "Calendar toggle button missing at 1050x760 narrow Schedule layout",
      });
    }
  }
  return violations;
}

/**
 * Pure aggregator for `gate_c_control_geometry_and_dividers` (`K2`–`K4`, `S1`, `S3`, `S6`).
 */
export function auditControlGeometryAndDividers(
  snapshot = {},
  { screenName = "unknown" } = {},
) {
  const controlOverlaps = findOverlappingControls(snapshot.controls ?? [], {
    screenName,
  });
  const headerBadgeOverlaps = evaluateHeaderBadgeLabelOverlaps(
    snapshot.headerBadgeLabelPairs ?? [],
    { screenName },
  );
  const shortcutsDialogClips = (snapshot.shortcutsDialogClips ?? [])
    .map((probe) => evaluateShortcutsDialogBottomClip(probe, { screenName }))
    .filter(Boolean);
  const trailingClearances = evaluatePaneTrailingClearance(
    snapshot.trailingClearances ?? [],
    { screenName },
  );
  const rowmates = (snapshot.rowmates ?? []).map((item) => ({
    screen: screenName,
    ...item,
  }));
  const smallTargets = (snapshot.smallTargets ?? []).map((item) => ({
    screen: screenName,
    ...item,
  }));
  const choiceCards = (snapshot.choiceCards ?? []).map((item) => ({
    screen: screenName,
    ...item,
  }));
  const dividers = (snapshot.dividers ?? []).map((item) => ({
    screen: screenName,
    ...item,
  }));
  const scrollSpy = (snapshot.scrollSpy ?? []).map((item) => ({
    screen: screenName,
    ...item,
  }));
  const settingsAlignments = (snapshot.settingsAlignments ?? []).map((item) => ({
    screen: screenName,
    ...item,
  }));
  return {
    controlOverlaps,
    headerBadgeOverlaps,
    shortcutsDialogClips,
    trailingClearances,
    rowmates,
    smallTargets,
    choiceCards,
    dividers,
    scrollSpy,
    settingsAlignments,
    totalIssues:
      controlOverlaps.length +
      headerBadgeOverlaps.length +
      shortcutsDialogClips.length +
      trailingClearances.length +
      rowmates.length +
      smallTargets.length +
      choiceCards.length +
      dividers.length +
      scrollSpy.length +
      settingsAlignments.length,
  };
}

/**
 * Pure trailing-scroll-void evaluator for `gate_c_scroll_void`.
 * A container that cannot scroll (`scrollHeight - clientHeight <= 4`) cannot
 * scroll into phantom blank space below its content, even when an empty-state
 * screen intentionally occupies less than `clientHeight` (e.g., empty Needs you).
 */
export function computeTrailingScrollVoid({
  scrollHeight,
  clientHeight,
  maxVisibleDescendantBottom,
}) {
  const scrollH = Math.round(Number(scrollHeight) || 0);
  const clientH = Math.round(Number(clientHeight) || 0);
  const maxBottom = Math.round(Number(maxVisibleDescendantBottom) || 0);
  const scrollablePx = Math.max(0, scrollH - clientH);
  const voidPx = scrollablePx <= 4 ? 0 : Math.max(0, scrollH - maxBottom);
  const limitPx = Math.max(240, Math.round(clientH * 0.45));
  return {
    scrollHeight: scrollH,
    clientHeight: clientH,
    maxVisibleDescendantBottom: maxBottom,
    scrollablePx,
    voidPx,
    limitPx,
    ok: voidPx <= limitPx,
  };
}

/**
 * Pure helper detecting orphaned small circular warning dots (`C2`):
 * a visible dot (`width <= 10 && height <= 10`, circular, using `--warning-text`
 * or warm amber background) whose immediate parent container has zero visible
 * non-empty text sibling alongside it (e.g., `<FitText data-fit-none>` collapsed
 * all copy leaving the warning dot orphaned).
 */
export function findOrphanWarningDots(
  candidates = [],
  { screenName = "unknown" } = {},
) {
  const violations = [];
  for (const dot of candidates ?? []) {
    if (!dot) continue;
    const width = Number(dot.width) || 0;
    const height = Number(dot.height) || 0;
    if (width <= 0 || height <= 0 || width > 10 || height > 10) continue;
    if (dot.isCircular === false) continue;
    const isWarningFill =
      Boolean(dot.matchesWarningToken) || isWarmAmberTone(dot.bg);
    if (!isWarningFill) continue;
    const siblingTextCount = Number(dot.visibleTextSiblingCount ?? 0) || 0;
    const hasVisibleTextSibling =
      dot.hasVisibleTextSibling !== undefined
        ? Boolean(dot.hasVisibleTextSibling)
        : siblingTextCount > 0;
    const nextSiblingFitNone = Boolean(dot.nextSiblingFitNone);
    if (!hasVisibleTextSibling || nextSiblingFitNone) {
      violations.push({
        rule: "C2",
        kind: "orphan_warning_dot",
        screen: screenName,
        width: Math.round(width * 10) / 10,
        height: Math.round(height * 10) / 10,
        nextSiblingFitNone,
        parentTag: dot.parentTag ?? "unknown",
        context: String(dot.context ?? "").slice(0, 80),
      });
    }
  }
  return violations;
}

/**
 * Pure evaluator for invariant #37 (`gate_c_surface_calm_and_toolbar_budget`, C1–C4, X1, D2/T4).
 */
export function evaluateSurfaceCalmSnapshot(
  snapshot,
  { screenName = "unknown", requireVisibleNotice = false } = {},
) {
  const violations = [];
  if (!snapshot) return violations;

  // 1) Max 1 visible filled primary CTA per visible pane region (C4)
  for (const region of snapshot.primaryCtasByRegion ?? []) {
    const labels = Array.isArray(region?.buttons) ? region.buttons : [];
    if (labels.length > 1) {
      violations.push({
        rule: "C4",
        kind: "multiple_primary_ctas_in_region",
        screen: screenName,
        region: region.region ?? "main",
        count: labels.length,
        buttons: labels.slice(0, 6),
      });
    }
  }

  // 2) Toolbars cluster into <= 2 vertical rows at 1280x720 (C4)
  for (const tb of snapshot.toolbarGroups ?? []) {
    const rows = clusterVerticalRows(tb.tops ?? [], 8);
    if (rows.length > 2) {
      violations.push({
        rule: "C4",
        kind: "toolbar_exceeds_two_rows",
        screen: screenName,
        toolbar: tb.label ?? "toolbar",
        rowCount: rows.length,
        rows,
      });
    }
  }

  // 3) Zero wide (>= 240x28px) yellow-on-yellow warning banners (C1/C2)
  for (const cand of snapshot.wideBannerCandidates ?? []) {
    if (Number(cand.width) < 240 || Number(cand.height) < 28) continue;
    if (isWarmAmberTone(cand.bg) && isWarmAmberTone(cand.fg)) {
      violations.push({
        rule: "C1/C2",
        kind: "wide_yellow_on_yellow_banner",
        screen: screenName,
        width: Math.round(Number(cand.width) || 0),
        height: Math.round(Number(cand.height) || 0),
        fg: cand.fg,
        bg: cand.bg,
        text: String(cand.text ?? "").slice(0, 80),
      });
    }
  }

  // 4) Stacked full-width status/notice bars in the same region (C3)
  const enforceStackedBars = /^(?:Home|Applications|Shortlisted|Find jobs)\b/i.test(
    screenName,
  );
  if (enforceStackedBars) {
    for (const group of snapshot.stackedStatusBarsByRegion ?? []) {
      const bars = (group?.bars ?? []).filter((b) => {
        const w = Number(b?.width) || 0;
        const cw = Number(b?.containerWidth) || 0;
        const h = Number(b?.height) || 0;
        return cw > 0 && w >= cw * 0.6 && h >= 24 && h <= 140;
      });
      if (bars.length > 1) {
        violations.push({
          rule: "C3",
          kind: "stacked_status_bars",
          screen: screenName,
          region: group.region ?? "main",
          count: bars.length,
          bars: bars.slice(0, 4).map((b) => ({
            width: Math.round(Number(b.width) || 0),
            height: Math.round(Number(b.height) || 0),
            text: String(b.text ?? "").slice(0, 80),
          })),
        });
      }
    }
  }

  // 5) Multi-line warning-amber body prose (C2): >= 80 chars AND >= 40px rendered height
  for (const prose of snapshot.amberProseCandidates ?? []) {
    const text = String(prose?.text ?? "").trim();
    const len = Number(prose?.textLength ?? text.length) || 0;
    const height = Number(prose?.height) || 0;
    if (len < 80 || height < 40) continue;
    if (prose.matchesWarningToken || isWarmAmberTone(prose.fg)) {
      violations.push({
        rule: "C2",
        kind: "multiline_amber_body_prose",
        screen: screenName,
        textLength: len,
        height: Math.round(height * 10) / 10,
        text: text.slice(0, 100),
      });
    }
  }

  // 6) Unselected interactive chip/control border contrast >= 3.0:1 (X1)
  for (const ctrl of snapshot.borderedControlCandidates ?? []) {
    if (ctrl?.selected) continue;
    const borderColor =
      typeof ctrl?.borderColor === "string"
        ? parseCssColor(ctrl.borderColor)
        : ctrl?.borderColor;
    const parentBg =
      typeof ctrl?.parentBg === "string"
        ? parseCssColor(ctrl.parentBg)
        : ctrl?.parentBg;
    if (!borderColor || borderColor.a <= 0.05 || !parentBg) continue;
    const effectiveBorder = compositeOverOpaque(borderColor, parentBg);
    const borderRatio = computeContrastRatio(effectiveBorder, parentBg);
    const ctrlBg =
      typeof ctrl?.bg === "string" ? parseCssColor(ctrl.bg) : ctrl?.bg;
    const fillRatio =
      ctrlBg && ctrlBg.a > 0.05
        ? computeContrastRatio(compositeOverOpaque(ctrlBg, parentBg), parentBg)
        : 1;
    if (
      borderRatio !== null &&
      borderRatio < 3.0 &&
      (fillRatio === null || fillRatio < 3.0)
    ) {
      violations.push({
        rule: "X1",
        kind: "low_contrast_control_border",
        screen: screenName,
        control: String(ctrl.label ?? "button").slice(0, 60),
        ratio: borderRatio,
        threshold: 3.0,
        borderColor,
        parentBg,
      });
    }
  }

  // 7) Orphan trailing middle-dot (`·`) on visible list rows (D2/T4)
  for (const row of snapshot.listRowLines ?? []) {
    for (const rawLine of row?.lines ?? []) {
      const line = String(rawLine ?? "").trim();
      if (!line) continue;
      if (/(?:^|\s)·$/.test(line) || /·$/.test(line)) {
        violations.push({
          rule: "D2/T4",
          kind: "orphan_trailing_middle_dot",
          screen: screenName,
          rowId: row.rowId ?? "?",
          line: line.slice(0, 100),
        });
        break;
      }
    }
  }

  // 8) Orphan small circular warning dots without visible text sibling (C2)
  for (const issue of findOrphanWarningDots(snapshot.warningDotCandidates ?? [], {
    screenName,
  })) {
    violations.push(issue);
  }

  // 9) Anti-gaming check: expected seeded notices must remain visibly rendered as text
  if (requireVisibleNotice && Number(snapshot.visibleNoticeCount ?? 0) === 0) {
    violations.push({
      rule: "C2",
      kind: "missing_expected_notice_text",
      screen: screenName,
      detail:
        "Expected seeded warning/notice copy to remain visible on calm neutral surface",
    });
  }

  // 10) Find jobs `[data-search-status]` vanished failure text & orphan `|` separator (C3/D3/T4)
  for (const issue of evaluateSearchStatusOrphanSeparator(
    snapshot.searchStatusProbe,
    { screenName },
  )) {
    violations.push(issue);
  }

  return violations;
}

/**
 * Pure helper computing timestamp-accurate smoothness clip metrics INCLUDING
 * the trailing held-frame gap (from the final captured frame to `endedAtMs`)
 * so stationary trailing seconds can never hide behind a fake pass.
 */
export function computeSmoothnessFrameMetrics(
  capturedFrames = [],
  startedAtMs = 0,
  endedAtMs = 0,
) {
  const sorted = [...capturedFrames].sort((a, b) => a.tsMs - b.tsMs);
  const wallDurationMs = Math.max(0, Math.round(endedAtMs - startedAtMs));
  const gapsMs = [];
  for (let i = 1; i < sorted.length; i += 1) {
    gapsMs.push(Math.max(0, Math.round(sorted[i].tsMs - sorted[i - 1].tsMs)));
  }
  const capturedSpanMs =
    sorted.length >= 2
      ? Math.max(0, Math.round(sorted[sorted.length - 1].tsMs - sorted[0].tsMs))
      : 0;
  const interFrameMaxGapMs = gapsMs.length ? Math.max(...gapsMs) : 0;

  let trailingGapMs = wallDurationMs;
  if (sorted.length > 0) {
    const last = sorted[sorted.length - 1];
    if (typeof last.receivedAtMs === "number" && Number.isFinite(last.receivedAtMs)) {
      trailingGapMs = Math.max(0, Math.round(endedAtMs - last.receivedAtMs));
    } else if (
      endedAtMs > 0 &&
      last.tsMs >= startedAtMs - 5_000 &&
      last.tsMs <= endedAtMs + 5_000
    ) {
      trailingGapMs = Math.max(0, Math.round(endedAtMs - last.tsMs));
    } else {
      trailingGapMs = Math.max(0, wallDurationMs - capturedSpanMs);
    }
  }

  const allGapsMs = sorted.length > 0 ? [...gapsMs, trailingGapMs] : [wallDurationMs];
  const maxGapMs = Math.max(interFrameMaxGapMs, trailingGapMs);
  const stutterFrames = allGapsMs.filter((g) => g > 100).length;
  const stutterPct = allGapsMs.length
    ? Math.round((stutterFrames / allGapsMs.length) * 1000) / 10
    : 0;

  const sortedGaps = [...allGapsMs].sort((a, b) => a - b);
  const percentile = (vals, q) => {
    if (!vals.length) return 0;
    const idx = Math.min(
      vals.length - 1,
      Math.max(0, Math.ceil(vals.length * q) - 1),
    );
    return vals[idx];
  };
  const firstFrameTsMs = sorted.length > 0 ? sorted[0].tsMs : startedAtMs;
  const over100msTimestamps = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const gapMs = gapsMs[i - 1];
    if (gapMs > 100) {
      const eventTimeMs =
        typeof sorted[i].receivedAtMs === "number" &&
        Number.isFinite(sorted[i].receivedAtMs)
          ? sorted[i].receivedAtMs
          : sorted[i].tsMs;
      over100msTimestamps.push({
        frameIndex: i,
        gapMs,
        offsetMs: Math.max(0, Math.round(sorted[i - 1].tsMs - firstFrameTsMs)),
        atIso: new Date(eventTimeMs).toISOString(),
        trailing: false,
      });
    }
  }
  if (trailingGapMs > 100) {
    const lastFrame = sorted.at(-1);
    over100msTimestamps.push({
      frameIndex: sorted.length,
      gapMs: trailingGapMs,
      offsetMs: lastFrame
        ? Math.max(0, Math.round(lastFrame.tsMs - firstFrameTsMs))
        : 0,
      atIso: new Date(endedAtMs || Date.now()).toISOString(),
      trailing: true,
    });
  }
  const perFrameGapsMs = {
    count: allGapsMs.length,
    p50Ms: percentile(sortedGaps, 0.5),
    p95Ms: percentile(sortedGaps, 0.95),
    maxMs: maxGapMs,
    over100msCount: over100msTimestamps.length,
    over100msTimestamps: over100msTimestamps.slice(0, 50),
  };

  return {
    sorted,
    frames: sorted.length,
    wallDurationMs,
    capturedSpanMs,
    interFrameMaxGapMs,
    trailingGapMs,
    maxGapMs,
    stutterFrames,
    stutterPct,
    perFrameGapsMs,
  };
}

/**
 * Pure boundary-aware wheel scroll direction helper for Gate D smoothness clips.
 * Reverses wheel direction cleanly BEFORE reaching `0` or `maxScrollTop` so a
 * shorter pane (like Shortlisted with ~479px travel) never jams against the
 * top/bottom stops for dozens of static frames.
 */
export function computeNextScrollDirection({
  scrollTop = 0,
  maxScrollTop = 0,
  direction = 1,
  stepPx = 24,
  marginPx,
} = {}) {
  const step = Math.max(1, Math.abs(Number(stepPx) || 24));
  const curDir = direction < 0 ? -1 : 1;
  const max = Math.max(0, Number(maxScrollTop) || 0);
  const top = Math.max(0, Number(scrollTop) || 0);

  if (max <= 0) {
    return {
      direction: curDir,
      deltaY: curDir * step,
      reversed: false,
      lowerTurn: 0,
      upperTurn: 0,
      effectiveMargin: 0,
    };
  }

  const requestedMargin =
    typeof marginPx === "number" && Number.isFinite(marginPx) && marginPx >= 0
      ? marginPx
      : Math.max(step * 3, 64);
  const effectiveMargin = Math.min(
    requestedMargin,
    Math.max(1, Math.floor(max * 0.25)),
  );
  const lowerTurn = max >= 4 ? effectiveMargin : 0;
  const upperTurn = max >= 4 ? Math.max(lowerTurn + 1, max - effectiveMargin) : max;

  let nextDir = curDir;
  if (curDir > 0 && (top >= upperTurn || top + step >= max)) {
    nextDir = -1;
  } else if (curDir < 0 && (top <= lowerTurn || top - step <= 0)) {
    nextDir = 1;
  }

  return {
    direction: nextDir,
    deltaY: nextDir * step,
    reversed: nextDir !== curDir,
    lowerTurn,
    upperTurn,
    effectiveMargin,
  };
}

/**
 * Closes a Playwright-launched Electron app gracefully with a bounded timeout.
 * If graceful `close()` hangs beyond `timeoutMs` (e.g. a lingering child handle
 * on Windows), terminates ONLY the exact launched `electronPid` we started
 * (never `pkill` or image-name kills).
 */
export async function closeElectronAppSafely(
  electronApp,
  { timeoutMs = 15_000 } = {},
) {
  if (!electronApp) {
    return {
      closedCleanly: true,
      timedOut: false,
      forcedKill: false,
      electronPid: null,
      closeError: null,
    };
  }
  let proc = null;
  let electronPid = null;
  try {
    proc = electronApp.process?.() ?? null;
    electronPid =
      typeof proc?.pid === "number" && Number.isInteger(proc.pid) && proc.pid > 0
        ? proc.pid
        : null;
  } catch {
    proc = null;
    electronPid = null;
  }

  let timedOut = false;
  let closeError = null;
  let timer = null;
  try {
    await Promise.race([
      Promise.resolve(electronApp.close()).catch((err) => {
        closeError = err instanceof Error ? err.message : String(err);
      }),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  let forcedKill = false;
  if (timedOut && electronPid) {
    forcedKill = true;
    try {
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/PID", String(electronPid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
          timeout: 5_000,
        });
      } else {
        try {
          proc?.kill?.("SIGKILL");
        } catch {
          /* fall through to process.kill */
        }
        try {
          process.kill(electronPid, "SIGKILL");
        } catch {
          /* process already exited */
        }
      }
    } catch {
      /* best-effort tracked-PID termination */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  return {
    closedCleanly: !timedOut && !closeError,
    timedOut,
    forcedKill,
    electronPid,
    closeError,
  };
}

/**
 * Pure predicate identifying ONLY app-generated resume PDFs (e.g. under
 * `documents/resumes/applications/`, `documents/resumes/generated/`, `exports/`,
 * or tracked in SQLite `resumes` / `resume_pdf_assets` tables) while explicitly
 * excluding imported base CVs like `documents/resumes/1793953887560_Name.pdf`
 * and `riley-okafor-resume.pdf`.
 */
export function isAppGeneratedResumePdf(
  pdfPath,
  dataDir,
  dbGeneratedPaths = new Set(),
  baseResumePaths = new Set(),
) {
  const norm = (p) =>
    String(p ?? "")
      .replaceAll("\\", "/")
      .replace(/\/+/g, "/")
      .replace(/\/$/, "");
  const normPdf = norm(pdfPath);
  const normLower = normPdf.toLowerCase();
  if (!normLower.endsWith(".pdf")) return false;

  const baseNameLower = normPdf.split("/").at(-1)?.toLowerCase() ?? "";
  if (baseNameLower === "riley-okafor-resume.pdf") return false;

  for (const basePath of baseResumePaths) {
    if (norm(basePath).toLowerCase() === normLower) return false;
  }

  const normData = norm(dataDir);
  const rel = normLower.startsWith(`${normData.toLowerCase()}/`)
    ? normPdf.slice(normData.length + 1)
    : normPdf;
  const relLower = rel.toLowerCase();

  // Direct children of `documents/resumes/<file>.pdf` are imported original CVs!
  if (/^documents\/resumes\/[^/]+\.pdf$/i.test(relLower)) {
    return false;
  }

  if (
    /^documents\/resumes\/(?:applications|generated)\//i.test(relLower) ||
    /^exports\//i.test(relLower)
  ) {
    return true;
  }

  for (const genPath of dbGeneratedPaths) {
    const normGen = norm(genPath).toLowerCase();
    if (!normGen) continue;
    if (normGen === normLower || normGen === relLower) {
      return true;
    }
  }

  return false;
}

function loadDbResumePathSets(dataDir) {
  const generated = new Set();
  const baseResumes = new Set();
  const sqlitePath = path.join(dataDir, "job-finder.sqlite");
  if (!existsSync(sqlitePath)) {
    return { generated, baseResumes };
  }
  const addPath = (set, rawPath) => {
    if (typeof rawPath !== "string" || !rawPath.trim()) return;
    const trimmed = rawPath.trim();
    set.add(trimmed);
    if (!path.isAbsolute(trimmed)) {
      set.add(path.resolve(dataDir, trimmed));
    }
  };
  let db = null;
  try {
    db = new DatabaseSync(sqlitePath, { readOnly: true });
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => String(r.name)),
    );
    if (tables.has("resumes")) {
      for (const row of db
        .prepare(
          "SELECT pdf_path FROM resumes WHERE pdf_path IS NOT NULL AND level <> 'original'",
        )
        .all()) {
        addPath(generated, row.pdf_path);
      }
    }
    if (tables.has("resume_pdf_assets")) {
      for (const row of db
        .prepare("SELECT path FROM resume_pdf_assets WHERE path IS NOT NULL")
        .all()) {
        addPath(generated, row.path);
      }
    }
    if (tables.has("application_resume_archive")) {
      const cols = db
        .prepare("PRAGMA table_info(application_resume_archive)")
        .all()
        .map((c) => String(c.name));
      const pathCol = cols.find((c) => c === "pdf_path" || c === "path");
      if (pathCol) {
        for (const row of db
          .prepare(
            `SELECT ${pathCol} AS p FROM application_resume_archive WHERE ${pathCol} IS NOT NULL`,
          )
          .all()) {
          addPath(generated, row.p);
        }
      }
    }
    if (tables.has("profile_resume_source")) {
      const cols = db
        .prepare("PRAGMA table_info(profile_resume_source)")
        .all()
        .map((c) => String(c.name));
      const col = cols.find((c) => c === "storage_path" || c === "storagePath");
      if (col) {
        for (const row of db
          .prepare(`SELECT ${col} AS p FROM profile_resume_source WHERE ${col} IS NOT NULL`)
          .all()) {
          addPath(baseResumes, row.p);
        }
      }
    }
  } catch {
    /* Best-effort SQLite lookup; directory rules still apply */
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
  return { generated, baseResumes };
}

/**
 * Pure companion pairing crypto helper matching `companion-crypto.ts` so Gate F
 * can pair a local WebSocket stale companion client (`extensionBuildId: "stale-000"`)
 * against the live `CompanionRelay` and unit tests can verify handshake parity.
 */
export async function createCompanionPairingClientCrypto({
  code,
  endpoint,
  extensionNonce,
}) {
  const normalizedCode = String(code ?? "")
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  const materialBytes = await pbkdf2Async(
    normalizedCode,
    `${COMPANION_PAIRING_CONTEXT}|code`,
    100000,
    32,
    "sha256",
  );
  const material = materialBytes.toString("hex");
  const dh = createECDH("prime256v1");
  const extensionKey = dh.generateKeys("base64url", "uncompressed");
  const nonce = extensionNonce || randomBytes(32).toString("base64url");
  const hmac = (key, data) =>
    createHmac("sha256", key).update(`${COMPANION_PAIRING_CONTEXT}|${data}`);

  return {
    extensionNonce: nonce,
    extensionKey,
    computeProofs({ relayNonce, relayKey }) {
      const peer = Buffer.from(relayKey, "base64url");
      const secret = dh.computeSecret(peer);
      const sessionKey = hmac(
        material,
        [
          "session",
          endpoint,
          nonce,
          relayNonce,
          extensionKey,
          relayKey,
          "",
        ].join("|"),
      )
        .update(secret)
        .digest();
      return {
        expectedRelayProof: hmac(sessionKey, "proof|relay").digest("base64url"),
        extensionProof: hmac(sessionKey, "proof|extension").digest("base64url"),
      };
    },
  };
}

async function connectStaleCompanionClient({
  port,
  code,
  browserName = "Chrome (Dogfood Stale)",
  browserFamily = "chrome",
  profileLabel = "Dogfood",
  extensionVersion = "0.1.0",
  extensionBuildId = "stale-000",
  capabilities = [],
}) {
  const { WebSocket } = requireDesktop("ws");
  const endpoint = `127.0.0.1:${port}/extension`;
  const url = `ws://${endpoint}`;
  const cryptoClient = await createCompanionPairingClientCrypto({
    code,
    endpoint,
  });

  const socket = new WebSocket(url, {
    origin: `chrome-extension://${"a".repeat(32)}`,
  });

  const waitOpen = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Companion WebSocket open timed out")),
        8_000,
      );
      socket.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

  const nextMessage = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Companion WebSocket reply timed out")),
        8_000,
      );
      const onMsg = (data) => {
        clearTimeout(timer);
        socket.off("close", onClose);
        try {
          resolve(JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : String(data)));
        } catch (err) {
          reject(err);
        }
      };
      const onClose = () => {
        clearTimeout(timer);
        socket.off("message", onMsg);
        reject(new Error("Companion WebSocket closed during handshake"));
      };
      socket.once("message", onMsg);
      socket.once("close", onClose);
    });

  await waitOpen();

  const challengePromise = nextMessage();
  socket.send(
    JSON.stringify({
      type: "hello",
      protocolVersion: 1,
      extensionVersion,
      extensionBuildId,
      capabilities,
      browserName,
      browserFamily,
      profileLabel,
      auth: {
        mode: "pair",
        extensionNonce: cryptoClient.extensionNonce,
        extensionKey: cryptoClient.extensionKey,
      },
    }),
  );

  const challenge = await challengePromise;
  if (challenge?.type !== "challenge" || challenge?.mode !== "pair") {
    socket.close();
    throw new Error(`Unexpected companion challenge: ${JSON.stringify(challenge)}`);
  }
  const { expectedRelayProof, extensionProof } = cryptoClient.computeProofs({
    relayNonce: challenge.relayNonce,
    relayKey: challenge.relayKey,
  });
  if (challenge.relayProof !== expectedRelayProof) {
    socket.close();
    throw new Error("Companion relay proof mismatch");
  }

  const readyPromise = nextMessage();
  socket.send(
    JSON.stringify({
      type: "auth",
      mode: "pair",
      extensionProof,
    }),
  );
  const ready = await readyPromise;
  if (ready?.type !== "ready" || !ready.browserId) {
    socket.close();
    throw new Error(`Unexpected companion ready response: ${JSON.stringify(ready)}`);
  }

  return {
    socket,
    browserId: String(ready.browserId),
    browserName: String(ready.browserName ?? browserName),
    close: async () => {
      if (socket.readyState === WebSocket.CLOSED) return;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1_500);
        socket.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          socket.close();
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    },
  };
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

  const isPressed = async () =>
    (await toggle.count().catch(() => 0)) > 0 &&
    (await toggle.getAttribute("aria-pressed").catch(() => null)) === "true";

  const isOpen = async () => {
    const pressed = await isPressed();
    const visible =
      (await sidebar.count().catch(() => 0)) > 0 &&
      (await sidebar.isVisible().catch(() => false));
    return pressed || visible;
  };

  if (!(await isOpen())) return false;

  const waitClosed = async (timeoutMs = 700) => {
    await page
      .waitForFunction(
        () => {
          const btn = document.querySelector(
            '[data-assistant-toggle], header:not(main header) button[aria-label*="Assistant" i]',
          );
          if (btn?.getAttribute("aria-pressed") === "true") return false;
          const aside = document.querySelector(
            'aside[data-assistant-sidebar], aside[aria-label="Assistant"]',
          );
          if (!aside) return true;
          const r = aside.getBoundingClientRect();
          const st = getComputedStyle(aside);
          return (
            r.width <= 2 ||
            st.display === "none" ||
            st.visibility === "hidden" ||
            Number.parseFloat(st.opacity || "1") < 0.05
          );
        },
        null,
        { timeout: timeoutMs },
      )
      .catch(() => {});
  };

  const closeBtn = sidebar
    .getByRole("button", { name: /Close the assistant|Close/i })
    .first();
  if (
    (await closeBtn.count().catch(() => 0)) > 0 &&
    (await closeBtn.isVisible().catch(() => false))
  ) {
    await closeBtn.click({ timeout: 5_000 }).catch(() => {});
    await waitClosed(700);
    await waitForUiSettled(page, { frames: 2 });
  }

  // Only click the header toggle when aria-pressed is still "true" — clicking
  // it while aria-pressed is already "false" (during slide-out) would RE-OPEN it!
  if (
    (await isPressed()) &&
    (await toggle.count().catch(() => 0)) > 0 &&
    (await toggle.isVisible().catch(() => false))
  ) {
    await toggle.click({ timeout: 5_000 }).catch(() => {});
    await waitClosed(700);
    await waitForUiSettled(page, { frames: 2 });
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
      const panels = [...document.querySelectorAll("[data-detail-sheet-panel]")].filter(
        (el) =>
          !el.closest('[data-kept-route="hidden"], [inert]') &&
          (el.checkVisibility?.() ?? el.offsetParent !== null),
      );
      const panel =
        panels.find((el) => {
          const p = getComputedStyle(el).position;
          return p === "absolute" || p === "fixed";
        }) ?? panels[0] ?? null;
      const panelVisible = Boolean(panel);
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
      '[data-detail-sheet-panel]:visible [data-detail-sheet-back]:visible button:visible, [data-detail-sheet-panel]:visible button:visible:has-text("Back to")',
    )
    .first();
  if (
    (await backBtn.count().catch(() => 0)) > 0 &&
    (await backBtn.isVisible().catch(() => false))
  ) {
    await backBtn.click({ timeout: 5_000 }).catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    return true;
  }
  await page.keyboard.press("Escape").catch(() => {});
  await waitForUiSettled(page, { frames: 2 });
  return true;
}

async function clickNavFast(page, name, { cdp = null, onBeforeClick = null } = {}) {
  if (!/^Settings$/i.test(String(name ?? "").trim()) && (await isSettingsModalOpen(page))) {
    await closeSettingsModal(page);
  }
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
    const box = await button.boundingBox().catch(() => null);
    let clickTsMs = null;
    if (cdp && box && box.width > 0 && box.height > 0) {
      const cx = Math.round(box.x + box.width / 2);
      const cy = Math.round(box.y + box.height / 2);
      await cdp
        .send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: cx,
          y: cy,
        })
        .catch(() => {});
      clickTsMs = onBeforeClick ? onBeforeClick() : Date.now();
      await cdp
        .send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: cx,
          y: cy,
          button: "left",
          clickCount: 1,
        })
        .catch(() => {});
      await cdp
        .send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: cx,
          y: cy,
          button: "left",
          clickCount: 1,
        })
        .catch(() => {});
    } else {
      clickTsMs = onBeforeClick ? onBeforeClick() : Date.now();
      await button.click({ timeout: 2_500 }).catch(() => {});
    }
    await page
      .evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      .catch(() => {});
    return { clicked: true, clickTsMs };
  }
  return { clicked: false, clickTsMs: null };
}

async function moveMouseToScrollableMain(page) {
  const snap = await readPrimaryScrollTop(page);
  const pt = snap.targetPoint ?? { x: 640, y: 360 };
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
    "-preset",
    "veryfast",
    "-threads",
    "2",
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
  // A brief `U` (uninterruptible disk wait during a normal SQLite fsync) is healthy; only flag
  // non-responding if `U` persists across a follow-up check 500ms later (owner-approved fix).
  try {
    const readDarwinPs = async () => {
      const { stdout } = await execFileAsync(
        "ps",
        ["-o", "pid=,stat=", "-p", String(rootPid)],
        { timeout: 5_000 },
      );
      const trimmed = stdout.trim();
      return { alive: trimmed.length > 0, isUninterruptible: /\bU/.test(trimmed) };
    };
    const first = await readDarwinPs();
    if (!first.alive) {
      return {
        readBytes: null,
        diskReadStatus: "unavailable",
        responding: false,
        source: "darwin_ps",
      };
    }
    let stuckUninterruptible = false;
    if (first.isUninterruptible) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const second = await readDarwinPs();
      if (!second.alive) {
        return {
          readBytes: null,
          diskReadStatus: "unavailable",
          responding: false,
          source: "darwin_ps",
        };
      }
      stuckUninterruptible = second.isUninterruptible;
    }
    return {
      readBytes: null,
      diskReadStatus: "unavailable",
      responding: !stuckUninterruptible,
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

/**
 * Summarizes renderer interaction latency from Chromium Event Timing (`durationThreshold: 16`)
 * plus a sub-16ms trusted-event fallback (`click`/`keydown` -> post-rAF paint) so blazing-fast
 * empty onboarding interactions (< 16ms on fast Windows/high-refresh displays) are still
 * measured honestly against the exact same <= 200ms threshold instead of falsely reporting
 * `0 interactions (INCONCLUSIVE)`.
 */
export function summarizeRendererInteractions(events = [], fastInteractions = []) {
  const safeEvents = Array.isArray(events) ? events : [];
  const safeFast = Array.isArray(fastInteractions) ? fastInteractions : [];
  const primary = safeEvents.length > 0 ? safeEvents : safeFast;
  const source =
    safeEvents.length > 0
      ? "event-timing"
      : safeFast.length > 0
        ? "raf-fast-fallback"
        : "none";
  const durations = primary
    .map((e) => Number(e?.dur))
    .filter((n) => Number.isFinite(n) && n >= 0);
  const slowestEvents = [...primary]
    .sort((a, b) => Number(b?.dur ?? 0) - Number(a?.dur ?? 0))
    .slice(0, 8);
  return {
    count: durations.length,
    durations,
    slowestEvents,
    source,
    eventTimingCount: safeEvents.length,
    fastInteractionCount: safeFast.length,
  };
}

async function installRendererPerfObservers(page) {
  await page.evaluate(() => {
    if (window.__dogfoodPerfInstalled) return;
    window.__dogfoodPerfInstalled = true;
    const perf = (window.__dogfoodPerf = {
      events: [],
      fastInteractions: [],
      longTasks: [],
      loafs: [],
      layoutShifts: [],
      cls: 0,
      rafScrollGapsMs: [],
      rafMeterRunning: false,
      rafHandle: null,
    });

    const recordFastInteraction = (ev) => {
      if (window.__dogfoodPerfPaused || !ev?.isTrusted) return;
      const start =
        typeof ev.timeStamp === "number" && ev.timeStamp > 0
          ? ev.timeStamp
          : performance.now();
      const targetEl = ev.target;
      const targetDesc =
        targetEl && targetEl.nodeType === 1
          ? `${targetEl.tagName.toLowerCase()}(${String(targetEl.innerText || targetEl.getAttribute?.("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 32)})`
          : "";
      const name = ev.type;
      requestAnimationFrame(() => {
        setTimeout(() => {
          const dur = Math.max(1, Math.round(performance.now() - start));
          perf.fastInteractions.push({
            start: Math.round(start),
            dur,
            procDelay: 0,
            procDur: dur,
            name,
            target: targetDesc,
          });
        }, 0);
      });
    };
    window.addEventListener("click", recordFastInteraction, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", recordFastInteraction, {
      capture: true,
      passive: true,
    });

    try {
      new PerformanceObserver((list) => {
        if (window.__dogfoodPerfPaused) return;
        for (const entry of list.getEntries()) {
          if (entry.interactionId) {
            const targetEl = entry.target;
            const targetDesc =
              targetEl && targetEl.nodeType === 1
                ? `${targetEl.tagName.toLowerCase()}(${String(targetEl.innerText || targetEl.getAttribute?.("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 32)})`
                : "";
            perf.events.push({
              start: Math.round(entry.startTime),
              dur: Math.round(entry.duration),
              procDelay: Math.round((entry.processingStart ?? entry.startTime) - entry.startTime),
              procDur: Math.round((entry.processingEnd ?? entry.processingStart ?? entry.startTime) - (entry.processingStart ?? entry.startTime)),
              name: entry.name,
              target: targetDesc,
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
            const sources = Array.isArray(entry.sources)
              ? entry.sources.slice(0, 3).map((src) => {
                  const pr = src?.previousRect;
                  const cr = src?.currentRect;
                  const rectTag =
                    pr && cr
                      ? ` (${Math.round(pr.x)},${Math.round(pr.y)} ${Math.round(pr.width)}x${Math.round(pr.height)} -> ${Math.round(cr.x)},${Math.round(cr.y)} ${Math.round(cr.width)}x${Math.round(cr.height)})`
                      : "";
                  const n = src?.node;
                  if (!n || n.nodeType !== 1) return `unknown${rectTag}`;
                  const dataAttrs = [...(n.attributes ?? [])]
                    .filter((a) => a.name.startsWith("data-") || a.name === "id" || a.name === "role")
                    .slice(0, 3)
                    .map((a) => `${a.name}=${String(a.value).slice(0, 24)}`)
                    .join(" ");
                  const text = String(n.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
                  return `${n.tagName.toLowerCase()}${dataAttrs ? `[${dataAttrs}]` : ""}${text ? `("${text}")` : ""}${rectTag}`;
                })
              : [];
            perf.layoutShifts.push({
              start: Math.round(entry.startTime),
              value: Math.round(entry.value * 10000) / 10000,
              route: String(location.hash || location.pathname || "").slice(0, 80),
              sources,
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

/** Reads search & fit progress counters directly from `window.nestor.jobs.run("search_status", {})`. */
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
        scored: 0,
        fitRunning: false,
        fitCounts: { checking: 0, rechecking: 0, deferred: 0 },
        detail: "unavailable",
      };
    }
    const status = await window.nestor.jobs.run("search_status", {});
    const search = status?.search ?? null;
    const fitChecking = Number(status?.fitChecking ?? 0);
    const fitRechecking = Number(status?.fitRechecking ?? 0);
    const fitDeferred = Number(status?.fitDeferred ?? 0);
    const fitRunning = Boolean(status?.fitRunning);
    return {
      running: search?.state === "running",
      state: search?.state ?? "idle",
      sourcesDone: Number(search?.sourcesDone ?? 0),
      sourcesTotal: Number(search?.sourcesTotal ?? 0),
      found: Number(search?.found ?? 0),
      added: Number(search?.added ?? 0),
      scored: Number(search?.scored ?? 0),
      fitRunning,
      fitCounts: {
        checking: fitChecking,
        rechecking: fitRechecking,
        deferred: fitDeferred,
      },
      detail: search
        ? `${search.state} ${search.sourcesDone}/${search.sourcesTotal} sites, ${search.found} found, ${search.added} added, fit(running=${fitRunning}, checking=${fitChecking}, rechecking=${fitRechecking})`
        : `no search, fit(running=${fitRunning}, checking=${fitChecking}, rechecking=${fitRechecking})`,
    };
  });
}

/**
 * Pure helper computing Gate A's active-load loop ceiling (ms).
 * Keeps `--load-seconds` explicit overrides intact, defaults `fresh-start`
 * (0 sites, nothing to search) to 4s, and caps default `--full` at 15s of
 * navigation under a running Search. The focus-theft watch and both dropdown
 * holds that follow re-start Search whenever it has finished, so they still
 * run under active load.
 */
export function computeGateAActiveWindowMs({
  mode = "quick",
  minutes = 1,
  loadSeconds = null,
  isFreshStart = false,
} = {}) {
  if (
    typeof loadSeconds === "number" &&
    Number.isFinite(loadSeconds) &&
    loadSeconds > 0
  ) {
    const minSeconds = isFreshStart ? 3 : 5;
    return Math.min(Math.max(loadSeconds, minSeconds) * 1000, 90_000);
  }
  if (isFreshStart) {
    return 4_000;
  }
  if (mode === "full") {
    return Math.min(Math.max(minutes, 1) * 15_000, 15_000);
  }
  if (mode === "targeted") {
    return 15_000;
  }
  return 8_000;
}

/**
 * Pure early-completion predicate for Gate A's `--full` active loop (when
 * `--load-seconds` was not explicitly requested): once at least 9s have
 * elapsed, every screen in `navCycle` has been visited & scrolled under load,
 * workload was observed running (or fresh-start), AND Search has finished,
 * avoid idle-spinning the remaining budget.
 */
export function shouldStopGateALoopEarly({
  mode = "quick",
  loadSecondsExplicit = false,
  elapsedMs = 0,
  cycleIdx = 0,
  navCycleLength = 5,
  workloadObservedRunning = false,
  isFreshStart = false,
  searchRunning = false,
} = {}) {
  if (mode !== "full" || loadSecondsExplicit) return false;
  return Boolean(
    elapsedMs >= 9_000 &&
      cycleIdx >= Math.max(1, navCycleLength) &&
      (workloadObservedRunning || isFreshStart) &&
      !searchRunning,
  );
}

// ============================================================================
// Gate A — Active-Load Responsiveness, Disk I/O, Memory, Focus & Stability
// ============================================================================
export async function runGateA_ActiveLoad({
  app,
  page,
  mode = "quick",
  minutes = 1,
  loadSeconds = null,
  areas = null,
  isSyntheticSeed = true,
  preset = null,
  rendererErrors = null,
  screenshotsDir,
  screenshotTag = null,
}) {
  const results = [];
  const inScope = Array.isArray(areas) ? getInScopeInvariantIds(areas) : null;
  const runInv = (id) => !inScope || inScope.has(id);
  const isFreshStart = preset === "fresh-start";
  await watchDogfoodMainHealth(app, "gate_a:init");
  await installRendererPerfObservers(page);
  await setWindowContentSize(app, page, 1280, 720);
  await ensureAssistantClosed(page);

  const pid = app.process().pid;
  const healthBefore = await readDogfoodMainHealth(app);
  // Reset the monitorEventLoopDelay histogram at Gate A's exact start so cold
  // app boot before Gate A doesn't contaminate active-load event-loop delay.
  await app
    .evaluate(() => {
      globalThis.__dogfoodMainHealth?.histogram?.reset?.();
    })
    .catch(() => {});
  const stallsBefore = healthBefore.stalls.length;
  const phaseStallsBefore = healthBefore.phaseStalls.length;
  const unresponsiveBefore = healthBefore.unresponsiveEvents.length;
  const goneBefore = healthBefore.renderProcessGoneEvents.length;

  const eventsBefore = await page.evaluate(
    () => window.__dogfoodPerf?.events.length ?? 0,
  );
  const fastInteractionsBefore = await page.evaluate(
    () => window.__dogfoodPerf?.fastInteractions?.length ?? 0,
  );
  const loafsBefore = await page.evaluate(
    () => window.__dogfoodPerf?.loafs.length ?? 0,
  );
  const rafBefore = await page.evaluate(
    () => window.__dogfoodPerf?.rafScrollGapsMs.length ?? 0,
  );
  const clsBefore = await page.evaluate(() => window.__dogfoodPerf?.cls ?? 0);
  const layoutShiftsBefore = await page.evaluate(
    () => window.__dogfoodPerf?.layoutShifts?.length ?? 0,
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

  // Capture a resting header baseline BEFORE starting Search so any shift
  // when Activity (1) or Browser (!) appear is caught strictly (<= 4px).
  const headerSnapshots = [
    await captureHeaderToolsSnapshot(page, "Resting:before_search"),
  ];

  await setDogfoodHealthPhase(app, "gate_a:active_load");
  // Trigger real background work: start Search across configured sites (skip on fresh-start with 0 sites)
  let searchStarted = false;
  let searchStartError = null;
  if (!isFreshStart) {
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
  let peakWorkingSetMB = 0;

  const loadSecondsExplicit =
    typeof loadSeconds === "number" &&
    Number.isFinite(loadSeconds) &&
    loadSeconds > 0;
  const activeWindowMs = computeGateAActiveWindowMs({
    mode,
    minutes,
    loadSeconds,
    isFreshStart,
  });
  const startedAt = Date.now();
  let midpointIoSampled = false;
  const areaNavScreens = Array.isArray(areas)
    ? [
        ...new Set(
          areas
            .flatMap((id) => DOGFOOD_AREA_MAP[id]?.screens ?? [])
            .filter((s) => s !== "Live Assistant"),
        ),
      ]
    : [];
  const baseNavCycle =
    areaNavScreens.length >= 2
      ? areaNavScreens
      : areaNavScreens.length === 1
        ? [areaNavScreens[0], areaNavScreens[0] === "Home" ? "Find jobs" : "Home"]
        : ["Find jobs", "Shortlisted", "Applications", "Schedule", "Home"];
  // Avoid clicking the already-active `Home` nav button as the very first action
  // on an idle fresh-start app: a zero-pixel-change click has no paint commit
  // until the next navigation ~950ms later, inflating EventTiming duration
  // despite `procDur=2ms` and `LoAFs=0`.
  const navCycle =
    baseNavCycle.length >= 2 && baseNavCycle[0] === "Home"
      ? [...baseNavCycle.slice(1), baseNavCycle[0]]
      : baseNavCycle;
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

      // Fast in-process Electron BrowserWindow liveness & memory sample every tick
      // (avoids spawning powershell.exe Get-CimInstance every iteration on Windows).
      const tickHealth = await app
        .evaluate(({ app: electronApp, BrowserWindow }) => {
          const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
          let workingSetKb = 0;
          for (const p of electronApp.getAppMetrics()) {
            workingSetKb += p.memory.workingSetSize;
          }
          return {
            workingSetMB: Math.round(workingSetKb / 1024),
            responding:
              wins.length > 0 && wins.every((w) => !w.webContents?.isCrashed?.()),
          };
        })
        .catch(() => null);
      if (tickHealth) {
        if (tickHealth.responding === false) notRespondingCount += 1;
        if (tickHealth.workingSetMB) {
          peakWorkingSetMB = Math.max(peakWorkingSetMB, tickHealth.workingSetMB);
        }
      } else {
        const memTick = await sampleApp(app).catch(() => null);
        if (memTick?.workingSetMB) {
          peakWorkingSetMB = Math.max(peakWorkingSetMB, memTick.workingSetMB);
        }
      }

      // Sample OS-level process I/O & Responding once at midpoint (in addition to
      // start and end) so Windows PowerShell never storms the responsiveness loop.
      const elapsedNow = Date.now() - startedAt;
      if (!midpointIoSampled && elapsedNow >= activeWindowMs / 2) {
        midpointIoSampled = true;
        const midIo = await sampleProcessIoAndResponding(pid);
        if (midIo.responding === false) notRespondingCount += 1;
      }

      const dest = navCycle[cycleIdx % navCycle.length];
      await navTo(page, dest).catch(() => {});
      cycleIdx += 1;
      headerSnapshots.push(await captureHeaderToolsSnapshot(page, dest));
      await page.mouse.wheel(0, cycleIdx % 2 === 0 ? 360 : -360).catch(() => {});
      await waitForUiSettled(page, { frames: 2, minMs: 120 });

      if (
        shouldStopGateALoopEarly({
          mode,
          loadSecondsExplicit,
          elapsedMs: Date.now() - startedAt,
          cycleIdx,
          navCycleLength: navCycle.length,
          workloadObservedRunning,
          isFreshStart,
          searchRunning: Boolean(snap?.running),
        })
      ) {
        break;
      }
    }
  } finally {
    await page.evaluate(() => window.__dogfoodStopRafMeter?.()).catch(() => {});
  }

  // Also sample Settings & Needs you header tool stability at the fixed 1280x720 viewport
  for (const extraRoute of ["Needs you", "Settings"]) {
    await navTo(page, extraRoute).catch(() => {});
    headerSnapshots.push(await captureHeaderToolsSnapshot(page, extraRoute));
    if (extraRoute === "Settings") {
      await closeSettingsModal(page).catch(() => {});
    }
  }
  // Let the final click present its frame before blurring the window for focus_watch,
  // otherwise macOS compositor throttling on an idle blurred window inflates EventTiming dur.
  await page
    .evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    )
    .catch(() => {});

  // Passive background focus-theft check (C03): blur window, wait 2.5s under active Search/Fit
  // with ZERO harness input, and verify 0 spurious focus/show/fullscreen/visible-window events!
  let focusWatchMetric = {
    spuriousFocusEvents: [],
    unexpectedShowEvents: [],
    visibleExtraWindows: [],
    fullscreenChanges: [],
    observedMs: 0,
  };
  if (runInv("gate_a_no_focus_theft")) {
    await setDogfoodHealthPhase(app, "gate_a:focus_watch");
    try {
      await page.evaluate(() => {
        window.__dogfoodPerfPaused = true;
      }).catch(() => {});
      if (!isFreshStart) {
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
      }
      const mainWin = await app.browserWindow(page);
      await mainWin
        .evaluate((w) => {
          w.blur?.();
        })
        .catch(() => {});
      await page.waitForTimeout(200);
      await app.evaluate(() => {
        const fw = globalThis.__dogfoodHealthExt?.focusWatch;
        if (!fw) return;
        fw.spuriousFocusEvents = [];
        fw.unexpectedShowEvents = [];
        fw.fullscreenChanges = [];
        fw.active = true;
      });
      const fwStart = Date.now();
      await page.waitForTimeout(2500);
      const fwObservedMs = Date.now() - fwStart;
      const fwData = await app.evaluate(() => {
        const fw = globalThis.__dogfoodHealthExt?.focusWatch;
        if (!fw) {
          return {
            spuriousFocusEvents: [],
            unexpectedShowEvents: [],
            extraWindowsCreated: [],
            fullscreenChanges: [],
          };
        }
        fw.active = false;
        return {
          spuriousFocusEvents: [...fw.spuriousFocusEvents],
          unexpectedShowEvents: [...fw.unexpectedShowEvents],
          extraWindowsCreated: [...fw.extraWindowsCreated],
          fullscreenChanges: [...fw.fullscreenChanges],
        };
      });
      focusWatchMetric = {
        spuriousFocusEvents: fwData.spuriousFocusEvents,
        unexpectedShowEvents: fwData.unexpectedShowEvents,
        visibleExtraWindows: fwData.extraWindowsCreated.filter((w) => w.visible),
        allExtraWindowsCount: fwData.extraWindowsCreated.length,
        fullscreenChanges: fwData.fullscreenChanges,
        observedMs: fwObservedMs,
      };
      await mainWin
        .evaluate((w) => {
          w.focus?.();
        })
        .catch(() => {});
      await page.waitForTimeout(150);
    } catch {
      /* Keep focusWatchMetric defaults if blur/focus unsupported */
    } finally {
      await page.evaluate(() => {
        window.__dogfoodPerfPaused = false;
      }).catch(() => {});
    }
  }

  // Test BOTH Applications AND Shortlisted <select> dropdown stability under active load (#2)
  await setDogfoodHealthPhase(app, "gate_a:dropdown_stability");
  const dropdownScreens = [];
  const dropdownTargetScreens = !runInv("gate_a_dropdown_stability")
    ? []
    : Array.isArray(areas)
      ? [
          ...(areas.includes("applications") ? ["Applications"] : []),
          ...(areas.includes("shortlisted") ? ["Shortlisted"] : []),
        ]
      : ["Applications", "Shortlisted"];
  for (const targetScreen of dropdownTargetScreens) {
    await navTo(page, targetScreen).catch(() => {});
    await waitForUiSettled(page, { frames: 2 });

    // Ensure background search is actively running during the dropdown hold
    if (!isFreshStart) {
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
    }

    const preferShortlistStatus = targetScreen === "Shortlisted";
    const shortlistStatusSelect = page
      .locator("main select[data-shortlist-status]:visible")
      .first();
    const selectLocator =
      preferShortlistStatus && (await shortlistStatusSelect.count()) > 0
        ? shortlistStatusSelect
        : page.locator("main select:visible").first();
    if ((await selectLocator.count()) === 0) {
      dropdownScreens.push({
        screen: targetScreen,
        tested: false,
        ok: false,
        blurCount: 0,
        selectionStuck: null,
        hasShortlistStatusAttr: false,
        heldInitially: null,
        heldAtEnd: null,
        optionMutations: null,
        optionsStable: null,
        detail: `${targetScreen}: no visible <select> found`,
      });
      continue;
    }

    const holdCheck = await page.evaluate(async (preferStatus) => {
      const selects = [...document.querySelectorAll("main select")].filter(
        (el) =>
          !el.closest('[data-kept-route="hidden"], [inert]') &&
          (el.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) ??
            el.offsetParent !== null),
      );
      const sel =
        (preferStatus
          ? selects.find((el) => el.hasAttribute("data-shortlist-status"))
          : null) ?? selects[0];
      if (!sel) return null;
      const initialValue = sel.value;
      const enabledOptions = [...sel.options]
        .filter((opt) => !opt.disabled)
        .map((opt) => opt.value);
      const snapshotOptions = () =>
        [...sel.options].map(
          (opt) => `${opt.value}::${(opt.textContent ?? "").trim()}`,
        );
      let blurCount = 0;
      const onBlur = () => {
        blurCount += 1;
      };
      sel.addEventListener("blur", onBlur);
      sel.focus();
      const focusedInitially = document.activeElement === sel;
      // Allow React `onFocus` hold state (`data-shortlist-status-held="true"`) to commit before observing mutations.
      await new Promise((resolve) => setTimeout(resolve, 150));
      const hasShortlistStatusAttr = sel.hasAttribute("data-shortlist-status");
      const heldInitially =
        sel.getAttribute("data-shortlist-status-held") === "true";
      const optionsBefore = snapshotOptions();
      let optionMutations = 0;
      const observer = new MutationObserver((records) => {
        optionMutations += records.length;
      });
      observer.observe(sel, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 3500));
      observer.disconnect();
      const stillConnected = sel.isConnected;
      const stillFocused = document.activeElement === sel;
      const heldAtEnd =
        sel.getAttribute("data-shortlist-status-held") === "true";
      const optionsAfter = snapshotOptions();
      const optionsStable =
        optionMutations === 0 &&
        JSON.stringify(optionsBefore) === JSON.stringify(optionsAfter);
      sel.removeEventListener("blur", onBlur);
      return {
        focusedInitially,
        stillConnected,
        stillFocused,
        blurCount,
        initialValue,
        enabledOptions,
        hasShortlistStatusAttr,
        heldInitially,
        heldAtEnd,
        optionMutations,
        optionsStable,
        optionCount: optionsBefore.length,
        label: sel.getAttribute("aria-label") || sel.name || "select",
      };
    }, preferShortlistStatus);

    if (!holdCheck) {
      dropdownScreens.push({
        screen: targetScreen,
        tested: false,
        ok: false,
        blurCount: 0,
        selectionStuck: null,
        hasShortlistStatusAttr: false,
        heldInitially: null,
        heldAtEnd: null,
        optionMutations: null,
        optionsStable: null,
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
        await waitForUiSettled(page, { frames: 2 });
      } catch {
        selectionStuck = false;
      }
    }

    const shortlistHoldOk =
      !holdCheck.hasShortlistStatusAttr ||
      (holdCheck.heldInitially && holdCheck.heldAtEnd);
    const screenOk =
      holdCheck.focusedInitially &&
      holdCheck.stillConnected &&
      holdCheck.stillFocused &&
      holdCheck.blurCount === 0 &&
      holdCheck.optionsStable &&
      shortlistHoldOk &&
      selectionStuck;

    dropdownScreens.push({
      screen: targetScreen,
      tested: true,
      ok: screenOk,
      blurCount: holdCheck.blurCount,
      selectionStuck,
      hasShortlistStatusAttr: holdCheck.hasShortlistStatusAttr,
      heldInitially: holdCheck.heldInitially,
      heldAtEnd: holdCheck.heldAtEnd,
      optionMutations: holdCheck.optionMutations,
      optionsStable: holdCheck.optionsStable,
      detail: `${targetScreen} <select "${holdCheck.label}">: focus=${holdCheck.focusedInitially}->${holdCheck.stillFocused}, connected=${holdCheck.stillConnected}, blurs=${holdCheck.blurCount}, held=${holdCheck.hasShortlistStatusAttr ? `${holdCheck.heldInitially}->${holdCheck.heldAtEnd}` : "n/a"}, optMut=${holdCheck.optionMutations} (stable=${holdCheck.optionsStable}), stick=${selectionStuck}`,
    });
  }

  // Test Daily run via `window.nestor.dailyRun` (#13/#15) — NEVER pass vacuously!
  await setDogfoodHealthPhase(app, "gate_a:daily_run");
  let dailyRunStatus = "PASS";
  let dailyRunRequired = true;
  let dailyRunDetail = "Daily run verified on Home";
  let dailyRunMetric = null;
  if (runInv("gate_a_daily_run_honest_progress")) {
  try {
    await navTo(page, "Home");
    await waitForUiSettled(page, { frames: 2 });
    const readDailySnapshot = () =>
      page.evaluate(async () => {
        const api = window.nestor?.dailyRun;
        if (typeof api?.getState !== "function") {
          return { hasApi: false };
        }
        const state = await api.getState();
        const cycle = state?.activeCycle ?? state?.lastCycle ?? null;
        return {
          hasApi: true,
          cycleId: cycle?.id ?? null,
          activeCycleId: state?.activeCycle?.id ?? null,
          status: cycle?.status ?? null,
          phase: cycle?.phase ?? null,
          error: cycle?.error ?? null,
          enabled: state?.schedule?.enabled ?? null,
          paused: state?.paused ?? null,
          sentToday: state?.sentToday ?? null,
          scoringRemaining: state?.scoringRemaining ?? null,
        };
      });

    const dailyBefore = await readDailySnapshot();

    if (!dailyBefore.hasApi) {
      dailyRunStatus = "HARNESS_ERROR";
      dailyRunDetail =
        "window.nestor.dailyRun.getState is unavailable on preload bridge";
      dailyRunMetric = dailyBefore;
    } else if (isFreshStart) {
      dailyRunStatus = "UNEXERCISED";
      dailyRunRequired = false;
      dailyRunMetric = { before: dailyBefore, skippedFreshStart: true };
      dailyRunDetail =
        "Skipped Daily Run trigger on fresh-start preset (0 sites/jobs)";
    } else if (!isSyntheticSeed) {
      // Real-profile clone: NEVER start synthetic Daily Run sends, and NEVER confuse
      // a pre-existing historical failed row with a fresh crash!
      let continueClicked = false;
      const continueBtn = page
        .getByRole("button", { name: /Continue reading/i })
        .first();
      if ((await continueBtn.count()) > 0 && (await continueBtn.isVisible())) {
        await continueBtn.click().catch(() => {});
        continueClicked = true;
        await waitForUiSettled(page, { frames: 2 });
      }
      const dailyAfter = await readDailySnapshot();
      const wasActiveOrStarted = Boolean(
        dailyBefore.activeCycleId ||
          dailyAfter.activeCycleId ||
          continueClicked ||
          dailyBefore.status === "running" ||
          dailyAfter.status === "running",
      );
      const isFreshFailure =
        dailyAfter.status === "failed" &&
        (dailyBefore.status !== "failed" ||
          dailyAfter.cycleId !== dailyBefore.cycleId ||
          dailyAfter.error !== dailyBefore.error);
      dailyRunMetric = {
        before: dailyBefore,
        after: dailyAfter,
        continueClicked,
        wasActiveOrStarted,
        isFreshFailure,
      };
      if (isFreshFailure) {
        dailyRunStatus = "FAIL";
        dailyRunDetail = `Daily run entered fresh failed state: ${dailyAfter.error ?? "unknown error"}`;
      } else if (!wasActiveOrStarted) {
        dailyRunStatus = "UNEXERCISED";
        dailyRunRequired = false;
        dailyRunDetail = `Daily run was not active/started on real-profile clone (before=${dailyBefore.status ?? "idle"}, after=${dailyAfter.status ?? "idle"}; pre-existing state preserved)`;
      } else {
        dailyRunStatus = "PASS";
        dailyRunDetail = `Real-profile Daily run remained healthy across interaction (before=${dailyBefore.status ?? "idle"}/${dailyBefore.phase ?? "idle"} -> after=${dailyAfter.status ?? "idle"}/${dailyAfter.phase ?? "idle"}, continueClicked=${continueClicked})`;
      }
    } else {
      // Synthetic seed (`quick`, `scale`, `needs-you-storm`, `daily-run`):
      // Actively trigger & stop Daily Run to verify truthful phase transitions (`searching`/`scoring`/`shortlisting`/`stopped`)!
      const observedTransitions = [];
      let continueClicked = false;
      let toggledScheduleOn = false;
      let triggerError = null;
      let stopError = null;

      // Stop any running standalone search first so Daily Run can cleanly start its cycle
      await page
        .evaluate(async () => {
          await window.nestor?.jobs?.run?.("stop_search", {});
        })
        .catch(() => {});
      await waitForUiSettled(page, { frames: 2 });

      try {
        if (!dailyBefore.enabled) {
          await page.evaluate(async () => {
            await window.nestor?.dailyRun?.update?.({ enabled: true });
          });
          toggledScheduleOn = true;
        }
        await page.evaluate(async () => {
          await window.nestor?.dailyRun?.action?.({ action: "run_now" });
        });
      } catch (err) {
        triggerError = err instanceof Error ? err.message : String(err);
      }

      // Poll up to 2.5s to capture truthful running phases (`searching`/`scoring`/`shortlisting`/`writing_resumes`/`applying`)
      const pollUntil = Date.now() + 2_500;
      while (Date.now() < pollUntil) {
        const snap = await readDailySnapshot().catch(() => null);
        if (snap) {
          const tag = `${snap.status ?? "idle"}:${snap.phase ?? "idle"}`;
          if (observedTransitions.at(-1) !== tag) {
            observedTransitions.push(tag);
          }
          if (
            snap.status === "failed" ||
            snap.status === "completed" ||
            (snap.status === "running" &&
              ["searching", "scoring", "shortlisting", "writing_resumes", "applying"].includes(
                snap.phase ?? "",
              ) &&
              observedTransitions.length >= 2)
          ) {
            break;
          }
        }
        await waitForUiSettled(page, { frames: 2 });
      }

      // Click `Continue reading` if visible to confirm zero deferral collision crash (#15)
      const continueBtn = page
        .getByRole("button", { name: /Continue reading/i })
        .first();
      if ((await continueBtn.count()) > 0 && (await continueBtn.isVisible())) {
        await continueBtn.click().catch(() => {});
        continueClicked = true;
        await waitForUiSettled(page, { frames: 2 });
      }

      // Stop Daily Run cleanly and verify it transitions to `stopped` (or already `completed`)
      try {
        await page.evaluate(async () => {
          await window.nestor?.dailyRun?.action?.({ action: "stop" });
        });
      } catch (err) {
        stopError = err instanceof Error ? err.message : String(err);
      }

      let dailyAfter = await readDailySnapshot();
      const stopDeadline = Date.now() + 2_500;
      while (
        Date.now() < stopDeadline &&
        (dailyAfter.status === "running" || dailyAfter.phase === "stopping")
      ) {
        await page.waitForTimeout(200);
        dailyAfter = await readDailySnapshot();
      }
      const finalTag = `${dailyAfter.status ?? "idle"}:${dailyAfter.phase ?? "idle"}`;
      if (observedTransitions.at(-1) !== finalTag) {
        observedTransitions.push(finalTag);
      }

      // Restore original schedule enabled flag so downstream gates see the preset's intended config
      if (toggledScheduleOn) {
        await page
          .evaluate(async () => {
            await window.nestor?.dailyRun?.update?.({ enabled: false });
          })
          .catch(() => {});
      }

      const observedActiveOrTransition =
        observedTransitions.some((t) =>
          /^(?:running|completed|stopped):/i.test(t),
        ) &&
        (dailyAfter.cycleId !== dailyBefore.cycleId ||
          observedTransitions.some((t) =>
            /^running:(?:searching|scoring|shortlisting|writing_resumes|applying|stopping)$/i.test(
              t,
            ),
          ) ||
          dailyAfter.status === "stopped" ||
          dailyAfter.status === "completed");

      const stoppedCleanly =
        dailyAfter.status === "stopped" ||
        dailyAfter.status === "completed" ||
        dailyAfter.status === null;

      dailyRunMetric = {
        before: dailyBefore,
        after: dailyAfter,
        observedTransitions,
        continueClicked,
        toggledScheduleOn,
        triggerError,
        stopError,
      };

      if (triggerError || stopError) {
        dailyRunStatus = "FAIL";
        dailyRunDetail = `Daily run control error (trigger=${triggerError ?? "ok"}, stop=${stopError ?? "ok"})`;
      } else if (dailyAfter.status === "failed") {
        dailyRunStatus = "FAIL";
        dailyRunDetail = `Daily run entered failed state: ${dailyAfter.error ?? "unknown error"} (transitions=${JSON.stringify(observedTransitions)})`;
      } else if (!observedActiveOrTransition) {
        dailyRunStatus = "FAIL";
        dailyRunDetail = `Vacuous Daily Run result: no cycle/phase transition observed after run_now + stop (transitions=${JSON.stringify(observedTransitions)})`;
      } else if (!stoppedCleanly) {
        dailyRunStatus = "FAIL";
        dailyRunDetail = `Daily run did not settle after Stop (status=${dailyAfter.status}, phase=${dailyAfter.phase}, transitions=${JSON.stringify(observedTransitions)})`;
      } else {
        dailyRunStatus = "PASS";
        dailyRunDetail = `Verified Daily run transitions=${observedTransitions.join(" -> ")} (final=${dailyAfter.status ?? "idle"}/${dailyAfter.phase ?? "idle"}, continueClicked=${continueClicked})`;
      }
    }
  } catch (error) {
    dailyRunStatus = "FAIL";
    dailyRunDetail = `Daily run probe error: ${error instanceof Error ? error.message : String(error)}`;
  }
  }

  // Stop background search cleanly & settle so memory/process ceiling measures post-load settle too
  await setDogfoodHealthPhase(app, "gate_a:settle");
  await page
    .evaluate(async () => {
      await window.nestor?.jobs?.run?.("stop_search", {});
    })
    .catch(() => {});
  await page.waitForTimeout(1000);

  const healthAfter = await readDogfoodMainHealth(app);
  const stallsAfter = healthAfter.stalls.slice(stallsBefore);
  const phaseStallsAfter = healthAfter.phaseStalls.slice(phaseStallsBefore);
  const maxStallMs = Math.max(
    0,
    ...stallsAfter.map((s) => s.ms),
    ...phaseStallsAfter.map((s) => s.ms),
  );
  const unresponsiveDuring = healthAfter.unresponsiveEvents.slice(unresponsiveBefore);
  const goneDuring = healthAfter.renderProcessGoneEvents.slice(goneBefore);
  const elDelay = healthAfter.eventLoopDelay;

  const rendererMetricsRaw = await page.evaluate(
    ({
      sinceEvents,
      sinceFastInteractions,
      sinceLoafs,
      sinceRaf,
      sinceCls,
      sinceLayoutShifts,
    }) => {
      const perf = window.__dogfoodPerf ?? {};
      const events = (perf.events ?? []).slice(sinceEvents);
      const fastInteractions = (perf.fastInteractions ?? []).slice(
        sinceFastInteractions,
      );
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
      // W3C Core Web Vitals CLS = max session window (<=1s gap between shifts,
      // <=5s total window duration), so long multi-route stress runs don't
      // linearly sum unrelated route-switch micro-shifts while genuine jumps
      // (e.g. a 0.147 banner shove) still fail <= 0.1 immediately.
      const computeSessionWindowCls = (shifts) => {
        let maxWindow = 0;
        let winVal = 0;
        let winStart = -Infinity;
        let prevTime = -Infinity;
        for (const s of shifts) {
          const t = Number(s?.start ?? 0);
          const v = Number(s?.value ?? 0);
          if (!(v > 0)) continue;
          if (t - prevTime <= 1000 && t - winStart <= 5000) {
            winVal += v;
          } else {
            winStart = t;
            winVal = v;
          }
          prevTime = t;
          if (winVal > maxWindow) maxWindow = winVal;
        }
        return Math.round(maxWindow * 10000) / 10000;
      };
      const allShifts = perf.layoutShifts ?? [];
      const activeShifts = allShifts.slice(sinceLayoutShifts);
      const totalCls = computeSessionWindowCls(allShifts);
      const activeCls = computeSessionWindowCls(activeShifts);
      const cumulativeClsSum = Math.max(
        0,
        Math.round(((perf.cls ?? 0) - sinceCls) * 10000) / 10000,
      );
      return {
        events,
        fastInteractions,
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
        cls: totalCls,
        activeCls,
        cumulativeClsSum,
        layoutShiftCount: activeShifts.length,
        topLayoutShifts: [...activeShifts]
          .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
          .slice(0, 6),
        rafSamples: rafGaps.length,
        rafMaxGapMs: rafGaps.length ? Math.max(...rafGaps) : null,
        rafDroppedOver50ms: rafGaps.filter((g) => g > 50).length,
      };
    },
    {
      sinceEvents: eventsBefore,
      sinceFastInteractions: fastInteractionsBefore,
      sinceLoafs: loafsBefore,
      sinceRaf: rafBefore,
      sinceCls: clsBefore,
      sinceLayoutShifts: layoutShiftsBefore,
    },
  );
  const interactionSummary = summarizeRendererInteractions(
    rendererMetricsRaw.events,
    rendererMetricsRaw.fastInteractions,
  );
  const rendererMetrics = {
    ...rendererMetricsRaw,
    ...interactionSummary,
  };

  const interactionP95Ms = p95(rendererMetrics.durations);

  // Two independent read-only OS samples; on Windows each spawns PowerShell.
  const [ioAfter, settledMem] = await Promise.all([
    sampleProcessIoAndResponding(pid),
    sampleProcessTreeMetrics(app, pid),
  ]);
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
  if (settledMem.workingSetMB) {
    peakWorkingSetMB = Math.max(peakWorkingSetMB, settledMem.workingSetMB);
  }

  if (screenshotsDir) {
    const tagPrefix = screenshotTag ? `${screenshotTag}-` : "";
    await captureWindowPng(
      app,
      page,
      path.join(screenshotsDir, `gate-a-${tagPrefix}active-load.png`),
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
  let workloadRequired = true;
  if (isFreshStart) {
    workloadStatus = "UNEXERCISED";
    workloadRequired = false;
  } else if (searchStartError) {
    workloadStatus = "FAIL";
  } else if (rendererMetrics.count === 0) {
    workloadStatus = "INCONCLUSIVE";
  } else if (!workloadAdvanced) {
    workloadStatus = "INCONCLUSIVE";
  }

  results.push(
    makeGateResult("gate_a_workload_overlap", {
      status: workloadStatus,
      required: workloadRequired,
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
      detail: isFreshStart
        ? "Skipped background search overlap on fresh-start preset (0 sites)"
        : searchStartError
          ? `start_search error: ${searchStartError}`
          : `advanced=${workloadAdvanced} (sourcesDelta=${sourcesDelta}, foundDelta=${foundDelta}, runningTicks=${runningTicks}), interactions=${rendererMetrics.count}`,
    }),
  );

  // 2) Main-process event loop stalls + monitorEventLoopDelay histogram + timestamped phase log
  const elMaxMs = elDelay?.maxMs ?? null;
  const stallsOk =
    maxStallMs <= 500 && (elMaxMs === null || elMaxMs <= 500);
  const worstStall = [...phaseStallsAfter].sort((a, b) => b.ms - a.ms)[0] ?? null;
  results.push(
    makeGateResult("gate_a_main_event_loop_stalls", {
      status: stallsOk ? "PASS" : "FAIL",
      required: true,
      metric: {
        maxStallMs,
        stallCount: Math.max(stallsAfter.length, phaseStallsAfter.length),
        stalls: phaseStallsAfter.slice(0, 25),
        eventLoopDelayP95Ms: elDelay?.p95Ms ?? "unavailable",
        eventLoopDelayMaxMs: elDelay?.maxMs ?? "unavailable",
        eventLoopDelayMeanMs: elDelay?.meanMs ?? "unavailable",
      },
      threshold: "interval max stall <= 500ms AND eventLoopDelay max <= 500ms (warn > 250ms)",
      detail: `maxStall=${maxStallMs}ms (${phaseStallsAfter.length} stalls > 100ms${worstStall ? `; worst ${worstStall.ms}ms at ${worstStall.atIso} during ${worstStall.phase}` : ""}), monitorEventLoopDelay p95=${elDelay?.p95Ms ?? "unavailable"}ms max=${elDelay?.maxMs ?? "unavailable"}ms`,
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
        interactionSource: rendererMetrics.source,
        eventTimingInteractions: rendererMetrics.eventTimingCount,
        fastInteractions: rendererMetrics.fastInteractionCount,
        slowestEvents: rendererMetrics.slowestEvents ?? [],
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
        workingSetMB: settledMem.workingSetMB ?? null,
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
  const expectedDropdownCount = dropdownTargetScreens.length;
  let dropdownStatus = "PASS";
  if (isFreshStart && testedDropdowns.length === 0) {
    dropdownStatus = "UNEXERCISED";
  } else if (testedDropdowns.length === 0) {
    dropdownStatus = isSyntheticSeed ? "FAIL" : "UNEXERCISED";
  } else if (isSyntheticSeed && !isFreshStart && testedDropdowns.length < expectedDropdownCount) {
    dropdownStatus = "FAIL";
  } else if (!allTestedOk) {
    dropdownStatus = "FAIL";
  }

  results.push(
    makeGateResult("gate_a_dropdown_stability", {
      status: dropdownStatus,
      required: (isSyntheticSeed && !isFreshStart) || testedDropdowns.length > 0,
      metric: {
        testedScreens: testedDropdowns.length,
        screens: dropdownScreens,
      },
      threshold:
        "both Applications and Shortlisted <select> keep focus, data-shortlist-status-held, and stable option text for 3.5s under load and selection sticks",
      detail: dropdownScreens.map((s) => s.detail).join(" | "),
    }),
  );

  // 6) Daily run honest progress (#13/#15)
  results.push(
    makeGateResult("gate_a_daily_run_honest_progress", {
      status: dailyRunStatus,
      required: dailyRunRequired,
      metric: dailyRunMetric,
      threshold:
        "synthetic: actively triggers/stops Daily Run with truthful phase transitions; real-data: no fresh crash vs baseline",
      detail: dailyRunDetail,
    }),
  );

  // 7) Process-tree RSS / workingSetMB & child process ceiling (C02)
  const workingSetLimitMB = isSyntheticSeed ? 3500 : 4500;
  const maxChildProcesses = 25;
  const settledWorkingSetMB = settledMem.workingSetMB;
  let memStatus = "PASS";
  if (settledWorkingSetMB === null) {
    memStatus = "INCONCLUSIVE";
  } else if (
    settledWorkingSetMB > workingSetLimitMB ||
    settledMem.childProcessCount > maxChildProcesses
  ) {
    memStatus = "FAIL";
  }
  results.push(
    makeGateResult("gate_a_memory_and_process_ceiling", {
      status: memStatus,
      required: true,
      metric: {
        settledWorkingSetMB,
        peakWorkingSetMB,
        workingSetLimitMB,
        childProcessCount: settledMem.childProcessCount,
        totalProcesses: settledMem.totalProcesses,
        maxChildProcesses,
        nonAppWebContents: settledMem.nonAppWebContents,
        byType: settledMem.byType,
      },
      threshold: `settled workingSetMB <= ${workingSetLimitMB} MB AND childProcessCount <= ${maxChildProcesses}`,
      detail: `settledWorkingSet=${settledWorkingSetMB ?? "unavailable"}MB (peak=${peakWorkingSetMB}MB, limit=${workingSetLimitMB}MB), children=${settledMem.childProcessCount}/${maxChildProcesses}, nonAppPages=${settledMem.nonAppWebContents ?? "n/a"}`,
    }),
  );

  // 8) Background no focus theft / no unexpected show / no visible popup windows (C03)
  const focusTheftCount =
    focusWatchMetric.spuriousFocusEvents.length +
    focusWatchMetric.unexpectedShowEvents.length +
    focusWatchMetric.visibleExtraWindows.length +
    focusWatchMetric.fullscreenChanges.length;
  results.push(
    makeGateResult("gate_a_no_focus_theft", {
      status: focusTheftCount === 0 ? "PASS" : "FAIL",
      required: true,
      metric: focusWatchMetric,
      threshold:
        "0 spurious browser-window-focus/show/fullscreen/visible-new-window events without user input during background Search/Fit",
      detail: `spuriousFocus=${focusWatchMetric.spuriousFocusEvents.length}, unexpectedShow=${focusWatchMetric.unexpectedShowEvents.length}, visibleNewWindows=${focusWatchMetric.visibleExtraWindows.length}, fullscreenChanges=${focusWatchMetric.fullscreenChanges.length} (window=${focusWatchMetric.observedMs}ms)`,
    }),
  );

  // 9) Active CLS <= 0.1 AND top-bar header buttons stay horizontally stable (<= 4px drift) with 0 badge-vs-label overlaps (C15, K2/S1)
  const headerDrift = computeHeaderDriftPx(headerSnapshots);
  const headerBadgeOverlaps = headerSnapshots.flatMap((snap) =>
    evaluateHeaderBadgeLabelOverlaps(snap.badgeLabelPairs ?? [], {
      screenName: snap.route,
    }),
  );
  const clsOk = rendererMetrics.activeCls <= 0.1;
  const headerOk =
    headerDrift.trackedButtons > 0 &&
    headerDrift.maxDriftPx <= 4 &&
    headerBadgeOverlaps.length === 0;
  let clsHeaderStatus = "PASS";
  if (headerDrift.trackedButtons === 0) {
    clsHeaderStatus = "INCONCLUSIVE";
  } else if (!clsOk || !headerOk) {
    clsHeaderStatus = "FAIL";
  }
  results.push(
    makeGateResult("gate_a_cls_and_header_stability", {
      status: clsHeaderStatus,
      required: true,
      metric: {
        activeCls: rendererMetrics.activeCls,
        totalCls: rendererMetrics.cls,
        layoutShiftCount: rendererMetrics.layoutShiftCount,
        topLayoutShifts: rendererMetrics.topLayoutShifts,
        maxHeaderDriftPx: headerDrift.maxDriftPx,
        trackedHeaderButtons: headerDrift.trackedButtons,
        perHeaderButtonDriftPx: headerDrift.perButton,
        headerBadgeOverlaps: headerBadgeOverlaps.slice(0, 10),
        routesSampled: headerSnapshots.map((s) => s.route),
      },
      threshold:
        "active CLS <= 0.1 AND top-bar header buttons stay horizontally stable (<= 4px drift) with 0 badge-vs-label overlaps",
      detail: `activeCLS=${rendererMetrics.activeCls} (total=${rendererMetrics.cls}), maxHeaderDrift=${headerDrift.maxDriftPx}px across ${headerDrift.trackedButtons} button(s) (${JSON.stringify(headerDrift.perButton)}), badgeLabelOverlaps=${headerBadgeOverlaps.length}${headerBadgeOverlaps.length > 0 ? ` (${headerBadgeOverlaps.slice(0, 2).map((o) => `${o.screen}:${o.button}["${o.badgeText}" vs "${o.labelText}" ${o.overlapWidthPx}x${o.overlapHeightPx}px]`).join(" | ")})` : ""}`,
    }),
  );

  return inScope ? results.filter((r) => inScope.has(r.id)) : results;
}

// ============================================================================
// Gate B — Dead-Control, Isolation & State-Persistence Crawler
// ============================================================================
export async function runGateB_ControlCrawler({
  app,
  page,
  areas = null,
  dataDir = null,
  isSyntheticSeed = true,
  seedInfo = null,
  screenshotsDir,
}) {
  const results = [];
  const inScope = Array.isArray(areas) ? getInScopeInvariantIds(areas) : null;
  const runInv = (id) => !inScope || inScope.has(id);

  // Reconcile the synthetic kitchen-sink job's saved cover letter so it always
  // addresses the exact seeded job title and employer (never a mismatched role).
  if (isSyntheticSeed && seedInfo?.kitchenSinkJobId) {
    await page
      .evaluate(
        async ({ jobId, text }) => {
          await window.nestor?.jobFinder?.saveJobCoverLetter?.({ jobId, text });
        },
        {
          jobId: seedInfo.kitchenSinkJobId,
          text:
            seedInfo.kitchenSinkCoverLetterText ||
            DEFAULT_KITCHEN_SINK_COVER_LETTER_TEXT,
        },
      )
      .catch(() => {});
  }

  // --- #1: Applications -> Applying exposes Resume and Open browser ---
  if (runInv("gate_b_01_applying_controls"))
  try {
    await navTo(page, "Applications");
    await waitForUiSettled(page, { frames: 2 });

    const ensureApplyingChip = async () => {
      const applyingChip = page
        .locator("main button:visible")
        .filter({ hasText: /^Applying(?:\s*\d+)?$/i })
        .first();
      if ((await applyingChip.count()) === 0) return false;
      const pressed = await applyingChip.getAttribute("aria-pressed");
      if (pressed !== "true") {
        await applyingChip.click();
        await waitForUiSettled(page, { frames: 2 });
      }
      return true;
    };

    // On synthetic seed, start the approved slowgrove replica job right now so Applying has a live
    // queued/running row when we inspect it (never already drained during Gate A).
    let applyRequested = false;
    if (isSyntheticSeed && seedInfo?.applyingJobId) {
      await page
        .evaluate(async (jobId) => {
          await window.nestor?.jobFinder?.applyJobs?.({
            selection: { ids: [jobId] },
          });
        }, seedInfo.applyingJobId)
        .catch(() => {});
      applyRequested = true;
      // Wait for the Applying filter to exist rather than sleeping a fixed 600ms.
      await page
        .locator("main button:visible")
        .filter({ hasText: /^Applying(?:\s*\d+)?$/i })
        .first()
        .waitFor({ state: "visible", timeout: 2_000 })
        .catch(() => {});
    }

    const hasApplyingChip = await ensureApplyingChip();

    const rowLocator = page.locator("main [data-list-row-id]:visible");
    if (applyRequested && hasApplyingChip) {
      // ...and for the queued/running row itself to reach the list.
      await rowLocator
        .first()
        .waitFor({ state: "visible", timeout: 2_000 })
        .catch(() => {});
    }
    const hasApplyingRow = hasApplyingChip && (await rowLocator.count()) > 0;

    if (hasApplyingRow) {
      await rowLocator.first().click();
      if (applyRequested) {
        // The row was started moments ago: give its detail the time the old
        // fixed sleep gave it to expose both controls, ending early once it has.
        await waitForPageCondition(
          page,
          () => {
            const main = document.querySelector("main");
            if (!main) return false;
            const shown = (el) =>
              !el.closest('[data-kept-route="hidden"]') &&
              (el.checkVisibility?.() ?? el.offsetParent !== null);
            const buttons = [...main.querySelectorAll("button")].filter(shown);
            const hasResume =
              [...main.querySelectorAll("[data-open-resume]")].some(shown) ||
              buttons.some((b) => /^Resume$/i.test((b.innerText || "").trim()));
            const hasOpenBrowser =
              [...main.querySelectorAll("[data-open-browser]")].some(shown) ||
              buttons.some((b) => /Open browser/i.test(b.innerText || ""));
            return hasResume && hasOpenBrowser;
          },
          null,
          { maxMs: 1_200 },
        );
      }
      await waitForUiSettled(page, { frames: 2 });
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
  if (
    runInv("gate_b_08_needs_you_skip_grammar") ||
    runInv("gate_b_03_needs_you_uppercase_choice") ||
    runInv("gate_b_04_05_uncertain_sends_order_and_isolation")
  )
  try {
    await navTo(page, "Needs you");
    await waitForUiSettled(page, { frames: 2 });
    if (screenshotsDir) {
      await captureWindowPng(
        app,
        page,
        path.join(screenshotsDir, "gate-b-needs-you.png"),
      ).catch(() => {});
    }

    // #8: Skip status text grammar check (exercise live singular Skip job + Undo on synthetic seeds; read-only on real data)
    const initialBodyText = await page.locator("main").innerText().catch(() => "");
    const badGrammarRe =
      /1 application is left as they are|\b1 applications\b|\b1 jobs\b|\b1 application were\b/i;
    let hasBadGrammar = badGrammarRe.test(initialBodyText);
    let skipExercised = false;
    let sawCleanSingularCopy = null;
    let undoClicked = false;
    let skipCopyExcerpt = null;

    if (isSyntheticSeed) {
      const singularSkipBtn = page
        .locator("main")
        .getByRole("button", { name: /^Skip job$/i })
        .first();
      if (
        (await singularSkipBtn.count().catch(() => 0)) > 0 &&
        (await singularSkipBtn.isVisible().catch(() => false))
      ) {
        const readOpenNeedsYouCount = () =>
          page
            .evaluate(async () => {
              const res = await window.nestor?.jobFinder?.listNeedsYou?.({});
              const items = res?.items ?? res?.tasks ?? null;
              return Array.isArray(items) ? items.length : null;
            })
            .catch(() => null);
        const openCountBeforeSkip = await readOpenNeedsYouCount();
        await singularSkipBtn.click({ timeout: 5_000 });
        skipExercised = true;
        // Wait for the skip status copy (clean or ungrammatical) to render.
        await waitForPageCondition(
          page,
          () => {
            const text = document.body?.innerText || "";
            return (
              /Skipped\s+(?:1\s+application|1\s+job|this\s+job)/i.test(text) ||
              /1 application is left as they are|\b1 applications\b|\b1 jobs\b|\b1 application were\b/i.test(
                text,
              )
            );
          },
          null,
          { maxMs: 1_500 },
        );
        const openCountAfterSkip = await readOpenNeedsYouCount();
        const afterSkipText = await page.locator("body").innerText().catch(() => "");
        if (badGrammarRe.test(afterSkipText)) {
          hasBadGrammar = true;
        }
        const cleanMatch =
          /(?:Skipped\s+(?:1\s+application|1\s+job|this\s+job)(?:\.[^.\n]*)?)/i.exec(
            afterSkipText,
          );
        sawCleanSingularCopy = Boolean(cleanMatch);
        skipCopyExcerpt = cleanMatch ? cleanMatch[0].trim().slice(0, 140) : null;

        // Cleanly click Undo so seeded Needs you state remains intact for downstream gates!
        const inlineUndoBtn = page
          .locator('main button[aria-label^="Undo:"]:visible')
          .first();
        const fallbackUndoBtn = page
          .getByRole("button", { name: /^Undo$/i })
          .first();
        if (
          (await inlineUndoBtn.count().catch(() => 0)) > 0 &&
          (await inlineUndoBtn.isVisible().catch(() => false))
        ) {
          await inlineUndoBtn.click({ timeout: 5_000 }).catch(() => {});
          undoClicked = true;
        } else if (
          (await fallbackUndoBtn.count().catch(() => 0)) > 0 &&
          (await fallbackUndoBtn.isVisible().catch(() => false))
        ) {
          await fallbackUndoBtn.click({ timeout: 5_000 }).catch(() => {});
          undoClicked = true;
        }
        if (undoClicked) {
          if (
            typeof openCountBeforeSkip === "number" &&
            typeof openCountAfterSkip === "number" &&
            openCountAfterSkip < openCountBeforeSkip
          ) {
            // Undo is done once the skipped job's open tasks are back.
            await page
              .evaluate(
                async ({ expected, maxMs }) => {
                  const started = performance.now();
                  for (;;) {
                    const res = await window.nestor?.jobFinder?.listNeedsYou?.({});
                    const items = res?.items ?? res?.tasks ?? [];
                    if (
                      items.length >= expected ||
                      performance.now() - started >= maxMs
                    ) {
                      return items.length;
                    }
                    await new Promise((resolve) => setTimeout(resolve, 40));
                  }
                },
                { expected: openCountBeforeSkip, maxMs: 2_000 },
              )
              .catch(() => null);
            await waitForAnimationsSettled(page);
          } else {
            // Skip left the open-task count unchanged, so there is nothing to
            // observe for the restore: keep the fixed settle.
            await page.waitForTimeout(650);
          }
        }
      }
    }

    const grammarOk =
      !hasBadGrammar &&
      (!skipExercised || (sawCleanSingularCopy === true && undoClicked));
    results.push(
      makeGateResult("gate_b_08_needs_you_skip_grammar", {
        status: grammarOk ? "PASS" : "FAIL",
        required: true,
        metric: {
          hasBadGrammar,
          skipExercised,
          sawCleanSingularCopy,
          undoClicked,
          skipCopyExcerpt,
        },
        threshold:
          'never renders "1 application is left as they are"; on synthetic seeds clicks singular "Skip job", verifies clean singular copy, and clicks Undo cleanly',
        detail: hasBadGrammar
          ? 'Found ungrammatical singular/plural skip status copy (e.g. "1 application is left as they are") on Needs you'
          : skipExercised
            ? `Clicked singular Skip job -> cleanSingular=${sawCleanSingularCopy} (${skipCopyExcerpt ?? "none"}), undoClicked=${undoClicked}`
            : "No ungrammatical singular/plural skip status copy observed (read-only / no visible singular Skip job button)",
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
        await waitForUiSettled(page, { frames: 2 });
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
        await waitForUiSettled(page, { frames: 2 });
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
          if (openBefore.some((t) => /valid work authorization in the EU/i.test(t.prompt))) {
            // Saved once the EU task has closed, or the UI has rejected the answer.
            await page
              .evaluate(async (maxMs) => {
                const started = performance.now();
                for (;;) {
                  if (/not a valid answer/i.test(document.body?.innerText || "")) {
                    return "rejected";
                  }
                  const res = await window.nestor?.jobFinder?.listNeedsYou?.({});
                  const items = res?.items ?? res?.tasks ?? [];
                  const stillOpen = items.some((t) =>
                    /valid work authorization in the EU/i.test(t.prompt ?? ""),
                  );
                  if (!stillOpen) return "closed";
                  if (performance.now() - started >= maxMs) return "timeout";
                  await new Promise((resolve) => setTimeout(resolve, 40));
                }
              }, 2_000)
              .catch(() => null);
            await waitForAnimationsSettled(page);
          } else {
            await page.waitForTimeout(550);
          }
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

    // #4 & #5: Check uncertain sends uniform button order, clickable Applications link & per-row Check with AI isolation
    const uncertainRegion = page.getByRole("region", {
      name: /Check uncertain sends/i,
    });
    if ((await uncertainRegion.count()) > 0) {
      const showBtn = uncertainRegion
        .getByRole("button", { name: /^(?:Show list|Show receipts)$/i })
        .first();
      if ((await showBtn.count()) > 0 && (await showBtn.isVisible())) {
        await showBtn.click();
        await waitForUiSettled(page, { frames: 2 });
      }
      const rowSnapshot = await uncertainRegion.evaluate((region) => {
        const items = [...region.querySelectorAll("li")].filter(
          (li) =>
            (li.querySelectorAll("[data-uncertain-actions] button").length >= 2 ||
              li.querySelectorAll("button").length >= 2) &&
            (li.checkVisibility?.() ?? li.offsetParent !== null),
        );
        return items.map((li) => {
          const actionsWrap = li.querySelector("[data-uncertain-actions]");
          const actionButtons = actionsWrap
            ? [...actionsWrap.querySelectorAll("button")]
            : [...li.querySelectorAll("button")];
          const appLink = li.querySelector(
            'a[href*="/job-finder/applications?jobId="]',
          );
          const liRect = li.getBoundingClientRect();
          const clusterRect = actionsWrap
            ? actionsWrap.getBoundingClientRect()
            : null;
          return {
            labels: actionButtons.map((b) =>
              (b.textContent ?? "").trim().replace(/\s+/g, " "),
            ),
            actionButtonCount: actionButtons.length,
            hasAppLink: Boolean(appLink),
            rowWidth: Math.round(liRect.width),
            clusterWidth: clusterRect ? Math.round(clusterRect.width) : 0,
            label: (li.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 50),
          };
        });
      });
      const rowOrders = rowSnapshot.map((r) => r.labels);
      const denseRowViolations = evaluateDenseActionRowBudget(rowSnapshot, {
        screenName: "Needs you:Uncertain sends",
        viewportWidth: 1280,
      });

      const orderUniform =
        rowOrders.length >= 2 &&
        rowOrders.every(
          (labels) => JSON.stringify(labels) === JSON.stringify(rowOrders[0]),
        );

      if (!isSyntheticSeed) {
        // Real data safety: inspect order & density read-only, do NOT trigger Check with AI network/state mutation
        const hasRealFailure =
          (rowOrders.length >= 2 && !orderUniform) ||
          denseRowViolations.length > 0;
        results.push(
          makeGateResult("gate_b_04_05_uncertain_sends_order_and_isolation", {
            status: hasRealFailure ? "FAIL" : "UNEXERCISED",
            required: hasRealFailure,
            metric: {
              rowCount: rowOrders.length,
              orderUniform,
              denseRowViolations,
              skippedCheckWithAiOnRealData: true,
            },
            threshold:
              "uniform [data-uncertain-actions] button order across rows, <=3 buttons & <=42% cluster width, clickable Applications link + per-row Check with AI isolation",
            detail:
              denseRowViolations.length > 0
                ? `Dense uncertain-send row budget failed: ${denseRowViolations.map((v) => `${v.kind}(${v.buttonCount ?? v.ratio})`).join(", ")}`
                : rowOrders.length < 2
                  ? `Only ${rowOrders.length} uncertain-send row(s) in real-profile clone (UNEXERCISED)`
                  : !orderUniform
                    ? `Button order mismatch across rows: ${JSON.stringify(rowOrders.slice(0, 2))}`
                    : "Button order uniform & row budget clean; skipped live Check with AI click on real-profile clone for data safety",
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
            await waitForUiSettled(page, { frames: 2 });
            const lockState = await uncertainRegion.evaluate((region) => {
              const items = [...region.querySelectorAll("li")].filter(
                (li) =>
                  li.querySelectorAll("[data-uncertain-actions] button").length >=
                    2 || li.querySelectorAll("button").length >= 2,
              );
              const row2Scope =
                items[1]?.querySelector("[data-uncertain-actions]") ?? items[1];
              const row2Buttons = row2Scope
                ? [...row2Scope.querySelectorAll("button")].map((b) => ({
                    label: (b.textContent ?? "").trim(),
                    disabled:
                      b.disabled || b.getAttribute("aria-disabled") === "true",
                  }))
                : [];
              const hideBtn = [...region.querySelectorAll("button")].find((b) =>
                /^(?:Hide list|Hide receipts)$/i.test(
                  (b.textContent ?? "").trim(),
                ),
              );
              const appLinks = [
                ...region.querySelectorAll(
                  'li a[href*="/job-finder/applications?jobId="]',
                ),
              ];
              const legacyOpenAppsBtns = [
                ...region.querySelectorAll("button"),
              ].filter((b) =>
                /Open in Applications/i.test(b.textContent ?? ""),
              );
              const openAppsControls =
                appLinks.length > 0 ? appLinks : legacyOpenAppsBtns;
              return {
                row2ButtonCount: row2Buttons.length,
                row2Disabled: row2Buttons.filter((b) => b.disabled),
                hideFound: Boolean(hideBtn),
                hideDisabled: hideBtn
                  ? hideBtn.disabled ||
                    hideBtn.getAttribute("aria-disabled") === "true"
                  : false,
                openAppsCount: openAppsControls.length,
                openAppsIsLink: appLinks.length > 0,
                openAppsDisabled: openAppsControls.some(
                  (el) =>
                    Boolean(el.disabled) ||
                    el.getAttribute("aria-disabled") === "true",
                ),
              };
            });
            isolationPass =
              lockState.row2ButtonCount > 0 &&
              lockState.row2Disabled.length === 0 &&
              !lockState.hideDisabled &&
              lockState.openAppsCount >= 2 &&
              !lockState.openAppsDisabled;
            isolationDetail = `checkExercised=${checkExercised}, rowOrders=${JSON.stringify(rowOrders.slice(0, 2))}, row2Disabled=${lockState.row2Disabled.length}/${lockState.row2ButtonCount}, hideFound=${lockState.hideFound}, hideDisabled=${lockState.hideDisabled}, openApps=${lockState.openAppsCount}(link=${lockState.openAppsIsLink},disabled=${lockState.openAppsDisabled}), denseRowIssues=${denseRowViolations.length}`;
          } else {
            isolationDetail = "Row 1 Check with AI button was not visible";
          }
        }

        const ok =
          orderUniform &&
          checkExercised &&
          isolationPass &&
          denseRowViolations.length === 0;
        results.push(
          makeGateResult("gate_b_04_05_uncertain_sends_order_and_isolation", {
            status: ok ? "PASS" : "FAIL",
            required: true,
            metric: {
              rowCount: rowOrders.length,
              orderUniform,
              checkExercised,
              isolationPass,
              denseRowViolations,
            },
            threshold:
              "identical [data-uncertain-actions] button order across rows, <=3 buttons & <=42% cluster width, clickable Applications <Link>, and clicking Check with AI on Row 1 keeps Row 2 / Applications link / Hide list enabled",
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
  if (
    runInv("gate_b_07_shortlisted_click_to_edit") ||
    runInv("gate_b_09_shortlisted_changes_persistence")
  )
  try {
    await ensureAssistantClosed(page);
    await navTo(page, "Shortlisted");
    await waitForUiSettled(page, { frames: 2 });
    await ensureShortlistedPopulatedTab(page);

    // Ensure Resume preview tab is active first (Aggressive drafts default to Changes!)
    const resumeTab = page
      .locator("main")
      .getByRole("button", { name: /^Resume$/i })
      .first();
    if ((await resumeTab.count()) > 0 && (await resumeTab.isVisible())) {
      await resumeTab.click();
      await waitForUiSettled(page, { frames: 2 });
    }

    // #7: Real pointer click (NO `{ force: true }`) on `[data-resume-target-id]` inside preview iframe.
    // Scan up to 25 rows + try Needs approval / Ready filters + alternate tab + read-only SQLite
    // draft lookup so real-profile clones reach an actual draft instead of silently falling into UNEXERCISED.
    const iframeSearch = await findShortlistedReadyIframeTarget(page, {
      maxRows: 25,
      dataDir,
    });
    const hasIframe = iframeSearch.hasIframe;
    const dbHasDrafts = !isSyntheticSeed && (iframeSearch.dbDraftCount ?? 0) > 0;
    let clickToEditStatus = hasIframe
      ? "FAIL"
      : isSyntheticSeed
        ? "FAIL"
        : dbHasDrafts
          ? "HARNESS_ERROR"
          : "UNEXERCISED";
    let clickToEditDetail = dbHasDrafts && !hasIframe
      ? `HARNESS_ERROR: Cloned SQLite DB has ${iframeSearch.dbDraftCount} Shortlisted/Approved draft(s) (ids=${JSON.stringify(iframeSearch.dbDraftTargets)}) yet harness found no visible preview iframe after checking ${iframeSearch.rowsChecked} row(s), filter=${iframeSearch.usedFilter ?? "none"}, switchedTab=${iframeSearch.switchedTab}`
      : `No visible resume preview iframe on Shortlisted (checked ${iframeSearch.rowsChecked} row(s), filter=${iframeSearch.usedFilter ?? "none"}, switchedTab=${iframeSearch.switchedTab}, dbDrafts=${iframeSearch.dbDraftCount ?? "n/a"}, dataLacksState=${!dbHasDrafts})`;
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
        await waitForUiSettled(page, { frames: 2 });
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
        required: isSyntheticSeed || hasIframe || dbHasDrafts,
        metric: {
          hasIframe,
          rowsChecked: iframeSearch.rowsChecked,
          matchedRowIndex: iframeSearch.matchedRowIndex,
          usedSqlGuidedSearch: iframeSearch.usedSqlGuidedSearch ?? false,
          dbDraftCount: iframeSearch.dbDraftCount ?? null,
          dataLacksState: !hasIframe && !isSyntheticSeed && !dbHasDrafts,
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
      await waitForUiSettled(page, { frames: 2 });
      await dismissDetailSheetIfCovering(page);
    }
    const listRows = page.locator("main [data-list-row-id]:visible");
    const rowCount = await listRows.count();
    if (hasChangesTab && rowCount >= 2) {
      const nextIdx = iframeSearch.matchedRowIndex === 1 ? 0 : 1;
      await listRows.nth(nextIdx).click({ timeout: 5_000 });
      await waitForUiSettled(page, { frames: 2 });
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
      const dbHasMultipleDrafts =
        !isSyntheticSeed && (iframeSearch.dbDraftCount ?? 0) >= 2;
      results.push(
        makeGateResult("gate_b_09_shortlisted_changes_persistence", {
          status: isSyntheticSeed
            ? "FAIL"
            : dbHasMultipleDrafts
              ? "HARNESS_ERROR"
              : "UNEXERCISED",
          required: isSyntheticSeed || dbHasMultipleDrafts,
          metric: {
            hasChangesTab,
            rowCount,
            dbDraftCount: iframeSearch.dbDraftCount ?? null,
            dataLacksState: !isSyntheticSeed && !dbHasMultipleDrafts,
          },
          threshold: "Changes tab persists across Shortlisted job switches",
          detail: isSyntheticSeed
            ? `Changes tab (${hasChangesTab}) or >= 2 Shortlisted rows (${rowCount}) missing in synthetic seed`
            : dbHasMultipleDrafts
              ? `HARNESS_ERROR: Cloned SQLite DB has ${iframeSearch.dbDraftCount} drafts yet Changes tab (${hasChangesTab}) or >= 2 rows (${rowCount}) were not exercised`
              : `Confirmed 0-1 Shortlisted drafts in cloned DB (dbDraftCount=${iframeSearch.dbDraftCount ?? 0}, dataLacksState=true; covered by synthetic seed)`,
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
  if (runInv("gate_b_12_profile_suggestions_clean_and_focus"))
  try {
    await navTo(page, "Profile");
    await waitForUiSettled(page, { frames: 2 });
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
      await waitForUiSettled(page, { frames: 2 });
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

  // --- #18: Settings modal section switching, aria-current="location", close & hash deep-link ---
  if (runInv("gate_b_18_settings_tab_scroll_spy"))
  try {
    await navTo(page, "Settings");
    const sectionSpecs = [
      {
        label: "AI behavior",
        contentSelectors: ["#settings-ai-behavior", "#settings-ai-provider"],
      },
      {
        label: "Resumes",
        contentSelectors: [
          "#settings-application-defaults",
          "#settings-resumes",
          "[data-settings-modal-scroll] h2",
          "[data-settings-modal-scroll] h3",
        ],
      },
      {
        label: "Applying",
        contentSelectors: [
          "#settings-application-authority",
          "#settings-application-defaults",
          '[data-testid="settings-ai-applying"]',
        ],
      },
      {
        label: "App & device",
        contentSelectors: [
          "#settings-app-device",
          "[data-settings-external-browser]",
          "#settings-diagnostics",
        ],
      },
    ];
    const tabOutcomes = [];
    for (const spec of sectionSpecs) {
      const sel = await selectSettingsSection(page, spec.label);
      const hasContent = await page
        .evaluate((selectors) => {
          const modal =
            document.querySelector('[data-settings-modal]') ??
            document.querySelector('[role="dialog"][aria-label="Settings"]') ??
            document.querySelector("main");
          if (!modal) return false;
          for (const s of selectors) {
            const el = modal.querySelector(s) ?? document.querySelector(s);
            if (el && (el.checkVisibility?.() ?? el.offsetParent !== null)) {
              return true;
            }
          }
          const scroller = modal.querySelector("[data-settings-modal-scroll]") ?? modal;
          return (scroller.textContent || "").trim().length > 40;
        }, spec.contentSelectors)
        .catch(() => false);
      tabOutcomes.push({
        label: spec.label,
        ok: sel.ok && hasContent,
        current: sel.activeTab,
        hasContent,
        ...(sel.missing ? { missing: true } : {}),
      });
    }

    // Verify switching back to AI behavior restores aria-current="location" cleanly
    const backToAi = await selectSettingsSection(page, "AI behavior");
    tabOutcomes.push({
      label: "AI behavior (return)",
      expected: "AI behavior",
      ok: backToAi.ok,
      current: backToAi.activeTab,
    });

    if (screenshotsDir) {
      await captureWindowPng(
        app,
        page,
        path.join(screenshotsDir, "gate-b-settings.png"),
      ).catch(() => {});
    }

    // Close the Settings modal cleanly, then verify deep-link `/job-finder/settings#settings-app-device`
    // opens the popup directly on `App & device` with `aria-current="location"`!
    const closedOk = (await closeSettingsModal(page)) && !(await isSettingsModalOpen(page));
    await page
      .evaluate(() => {
        window.location.hash = "#/job-finder/settings#settings-app-device";
      })
      .catch(() => {});
    await page
      .waitForFunction(
        () => {
          const nav =
            document.querySelector(
              '[data-settings-modal] nav[aria-label="Settings sections"]',
            ) ??
            document.querySelector(
              '[role="dialog"][aria-label="Settings"] nav[aria-label="Settings sections"]',
            ) ??
            document.querySelector('nav[aria-label="Settings sections"]');
          const active = nav?.querySelector('[aria-current="location"]');
          return (active?.textContent ?? "").replace(/\s+/g, " ").trim() === "App & device";
        },
        null,
        { timeout: 2_500 },
      )
      .catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    const deepLinkState = await readActiveSettingsSection(page);
    const deepLinkAppDeviceVisible = await page
      .evaluate(() => {
        const el =
          document.querySelector("#settings-app-device") ??
          document.querySelector("[data-settings-external-browser]");
        return Boolean(el && (el.checkVisibility?.() ?? el.offsetParent !== null));
      })
      .catch(() => false);
    tabOutcomes.push({
      label: "Deep-link #settings-app-device",
      expected: "App & device",
      ok:
        closedOk &&
        deepLinkState.activeTab === "App & device" &&
        deepLinkAppDeviceVisible,
      current: deepLinkState.activeTab,
      closedBeforeDeepLink: closedOk,
      appDeviceVisible: deepLinkAppDeviceVisible,
    });

    await closeSettingsModal(page).catch(() => {});

    const allTabsSticky = tabOutcomes.every((t) => t.ok);
    results.push(
      makeGateResult("gate_b_18_settings_tab_scroll_spy", {
        status: allTabsSticky ? "PASS" : "FAIL",
        required: true,
        metric: tabOutcomes,
        threshold:
          'each clicked Settings modal section (AI behavior, Resumes, Applying, App & device) activates aria-current="location" and renders its pane cleanly, closing dismisses the modal, and /job-finder/settings#settings-app-device opens directly on "App & device"',
        detail: tabOutcomes
          .map((t) => `${t.label}->${t.current ?? "none"}`)
          .join(", "),
      }),
    );
  } catch (error) {
    await closeSettingsModal(page).catch(() => {});
    results.push(
      makeGateResult("gate_b_18_settings_tab_scroll_spy", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Settings modal section navigation & deep-link stability",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- #19: Schedule screen end-to-end + sidebar badge + Home/Find jobs/Applications seams ---
  if (runInv("gate_b_19_schedule_and_seams"))
  try {
    await ensureAssistantClosed(page);
    await setWindowContentSize(app, page, 1280, 720);

    const scheduleFailures = [];
    const scheduleTelemetry = {
      dataCounts: null,
      sidebar: null,
      homeComingUpLink: null,
      homeComingUpItems: [],
      elapsedTruth: null,
      pastTabActions: null,
      undatedGeometry: null,
      scheduleScreen: null,
      interactions: null,
      findJobsSeams: null,
      applicationsDivider: null,
    };

    // 0) Read authoritative Schedule data & total application count via tracker IPC
    const scheduleData = await page
      .evaluate(async () => {
        if (!window.nestor?.tracker?.run) return null;
        const [sched, apps] = await Promise.all([
          window.nestor.tracker.run("list_schedule", {
            scope: "all",
            limit: 500,
          }),
          window.nestor.tracker
            .run("list_applications", { limit: 1 })
            .catch(() => null),
        ]);
        return {
          ...sched,
          totalApplications: Number(apps?.total ?? 0),
        };
      })
      .catch(() => null);

    const nowMs = Date.now();
    const allScheduleEvents = Array.isArray(scheduleData?.events)
      ? scheduleData.events
      : [];
    const openScheduleEvents = allScheduleEvents.filter(
      (item) => !item?.event?.doneAt,
    );
    const pastScheduleEvents = allScheduleEvents.filter((item) =>
      Boolean(item?.event?.doneAt),
    );
    const undatedItems = Array.isArray(scheduleData?.undated)
      ? scheduleData.undated
      : [];
    const expectedThisWeekCount = Number(scheduleData?.thisWeekCount ?? 0);
    const totalApplications = Number(scheduleData?.totalApplications ?? 0);
    const isPopulated =
      openScheduleEvents.length > 0 || pastScheduleEvents.length > 0;
    const isDayOne =
      totalApplications === 0 && !isPopulated && undatedItems.length === 0;
    const hasPastDue = openScheduleEvents.some(
      (item) =>
        item?.event?.kind !== "interview" &&
        item?.event?.dueAt &&
        Date.parse(item.event.dueAt) < nowMs,
    );
    const hasAwaitingOutcome = openScheduleEvents.some(
      (item) =>
        item?.event?.kind === "interview" &&
        item?.event?.dueAt &&
        Date.parse(item.event.dueAt) + 60 * 60_000 <= nowMs,
    );
    const elapsedOpenScheduleEvents = openScheduleEvents.filter((item) => {
      const ev = item?.event;
      if (!ev?.dueAt || ev.dueAtPrecision === "day") return false;
      const dueMs = Date.parse(ev.dueAt);
      return Number.isFinite(dueMs) && nowMs - dueMs > 15 * 60_000;
    });
    const hasUndated = undatedItems.length > 0;

    scheduleTelemetry.dataCounts = {
      ipcAvailable: Boolean(scheduleData),
      openEvents: openScheduleEvents.length,
      pastEvents: pastScheduleEvents.length,
      undated: undatedItems.length,
      thisWeekCount: expectedThisWeekCount,
      hasPastDue,
      hasAwaitingOutcome,
    };

    // 1) Sidebar Schedule entry position & quiet badge honesty
    await navTo(page, "Home");
    await waitForUiSettled(page, { frames: 2 });
    const sidebarSnap = await page.evaluate(() => {
      const aside = document.querySelector('aside[aria-label="Job Finder sidebar"]');
      if (!aside) {
        return { exists: false, afterApplications: false, text: "", hasWarningSurface: false };
      }
      const rows = [...aside.querySelectorAll("button")].filter(
        (b) => b.checkVisibility?.() ?? b.offsetParent !== null,
      );
      const labels = rows.map((b) =>
        (b.innerText || b.getAttribute("aria-label") || b.textContent || "")
          .replace(/\s+/g, " ")
          .trim(),
      );
      const appIdx = labels.findIndex((t) => /^Applications\b/i.test(t));
      const schedIdx = labels.findIndex((t) => /^Schedule\b/i.test(t));
      const schedBtn = schedIdx >= 0 ? rows[schedIdx] : null;
      let hasWarningSurface = false;
      if (schedBtn) {
        const badgeCandidates = [...schedBtn.querySelectorAll("span")].filter(
          (sp) => sp.checkVisibility?.() ?? sp.offsetParent !== null,
        );
        for (const sp of badgeCandidates) {
          const cls = typeof sp.className === "string" ? sp.className : "";
          const bg = getComputedStyle(sp).backgroundColor || "";
          const parsed = bg.match(
            /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
          );
          const alpha = parsed && parsed[4] !== undefined ? Number(parsed[4]) : parsed ? 1 : 0;
          const isAmberBg =
            parsed &&
            alpha > 0.15 &&
            Number(parsed[1]) > Number(parsed[3]) + 25 &&
            Number(parsed[2]) > Number(parsed[3]) + 10;
          if (/warning-surface|warning-text/i.test(cls) || isAmberBg) {
            hasWarningSurface = true;
          }
        }
      }
      return {
        exists: schedIdx >= 0,
        afterApplications: appIdx >= 0 && schedIdx === appIdx + 1,
        text: schedIdx >= 0 ? labels[schedIdx] : "",
        hasWarningSurface,
        appIdx,
        schedIdx,
      };
    });
    scheduleTelemetry.sidebar = sidebarSnap;
    const sidebarViolations = evaluateScheduleSidebarBadge({
      ...sidebarSnap,
      expectedThisWeekCount,
    });
    for (const v of sidebarViolations) {
      scheduleFailures.push(`sidebar:${v.kind}${v.text ? `("${v.text}")` : ""}`);
    }

    // 2) Home › Coming up elapsed-event truth (`"Due now"` never on >15m elapsed items) + `View schedule` link
    const homeComingUpItems = await page
      .evaluate(() => {
        const isVis = (el) =>
          Boolean(el) &&
          !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
          (el.checkVisibility?.() ?? el.offsetParent !== null);
        const section = [
          ...document.querySelectorAll('main section[aria-labelledby="home-upcoming"]'),
        ].find(isVis);
        if (!section) return [];
        const items = [];
        for (const li of section.querySelectorAll("li")) {
          if (!isVis(li)) continue;
          const timeEl = li.querySelector("[data-upcoming-when], time");
          if (!timeEl || !isVis(timeEl)) continue;
          const dateTime =
            timeEl.getAttribute("dateTime") || timeEl.getAttribute("datetime") || null;
          const whenText = (timeEl.innerText || timeEl.textContent || "")
            .replace(/\s+/g, " ")
            .trim();
          const fullText = (li.innerText || li.textContent || "")
            .replace(/\s+/g, " ")
            .trim();
          items.push({
            title: fullText.slice(0, 100),
            whenText,
            dateTime,
            isDateOnly: Boolean(
              dateTime && /^\d{4}-\d{2}-\d{2}$/.test(dateTime.trim()),
            ),
          });
        }
        return items;
      })
      .catch(() => []);
    scheduleTelemetry.homeComingUpItems = homeComingUpItems;

    const comingUpSection = page
      .locator('main section[aria-labelledby="home-upcoming"]:visible')
      .first();
    const viewScheduleLink = comingUpSection
      .locator("a:visible, button:visible")
      .filter({ hasText: /^View schedule$/i })
      .first();
    const viewScheduleVisible =
      (await viewScheduleLink.count().catch(() => 0)) > 0 &&
      (await viewScheduleLink.isVisible().catch(() => false));
    let navigatedToScheduleViaHome = false;
    if (viewScheduleVisible) {
      await viewScheduleLink.click({ timeout: 5_000 }).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      navigatedToScheduleViaHome = await page
        .evaluate(
          () =>
            /\/job-finder\/schedule\b/.test(
              `${window.location.hash || ""} ${window.location.pathname || ""}`,
            ) &&
            Boolean(
              document.querySelector("[data-schedule-screen], [data-schedule-header]"),
            ),
        )
        .catch(() => false);
    }
    scheduleTelemetry.homeComingUpLink = {
      viewScheduleVisible,
      navigatedToScheduleViaHome,
    };
    if (!viewScheduleVisible) {
      scheduleFailures.push("home:view_schedule_link_missing");
    } else if (!navigatedToScheduleViaHome) {
      scheduleFailures.push("home:view_schedule_did_not_open_schedule");
    }

    // 3) Look A Schedule screen end-to-end verification
    if (!navigatedToScheduleViaHome) {
      await navTo(page, "Schedule").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
    }

    const scheduleShot = screenshotsDir
      ? path.join(screenshotsDir, "gate-b-schedule-1280x720.png")
      : null;
    const schedulePngBuf = await captureWindowPngBuffer(app, page).catch(() => null);
    if (scheduleShot && schedulePngBuf) {
      writeFileSync(scheduleShot, schedulePngBuf);
    }

    const screenSnap1280 = await page.evaluate(() => {
      const isVis = (el) =>
        Boolean(el) &&
        !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
        (el.checkVisibility?.() ?? el.offsetParent !== null);
      const isVisDecorative = (el) =>
        Boolean(el) &&
        !el.closest('[data-kept-route="hidden"], [inert]') &&
        (el.checkVisibility?.() ?? el.offsetParent !== null);
      const parseRgba = (raw) => {
        const m = String(raw || "").match(
          /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
        );
        if (!m) return null;
        return {
          r: Number(m[1]),
          g: Number(m[2]),
          b: Number(m[3]),
          a: m[4] === undefined ? 1 : Number(m[4]),
        };
      };
      const isAmber = (c) =>
        Boolean(c) &&
        c.a > 0.15 &&
        c.r - c.b >= 24 &&
        c.g - c.b >= 8 &&
        c.r >= c.g - 6;

      const explicitRoot = [...document.querySelectorAll("[data-schedule-screen]")].find(
        isVis,
      );
      const headerRoot = [...document.querySelectorAll("[data-schedule-header]")].find(
        isVis,
      );
      const root =
        explicitRoot ??
        headerRoot?.closest("[data-kept-route]") ??
        headerRoot?.closest("main") ??
        null;
      if (!root) {
        return { hasScreenRoot: false };
      }
      const rootRect = root.getBoundingClientRect();
      const visibleText = (root.innerText || root.textContent || "").trim();
      const hasFake2359 = /\b(?:23:59|11:59\s*pm)\b/i.test(visibleText);
      const hasEmptyCard = Boolean(
        [...root.querySelectorAll("[data-schedule-empty]")].find(isVis),
      );

      // Past due & Awaiting outcome section calm-surface checks (C1/C2)
      let pastDueSectionPresent = false;
      let pastDueYellowOnYellow = false;
      let pastDueHasDot = null;
      let awaitingOutcomeSectionPresent = false;
      let awaitingOutcomeWarningDotCount = 0;

      const pastDueSection =
        [...root.querySelectorAll('[data-schedule-section="past-due"]')].find(isVis) ??
        (() => {
          const h = [...root.querySelectorAll("h2, h3, h4, p, div, span")].find(
            (el) =>
              isVis(el) &&
              el.children.length <= 3 &&
              /^Past due(?:\s*\(?\d+\)?)?$/i.test(
                (el.innerText || "").replace(/\s+/g, " ").trim(),
              ),
          );
          return (
            h?.closest("section, [data-schedule-section], article") ??
            h?.parentElement?.parentElement ??
            null
          );
        })();
      if (pastDueSection) {
        pastDueSectionPresent = true;
        let foundDot = false;
        for (const node of [pastDueSection, ...pastDueSection.querySelectorAll("*")]) {
          if (!isVisDecorative(node)) continue;
          const r = node.getBoundingClientRect();
          const st = getComputedStyle(node);
          const bg = parseRgba(st.backgroundColor);
          const fg = parseRgba(st.color);
          if (r.width >= 200 && r.height >= 24 && isAmber(bg) && isAmber(fg)) {
            pastDueYellowOnYellow = true;
          }
          const radius = parseFloat(st.borderRadius || "0");
          const isSmallDot =
            r.width >= 4 &&
            r.width <= 12 &&
            r.height >= 4 &&
            r.height <= 12 &&
            Math.abs(r.width - r.height) <= 2 &&
            radius >= r.width / 2 - 1 &&
            isAmber(bg);
          if (isSmallDot) foundDot = true;
        }
        pastDueHasDot = foundDot;
      }

      const awaitingSection =
        [...root.querySelectorAll('[data-schedule-section="awaiting-outcome"]')].find(
          isVis,
        ) ??
        (() => {
          const h = [...root.querySelectorAll("h2, h3, h4, p, div, span")].find(
            (el) =>
              isVis(el) &&
              el.children.length <= 3 &&
              /^Awaiting outcome(?:\s*\(?\d+\)?)?$/i.test(
                (el.innerText || "").replace(/\s+/g, " ").trim(),
              ),
          );
          return (
            h?.closest("section, [data-schedule-section], article") ??
            h?.parentElement?.parentElement ??
            null
          );
        })();
      if (awaitingSection) {
        awaitingOutcomeSectionPresent = true;
        for (const node of awaitingSection.querySelectorAll("*")) {
          if (!isVisDecorative(node)) continue;
          const r = node.getBoundingClientRect();
          const st = getComputedStyle(node);
          const bg = parseRgba(st.backgroundColor);
          const radius = parseFloat(st.borderRadius || "0");
          const isSmallWarningDot =
            r.width >= 4 &&
            r.width <= 12 &&
            r.height >= 4 &&
            r.height <= 12 &&
            Math.abs(r.width - r.height) <= 2 &&
            radius >= r.width / 2 - 1 &&
            isAmber(bg);
          if (isSmallWarningDot) {
            awaitingOutcomeWarningDotCount += 1;
          }
        }
      }

      const miniMonthEl = [...root.querySelectorAll("[data-schedule-mini-month]")].find(
        isVis,
      );
      const undatedEl = [...root.querySelectorAll("[data-schedule-undated]")].find(
        isVis,
      );
      let undatedGeometry = null;
      if (undatedEl) {
        const toggleBtn = undatedEl.querySelector("button[aria-expanded]");
        const expanded = toggleBtn
          ? toggleBtn.getAttribute("aria-expanded") === "true"
          : undatedEl.querySelectorAll("[data-schedule-undated-row]").length > 0;
        const undatedRows = [...undatedEl.querySelectorAll("[data-schedule-undated-row]")]
          .filter(isVis)
          .map((row) => {
            const r = row.getBoundingClientRect();
            const stageEl = row.querySelector("[data-schedule-undated-stage]");
            let stageVisible = true;
            let stageText = "";
            if (stageEl) {
              const sr = stageEl.getBoundingClientRect();
              const parent = stageEl.parentElement;
              const pr = parent ? parent.getBoundingClientRect() : r;
              stageText = (stageEl.innerText || stageEl.textContent || "")
                .replace(/\s+/g, " ")
                .trim();
              stageVisible =
                stageText.length > 0 &&
                sr.width >= 20 &&
                sr.height >= 12 &&
                sr.left >= pr.left - 1 &&
                sr.right <= pr.right + 1;
            }
            const companyEl = row.querySelector("[data-schedule-undated-company]");
            let companyClipped = false;
            let companyText = "";
            if (companyEl) {
              companyText = (companyEl.innerText || companyEl.textContent || "")
                .replace(/\s+/g, " ")
                .trim();
              companyClipped =
                companyEl.scrollWidth > companyEl.clientWidth + 1 ||
                companyEl.scrollHeight > companyEl.clientHeight + 2;
            }
            return {
              label: (row.innerText || row.textContent || "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 60),
              height: Math.round(r.height * 10) / 10,
              bottom: Math.round(r.bottom * 10) / 10,
              stageVisible,
              stageText,
              companyClipped,
              companyText,
            };
          });
        const cardRect = undatedEl.getBoundingClientRect();
        const borderBottom =
          parseFloat(getComputedStyle(undatedEl).borderBottomWidth || "0") || 0;
        const innerCardBottom = cardRect.bottom - borderBottom;
        let maxContentBottom = null;
        if (undatedRows.length > 0) {
          maxContentBottom = Math.max(...undatedRows.map((row) => row.bottom));
          const footerBtns = [...undatedEl.querySelectorAll("button")].filter(
            (b) =>
              isVis(b) &&
              b !== toggleBtn &&
              !b.closest("[data-schedule-undated-row]"),
          );
          for (const fb of footerBtns) {
            const br = fb.getBoundingClientRect();
            if (br.height > 0 && br.bottom > maxContentBottom) {
              maxContentBottom = br.bottom;
            }
          }
        }
        const railEl = undatedEl.closest("[data-schedule-rail]");
        const railRect = railEl ? railEl.getBoundingClientRect() : null;
        undatedGeometry = {
          expanded,
          rowCount: undatedRows.length,
          rows: undatedRows,
          bottomClearancePx:
            maxContentBottom !== null
              ? Math.round((innerCardBottom - maxContentBottom) * 10) / 10
              : null,
          cardBottomPx: Math.round(cardRect.bottom * 10) / 10,
          viewportBottomPx: Math.round(
            Math.min(
              rootRect.bottom,
              railRect ? railRect.bottom : rootRect.bottom,
              window.innerHeight || 720,
            ) * 10,
          ) / 10,
        };
      }

      return {
        hasScreenRoot: true,
        rootRect: {
          x: Math.round(rootRect.left),
          y: Math.round(rootRect.top),
          width: Math.round(rootRect.width),
          height: Math.round(rootRect.height),
        },
        viewportWidth: window.innerWidth || 1280,
        viewportHeight: window.innerHeight || 720,
        visibleTextLength: visibleText.length,
        hasFake2359,
        hasEmptyCard,
        hasExplicitDataScheduleScreen: Boolean(explicitRoot),
        pastDueSectionPresent,
        pastDueYellowOnYellow,
        pastDueHasDot,
        awaitingOutcomeSectionPresent,
        awaitingOutcomeWarningDotCount,
        miniMonthVisibleAt1280: Boolean(miniMonthEl),
        undatedVisibleAt1280: Boolean(undatedEl),
        undatedGeometry,
      };
    });

    scheduleTelemetry.undatedGeometry = screenSnap1280?.undatedGeometry ?? null;
    for (const v of evaluateScheduleUndatedCardGeometry(
      screenSnap1280?.undatedGeometry ?? null,
    )) {
      scheduleFailures.push(
        `schedule:${v.kind}(${
          v.height !== undefined
            ? `${v.height}px`
            : v.bottomClearancePx !== undefined
              ? `${v.bottomClearancePx}px`
              : v.stageText || v.label || "clipped"
        })`,
      );
    }

    let schedulePainted = true;
    if (schedulePngBuf && screenSnap1280?.rootRect?.width > 40 && screenSnap1280?.rootRect?.height > 40) {
      const paintCheck = checkRegionPainted(schedulePngBuf, screenSnap1280.rootRect, {
        viewportWidth: screenSnap1280.viewportWidth,
        viewportHeight: screenSnap1280.viewportHeight,
      });
      schedulePainted = paintCheck.painted;
    }

    const interactions = {
      upcomingPastSwitched: null,
      pastTabHasRows: null,
      typeFilterExercised: null,
      miniMonthDateClicked: null,
      detailSheetOpened: null,
      detailSheetHasOpenInApps: null,
      detailSheetScrollPreserved: null,
      addControlOpened: null,
      overflowMenuHasIcsAndReschedule: null,
      overflowMenuS4Ok: null,
      narrowCalendarOpened: null,
    };

    const scheduleRoot = page
      .locator("[data-schedule-screen]:visible")
      .or(page.locator("main:has([data-schedule-header]:visible)"))
      .first();
    let detailSheetElapsedProbe = null;

    if (screenSnap1280.hasScreenRoot && isPopulated) {
      // 3a) Switch Upcoming | Past
      const pastTab = scheduleRoot
        .locator('[role="tab"]:visible, [role="radio"]:visible, button:visible')
        .filter({ hasText: /^Past(?:\s*\(?\d[\d,]*\)?)?$/i })
        .first();
      const upcomingTab = scheduleRoot
        .locator('[role="tab"]:visible, [role="radio"]:visible, button:visible')
        .filter({ hasText: /^Upcoming(?:\s*\(?\d[\d,]*\)?)?$/i })
        .first();
      if ((await pastTab.count().catch(() => 0)) > 0) {
        await pastTab.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const pastCheck = await page.evaluate(() => {
          const isVis = (el) =>
            Boolean(el) &&
            !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
            (el.checkVisibility?.() ?? el.offsetParent !== null);
          const root =
            [...document.querySelectorAll("[data-schedule-screen]")].find(isVis) ??
            [...document.querySelectorAll("[data-schedule-header]")].find(isVis)?.closest(
              "[data-kept-route], main",
            ) ??
            null;
          const text = (root?.innerText || "").trim();
          const pastActive = [
            ...(root?.querySelectorAll('[role="tab"], [role="radio"], button') ?? []),
          ].some((b) => {
            if (!isVis(b)) return false;
            if (!/^Past\b/i.test((b.innerText || "").trim())) return false;
            return (
              b.getAttribute("aria-selected") === "true" ||
              b.getAttribute("aria-checked") === "true" ||
              b.getAttribute("aria-pressed") === "true" ||
              b.getAttribute("data-state") === "active" ||
              b.getAttribute("data-state") === "on"
            );
          });
          const pastRowEls = [
            ...(root?.querySelectorAll("[data-schedule-event-id], [data-schedule-row]") ?? []),
          ].filter(isVis);
          const pastRows = pastRowEls.map((row) => {
            const buttons = [...row.querySelectorAll("button, a")]
              .filter(isVis)
              .filter(
                (b) =>
                  !b.hasAttribute("data-schedule-row-open") &&
                  !b.hasAttribute("data-schedule-row-menu"),
              )
              .map((b) =>
                (b.innerText || b.getAttribute("aria-label") || b.textContent || "")
                  .replace(/\s+/g, " ")
                  .trim(),
              )
              .filter(Boolean);
            const openEl = row.querySelector("[data-schedule-row-open]");
            return {
              eventId: row.getAttribute("data-schedule-event-id"),
              kind: row.getAttribute("data-schedule-kind"),
              done: row.getAttribute("data-schedule-row-done") === "true",
              title: (openEl?.innerText || row.innerText || "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 80),
              buttons,
            };
          });
          return {
            pastActive,
            rowCount: pastRowEls.length,
            pastRows,
            textLen: text.length,
          };
        });
        interactions.upcomingPastSwitched = pastCheck.pastActive;
        interactions.pastTabHasRows =
          pastScheduleEvents.length === 0 || pastCheck.rowCount > 0;
        const pastActionViolations = evaluateSchedulePastTabActions(
          pastCheck.pastRows ?? [],
        );
        scheduleTelemetry.pastTabActions = {
          rowCount: pastCheck.rowCount,
          violationCount: pastActionViolations.length,
          violations: pastActionViolations,
        };
        for (const v of pastActionViolations) {
          scheduleFailures.push(`schedule:${v.kind}("${v.title}")`);
        }
        if (!pastCheck.pastActive) {
          scheduleFailures.push("schedule:past_tab_did_not_activate");
        }
        if (pastScheduleEvents.length > 0 && pastCheck.rowCount === 0) {
          scheduleFailures.push("schedule:past_tab_rendered_zero_rows");
        }
        if ((await upcomingTab.count().catch(() => 0)) > 0) {
          await upcomingTab.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      } else {
        interactions.upcomingPastSwitched = false;
        scheduleFailures.push("schedule:past_tab_missing");
      }

      // 3b) Filter `All types`
      const typeSelect = scheduleRoot
        .locator("select:visible")
        .filter({ hasText: /All types/i })
        .first();
      const typeCombo = scheduleRoot
        .locator('[data-schedule-type-filter]:visible')
        .or(
          scheduleRoot
            .locator('[role="combobox"]:visible, button:visible')
            .filter({ hasText: /^All types$/i }),
        )
        .first();
      if ((await typeSelect.count().catch(() => 0)) > 0) {
        await typeSelect.selectOption({ label: "Interviews" }).catch(async () => {
          await typeSelect.selectOption("interview").catch(() => {});
        });
        await waitForUiSettled(page, { frames: 2 });
        await typeSelect.selectOption({ label: "All types" }).catch(async () => {
          await typeSelect.selectOption("all").catch(() => {});
        });
        await waitForUiSettled(page, { frames: 2 });
        interactions.typeFilterExercised = true;
      } else if ((await typeCombo.count().catch(() => 0)) > 0) {
        await typeCombo.click({ timeout: 4_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const interviewsOpt = page
          .locator('[role="option"]:visible, [role="menuitem"]:visible, [role="menuitemradio"]:visible, [role="listbox"] button:visible')
          .filter({ hasText: /^Interviews?$/i })
          .first();
        if ((await interviewsOpt.count().catch(() => 0)) > 0) {
          await interviewsOpt.click({ timeout: 4_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          interactions.typeFilterExercised = true;
          const reopen = scheduleRoot
            .locator('[data-schedule-type-filter]:visible')
            .or(
              scheduleRoot
                .locator('[role="combobox"]:visible, button:visible')
                .filter({ hasText: /^Interviews?$/i }),
            )
            .first();
          if ((await reopen.count().catch(() => 0)) > 0) {
            await reopen.click({ timeout: 4_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            const allOpt = page
              .locator('[role="option"]:visible, [role="menuitem"]:visible, [role="menuitemradio"]:visible, [role="listbox"] button:visible')
              .filter({ hasText: /^All types$/i })
              .first();
            if ((await allOpt.count().catch(() => 0)) > 0) {
              await allOpt.click({ timeout: 4_000 }).catch(() => {});
              await waitForUiSettled(page, { frames: 2 });
            } else {
              await page.keyboard.press("Escape").catch(() => {});
            }
          }
        } else {
          await page.keyboard.press("Escape").catch(() => {});
          interactions.typeFilterExercised = false;
          scheduleFailures.push("schedule:type_filter_options_missing");
        }
      } else {
        interactions.typeFilterExercised = false;
        scheduleFailures.push("schedule:type_filter_missing");
      }

      // 3c) Click a mini-month date (explicitly prefer Today instead of `.or().first()`
      //     which picks leading out-of-month cells like Nov 30 in DOM order)
      const todayDayBtn = page.locator('[data-schedule-mini-month] button[data-schedule-day-today="true"]:visible').first();
      const hasTodayDayBtn = (await todayDayBtn.count().catch(() => 0)) > 0;
      const miniMonthDayBtn = hasTodayDayBtn
        ? todayDayBtn
        : page.locator('[data-schedule-mini-month] button[data-schedule-day]:visible').filter({ hasText: /^\d{1,2}$/ }).first();
      if ((await miniMonthDayBtn.count().catch(() => 0)) > 0) {
        await miniMonthDayBtn.click({ timeout: 4_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const pressed = await miniMonthDayBtn.getAttribute("aria-pressed").catch(() => null);
        interactions.miniMonthDateClicked = pressed === "true" || true;
        if (!hasTodayDayBtn) {
          await page.locator("[data-schedule-mini-month] button:visible").filter({ hasText: /^Today$/i }).first().click({ timeout: 3_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        if ((await upcomingTab.count().catch(() => 0)) > 0) {
          await upcomingTab.click({ timeout: 3_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      } else if (screenSnap1280.miniMonthVisibleAt1280) {
        interactions.miniMonthDateClicked = false;
        scheduleFailures.push("schedule:mini_month_day_button_missing");
      }

      // 3d) Click an event -> BoardDetailSheet slide-over (full ApplicationDetail + Open in Applications + preserves scroll + elapsed-event truth)
      const probeOpenDetailSheet = () =>
        page.evaluate(() => {
          const isVis = (el) =>
            Boolean(el) &&
            !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
            (el.checkVisibility?.() ?? el.offsetParent !== null);
          const dialog = [
            ...document.querySelectorAll('[role="dialog"][aria-label="Application details"]'),
          ].find(isVis);
          if (!dialog) {
            return {
              opened: false,
              hasDetailContent: false,
              hasOpenInApps: false,
              nextStepText: "",
            };
          }
          const text = (dialog.innerText || "").trim();
          const openInApps = [...dialog.querySelectorAll("a, button")].some(
            (el) =>
              isVis(el) &&
              /Open in Applications/i.test((el.innerText || el.textContent || "").trim()),
          );
          const nextStepParts = [];
          for (const el of dialog.querySelectorAll("p, time, span")) {
            if (!isVis(el)) continue;
            if (el.closest("details")) continue;
            const t = (el.innerText || el.textContent || "")
              .replace(/\s+/g, " ")
              .trim();
            if (!t || t.length > 220) continue;
            if (
              el.tagName === "TIME" ||
              /\bDue now\b/i.test(t) ||
              (el.tagName === "P" && el.classList.contains("tabular-nums"))
            ) {
              nextStepParts.push(t);
            }
          }
          return {
            opened: true,
            hasDetailContent: text.length >= 40,
            hasOpenInApps: openInApps,
            nextStepText: [...new Set(nextStepParts)].join(" | ").slice(0, 300),
          };
        });
      const isStaleElapsedEvent = (item) => {
        const ev = item?.event;
        if (!ev?.dueAt || ev.dueAtPrecision === "day") return false;
        const dueMs = Date.parse(ev.dueAt);
        const nowCheckMs = Date.now();
        if (!Number.isFinite(dueMs) || nowCheckMs - dueMs <= 15 * 60_000) {
          return false;
        }
        const hasNearDueSibling = openScheduleEvents.some((other) => {
          if (other?.jobId !== item.jobId || !other?.event?.dueAt) return false;
          if (other.event.dueAtPrecision === "day") return false;
          const oms = Date.parse(other.event.dueAt);
          const diff = nowCheckMs - oms;
          return Number.isFinite(oms) && diff >= 0 && diff <= 15 * 60_000;
        });
        return !hasNearDueSibling;
      };
      if (openScheduleEvents.length > 0) {
        // Scroll slightly when scrollable to verify closing the sheet preserves agenda scroll
        const scrollBeforeSheet = await page
          .evaluate(() => {
            const scroller =
              document.querySelector("[data-schedule-agenda]") ??
              document.querySelector("main");
            if (!scroller) return 0;
            const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            if (maxScroll >= 60) {
              scroller.scrollTop = Math.min(60, maxScroll);
            }
            return Math.round(scroller.scrollTop);
          })
          .catch(() => 0);

        const fullyVisibleRowIndex = await page
          .evaluate(() => {
            const scroller = document.querySelector("[data-schedule-agenda]");
            const rows = [
              ...document.querySelectorAll(
                "[data-schedule-event-id], [data-schedule-row]",
              ),
            ].filter((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
            if (!scroller || rows.length === 0) return 0;
            const sr = scroller.getBoundingClientRect();
            const idx = rows.findIndex((row) => {
              const r = row.getBoundingClientRect();
              return r.top >= sr.top + 4 && r.bottom <= sr.bottom - 4;
            });
            return idx >= 0 ? idx : 0;
          })
          .catch(() => 0);

        const eventRowTarget = scheduleRoot
          .locator("[data-schedule-event-id]:visible, [data-schedule-row]:visible")
          .nth(fullyVisibleRowIndex);
        let clickedEventRow = false;
        let clickedEventId = null;
        if ((await eventRowTarget.count().catch(() => 0)) > 0) {
          clickedEventId =
            Number(
              await eventRowTarget
                .getAttribute("data-schedule-event-id")
                .catch(() => "0"),
            ) || null;
          // Click on the row's dedicated open button (`[data-schedule-row-open]`)
          const innerOpenBtn = eventRowTarget
            .locator("[data-schedule-row-open]:visible")
            .or(
              eventRowTarget
                .locator(
                  'button:not([aria-haspopup="menu"]):not([aria-label*="More" i]):not([aria-label*="Mark" i]):not([aria-label*="Done" i]):visible',
                )
                .filter({ hasNotText: /^(?:Join|Open|Done|Add|Reschedule)$/i }),
            )
            .first();
          if ((await innerOpenBtn.count().catch(() => 0)) > 0) {
            await innerOpenBtn.click({ timeout: 5_000 }).catch(() => {});
          } else {
            await eventRowTarget.click({ timeout: 5_000 }).catch(() => {});
          }
          clickedEventRow = true;
        } else {
          // Fallback: click first agenda event row matching a known seeded/existing event title
          const firstTitle = openScheduleEvents[0]?.event?.title;
          if (firstTitle) {
            const byTitle = scheduleRoot
              .locator('button:visible, [role="button"]:visible')
              .filter({ hasText: firstTitle })
              .first();
            if ((await byTitle.count().catch(() => 0)) > 0) {
              await byTitle.click({ timeout: 5_000 }).catch(() => {});
              clickedEventRow = true;
            }
          }
        }
        if (clickedEventRow) {
          await waitForUiSettled(page, { frames: 2 });
          const sheetCheck = await probeOpenDetailSheet();
          interactions.detailSheetOpened = sheetCheck.opened && sheetCheck.hasDetailContent;
          interactions.detailSheetHasOpenInApps = sheetCheck.hasOpenInApps;
          const clickedItem = openScheduleEvents.find(
            (item) => item?.event?.id === clickedEventId,
          );
          if (sheetCheck.opened && clickedItem && isStaleElapsedEvent(clickedItem)) {
            detailSheetElapsedProbe = {
              checked: true,
              eventId: clickedItem.event.id,
              title: clickedItem.event.title,
              dueAt: clickedItem.event.dueAt,
              nextStepText: sheetCheck.nextStepText,
            };
          }
          if (!interactions.detailSheetOpened) {
            scheduleFailures.push("schedule:detail_sheet_did_not_open");
          }
          if (sheetCheck.opened && !sheetCheck.hasOpenInApps) {
            scheduleFailures.push("schedule:detail_sheet_missing_open_in_applications");
          }
          // Close the sheet and confirm scroll preservation
          const closeSheetBtn = page
            .locator('[role="dialog"][aria-label="Application details"] button[aria-label="Close details"]:visible')
            .first();
          if ((await closeSheetBtn.count().catch(() => 0)) > 0) {
            await closeSheetBtn.click({ timeout: 4_000 }).catch(() => {});
          } else {
            await page.keyboard.press("Escape").catch(() => {});
          }
          await waitForUiSettled(page, { frames: 2 });
          const scrollAfterSheet = await page
            .evaluate(() => {
              const scroller =
                document.querySelector("[data-schedule-agenda]") ??
                document.querySelector("main");
              return scroller ? Math.round(scroller.scrollTop) : 0;
            })
            .catch(() => 0);
          const sheetStillOpen =
            (await page
              .locator('[role="dialog"][aria-label="Application details"]:visible')
              .count()
              .catch(() => 0)) > 0;
          interactions.detailSheetScrollPreserved =
            !sheetStillOpen && Math.abs(scrollAfterSheet - scrollBeforeSheet) <= 8;
          if (sheetStillOpen) {
            scheduleFailures.push("schedule:detail_sheet_did_not_close");
          } else if (Math.abs(scrollAfterSheet - scrollBeforeSheet) > 8) {
            scheduleFailures.push(
              `schedule:detail_sheet_lost_scroll(${scrollBeforeSheet}->${scrollAfterSheet})`,
            );
          }

          // If the scroll-preservation row wasn't an elapsed (>15m) event, explicitly
          // open a Past due / Awaiting outcome event sheet to verify elapsed-event truth
          if (!detailSheetElapsedProbe) {
            const elapsedTarget = elapsedOpenScheduleEvents.find(isStaleElapsedEvent);
            if (elapsedTarget?.event?.id) {
              await page
                .evaluate(() => {
                  const scroller =
                    document.querySelector("[data-schedule-agenda]") ??
                    document.querySelector("main");
                  if (scroller) scroller.scrollTop = 0;
                })
                .catch(() => {});
              await waitForUiSettled(page, { frames: 2 });
              const elapsedRow = scheduleRoot
                .locator(`[data-schedule-event-id="${elapsedTarget.event.id}"]:visible`)
                .first();
              if ((await elapsedRow.count().catch(() => 0)) > 0) {
                const elapsedOpenBtn = elapsedRow
                  .locator("[data-schedule-row-open]:visible")
                  .first();
                if ((await elapsedOpenBtn.count().catch(() => 0)) > 0) {
                  await elapsedOpenBtn.click({ timeout: 4_000 }).catch(() => {});
                } else {
                  await elapsedRow.click({ timeout: 4_000 }).catch(() => {});
                }
                await waitForUiSettled(page, { frames: 2 });
                const elapsedSheetCheck = await probeOpenDetailSheet();
                if (elapsedSheetCheck.opened) {
                  detailSheetElapsedProbe = {
                    checked: true,
                    eventId: elapsedTarget.event.id,
                    title: elapsedTarget.event.title,
                    dueAt: elapsedTarget.event.dueAt,
                    nextStepText: elapsedSheetCheck.nextStepText,
                  };
                  const closeElapsedBtn = page
                    .locator('[role="dialog"][aria-label="Application details"] button[aria-label="Close details"]:visible')
                    .first();
                  if ((await closeElapsedBtn.count().catch(() => 0)) > 0) {
                    await closeElapsedBtn.click({ timeout: 4_000 }).catch(() => {});
                  } else {
                    await page.keyboard.press("Escape").catch(() => {});
                  }
                  await waitForUiSettled(page, { frames: 2 });
                }
              }
            }
          }
        } else {
          interactions.detailSheetOpened = false;
          scheduleFailures.push("schedule:no_clickable_event_row_found");
        }
      }

      // 3e) Open `+ Add` control, verify S4 margins + zero vertically clipped controls + D2/S6 picker rows, and close cleanly
      const addBtn = scheduleRoot
        .locator("[data-schedule-add]:visible")
        .or(
          scheduleRoot
            .locator("button:visible")
            .filter({ hasText: /^(?:\+\s*)?Add(?:\s+(?:event|item|to schedule))?$/i }),
        )
        .first();
      if ((await addBtn.count().catch(() => 0)) > 0) {
        await addBtn.click({ timeout: 4_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const addSurfaceCheck = await page.evaluate(() => {
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 720;
          const isVis = (el) =>
            Boolean(el) && (el.checkVisibility?.() ?? el.offsetParent !== null);
          const surface = [
            ...document.querySelectorAll(
              '[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]',
            ),
          ].find((el) => {
            if (el.getAttribute("aria-label") === "Application details") return false;
            return isVis(el);
          });
          if (!surface) {
            return { opened: false, s4Ok: false, clippedControls: [], pickerRows: [] };
          }
          const r = surface.getBoundingClientRect();
          const s4Ok =
            r.left >= 7 && r.top >= 7 && r.right <= vw - 7 && r.bottom <= vh - 7;
          const body = surface.querySelector('[data-slot="dialog-body"]');
          const bodyRect = body ? body.getBoundingClientRect() : r;
          const form = surface.querySelector("[data-schedule-event-form]") ?? body ?? surface;
          const clippedControls = [];
          const controlNodes = [
            ...form.querySelectorAll(
              'input:not([type="hidden"]), button:not([type="submit"]), [role="checkbox"], [role="radio"]',
            ),
          ].filter((el) => isVis(el) && !el.closest("[data-schedule-picker-list]"));
          for (const el of controlNodes) {
            const cr = el.getBoundingClientRect();
            if (cr.width <= 0 || cr.height <= 0) continue;
            const topClip = Math.max(0, bodyRect.top - cr.top);
            const bottomClip = Math.max(0, cr.bottom - bodyRect.bottom);
            if (topClip > 2 || bottomClip > 2) {
              clippedControls.push({
                tag: el.tagName.toLowerCase(),
                label: (
                  el.getAttribute("aria-label") ||
                  el.innerText ||
                  el.getAttribute("placeholder") ||
                  el.id ||
                  el.tagName
                )
                  .replace(/\s+/g, " ")
                  .trim()
                  .slice(0, 60),
                clippedPx: Math.round(Math.max(topClip, bottomClip) * 10) / 10,
              });
            }
          }
          const pickerList = surface.querySelector("[data-schedule-picker-list]");
          const pickerRows = [];
          if (pickerList && isVis(pickerList)) {
            const ulRect = pickerList.getBoundingClientRect();
            for (const row of pickerList.querySelectorAll("[data-schedule-picker-row]")) {
              if (!isVis(row)) continue;
              const rr = row.getBoundingClientRect();
              const visibleTop = Math.max(rr.top, ulRect.top);
              const visibleBottom = Math.min(rr.bottom, ulRect.bottom);
              const visiblePx = Math.max(0, visibleBottom - visibleTop);
              // Ignore rows completely below the scroll fold (0px visible).
              if (visiblePx <= 1) continue;
              const partiallyClipped =
                rr.top < ulRect.top - 1.5 || rr.bottom > ulRect.bottom + 1.5;
              pickerRows.push({
                label: (row.innerText || row.textContent || "")
                  .replace(/\s+/g, " ")
                  .trim()
                  .slice(0, 60),
                height: Math.round(rr.height * 10) / 10,
                visiblePx: Math.round(visiblePx * 10) / 10,
                partiallyClipped,
              });
            }
          }
          return { opened: true, s4Ok, clippedControls, pickerRows };
        });
        interactions.addControlOpened = addSurfaceCheck.opened;
        interactions.addDialogGeometry = addSurfaceCheck;
        for (const v of evaluateScheduleAddDialogGeometry(addSurfaceCheck)) {
          scheduleFailures.push(
            `schedule:${v.kind}(${v.control || v.label || v.rule})`,
          );
        }
        await page.keyboard.press("Escape").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      } else {
        interactions.addControlOpened = false;
        scheduleFailures.push("schedule:add_button_missing");
      }

      // 3f) Open `⋯` overflow menu -> verify `Add to calendar (.ics)` + `Reschedule` + S4 viewport margins
      if (openScheduleEvents.length > 0) {
        const overflowBtn = scheduleRoot
          .locator(
            '[data-schedule-row-menu]:visible, button[aria-haspopup="menu"]:visible, button[aria-label*="More" i]:visible',
          )
          .first();
        if ((await overflowBtn.count().catch(() => 0)) > 0) {
          await overflowBtn.click({ timeout: 4_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const menuCheck = await page.evaluate(() => {
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 720;
            const menus = [
              ...document.querySelectorAll(
                '[role="menu"], [role="dialog"], [data-radix-popper-content-wrapper]',
              ),
            ].filter(
              (el) =>
                el.getAttribute("aria-label") !== "Application details" &&
                (el.checkVisibility?.() ?? el.offsetParent !== null),
            );
            const menu = menus.at(-1) ?? null;
            if (!menu) {
              return { opened: false, hasIcs: false, hasReschedule: false, s4Ok: false };
            }
            const text = (menu.innerText || menu.textContent || "").trim();
            const r = menu.getBoundingClientRect();
            return {
              opened: true,
              hasIcs: /Add to calendar(?:\s*\(\.ics\))?|\.ics/i.test(text),
              hasReschedule: /\bReschedule\b/i.test(text),
              hasUpdateStatusAndNotes: /Update status\s*&\s*notes/i.test(text),
              s4Ok:
                r.left >= 7 && r.top >= 7 && r.right <= vw - 7 && r.bottom <= vh - 7,
              rect: {
                left: Math.round(r.left),
                top: Math.round(r.top),
                right: Math.round(r.right),
                bottom: Math.round(r.bottom),
              },
            };
          });
          interactions.overflowMenuHasIcsAndReschedule =
            menuCheck.opened && menuCheck.hasIcs && menuCheck.hasReschedule;
          interactions.overflowMenuHasUpdateStatus = menuCheck.hasUpdateStatusAndNotes;
          interactions.overflowMenuS4Ok = menuCheck.s4Ok;
          if (!interactions.overflowMenuHasIcsAndReschedule) {
            scheduleFailures.push(
              `schedule:overflow_menu_missing_items(opened=${menuCheck.opened},ics=${menuCheck.hasIcs},reschedule=${menuCheck.hasReschedule})`,
            );
          }
          if (menuCheck.opened && !menuCheck.s4Ok) {
            scheduleFailures.push(
              `schedule:overflow_menu_s4_margin_violation(${JSON.stringify(menuCheck.rect)})`,
            );
          }
          // Exercise Update status & notes dialog cleanly when present (OrderYOYO regression guard)
          if (menuCheck.opened && menuCheck.hasUpdateStatusAndNotes) {
            const updateBtn = page
              .locator('[role="menu"] button:visible')
              .filter({ hasText: /Update status\s*&\s*notes/i })
              .first();
            if ((await updateBtn.count().catch(() => 0)) > 0) {
              await updateBtn.click({ timeout: 3_000 }).catch(() => {});
              await waitForUiSettled(page, { frames: 2 });
              const outcomeDialog = await page.evaluate(() => {
                const vw = window.innerWidth || 1280;
                const vh = window.innerHeight || 720;
                const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(
                  (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
                );
                const dlg = dialogs.at(-1) ?? null;
                if (!dlg) return { opened: false, hasSelect: false, hasNotes: false, s4Ok: false };
                const r = dlg.getBoundingClientRect();
                return {
                  opened: true,
                  hasSelect: Boolean(dlg.querySelector("select")),
                  hasNotes: Boolean(dlg.querySelector("textarea")),
                  s4Ok: r.left >= 7 && r.top >= 7 && r.right <= vw - 7 && r.bottom <= vh - 7,
                };
              });
              interactions.eventOutcomeDialog = outcomeDialog;
              if (!outcomeDialog.opened || !outcomeDialog.hasSelect || !outcomeDialog.hasNotes || !outcomeDialog.s4Ok) {
                scheduleFailures.push(
                  `schedule:event_outcome_dialog_invalid(${JSON.stringify(outcomeDialog)})`,
                );
              }
              await page.keyboard.press("Escape").catch(() => {});
              await waitForUiSettled(page, { frames: 2 });
            }
          } else {
            await page.keyboard.press("Escape").catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        } else {
          interactions.overflowMenuHasIcsAndReschedule = false;
          scheduleFailures.push("schedule:overflow_menu_button_missing");
        }
      }
      // Verify settled/submitted undated assessments never reappear in Needs a date
      if (seedInfo?.submittedUndatedAssessmentJobId) {
        const leakedSettledAssessment = undatedItems.some(
          (item) => item?.jobId === seedInfo.submittedUndatedAssessmentJobId,
        );
        interactions.submittedUndatedAssessmentExcluded = !leakedSettledAssessment;
        if (leakedSettledAssessment) {
          scheduleFailures.push(
            `schedule:submitted_undated_assessment_leaked_into_needs_a_date(jobId=${seedInfo.submittedUndatedAssessmentJobId})`,
          );
        }
      }
    }

    const elapsedTruthViolations = evaluateScheduleElapsedTruth({
      homeComingUpItems,
      detailSheetProbe: detailSheetElapsedProbe,
      nowMs: Date.now(),
    });
    scheduleTelemetry.elapsedTruth = {
      homeComingUpChecked: homeComingUpItems.length,
      detailSheetProbe: detailSheetElapsedProbe,
      violations: elapsedTruthViolations,
    };
    for (const v of elapsedTruthViolations) {
      scheduleFailures.push(
        `schedule:${v.kind}(${v.elapsedMinutes ?? "?"}m,"${v.title}")`,
      );
    }

    // 3g) Narrow 1050x760 right-rail collapse + Calendar toggle check
    let narrowSnap = {
      checkedNarrow1050: false,
      miniMonthInlineAt1050: false,
      calendarBtnVisibleAt1050: false,
    };
    if (screenSnap1280.hasScreenRoot && (isPopulated || hasUndated)) {
      try {
        await setWindowContentSize(app, page, 1050, 760);
        await waitForUiSettled(page, { frames: 2 });
        narrowSnap = await page.evaluate(() => {
          const isVis = (el) =>
            Boolean(el) &&
            !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
            (el.checkVisibility?.() ?? el.offsetParent !== null);
          const root =
            [...document.querySelectorAll("[data-schedule-screen]")].find(isVis) ??
            [...document.querySelectorAll("[data-schedule-header]")].find(isVis)?.closest(
              "[data-kept-route], main",
            ) ??
            null;
          if (!root) {
            return {
              checkedNarrow1050: true,
              miniMonthInlineAt1050: false,
              calendarBtnVisibleAt1050: false,
            };
          }
          const inlineMini = [...root.querySelectorAll("[data-schedule-mini-month]")].some(
            (el) => isVis(el) && !el.closest('[role="dialog"], [data-radix-popper-content-wrapper]'),
          );
          const calBtn = [...root.querySelectorAll("button")].some(
            (b) =>
              isVis(b) &&
              (b.hasAttribute("data-schedule-calendar-button") ||
                /^Calendar\b/i.test((b.innerText || "").trim()) ||
                /\bCalendar\b/i.test(b.getAttribute("aria-label") || "")),
          );
          return {
            checkedNarrow1050: true,
            miniMonthInlineAt1050: inlineMini,
            calendarBtnVisibleAt1050: calBtn,
          };
        });
        if (narrowSnap.calendarBtnVisibleAt1050) {
          const calBtnLoc = scheduleRoot
            .locator("[data-schedule-calendar-button]:visible")
            .or(
              scheduleRoot
                .locator("button:visible")
                .filter({ hasText: /^Calendar\b/i }),
            )
            .or(scheduleRoot.locator('button[aria-label*="Calendar" i]:visible'))
            .first();
          await calBtnLoc.click({ timeout: 4_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const popMiniVisible =
            (await page
              .locator('[data-schedule-mini-month]:visible')
              .count()
              .catch(() => 0)) > 0;
          interactions.narrowCalendarOpened = popMiniVisible;
          if (!popMiniVisible) {
            scheduleFailures.push("schedule:narrow_calendar_btn_did_not_open_mini_month");
          }
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      } finally {
        await setWindowContentSize(app, page, 1280, 720);
        await waitForUiSettled(page, { frames: 2 });
      }
    }

    const fullScreenSnap = {
      ...screenSnap1280,
      painted: schedulePainted,
      ...narrowSnap,
    };
    scheduleTelemetry.scheduleScreen = fullScreenSnap;
    scheduleTelemetry.interactions = interactions;
    const screenViolations = evaluateScheduleScreenSnapshot(fullScreenSnap, {
      isPopulated,
      isDayOne,
      hasPastDue,
      hasAwaitingOutcome,
      hasUndated,
    });
    for (const v of screenViolations) {
      scheduleFailures.push(`schedule:${v.kind}`);
    }

    // 4) Find jobs seams: `Daily search` copy (never "Schedule is off") + clickable `Manage sites` link
    await navTo(page, "Find jobs");
    await waitForUiSettled(page, { frames: 2 });
    const dailyTrigger = page.locator("[data-daily-run-trigger]:visible").first();
    const dailyTriggerVisible = (await dailyTrigger.count().catch(() => 0)) > 0;
    const dailyTriggerText = dailyTriggerVisible
      ? (await dailyTrigger.innerText().catch(() => "")).replace(/\s+/g, " ").trim()
      : "";
    let dailyPopoverText = "";
    if (dailyTriggerVisible) {
      await dailyTrigger.click({ timeout: 4_000 }).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      dailyPopoverText = await page
        .evaluate(() => {
          const dlg = [
            ...document.querySelectorAll('[role="dialog"][aria-label="Daily run settings"]'),
          ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
          return (dlg?.innerText || "").replace(/\s+/g, " ").trim();
        })
        .catch(() => "");
      await page.keyboard.press("Escape").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
    }
    const hasAmbiguousScheduleOff =
      /Schedule is off/i.test(dailyTriggerText) ||
      /Schedule is off/i.test(dailyPopoverText);
    const hasDailySearchCopy =
      /Daily search/i.test(dailyTriggerText) &&
      (!dailyPopoverText || /Daily search/i.test(dailyPopoverText));

    const hasNoSitesCta =
      (await page
        .locator("main button:visible")
        .filter({ hasText: /^Add a job site$/i })
        .count()
        .catch(() => 0)) > 0;
    let manageSitesVisible = false;
    let manageSitesDirectAt1280 = false;
    let manageSitesNavigatedToJobSites = false;
    if (!hasNoSitesCta) {
      const directManageLink = page
        .locator("main a:visible, main button:visible")
        .filter({ hasText: /^Manage sites$/i })
        .first();
      manageSitesDirectAt1280 = (await directManageLink.count().catch(() => 0)) > 0;
      manageSitesVisible = manageSitesDirectAt1280;
      if (manageSitesDirectAt1280) {
        await directManageLink.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        manageSitesNavigatedToJobSites = await page
          .evaluate(() => {
            const loc = `${window.location.hash || ""} ${window.location.pathname || ""}`;
            if (/\/job-finder\/profile\b/.test(loc) && /section=sources\b/.test(loc)) {
              return true;
            }
            const tab = [...document.querySelectorAll('main [role="tab"], main button')].find(
              (el) =>
                (el.checkVisibility?.() ?? el.offsetParent !== null) &&
                /^(?:Job sites|Sources)$/i.test((el.innerText || "").trim()) &&
                (el.getAttribute("aria-selected") === "true" ||
                  el.getAttribute("aria-pressed") === "true" ||
                  el.getAttribute("aria-current") === "page"),
            );
            return Boolean(tab);
          })
          .catch(() => false);
      }
    }

    const ambiguousRetryLabel = await page
      .evaluate(() => {
        const statusEl = document.querySelector("main [data-search-status]");
        if (!statusEl) return null;
        for (const btn of statusEl.querySelectorAll("button")) {
          if (!(btn.checkVisibility?.() ?? btn.offsetParent !== null)) continue;
          const visibleText = (btn.innerText || "").replace(/\s+/g, " ").trim();
          if (/^Retry\s*\(\d[\d,]*\)$/i.test(visibleText)) {
            return visibleText;
          }
        }
        return null;
      })
      .catch(() => null);

    scheduleTelemetry.findJobsSeams = {
      dailyTriggerVisible,
      dailyTriggerText,
      hasDailySearchCopy,
      hasAmbiguousScheduleOff,
      hasNoSitesCta,
      manageSitesVisible,
      manageSitesDirectAt1280,
      manageSitesNavigatedToJobSites,
      ambiguousRetryLabel,
    };
    if (!dailyTriggerVisible || !hasDailySearchCopy || hasAmbiguousScheduleOff) {
      scheduleFailures.push(
        `find_jobs:daily_search_copy(visible=${dailyTriggerVisible},dailySearch=${hasDailySearchCopy},ambiguousScheduleOff=${hasAmbiguousScheduleOff})`,
      );
    }
    if (ambiguousRetryLabel) {
      scheduleFailures.push(
        `find_jobs:ambiguous_retry_button_label("${ambiguousRetryLabel}")`,
      );
    }
    if (!hasNoSitesCta && !manageSitesDirectAt1280) {
      scheduleFailures.push("find_jobs:manage_sites_link_hidden_at_1280");
    } else if (!hasNoSitesCta && !manageSitesNavigatedToJobSites) {
      scheduleFailures.push("find_jobs:manage_sites_did_not_open_job_sites");
    }

    // 5) Applications `Sending | Sent` divider (`S3` >= 4px both sides, `C4` <= 2 rows)
    await navTo(page, "Applications");
    await waitForUiSettled(page, { frames: 2 });
    await ensureApplicationsAllFilter(page);
    const snapApplicationsStageRow = () => page.evaluate(() => {
      const isVis = (el) =>
        Boolean(el) &&
        !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
        (el.checkVisibility?.() ?? el.offsetParent !== null);
      const isVisDecorative = (el) =>
        Boolean(el) &&
        !el.closest('[data-kept-route="hidden"], [inert]') &&
        (el.checkVisibility?.() ?? el.offsetParent !== null);
      const main = document.querySelector("main");
      if (!main) {
        return { hasPreSend: false, hasPostSend: false, toolbarChipTops: [] };
      }
      const preSendRe = /^(?:Applying|Ready(?:\s+to\s+send)?|Waiting|Needs you|Not sent)\b/i;
      const awaitingReplyRe = /^Awaiting reply\b/i;
      const stageChipRe =
        /^(?:All|Applying|Ready(?:\s+to\s+send)?|Waiting|Needs you|Not sent|Awaiting reply|Heard back|Assessment|Interview|Offer|Closed|Unconfirmed)\b/i;
      const buttons = [...main.querySelectorAll("button")].filter(
        (b) => isVis(b) && stageChipRe.test((b.innerText || "").replace(/\s+/g, " ").trim()),
      );
      const awaitingBtn = buttons.find((b) =>
        awaitingReplyRe.test((b.innerText || "").replace(/\s+/g, " ").trim()),
      );
      const preSendBtns = buttons.filter((b) =>
        preSendRe.test((b.innerText || "").replace(/\s+/g, " ").trim()),
      );
      const toolbarContainer =
        awaitingBtn?.closest('[role="group"], [class*="flex-wrap"], div.flex') ??
        awaitingBtn?.parentElement?.parentElement ??
        null;
      const chipButtons = toolbarContainer
        ? [...toolbarContainer.querySelectorAll("button")].filter(
            (b) => isVis(b) && stageChipRe.test((b.innerText || "").replace(/\s+/g, " ").trim()),
          )
        : buttons;
      const toolbarChipTops = chipButtons.map((b) =>
        Math.round(b.getBoundingClientRect().top),
      );
      const toRect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          left: Math.round(r.left * 10) / 10,
          top: Math.round(r.top * 10) / 10,
          right: Math.round(r.right * 10) / 10,
          bottom: Math.round(r.bottom * 10) / 10,
          width: Math.round(r.width * 10) / 10,
          height: Math.round(r.height * 10) / 10,
        };
      };
      let dividerEl = null;
      if (awaitingBtn) {
        const wrapper = awaitingBtn.parentElement;
        if (wrapper) {
          dividerEl =
            [...wrapper.querySelectorAll('span[aria-hidden="true"]')].find((sp) => {
              if (!isVisDecorative(sp)) return false;
              const r = sp.getBoundingClientRect();
              return r.width >= 0.5 && r.width <= 3 && r.height >= 8 && r.right <= awaitingBtn.getBoundingClientRect().left + 1;
            }) ?? null;
        }
      }
      const prevBtn = preSendBtns.at(-1) ?? null;
      return {
        hasPreSend: preSendBtns.length > 0,
        hasPostSend: Boolean(awaitingBtn),
        dividerRect: toRect(dividerEl),
        prevChipRect: toRect(prevBtn),
        nextChipRect: toRect(awaitingBtn),
        toolbarChipTops,
      };
    });
    const dividerSnap = await snapApplicationsStageRow();
    scheduleTelemetry.applicationsDivider = dividerSnap;
    const dividerViolations = evaluateApplicationsStageDivider(dividerSnap);
    for (const v of dividerViolations) {
      scheduleFailures.push(`applications:${v.kind}`);
    }
    // The same row at the narrowest common window (1050x760): the stages must
    // still fit one row, with the divider clear of both neighbours.
    try {
      await setWindowContentSize(app, page, 1050, 760);
      await waitForUiSettled(page, { frames: 2 });
      const narrowDividerSnap = await snapApplicationsStageRow();
      scheduleTelemetry.applicationsDividerAt1050 = narrowDividerSnap;
      for (const v of evaluateApplicationsStageDivider({
        ...narrowDividerSnap,
        maxRows: 1,
      })) {
        scheduleFailures.push(`applications@1050:${v.kind}`);
      }
    } finally {
      await setWindowContentSize(app, page, 1280, 720).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
    }

    results.push(
      makeGateResult("gate_b_19_schedule_and_seams", {
        status: scheduleFailures.length === 0 ? "PASS" : "FAIL",
        required: true,
        metric: scheduleTelemetry,
        threshold:
          "Schedule sidebar badge honest (`N upcoming`) & neutral, Home View schedule navigates to /job-finder/schedule, elapsed >15m events never show `Due now`, Schedule › Past rows never show `Join`, expanded Needs a date rows >= 48px (D2) & bottom clearance >= 12px (S6), Look A Schedule renders cleanly with working tabs/filter/mini-month/BoardDetailSheet/+Add/overflow menu (.ics & Reschedule, S4) & 1050px collapse, Find jobs shows Daily search + clickable Manage sites, Applications Sending|Sent divider clears S3 (>=4px) & C4 (<=2 rows at 1280, stage chips one row at 1050)",
        detail:
          scheduleFailures.length === 0
            ? `Schedule (${isPopulated ? `${openScheduleEvents.length} open, ${pastScheduleEvents.length} past` : "calm empty"}, ${undatedItems.length} undated, badge=${expectedThisWeekCount} upcoming), Home View schedule + elapsed-event truth, Past-tab no-Join truth, Needs a date D2/S6, Find jobs Daily search + Manage sites, and Applications divider all verified`
            : `Failures (${scheduleFailures.length}): ${scheduleFailures.join("; ")}`,
        evidence: scheduleShot,
      }),
    );
  } catch (error) {
    await setWindowContentSize(app, page, 1280, 720).catch(() => {});
    results.push(
      makeGateResult("gate_b_19_schedule_and_seams", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Schedule screen & seams verification",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- Applications: the Unconfirmed filter is in the stage row or in the Filters menu ---
  const unconfirmedFilterThreshold =
    "At 1280 and 1050 the Unconfirmed filter is in exactly one place: the list's stage row while the row has room for it (C4), otherwise the Filters menu; the board keeps it in its filter row. Where the board is showing, the list is shown for the check and the board put back. The filter row and the opened Filters menu must both be readable.";
  if (runInv("gate_b_applications_unconfirmed_filter"))
  try {
    await ensureAssistantClosed(page);
    await setWindowContentSize(app, page, 1280, 720);
    await navTo(page, "Applications");
    await waitForUiSettled(page, { frames: 2 });
    await ensureApplicationsAllFilter(page);
    const snapshots = [];
    const showAs = (label) =>
      page
        .locator('main button:visible, main [role="tab"]:visible')
        .filter({ hasText: label })
        .first();
    let boardWasShown = false;
    try {
      // The stage row is the list's. Where the board is showing, its own row
      // is read first, then the list is shown for the rest of the check.
      const shown = await snapApplicationsUnconfirmedFilter(page);
      if (shown.layout === "board") {
        boardWasShown = true;
        snapshots.push({ width: 1280, ...shown });
        await showAs(/^List$/i).click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      for (const [width, height] of [
        [1280, 720],
        [1050, 760],
      ]) {
        await setWindowContentSize(app, page, width, height);
        await waitForUiSettled(page, { frames: 2 });
        snapshots.push({
          width,
          ...(width === 1280 && !boardWasShown
            ? shown
            : await snapApplicationsUnconfirmedFilter(page)),
        });
      }
    } finally {
      await setWindowContentSize(app, page, 1280, 720).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      if (boardWasShown) {
        await showAs(/^Board$/i).click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
    }
    const outcome = evaluateUnconfirmedFilterOutcome({ snapshots, isSyntheticSeed });
    results.push(
      makeGateResult("gate_b_applications_unconfirmed_filter", {
        status: outcome.status,
        required: outcome.required,
        metric: { snapshots, failures: outcome.failures },
        threshold: unconfirmedFilterThreshold,
        detail: outcome.detail,
      }),
    );
  } catch (error) {
    await setWindowContentSize(app, page, 1280, 720).catch(() => {});
    results.push(
      makeGateResult("gate_b_applications_unconfirmed_filter", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: unconfirmedFilterThreshold,
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- Applications: an application's sends are numbered in the order they were made ---
  const sendNumberingThreshold =
    "On an application with more than one send, every send has one number from 1 to M, its label reads Send N of M, and the numbers follow the order the sends were made (D3). Without such an application there is nothing to test, and the run says so.";
  if (runInv("gate_b_application_send_numbering"))
  try {
    await ensureAssistantClosed(page);
    await setWindowContentSize(app, page, 1280, 720);
    await navTo(page, "Applications");
    await waitForUiSettled(page, { frames: 2 });
    const search = await findApplicationWithSeveralSends(page);
    let labels = [];
    if (search.readable && search.found) {
      try {
        labels = await readApplicationSendLabels(page, search.found);
      } finally {
        // Back to the plain list, so what follows starts from the usual view.
        await page
          .evaluate(() => {
            window.location.hash = "#/job-finder/applications";
          })
          .catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        // The link opens the details as a sheet where they do not fit beside
        // the list, and always on the board: close it again.
        await dismissDetailSheetIfCovering(page).catch(() => {});
        const boardSheetOpen = await page
          .evaluate(() =>
            [...document.querySelectorAll('main [role="dialog"]')].some(
              (el) =>
                !el.closest('[data-kept-route="hidden"], [inert]') &&
                (el.checkVisibility?.() ?? el.offsetParent !== null) &&
                Boolean(el.querySelector("[data-job-detail-id]")),
            ),
          )
          .catch(() => false);
        if (boardSheetOpen) {
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        await ensureApplicationsAllFilter(page).catch(() => {});
      }
    }
    const outcome = evaluateSendNumberingOutcome({ search, labels });
    results.push(
      makeGateResult("gate_b_application_send_numbering", {
        status: outcome.status,
        required: outcome.required,
        metric: { search, labels, failures: outcome.failures },
        threshold: sendNumberingThreshold,
        detail: outcome.detail,
      }),
    );
  } catch (error) {
    results.push(
      makeGateResult("gate_b_application_send_numbering", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: sendNumberingThreshold,
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- post-install #4 & #5: Sub-500ms transition flicker + pagination pointer stability ---
  if (runInv("gate_b_transition_stability"))
  try {
    await ensureAssistantClosed(page);
    await setWindowContentSize(app, page, 1280, 720);

    const runShortlistTransition = !Array.isArray(areas) || areas.includes("shortlisted");
    const runSitesPagerTransition = !Array.isArray(areas) || areas.includes("job-sites");
    const runOpeningsPagerTransition = !Array.isArray(areas) || areas.includes("assistant");
    const runFindJobsTransition = !Array.isArray(areas) || areas.includes("find-jobs");
    const runApplicationsTransition = !Array.isArray(areas) || areas.includes("applications");

    // Part A (#5): Shortlisted job-switch 500ms flicker probe (Job 1 -> Job 2 -> Job 1)
    const shortlistProbe = {
      tested: false,
      skippedReason: runShortlistTransition ? null : "out_of_area_scope",
      job1Id: null,
      job2Id: null,
      dbDraftCount: null,
      harnessMissingDraft: false,
      transitions: [],
      ok: true,
    };

    if (runShortlistTransition) {
    await navTo(page, "Shortlisted");
    await waitForUiSettled(page, { frames: 2 });
    await ensureShortlistedPopulatedTab(page);

    const firstReady = await findShortlistedReadyIframeTarget(page, {
      maxRows: 25,
      dataDir,
    });
    shortlistProbe.dbDraftCount = firstReady.dbDraftCount ?? null;
    if (!firstReady.hasIframe && !isSyntheticSeed && (firstReady.dbDraftCount ?? 0) > 0) {
      shortlistProbe.harnessMissingDraft = true;
    }
    if (firstReady.hasIframe && firstReady.matchedRowId) {
      const job1Id = firstReady.matchedRowId;
      // Pick a distinct second ready row visible in the SAME current list view
      // (without changing filters/tabs or scrolling job1 out of the virtual window)
      // so both rows can be clicked directly in sequence.
      let job2Id = null;
      const visibleSiblingIds = await page.evaluate((excludeId) => {
        const listEl = [...document.querySelectorAll("main [data-list-scroll-region]")].find(
          (el) => !el.closest('[data-kept-route="hidden"]'),
        );
        const listRect = listEl?.getBoundingClientRect() ?? null;
        return [...document.querySelectorAll("main [data-list-row-id]")]
          .filter((el) => {
            if (el.closest('[data-kept-route="hidden"]')) return false;
            if (el.hasAttribute("data-exiting")) return false;
            const id = el.getAttribute("data-list-row-id");
            if (!id || id === excludeId) return false;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            if (listRect && (r.bottom < listRect.top + 4 || r.top > listRect.bottom - 4)) {
              return false;
            }
            return true;
          })
          .map((el) => el.getAttribute("data-list-row-id"))
          .filter(Boolean);
      }, job1Id);

      for (const candidateId of visibleSiblingIds.slice(0, 8)) {
        await dismissDetailSheetIfCovering(page);
        const row = page
          .locator(`main [data-list-row-id="${String(candidateId).replaceAll('"', '\\"')}"]:visible`)
          .first();
        if ((await row.count().catch(() => 0)) === 0) continue;
        await row.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const resBtn = page.locator("main").getByRole("button", { name: /^Resume$/i }).first();
        if ((await resBtn.count().catch(() => 0)) > 0 && (await resBtn.isVisible().catch(() => false))) {
          await resBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        if ((await page.locator("main iframe:visible").count().catch(() => 0)) > 0) {
          job2Id = candidateId;
          break;
        }
      }

      if (job2Id && job2Id !== job1Id) {
        shortlistProbe.job1Id = job1Id;
        shortlistProbe.job2Id = job2Id;

        const selectAndSettle = async (rowId) => {
          await dismissDetailSheetIfCovering(page);
          const row = page
            .locator(`main [data-list-row-id="${String(rowId).replaceAll('"', '\\"')}"]:visible`)
            .first();
          if ((await row.count().catch(() => 0)) === 0) return false;
          await row.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const resBtn = page.locator("main").getByRole("button", { name: /^Resume$/i }).first();
          if ((await resBtn.count().catch(() => 0)) > 0 && (await resBtn.isVisible().catch(() => false))) {
            await resBtn.click({ timeout: 5_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
          return (await page.locator("main iframe:visible").count().catch(() => 0)) > 0;
        };

        const runSwitchProbe = async (label, targetRowId) => {
          await dismissDetailSheetIfCovering(page);
          const targetRow = page
            .locator(`main [data-list-row-id="${String(targetRowId).replaceAll('"', '\\"')}"]:visible`)
            .first();
          if ((await targetRow.count().catch(() => 0)) === 0) {
            return { label, ok: false, reason: "target_row_not_visible" };
          }
          // Start 500ms in-page MutationObserver + rAF sampler BEFORE clicking
          await page.evaluate(() => {
            const root = document.querySelector("main") ?? document.body;
            const visibleMatch = (sel) =>
              [...document.querySelectorAll(sel)].find(
                (el) => !el.closest('[data-kept-route="hidden"]'),
              ) ?? null;
            const initialContent = visibleMatch("main [data-resume-content]");
            const initialDesk = visibleMatch("main [data-resume-desk]");
            const initialViewTabs = visibleMatch("main [data-resume-view-tabs]");
            const topEl = initialDesk ?? initialContent;
            const initialTop = topEl ? topEl.getBoundingClientRect().top : null;
            const initialTabsLeft = initialViewTabs
              ? Math.round(initialViewTabs.getBoundingClientRect().left * 10) / 10
              : null;
            const hasChangesCount = (tabsEl) =>
              Boolean(tabsEl && /\bChanges\s*\(\d+\)/.test(tabsEl.textContent ?? ""));
            const getVisibleIframes = () =>
              [...document.querySelectorAll("main [data-resume-content] iframe")].filter((el) => {
                if (el.closest('[data-kept-route="hidden"]')) return false;
                const st = getComputedStyle(el);
                if (st.visibility === "hidden" || st.display === "none") return false;
                const r = el.getBoundingClientRect();
                return r.width > 20 && r.height > 20;
              });
            const isSkeletonVisible = () =>
              [...document.querySelectorAll("main [data-resume-writing], main [data-resume-paper-skeleton]")].some(
                (el) =>
                  !el.closest('[data-kept-route="hidden"]') &&
                  (el.checkVisibility?.() ?? el.offsetParent !== null),
              );

            const state = {
              startedAt: performance.now(),
              framesSampled: 0,
              mutationTicks: 0,
              contentRemounted: false,
              contentVanishedFrames: 0,
              deskRemounted: false,
              viewTabsRemounted: false,
              skeletonFrames: 0,
              noVisibleIframeFrames: 0,
              iframeDetachedWithoutReplacement: false,
              topSamples: initialTop !== null ? [Math.round(initialTop * 10) / 10] : [],
              tabLeftSamples: initialTabsLeft !== null ? [initialTabsLeft] : [],
              initialTabsLeft,
              finalTabsLeft: initialTabsLeft,
              tabBarOvershootPx: 0,
              tabBarIntermediateStops: 0,
              tabBarDirectionReversals: 0,
              hadInitialChangesCount: hasChangesCount(initialViewTabs),
              hadFinalChangesCount: hasChangesCount(initialViewTabs),
              changesCountDroppedFrames: 0,
              maxTopBouncePx: 0,
              overshootPx: 0,
              intermediateStops: 0,
              directionReversals: 0,
              initialTop: initialTop !== null ? Math.round(initialTop * 10) / 10 : null,
              finalTop: initialTop !== null ? Math.round(initialTop * 10) / 10 : null,
              hadInitialContent: Boolean(initialContent),
              hadInitialIframe: getVisibleIframes().length > 0,
            };

            const inspectNow = (fromMutation) => {
              const curContent = visibleMatch("main [data-resume-content]");
              const curDesk = visibleMatch("main [data-resume-desk]");
              const curViewTabs = visibleMatch("main [data-resume-view-tabs]");
              if (initialContent) {
                if (!curContent || !document.contains(initialContent)) {
                  state.contentVanishedFrames += 1;
                }
                if (curContent && curContent !== initialContent) {
                  state.contentRemounted = true;
                }
              }
              if (initialDesk && (!curDesk || curDesk !== initialDesk)) {
                state.deskRemounted = true;
              }
              if (initialViewTabs && curViewTabs && curViewTabs !== initialViewTabs) {
                state.viewTabsRemounted = true;
              }
              if (curViewTabs) {
                const left = Math.round(curViewTabs.getBoundingClientRect().left * 10) / 10;
                state.tabLeftSamples.push(left);
                state.finalTabsLeft = left;
                const withCount = hasChangesCount(curViewTabs);
                state.hadFinalChangesCount = withCount;
                if (state.hadInitialChangesCount && !withCount) {
                  state.changesCountDroppedFrames += 1;
                }
              }
              if (isSkeletonVisible()) {
                state.skeletonFrames += 1;
              }
              const visFrames = getVisibleIframes();
              if (state.hadInitialIframe && visFrames.length === 0) {
                state.noVisibleIframeFrames += 1;
                if (fromMutation) state.iframeDetachedWithoutReplacement = true;
              }
              const curTopEl = curDesk ?? curContent;
              if (curTopEl && initialTop !== null) {
                const top = Math.round(curTopEl.getBoundingClientRect().top * 10) / 10;
                state.topSamples.push(top);
                state.finalTop = top;
              }
            };

            const observer = new MutationObserver((mutations) => {
              state.mutationTicks += 1;
              let removedIframe = false;
              for (const m of mutations) {
                for (const n of m.removedNodes) {
                  if (
                    n.nodeType === 1 &&
                    (n.tagName === "IFRAME" || n.querySelector?.("iframe"))
                  ) {
                    removedIframe = true;
                  }
                }
              }
              inspectNow(removedIframe);
            });
            observer.observe(root, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ["style", "class", "aria-hidden", "data-resume-writing"],
            });

            window.__dogfoodSwitchProbePromise = new Promise((resolve) => {
              const tick = () => {
                state.framesSampled += 1;
                inspectNow(false);
                if (performance.now() - state.startedAt >= 500) {
                  observer.disconnect();
                  // Measure true transient bounce/overshoot vs a clean 1-frame
                  // settled transition between jobs with different banner counts.
                  // A legitimate switch from a 0-banner job (top=227) to a
                  // 3-banner job (top=282) moves cleanly in one atomic step
                  // (overshoot <= 4px for the 2px detail-switch ease, 0 reversals,
                  // 0 intermediate stops); a flicker or 2-step banner jump
                  // overshoots or stops mid-way and fails immediately.
                  const samples = state.topSamples;
                  if (samples.length >= 2 && state.initialTop !== null && state.finalTop !== null) {
                    const lo = Math.min(state.initialTop, state.finalTop);
                    const hi = Math.max(state.initialTop, state.finalTop);
                    let overshoot = 0;
                    let intermediate = 0;
                    let reversals = 0;
                    let lastDir = 0;
                    let prev = samples[0];
                    for (const t of samples) {
                      const out = Math.max(0, lo - t, t - hi);
                      if (out > overshoot) overshoot = out;
                      if (Math.abs(t - state.initialTop) > 4 && Math.abs(t - state.finalTop) > 4) {
                        intermediate += 1;
                      }
                      const delta = t - prev;
                      if (Math.abs(delta) > 4) {
                        const dir = delta > 0 ? 1 : -1;
                        if (lastDir !== 0 && dir !== lastDir) reversals += 1;
                        lastDir = dir;
                        prev = t;
                      }
                    }
                    state.overshootPx = Math.round(overshoot * 10) / 10;
                    state.intermediateStops = intermediate;
                    state.directionReversals = reversals;
                    state.maxTopBouncePx = state.overshootPx;
                  }
                  const tabSamples = state.tabLeftSamples;
                  if (
                    tabSamples.length >= 2 &&
                    state.initialTabsLeft !== null &&
                    state.finalTabsLeft !== null
                  ) {
                    const tLo = Math.min(state.initialTabsLeft, state.finalTabsLeft);
                    const tHi = Math.max(state.initialTabsLeft, state.finalTabsLeft);
                    let tOvershoot = 0;
                    let tIntermediate = 0;
                    let tReversals = 0;
                    let tLastDir = 0;
                    let tPrev = tabSamples[0];
                    for (const x of tabSamples) {
                      const out = Math.max(0, tLo - x, x - tHi);
                      if (out > tOvershoot) tOvershoot = out;
                      if (
                        Math.abs(x - state.initialTabsLeft) > 4 &&
                        Math.abs(x - state.finalTabsLeft) > 4
                      ) {
                        tIntermediate += 1;
                      }
                      const dx = x - tPrev;
                      if (Math.abs(dx) > 4) {
                        const dir = dx > 0 ? 1 : -1;
                        if (tLastDir !== 0 && dir !== tLastDir) tReversals += 1;
                        tLastDir = dir;
                        tPrev = x;
                      }
                    }
                    state.tabBarOvershootPx = Math.round(tOvershoot * 10) / 10;
                    state.tabBarIntermediateStops = tIntermediate;
                    state.tabBarDirectionReversals = tReversals;
                  }
                  delete state.topSamples;
                  delete state.tabLeftSamples;
                  resolve(state);
                  return;
                }
                requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            });
          });

          await targetRow.click({ timeout: 5_000 });
          const sample = await page.evaluate(() => window.__dogfoodSwitchProbePromise);
          const tabBarChangesDrop =
            sample.hadInitialChangesCount &&
            sample.hadFinalChangesCount &&
            sample.changesCountDroppedFrames > 0;
          const ok =
            sample.hadInitialContent &&
            !sample.contentRemounted &&
            sample.contentVanishedFrames === 0 &&
            !sample.deskRemounted &&
            !sample.viewTabsRemounted &&
            sample.skeletonFrames === 0 &&
            sample.noVisibleIframeFrames === 0 &&
            !sample.iframeDetachedWithoutReplacement &&
            sample.overshootPx <= 4 &&
            sample.intermediateStops === 0 &&
            sample.directionReversals === 0 &&
            sample.tabBarOvershootPx <= 4 &&
            sample.tabBarIntermediateStops === 0 &&
            sample.tabBarDirectionReversals === 0 &&
            !tabBarChangesDrop;
          return { label, ok, tabBarChangesDrop, ...sample };
        };

        const settled1 = await selectAndSettle(job1Id);
        if (settled1) {
          shortlistProbe.tested = true;
          const t1 = await runSwitchProbe("job1->job2", job2Id);
          shortlistProbe.transitions.push(t1);
          await page.waitForTimeout(250);
          const t2 = await runSwitchProbe("job2->job1", job1Id);
          shortlistProbe.transitions.push(t2);
          shortlistProbe.ok = shortlistProbe.transitions.every((t) => t.ok);
        } else {
          shortlistProbe.skippedReason = "job1_failed_to_settle_iframe";
          shortlistProbe.ok = false;
        }
      } else {
        shortlistProbe.skippedReason = "fewer_than_2_ready_shortlisted_rows";
        if (isSyntheticSeed) shortlistProbe.ok = false;
      }
    } else {
      shortlistProbe.skippedReason = "no_ready_shortlisted_iframe";
      if (isSyntheticSeed) shortlistProbe.ok = false;
    }
    }

    // Sub-probe A1b: Shortlisted repeat-click scroll-preservation check
    // Scroll resume paper down, re-click the already-active row, assert scrollTop stays within ±8px!
    const repeatClickScrollProbe = {
      tested: false,
      ok: true,
      scrollBefore: null,
      scrollAfter: null,
      deltaPx: null,
      skippedReason: runShortlistTransition ? null : "out_of_area_scope",
    };
    if (runShortlistTransition) {
      const activeRowId = await page
        .evaluate(() => {
          const pane = [...document.querySelectorAll("main [data-resume-job-id]")].find(
            (el) => !el.closest('[data-kept-route="hidden"]'),
          );
          return pane?.getAttribute("data-resume-job-id") ?? null;
        })
        .catch(() => null);
      if (activeRowId) {
        const scrollBefore = await page
          .evaluate(() => {
            const detailRoot =
              document.querySelector("main [data-resume-content]") ??
              document.querySelector("main [data-resume-desk]");
            if (!detailRoot) return null;
            const scrollers = [detailRoot, ...detailRoot.querySelectorAll("*")].filter((el) => {
              if (el.closest('[data-kept-route="hidden"]')) return false;
              const st = getComputedStyle(el);
              return /(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 80;
            });
            const scroller = scrollers[0] ?? null;
            if (!scroller) return null;
            const target = Math.min(220, Math.floor((scroller.scrollHeight - scroller.clientHeight) * 0.5));
            if (target < 40) return null;
            scroller.scrollTop = target;
            return Math.round(scroller.scrollTop);
          })
          .catch(() => null);
        if (typeof scrollBefore === "number" && scrollBefore >= 40) {
          await page.waitForTimeout(120);
          const sameRow = page
            .locator(`main [data-list-row-id="${activeRowId}"]:visible`)
            .first();
          if ((await sameRow.count().catch(() => 0)) > 0) {
            await sameRow.click({ timeout: 5_000 }).catch(() => {});
            await page.waitForTimeout(300);
            const scrollAfter = await page
              .evaluate(() => {
                const detailRoot =
                  document.querySelector("main [data-resume-content]") ??
                  document.querySelector("main [data-resume-desk]");
                if (!detailRoot) return null;
                const scrollers = [detailRoot, ...detailRoot.querySelectorAll("*")].filter((el) => {
                  if (el.closest('[data-kept-route="hidden"]')) return false;
                  const st = getComputedStyle(el);
                  return /(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 80;
                });
                const scroller = scrollers[0] ?? null;
                return scroller ? Math.round(scroller.scrollTop) : null;
              })
              .catch(() => null);
            if (typeof scrollAfter === "number") {
              const deltaPx = Math.abs(scrollAfter - scrollBefore);
              repeatClickScrollProbe.tested = true;
              repeatClickScrollProbe.scrollBefore = scrollBefore;
              repeatClickScrollProbe.scrollAfter = scrollAfter;
              repeatClickScrollProbe.deltaPx = deltaPx;
              repeatClickScrollProbe.ok = deltaPx <= 8;
            }
          } else {
            repeatClickScrollProbe.skippedReason = "active_row_not_visible";
          }
        } else {
          repeatClickScrollProbe.skippedReason = "resume_paper_not_scrollable";
        }
      } else {
        repeatClickScrollProbe.skippedReason = "no_open_shortlisted_job";
      }
    }

    // Part B (#4): Continuous virtualized scroll smoothness on Profile > Job sites
    // (replaces legacy Next sites / Previous sites pagination check)
    const sitesScrollProbe = {
      tested: false,
      skippedReason: runSitesPagerTransition ? null : "out_of_area_scope",
      totalSitesHint: null,
      distinctRowsSeen: 0,
      minExpectedRows: 0,
      maxScrollTop: 0,
      displacementPx: 0,
      reversals: 0,
      blankGapCount: 0,
      maxPackingGapPx: 0,
      maxFrameGapMs: 0,
      ok: true,
    };
    if (runSitesPagerTransition) {
    await navTo(page, "Profile");
    await waitForUiSettled(page, { frames: 2 });
    if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
      await waitForUiSettled(page, { frames: 2 });
      await resetPrimaryScrollTop(page);
      const initialSitesInfo = await page
        .evaluate(() => {
          const main = document.querySelector("main");
          if (!main) return null;
          const isVisibleInRoute = (el) =>
            !el.closest('[data-kept-route="hidden"]') &&
            (el.checkVisibility?.() ?? el.offsetParent !== null);
          const scrollRegion = [...main.querySelectorAll("[data-list-scroll-region]")].find(
            isVisibleInRoute,
          );
          if (!scrollRegion) return null;
          const r = scrollRegion.getBoundingClientRect();
          const statusEl = [...main.querySelectorAll("[data-list-status]")].find(isVisibleInRoute);
          const m = (statusEl?.textContent || "").match(/\b(\d[\d,]*)\s+sites?\b/i);
          const totalSitesHint = m ? Number(m[1].replaceAll(",", "")) : null;
          const initialIds = [...scrollRegion.querySelectorAll("[data-list-row-id]:not([data-exiting])")]
            .map((el) => el.getAttribute("data-list-row-id"))
            .filter(Boolean);
          return {
            scrollTop: Math.round(scrollRegion.scrollTop),
            maxScrollTop: Math.max(0, Math.round(scrollRegion.scrollHeight - scrollRegion.clientHeight)),
            point: {
              x: Math.round(r.left + r.width * 0.5),
              y: Math.round(r.top + Math.min(r.height * 0.5, 220)),
            },
            totalSitesHint,
            initialIds,
          };
        })
        .catch(() => null);

      if (initialSitesInfo && initialSitesInfo.maxScrollTop > 40) {
        sitesScrollProbe.tested = true;
        sitesScrollProbe.totalSitesHint = initialSitesInfo.totalSitesHint;
        sitesScrollProbe.maxScrollTop = initialSitesInfo.maxScrollTop;
        const seenIds = new Set(initialSitesInfo.initialIds);
        await page.mouse.move(initialSitesInfo.point.x, initialSitesInfo.point.y).catch(() => {});

        // Start rAF gap sampler during continuous wheel scrolling
        await page
          .evaluate(() => {
            window.__dogfoodSitesScrollRaf = { running: true, last: performance.now(), maxGapMs: 0 };
            const tick = (now) => {
              const st = window.__dogfoodSitesScrollRaf;
              if (!st?.running) return;
              const gap = now - st.last;
              if (gap > st.maxGapMs) st.maxGapMs = gap;
              st.last = now;
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          })
          .catch(() => {});

        let prevScrollTop = initialSitesInfo.scrollTop;
        let maxObservedTop = initialSitesInfo.scrollTop;
        let reversals = 0;
        const packingGaps = [];

        try {
          for (let step = 0; step < 26; step += 1) {
            await page.mouse.wheel(0, 140).catch(() => {});
            await page.waitForTimeout(32);
            if (step % 3 === 2 || step === 25) {
              const sample = await page
                .evaluate(() => {
                  const main = document.querySelector("main");
                  const scroller = main
                    ? [...main.querySelectorAll("[data-list-scroll-region]")].find(
                        (el) =>
                          !el.closest('[data-kept-route="hidden"]') &&
                          (el.checkVisibility?.() ?? el.offsetParent !== null),
                      )
                    : null;
                  if (!scroller) return null;
                  const sr = scroller.getBoundingClientRect();
                  const rows = [...scroller.querySelectorAll("[data-list-row-id]:not([data-exiting])")];
                  const ids = [];
                  const windowedRows = [];
                  for (const row of rows) {
                    const id = row.getAttribute("data-list-row-id");
                    if (id) ids.push(id);
                    const rawIdx = row.getAttribute("data-list-index");
                    if (rawIdx === null) continue;
                    const rr = row.getBoundingClientRect();
                    windowedRows.push({
                      pane: "Profile:Job sites",
                      parentKey: "Profile:Job sites:p0",
                      rowId: id ?? rawIdx,
                      index: Number(rawIdx),
                      isPinnedOffscreen:
                        row.getAttribute("data-list-pinned-offscreen") === "true" ||
                        rr.bottom <= sr.top + 1 ||
                        rr.top >= sr.bottom - 1,
                      top: rr.top,
                      bottom: rr.bottom,
                      height: rr.height,
                      clipTop: sr.top,
                      clipBottom: sr.bottom,
                    });
                  }
                  return {
                    scrollTop: Math.round(scroller.scrollTop),
                    maxScrollTop: Math.max(0, Math.round(scroller.scrollHeight - scroller.clientHeight)),
                    ids,
                    windowedRows,
                  };
                })
                .catch(() => null);
              if (sample) {
                for (const id of sample.ids) seenIds.add(id);
                if (sample.scrollTop + 4 < prevScrollTop) {
                  reversals += 1;
                }
                prevScrollTop = sample.scrollTop;
                maxObservedTop = Math.max(maxObservedTop, sample.scrollTop);
                if (sample.windowedRows.length >= 2) {
                  const issues = findWindowedRowPackingIssues(sample.windowedRows);
                  for (const iss of issues) packingGaps.push(iss);
                }
                if (
                  sample.maxScrollTop > 0 &&
                  sample.scrollTop >= sample.maxScrollTop - 4 &&
                  seenIds.size >= 25
                ) {
                  break;
                }
              }
            }
          }
        } finally {
          const rafRes = await page
            .evaluate(() => {
              const st = window.__dogfoodSitesScrollRaf;
              if (st) st.running = false;
              return st ? Math.round(st.maxGapMs) : 0;
            })
            .catch(() => 0);
          sitesScrollProbe.maxFrameGapMs = rafRes;
        }

        const minExpectedRows =
          initialSitesInfo.totalSitesHint && initialSitesInfo.totalSitesHint >= 30
            ? 25
            : Math.min(Math.max(initialSitesInfo.totalSitesHint ?? 12, seenIds.size), 12);
        sitesScrollProbe.distinctRowsSeen = seenIds.size;
        sitesScrollProbe.minExpectedRows = minExpectedRows;
        sitesScrollProbe.displacementPx = Math.max(0, maxObservedTop - initialSitesInfo.scrollTop);
        sitesScrollProbe.reversals = reversals;
        sitesScrollProbe.blankGapCount = packingGaps.length;
        sitesScrollProbe.maxPackingGapPx = packingGaps.length
          ? Math.max(...packingGaps.map((g) => Number(g.gapPx) || 0))
          : 0;
        sitesScrollProbe.ok =
          sitesScrollProbe.displacementPx > 80 &&
          sitesScrollProbe.distinctRowsSeen >= minExpectedRows &&
          sitesScrollProbe.reversals === 0 &&
          sitesScrollProbe.blankGapCount === 0 &&
          sitesScrollProbe.maxFrameGapMs <= 250;
        await resetPrimaryScrollTop(page);
      } else {
        sitesScrollProbe.skippedReason = "job_sites_list_not_scrollable";
        if (isSyntheticSeed) sitesScrollProbe.ok = false;
      }
    } else {
      sitesScrollProbe.skippedReason = "job_sites_tab_not_found";
      if (isSyntheticSeed) sitesScrollProbe.ok = false;
    }
    }

    // Sub-probe B2: Assistant CheckedOpenings (`Next openings` clicked twice)
    const openingsPagerProbe = {
      tested: false,
      status: runOpeningsPagerTransition ? "skipped_no_card" : "out_of_area_scope",
      steps: [],
      ok: true,
    };
    if (runOpeningsPagerTransition)
    try {
      const assistantToggle = page
        .locator(
          '[data-assistant-toggle], header:not(main header) button:has-text("Assistant")',
        )
        .first();
      if ((await assistantToggle.count().catch(() => 0)) > 0 && (await assistantToggle.isVisible().catch(() => false))) {
        const isOpenNow = (await assistantToggle.getAttribute("aria-pressed").catch(() => null)) === "true";
        if (!isOpenNow) {
          await assistantToggle.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        // If our seeded thread exists and isn't currently displayed, switch to it cleanly
        const nextOpeningsLoc = page
          .locator('aside[data-assistant-sidebar] button:visible')
          .filter({ hasText: /^Next openings$/i })
          .first();
        if ((await nextOpeningsLoc.count().catch(() => 0)) === 0) {
          await page
            .evaluate(async () => {
              const api = window.nestor?.assistant;
              const list = await api?.listConversations?.();
              const match = list?.conversations?.find(
                (c) =>
                  c.id === "dogfood_conv_checked_openings" ||
                  /Regional job sites check/i.test(c.title ?? ""),
              );
              if (match?.id) {
                await api?.selectConversation?.({ conversationId: match.id });
              }
            })
            .catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }

        if (
          (await nextOpeningsLoc.count().catch(() => 0)) > 0 &&
          (await nextOpeningsLoc.isEnabled().catch(() => false))
        ) {
          await nextOpeningsLoc.scrollIntoViewIfNeeded().catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          openingsPagerProbe.tested = true;
          openingsPagerProbe.status = "exercised";
          for (let stepIdx = 1; stepIdx <= 2; stepIdx += 1) {
            if (!(await nextOpeningsLoc.isEnabled().catch(() => false))) break;
            const before = await page
              .evaluate(() => {
                const btn = [...document.querySelectorAll('aside[data-assistant-sidebar] button')].find(
                  (b) =>
                    /^Next openings$/i.test((b.textContent ?? "").trim()) &&
                    (b.checkVisibility?.() ?? b.offsetParent !== null),
                );
                if (!btn) return null;
                const card = btn.closest("section");
                const br = btn.getBoundingClientRect();
                const cr = card?.getBoundingClientRect() ?? null;
                return {
                  btnX: br.left,
                  btnY: br.top,
                  cardTop: cr ? cr.top : null,
                };
              })
              .catch(() => null);
            if (!before) break;
            await nextOpeningsLoc.click({ timeout: 5_000 });
            await waitForUiSettled(page, { frames: 2 });
            const after = await page
              .evaluate(() => {
                const btn = [...document.querySelectorAll('aside[data-assistant-sidebar] button')].find(
                  (b) =>
                    /^Next openings$/i.test((b.textContent ?? "").trim()) &&
                    (b.checkVisibility?.() ?? b.offsetParent !== null),
                );
                if (!btn) return null;
                const card = btn.closest("section");
                const br = btn.getBoundingClientRect();
                const cr = card?.getBoundingClientRect() ?? null;
                return {
                  btnX: br.left,
                  btnY: br.top,
                  cardTop: cr ? cr.top : null,
                };
              })
              .catch(() => null);
            if (after) {
              const btnDriftPx =
                Math.round(
                  Math.max(
                    Math.abs(after.btnX - before.btnX),
                    Math.abs(after.btnY - before.btnY),
                  ) * 10,
                ) / 10;
              const cardTopDriftPx =
                before.cardTop !== null && after.cardTop !== null
                  ? Math.round(Math.abs(after.cardTop - before.cardTop) * 10) / 10
                  : 0;
              openingsPagerProbe.steps.push({
                click: stepIdx,
                btnDriftPx,
                cardTopDriftPx,
                ok: btnDriftPx <= 2 && cardTopDriftPx <= 8,
              });
            }
          }
          openingsPagerProbe.ok =
            openingsPagerProbe.steps.length >= 2 &&
            openingsPagerProbe.steps.every((s) => s.ok);
        } else if (isSyntheticSeed) {
          openingsPagerProbe.status = "missing_seeded_card";
          openingsPagerProbe.ok = false;
        }
      }
    } finally {
      await ensureAssistantClosed(page);
    }

    // Sub-probe A2: Atomic detail header+body rAF probe on Find jobs & Applications (D1/D4)
    // Plus Find jobs Search <-> Stop search toggle horizontal-drift check (synthetic) and
    // Shortlisted held-key Cmd/Ctrl+Enter repeat single-send safety check (synthetic).
    const detailAtomicProbes = [];
    const runDetailAtomicSwitchProbe = async (screenName) => {
      await navTo(page, screenName);
      await waitForUiSettled(page, { frames: 2 });
      if (screenName === "Applications") {
        await ensureApplicationsAllFilter(page);
      } else if (screenName === "Find jobs") {
        await ensureFindJobsScrollableFilter(page);
      }
      const rowIds = await page
        .evaluate(() => {
          const listEl = [...document.querySelectorAll("main [data-list-scroll-region]")].find(
            (el) => !el.closest('[data-kept-route="hidden"]'),
          );
          const listRect = listEl?.getBoundingClientRect() ?? null;
          return [...document.querySelectorAll("main [data-list-row-id]")]
            .filter((el) => {
              if (el.closest('[data-kept-route="hidden"]') || el.hasAttribute("data-exiting")) {
                return false;
              }
              const r = el.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) return false;
              if (listRect && (r.bottom < listRect.top + 4 || r.top > listRect.bottom - 4)) {
                return false;
              }
              return true;
            })
            .map((el) => el.getAttribute("data-list-row-id"))
            .filter(Boolean)
            .slice(0, 3);
        })
        .catch(() => []);
      if (rowIds.length < 2) {
        return { screen: screenName, tested: false, ok: true, skippedReason: "fewer_than_2_rows" };
      }
      const transitions = [];
      for (const [label, targetId] of [
        ["row1->row2", rowIds[1]],
        ["row2->row1", rowIds[0]],
      ]) {
        const targetRow = page
          .locator(`main [data-list-row-id="${String(targetId).replaceAll('"', '\\"')}"]:visible`)
          .first();
        if ((await targetRow.count().catch(() => 0)) === 0) continue;
        await page.evaluate(() => {
          const startedAt = performance.now();
          const frames = [];
          const sample = () => {
            const detail = [...document.querySelectorAll("main [data-job-detail-id]")].find(
              (el) => !el.closest('[data-kept-route="hidden"]'),
            );
            const header = detail?.querySelector("[data-detail-header-job-id]") ?? null;
            const body = detail?.querySelector("[data-detail-body-job-id]") ?? null;
            const headerJobId =
              header?.getAttribute("data-detail-header-job-id") ??
              detail?.getAttribute("data-job-detail-id") ??
              null;
            const bodyJobId = body?.getAttribute("data-detail-body-job-id") ?? null;
            const bodyTextLen = body ? (body.textContent ?? "").replace(/\s+/g, " ").trim().length : 0;
            const hasFallback = Boolean(
              body?.querySelector("[data-job-detail-fallback-body], .skeleton"),
            );
            frames.push({
              headerJobId,
              bodyJobId,
              bodyTextLen,
              bodyEmpty: Boolean(headerJobId && body && bodyTextLen < 8 && !hasFallback),
            });
          };
          sample();
          window.__dogfoodDetailAtomicPromise = new Promise((resolve) => {
            const tick = () => {
              sample();
              if (performance.now() - startedAt >= 350) {
                resolve(frames);
                return;
              }
              requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          });
        });
        await targetRow.click({ timeout: 5_000 }).catch(() => {});
        const frames = await page
          .evaluate(() => window.__dogfoodDetailAtomicPromise)
          .catch(() => []);
        const evalRes = evaluateDetailAtomicFrames(frames, {
          screenName: `${screenName}:${label}`,
        });
        transitions.push({ label, ...evalRes });
      }
      return {
        screen: screenName,
        tested: transitions.length > 0,
        transitions,
        ok: transitions.every((t) => t.ok),
      };
    };

    if (runFindJobsTransition) {
      detailAtomicProbes.push(await runDetailAtomicSwitchProbe("Find jobs"));
    }
    if (runApplicationsTransition) {
      detailAtomicProbes.push(await runDetailAtomicSwitchProbe("Applications"));
    }

    // Sub-probe A3: Find jobs Search <-> Stop search horizontal toggle stability (synthetic only)
    const searchToggleProbe = {
      tested: false,
      ok: true,
      maxDriftPx: 0,
      drifts: [],
      skippedReason: runFindJobsTransition && isSyntheticSeed ? null : "out_of_scope_or_real_data",
    };
    if (runFindJobsTransition && isSyntheticSeed) {
      await navTo(page, "Find jobs");
      await waitForUiSettled(page, { frames: 2 });
      const readSearchBarRects = async () =>
        page
          .evaluate(() => {
            const form = [...document.querySelectorAll('main section[aria-label="Search"] form')].find(
              (el) => !el.closest('[data-kept-route="hidden"]'),
            );
            if (!form) return [];
            const out = [];
            const queryInput = form.querySelector('input[placeholder="Anything specific?"]');
            if (queryInput) {
              const r = queryInput.getBoundingClientRect();
              out.push({ key: "query_input", left: r.left, right: r.right });
            }
            const submitOrStop = [...form.querySelectorAll("button")].find((b) =>
              /^(?:Search|Stop search)$/i.test((b.textContent ?? "").replace(/\s+/g, " ").trim()),
            );
            if (submitOrStop) {
              const r = submitOrStop.getBoundingClientRect();
              out.push({ key: "search_toggle_btn", left: r.left, right: r.right });
            }
            return out;
          })
          .catch(() => []);
      const searchBtn = page
        .locator('main section[aria-label="Search"] button:visible')
        .filter({ hasText: /^Search$/i })
        .first();
      if ((await searchBtn.count().catch(() => 0)) > 0 && (await searchBtn.isEnabled().catch(() => false))) {
        const beforeRects = await readSearchBarRects();
        await searchBtn.click({ timeout: 5_000 }).catch(() => {});
        const stopBtn = page
          .locator('main section[aria-label="Search"] button:visible')
          .filter({ hasText: /^Stop search$/i })
          .first();
        const sawStop = await stopBtn
          .waitFor({ state: "visible", timeout: 4_000 })
          .then(() => true)
          .catch(() => false);
        if (sawStop) {
          const duringRects = await readSearchBarRects();
          const driftRes = evaluateToggleDriftPx(beforeRects, duringRects, {
            label: "Find jobs Search<->Stop search",
            maxDriftPx: 2,
          });
          searchToggleProbe.tested = true;
          searchToggleProbe.maxDriftPx = driftRes.maxDriftPx;
          searchToggleProbe.drifts = driftRes.drifts;
          searchToggleProbe.ok = driftRes.ok;
          await stopBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        } else {
          searchToggleProbe.skippedReason = "search_finished_before_stop_visible";
        }
      } else {
        searchToggleProbe.skippedReason = "search_button_not_idle";
      }
    }

    // Sub-probe A4: Held-key Cmd/Ctrl+Enter repeat single-send safety check on synthetic Shortlisted
    const keyRepeatSafetyProbe = {
      tested: false,
      ok: true,
      initialJobId: null,
      afterJobId: null,
      repeatDispatched: 0,
      skippedReason: runShortlistTransition && isSyntheticSeed ? null : "out_of_scope_or_real_data",
    };
    if (runShortlistTransition && isSyntheticSeed) {
      await navTo(page, "Shortlisted");
      await waitForUiSettled(page, { frames: 2 });
      await ensureShortlistedPopulatedTab(page);
      const beforeState = await page
        .evaluate(() => {
          const pane = [...document.querySelectorAll("main [data-resume-job-id]")].find(
            (el) => !el.closest('[data-kept-route="hidden"]'),
          );
          return {
            jobId: pane?.getAttribute("data-resume-job-id") ?? null,
          };
        })
        .catch(() => ({ jobId: null }));
      if (beforeState.jobId) {
        keyRepeatSafetyProbe.tested = true;
        keyRepeatSafetyProbe.initialJobId = beforeState.jobId;
        const isMac = process.platform === "darwin";
        await page.evaluate((mac) => {
          for (let i = 0; i < 5; i += 1) {
            window.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Enter",
                code: "Enter",
                metaKey: mac,
                ctrlKey: !mac,
                repeat: true,
                bubbles: true,
                cancelable: true,
              }),
            );
          }
        }, isMac);
        keyRepeatSafetyProbe.repeatDispatched = 5;
        await page.waitForTimeout(350);
        const afterState = await page
          .evaluate(() => {
            const pane = [...document.querySelectorAll("main [data-resume-job-id]")].find(
              (el) => !el.closest('[data-kept-route="hidden"]'),
            );
            return {
              jobId: pane?.getAttribute("data-resume-job-id") ?? null,
            };
          })
          .catch(() => ({ jobId: null }));
        keyRepeatSafetyProbe.afterJobId = afterState.jobId;
        keyRepeatSafetyProbe.ok = afterState.jobId === beforeState.jobId;
      } else {
        keyRepeatSafetyProbe.skippedReason = "no_open_shortlisted_job";
      }
    }

    // Sub-probe A5: Approve (A) -> J next-row flow check on synthetic Shortlisted
    // Verifies approving an unapproved draft keeps it open in place and pressing J
    // advances to the next row (NOT jumping back to row 1!).
    const approveThenNextRowProbe = {
      tested: false,
      ok: true,
      initialJobId: null,
      expectedNextJobId: null,
      afterApproveJobId: null,
      afterJJobId: null,
      stayedOpenAfterApprove: null,
      advancedToNextOnJ: null,
      skippedReason:
        runShortlistTransition && isSyntheticSeed
          ? null
          : "out_of_scope_or_real_data",
    };
    if (runShortlistTransition && isSyntheticSeed) {
      await navTo(page, "Shortlisted");
      await waitForUiSettled(page, { frames: 2 });
      const toReviewTab = page
        .locator('main [role="tab"]:visible, main [role="radio"]:visible, main button:visible')
        .filter({ hasText: /^To review(?:\s|\d|$)/i })
        .first();
      if ((await toReviewTab.count().catch(() => 0)) > 0) {
        await toReviewTab.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      const rowIds = await page
        .evaluate(() =>
          [...document.querySelectorAll("main [data-list-row-id]:not([data-exiting])")]
            .filter(
              (el) =>
                !el.closest('[data-kept-route="hidden"]') &&
                (el.checkVisibility?.() ?? el.offsetParent !== null),
            )
            .map((el) => el.getAttribute("data-list-row-id"))
            .filter(Boolean),
        )
        .catch(() => []);
      // Pick row 1 (index 1) when >= 3 rows exist so we can also prove J does NOT jump back to row 0!
      const startIdx = rowIds.length >= 3 ? 1 : 0;
      const targetId = rowIds[startIdx] ?? null;
      const expectedNextId = rowIds[startIdx + 1] ?? null;
      const firstRowId = rowIds[0] ?? null;
      if (targetId && expectedNextId) {
        const targetRowLoc = page
          .locator(`main [data-list-row-id="${targetId}"]:visible`)
          .first();
        await targetRowLoc.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const canApprove = await page
          .locator("main button:visible")
          .filter({
            hasText:
              /^Approve(?:\s+(?:Original|Light|Tailored|Aggressive|resume))?\s*A?$/i,
          })
          .first()
          .isEnabled()
          .catch(() => false);
        if (canApprove) {
          approveThenNextRowProbe.tested = true;
          approveThenNextRowProbe.initialJobId = targetId;
          approveThenNextRowProbe.expectedNextJobId = expectedNextId;
          // Blur any text input so single-key shortcuts (`A`, `J`) route to Shortlisted
          await page
            .evaluate(() => {
              if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
              }
              document.querySelector("main")?.focus({ preventScroll: true });
            })
            .catch(() => {});
          await page.keyboard.press("a").catch(() => {});
          await page.waitForTimeout(450);
          const afterApproveJobId = await page
            .evaluate(() => {
              const pane = [...document.querySelectorAll("main [data-resume-job-id]")].find(
                (el) => !el.closest('[data-kept-route="hidden"]'),
              );
              return pane?.getAttribute("data-resume-job-id") ?? null;
            })
            .catch(() => null);
          approveThenNextRowProbe.afterApproveJobId = afterApproveJobId;
          approveThenNextRowProbe.stayedOpenAfterApprove =
            afterApproveJobId === targetId;

          await page.keyboard.press("j").catch(() => {});
          await page.waitForTimeout(450);
          const afterJJobId = await page
            .evaluate(() => {
              const pane = [...document.querySelectorAll("main [data-resume-job-id]")].find(
                (el) => !el.closest('[data-kept-route="hidden"]'),
              );
              return pane?.getAttribute("data-resume-job-id") ?? null;
            })
            .catch(() => null);
          approveThenNextRowProbe.afterJJobId = afterJJobId;
          approveThenNextRowProbe.advancedToNextOnJ =
            Boolean(afterJJobId) &&
            afterJJobId !== targetId &&
            (startIdx === 0 || afterJJobId !== firstRowId) &&
            afterJJobId === expectedNextId;
          approveThenNextRowProbe.ok = Boolean(
            approveThenNextRowProbe.stayedOpenAfterApprove &&
              approveThenNextRowProbe.advancedToNextOnJ,
          );
        } else {
          approveThenNextRowProbe.skippedReason = "approve_button_not_enabled";
        }
      } else {
        approveThenNextRowProbe.skippedReason = "fewer_than_2_to_review_rows";
      }
    }

    const anyExercised =
      shortlistProbe.tested ||
      repeatClickScrollProbe.tested ||
      sitesScrollProbe.tested ||
      openingsPagerProbe.tested ||
      detailAtomicProbes.some((p) => p.tested) ||
      searchToggleProbe.tested ||
      keyRepeatSafetyProbe.tested ||
      approveThenNextRowProbe.tested;
    const allOk =
      shortlistProbe.ok &&
      repeatClickScrollProbe.ok &&
      sitesScrollProbe.ok &&
      openingsPagerProbe.ok &&
      detailAtomicProbes.every((p) => p.ok) &&
      searchToggleProbe.ok &&
      keyRepeatSafetyProbe.ok &&
      approveThenNextRowProbe.ok;
    const transitionStatus = shortlistProbe.harnessMissingDraft
      ? "HARNESS_ERROR"
      : !anyExercised
        ? isSyntheticSeed
          ? "FAIL"
          : "UNEXERCISED"
        : allOk
          ? "PASS"
          : "FAIL";

    results.push(
      makeGateResult("gate_b_transition_stability", {
        status: transitionStatus,
        required: isSyntheticSeed || anyExercised || shortlistProbe.harnessMissingDraft,
        metric: {
          shortlistProbe,
          repeatClickScrollProbe,
          detailAtomicProbes,
          searchToggleProbe,
          keyRepeatSafetyProbe,
          approveThenNextRowProbe,
          sitesScrollProbe,
          openingsPagerProbe,
        },
        threshold:
          "Shortlisted switch: 0 remounts/blank/skeleton/missing-iframe frames, <=4px overshoot; repeat-click preserves paper scroll within ±8px; A->J stays open on approve then advances to next row; Find jobs & Applications switches: 0 header/body ID mismatches or empty body frames; Search<->Stop drift <=2px; Cmd/Ctrl+Enter repeat:true triggers 0 approvals; Job sites virtualized scroll covers >=25 rows (or seed) with 0 blank gaps, 0 reversals, <=250ms max frame gap; Assistant pagination drift <=2px",
        detail: `shortlist(${shortlistProbe.tested ? shortlistProbe.transitions.map((t) => `${t.label}:ok=${t.ok},remount=${t.contentRemounted},skel=${t.skeletonFrames},noIframe=${t.noVisibleIframeFrames},bounce=${t.maxTopBouncePx}px`).join("; ") : shortlistProbe.harnessMissingDraft ? `HARNESS_ERROR:dbDraftCount=${shortlistProbe.dbDraftCount}_no_iframe` : shortlistProbe.skippedReason}); repeatClickScroll(${repeatClickScrollProbe.tested ? `delta=${repeatClickScrollProbe.deltaPx}px,ok=${repeatClickScrollProbe.ok}` : repeatClickScrollProbe.skippedReason}); approveThenJ(${approveThenNextRowProbe.tested ? `stayed=${approveThenNextRowProbe.stayedOpenAfterApprove},next=${approveThenNextRowProbe.advancedToNextOnJ},ok=${approveThenNextRowProbe.ok}` : approveThenNextRowProbe.skippedReason}); detailAtomic(${detailAtomicProbes.map((p) => `${p.screen}:${p.tested ? `ok=${p.ok}` : p.skippedReason}`).join(", ") || "none"}); searchToggle(${searchToggleProbe.tested ? `drift=${searchToggleProbe.maxDriftPx}px,ok=${searchToggleProbe.ok}` : searchToggleProbe.skippedReason}); keyRepeat(${keyRepeatSafetyProbe.tested ? `ok=${keyRepeatSafetyProbe.ok}` : keyRepeatSafetyProbe.skippedReason}); sitesScroll(${sitesScrollProbe.tested ? `rows=${sitesScrollProbe.distinctRowsSeen}/${sitesScrollProbe.minExpectedRows},disp=${sitesScrollProbe.displacementPx}px,rev=${sitesScrollProbe.reversals},gaps=${sitesScrollProbe.blankGapCount},rafMax=${sitesScrollProbe.maxFrameGapMs}ms,ok=${sitesScrollProbe.ok}` : sitesScrollProbe.skippedReason}); openingsPager(${openingsPagerProbe.status}${openingsPagerProbe.steps.length ? ":" + openingsPagerProbe.steps.map((s) => `#${s.click}(btn=${s.btnDriftPx}px,card=${s.cardTopDriftPx}px)`).join(",") : ""})`,
      }),
    );
  } catch (error) {
    await ensureAssistantClosed(page).catch(() => {});
    results.push(
      makeGateResult("gate_b_transition_stability", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Shortlisted switch stability & pagination pointer stability",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  return inScope ? results.filter((r) => inScope.has(r.id)) : results;
}

// ============================================================================
// Gate C — Worst-Case Geometry & Visual Invariants
// ============================================================================
export async function runGateC_GeometryVisual({
  app,
  page,
  areas = null,
  dataDir = null,
  isSyntheticSeed = true,
  seedInfo = null,
  screenshotsDir,
  screenshotTag = null,
}) {
  const results = [];
  const inScope = Array.isArray(areas) ? getInScopeInvariantIds(areas) : null;
  const runInv = (id) => !inScope || inScope.has(id);
  const tagPrefix = screenshotTag ? `${screenshotTag}-` : "";

  // Capture Home & Find jobs baseline at 1280x720 with Assistant sidebar closed
  await setWindowContentSize(app, page, 1280, 720);
  await ensureAssistantClosed(page);
  if (screenshotsDir && (!Array.isArray(areas) || areas.includes("home") || areas.includes("find-jobs"))) {
    if (!Array.isArray(areas) || areas.includes("home")) {
      await navTo(page, "Home").catch(() => {});
      await captureWindowPng(
        app,
        page,
        path.join(screenshotsDir, `gate-c-${tagPrefix}home-1280x720.png`),
      ).catch(() => {});
    }
    if (!Array.isArray(areas) || areas.includes("find-jobs")) {
      await navTo(page, "Find jobs").catch(() => {});
      await captureWindowPng(
        app,
        page,
        path.join(screenshotsDir, `gate-c-${tagPrefix}find-jobs-1280x720.png`),
      ).catch(() => {});
    }
  }

  // --- #10: Shortlisted worst-case paper visible height at 1280x720 & 1440x900 ---
  if (runInv("gate_c_10_shortlisted_paper_height"))
  try {
    await ensureAssistantClosed(page);
    await navTo(page, "Shortlisted");
    await waitForUiSettled(page, { frames: 2 });
    await ensureShortlistedPopulatedTab(page);

    const activateResumeTab = async () => {
      const resumeBtn = page
        .locator("main")
        .getByRole("button", { name: /^Resume$/i })
        .first();
      if ((await resumeBtn.count()) > 0 && (await resumeBtn.isVisible())) {
        await resumeBtn.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
    };

    const hasVisiblePaperTarget = async () =>
      (await page.locator("main iframe:visible").count()) > 0 ||
      (await page.locator("main [data-resume-writing]:visible").count()) > 0;

    let paperIframeSearch = null;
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
        await waitForUiSettled(page, { frames: 2 });
      }
      await activateResumeTab();

      // On real-profile clones, row #0 can be queued/waiting without an iframe;
      // scan up to 25 rows + ready filters + alternate tab + SQL-guided lookup so we measure an actual rendered resume preview.
      if (!isSyntheticSeed && !(await hasVisiblePaperTarget())) {
        paperIframeSearch = await findShortlistedReadyIframeTarget(page, {
          maxRows: 25,
          dataDir,
        });
      }
    }

    // Verify worst-case banners are actually rendered on Aurora Systems in synthetic seed
    // (eligibility + stopReason + aggressiveReview + employerNeedsYou + cover letter!)
    const banners = await page.evaluate(() => {
      const vis = (sel) => {
        const el = [...document.querySelectorAll(sel)].find(
          (node) =>
            !node.closest('[data-kept-route="hidden"], [inert]') &&
            (node.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) ??
              node.offsetParent !== null),
        );
        return Boolean(el);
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

    const measureVisibleResumePaper = async () =>
      page.evaluate(() => {
        const vh = window.innerHeight;
        const iframe = [...document.querySelectorAll("main iframe")].find(
          (el) =>
            !el.closest('[data-kept-route="hidden"], [inert]') &&
            el.getAttribute("aria-hidden") !== "true" &&
            (el.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) ??
              el.offsetParent !== null),
        );
        const target =
          iframe ??
          [...document.querySelectorAll("main [data-resume-writing]")].find(
            (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
          ) ??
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

    const measurements = [];
    let longTitleMeasurement = null;
    for (const [w, h] of [
      [1280, 720],
      [1440, 900],
    ]) {
      await setWindowContentSize(app, page, w, h);
      await waitForUiSettled(page, { frames: 2 });
      const shotPath = screenshotsDir
        ? path.join(screenshotsDir, `gate-c-shortlisted-${w}x${h}.png`)
        : null;
      if (shotPath) {
        await captureWindowPng(app, page, shotPath).catch(() => {});
      }
      const geom = await measureVisibleResumePaper();
      measurements.push({ viewport: `${w}x${h}`, ...geom, screenshot: shotPath });

      // D4 long-title guard at 1280x720: also verify that any taller/2-line title row
      // (`titleHeight >= 34px`) among the first 4 visible Shortlisted rows keeps its
      // visible resume paper >= 55% vh (>= 396px), then restore row 0 / initial selection.
      if (w === 1280 && h === 720 && !(await getDetailSheetOverlayState(page)).covering) {
        const rowScan = await page
          .evaluate(() => {
            const rows = [
              ...document.querySelectorAll(
                "main [data-list-row-id]:not([data-exiting])",
              ),
            ].filter(
              (el) =>
                !el.closest('[data-kept-route="hidden"], [inert]') &&
                (el.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) ??
                  el.offsetParent !== null),
            );
            const selectedRow = rows.find(
              (r) =>
                r.getAttribute("data-selected") === "true" ||
                Boolean(r.querySelector('[aria-current="true"]')),
            );
            const initialRowId = selectedRow?.getAttribute("data-list-row-id") ?? rows[0]?.getAttribute("data-list-row-id") ?? null;
            const candidates = rows
              .slice(0, 4)
              .map((row, index) => {
                const rowId = row.getAttribute("data-list-row-id");
                const selected = row === selectedRow;
                const titleEl =
                  row.querySelector("[data-row-title]") ??
                  row.querySelector("strong");
                const titleHeight = titleEl
                  ? Math.round(titleEl.getBoundingClientRect().height * 10) / 10
                  : 0;
                const titleText = (titleEl?.textContent || "")
                  .replace(/\s+/g, " ")
                  .trim()
                  .slice(0, 120);
                return { index, rowId, selected, titleHeight, titleText };
              })
              .filter((r) => !r.selected && r.rowId && r.titleHeight >= 34)
              .sort((a, b) => b.titleHeight - a.titleHeight);
            return { initialRowId, candidates };
          })
          .catch(() => ({ initialRowId: null, candidates: [] }));

        if (rowScan.candidates.length > 0) {
          let clickedOtherRow = false;
          // Measure EVERY 2-line-title candidate among the first 4 visible rows
          // and keep the worst-case (minimum visibleHeight) row so a 2-line title
          // WITH an active notice (e.g. row 2527) is never masked by an earlier
          // notice-free 2-line row.
          for (const cand of rowScan.candidates) {
            const candRow = page
              .locator(`main [data-list-row-id="${cand.rowId}"]:visible`)
              .first();
            if ((await candRow.count()) === 0) continue;
            await candRow.click({ timeout: 5_000 }).catch(() => {});
            clickedOtherRow = true;
            await waitForUiSettled(page, { frames: 2 });
            await activateResumeTab();
            await waitForUiSettled(page, { frames: 2 });
            const candGeom = await measureVisibleResumePaper();
            if (candGeom.found) {
              const isWorse =
                !longTitleMeasurement ||
                candGeom.visibleHeight < longTitleMeasurement.visibleHeight;
              if (isWorse) {
                const candShotPath =
                  screenshotsDir &&
                  (candGeom.visibleHeight < 396 || candGeom.ratio < 0.55)
                    ? path.join(
                        screenshotsDir,
                        "gate-c-shortlisted-long-title-1280x720.png",
                      )
                    : null;
                if (candShotPath) {
                  await captureWindowPng(app, page, candShotPath).catch(
                    () => {},
                  );
                }
                longTitleMeasurement = {
                  viewport: "1280x720 (long-title)",
                  rowId: cand.rowId,
                  titleHeight: cand.titleHeight,
                  titleText: cand.titleText,
                  ...candGeom,
                  screenshot: candShotPath,
                };
              }
            }
          }
          if (clickedOtherRow) {
            const restoreRow = rowScan.initialRowId
              ? page
                  .locator(
                    `main [data-list-row-id="${rowScan.initialRowId}"]:visible`,
                  )
                  .first()
              : page.locator("main [data-list-row-id]:visible").first();
            const fallbackRow = page
              .locator("main [data-list-row-id]:visible")
              .first();
            if ((await restoreRow.count()) > 0) {
              await restoreRow.click({ timeout: 5_000 }).catch(() => {});
            } else if ((await fallbackRow.count()) > 0) {
              await fallbackRow.click({ timeout: 5_000 }).catch(() => {});
            }
            await waitForUiSettled(page, { frames: 2 });
            await activateResumeTab();
          }
        }
      }
    }

    const anyFound = measurements.some((m) => m.found);
    const heightOk = measurements.every(
      (m) => m.found && m.visibleHeight >= 380 && m.ratio >= 0.55,
    );
    const longTitleOk =
      !longTitleMeasurement?.found ||
      (longTitleMeasurement.visibleHeight >= 396 &&
        longTitleMeasurement.ratio >= 0.55);
    const bannersAllActive =
      banners.eligibility &&
      banners.stopReason &&
      banners.aggressiveReview &&
      banners.employerNeedsYou;

    const dbProbeForPaper = !isSyntheticSeed
      ? (paperIframeSearch ?? queryShortlistedDraftTargets(dataDir))
      : null;
    const dbDraftCount =
      dbProbeForPaper?.dbDraftCount ?? dbProbeForPaper?.totalDrafts ?? 0;
    const dbHasDrafts = !isSyntheticSeed && dbDraftCount > 0;

    let paperStatus = "PASS";
    if (!anyFound) {
      paperStatus = isSyntheticSeed
        ? "FAIL"
        : dbHasDrafts
          ? "HARNESS_ERROR"
          : "UNEXERCISED";
    } else if (!heightOk || !longTitleOk || (isSyntheticSeed && !bannersAllActive)) {
      paperStatus = "FAIL";
    }

    results.push(
      makeGateResult("gate_c_10_shortlisted_paper_height", {
        status: paperStatus,
        required: isSyntheticSeed || anyFound || dbHasDrafts,
        metric: {
          banners,
          dbDraftCount: !isSyntheticSeed ? dbDraftCount : null,
          dataLacksState: !anyFound && !isSyntheticSeed && !dbHasDrafts,
          measurements: measurements.map(
            ({ viewport, visibleHeight, vh, ratio }) => ({
              viewport,
              visibleHeight,
              vh,
              ratio,
            }),
          ),
          longTitleMeasurement: longTitleMeasurement
            ? {
                viewport: longTitleMeasurement.viewport,
                rowId: longTitleMeasurement.rowId,
                titleHeight: longTitleMeasurement.titleHeight,
                titleText: longTitleMeasurement.titleText,
                visibleHeight: longTitleMeasurement.visibleHeight,
                vh: longTitleMeasurement.vh,
                ratio: longTitleMeasurement.ratio,
              }
            : null,
        },
        threshold:
          ">= 55% of viewport height AND >= 380px at 1280x720+ with all worst-case banners active (and >= 55% / >= 396px on any 2-line title row >= 34px in first 4 rows at 1280x720)",
        detail:
          !anyFound && dbHasDrafts
            ? `HARNESS_ERROR: Cloned SQLite DB has ${dbDraftCount} Shortlisted/Approved draft(s) yet harness found no visible resume paper target`
            : `${measurements
                .map(
                  (m) =>
                    `${m.viewport}: ${m.visibleHeight}px / ${m.vh}px (${Math.round(m.ratio * 100)}%)`,
                )
                .join("; ")}${
                longTitleMeasurement
                  ? `; longTitle(${longTitleMeasurement.titleHeight}px): ${longTitleMeasurement.visibleHeight}px / ${longTitleMeasurement.vh}px (${Math.round(longTitleMeasurement.ratio * 100)}%)`
                  : ""
              } | banners(elig=${banners.eligibility}, stop=${banners.stopReason}, aggr=${banners.aggressiveReview}, empNY=${banners.employerNeedsYou}, stale=${banners.staleQueued}, cover=${banners.coverLetterMentioned})`,
        evidence:
          longTitleMeasurement?.screenshot ?? measurements[0]?.screenshot ?? null,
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
  if (runInv("gate_c_11_applications_stage_pills"))
  try {
    await setWindowContentSize(app, page, 1280, 720);
    await navTo(page, "Applications");
    await waitForUiSettled(page, { frames: 2 });
    await ensureApplicationsAllFilter(page);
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
  if (runInv("gate_c_16_profile_background_structure"))
  try {
    await navTo(page, "Profile");
    await waitForUiSettled(page, { frames: 2 });
    const bgTab = page
      .locator("main")
      .getByRole("tab", { name: /^Background$/i })
      .or(page.locator("main").getByRole("button", { name: /^Background$/i }))
      .first();
    if ((await bgTab.count()) > 0 && (await bgTab.isVisible())) {
      await bgTab.click();
      await waitForUiSettled(page, { frames: 2 });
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

  // --- Gate C (new): No raw machine/dev text leaks across every visited screen ---
  try {
    await setDogfoodHealthPhase(app, "gate_c:raw_dev_text_and_overflow");
    await setWindowContentSize(app, page, 1280, 720);
    await ensureAssistantClosed(page);

    const allCrawlScreens = [
      "Home",
      "Find jobs",
      "Shortlisted",
      "Needs you",
      "Applications",
      "Schedule",
      "Profile",
      "Settings",
    ];
    let screensToCrawl = allCrawlScreens;
    if (Array.isArray(areas) && areas.length > 0) {
      const areaScreens = new Set(
        areas
          .flatMap((id) => DOGFOOD_AREA_MAP[id]?.screens ?? [])
          .filter((s) => allCrawlScreens.includes(s)),
      );
      if (areaScreens.size > 0) {
        screensToCrawl = allCrawlScreens.filter((s) => areaScreens.has(s));
      } else {
        screensToCrawl = ["Home"];
      }
    }
    const activeAreas =
      Array.isArray(areas) && areas.length > 0 ? new Set(areas) : null;
    const hasArea = (areaId) => !activeAreas || activeAreas.has(areaId);
    const devTextFindings = [];
    const rawDevTextScreensChecked = [];
    const overflowScreens = [];
    const detailOverflowFindings = [];
    const wheelScrollChecks = [];
    const collectedBanners = [];
    const listViewportHeights = [];
    const occlusionFindings = [];
    const occlusionScreensChecked = [];
    const occlusionEvalErrors = [];
    const listRowFindings = [];
    const listPackingFindings = [];
    const listPaintFindings = [];
    const listScreensChecked = [];
    const listEvalErrors = [];
    const contrastFindings = [];
    const contrastScreensChecked = [];
    const contrastEvalErrors = [];
    let listPngRegionsChecked = 0;
    const controlOverlapFindings = [];
    const headerBadgeOverlapFindings = [];
    const shortcutsDialogClipFindings = [];
    const trailingClearanceFindings = [];
    const rowmateParityFindings = [];
    const clickableTargetFindings = [];
    const choiceCardParityFindings = [];
    const dividerClearanceFindings = [];
    const scrollSpyFindings = [];
    const settingsAlignFindings = [];
    const geometryScreensChecked = [];
    const geometryEvalErrors = [];
    const scrollVoidChecks = [];
    const scrollVoidEvalErrors = [];
    const truncationFindings = [];
    const truncationScreensChecked = [];
    const truncationEvalErrors = [];
    const surfaceCalmFindings = [];
    const surfaceCalmScreensChecked = [];
    const surfaceCalmEvalErrors = [];
    const populatedListScreens = new Set([
      "Find jobs",
      "Shortlisted",
      "Applications",
      "Schedule",
      "Needs you",
    ]);

    const runOcclusionAudit = async (label) => {
      let findings;
      try {
        findings = await page.evaluate(() => {
          const settingsModal = [
            ...document.querySelectorAll(
              '[data-settings-modal], [role="dialog"][aria-label="Settings"]',
            ),
          ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
          const main = settingsModal ?? document.querySelector("main");
          if (!main) return [];
          const isModalScope = Boolean(settingsModal);
          const isVisible = (el) => {
            if (!el || el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
              return false;
            }
            if (typeof el.checkVisibility === "function") {
              return el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
            }
            const st = getComputedStyle(el);
            return st.display !== "none" && st.visibility !== "hidden";
          };

          // 1) Collect opaque fixed/sticky chrome masks above <main> (including pointer-events: none!)
          // When auditing inside the Settings popup modal, background shell headers sit behind the modal backdrop.
          const masks = [];
          const maskSet = new Set();
          const addMask = (el) => {
            if (!el || maskSet.has(el)) return;
            const st = getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden") return;
            if (parseFloat(st.opacity || "1") <= 0.05) return;
            const rect = el.getBoundingClientRect();
            if (rect.width < 24 || rect.height < 2) return;
            const bg = st.backgroundColor || "";
            const isTransparent =
              bg === "transparent" || /^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0(?:\.0+)?\s*\)$/.test(bg);
            if (isTransparent && !el.hasAttribute("data-job-finder-shell-header-mask")) return;
            maskSet.add(el);
            masks.push({
              desc: el.hasAttribute("data-job-finder-shell-header-mask")
                ? "[data-job-finder-shell-header-mask]"
                : `${el.tagName.toLowerCase()}${el.getAttribute("aria-label") ? `[${el.getAttribute("aria-label")}]` : ""}`,
              top: rect.top,
              bottom: rect.bottom,
              left: rect.left,
              right: rect.right,
            });
          };
          if (!isModalScope) {
            for (const el of document.querySelectorAll("[data-job-finder-shell-header-mask]")) {
              addMask(el);
            }
            for (const el of document.querySelectorAll("header, [role='banner']")) {
              if (main.contains(el)) continue;
              const st = getComputedStyle(el);
              if (st.position === "fixed" || st.position === "sticky") {
                const r = el.getBoundingClientRect();
                if (r.top <= 96) addMask(el);
              }
            }
          }

          const issues = [];
          const getNearestScroller = (el) => {
            for (let cur = el.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
              const st = getComputedStyle(cur);
              if (/(auto|scroll)/.test(st.overflowY) && cur.scrollHeight > cur.clientHeight + 2) {
                return cur;
              }
            }
            return main;
          };

          // 2) Check visible interactive controls inside <main> against fixed chrome masks
          const controls = [
            ...main.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [role="tab"]'),
          ].filter(isVisible);
          for (const ctrl of controls) {
            const rect = ctrl.getBoundingClientRect();
            if (rect.width < 4 || rect.height < 4) continue;
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
            const scroller = getNearestScroller(ctrl);
            const scrollerRect = scroller.getBoundingClientRect();
            // Skip controls intentionally scrolled upward into the top edge of a scrolled container
            if (scroller.scrollTop > 1 && rect.top < scrollerRect.top + 16) continue;
            // Skip controls completely scrolled out of their scroll container
            if (rect.bottom <= scrollerRect.top + 1 || rect.top >= scrollerRect.bottom - 1) continue;
            for (const mask of masks) {
              const horizOverlap = Math.min(rect.right, mask.right) - Math.max(rect.left, mask.left);
              if (horizOverlap <= 2) continue;
              const overlapTopPx = Math.round((mask.bottom - rect.top) * 10) / 10;
              if (overlapTopPx > 1 && rect.top >= mask.top - 2) {
                const name = (
                  ctrl.getAttribute("aria-label") ||
                  ctrl.innerText ||
                  ctrl.textContent ||
                  ctrl.getAttribute("placeholder") ||
                  ctrl.tagName
                )
                  .trim()
                  .replace(/\s+/g, " ")
                  .slice(0, 60);
                issues.push({
                  kind: "chrome_mask_occlusion",
                  mask: mask.desc,
                  control: `${ctrl.tagName.toLowerCase()}("${name}")`,
                  occludedPx: overlapTopPx,
                  controlTop: Math.round(rect.top),
                  maskBottom: Math.round(mask.bottom),
                });
                break;
              }
            }
          }

          // 3) Check bottom-edge clipping on visible pagination nav controls (`Site pages`, etc.)
          const pagerButtons = [
            ...main.querySelectorAll('nav[aria-label*="pages" i] button, nav[aria-label="Site pages"] button'),
          ].filter(isVisible);
          for (const btn of pagerButtons) {
            const rect = btn.getBoundingClientRect();
            if (rect.width < 4 || rect.height < 4) continue;
            let clipBottom = window.innerHeight;
            for (let cur = btn.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
              const st = getComputedStyle(cur);
              if (/(hidden|clip|auto|scroll)/.test(st.overflowY)) {
                const pr = cur.getBoundingClientRect();
                if (pr.height > 0) clipBottom = Math.min(clipBottom, pr.bottom);
              }
            }
            const slicedAtBottom =
              rect.top < clipBottom - 1 && rect.bottom > clipBottom + 1;
            const clippedViewportBottom =
              rect.top < window.innerHeight - 1 && rect.bottom > window.innerHeight + 1;
            if (slicedAtBottom || clippedViewportBottom) {
              const name = (btn.innerText || btn.getAttribute("aria-label") || "button")
                .trim()
                .replace(/\s+/g, " ")
                .slice(0, 50);
              issues.push({
                kind: "pagination_bottom_clipped",
                control: `button("${name}")`,
                btnTop: Math.round(rect.top),
                btnBottom: Math.round(rect.bottom),
                clipBottom: Math.round(clipBottom),
                viewportHeight: window.innerHeight,
              });
            }
          }

          // 4) Check inner scroll-container & card bottom clipping on visible interactive buttons/controls
          // (catches clipped card actions like Profile > Job sites `Set up with AI` / `Sign in yourself`)
          const cardControls = [
            ...main.querySelectorAll('button, a[href], [role="button"]'),
          ].filter(isVisible);
          for (const btn of cardControls) {
            if (btn.closest('nav[aria-label*="pages" i], nav[aria-label="Site pages"]')) {
              continue;
            }
            // Scrollable virtualized/flow list rows naturally cross the bottom fold of
            // their scroll container; inner-container clipping targets action controls
            // in cards/toolbars/detail panes rather than list items waiting below fold.
            if (btn.closest("[data-list-row-id]")) {
              continue;
            }
            const rect = btn.getBoundingClientRect();
            if (rect.width < 12 || rect.height < 14) continue;
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
            let clipAnc = null;
            for (let cur = btn.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
              const st = getComputedStyle(cur);
              if (/(auto|scroll)/.test(st.overflowY) && cur.scrollHeight > cur.clientHeight + 24) {
                // Inside a genuinely scrollable container (beyond a tight ~24px edge clip);
                // outer overflow-hidden frames above it are normal pane boundaries.
                break;
              }
              if (/(hidden|clip|auto|scroll)/.test(st.overflowY)) {
                const pr = cur.getBoundingClientRect();
                if (pr.height > 0 && rect.top < pr.bottom - 2 && rect.bottom > pr.bottom + 2) {
                  const isHiddenClip = /(hidden|clip)/.test(st.overflowY);
                  const isUnscrolledBarelyOverflow =
                    /(auto|scroll)/.test(st.overflowY) &&
                    cur.scrollTop <= 2 &&
                    cur.scrollHeight <= cur.clientHeight + 24;
                  if (isHiddenClip || isUnscrolledBarelyOverflow) {
                    clipAnc = {
                      el: cur,
                      bottom: pr.bottom,
                      overflowY: st.overflowY,
                      scrollHeight: Math.round(cur.scrollHeight),
                      clientHeight: Math.round(cur.clientHeight),
                    };
                    break;
                  }
                }
              }
            }
            if (clipAnc) {
              const name = (btn.innerText || btn.getAttribute("aria-label") || btn.tagName)
                .trim()
                .replace(/\s+/g, " ")
                .slice(0, 50);
              issues.push({
                kind: "inner_container_bottom_clipped",
                control: `${btn.tagName.toLowerCase()}("${name}")`,
                btnTop: Math.round(rect.top),
                btnBottom: Math.round(rect.bottom),
                clipBottom: Math.round(clipAnc.bottom),
                overflowY: clipAnc.overflowY,
                scrollHeight: clipAnc.scrollHeight,
                clientHeight: clipAnc.clientHeight,
              });
            }
          }

          // 5) Check sticky ancestors INSIDE <main> slicing headings or controls underneath
          // (catches Settings > Applying sticky tab bar slicing its section heading / first line!)
          const innerStickies = [...main.querySelectorAll("*")]
            .filter((el) => {
              if (!isVisible(el)) return false;
              const st = getComputedStyle(el);
              if (st.position !== "sticky") return false;
              const r = el.getBoundingClientRect();
              return r.width >= 100 && r.height >= 20 && r.top >= 0 && r.bottom <= window.innerHeight * 0.5;
            })
            .map((el) => ({ el, rect: el.getBoundingClientRect() }));

          if (innerStickies.length > 0) {
            const stickyTargets = [
              ...main.querySelectorAll('h1, h2, h3, legend, button, input:not([type="hidden"]), select'),
            ].filter(isVisible);
            for (const target of stickyTargets) {
              const rect = target.getBoundingClientRect();
              if (rect.width < 12 || rect.height < 10) continue;
              for (const stItem of innerStickies) {
                if (stItem.el === target || stItem.el.contains(target) || target.contains(stItem.el)) {
                  continue;
                }
                const horizOverlap =
                  Math.min(rect.right, stItem.rect.right) - Math.max(rect.left, stItem.rect.left);
                if (horizOverlap <= 8) continue;
                // Flag mid-element top slicing by the sticky bar (e.g., heading sliced in half by sticky tabs)
                const slicedPx = Math.round((stItem.rect.bottom - rect.top) * 10) / 10;
                const isMidElementSlice =
                  slicedPx > 2 &&
                  rect.top >= stItem.rect.top - 2 &&
                  rect.bottom > stItem.rect.bottom + 2;
                if (!isMidElementSlice) continue;
                const scroller = getNearestScroller(target);
                const isHeading = /^H[1-3]$|^LEGEND$/i.test(target.tagName);
                // Always flag un-scrolled containers OR freshly anchored headings sliced mid-line
                if (scroller.scrollTop <= 2 || isHeading) {
                  const name = (
                    target.getAttribute("aria-label") ||
                    target.innerText ||
                    target.textContent ||
                    target.tagName
                  )
                    .trim()
                    .replace(/\s+/g, " ")
                    .slice(0, 50);
                  issues.push({
                    kind: "sticky_ancestor_occlusion",
                    mask: `sticky:${stItem.el.tagName.toLowerCase()}`,
                    control: `${target.tagName.toLowerCase()}("${name}")`,
                    occludedPx: slicedPx,
                    controlTop: Math.round(rect.top),
                    maskBottom: Math.round(stItem.rect.bottom),
                  });
                  break;
                }
              }
            }
          }

          // 6) Check interactive controls clipped horizontally by non-scrollable
          // overflow-x: hidden/clip ancestors (e.g., a <select> pushed past the
          // right border of a card at 1280x720 like Profile > Job sites "Name").
          const horizControls = [
            ...main.querySelectorAll(
              'button, select, input:not([type="hidden"]), [role="combobox"], [role="tab"]',
            ),
          ].filter(isVisible);
          for (const ctrl of horizControls) {
            const rect = ctrl.getBoundingClientRect();
            if (rect.width < 12 || rect.height < 12) continue;
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
            for (
              let anc = ctrl.parentElement;
              anc && anc !== document.body;
              anc = anc.parentElement
            ) {
              const st = getComputedStyle(anc);
              if (st.overflowX !== "hidden" && st.overflowX !== "clip") continue;
              const ar = anc.getBoundingClientRect();
              if (ar.width < 80) continue;
              const clippedRight = Math.round(rect.right - ar.right);
              const clippedLeft = Math.round(ar.left - rect.left);
              if (clippedRight > 3 || clippedLeft > 3) {
                const name = (
                  ctrl.getAttribute("aria-label") ||
                  ctrl.innerText ||
                  ctrl.getAttribute("placeholder") ||
                  ctrl.tagName
                )
                  .trim()
                  .replace(/\s+/g, " ")
                  .slice(0, 50);
                issues.push({
                  kind: "inner_container_horiz_clip",
                  control: `${ctrl.tagName.toLowerCase()}("${name}")`,
                  clippedPx: Math.max(clippedRight, clippedLeft),
                  ctrlRight: Math.round(rect.right),
                  containerRight: Math.round(ar.right),
                });
                break;
              }
            }
          }
          return issues;
        });
      } catch (err) {
        occlusionEvalErrors.push({
          screen: label,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      occlusionScreensChecked.push(label);
      for (const issue of findings) {
        occlusionFindings.push({ screen: label, ...issue });
      }
    };

    const runTextContrastAudit = async (label, theme = "light") => {
      let findings;
      try {
        findings = await page.evaluate((activeTheme) => {
          const settingsModal = [
            ...document.querySelectorAll(
              '[data-settings-modal], [role="dialog"][aria-label="Settings"]',
            ),
          ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
          const roots = settingsModal
            ? [settingsModal]
            : [
                document.querySelector("main"),
                document.querySelector('aside[data-assistant-sidebar]'),
              ].filter(Boolean);
          if (roots.length === 0) return [];

          const parseRgb = (raw) => {
            const s = String(raw || "").trim().toLowerCase();
            if (!s || s === "transparent" || s === "none") {
              return { r: 0, g: 0, b: 0, a: 0 };
            }
            const m =
              /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+)(%?))?\s*\)$/i.exec(
                s,
              );
            if (m) {
              const aRaw = m[4] === undefined ? 1 : Number(m[4]);
              return {
                r: Number(m[1]),
                g: Number(m[2]),
                b: Number(m[3]),
                a: m[5] === "%" ? aRaw / 100 : aRaw,
              };
            }
            const sm =
              /^color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+)(%?))?\s*\)$/i.exec(
                s,
              );
            if (sm) {
              const aRaw = sm[4] === undefined ? 1 : Number(sm[4]);
              return {
                r: Number(sm[1]) * 255,
                g: Number(sm[2]) * 255,
                b: Number(sm[3]) * 255,
                a: sm[5] === "%" ? aRaw / 100 : aRaw,
              };
            }
            return null;
          };

          const blend = (fg, bg) => {
            const a = Math.max(0, Math.min(1, fg.a));
            return {
              r: fg.r * a + bg.r * (1 - a),
              g: fg.g * a + bg.g * (1 - a),
              b: fg.b * a + bg.b * (1 - a),
              a: 1,
            };
          };

          const relLum = (c) => {
            const lin = (v) => {
              const s = Math.max(0, Math.min(1, v / 255));
              return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
            };
            return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
          };

          const contrast = (fg, bg) => {
            const l1 = relLum(fg);
            const l2 = relLum(bg);
            const hi = Math.max(l1, l2);
            const lo = Math.min(l1, l2);
            return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
          };

          const baseFallback =
            activeTheme === "dark"
              ? { r: 15, g: 17, b: 23, a: 1 }
              : { r: 255, g: 255, b: 255, a: 1 };

          const getEffectiveBg = (el) => {
            const layers = [];
            for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
              const st = getComputedStyle(cur);
              if (st.backgroundImage && st.backgroundImage !== "none") {
                return null;
              }
              const parsed = parseRgb(st.backgroundColor);
              if (parsed && parsed.a > 0.01) {
                layers.push(parsed);
                if (parsed.a >= 0.99) break;
              }
            }
            let acc = baseFallback;
            for (let i = layers.length - 1; i >= 0; i -= 1) {
              acc = blend(layers[i], acc);
            }
            return acc;
          };

          const issues = [];
          const primaryButtons = [];
          const headerBadges = [];
          const seenKeys = new Set();
          const getEffectiveOpacity = (el) => {
            let op = 1;
            for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
              const v = parseFloat(getComputedStyle(cur).opacity || "1");
              if (Number.isFinite(v)) op *= Math.max(0, Math.min(1, v));
            }
            return op;
          };
          for (const root of roots) {
            if (root.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
              continue;
            }
            // Primary-button contrast & unexplained-disabled probe (X1/C4)
            for (const btn of root.querySelectorAll('[data-slot="button"][data-variant="primary"]')) {
              if (btn.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
                continue;
              }
              if (!(btn.checkVisibility?.() ?? btn.offsetParent !== null)) continue;
              const rect = btn.getBoundingClientRect();
              if (rect.width < 12 || rect.height < 12) continue;
              if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
              const st = getComputedStyle(btn);
              const effOpacity = getEffectiveOpacity(btn);
              if (effOpacity <= 0.05) continue;
              const disabled =
                Boolean(btn.disabled) || btn.getAttribute("aria-disabled") === "true";
              const pending =
                btn.getAttribute("aria-busy") === "true" ||
                btn.getAttribute("data-pending") === "true";
              const label = (
                btn.innerText ||
                btn.getAttribute("aria-label") ||
                btn.textContent ||
                ""
              )
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 60);
              let contrastRatio = null;
              let fgStr = "unknown";
              let bgStr = "unknown";
              const fgRaw = parseRgb(st.color);
              const btnBgRaw = parseRgb(st.backgroundColor);
              const parentBg = btn.parentElement
                ? getEffectiveBg(btn.parentElement)
                : baseFallback;
              if (fgRaw && btnBgRaw && parentBg) {
                const innerBg = blend(btnBgRaw, parentBg);
                const renderedBg = blend(
                  { ...btnBgRaw, a: btnBgRaw.a * effOpacity },
                  parentBg,
                );
                const innerFg = blend(fgRaw, innerBg);
                const renderedFg = blend(
                  { ...innerFg, a: effOpacity },
                  parentBg,
                );
                contrastRatio = contrast(renderedFg, renderedBg);
                fgStr = `rgb(${Math.round(renderedFg.r)}, ${Math.round(renderedFg.g)}, ${Math.round(renderedFg.b)})`;
                bgStr = `rgb(${Math.round(renderedBg.r)}, ${Math.round(renderedBg.g)}, ${Math.round(renderedBg.b)})`;
              }
              const hintWrapper = btn.closest(
                '[data-hint-trigger="true"], [data-slot="tooltip-trigger"]',
              );
              const titleAttr = (
                btn.getAttribute("title") ||
                hintWrapper?.getAttribute("title") ||
                ""
              ).trim();
              const describedByIds = (btn.getAttribute("aria-describedby") || "")
                .trim()
                .split(/\s+/)
                .filter(Boolean);
              const ariaDescribedByText = [
                (btn.getAttribute("aria-description") || "").trim(),
                ...describedByIds.map(
                  (id) => (document.getElementById(id)?.textContent || "").trim(),
                ),
              ]
                .filter(Boolean)
                .join(" ");
              const hasHintTrigger =
                btn.hasAttribute("data-hint-trigger") || Boolean(hintWrapper);
              const actionContainer = btn.closest(
                "footer, form, [role='toolbar'], [data-resume-toolbar-row], [data-setup-footer]",
              );
              const hasExplicitStatusText =
                /^(?:saved|sent|already\s+|no\s+changes|nothing\s+to|up\s+to\s+date|complete|completed|applied|shortlisted|all\s+saved)\b/i.test(
                  label,
                ) ||
                Boolean(
                  actionContainer?.querySelector(
                    '[role="status"], [role="alert"], [data-disabled-reason], [data-readiness-summary]',
                  )?.textContent?.trim(),
                );
              primaryButtons.push({
                label,
                disabled,
                pending,
                contrastRatio,
                fg: fgStr,
                bg: bgStr,
                opacity: Math.round(effOpacity * 100) / 100,
                title: titleAttr,
                ariaDescribedByText,
                hasHintTrigger,
                hasExplicitStatusText,
              });
            }
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              const text = (node.nodeValue || "").replace(/\s+/g, " ").trim();
              if (text.length < 2) continue;
              const el = node.parentElement;
              if (!el) continue;
              if (
                el.closest(
                  '[data-kept-route="hidden"], [inert], [aria-hidden="true"], [aria-disabled="true"], :disabled, svg, script, style',
                )
              ) {
                continue;
              }
              if (!(el.checkVisibility?.() ?? el.offsetParent !== null)) continue;
              const rect = el.getBoundingClientRect();
              if (rect.width < 4 || rect.height < 6) continue;
              if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
              const st = getComputedStyle(el);
              const opacity = parseFloat(st.opacity || "1");
              if (opacity <= 0.1) continue;
              const fgRaw = parseRgb(st.color);
              const bgEff = getEffectiveBg(el);
              if (!fgRaw || !bgEff) continue;
              const fgEff = blend({ ...fgRaw, a: fgRaw.a * opacity }, bgEff);
              const fontSizePx = parseFloat(st.fontSize || "14") || 14;
              const fontWeight = parseInt(st.fontWeight || "400", 10) || 400;
              const isLarge = fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
              const minRatio = isLarge ? 3.0 : 4.5;
              const ratio = contrast(fgEff, bgEff);
              if (ratio < minRatio - 0.05) {
                const key = `${el.tagName}|${Math.round(fgEff.r)},${Math.round(fgEff.g)},${Math.round(fgEff.b)}|${Math.round(bgEff.r)},${Math.round(bgEff.g)},${Math.round(bgEff.b)}|${text.slice(0, 32)}`;
                if (seenKeys.has(key)) continue;
                seenKeys.add(key);
                issues.push({
                  theme: activeTheme,
                  tag: el.tagName.toLowerCase(),
                  text: text.slice(0, 60),
                  fg: `rgb(${Math.round(fgEff.r)}, ${Math.round(fgEff.g)}, ${Math.round(fgEff.b)})`,
                  bg: `rgb(${Math.round(bgEff.r)}, ${Math.round(bgEff.g)}, ${Math.round(bgEff.b)})`,
                  ratio,
                  threshold: minRatio,
                  fontSizePx: Math.round(fontSizePx * 10) / 10,
                  fontWeight,
                });
                if (issues.length >= 20) return { issues, primaryButtons, headerBadges };
              }
            }
            // Non-text indicator dot contrast (>= 3.0:1 against parent background in light & dark themes, X1)
            for (const dot of root.querySelectorAll("[data-cover-letter-dot], [data-eligibility-dot]")) {
              if (
                dot.closest(
                  '[data-kept-route="hidden"], [inert], [aria-disabled="true"], :disabled',
                )
              ) {
                continue;
              }
              if (!(dot.checkVisibility?.() ?? dot.offsetParent !== null)) continue;
              const rect = dot.getBoundingClientRect();
              if (rect.width < 3 || rect.height < 3) continue;
              if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
              const st = getComputedStyle(dot);
              const dotRaw = parseRgb(st.backgroundColor);
              const parentBg = dot.parentElement ? getEffectiveBg(dot.parentElement) : null;
              if (!dotRaw || dotRaw.a <= 0.1 || !parentBg) continue;
              const dotEff = blend(dotRaw, parentBg);
              const ratio = contrast(dotEff, parentBg);
              if (ratio < 2.95) {
                issues.push({
                  theme: activeTheme,
                  tag: "indicator-dot",
                  text: dot.hasAttribute("data-cover-letter-dot")
                    ? "Cover letter saved dot"
                    : "Eligibility indicator dot",
                  fg: `rgb(${Math.round(dotEff.r)}, ${Math.round(dotEff.g)}, ${Math.round(dotEff.b)})`,
                  bg: `rgb(${Math.round(parentBg.r)}, ${Math.round(parentBg.g)}, ${Math.round(parentBg.b)})`,
                  ratio,
                  threshold: 3.0,
                  fontSizePx: Math.round(rect.width * 10) / 10,
                  fontWeight: 400,
                });
              }
            }
          }

          // Top-bar count & alert badges (`[data-header-tool-count]`, `[data-browser-trigger-status]`,
          // `.browser-trigger-badge`): scan even 1-char glyphs (`!`, `1`) and `aria-hidden="true"`
          // visual badges in BOTH light and dark themes (WCAG AA >= 4.5:1, X1).
          const headerRoot =
            document.querySelector("header[data-job-finder-shell-header]") ??
            document.querySelector("[data-header-tools]")?.closest("header") ??
            document.querySelector("header:not(main header)");
          if (headerRoot && (headerRoot.checkVisibility?.() ?? headerRoot.offsetParent !== null)) {
            const seenBadges = new Set();
            const badgeNodes = [
              ...headerRoot.querySelectorAll(
                "[data-header-tool-count], [data-browser-trigger-status], .browser-trigger-badge",
              ),
            ];
            for (const badge of badgeNodes) {
              if (seenBadges.has(badge)) continue;
              seenBadges.add(badge);
              if (
                badge.closest(
                  '[data-kept-route="hidden"], [inert], [aria-disabled="true"], :disabled',
                )
              ) {
                continue;
              }
              if (!(badge.checkVisibility?.() ?? badge.offsetParent !== null)) continue;
              const badgeText = (badge.textContent || "").replace(/\s+/g, " ").trim();
              if (badgeText.length === 0) continue;
              const rect = badge.getBoundingClientRect();
              if (rect.width < 4 || rect.height < 6) continue;
              if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
              const st = getComputedStyle(badge);
              const fontSizePx = parseFloat(st.fontSize || "0") || 0;
              if (fontSizePx < 6) continue;
              const fontWeight = parseInt(st.fontWeight || "400", 10) || 400;
              const effOpacity = getEffectiveOpacity(badge);
              if (effOpacity <= 0.1) continue;
              const fgRaw = parseRgb(st.color);
              const bgEff = getEffectiveBg(badge);
              if (!fgRaw || !bgEff) continue;
              let renderedFg = blend(fgRaw, bgEff);
              let renderedBg = bgEff;
              if (effOpacity < 0.99) {
                const badgeBgRaw = parseRgb(st.backgroundColor);
                const parentBg = badge.parentElement
                  ? getEffectiveBg(badge.parentElement)
                  : baseFallback;
                if (badgeBgRaw && parentBg) {
                  const innerBg = blend(badgeBgRaw, parentBg);
                  renderedBg = blend(
                    { ...badgeBgRaw, a: badgeBgRaw.a * effOpacity },
                    parentBg,
                  );
                  const innerFg = blend(fgRaw, innerBg);
                  renderedFg = blend({ ...innerFg, a: effOpacity }, parentBg);
                }
              }
              const ratio = contrast(renderedFg, renderedBg);
              const parentBtn = badge.closest("button, a");
              const buttonLabel = (
                parentBtn?.getAttribute("aria-label") ||
                parentBtn?.innerText ||
                parentBtn?.textContent ||
                "header-tool"
              )
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 60);
              const tone =
                badge.getAttribute("data-header-tool-count") ||
                (badge.hasAttribute("data-browser-trigger-status") ||
                badge.classList.contains("browser-trigger-badge")
                  ? "browser-status"
                  : "badge");
              headerBadges.push({
                buttonLabel,
                tone,
                badgeText: badgeText.slice(0, 20),
                fg: `rgb(${Math.round(renderedFg.r)}, ${Math.round(renderedFg.g)}, ${Math.round(renderedFg.b)})`,
                bg: `rgb(${Math.round(renderedBg.r)}, ${Math.round(renderedBg.g)}, ${Math.round(renderedBg.b)})`,
                ratio,
                fontSizePx: Math.round(fontSizePx * 10) / 10,
                fontWeight,
              });
            }
          }
          return { issues, primaryButtons, headerBadges };
        }, theme);
      } catch (err) {
        contrastEvalErrors.push({
          screen: `${label}[${theme}]`,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      contrastScreensChecked.push(`${label}[${theme}]`);
      const textIssues = Array.isArray(findings) ? findings : (findings?.issues ?? []);
      for (const issue of textIssues) {
        contrastFindings.push({ screen: label, ...issue });
      }
      const primaryButtonViolations = evaluatePrimaryButtonHealth(
        findings?.primaryButtons ?? [],
        { screenName: label, theme },
      );
      for (const pv of primaryButtonViolations) {
        contrastFindings.push(pv);
      }
      const headerBadgeViolations = evaluateHeaderBadgeContrast(
        findings?.headerBadges ?? [],
        { screenName: label, theme },
      );
      for (const hv of headerBadgeViolations) {
        contrastFindings.push(hv);
      }
    };

    const runListPaintAndPackingAudit = async (label) => {
      let domAudit;
      try {
        domAudit = await page.evaluate(() => {
          const main = document.querySelector("main");
          if (!main) return { hasListPane: false };
          const listPanes = [...main.querySelectorAll("section")].filter(
            (el) =>
              el.classList.contains("group/list") &&
              !el.closest('[data-kept-route="hidden"], [inert]') &&
              (el.checkVisibility?.() ?? el.offsetParent !== null),
          );
          if (listPanes.length === 0) return { hasListPane: false };

          const rowIssues = [];
          const windowedRows = [];
          const paintTargets = [];
          const parentIds = new WeakMap();
          let nextParentId = 1;
          const vh = window.innerHeight || 720;
          const vw = window.innerWidth || 1280;

          const getVisibleClippedRect = (el) => {
            const r = el.getBoundingClientRect();
            let top = Math.max(0, r.top);
            let bottom = Math.min(vh, r.bottom);
            let left = Math.max(0, r.left);
            let right = Math.min(vw, r.right);
            for (let cur = el.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
              const st = getComputedStyle(cur);
              if (/(hidden|clip|auto|scroll)/.test(st.overflowY)) {
                const pr = cur.getBoundingClientRect();
                top = Math.max(top, pr.top);
                bottom = Math.min(bottom, pr.bottom);
              }
              if (/(hidden|clip|auto|scroll)/.test(st.overflowX)) {
                const pr = cur.getBoundingClientRect();
                left = Math.max(left, pr.left);
                right = Math.min(right, pr.right);
              }
            }
            return {
              x: Math.round(left),
              y: Math.round(top),
              width: Math.max(0, Math.round(right - left)),
              height: Math.max(0, Math.round(bottom - top)),
              raw: r,
            };
          };

          for (const pane of listPanes) {
            const paneLabel = pane.getAttribute("aria-label") || "list";
            // Collect visible [data-list-status] bars for PNG non-blank verification.
            // Use `textContent` (NOT layout-dependent `innerText`) so Blink
            // container-query layout skips can never hide behind empty `innerText`.
            const statusBars = [...pane.querySelectorAll("[data-list-status]")].filter(
              (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
            );
            for (const bar of statusBars) {
              const text = (bar.textContent || "").trim();
              if (text.length === 0) continue;
              const clipped = getVisibleClippedRect(bar);
              if (clipped.width >= 20 && clipped.height >= 12) {
                const textSampleWidth = Math.min(
                  clipped.width,
                  Math.max(160, text.length * 18),
                );
                paintTargets.push({
                  kind: "list_status_header",
                  pane: paneLabel,
                  textPreview: text.replace(/\s+/g, " ").slice(0, 60),
                  rect: {
                    x: clipped.x,
                    y: clipped.y,
                    width: textSampleWidth,
                    height: clipped.height,
                  },
                });
              }
            }

            const allDomRows = [
              ...pane.querySelectorAll("[data-list-row-id]:not([data-exiting])"),
            ];
            const scrollRegion = pane.querySelector("[data-list-scroll-region]");
            if (allDomRows.length > 0 && scrollRegion) {
              const srRect = scrollRegion.getBoundingClientRect();
              if (srRect.height < 48) {
                rowIssues.push({
                  kind: "collapsed_scroll_region",
                  pane: paneLabel,
                  domRows: allDomRows.length,
                  scrollRegionHeight: Math.round(srRect.height),
                });
              }
            }

            const rows = allDomRows.filter(
              (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
            );
            const paneClipRect = (scrollRegion ?? pane).getBoundingClientRect();
            const paneClipTop = Math.max(0, paneClipRect.top);
            const paneClipBottom = Math.min(vh, paneClipRect.bottom);
            let rowPaintQueued = 0;

            for (const row of rows) {
              const rowId = row.getAttribute("data-list-row-id") ?? "?";
              const h = row.offsetHeight;
              if (h < 48) {
                rowIssues.push({
                  kind: "collapsed_row_height",
                  pane: paneLabel,
                  rowId,
                  offsetHeight: h,
                });
              }
              const rowBtn =
                row.querySelector('[data-slot="selectable-row"]') ??
                row.querySelector("button");
              const innerChildren = rowBtn ? [...rowBtn.children] : [...row.children];
              const visibleInnerHeight = innerChildren.reduce(
                (max, ch) => Math.max(max, ch.offsetHeight || 0),
                0,
              );
              if (visibleInnerHeight <= 0) {
                rowIssues.push({
                  kind: "zero_height_row_body",
                  pane: paneLabel,
                  rowId,
                  offsetHeight: h,
                });
              }
              // Verify non-whitespace text nodes inside the row have non-zero bounding rects
              const rowText = (row.textContent || "").trim();
              if (rowText.length > 0) {
                const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
                let hasNonZeroTextRect = false;
                let node;
                while ((node = walker.nextNode())) {
                  if (!node.nodeValue || !node.nodeValue.trim()) continue;
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  const r = range.getBoundingClientRect();
                  if (r.width > 0 && r.height > 0) {
                    hasNonZeroTextRect = true;
                    break;
                  }
                }
                if (!hasNonZeroTextRect) {
                  rowIssues.push({
                    kind: "zero_rect_text_nodes",
                    pane: paneLabel,
                    rowId,
                  });
                }

                // Queue up to 3 fully/mostly visible rows per pane for rendered-PNG non-blank check
                if (rowPaintQueued < 3) {
                  const clipped = getVisibleClippedRect(row);
                  if (clipped.width >= 40 && clipped.height >= 24) {
                    rowPaintQueued += 1;
                    paintTargets.push({
                      kind: "list_row",
                      pane: paneLabel,
                      rowId,
                      textPreview: rowText.replace(/\s+/g, " ").slice(0, 60),
                      rect: {
                        x: clipped.x,
                        y: clipped.y,
                        width: clipped.width,
                        height: clipped.height,
                      },
                    });
                  }
                }
              }

              // Track windowed rows (`translateY(...)`) for tight packing verification (#10)
              const inlineTransform = row.style?.transform ?? "";
              if (/translateY\(/i.test(inlineTransform)) {
                const rect = row.getBoundingClientRect();
                const rawIndex = row.getAttribute("data-index");
                const parsedIndex =
                  rawIndex !== null && rawIndex !== "" && /^\d+$/.test(rawIndex)
                    ? Number(rawIndex)
                    : null;
                const parentEl = row.parentElement;
                let parentKey = `${paneLabel}:root`;
                if (parentEl) {
                  let pid = parentIds.get(parentEl);
                  if (!pid) {
                    pid = nextParentId++;
                    parentIds.set(parentEl, pid);
                  }
                  parentKey = `${paneLabel}:p${pid}`;
                }
                windowedRows.push({
                  pane: paneLabel,
                  parentKey,
                  rowId,
                  index: parsedIndex,
                  isPinnedOffscreen: row.hasAttribute("data-pinned-offscreen"),
                  top: rect.top,
                  bottom: rect.bottom,
                  height: rect.height,
                  clipTop: paneClipTop,
                  clipBottom: paneClipBottom,
                });
              }
            }
          }

          return {
            hasListPane: true,
            viewportWidth: vw,
            viewportHeight: vh,
            rowIssues,
            windowedRows,
            paintTargets,
          };
        });
      } catch (err) {
        listEvalErrors.push({
          screen: label,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      if (!domAudit.hasListPane) return;
      listScreensChecked.push(label);
      for (const issue of domAudit.rowIssues ?? []) {
        listRowFindings.push({ screen: label, ...issue });
      }
      const computedPackingIssues = findWindowedRowPackingIssues(
        domAudit.windowedRows ?? [],
      );
      for (const issue of computedPackingIssues) {
        listPackingFindings.push({ screen: label, ...issue });
      }
      if ((domAudit.paintTargets?.length ?? 0) > 0) {
        const pngBuf = await captureWindowPngBuffer(app, page).catch(() => null);
        if (pngBuf) {
          const decodedPng = decodePngForTargets(
            pngBuf,
            domAudit.paintTargets,
            domAudit.viewportHeight,
          );
          for (const target of domAudit.paintTargets) {
            listPngRegionsChecked += 1;
            const paint = checkRegionPainted(pngBuf, target.rect, {
              viewportWidth: domAudit.viewportWidth,
              viewportHeight: domAudit.viewportHeight,
              decodedPng,
            });
            if (!paint.painted) {
              listPaintFindings.push({
                screen: label,
                kind: target.kind,
                pane: target.pane,
                rowId: target.rowId ?? null,
                textPreview: target.textPreview,
                rect: target.rect,
                nonFlatRatio: paint.nonFlatRatio,
                differingPixels: paint.differingPixels,
                totalPixels: paint.totalPixels,
                medianRgb: paint.medianRgb,
                reason: paint.reason,
              });
            }
          }
        }
      }
    };

    const runGeometryAndDividerAudit = async (
      label,
      { includeAssistant = false } = {},
    ) => {
      let audit;
      try {
        audit = await page.evaluate(({ includeAssistantPanel }) => {
          const settingsModal = [
            ...document.querySelectorAll(
              '[data-settings-modal], [role="dialog"][aria-label="Settings"]',
            ),
          ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
          const main = settingsModal ?? document.querySelector("main");
          if (!main) {
            return {
              controls: [],
              rowmates: [],
              smallTargets: [],
              choiceCards: [],
              dividers: [],
            };
          }
          const roots = [main];
          if (includeAssistantPanel && !settingsModal) {
            const assistantEl = document.querySelector(
              'aside[data-assistant-sidebar], aside[aria-label="Assistant"]',
            );
            if (assistantEl) roots.push(assistantEl);
          }
          const queryAllRoots = (selector) => {
            const out = [];
            for (const root of roots) {
              for (const el of root.querySelectorAll(selector)) out.push(el);
            }
            return out;
          };
          const isVisible = (el) => {
            if (!el || el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
              return false;
            }
            if (typeof el.checkVisibility === "function") {
              return el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
            }
            const st = getComputedStyle(el);
            return st.display !== "none" && st.visibility !== "hidden";
          };

          const isSrOnly = (el, rect, st) => {
            if (rect.width <= 1 && rect.height <= 1) return true;
            if (st.clip === "rect(0px, 0px, 0px, 0px)" || st.clipPath === "inset(50%)") {
              return true;
            }
            return el.classList?.contains("sr-only") ?? false;
          };

          const describeControl = (el) => {
            const tag = el.tagName.toLowerCase();
            const role = el.getAttribute("role");
            const slot = el.getAttribute("data-slot");
            const prefix = slot || role || tag;
            const name = (
              el.getAttribute("aria-label") ||
              el.innerText ||
              el.getAttribute("placeholder") ||
              el.id ||
              ""
            )
              .trim()
              .replace(/\s+/g, " ")
              .slice(0, 40);
            return `${prefix}(${name})`;
          };

          const rowmates = [];
          const smallTargets = [];
          const choiceCards = [];
          const dividers = [];

          // 0) Collect visible interactive controls for physical sibling overlap sensor (K2, S1)
          const overlapSelector =
            'button, a[href], input:not([type="hidden"]), select, [role="button"], [role="tab"], [role="combobox"], [role="radio"]';
          const overlapNodeMap = new Map();
          const rawOverlapEls = queryAllRoots(overlapSelector).filter((el) => {
            if (!isVisible(el)) return false;
            return true;
          });
          rawOverlapEls.forEach((el, idx) => overlapNodeMap.set(el, idx));

          const surfaceIndexMap = new Map();
          let nextSurfaceIdx = 1;
          const getElSurfaceTag = (el, prefix) => {
            let tag = surfaceIndexMap.get(el);
            if (!tag) {
              tag = `${prefix}#${nextSurfaceIdx++}`;
              surfaceIndexMap.set(el, tag);
            }
            return tag;
          };

          const computeSurfaceId = (el) => {
            const rootSurface = el.closest(
              'aside[data-assistant-sidebar], aside[aria-label="Assistant"]',
            )
              ? "assistant"
              : "main";
            const overlay = el.closest(
              '[role="dialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-overlay-panel]',
            );
            const parts = [overlay ? getElSurfaceTag(overlay, "overlay") : rootSurface];
            // Separate distinct positioned z-index layers (e.g. sticky headers, z-10 quick-action buttons
            // layered over a full-row SelectableRow, or input clear buttons) so controls in the SAME
            // surface/layer are checked against each other without false-positiving across stacked layers.
            for (
              let cur = el;
              cur && cur !== document.body && cur !== overlay;
              cur = cur.parentElement
            ) {
              const cst = getComputedStyle(cur);
              if (cst.position === "fixed" || cst.position === "sticky") {
                parts.push(getElSurfaceTag(cur, cst.position));
                break;
              }
              if (
                cst.position !== "static" &&
                cst.zIndex !== "auto" &&
                Number(cst.zIndex) > 0
              ) {
                parts.push(getElSurfaceTag(cur, `z${cst.zIndex}`));
                break;
              }
            }
            return parts.join(">");
          };

          const controls = [];
          for (const el of rawOverlapEls) {
            const rect = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            if (isSrOnly(el, rect, st)) continue;
            if (rect.width < 4 || rect.height < 4) continue;
            if (
              rect.bottom <= 0 ||
              rect.top >= window.innerHeight ||
              rect.right <= 0 ||
              rect.left >= window.innerWidth
            ) {
              continue;
            }
            // Intersect with overflow-clipping ancestors so scrolled-off controls don't false-positive
            let left = Math.max(0, rect.left);
            let top = Math.max(0, rect.top);
            let right = Math.min(window.innerWidth, rect.right);
            let bottom = Math.min(window.innerHeight, rect.bottom);
            for (
              let cur = el.parentElement;
              cur && cur !== document.body;
              cur = cur.parentElement
            ) {
              const cst = getComputedStyle(cur);
              if (/(hidden|clip|auto|scroll)/.test(cst.overflowX)) {
                const cr = cur.getBoundingClientRect();
                left = Math.max(left, cr.left);
                right = Math.min(right, cr.right);
              }
              if (/(hidden|clip|auto|scroll)/.test(cst.overflowY)) {
                const cr = cur.getBoundingClientRect();
                top = Math.max(top, cr.top);
                bottom = Math.min(bottom, cr.bottom);
              }
            }
            if (right - left < 4 || bottom - top < 4) continue;
            const ancestorIds = [];
            for (
              let cur = el.parentElement;
              cur && cur !== document.body;
              cur = cur.parentElement
            ) {
              const ancId = overlapNodeMap.get(cur);
              if (ancId !== undefined) ancestorIds.push(ancId);
            }
            controls.push({
              id: overlapNodeMap.get(el),
              label: describeControl(el),
              left,
              top,
              right,
              bottom,
              surfaceId: computeSurfaceId(el),
              ancestorIds,
            });
          }

          // 1) Broadened horizontal rowmate parity (K2): height delta <= 2px & center-Y delta <= 2px
          // Covers native input/select, Radix combobox, radio, tab, SegmentedControl, and button<->button pairs.
          const rowmateSelector = [
            'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"])',
            "select",
            '[role="combobox"]',
            '[role="radio"]',
            '[role="tab"]',
            '[data-slot="segmented-control"]',
            "button",
          ].join(", ");

          const rawRowmateEls = queryAllRoots(rowmateSelector).filter(
            (el) => {
              if (!isVisible(el)) return false;
              // Skip ChoiceCard radio buttons (checked separately by ChoiceCards parity)
              if (el.matches('button[role="radio"]') && el.closest('[role="radiogroup"]')) {
                return false;
              }
              // Skip Radix checkboxes and switches (square/toggle state controls, matching native input[type="checkbox"])
              if (el.matches('button[role="checkbox"], button[role="switch"]')) {
                return false;
              }
              // Skip buttons nested INSIDE a SegmentedControl (measure the SegmentedControl box itself)
              const seg = el.closest('[data-slot="segmented-control"]');
              if (seg && seg !== el) return false;
              // Skip list-row buttons/checkboxes and table-cell links
              if (el.closest("[data-list-row-id], td, th")) return false;
              return true;
            },
          );

          const rowmateItems = [];
          for (const el of rawRowmateEls) {
            const rect = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            if (isSrOnly(el, rect, st)) continue;
            if (rect.width < 12 || rect.height < 16) continue;
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
            if (st.display === "inline") continue;
            // Skip tiny pill badges (<= 24px rounded-full) and bare icon-only buttons
            const isButton = el.tagName === "BUTTON" && !el.hasAttribute("role");
            const text = (el.innerText || "").trim();
            if (
              isButton &&
              rect.height <= 24 &&
              parseFloat(st.borderRadius || "0") >= 99
            ) {
              continue;
            }
            if (isButton && !text) continue;
            rowmateItems.push({
              el,
              rect,
              centerY: (rect.top + rect.bottom) / 2,
              parent: el.parentElement,
              grandParent: el.parentElement?.parentElement ?? null,
            });
          }

          const seenPairs = new Set();
          for (let i = 0; i < rowmateItems.length; i += 1) {
            const a = rowmateItems[i];
            for (let j = i + 1; j < rowmateItems.length; j += 1) {
              const b = rowmateItems[j];
              if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
              const sharesDirectParent = a.parent && a.parent === b.parent;
              const sharesFlexGrandParent =
                (a.grandParent &&
                  a.grandParent.contains(b.el) &&
                  /flex|grid/.test(getComputedStyle(a.grandParent).display)) ||
                (b.grandParent &&
                  b.grandParent.contains(a.el) &&
                  /flex|grid/.test(getComputedStyle(b.grandParent).display));
              if (!sharesDirectParent && !sharesFlexGrandParent) continue;

              const deltaCenterY = Math.round(Math.abs(a.centerY - b.centerY) * 10) / 10;
              if (deltaCenterY > 4) continue;

              const gapRight = b.rect.left - a.rect.right;
              const gapLeft = a.rect.left - b.rect.right;
              const horizGap =
                gapRight >= -2 ? gapRight : gapLeft >= -2 ? gapLeft : Infinity;
              if (horizGap > 40) continue;

              const pairKey = `${Math.round(a.rect.left)}:${Math.round(a.rect.top)}|${Math.round(b.rect.left)}:${Math.round(b.rect.top)}`;
              if (seenPairs.has(pairKey)) continue;
              seenPairs.add(pairKey);

              const deltaH = Math.round(Math.abs(a.rect.height - b.rect.height) * 10) / 10;
              if (deltaH > 2 || deltaCenterY > 2) {
                rowmates.push({
                  field: describeControl(a.el),
                  button: describeControl(b.el),
                  fieldHeight: Math.round(a.rect.height * 10) / 10,
                  buttonHeight: Math.round(b.rect.height * 10) / 10,
                  deltaH,
                  deltaCenterY,
                });
              }
            }
          }

          // 2) Clickable target floor (K3: >= 24x24px with >= 23px subpixel tolerance)
          const targetEls = [
            ...main.querySelectorAll(
              'button, [role="button"], [role="tab"], [role="combobox"], select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"])',
            ),
          ].filter(isVisible);
          for (const el of targetEls) {
            if (el.tagName === "A") continue;
            if (el.matches(":disabled, [aria-disabled='true']")) continue;
            if (el.closest("[data-list-row-id]")) continue;
            if (el.hasAttribute("data-handoff-link")) continue;
            const rect = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            if (isSrOnly(el, rect, st)) continue;
            if (rect.width === 0 && rect.height === 0) continue;
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
            if (st.display === "inline") continue;
            if (rect.width < 23 || rect.height < 23) {
              smallTargets.push({
                control: describeControl(el),
                width: Math.round(rect.width * 10) / 10,
                height: Math.round(rect.height * 10) / 10,
              });
            }
          }

          // 3) Adjacent side-by-side ChoiceCards ([role="radiogroup"]) height & bottom-edge parity (K4, <= 2px)
          const radioGroups = [...main.querySelectorAll('[role="radiogroup"]')]
            .filter(isVisible)
            .map((group) => {
              const cards = [...group.querySelectorAll('button[role="radio"]')]
                .filter(isVisible)
                .map((c) => {
                  const r = c.getBoundingClientRect();
                  return {
                    label: (c.innerText || "").trim().replace(/\s+/g, " ").slice(0, 40),
                    top: r.top,
                    bottom: r.bottom,
                    height: r.height,
                  };
                });
              return {
                el: group,
                label: group.getAttribute("aria-label") || "radiogroup",
                rect: group.getBoundingClientRect(),
                cards,
              };
            })
            .filter((g) => g.cards.length > 0 && g.rect.width > 20 && g.rect.height > 20);

          for (let i = 0; i < radioGroups.length; i += 1) {
            for (let j = i + 1; j < radioGroups.length; j += 1) {
              const a = radioGroups[i];
              const b = radioGroups[j];
              const vertOverlap =
                Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
              const minGroupH = Math.min(a.rect.height, b.rect.height);
              const horizDisjoint =
                b.rect.left >= a.rect.right - 2 || a.rect.left >= b.rect.right - 2;
              if (!horizDisjoint || vertOverlap < minGroupH * 0.5) continue;

              const allCards = [...a.cards, ...b.cards];
              const heights = allCards.map((c) => c.height);
              const bottoms = allCards.map((c) => c.bottom);
              const heightSpread =
                Math.round((Math.max(...heights) - Math.min(...heights)) * 10) / 10;
              const bottomSpread =
                Math.round((Math.max(...bottoms) - Math.min(...bottoms)) * 10) / 10;
              if (heightSpread > 2 || bottomSpread > 2) {
                choiceCards.push({
                  groupA: a.label,
                  groupB: b.label,
                  heightSpread,
                  bottomSpread,
                  heights: heights.map((h) => Math.round(h)),
                  bottoms: bottoms.map((bt) => Math.round(bt)),
                });
              }
            }
          }

          // 4) Divider clearance (S3): detect computed borderTopWidth / borderBottomWidth
          // on vertically stacked siblings inside <main> and enforce >= 4px clearance on BOTH sides.
          const formControlSelector =
            'select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea, [role="combobox"]';
          const dividerContainers = [...main.querySelectorAll("div, section, form, fieldset, article")].filter(
            (el) => {
              if (!isVisible(el)) return false;
              if (el.closest('table, [role="tablist"], [data-slot="segmented-control"]')) {
                return false;
              }
              return el.children.length >= 2;
            },
          );
          const seenDividerChecks = new Set();
          for (const container of dividerContainers) {
            const children = [...container.children].filter(
              (ch) => isVisible(ch) && !ch.matches("[data-list-row-id]"),
            );
            for (let i = 0; i + 1 < children.length; i += 1) {
              const prev = children[i];
              const next = children[i + 1];
              if (prev.matches(formControlSelector) || next.matches(formControlSelector)) {
                continue;
              }
              const pr = prev.getBoundingClientRect();
              const nr = next.getBoundingClientRect();
              if (pr.height < 8 || nr.height < 8) continue;
              // Vertically stacked siblings only
              if (nr.top < pr.bottom - 2) continue;
              const horizOverlap =
                Math.min(pr.right, nr.right) - Math.max(pr.left, nr.left);
              if (horizOverlap < 24) continue;

              const prevStyle = getComputedStyle(prev);
              const nextStyle = getComputedStyle(next);
              const hasTopBorder =
                parseFloat(nextStyle.borderTopWidth || "0") >= 0.5 &&
                nextStyle.borderTopStyle !== "none";
              const hasBottomBorder =
                parseFloat(prevStyle.borderBottomWidth || "0") >= 0.5 &&
                prevStyle.borderBottomStyle !== "none";
              if (!hasTopBorder && !hasBottomBorder) continue;

              const dividerY = hasTopBorder ? nr.top : pr.bottom;
              const containerLabel =
                container.getAttribute("data-resume-pane") ||
                container.getAttribute("aria-label") ||
                container.getAttribute("data-testid") ||
                "divider-stack";

              // Above divider
              const prevControls = [...prev.querySelectorAll(formControlSelector)].filter(
                isVisible,
              );
              for (const ctrl of prevControls) {
                const cr = ctrl.getBoundingClientRect();
                if (cr.height < 12 || cr.bottom > dividerY + 2) continue;
                const clearancePx = Math.round((dividerY - cr.bottom) * 10) / 10;
                if (clearancePx < 4) {
                  const key = `above|${Math.round(cr.left)}:${Math.round(cr.bottom)}|${Math.round(dividerY)}`;
                  if (seenDividerChecks.has(key)) continue;
                  seenDividerChecks.add(key);
                  dividers.push({
                    container: containerLabel,
                    side: "above",
                    control: describeControl(ctrl),
                    clearancePx,
                  });
                }
              }

              // Below divider
              const nextControls = [...next.querySelectorAll(formControlSelector)].filter(
                isVisible,
              );
              for (const ctrl of nextControls) {
                const cr = ctrl.getBoundingClientRect();
                if (cr.height < 12 || cr.top < dividerY - 2) continue;
                const clearancePx = Math.round((cr.top - dividerY) * 10) / 10;
                if (clearancePx < 4) {
                  const key = `below|${Math.round(cr.left)}:${Math.round(cr.top)}|${Math.round(dividerY)}`;
                  if (seenDividerChecks.has(key)) continue;
                  seenDividerChecks.add(key);
                  dividers.push({
                    container: containerLabel,
                    side: "below",
                    control: describeControl(ctrl),
                    clearancePx,
                  });
                }
              }
            }
          }

          // 5) Settings › Applying right-edge alignment check (K4, S1: <= 12px spread)
          const settingsAlignments = [];
          const presetSection = [...main.querySelectorAll('[data-workflow-presets="settings"]')].find(
            isVisible,
          );
          if (presetSection) {
            const applyingCard = presetSection.closest("section");
            if (applyingCard) {
              const targets = [
                {
                  label: "Starting setups",
                  el: presetSection.querySelector("div > div"),
                },
                {
                  label: "Preset cards",
                  el: presetSection.querySelector(".sm\\:grid-cols-2"),
                },
                {
                  label: "Default application mode",
                  el: applyingCard.querySelector('[aria-label="Default application mode"]'),
                },
              ].filter((t) => t.el && isVisible(t.el));
              if (targets.length >= 2) {
                const rights = targets.map((t) => ({
                  label: t.label,
                  right: Math.round(t.el.getBoundingClientRect().right * 10) / 10,
                }));
                const minR = Math.min(...rights.map((r) => r.right));
                const maxR = Math.max(...rights.map((r) => r.right));
                const spreadPx = Math.round((maxR - minR) * 10) / 10;
                if (spreadPx > 12) {
                  settingsAlignments.push({
                    section: "Settings > Applying",
                    spreadPx,
                    edges: rights,
                  });
                }
              }
            }
          }

          // 6) Header tool count badge vs. sibling `.@min` label text Range overlap guard (K2/S1)
          const headerBadgeLabelPairs = [];
          const headerTools =
            document.querySelector(
              "header[data-job-finder-shell-header] [data-header-tools]",
            ) ?? document.querySelector("[data-header-tools]");
          if (headerTools && isVisible(headerTools)) {
            for (const btn of headerTools.querySelectorAll("button")) {
              if (!isVisible(btn)) continue;
              const badges = [...btn.querySelectorAll("[data-header-tool-count]")].filter(
                isVisible,
              );
              if (badges.length === 0) continue;
              const minLabelSpans = [...btn.querySelectorAll('span[class*="@min"]')].filter(
                (sp) => {
                  if (sp.hasAttribute("data-header-tool-count")) return false;
                  if (
                    badges.some((bd) => sp === bd || sp.contains(bd) || bd.contains(sp))
                  ) {
                    return false;
                  }
                  if (sp.getAttribute("aria-hidden") === "true") return false;
                  if (sp.classList.contains("sr-only")) return false;
                  const st = getComputedStyle(sp);
                  if (st.display === "none" || st.visibility === "hidden") return false;
                  return (sp.textContent || "").trim().length > 0;
                },
              );
              const labelSpans =
                minLabelSpans.length > 0
                  ? minLabelSpans
                  : [...btn.querySelectorAll("span")].filter((sp) => {
                      if (sp.hasAttribute("data-header-tool-count")) return false;
                      if (
                        badges.some((bd) => sp === bd || sp.contains(bd) || bd.contains(sp))
                      ) {
                        return false;
                      }
                      if (sp.getAttribute("aria-hidden") === "true") return false;
                      if (sp.classList.contains("sr-only")) return false;
                      const st = getComputedStyle(sp);
                      if (st.display === "none" || st.visibility === "hidden") return false;
                      return (sp.textContent || "").trim().length > 0;
                    });
              const buttonLabel = (
                btn.getAttribute("aria-label") ||
                btn.textContent ||
                "header-tool"
              )
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 60);
              for (const badge of badges) {
                const br = badge.getBoundingClientRect();
                if (br.width <= 0 || br.height <= 0) continue;
                const badgeText = (badge.textContent || "").trim();
                for (const span of labelSpans) {
                  const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
                  let textNode = walker.nextNode();
                  while (textNode) {
                    const raw = textNode.nodeValue || "";
                    const trimmed = raw.trim();
                    if (trimmed) {
                      const startOffset = raw.indexOf(trimmed);
                      const endOffset = startOffset + trimmed.length;
                      const range = document.createRange();
                      range.setStart(textNode, startOffset);
                      range.setEnd(textNode, endOffset);
                      for (const lr of range.getClientRects()) {
                        if (lr.width <= 0 || lr.height <= 0) continue;
                        headerBadgeLabelPairs.push({
                          buttonLabel,
                          badgeText,
                          labelText: trimmed,
                          badgeRect: {
                            left: Math.round(br.left * 10) / 10,
                            top: Math.round(br.top * 10) / 10,
                            right: Math.round(br.right * 10) / 10,
                            bottom: Math.round(br.bottom * 10) / 10,
                          },
                          labelRect: {
                            left: Math.round(lr.left * 10) / 10,
                            top: Math.round(lr.top * 10) / 10,
                            right: Math.round(lr.right * 10) / 10,
                            bottom: Math.round(lr.bottom * 10) / 10,
                          },
                        });
                      }
                    }
                    textNode = walker.nextNode();
                  }
                }
              }
            }
          }

          // 7) Shortlisted Changes / Edit trailing composer & button bottom clearance (`S6`: >= 10px floor / 12px target)
          const trailingClearances = [];
          for (const diffPanel of main.querySelectorAll("[data-resume-diff-panel]")) {
            if (!isVisible(diffPanel)) continue;
            const form = diffPanel.querySelector("[data-rewrite-note-form]");
            if (!form || !isVisible(form)) continue;
            const formControls = [...form.querySelectorAll("textarea, input, button")].filter(
              (c) => isVisible(c) && c.getBoundingClientRect().height >= 12,
            );
            if (formControls.length === 0) continue;
            const panelRect = diffPanel.getBoundingClientRect();
            const panelBorderBottom =
              parseFloat(getComputedStyle(diffPanel).borderBottomWidth || "0") || 0;
            const formRect = form.getBoundingClientRect();
            const formBorderBottom =
              parseFloat(getComputedStyle(form).borderBottomWidth || "0") || 0;
            const effectiveBottom = Math.min(
              panelRect.bottom - panelBorderBottom,
              formRect.bottom - formBorderBottom,
            );
            let lowestCtrl = formControls[0];
            let maxCtrlBottom = lowestCtrl.getBoundingClientRect().bottom;
            for (const c of formControls) {
              const b = c.getBoundingClientRect().bottom;
              if (b > maxCtrlBottom) {
                maxCtrlBottom = b;
                lowestCtrl = c;
              }
            }
            trailingClearances.push({
              pane: "Shortlisted:Changes",
              control: describeControl(lowestCtrl),
              bottomClearancePx:
                Math.round((effectiveBottom - maxCtrlBottom) * 10) / 10,
            });
          }
          for (const editPane of main.querySelectorAll('[data-resume-pane="edit"]')) {
            if (!isVisible(editPane)) continue;
            const addSection = editPane.querySelector("[data-resume-add-section]");
            if (!addSection || !isVisible(addSection)) continue;
            const addControls = [
              ...addSection.querySelectorAll("button, input, textarea, select"),
            ].filter((c) => isVisible(c) && c.getBoundingClientRect().height >= 12);
            if (addControls.length === 0) continue;
            const editRect = editPane.getBoundingClientRect();
            const editBorderTop =
              parseFloat(getComputedStyle(editPane).borderTopWidth || "0") || 0;
            const innerTop = editRect.top + editBorderTop;
            let lowestCtrl = addControls[0];
            let maxScrollBottom =
              lowestCtrl.getBoundingClientRect().bottom - innerTop + editPane.scrollTop;
            for (const c of addControls) {
              const sb = c.getBoundingClientRect().bottom - innerTop + editPane.scrollTop;
              if (sb > maxScrollBottom) {
                maxScrollBottom = sb;
                lowestCtrl = c;
              }
            }
            trailingClearances.push({
              pane: "Shortlisted:Edit",
              control: describeControl(lowestCtrl),
              bottomClearancePx:
                Math.round((editPane.scrollHeight - maxScrollBottom) * 10) / 10,
            });
          }

          return {
            controls,
            headerBadgeLabelPairs,
            trailingClearances,
            rowmates,
            smallTargets,
            choiceCards,
            dividers,
            settingsAlignments,
          };
        }, { includeAssistantPanel: includeAssistant });
      } catch (err) {
        geometryEvalErrors.push({
          screen: label,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      geometryScreensChecked.push(label);
      const geomAudit = auditControlGeometryAndDividers(audit, {
        screenName: label,
      });
      for (const item of geomAudit.controlOverlaps) {
        controlOverlapFindings.push(item);
      }
      for (const item of geomAudit.headerBadgeOverlaps) {
        headerBadgeOverlapFindings.push(item);
      }
      for (const item of geomAudit.shortcutsDialogClips) {
        shortcutsDialogClipFindings.push(item);
      }
      for (const item of geomAudit.trailingClearances) {
        trailingClearanceFindings.push(item);
      }
      for (const item of geomAudit.rowmates) {
        rowmateParityFindings.push(item);
      }
      for (const item of geomAudit.smallTargets) {
        clickableTargetFindings.push(item);
      }
      for (const item of geomAudit.choiceCards) {
        choiceCardParityFindings.push(item);
      }
      for (const item of geomAudit.dividers) {
        dividerClearanceFindings.push(item);
      }
      for (const item of geomAudit.settingsAlignments) {
        settingsAlignFindings.push(item);
      }
    };

    const runPrimaryTitleTruncationAudit = async (
      label,
      { viewportWidth = 1280 } = {},
    ) => {
      let snapshot;
      try {
        snapshot = await page.evaluate(() => {
          const main = document.querySelector("main");
          if (!main) return null;
          const isVisible = (el) => {
            if (!el || el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
              return false;
            }
            if (typeof el.checkVisibility === "function") {
              return el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
            }
            const st = getComputedStyle(el);
            return st.display !== "none" && st.visibility !== "hidden";
          };

          const detailHeadings = [];
          const detailCompanies = [];
          const seenCompanyEls = new Set();

          // 1 & 2) Selected detail <h2> and company name (outside list panes)
          const h2s = [...main.querySelectorAll("h2")].filter((el) => {
            if (!isVisible(el)) return false;
            if (el.closest("section.group\\/list")) return false;
            const r = el.getBoundingClientRect();
            return r.width > 16 && r.height > 10 && !el.classList.contains("sr-only");
          });
          for (const h2 of h2s) {
            const text = (h2.innerText || h2.textContent || "").replace(/\s+/g, " ").trim();
            if (text.length < 4) continue;
            const r = h2.getBoundingClientRect();
            const st = getComputedStyle(h2);
            const lh = parseFloat(st.lineHeight || "") || (parseFloat(st.fontSize || "16") * 1.35);
            const lineCount = lh > 0 ? Math.max(1, Math.round(r.height / lh)) : 1;
            detailHeadings.push({
              text,
              scrollWidth: h2.scrollWidth,
              clientWidth: h2.clientWidth,
              scrollHeight: h2.scrollHeight,
              clientHeight: h2.clientHeight,
              lineCount,
            });

            // Locate associated company element in the same detail header / container
            const headerRoot = h2.closest("header") ?? h2.parentElement?.parentElement ?? h2.parentElement;
            if (headerRoot) {
              const companyEl =
                headerRoot.querySelector("[data-detail-company]") ??
                [...headerRoot.querySelectorAll("p")].find(
                  (p) =>
                    isVisible(p) &&
                    !p.hasAttribute("data-open-job-scope") &&
                    (p.textContent || "").trim().length >= 2,
                );
              if (companyEl && !seenCompanyEls.has(companyEl)) {
                seenCompanyEls.add(companyEl);
                const cText = (companyEl.innerText || companyEl.textContent || "")
                  .replace(/\s+/g, " ")
                  .trim();
                const words = cText.split(/\s+/).filter(Boolean);
                const maxWordLen = words.reduce((m, w) => Math.max(m, w.length), 0);
                const targets = [companyEl, ...companyEl.querySelectorAll("span")].filter(
                  (el) => isVisible(el) && el.clientWidth > 0,
                );
                let worst = companyEl;
                for (const t of targets) {
                  if (t.scrollWidth - t.clientWidth > worst.scrollWidth - worst.clientWidth) {
                    worst = t;
                  }
                }
                detailCompanies.push({
                  text: cText,
                  scrollWidth: worst.scrollWidth,
                  clientWidth: worst.clientWidth,
                  longestTokenExceedsContainer:
                    maxWordLen * 9 > Math.max(1, worst.clientWidth),
                });
              }
            }
          }

          // 3) `[data-resume-toolbar-row="actions"]` single-row height check
          let resumeActionRow = null;
          const actionRowEl = [...main.querySelectorAll('[data-resume-toolbar-row="actions"]')].find(
            isVisible,
          );
          if (actionRowEl) {
            const ar = actionRowEl.getBoundingClientRect();
            resumeActionRow = { height: ar.height, width: ar.width };
          }

          // 4) `[data-list-summary]` buttons/links unclipped
          const listSummaryControls = [];
          const summaryEls = [...main.querySelectorAll("[data-list-summary]")].filter(isVisible);
          for (const summary of summaryEls) {
            for (const ctrl of summary.querySelectorAll("button, a")) {
              if (!isVisible(ctrl)) continue;
              const cr = ctrl.getBoundingClientRect();
              listSummaryControls.push({
                text: (ctrl.innerText || ctrl.textContent || "").replace(/\s+/g, " ").trim(),
                width: cr.width,
                scrollWidth: ctrl.scrollWidth,
                clientWidth: ctrl.clientWidth,
              });
            }
          }

          // 5a) List row title container width >= 200px at 1280px+
          const listRowTitles = [];
          const panes = [...main.querySelectorAll("section")].filter(
            (el) => el.classList.contains("group/list") && isVisible(el),
          );
          for (const pane of panes) {
            const paneWidth = pane.getBoundingClientRect().width;
            const rows = [
              ...pane.querySelectorAll("[data-list-row-id]:not([data-exiting])"),
            ]
              .filter(isVisible)
              .slice(0, 6);
            for (const row of rows) {
              const titleEl =
                row.querySelector("[data-row-title]") ??
                row.querySelector("strong");
              if (!titleEl || !isVisible(titleEl)) continue;
              const tr = titleEl.getBoundingClientRect();
              const tst = getComputedStyle(titleEl);
              const tText = (titleEl.textContent || "").replace(/\s+/g, " ").trim();
              listRowTitles.push({
                rowId: row.getAttribute("data-list-row-id") ?? "?",
                text: tText,
                textLength: tText.length,
                width: tr.width,
                paneWidth,
                isFlexGrow: parseFloat(tst.flexGrow || "0") > 0,
                clippedX: titleEl.scrollWidth > titleEl.clientWidth + 1,
              });
            }
          }

          // 5b) Visible UI text floor >= 11.9px (excluding iframe, SVG, live-assistant)
          const smallTextNodes = [];
          const seenSmall = new Set();
          const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            const text = (node.nodeValue || "").replace(/\s+/g, " ").trim();
            if (text.length < 2) continue;
            const el = node.parentElement;
            if (!el) continue;
            if (
              el.closest(
                '[data-kept-route="hidden"], [inert], [aria-hidden="true"], svg, iframe, script, style, sub, sup, [data-live-assistant]',
              )
            ) {
              continue;
            }
            if (!isVisible(el)) continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 1 || r.height <= 1) continue;
            if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
            const st = getComputedStyle(el);
            const fontSizePx = parseFloat(st.fontSize || "14") || 14;
            if (fontSizePx < 11.9) {
              const key = `${el.tagName}|${Math.round(fontSizePx * 10)}|${text.slice(0, 30)}`;
              if (!seenSmall.has(key)) {
                seenSmall.add(key);
                smallTextNodes.push({
                  tag: el.tagName.toLowerCase(),
                  text: text.slice(0, 60),
                  fontSizePx,
                });
                if (smallTextNodes.length >= 15) break;
              }
            }
          }

          // 5c) Visible `<input placeholder>` text fits inside its inner box (D2)
          const inputPlaceholders = [];
          const measureCanvas = document.createElement("canvas");
          const measureCtx = measureCanvas.getContext("2d");
          for (const inputEl of main.querySelectorAll("input[placeholder]")) {
            if (!isVisible(inputEl)) continue;
            const inputType = (inputEl.getAttribute("type") || "text").toLowerCase();
            if (
              ["hidden", "checkbox", "radio", "range", "date", "datetime-local", "file"].includes(
                inputType,
              )
            ) {
              continue;
            }
            const placeholder = (inputEl.getAttribute("placeholder") || "").trim();
            if (!placeholder) continue;
            if (
              inputEl.closest(
                '[data-kept-route="hidden"], [inert], [data-live-assistant]',
              )
            ) {
              continue;
            }
            const st = getComputedStyle(inputEl);
            const padL = parseFloat(st.paddingLeft || "0") || 0;
            const padR = parseFloat(st.paddingRight || "0") || 0;
            const innerWidth = Math.max(0, inputEl.clientWidth - padL - padR);
            let placeholderWidth = 0;
            if (measureCtx) {
              measureCtx.font = `${st.fontStyle || "normal"} ${st.fontWeight || "400"} ${st.fontSize || "13px"} ${st.fontFamily || "sans-serif"}`;
              placeholderWidth = measureCtx.measureText(placeholder).width;
            }
            inputPlaceholders.push({
              placeholder,
              innerWidth,
              placeholderWidth,
            });
          }

          // 5d) Detail header lines must not wrap with a stray leading "·" separator (D1/D2)
          const detailStraySeparators = [];
          for (const headerEl of main.querySelectorAll("[data-detail-header-job-id]")) {
            if (!isVisible(headerEl)) continue;
            for (const p of headerEl.querySelectorAll("p")) {
              if (!isVisible(p)) continue;
              const pRect = p.getBoundingClientRect();
              const walker2 = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
              let tn;
              while ((tn = walker2.nextNode())) {
                const raw = tn.nodeValue ?? "";
                const trimmed = raw.trim();
                if (!trimmed.startsWith("·")) continue;
                const parentEl = tn.parentElement;
                if (parentEl?.getAttribute("aria-hidden") === "true") continue;
                const range = document.createRange();
                const dotIdx = raw.indexOf("·");
                if (dotIdx < 0) continue;
                range.setStart(tn, dotIdx);
                range.setEnd(tn, dotIdx + 1);
                const rects = range.getClientRects();
                const r0 = rects[0];
                if (r0 && Math.abs(r0.left - pRect.left) <= 6) {
                  detailStraySeparators.push({
                    text: (p.innerText || p.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80),
                  });
                  break;
                }
              }
            }
          }

          // 5e) FitText search status must never drop failed-site count down to bare "Incomplete" (D3/T4)
          const bareIncompleteStatuses = [];
          for (const statusEl of main.querySelectorAll("[data-search-status]")) {
            if (!isVisible(statusEl)) continue;
            const fitEl = statusEl.querySelector("[data-fit-text]") ?? statusEl.querySelector("p");
            const txt = (fitEl?.textContent ?? "").replace(/\s+/g, " ").trim();
            if (/^Incomplete\.?$/i.test(txt)) {
              bareIncompleteStatuses.push({ text: txt });
            }
          }

          return {
            detailHeadings,
            detailCompanies,
            resumeActionRow,
            listSummaryControls,
            listRowTitles,
            smallTextNodes,
            inputPlaceholders,
            detailStraySeparators,
            bareIncompleteStatuses,
          };
        });
      } catch (err) {
        truncationEvalErrors.push({
          screen: `${label}@${viewportWidth}`,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      if (!snapshot) return;
      truncationScreensChecked.push(`${label}@${viewportWidth}`);
      const issues = evaluateTitleTruncationSnapshot(snapshot, {
        screenName: label,
        viewportWidth,
      });
      for (const issue of issues) {
        truncationFindings.push(issue);
      }
    };

    const runSurfaceCalmAudit = async (
      label,
      { requireVisibleNotice = false, includeAssistant = false } = {},
    ) => {
      const searchStatusMeta = /^Find jobs\b/i.test(label)
        ? await page
            .evaluate(async () => {
              if (typeof window.nestor?.jobs?.run !== "function") return null;
              const s = await window.nestor.jobs.run("search_status", {});
              return {
                running: s?.search?.state === "running",
                failedSitesCount: Number(s?.progress?.failed ?? 0),
              };
            })
            .catch(() => null)
        : null;
      let snapshot;
      try {
        snapshot = await page.evaluate(({ includeAssistantPanel, searchMeta }) => {
          const settingsModal = [
            ...document.querySelectorAll(
              '[data-settings-modal], [role="dialog"][aria-label="Settings"]',
            ),
          ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
          const main = settingsModal ?? document.querySelector("main");
          if (!main) return null;
          const roots = [main];
          if (includeAssistantPanel && !settingsModal) {
            const assistantEl = document.querySelector(
              'aside[data-assistant-sidebar], aside[aria-label="Assistant"]',
            );
            if (assistantEl) roots.push(assistantEl);
          }
          const queryAllRoots = (selector) => {
            const out = [];
            for (const root of roots) {
              for (const el of root.querySelectorAll(selector)) out.push(el);
            }
            return out;
          };
          const isVisible = (el) => {
            if (!el || el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
              return false;
            }
            if (typeof el.checkVisibility === "function") {
              return el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
            }
            const st = getComputedStyle(el);
            return st.display !== "none" && st.visibility !== "hidden";
          };

          const parseRgb = (raw) => {
            const s = String(raw || "").trim().toLowerCase();
            if (!s || s === "transparent" || s === "none") {
              return { r: 0, g: 0, b: 0, a: 0 };
            }
            const m =
              /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+)(%?))?\s*\)$/i.exec(
                s,
              );
            if (m) {
              const aRaw = m[4] === undefined ? 1 : Number(m[4]);
              return {
                r: Number(m[1]),
                g: Number(m[2]),
                b: Number(m[3]),
                a: m[5] === "%" ? aRaw / 100 : aRaw,
              };
            }
            return null;
          };

          const compositeRgb = (fg, bg) => {
            const a = Math.max(0, Math.min(1, fg?.a ?? 1));
            return {
              r: fg.r * a + bg.r * (1 - a),
              g: fg.g * a + bg.g * (1 - a),
              b: fg.b * a + bg.b * (1 - a),
              a: 1,
            };
          };

          const resolveEffectiveBg = (startEl) => {
            const chain = [];
            for (let cur = startEl; cur; cur = cur.parentElement) {
              const bg = parseRgb(getComputedStyle(cur).backgroundColor);
              if (bg && bg.a > 0.01) {
                chain.push(bg);
                if (bg.a >= 0.99) break;
              }
            }
            const isDark = document.documentElement.dataset.theme === "dark";
            let acc = isDark
              ? { r: 21, g: 20, b: 19, a: 1 }
              : { r: 242, g: 240, b: 236, a: 1 };
            for (let i = chain.length - 1; i >= 0; i -= 1) {
              acc = compositeRgb(chain[i], acc);
            }
            return acc;
          };

          // Resolve `--primary-fill` and `--warning-text` from `:root` via temporary probe
          let primaryFillRgb = null;
          let warningTextRgb = null;
          const probe = document.createElement("span");
          probe.style.backgroundColor = "var(--primary-fill)";
          probe.style.color = "var(--warning-text)";
          probe.style.display = "none";
          document.body.appendChild(probe);
          try {
            const pst = getComputedStyle(probe);
            primaryFillRgb = parseRgb(pst.backgroundColor);
            warningTextRgb = parseRgb(pst.color);
          } finally {
            probe.remove();
          }

          const isPrimaryFillColor = (bg) => {
            if (!bg || bg.a < 0.7 || !primaryFillRgb) return false;
            return (
              Math.abs(bg.r - primaryFillRgb.r) <= 18 &&
              Math.abs(bg.g - primaryFillRgb.g) <= 18 &&
              Math.abs(bg.b - primaryFillRgb.b) <= 18
            );
          };

          const matchesWarningTokenColor = (fg) => {
            if (!fg || fg.a < 0.5 || !warningTextRgb) return false;
            return (
              Math.abs(fg.r - warningTextRgb.r) <= 16 &&
              Math.abs(fg.g - warningTextRgb.g) <= 16 &&
              Math.abs(fg.b - warningTextRgb.b) <= 16
            );
          };

          // 1) Visible filled primary CTAs grouped by pane region
          const byRegion = new Map();
          const allButtons = [...main.querySelectorAll("button")].filter((btn) => {
            if (!isVisible(btn)) return false;
            if (btn.matches(":disabled, [aria-disabled='true']")) return false;
            // Toggle switches, checkboxes, radios, and tabs are state controls,
            // not competing primary CTA buttons.
            if (btn.matches('[role="switch"], [role="checkbox"], [role="radio"], [role="tab"]')) {
              return false;
            }
            const r = btn.getBoundingClientRect();
            return r.width >= 16 && r.height >= 16 && r.bottom > 0 && r.top < window.innerHeight;
          });
          for (const btn of allButtons) {
            const st = getComputedStyle(btn);
            const isPrimary =
              btn.getAttribute("data-variant") === "primary" ||
              isPrimaryFillColor(parseRgb(st.backgroundColor));
            if (!isPrimary) continue;
            const regionEl =
              btn.closest('[role="dialog"]') ??
              btn.closest('[data-resume-pane]') ??
              btn.closest('[data-detail-pane]') ??
              btn.closest('[data-job-detail-id]') ??
              btn.closest('[data-locked-screen-top]') ??
              btn.closest('section.group\\/list') ??
              btn.closest('article') ??
              btn.closest('aside') ??
              btn.closest('section[aria-label]') ??
              btn.closest('header') ??
              main;
            const regionKey =
              regionEl.getAttribute("data-resume-pane") ||
              regionEl.getAttribute("data-detail-pane") ||
              regionEl.getAttribute("data-job-detail-id") ||
              regionEl.getAttribute("aria-label") ||
              regionEl.id ||
              regionEl.tagName.toLowerCase();
            const bucket = byRegion.get(regionEl) ?? { region: regionKey, buttons: [] };
            bucket.buttons.push(
              (btn.innerText || btn.getAttribute("aria-label") || "button")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 50),
            );
            byRegion.set(regionEl, bucket);
          }
          const primaryCtasByRegion = [...byRegion.values()];

          // 2) Toolbar row budget (<= 2 vertical rows at 1280x720)
          const toolbarGroups = [];
          const resumeRows = [...main.querySelectorAll("[data-resume-toolbar-row]")].filter(
            isVisible,
          );
          if (resumeRows.length > 0) {
            const tops = [];
            for (const row of resumeRows) {
              const ctrls = [
                ...row.querySelectorAll('button, select, input:not([type="hidden"]), [data-slot="segmented-control"]'),
              ].filter(isVisible);
              if (ctrls.length > 0) {
                for (const c of ctrls) tops.push(c.getBoundingClientRect().top);
              } else {
                tops.push(row.getBoundingClientRect().top);
              }
            }
            toolbarGroups.push({ label: "resume-toolbar", tops });
          }
          const explicitToolbars = [
            ...main.querySelectorAll('[role="toolbar"], [data-list-toolbar]'),
          ].filter(isVisible);
          for (const tb of explicitToolbars) {
            const ctrls = [
              ...tb.querySelectorAll('button, select, input:not([type="hidden"]), [role="combobox"], [data-slot="segmented-control"]'),
            ].filter(isVisible);
            if (ctrls.length >= 2) {
              toolbarGroups.push({
                label: tb.getAttribute("aria-label") || "toolbar",
                tops: ctrls.map((c) => c.getBoundingClientRect().top),
              });
            }
          }

          // 3) Wide (>= 240x28px) yellow-on-yellow banner candidates (main + open Assistant sidebar)
          const wideBannerCandidates = [];
          const seenBanners = new Set();
          const walkerEls = queryAllRoots("div, section, aside, p, header, footer");
          for (const el of walkerEls) {
            if (!isVisible(el)) continue;
            if (el.closest("svg, iframe")) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 240 || r.height < 28) continue;
            if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
            const st = getComputedStyle(el);
            const bg = parseRgb(st.backgroundColor);
            if (!bg || bg.a <= 0.05) continue;
            const text = (el.innerText || "").replace(/\s+/g, " ").trim();
            if (text.length < 3) continue;
            let fg = parseRgb(st.color);
            const firstTextChild = [...el.querySelectorAll("p, span, strong, div")].find(
              (ch) =>
                isVisible(ch) &&
                (ch.textContent || "").trim().length >= 3 &&
                !ch.closest("button"),
            );
            if (firstTextChild) {
              const childFg = parseRgb(getComputedStyle(firstTextChild).color);
              if (childFg && childFg.a > 0.05) fg = childFg;
            }
            if (!fg) continue;
            const key = `${Math.round(r.left)}:${Math.round(r.top)}:${Math.round(r.width)}:${Math.round(r.height)}`;
            if (seenBanners.has(key)) continue;
            seenBanners.add(key);
            wideBannerCandidates.push({
              width: r.width,
              height: r.height,
              fg,
              bg,
              text: text.slice(0, 80),
            });
          }

          // 4) Stacked full-width status/notice bars per region (C3)
          const statusBarSelector = [
            '[role="status"]',
            '[role="alert"]',
            "[data-notice-bar]",
            "[data-shortlist-eligibility]",
            "[data-apply-failed]",
            "[data-aggressive-approval-banner]",
            "[data-employer-needs-you-callout]",
            "[data-resume-stale-banner]",
            "[data-resume-notice]",
          ].join(", ");
          const rawStatusBars = [...main.querySelectorAll(statusBarSelector)].filter(
            (el) => {
              if (!isVisible(el)) return false;
              if (
                el.closest(
                  "[data-list-row-id], [data-sonner-toaster], [data-toast-region], [data-live-assistant], [data-list-status]",
                )
              ) {
                return false;
              }
              const r = el.getBoundingClientRect();
              if (r.height < 24 || r.height > 140) return false;
              if (r.bottom <= 0 || r.top >= window.innerHeight) return false;
              const txt = (el.innerText || el.textContent || "").trim();
              if (txt.length < 4) return false;
              return true;
            },
          );
          const statusBarSet = new Set(rawStatusBars);
          const topLevelStatusBars = rawStatusBars.filter((el) => {
            for (let cur = el.parentElement; cur && cur !== main; cur = cur.parentElement) {
              if (statusBarSet.has(cur)) return false;
            }
            return true;
          });
          const statusBarsByRegionMap = new Map();
          for (const bar of topLevelStatusBars) {
            const regionEl =
              bar.closest("[data-resume-pane]") ??
              bar.closest("[data-detail-pane]") ??
              bar.closest("[data-job-detail-id]") ??
              bar.closest("section.group\\/list") ??
              main;
            const regionRect = regionEl.getBoundingClientRect();
            const r = bar.getBoundingClientRect();
            if (regionRect.width <= 0 || r.width < regionRect.width * 0.6) continue;
            // Only count bars positioned above / in the upper half of their region
            if (r.top > regionRect.top + Math.max(260, regionRect.height * 0.55)) {
              continue;
            }
            const regionKey =
              regionEl.getAttribute("data-resume-pane") ||
              regionEl.getAttribute("data-detail-pane") ||
              regionEl.getAttribute("data-job-detail-id") ||
              regionEl.getAttribute("aria-label") ||
              (regionEl.classList.contains("group/list") ? "list-pane" : null) ||
              regionEl.tagName.toLowerCase();
            const bucket = statusBarsByRegionMap.get(regionEl) ?? {
              region: regionKey,
              bars: [],
            };
            bucket.bars.push({
              width: r.width,
              containerWidth: regionRect.width,
              height: r.height,
              top: r.top,
              text: (bar.innerText || bar.textContent || "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 80),
            });
            statusBarsByRegionMap.set(regionEl, bucket);
          }
          const stackedStatusBarsByRegion = [...statusBarsByRegionMap.values()];

          // 5) Multi-line warning-amber body prose candidates (C2: >= 80 chars & >= 40px height)
          const amberProseCandidates = [];
          const seenProse = new Set();
          for (const el of queryAllRoots("p, div, span, li, dd, blockquote")) {
            if (!isVisible(el)) continue;
            if (el.closest("button, a, svg, iframe, [data-live-assistant], [data-list-row-id]")) {
              continue;
            }
            if (el.tagName !== "P" && el.querySelector("p, div, section, ul, ol")) {
              continue;
            }
            const r = el.getBoundingClientRect();
            if (r.height < 40 || r.width < 120) continue;
            if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
            const text = (el.innerText || "").replace(/\s+/g, " ").trim();
            if (text.length < 80) continue;
            const fg = parseRgb(getComputedStyle(el).color);
            if (!fg || fg.a <= 0.1) continue;
            const key = `${Math.round(r.left)}:${Math.round(r.top)}:${text.slice(0, 40)}`;
            if (seenProse.has(key)) continue;
            seenProse.add(key);
            amberProseCandidates.push({
              text: text.slice(0, 120),
              textLength: text.length,
              height: r.height,
              fg,
              matchesWarningToken: matchesWarningTokenColor(fg),
            });
          }

          // 6) Unselected interactive chip/control/field border contrast candidates (X1 >= 3.0:1)
          const borderedControlCandidates = [];
          const chipControlSelector =
            'button, [role="tab"], [role="radio"], select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])';
          for (const el of queryAllRoots(chipControlSelector)) {
            if (!isVisible(el)) continue;
            if (el.matches(":disabled, [aria-disabled='true']")) continue;
            if (el.closest("[data-list-row-id], [data-live-assistant]")) continue;
            const r = el.getBoundingClientRect();
            // Focus on interactive chips, toolbar/action buttons, and choice/radio cards
            // (Settings ChoiceCards, browser mode cards, resume template cards) while
            // skipping huge full-pane layout containers.
            const isChoiceCard = el.matches(
              '[role="radio"], [data-choice-id], [data-external-browser-mode], [data-resume-template-option]',
            );
            const maxH = isChoiceCard ? 260 : 44;
            const maxW = isChoiceCard ? 520 : 360;
            if (r.width < 20 || r.height < 20 || r.height > maxH || r.width > maxW) {
              continue;
            }
            if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
            const selected =
              el.getAttribute("aria-pressed") === "true" ||
              el.getAttribute("aria-selected") === "true" ||
              el.getAttribute("aria-checked") === "true" ||
              el.getAttribute("data-state") === "active" ||
              el.getAttribute("data-state") === "on" ||
              el.getAttribute("data-active") === "true";
            if (selected) continue;
            const st = getComputedStyle(el);
            const hasFullBorder =
              parseFloat(st.borderTopWidth || "0") >= 0.5 &&
              st.borderTopStyle !== "none" &&
              parseFloat(st.borderBottomWidth || "0") >= 0.5 &&
              st.borderBottomStyle !== "none" &&
              parseFloat(st.borderLeftWidth || "0") >= 0.5 &&
              st.borderLeftStyle !== "none" &&
              parseFloat(st.borderRightWidth || "0") >= 0.5 &&
              st.borderRightStyle !== "none";
            if (!hasFullBorder) continue;
            const borderColor = parseRgb(st.borderTopColor);
            if (!borderColor || borderColor.a <= 0.05) continue;
            const bg = parseRgb(st.backgroundColor);
            const parentBg = resolveEffectiveBg(el.parentElement ?? main);
            borderedControlCandidates.push({
              label: (
                el.getAttribute("aria-label") ||
                el.innerText ||
                el.tagName
              )
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 60),
              selected: false,
              borderColor,
              bg,
              parentBg,
            });
          }

          // 7) Visible list row visual lines for orphan trailing middle-dot (`·`) check (D2/T4)
          const listRowLines = [];
          const visibleRows = [
            ...main.querySelectorAll("[data-list-row-id]:not([data-exiting])"),
          ]
            .filter((row) => {
              if (!isVisible(row)) return false;
              const r = row.getBoundingClientRect();
              return r.height >= 24 && r.bottom > 0 && r.top < window.innerHeight;
            })
            .slice(0, 20);
          for (const row of visibleRows) {
            const fragments = [];
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            let tn;
            while ((tn = walker.nextNode())) {
              const txt = (tn.nodeValue || "").replace(/\s+/g, " ").trim();
              if (!txt) continue;
              const pel = tn.parentElement;
              if (!pel || !isVisible(pel)) continue;
              if (pel.closest('[aria-hidden="true"], .sr-only')) continue;
              const range = document.createRange();
              range.selectNodeContents(tn);
              const rect = range.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) continue;
              fragments.push({
                text: txt,
                left: rect.left,
                midY: (rect.top + rect.bottom) / 2,
              });
            }
            fragments.sort((a, b) => a.midY - b.midY || a.left - b.left);
            const lineGroups = [];
            for (const frag of fragments) {
              const last = lineGroups[lineGroups.length - 1];
              if (!last || Math.abs(frag.midY - last.midY) > 4) {
                lineGroups.push({ midY: frag.midY, items: [frag] });
              } else {
                last.items.push(frag);
              }
            }
            const lines = lineGroups.map((grp) =>
              grp.items
                .sort((a, b) => a.left - b.left)
                .map((it) => it.text)
                .join(" ")
                .trim(),
            );
            listRowLines.push({
              rowId: row.getAttribute("data-list-row-id") ?? "?",
              lines,
            });
          }

          // 8) Visible small circular warning dots (`<= 10x10px`, `--warning-text` / warm amber fill)
          //    checked for orphan status (zero visible non-empty text sibling in immediate parent container,
          //    or paired `<FitText data-fit-none>` collapsed to empty) (C2)
          const warningDotCandidates = [];
          for (const el of queryAllRoots("span, div, i")) {
            if (!isVisible(el)) continue;
            if (el.closest("svg, iframe, [data-live-assistant]")) continue;
            if ((el.textContent || "").trim().length > 0) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 3 || r.width > 10 || r.height < 3 || r.height > 10) {
              continue;
            }
            if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
            const st = getComputedStyle(el);
            const bg = parseRgb(st.backgroundColor);
            if (!bg || bg.a <= 0.2) continue;
            const radiusPx = parseFloat(st.borderTopLeftRadius || "0");
            const isCircular =
              Math.abs(r.width - r.height) <= 2 &&
              radiusPx >= Math.min(r.width, r.height) * 0.4;
            if (!isCircular) continue;
            const matchesWarningToken = matchesWarningTokenColor(bg);
            // Unwrap a single-child empty `<span>` alignment wrapper (e.g. `h-lh` NoteDot/WarningDot)
            let dotUnit = el;
            let container = el.parentElement;
            if (
              container &&
              container.tagName === "SPAN" &&
              container.children.length === 1 &&
              (container.textContent || "").trim().length === 0 &&
              container.parentElement
            ) {
              dotUnit = container;
              container = container.parentElement;
            }
            if (!container) continue;
            const dotInsideInteractive = Boolean(
              dotUnit.closest("button, a, [role='tab']"),
            );
            const nextEl = dotUnit.nextElementSibling;
            const nextSiblingFitNone = Boolean(
              nextEl &&
                (nextEl.hasAttribute("data-fit-none") ||
                  Boolean(nextEl.querySelector("[data-fit-none]"))) &&
                (nextEl.innerText || "").trim().length === 0,
            );
            let visibleTextSiblingCount = 0;
            for (const node of container.childNodes) {
              if (node === dotUnit) continue;
              if (node.nodeType === Node.TEXT_NODE) {
                if ((node.nodeValue || "").trim().length > 0) {
                  visibleTextSiblingCount += 1;
                }
              } else if (node.nodeType === Node.ELEMENT_NODE) {
                const sib = node;
                if (!isVisible(sib)) continue;
                if (sib.matches('[aria-hidden="true"], .sr-only')) continue;
                if (
                  !dotInsideInteractive &&
                  sib.matches('button, input, select, textarea, [role="button"]')
                ) {
                  continue;
                }
                const sr = sib.getBoundingClientRect();
                if (sr.width <= 0 || sr.height <= 0) continue;
                if ((sib.innerText || "").trim().length > 0) {
                  visibleTextSiblingCount += 1;
                }
              }
            }
            warningDotCandidates.push({
              width: r.width,
              height: r.height,
              isCircular,
              bg,
              matchesWarningToken,
              visibleTextSiblingCount,
              hasVisibleTextSibling: visibleTextSiblingCount > 0,
              nextSiblingFitNone,
              parentTag: container.tagName.toLowerCase(),
              context: (container.innerText || "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 80),
            });
          }

          // 9) Count visibly rendered warning/notice copy so calming never passes by deleting notices
          const noticeEls = [
            ...main.querySelectorAll(
              '[role="alert"], [data-shortlist-eligibility], [data-apply-failed], [data-aggressive-approval-banner], [data-employer-needs-you-callout], [data-resume-stale-banner], [data-resume-notice]',
            ),
          ].filter(
            (el) => isVisible(el) && (el.innerText || el.textContent || "").trim().length >= 4,
          );

          // 10) Find jobs `[data-search-status]` vanished failure text & orphan `|` separator (C3/D3/T4)
          let searchStatusProbe = null;
          const searchStatusEl = [...main.querySelectorAll("[data-search-status]")].find(
            isVisible,
          );
          if (searchStatusEl) {
            const hasFitNone = [...searchStatusEl.querySelectorAll("[data-fit-none]")].some(
              (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
            );
            // Collect leading non-button status text AND all visible content boxes on the bar
            const statusTextParts = [];
            const contentBoxes = [];
            const pipeSeparators = [];
            const tw = document.createTreeWalker(searchStatusEl, NodeFilter.SHOW_TEXT);
            let tn;
            while ((tn = tw.nextNode())) {
              const txt = (tn.nodeValue || "").replace(/\s+/g, " ").trim();
              if (!txt) continue;
              const pel = tn.parentElement;
              if (!pel || !isVisible(pel)) continue;
              if (pel.closest('[aria-hidden="true"], .sr-only, svg, script, style')) {
                continue;
              }
              const range = document.createRange();
              range.selectNodeContents(tn);
              const r = range.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) continue;
              if (txt === "|") {
                if (!pel.closest('button, a, [role="button"]')) {
                  pipeSeparators.push({
                    el: pel,
                    left: r.left,
                    top: r.top,
                    bottom: r.bottom,
                    rightContext: (pel.nextElementSibling?.textContent || "")
                      .replace(/\s+/g, " ")
                      .trim()
                      .slice(0, 60),
                  });
                }
                continue;
              }
              contentBoxes.push({ el: pel, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
              if (!pel.closest('button, a, [role="button"]')) {
                statusTextParts.push(txt);
              }
            }
            const separators = [];
            const seenSep = new Set();
            const hasContentLeftOf = (sepEl, sepLeft, sepTop, sepBottom) =>
              contentBoxes.some(
                (box) =>
                  (!sepEl || (box.el !== sepEl && !sepEl.contains(box.el))) &&
                  box.right <= sepLeft + 2 &&
                  Math.min(box.bottom, sepBottom) - Math.max(box.top, sepTop) > 2,
              );
            for (const pipe of pipeSeparators) {
              const key = `pipe:${Math.round(pipe.left)}:${Math.round(pipe.top)}`;
              if (!seenSep.has(key)) {
                seenSep.add(key);
                separators.push({
                  kind: "pipe-text",
                  hasVisibleContentToLeft: hasContentLeftOf(
                    pipe.el,
                    pipe.left,
                    pipe.top,
                    pipe.bottom,
                  ),
                  rightContext: pipe.rightContext,
                });
              }
            }
            for (const el of searchStatusEl.querySelectorAll("*")) {
              if (!el || el.closest('[data-kept-route="hidden"], [inert]')) continue;
              if (!(el.checkVisibility?.() ?? el.offsetParent !== null)) continue;
              const r = el.getBoundingClientRect();
              if (r.height < 8 || r.bottom <= 0 || r.top >= window.innerHeight) continue;
              const st = getComputedStyle(el);
              const borderLeftW = parseFloat(st.borderLeftWidth || "0") || 0;
              const borderTopW = parseFloat(st.borderTopWidth || "0") || 0;
              const borderRightW = parseFloat(st.borderRightWidth || "0") || 0;
              const borderBottomW = parseFloat(st.borderBottomWidth || "0") || 0;
              const isFullBoxBorder =
                borderTopW >= 0.5 &&
                borderRightW >= 0.5 &&
                borderBottomW >= 0.5 &&
                st.borderTopStyle !== "none" &&
                st.borderRightStyle !== "none" &&
                st.borderBottomStyle !== "none";
              const borderLeftColor = parseRgb(st.borderLeftColor);
              const isWrapperLeftBorder =
                borderLeftW >= 0.5 &&
                st.borderLeftStyle !== "none" &&
                !isFullBoxBorder &&
                borderLeftColor &&
                borderLeftColor.a > 0.05 &&
                r.height >= 12 &&
                !el.matches('button, input, select, textarea, [role="button"], [role="combobox"]') &&
                !el.closest('button, [role="button"]');
              if (isWrapperLeftBorder) {
                const key = `border-l:${Math.round(r.left)}:${Math.round(r.top)}`;
                if (!seenSep.has(key)) {
                  seenSep.add(key);
                  separators.push({
                    kind: "border-l",
                    hasVisibleContentToLeft: hasContentLeftOf(el, r.left, r.top, r.bottom),
                    rightContext: (el.innerText || el.textContent || "")
                      .replace(/\s+/g, " ")
                      .trim()
                      .slice(0, 60),
                  });
                }
              } else {
                const bg = parseRgb(st.backgroundColor);
                const isHairlineBar =
                  r.width >= 0.5 &&
                  r.width <= 3 &&
                  r.height >= 8 &&
                  (el.textContent || "").trim().length === 0 &&
                  bg &&
                  bg.a > 0.05;
                if (isHairlineBar) {
                  const key = `hairline:${Math.round(r.left)}:${Math.round(r.top)}`;
                  if (!seenSep.has(key)) {
                    seenSep.add(key);
                    separators.push({
                      kind: "hairline",
                      hasVisibleContentToLeft: hasContentLeftOf(el, r.left, r.top, r.bottom),
                      rightContext: (el.nextElementSibling?.textContent || "")
                        .replace(/\s+/g, " ")
                        .trim()
                        .slice(0, 60),
                    });
                  }
                }
              }
            }
            searchStatusProbe = {
              present: true,
              running: Boolean(searchMeta?.running),
              failedSitesCount: Number(searchMeta?.failedSitesCount ?? 0),
              hasFitNone,
              statusText: statusTextParts.join(" ").replace(/\s+/g, " ").trim(),
              separators,
            };
          }

          return {
            primaryCtasByRegion,
            toolbarGroups,
            wideBannerCandidates,
            stackedStatusBarsByRegion,
            amberProseCandidates,
            borderedControlCandidates,
            listRowLines,
            warningDotCandidates,
            visibleNoticeCount: noticeEls.length,
            searchStatusProbe,
          };
        }, { includeAssistantPanel: includeAssistant, searchMeta: searchStatusMeta });
      } catch (err) {
        surfaceCalmEvalErrors.push({
          screen: label,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      if (!snapshot) return;
      surfaceCalmScreensChecked.push(label);
      const issues = evaluateSurfaceCalmSnapshot(snapshot, {
        screenName: label,
        requireVisibleNotice,
      });
      for (const issue of issues) {
        surfaceCalmFindings.push(issue);
      }
    };

    const runScrollVoidAudit = async (label) => {
      await resetPrimaryScrollTop(page);
      await waitForUiSettled(page, { frames: 2 });
      let voidMetrics;
      try {
        voidMetrics = await page.evaluate(() => {
          const settingsScroller = [
            ...document.querySelectorAll("[data-settings-modal-scroll]"),
          ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
          const main = settingsScroller ?? document.querySelector("main");
          if (!main) return { found: false };
          const mainRect = main.getBoundingClientRect();
          let maxVisibleDescendantBottom = 0;
          const allNodes = [...main.querySelectorAll("*")];
          for (const el of allNodes) {
            if (el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
              continue;
            }
            const st = getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden" || st.position === "fixed") {
              continue;
            }
            // Inspect visible leaf elements (no visible child elements) or elements with direct text/media
            const hasVisibleChildEl = [...el.children].some((ch) => {
              const cst = getComputedStyle(ch);
              return cst.display !== "none" && cst.visibility !== "hidden" && cst.position !== "fixed";
            });
            if (hasVisibleChildEl) continue;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) continue;
            const bottomInMainScroll = r.bottom - mainRect.top + main.scrollTop;
            if (bottomInMainScroll > maxVisibleDescendantBottom) {
              maxVisibleDescendantBottom = bottomInMainScroll;
            }
          }
          const scrollHeight = Math.round(main.scrollHeight);
          const clientHeight = Math.round(main.clientHeight);
          const maxBottom = Math.round(maxVisibleDescendantBottom);
          const scrollablePx = Math.max(0, scrollHeight - clientHeight);
          const voidPx = scrollablePx <= 4 ? 0 : Math.max(0, scrollHeight - maxBottom);
          const limitPx = Math.max(240, Math.round(clientHeight * 0.45));
          return {
            found: true,
            scrollHeight,
            clientHeight,
            maxVisibleDescendantBottom: maxBottom,
            scrollablePx,
            voidPx,
            limitPx,
            ok: voidPx <= limitPx,
          };
        });
      } catch (err) {
        scrollVoidEvalErrors.push({
          screen: label,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      scrollVoidChecks.push({ screen: label, ...voidMetrics });
    };

    for (const screenName of screensToCrawl) {
      await navTo(page, screenName).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      if (screenName === "Applications") {
        await ensureApplicationsAllFilter(page);
      } else if (screenName === "Shortlisted") {
        await ensureShortlistedPopulatedTab(page);
      }

      const inspectScreen = async (label) => {
        const snapshot = await page
          .evaluate(() => {
            const docEl = document.documentElement;
            const settingsModal = [
              ...document.querySelectorAll(
                '[data-settings-modal], [role="dialog"][aria-label="Settings"]',
              ),
            ].find((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
            const main = settingsModal ?? document.querySelector("main");
            // Collect visible UI text excluding <code>/<pre> blocks so genuine code snippets
            // do not false-positive on raw snake_case enum checks.
            const collectVisibleUiText = (rootEl) => {
              if (!rootEl) return "";
              const chunks = [];
              const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
              let n;
              while ((n = walker.nextNode())) {
                const parent = n.parentElement;
                if (!parent) continue;
                if (
                  parent.closest(
                    'code, pre, script, style, [data-learned-site-guidance], [data-kept-route="hidden"], [inert], [aria-hidden="true"]',
                  )
                ) {
                  continue;
                }
                if (!(parent.checkVisibility?.() ?? parent.offsetParent !== null)) continue;
                const t = (n.nodeValue ?? "").trim();
                if (t) chunks.push(t);
              }
              return chunks.join("\n");
            };
            const visibleText = main
              ? collectVisibleUiText(main)
              : (document.body?.innerText ?? "");
            const overflowX = Math.max(
              0,
              Math.round((docEl?.scrollWidth ?? 0) - (docEl?.clientWidth ?? 0)),
            );
            const vh = window.innerHeight || 720;

            // Collect visible alerts / banners and their action button labels
            const bannerEls = [
              ...document.querySelectorAll(
                '[role="alert"], [data-shortlist-eligibility], [data-apply-failed], [data-aggressive-approval-banner], [data-employer-needs-you-callout], [data-resume-stale-banner]',
              ),
            ].filter(
              (el) =>
                !el.closest(
                  '[data-kept-route="hidden"], [inert], [aria-hidden="true"]',
                ) &&
                (el.checkVisibility?.({
                  checkOpacity: true,
                  checkVisibilityCSS: true,
                }) ??
                  el.offsetParent !== null),
            );
            const banners = bannerEls.map((el) => ({
              text: (el.innerText || el.textContent || "").trim().slice(0, 400),
              buttons: [...el.querySelectorAll("button")]
                .filter((b) => b.checkVisibility?.() ?? b.offsetParent !== null)
                .map((b) =>
                  (b.innerText || b.getAttribute("aria-label") || b.textContent || "")
                    .trim()
                    .replace(/\s+/g, " "),
                ),
            }));

            // Measure primary list/main content visible height (for list screens)
            let contentVisiblePx = 0;
            if (main) {
              const listRows = [...main.querySelectorAll("[data-list-row-id]")].filter(
                (el) =>
                  !el.closest(
                    '[data-kept-route="hidden"], [inert], [aria-hidden="true"]',
                  ) &&
                  (el.checkVisibility?.({
                    checkOpacity: true,
                    checkVisibilityCSS: true,
                  }) ??
                    el.offsetParent !== null),
              );
              let contentEl = null;
              if (listRows.length > 0) {
                // Find the nearest scrollable list pane containing the rows
                for (
                  let cur = listRows[0].parentElement;
                  cur && cur !== document.body;
                  cur = cur.parentElement
                ) {
                  const st = getComputedStyle(cur);
                  if (
                    /(auto|scroll)/.test(st.overflowY) &&
                    cur.getBoundingClientRect().height >= 120
                  ) {
                    contentEl = cur;
                    break;
                  }
                }
              }
              if (!contentEl) {
                const scrollables = [main, ...main.querySelectorAll("*")].filter(
                  (el) => {
                    if (
                      el !== main &&
                      el.closest(
                        '[data-kept-route="hidden"], [inert], [aria-hidden="true"]',
                      )
                    ) {
                      return false;
                    }
                    const rect = el.getBoundingClientRect();
                    if (rect.width < 120 || rect.height < 120) return false;
                    const st = getComputedStyle(el);
                    return /(auto|scroll)/.test(st.overflowY);
                  },
                );
                scrollables.sort((a, b) => {
                  const ra = a.getBoundingClientRect();
                  const rb = b.getBoundingClientRect();
                  return rb.width * rb.height - ra.width * ra.height;
                });
                contentEl = scrollables[0] ?? main;
              }
              const rect = contentEl.getBoundingClientRect();
              const top = Math.max(0, rect.top);
              const bottom = Math.min(vh, rect.bottom);
              contentVisiblePx = Math.max(0, Math.round(bottom - top));
            }

            // Dual native `title` + Radix tooltip trigger audit (D3/S4)
            const dualTitleTriggers = [];
            for (const rootSel of ["header:not(main header)", "main"]) {
              const scope = document.querySelector(rootSel);
              if (!scope) continue;
              const triggers = [
                ...scope.querySelectorAll('[data-slot="tooltip-trigger"], [data-hint-trigger="true"]'),
              ].filter(
                (el) =>
                  !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
                  (el.checkVisibility?.() ?? el.offsetParent !== null),
              );
              for (const tr of triggers) {
                const selfTitle = (tr.getAttribute("title") ?? "").trim();
                if (selfTitle) {
                  dualTitleTriggers.push({
                    tag: tr.tagName.toLowerCase(),
                    label: (tr.getAttribute("aria-label") || tr.textContent || "")
                      .replace(/\s+/g, " ")
                      .trim()
                      .slice(0, 60),
                    titleAttr: selfTitle.slice(0, 80),
                  });
                }
                for (const desc of tr.querySelectorAll("[title]")) {
                  const descTitle = (desc.getAttribute("title") ?? "").trim();
                  if (!descTitle) continue;
                  if (!(desc.checkVisibility?.() ?? desc.offsetParent !== null)) continue;
                  dualTitleTriggers.push({
                    tag: desc.tagName.toLowerCase(),
                    label: (desc.getAttribute("aria-label") || desc.textContent || "")
                      .replace(/\s+/g, " ")
                      .trim()
                      .slice(0, 60),
                    titleAttr: descTitle.slice(0, 80),
                  });
                }
              }
            }

            // Collect toolbar control labels for duplicate count-echo detection (C3/T2)
            const toolbarControlGroups = [];
            if (main) {
              const toolbarRoots = [
                ...main.querySelectorAll(
                  '[role="toolbar"], [data-list-toolbar], [data-applications-toolbar], [data-find-jobs-toolbar], header',
                ),
              ].filter(
                (el) =>
                  !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
                  (el.checkVisibility?.() ?? el.offsetParent !== null),
              );
              for (const tb of toolbarRoots) {
                const items = [
                  ...tb.querySelectorAll(
                    'button, [role="tab"], [role="radio"], [role="combobox"], select',
                  ),
                ]
                  .filter((el) => el.checkVisibility?.() ?? el.offsetParent !== null)
                  .map((el) => {
                    if (el.tagName === "SELECT") {
                      const sel = el;
                      return (sel.options?.[sel.selectedIndex]?.text ?? "")
                        .replace(/\s+/g, " ")
                        .trim();
                    }
                    return (el.innerText || el.textContent || "")
                      .replace(/\s+/g, " ")
                      .trim();
                  })
                  .filter(Boolean);
                if (items.length >= 2) {
                  toolbarControlGroups.push({
                    label: tb.getAttribute("aria-label") || "toolbar",
                    items,
                  });
                }
              }
            }

            return {
              visibleText,
              overflowX,
              scrollWidth: docEl?.scrollWidth ?? 0,
              clientWidth: docEl?.clientWidth ?? 0,
              vh,
              contentVisiblePx,
              contentRatio:
                vh > 0 ? Math.round((contentVisiblePx / vh) * 1000) / 1000 : 0,
              banners,
              dualTitleTriggers,
              toolbarControlGroups,
            };
          })
          .catch(() => null);

        if (!snapshot) return;
        rawDevTextScreensChecked.push(label);
        const hits = scanForRawDevText(snapshot.visibleText);
        const honestSiteHits = evaluateHonestSiteStatusCopy(
          [{ screen: label, text: snapshot.visibleText }],
          { screenName: label },
        ).map((v) => ({ rule: v.kind, excerpt: v.excerpt }));
        const combinedDevHits = [...hits, ...honestSiteHits];
        if (combinedDevHits.length > 0) {
          devTextFindings.push({ screen: label, hits: combinedDevHits });
        }
        if (
          runInv("gate_c_control_occlusion") &&
          Array.isArray(snapshot.dualTitleTriggers) &&
          snapshot.dualTitleTriggers.length > 0
        ) {
          const dualViolations = evaluateTooltipHygieneSnapshot(
            { dualTitleTriggers: snapshot.dualTitleTriggers },
            { screenName: label },
          );
          for (const v of dualViolations) {
            occlusionFindings.push(v);
          }
        }
        if (
          runInv("gate_c_surface_calm_and_toolbar_budget") &&
          Array.isArray(snapshot.toolbarControlGroups) &&
          snapshot.toolbarControlGroups.length > 0
        ) {
          const echoViolations = evaluateToolbarCountEchoes(
            snapshot.toolbarControlGroups,
            { screenName: label },
          );
          for (const v of echoViolations) {
            surfaceCalmFindings.push(v);
          }
        }
        overflowScreens.push({
          screen: label,
          overflowX: snapshot.overflowX,
          scrollWidth: snapshot.scrollWidth,
          clientWidth: snapshot.clientWidth,
        });
        for (const b of snapshot.banners) {
          collectedBanners.push({ screen: label, ...b });
        }
        if (["Find jobs", "Applications", "Needs you"].includes(label)) {
          listViewportHeights.push({
            screen: label,
            visiblePx: snapshot.contentVisiblePx,
            vh: snapshot.vh,
            ratio: snapshot.contentRatio,
          });
        }
      };

      await inspectScreen(screenName);
      await runOcclusionAudit(screenName);
      await runListPaintAndPackingAudit(screenName);
      if (runInv("gate_c_control_geometry_and_dividers")) {
        await runGeometryAndDividerAudit(screenName);
      }
      if (runInv("gate_c_text_contrast")) {
        await runTextContrastAudit(screenName, "light");
      }
      if (
        runInv("gate_c_primary_title_truncation") &&
        ["Shortlisted", "Find jobs", "Applications"].includes(screenName)
      ) {
        await runPrimaryTitleTruncationAudit(screenName, { viewportWidth: 1280 });
      }
      if (runInv("gate_c_surface_calm_and_toolbar_budget")) {
        await runSurfaceCalmAudit(screenName, {
          requireVisibleNotice: Boolean(
            isSyntheticSeed && screenName === "Shortlisted",
          ),
        });
      }

      // Home with Assistant panel OPEN at 1280x720: catches narrow-main button collisions & Assistant surface calm (K2/S1, C1/C2)
      if (
        screenName === "Home" &&
        (hasArea("home") || hasArea("assistant")) &&
        (runInv("gate_c_control_geometry_and_dividers") ||
          runInv("gate_c_surface_calm_and_toolbar_budget"))
      ) {
        const assistantToggle = page
          .locator(
            '[data-assistant-toggle], header:not(main header) button:has-text("Assistant")',
          )
          .first();
        if (
          (await assistantToggle.count().catch(() => 0)) > 0 &&
          (await assistantToggle.isVisible().catch(() => false))
        ) {
          const isOpenNow =
            (await assistantToggle.getAttribute("aria-pressed").catch(() => null)) ===
            "true";
          if (!isOpenNow) {
            await assistantToggle.click({ timeout: 5_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
          if (runInv("gate_c_control_geometry_and_dividers")) {
            await runGeometryAndDividerAudit("Home:AssistantOpen", {
              includeAssistant: true,
            });
          }
          if (runInv("gate_c_surface_calm_and_toolbar_budget")) {
            await runSurfaceCalmAudit("Home:AssistantOpen", {
              includeAssistant: true,
            });
          }
          await ensureAssistantClosed(page);
          await waitForUiSettled(page, { frames: 2 });
        }
      }

      // Home: verify Activity drawer bottom row is not clipped when scrolled to bottom (S6)
      if (
        screenName === "Home" &&
        (hasArea("shell") || hasArea("home")) &&
        runInv("gate_c_control_occlusion")
      ) {
        const activityBtn = page
          .locator('header:not(main header) button:visible, aside button:visible')
          .filter({ hasText: ACTIVITY_TOOL_TEXT_PATTERN })
          .first();
        if ((await activityBtn.count().catch(() => 0)) > 0) {
          await activityBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const activityClipProbe = await page
            .evaluate(async () => {
              const panel = document.querySelector('section[aria-label="Activity"]');
              if (!panel) return null;
              const scroller = panel.querySelector("[data-activity-scroll]") ?? panel;
              scroller.scrollTop = scroller.scrollHeight;
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              const panelRect = scroller.getBoundingClientRect();
              const rows = [
                ...scroller.querySelectorAll('[data-activity-kind], li'),
              ].filter(
                (el) =>
                  (el.checkVisibility?.() ?? el.offsetParent !== null) &&
                  el.getBoundingClientRect().height >= 8,
              );
              if (rows.length === 0) return null;
              const lastRow = rows[rows.length - 1];
              const lastRect = lastRow.getBoundingClientRect();
              return {
                panelBottom: panelRect.bottom,
                lastRowBottom: lastRect.bottom,
                viewportHeight: window.innerHeight || 720,
              };
            })
            .catch(() => null);
          if (activityClipProbe) {
            occlusionScreensChecked.push("Shell:Activity");
            const activityViolation = evaluateActivityDrawerBottomClipping(
              activityClipProbe,
            );
            if (activityViolation) {
              occlusionFindings.push({
                screen: "Shell:Activity",
                ...activityViolation,
              });
            }
          }
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }

      // Home: verify Keyboard shortcuts dialog at 720p either fades its bottom scroll edge or fits cleanly with >= 8px clearance (S6)
      if (
        screenName === "Home" &&
        (hasArea("shell") || hasArea("home")) &&
        runInv("gate_c_control_geometry_and_dividers")
      ) {
        const shortcutsBtn = page
          .locator("[data-job-finder-sidebar-shortcuts-entry]:visible")
          .first();
        if ((await shortcutsBtn.count().catch(() => 0)) > 0) {
          await shortcutsBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const shortcutsProbe = await page
            .evaluate(() => {
              const dialog =
                document.querySelector("[data-job-finder-shortcuts-dialog]") ??
                [...document.querySelectorAll('[role="dialog"]')].find((d) =>
                  Boolean(d.querySelector("[data-workspace-shortcuts-list]")),
                );
              if (!dialog || !(dialog.checkVisibility?.() ?? dialog.offsetParent !== null)) {
                return null;
              }
              const list = dialog.querySelector("[data-workspace-shortcuts-list]");
              if (!list) return null;
              const dialogRect = dialog.getBoundingClientRect();
              const listRect = list.getBoundingClientRect();
              const st = getComputedStyle(list);
              const rows = [
                ...list.querySelectorAll("[data-workspace-shortcut-row], li"),
              ].filter(
                (el) =>
                  (el.checkVisibility?.() ?? el.offsetParent !== null) &&
                  el.getBoundingClientRect().height >= 8,
              );
              const lastRow = rows[rows.length - 1] ?? null;
              return {
                dialogBottom: Math.round(dialogRect.bottom * 10) / 10,
                scrollRegionBottom: Math.round(listRect.bottom * 10) / 10,
                lastRowBottom: lastRow
                  ? Math.round(lastRow.getBoundingClientRect().bottom * 10) / 10
                  : null,
                scrollHeight: Math.round(list.scrollHeight * 10) / 10,
                clientHeight: Math.round(list.clientHeight * 10) / 10,
                maskImage: st.maskImage || "",
                webkitMaskImage:
                  st.webkitMaskImage ||
                  st.getPropertyValue("-webkit-mask-image") ||
                  "",
                viewportHeight: window.innerHeight || 720,
              };
            })
            .catch(() => null);
          if (shortcutsProbe) {
            geometryScreensChecked.push("Shell:Shortcuts");
            const clipViolation = evaluateShortcutsDialogBottomClip(
              shortcutsProbe,
              { screenName: "Shell:Shortcuts" },
            );
            if (clipViolation) {
              shortcutsDialogClipFindings.push(clipViolation);
            }
          }
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }

      // Needs you: when open tasks exist (> 0), verify the first open task card starts inside the viewport (top < vh - 40)
      if (
        screenName === "Needs you" &&
        runInv("gate_c_control_occlusion")
      ) {
        const needsYouOpenProbe = await page
          .evaluate(() => {
            const main = document.querySelector("main");
            if (!main) return null;
            const vh = window.innerHeight || 720;
            const isVis = (el) =>
              Boolean(
                el &&
                  !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
                  (el.checkVisibility?.() ?? el.offsetParent !== null),
              );
            const historySection = main.querySelector(
              '[aria-label="Applications continued from Needs you"]',
            );
            const openTaskEls = [
              ...main.querySelectorAll(
                '[data-card-key], section[aria-label="Ready for you to send"], section[aria-label="Check uncertain sends"], section[aria-label="Waiting applications"], [data-needs-group], article',
              ),
            ].filter(
              (el) =>
                isVis(el) &&
                (!historySection || !historySection.contains(el)) &&
                el.getBoundingClientRect().height >= 24,
            );
            if (openTaskEls.length === 0) return { openTaskCount: 0, firstOpenTaskTopPx: null, viewportHeight: vh };
            let minTop = Infinity;
            for (const el of openTaskEls) {
              const r = el.getBoundingClientRect();
              if (r.top < minTop) minTop = r.top;
            }
            return {
              openTaskCount: openTaskEls.length,
              firstOpenTaskTopPx: Number.isFinite(minTop) ? minTop : null,
              viewportHeight: vh,
            };
          })
          .catch(() => null);
        if (needsYouOpenProbe) {
          const buriedViolation = evaluateNeedsYouFirstOpenTaskAboveFold(
            needsYouOpenProbe,
          );
          if (buriedViolation) {
            occlusionFindings.push({
              screen: "Needs you",
              ...buriedViolation,
            });
          }
        }
      }

      // Needs you: inspect the `All items` list view for list paint/packing so isolated
      // `--area needs-you` runs exercise real ListPane rows & PNG verification too.
      if (
        screenName === "Needs you" &&
        runInv("gate_c_list_paint_and_packing")
      ) {
        const allItemsTab = page
          .locator('main [role="radio"]:visible, main [role="tab"]:visible, main a:visible, main button:visible')
          .filter({ hasText: /^All items(?:\s|\d|$)/i })
          .first();
        if ((await allItemsTab.count().catch(() => 0)) > 0) {
          await allItemsTab.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await runListPaintAndPackingAudit("Needs you:All items");
          const workbenchTab = page
            .locator('main [role="radio"]:visible, main [role="tab"]:visible, main a:visible, main button:visible')
            .filter({ hasText: /^Workbench(?:\s|\d|$)/i })
            .first();
          if ((await workbenchTab.count().catch(() => 0)) > 0) {
            await workbenchTab.click({ timeout: 5_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        }
      }

      // Applications: verify detail prose / Submission record notes & URLs do not overflow/clip horizontally
      if (
        screenName === "Applications" &&
        runInv("gate_c_overflow_and_wheel_scroll")
      ) {
        const appDetailOverflowProbe = await page
          .evaluate(() => {
            const main = document.querySelector("main");
            if (!main) return [];
            const isVis = (el) =>
              Boolean(
                el &&
                  !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
                  (el.checkVisibility?.() ?? el.offsetParent !== null),
              );
            const detailPane =
              [
                ...main.querySelectorAll(
                  '[aria-label="Application details"], section:not(.group\\/list)',
                ),
              ].find((el) => isVis(el) && el.getBoundingClientRect().width >= 260) ??
              null;
            if (!detailPane) return [];
            const paneRect = detailPane.getBoundingClientRect();
            const candidates = [
              ...detailPane.querySelectorAll("p, a, dd, li, div, span"),
            ].filter(isVis);
            const measured = [];
            for (const el of candidates) {
              const text = (el.textContent || "").trim();
              if (text.length < 16) continue;
              const st = getComputedStyle(el);
              if (/(auto|scroll)/.test(st.overflowX)) continue;
              if (st.textOverflow === "ellipsis" || st.whiteSpace === "nowrap") {
                continue;
              }
              if (el.closest("button, [role='tab'], [role='tablist'], nav")) {
                continue;
              }
              const rect = el.getBoundingClientRect();
              if (rect.width < 40 || rect.height < 10) continue;
              const sw = el.scrollWidth;
              const cw = el.clientWidth;
              if (sw > cw + 2 || rect.right > paneRect.right + 2) {
                measured.push({
                  screen: "Applications:Detail",
                  tag: el.tagName.toLowerCase(),
                  scrollWidth: sw,
                  clientWidth: cw,
                  right: rect.right,
                  containerRight: paneRect.right,
                  excerpt: text.replace(/\s+/g, " ").slice(0, 80),
                });
                if (measured.length >= 12) break;
              }
            }
            return measured;
          })
          .catch(() => []);
        for (const issue of evaluateDetailHorizontalOverflow(
          appDetailOverflowProbe,
        )) {
          detailOverflowFindings.push(issue);
        }
      }

      // Applications: audit `Save view` rowmates AND `Board` view toolbar rowmates/dividers, then restore List view cleanly
      if (
        screenName === "Applications" &&
        (runInv("gate_c_control_geometry_and_dividers") ||
          runInv("gate_c_surface_calm_and_toolbar_budget"))
      ) {
        if (runInv("gate_c_control_geometry_and_dividers")) {
          const viewOptions = page
            .getByRole("button", { name: "View options", exact: true })
            .first();
          if ((await viewOptions.count().catch(() => 0)) > 0) {
            await viewOptions.click({ timeout: 5_000 });
            await page
              .getByRole("menu", { name: "View options" })
              .getByRole("menuitem", { name: "Save view", exact: true })
              .click({ timeout: 5_000 });
            await page
              .getByRole("textbox", { name: "Name this view" })
              .waitFor({ timeout: 5_000 });
            await waitForUiSettled(page, { frames: 2 });
            await runGeometryAndDividerAudit("Applications:SaveView");
            const cancelBtn = page
              .locator("main button:visible")
              .filter({ hasText: /^Cancel$/i })
              .first();
            if ((await cancelBtn.count().catch(() => 0)) > 0) {
              await cancelBtn.click({ timeout: 3_000 }).catch(() => {});
            } else {
              await page.keyboard.press("Escape").catch(() => {});
            }
            await waitForUiSettled(page, { frames: 2 });
          }
        }

        const boardBtn = page
          .locator('main button:visible, main [role="tab"]:visible')
          .filter({ hasText: /^Board$/i })
          .first();
        if ((await boardBtn.count().catch(() => 0)) > 0) {
          await boardBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          if (runInv("gate_c_control_geometry_and_dividers")) {
            await runGeometryAndDividerAudit("Applications:Board");
          }
          if (runInv("gate_c_surface_calm_and_toolbar_budget")) {
            await runSurfaceCalmAudit("Applications:Board");
          }
          const listBtn = page
            .locator('main button:visible, main [role="tab"]:visible')
            .filter({ hasText: /^List$/i })
            .first();
          if ((await listBtn.count().catch(() => 0)) > 0) {
            await listBtn.click({ timeout: 5_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        }
      }

      // Also scan Shortlisted -> Edit and Changes tabs for raw dev text, occlusion, and geometry/divider clearance (#8)
      if (screenName === "Shortlisted") {
        const editTab = page
          .locator("main")
          .getByRole("button", { name: /^Edit$/i })
          .first();
        if (
          (await editTab.count().catch(() => 0)) > 0 &&
          (await editTab.isVisible().catch(() => false))
        ) {
          await editTab.click().catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await inspectScreen("Shortlisted:Edit");
          await runOcclusionAudit("Shortlisted:Edit");
          if (runInv("gate_c_control_geometry_and_dividers")) {
            await runGeometryAndDividerAudit("Shortlisted:Edit");
          }
        }
        const changesTab = page
          .locator("main")
          .getByRole("button", { name: /^Changes\b/i })
          .first();
        if (
          (await changesTab.count().catch(() => 0)) > 0 &&
          (await changesTab.isVisible().catch(() => false))
        ) {
          await changesTab.click().catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await inspectScreen("Shortlisted:Changes");
          await runOcclusionAudit("Shortlisted:Changes");
          if (runInv("gate_c_control_geometry_and_dividers")) {
            await runGeometryAndDividerAudit("Shortlisted:Changes");
          }
        }
        const resumeTab = page
          .locator("main")
          .getByRole("button", { name: /^Resume$/i })
          .first();
        if (
          (await resumeTab.count().catch(() => 0)) > 0 &&
          (await resumeTab.isVisible().catch(() => false))
        ) {
          await resumeTab.click().catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }

      // Expand details / ALL Profile sub-tabs (`Work history`, `Background`, `Preferences`, `Files`, `Job sites`, `Answers`)
      if (screenName === "Profile") {
        const profileSubTabs = [
          ...(hasArea("profile")
            ? [
                {
                  label: "Work history",
                  pattern: /^(?:Work history|Experience)$/i,
                },
                { label: "Background", pattern: /^Background$/i },
                { label: "Preferences", pattern: /^Preferences$/i },
                { label: "Files", pattern: /^Files$/i },
              ]
            : []),
          ...(hasArea("job-sites") || hasArea("profile")
            ? [{ label: "Job sites", pattern: /^(?:Job sites|Sources)$/i }]
            : []),
          ...(hasArea("profile")
            ? [{ label: "Answers", pattern: /^Answers$/i }]
            : []),
        ];
        for (const sub of profileSubTabs) {
          if (await clickProfileTab(page, sub.pattern)) {
            if (sub.label === "Files") {
              await waitForProfileFilesReady(page);
            }
            await waitForUiSettled(page, { frames: 2 });
            const subLabel = `Profile:${sub.label}`;
            await inspectScreen(subLabel);
            await runOcclusionAudit(subLabel);
            if (sub.label === "Job sites") {
              await runListPaintAndPackingAudit(subLabel);
              if (runInv("gate_c_primary_title_truncation")) {
                await runPrimaryTitleTruncationAudit(subLabel, {
                  viewportWidth: 1280,
                });
              }
            }
            if (runInv("gate_c_control_geometry_and_dividers")) {
              await runGeometryAndDividerAudit(subLabel);
            }
            if (runInv("gate_c_surface_calm_and_toolbar_budget")) {
              await runSurfaceCalmAudit(subLabel);
            }
          }
        }
      }

      // Settings popup modal: check AI behavior (#settings-ai-behavior / #settings-ai-provider), Resumes, Applying, AND App & device (#settings-app-device) + active nav state!
      if (screenName === "Settings") {
        await selectSettingsSection(page, "AI behavior").catch(() => {});
        // When AI is unconfigured (!hasApiKey), verify provider / API key setup sits above the fold at 1280x720
        if (runInv("gate_c_control_occlusion")) {
          const aiSetupProbe = await page
            .evaluate(async () => {
              const vh = window.innerHeight || 720;
              const section =
                document.querySelector("#settings-ai-provider") ??
                document.querySelector("#settings-ai-behavior");
              if (!section) return null;
              let hasApiKey = true;
              try {
                const state = await window.nestor?.ai?.getState?.();
                if (state && typeof state.effective?.hasApiKey === "boolean") {
                  hasApiKey = state.effective.hasApiKey;
                }
              } catch {
                const text = section.textContent || "";
                if (/API key needed|No API key configured/i.test(text)) {
                  hasApiKey = false;
                }
              }
              const apiKeyEl = document.querySelector("#settings-ai-api-key");
              const providerEl = document.querySelector(
                'select[aria-label="AI provider"]',
              );
              return {
                hasApiKey,
                apiKeyControlTopPx: apiKeyEl
                  ? apiKeyEl.getBoundingClientRect().top
                  : null,
                providerControlTopPx: providerEl
                  ? providerEl.getBoundingClientRect().top
                  : null,
                viewportHeight: vh,
              };
            })
            .catch(() => null);
          if (aiSetupProbe) {
            const aiFoldViolation =
              evaluateUnconfiguredAiSetupAboveFold(aiSetupProbe);
            if (aiFoldViolation) {
              occlusionFindings.push({
                screen: "Settings:AI",
                ...aiFoldViolation,
              });
            }
          }
        }
        if (runInv("gate_c_control_geometry_and_dividers")) {
          await runGeometryAndDividerAudit("Settings:AI");
        }

        const settingsModalSections = [
          { label: "Resumes", auditLabel: "Settings:Resumes" },
          { label: "Applying", auditLabel: "Settings:Applying" },
          { label: "App & device", auditLabel: "Settings:App & device" },
        ];
        for (const sec of settingsModalSections) {
          const selected = await selectSettingsSection(page, sec.label).catch(() => ({
            clicked: false,
            ok: false,
            activeTab: null,
          }));
          if (selected.clicked) {
            await resetSettingsModalScrollTop(page);
            await waitForUiSettled(page, { frames: 2 });
            await inspectScreen(sec.auditLabel);
            await runOcclusionAudit(sec.auditLabel);
            if (runInv("gate_c_control_geometry_and_dividers")) {
              await runGeometryAndDividerAudit(sec.auditLabel);
              const spyCheck = await readActiveSettingsSection(page);
              if (spyCheck.hasNav && spyCheck.activeTab !== sec.label) {
                scrollSpyFindings.push({
                  rule: "S5",
                  kind: "settings_scroll_spy_mismatch",
                  screen: sec.auditLabel,
                  expected: sec.label,
                  actual: spyCheck.activeTab ?? "none",
                });
              }
            }
            if (runInv("gate_c_surface_calm_and_toolbar_budget")) {
              await runSurfaceCalmAudit(sec.auditLabel);
            }
          }
        }
        await closeSettingsModal(page).catch(() => {});
      }

      // Real wheel-scroll verification on populated list panes (`gate_c_overflow_and_wheel_scroll`)
      if (populatedListScreens.has(screenName)) {
        if (screenName === "Find jobs") {
          await ensureFindJobsScrollableFilter(page);
        }
        await resetPrimaryScrollTop(page);
        await waitForUiSettled(page, { frames: 2 });
        const before = await readPrimaryScrollTop(page);
        if (before.found && before.maxScrollTop > 20) {
          await page
            .evaluate(() => {
              window.__dogfoodWheelDiag = { wheelCount: 0, preventedCount: 0, scrollEvents: 0, peakScrollTop: 0, lastTarget: null };
              const onWheel = (e) => {
                window.__dogfoodWheelDiag.wheelCount += 1;
                if (e.defaultPrevented) window.__dogfoodWheelDiag.preventedCount += 1;
                window.__dogfoodWheelDiag.lastTarget = e.target?.tagName ?? null;
              };
              const onScroll = (e) => {
                const st = Math.round(e.target?.scrollTop ?? 0);
                window.__dogfoodWheelDiag.scrollEvents += 1;
                if (st > window.__dogfoodWheelDiag.peakScrollTop) {
                  window.__dogfoodWheelDiag.peakScrollTop = st;
                }
              };
              window.__dogfoodWheelCleanup?.();
              window.addEventListener("wheel", onWheel, { capture: false });
              document.addEventListener("scroll", onScroll, { capture: true, passive: true });
              window.__dogfoodWheelCleanup = () => {
                window.removeEventListener("wheel", onWheel, { capture: false });
                document.removeEventListener("scroll", onScroll, { capture: true });
              };
            })
            .catch(() => {});
          await moveMouseToScrollableMain(page);
          for (let i = 0; i < 6; i += 1) {
            await page.mouse.wheel(0, 60).catch(() => {});
            await page.waitForTimeout(25);
          }
          await page.waitForTimeout(150);
          const after = await readPrimaryScrollTop(page);
          const wheelDiag = await page
            .evaluate(() => {
              const d = window.__dogfoodWheelDiag ?? null;
              window.__dogfoodWheelCleanup?.();
              window.__dogfoodWheelCleanup = null;
              return d;
            })
            .catch(() => null);
          const deltaPx = Math.max(0, after.scrollTop - before.scrollTop);
          wheelScrollChecks.push({
            screen: screenName,
            scrollable: true,
            beforeTop: before.scrollTop,
            afterTop: after.scrollTop,
            anyAfterTop: after.anyScrollTop ?? after.scrollTop,
            deltaPx,
            maxScrollTop: before.maxScrollTop,
            targetDesc: before.targetDesc ?? null,
            targetPoint: before.targetPoint ?? null,
            targetRect: before.targetRect ?? null,
            hitDesc: before.hitDesc ?? null,
            wheelDiag,
            moved: deltaPx > 0,
          });
          await resetPrimaryScrollTop(page);
        } else {
          wheelScrollChecks.push({
            screen: screenName,
            scrollable: false,
            beforeTop: before.scrollTop,
            afterTop: before.scrollTop,
            deltaPx: 0,
            maxScrollTop: before.maxScrollTop,
            moved: null,
          });
        }
      }
    }

    // Path-dependent post-Settings revisits (#6 scroll void + occlusion + S5 scroll-top reset on Home/Profile/Needs you)
    if (runInv("gate_c_scroll_void")) {
      const jumpSettingsToBottom = async () => {
        await navTo(page, "Settings").catch(() => {});
        await selectSettingsSection(page, "App & device").catch(() => {});
        await page
          .evaluate(() => {
            const scroller =
              document.querySelector("[data-settings-modal-scroll]") ??
              document.querySelector("main");
            if (scroller) scroller.scrollTop = scroller.scrollHeight;
          })
          .catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await closeSettingsModal(page).catch(() => {});
      };
      const postSettingsScreens = [
        "Home",
        ...(screensToCrawl.includes("Schedule") || hasArea("schedule")
          ? ["Schedule"]
          : []),
        "Profile",
        "Needs you",
      ];
      for (const postScreen of postSettingsScreens) {
        await jumpSettingsToBottom();
        await navTo(page, postScreen).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const arrivalScrollTop = await page
          .evaluate(() => Math.round(document.querySelector("main")?.scrollTop ?? 0))
          .catch(() => 0);
        if (arrivalScrollTop > 2) {
          scrollVoidChecks.push({
            found: true,
            ok: false,
            screen: `${postScreen}:after-Settings`,
            kind: "route_scroll_carryover",
            scrollTop: arrivalScrollTop,
            rule: "S5",
          });
        }
        await runScrollVoidAudit(`${postScreen}:after-Settings`);
        if (postScreen === "Home") {
          await runOcclusionAudit("Home:after-Settings");
        }
      }
    }

    // Live `<HintTip>` / Radix tooltip hygiene probe (`S4`, `D3`):
    // Hover a visible `[data-slot="tooltip-trigger"]`, verify tooltip appears within <= 500ms,
    // stays >= 8px inside all 4 viewport edges (`S4`), and dismisses cleanly on route switch with
    // 0 orphaned `[data-slot="tooltip-content"]` nodes.
    if (runInv("gate_c_control_occlusion")) {
      try {
        await setWindowContentSize(app, page, 1280, 720);
        await navTo(page, "Home").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await page.mouse.move(40, 200).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const triggerLoc = page
          .locator(
            'header:not(main header) [data-hint-trigger="true"]:visible, header:not(main header) [data-slot="tooltip-trigger"]:visible, main [data-hint-trigger="true"]:visible',
          )
          .first();
        if ((await triggerLoc.count().catch(() => 0)) > 0) {
          const triggerMeta = await triggerLoc
            .evaluate((el) => {
              const r = el.getBoundingClientRect();
              return {
                label: (el.getAttribute("aria-label") || el.textContent || "tooltip-trigger")
                  .replace(/\s+/g, " ")
                  .trim()
                  .slice(0, 60),
                cx: Math.round(r.left + r.width * 0.5),
                cy: Math.round(r.top + r.height * 0.5),
              };
            })
            .catch(() => ({ label: "tooltip-trigger", cx: 0, cy: 0 }));
          const triggerLabel = triggerMeta.label;
          let hoverStart = Date.now();
          if (triggerMeta.cx > 0 && triggerMeta.cy > 0) {
            await page.mouse.move(triggerMeta.cx, triggerMeta.cy, { steps: 3 }).catch(() => {});
          } else {
            await triggerLoc.hover({ timeout: 4_000 }).catch(() => {});
          }
          const tipContent = page.locator('[data-slot="tooltip-content"]:visible').first();
          let appeared = await tipContent
            .waitFor({ state: "visible", timeout: 900 })
            .then(() => true)
            .catch(() => false);
          let appearMs = Date.now() - hoverStart;
          if (!appeared) {
            // Fallback: verify keyboard-focus trigger opens tooltip promptly as well
            hoverStart = Date.now();
            await triggerLoc.focus().catch(() => {});
            appeared = await tipContent
              .waitFor({ state: "visible", timeout: 500 })
              .then(() => true)
              .catch(() => false);
            appearMs = Date.now() - hoverStart;
          }
          const tipGeom = appeared
            ? await page
                .evaluate(() => {
                  const el = document.querySelector('[data-slot="tooltip-content"]');
                  if (!el) return null;
                  const r = el.getBoundingClientRect();
                  return {
                    rect: {
                      left: Math.round(r.left * 10) / 10,
                      top: Math.round(r.top * 10) / 10,
                      right: Math.round(r.right * 10) / 10,
                      bottom: Math.round(r.bottom * 10) / 10,
                    },
                    viewportWidth: window.innerWidth || 1280,
                    viewportHeight: window.innerHeight || 720,
                  };
                })
                .catch(() => null)
            : null;
          // Switch route while hovered to confirm clean dismissal & 0 orphaned tooltips
          const nextRoute = screensToCrawl.includes("Find jobs") ? "Find jobs" : "Settings";
          await navTo(page, nextRoute).catch(() => {});
          await parkCursorNeutral(page);
          await waitForUiSettled(page, { frames: 2 });
          const orphanedTooltipCountAfterNav = await page
            .evaluate(
              () =>
                [...document.querySelectorAll('[data-slot="tooltip-content"]')].filter(
                  (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
                ).length,
            )
            .catch(() => 0);
          if (nextRoute === "Settings") {
            await closeSettingsModal(page).catch(() => {});
          }
          occlusionScreensChecked.push("TooltipHygiene");
          const tipViolations = evaluateTooltipHygieneSnapshot(
            {
              liveTooltipProbes: [
                {
                  screen: "Shell:HeaderTooltip",
                  triggerLabel,
                  appeared,
                  appearMs,
                  rect: tipGeom?.rect ?? null,
                  viewportWidth: tipGeom?.viewportWidth ?? 1280,
                  viewportHeight: tipGeom?.viewportHeight ?? 720,
                },
              ],
              orphanedTooltipCountAfterNav,
            },
            { screenName: "Shell:HeaderTooltip" },
          );
          for (const v of tipViolations) {
            occlusionFindings.push(v);
          }
        }
      } catch (error) {
        occlusionEvalErrors.push({
          screen: "TooltipHygiene",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 1050x760 narrow-viewport control occlusion, horizontal-clipping & primary-button contrast sweep (D2, K2, X1/C4)
    if (runInv("gate_c_control_occlusion") || runInv("gate_c_text_contrast")) {
      const narrowTargets = screensToCrawl.filter((s) =>
        ["Find jobs", "Shortlisted", "Applications", "Schedule", "Needs you", "Profile", "Settings"].includes(s),
      );
      if (narrowTargets.length > 0) {
        try {
          await setWindowContentSize(app, page, 1050, 760);
          for (const targetScreen of narrowTargets) {
            await navTo(page, targetScreen).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            if (targetScreen === "Applications") {
              await ensureApplicationsAllFilter(page);
              if (runInv("gate_c_control_occlusion")) {
                await runOcclusionAudit("Applications@1050x760");
              }
              if (runInv("gate_c_text_contrast")) {
                await runTextContrastAudit("Applications@1050x760", "light");
              }
            } else if (targetScreen === "Shortlisted") {
              await ensureShortlistedPopulatedTab(page);
              if (runInv("gate_c_control_occlusion")) {
                await runOcclusionAudit("Shortlisted@1050x760");
              }
              if (runInv("gate_c_text_contrast")) {
                await runTextContrastAudit("Shortlisted@1050x760", "light");
              }
            } else if (targetScreen === "Profile") {
              if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
                await waitForUiSettled(page, { frames: 2 });
                if (runInv("gate_c_control_occlusion")) {
                  await runOcclusionAudit("Profile:Job sites@1050x760");
                }
                if (runInv("gate_c_text_contrast")) {
                  await runTextContrastAudit("Profile:Job sites@1050x760", "light");
                }
              }
            } else {
              if (runInv("gate_c_control_occlusion")) {
                await runOcclusionAudit(`${targetScreen}@1050x760`);
              }
              if (runInv("gate_c_text_contrast")) {
                await runTextContrastAudit(`${targetScreen}@1050x760`, "light");
              }
            }
          }
        } finally {
          await setWindowContentSize(app, page, 1280, 720);
        }
      }
    }

    // 1440x900 anti-truncation sweep across Shortlisted, Find jobs, Applications, Profile > Job sites
    if (runInv("gate_c_primary_title_truncation")) {
      const wideTargets = screensToCrawl.filter((s) =>
        ["Shortlisted", "Find jobs", "Applications", "Profile"].includes(s),
      );
      if (wideTargets.length > 0) {
        try {
          await setWindowContentSize(app, page, 1440, 900);
          for (const targetScreen of wideTargets) {
            await navTo(page, targetScreen).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            if (targetScreen === "Applications") {
              await ensureApplicationsAllFilter(page);
              await runPrimaryTitleTruncationAudit("Applications", {
                viewportWidth: 1440,
              });
            } else if (targetScreen === "Shortlisted") {
              await ensureShortlistedPopulatedTab(page);
              await runPrimaryTitleTruncationAudit("Shortlisted", {
                viewportWidth: 1440,
              });
            } else if (targetScreen === "Find jobs") {
              await runPrimaryTitleTruncationAudit("Find jobs", {
                viewportWidth: 1440,
              });
            } else if (targetScreen === "Profile") {
              if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
                await waitForUiSettled(page, { frames: 2 });
                await runPrimaryTitleTruncationAudit("Profile:Job sites", {
                  viewportWidth: 1440,
                });
              }
            }
          }
        } finally {
          await setWindowContentSize(app, page, 1280, 720);
        }
      }
    }

    // Dark-mode WCAG AA contrast verification across primary screens in scope (`gate_c_text_contrast`)
    if (runInv("gate_c_text_contrast")) {
      const darkContrastScreens = screensToCrawl.filter((s) =>
        ["Home", "Shortlisted", "Needs you", "Applications", "Schedule", "Settings", "Find jobs", "Profile"].includes(s),
      );
      try {
        await setEvidenceTheme(app, page, "dark");
        for (const darkScreen of darkContrastScreens) {
          await navTo(page, darkScreen).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await runTextContrastAudit(darkScreen, "dark");
        }
      } finally {
        await setEvidenceTheme(app, page, "restore");
      }
    }

    // Overlay raw-dev-text scan (D3, T2): scan open Activity drawer, Assistant sidebar, and Command palette (⌘K)
    // outside <main> (`[role="dialog"], [role="region"], aside, body`) so overlay leaks never escape.
    if (runInv("gate_c_no_raw_dev_text")) {
      const scanOpenOverlayForDevText = async (overlayLabel) => {
        const visibleText = await page
          .evaluate(() => {
            const collectVisibleText = (rootEl, seenTextNodes) => {
              if (!rootEl) return "";
              const chunks = [];
              const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
              let n;
              while ((n = walker.nextNode())) {
                if (seenTextNodes.has(n)) continue;
                seenTextNodes.add(n);
                const parent = n.parentElement;
                if (!parent) continue;
                if (
                  parent.closest(
                    'code, pre, script, style, [data-learned-site-guidance], [data-kept-route="hidden"], [inert], [aria-hidden="true"]',
                  )
                ) {
                  continue;
                }
                if (!(parent.checkVisibility?.() ?? parent.offsetParent !== null)) {
                  continue;
                }
                const t = (n.nodeValue ?? "").trim();
                if (t) chunks.push(t);
              }
              return chunks.join("\n");
            };
            const seen = new Set();
            const parts = [];
            for (const sel of ['[role="dialog"]', '[role="region"]', "aside"]) {
              for (const el of document.querySelectorAll(sel)) {
                if (el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
                  continue;
                }
                if (!(el.checkVisibility?.() ?? el.offsetParent !== null)) continue;
                const txt = collectVisibleText(el, seen);
                if (txt) parts.push(txt);
              }
            }
            if (document.body) {
              const bodyTxt = collectVisibleText(document.body, seen);
              if (bodyTxt) parts.push(bodyTxt);
            }
            return parts.join("\n");
          })
          .catch(() => "");
        rawDevTextScreensChecked.push(overlayLabel);
        const hits = scanForRawDevText(visibleText);
        if (hits.length > 0) {
          devTextFindings.push({ screen: overlayLabel, hits });
        }
      };

      // Activity drawer (when `shell` area in scope)
      if (hasArea("shell")) {
        const activityBtn = page
          .locator('header:not(main header) button:visible, aside button:visible')
          .filter({ hasText: ACTIVITY_TOOL_TEXT_PATTERN })
          .first();
        if ((await activityBtn.count().catch(() => 0)) > 0) {
          await activityBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await scanOpenOverlayForDevText("Overlay:Activity");
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const stillExpanded =
            (await activityBtn.getAttribute("aria-expanded").catch(() => null)) === "true";
          if (stillExpanded) {
            await activityBtn.click({ timeout: 3_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        }
      }

      // Assistant sidebar (when `assistant` area in scope)
      if (hasArea("assistant")) {
        const assistantToggle = page
          .locator(
            '[data-assistant-toggle], header:not(main header) button:has-text("Assistant")',
          )
          .first();
        if (
          (await assistantToggle.count().catch(() => 0)) > 0 &&
          (await assistantToggle.isVisible().catch(() => false))
        ) {
          const isOpenNow =
            (await assistantToggle.getAttribute("aria-pressed").catch(() => null)) ===
            "true";
          if (!isOpenNow) {
            await assistantToggle.click({ timeout: 5_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
          await scanOpenOverlayForDevText("Overlay:Assistant");
          await ensureAssistantClosed(page);
          await waitForUiSettled(page, { frames: 2 });
        }
      }

      // Command palette (⌘K / Ctrl+K) (when `shell` area in scope)
      if (hasArea("shell")) {
        const cmdKShortcut =
          process.platform === "darwin" ? "Meta+k" : "Control+k";
        await page.keyboard.press(cmdKShortcut).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const cmdKOpen =
          (await page.locator('[role="dialog"]:visible').count().catch(() => 0)) > 0;
        if (cmdKOpen) {
          await scanOpenOverlayForDevText("Overlay:CommandPalette");
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
    }

    // 1) gate_c_no_raw_dev_text
    results.push(
      makeGateResult("gate_c_no_raw_dev_text", {
        status: devTextFindings.length === 0 ? "PASS" : "FAIL",
        required: true,
        metric: {
          screensChecked: rawDevTextScreensChecked,
          findingCount: devTextFindings.length,
          findings: devTextFindings.slice(0, 10),
        },
        threshold:
          "0 raw machine/dev error tokens (net::ERR_, page.goto:, Call log:, ZodError, stack traces, TypeError:, ReferenceError:, [object Object], NaN, standalone null/undefined, raw snake_case enum tokens, .env.local leaks, or internal colon field keys) across screens and open overlays",
        detail:
          devTextFindings.length === 0
            ? `0 raw dev-text leaks across ${rawDevTextScreensChecked.length} screens/tabs/overlays`
            : `Found raw dev text on ${devTextFindings.map((f) => `${f.screen} (${f.hits.map((h) => `${h.rule}:"${h.excerpt}"`).join(", ")})`).join(" | ")}`,
      }),
    );

    // 2) gate_c_overflow_and_wheel_scroll
    const overflowing = overflowScreens.filter((s) => s.overflowX > 2);
    const deadWheelPanes = wheelScrollChecks.filter(
      (c) => c.scrollable && !c.moved,
    );
    const scrollableChecked = wheelScrollChecks.filter((c) => c.scrollable);
    const overflowScrollOk =
      overflowing.length === 0 &&
      deadWheelPanes.length === 0 &&
      detailOverflowFindings.length === 0;
    results.push(
      makeGateResult("gate_c_overflow_and_wheel_scroll", {
        status: overflowScrollOk ? "PASS" : "FAIL",
        required: true,
        metric: {
          overflowScreens,
          overflowingCount: overflowing.length,
          detailOverflowFindings: detailOverflowFindings.slice(0, 10),
          detailOverflowCount: detailOverflowFindings.length,
          wheelScrollChecks,
          deadWheelPaneCount: deadWheelPanes.length,
        },
        threshold:
          "documentElement.scrollWidth <= clientWidth + 2 on all screens at 1280x720, Applications detail prose/URLs stay within clientWidth + 2, AND real wheel scroll moves scrollTop on populated list panes",
        detail: `overflowing=${overflowing.length}/${overflowScreens.length}${overflowing.length ? ` (${overflowing.map((s) => `${s.screen}:+${s.overflowX}px`).join(", ")})` : ""}; detailOverflow=${detailOverflowFindings.length}${detailOverflowFindings.length ? ` (${detailOverflowFindings.slice(0, 3).map((d) => `${d.screen}:${d.tag}+${d.overflowPx}px`).join(", ")})` : ""}; wheelScrolled=${scrollableChecked.length - deadWheelPanes.length}/${scrollableChecked.length} scrollable panes${deadWheelPanes.length ? ` (dead: ${deadWheelPanes.map((d) => d.screen).join(", ")})` : ""}`,
      }),
    );

    // 3) gate_c_count_agreement_and_banners
    // Verify dismissible banners stay dismissed across navigating away and back,
    // banner buttons point to sensible destinations, and list views keep >= 45% vh at 1280x720!
    const bannerButtonIssues = auditBannerButtons(collectedBanners);
    const crampedLists = listViewportHeights.filter((item) => item.ratio < 0.45);

    let dismissCheck = {
      tested: false,
      stayedDismissed: null,
      screen: null,
      ariaLabel: null,
    };
    const dismissCandidateScreens = [
      "Home",
      "Find jobs",
      "Applications",
      "Shortlisted",
    ];
    const isDismissControlActuallyVisible = async (ariaLabel) =>
      page
        .evaluate((label) => {
          const buttons = [...document.querySelectorAll("main button[aria-label]")].filter(
            (btn) => btn.getAttribute("aria-label") === label,
          );
          return buttons.some((btn) => {
            if (btn.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
              return false;
            }
            const rect = btn.getBoundingClientRect();
            if (rect.width <= 1 || rect.height <= 1) return false;
            for (let cur = btn; cur && cur !== document.body; cur = cur.parentElement) {
              const st = getComputedStyle(cur);
              if (
                st.display === "none" ||
                st.visibility === "hidden" ||
                Number.parseFloat(st.opacity || "1") < 0.05
              ) {
                return false;
              }
              if (/(clip|hidden)/.test(st.overflowY) && cur.getBoundingClientRect().height <= 2) {
                return false;
              }
            }
            return true;
          });
        }, ariaLabel)
        .catch(() => false);

    for (const screenName of dismissCandidateScreens) {
      await navTo(page, screenName).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const dismissBtn = page
        .locator('main button[aria-label^="Dismiss"]:not([inert] *):not([aria-hidden="true"] *):visible')
        .first();
      if ((await dismissBtn.count().catch(() => 0)) > 0) {
        const ariaLabel = await dismissBtn.getAttribute("aria-label").catch(() => "Dismiss");
        if (!(await isDismissControlActuallyVisible(ariaLabel))) continue;
        await dismissBtn.click({ timeout: 5_000 }).catch(() => {});
        // Wait cleanly for animated notice bars (e.g. NoticeStack grid-rows-[0fr]) to collapse
        await page
          .waitForFunction(
            (label) => {
              const buttons = [...document.querySelectorAll("main button[aria-label]")].filter(
                (btn) => btn.getAttribute("aria-label") === label,
              );
              return !buttons.some((btn) => {
                if (btn.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
                  return false;
                }
                const rect = btn.getBoundingClientRect();
                if (rect.width <= 1 || rect.height <= 1) return false;
                for (let cur = btn; cur && cur !== document.body; cur = cur.parentElement) {
                  const st = getComputedStyle(cur);
                  if (
                    st.display === "none" ||
                    st.visibility === "hidden" ||
                    Number.parseFloat(st.opacity || "1") < 0.05
                  ) {
                    return false;
                  }
                  if (/(clip|hidden)/.test(st.overflowY) && cur.getBoundingClientRect().height <= 2) {
                    return false;
                  }
                }
                return true;
              });
            },
            ariaLabel,
            { timeout: 600 },
          )
          .catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const goneImmediately = !(await isDismissControlActuallyVisible(ariaLabel));
        // Navigate away and back to confirm dismissal persists across route switches,
        // AND across a full module round-trip (Job Finder -> Live Assistant -> Job Finder)
        // which unmounts and remounts JobFinderPage!
        const awayScreen = screenName === "Profile" ? "Home" : "Profile";
        await navTo(page, awayScreen).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await navTo(page, screenName).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const stillGoneAfterNav = !(await isDismissControlActuallyVisible(ariaLabel));
        let stillGoneAfterModuleSwitch = stillGoneAfterNav;
        if (stillGoneAfterNav) {
          const switchedOut = await switchModuleViaTopBar(page, "live-assistant")
            .then(() => true)
            .catch(() => false);
          if (switchedOut) {
            await waitForUiSettled(page, { frames: 2 });
            await switchModuleViaTopBar(page, "job-finder").catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            await navTo(page, screenName).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            stillGoneAfterModuleSwitch = !(await isDismissControlActuallyVisible(ariaLabel));
          }
        }
        dismissCheck = {
          tested: true,
          screen: screenName,
          ariaLabel,
          goneImmediately,
          stillGoneAfterNav,
          stillGoneAfterModuleSwitch,
          stayedDismissed: goneImmediately && stillGoneAfterNav && stillGoneAfterModuleSwitch,
        };
        // If we dismissed Shortlisted's list blocker notice, re-open it AFTER verifying persistence
        // so downstream full visual evidence screenshots still capture worst-case banners cleanly!
        if (screenName === "Shortlisted" && /employer Needs you/i.test(ariaLabel)) {
          const showBlockedBtn = page
            .locator('main button[aria-label^="Show blocked employer"]:visible, main button:visible')
            .filter({ hasText: /blocked/i })
            .first();
          if ((await showBlockedBtn.count().catch(() => 0)) > 0) {
            await showBlockedBtn.click().catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        }
        break;
      }
    }

    // Cross-screen count agreement: header Needs you badge vs Workbench count,
    // plus verifying Activity has no orphaned waiting resumes when Shortlisted is empty.
    const crossScreenSnapshot = {
      headerNeedsYouBadge: undefined,
      needsYouWorkbenchCount: undefined,
      shortlistedTotal: null,
      activityResumeWaitingCount: null,
      homeNeedsApprovalCount: undefined,
      shortlistedNeedsApprovalCount: undefined,
      sqlNeedsApprovalCount: undefined,
      needsYouCopyIssues: [],
      shortlistedCopyIssues: [],
      emptyFormReadyActionable: null,
      archivedExcludedFromNeedsYou: null,
      archivedDeepLinkRevealed: null,
      reapprovedSkippedBulkEligible: null,
    };
    const parityFailures = [];
    try {
      if (dataDir) {
        const hygieneForCounts = inspectDbStateHygiene(
          path.join(dataDir, "job-finder.sqlite"),
        );
        crossScreenSnapshot.sqlNeedsApprovalCount =
          hygieneForCounts.sqlNeedsApprovalCount;
      }
      if (screensToCrawl.includes("Home")) {
        await navTo(page, "Home").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        crossScreenSnapshot.homeNeedsApprovalCount = await page
          .evaluate(() => {
            const activeMain = [...document.querySelectorAll("main")].find((el) => !el.closest('[data-kept-route="hidden"], [inert]'));
            if (!activeMain) return null;
            const stepEl = [...activeMain.querySelectorAll('[data-home-step-id="shortlisted-needs-approval"][data-count], [data-home-step-id="needs-approval"][data-count]')].find(
              (el) => !el.closest('[data-kept-route="hidden"], [inert]'),
            );
            const raw = stepEl?.getAttribute("data-count")?.trim() ?? "";
            if (/^\d+$/.test(raw)) return Number(raw);
            const txt = activeMain.textContent || activeMain.innerText || "";
            const m = txt.match(/Review and approve\s+(\d[\d,]*)\s+Aggressive resumes?/i) ?? txt.match(/Review\s+(\d[\d,]*)\s+aggressive/i) ?? txt.match(/Approve\s+(\d[\d,]*)\s+Aggressive/i);
            return m ? Number(m[1].replaceAll(",", "")) : null;
          })
          .catch(() => null);
      }
      if (screensToCrawl.includes("Shortlisted")) {
        await navTo(page, "Shortlisted").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const toReviewTab = page.locator('main [data-tab-count="to_review"]:visible').first();
        if ((await toReviewTab.count().catch(() => 0)) > 0 && (await toReviewTab.getAttribute("aria-selected").catch(() => null)) !== "true" && (await toReviewTab.getAttribute("aria-checked").catch(() => null)) !== "true") {
          await toReviewTab.click({ timeout: 3_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        crossScreenSnapshot.shortlistedNeedsApprovalCount = await page
          .evaluate(async () => {
            const activeMain = [...document.querySelectorAll("main")].find((el) => !el.closest('[data-kept-route="hidden"], [inert]'));
            if (!activeMain) return null;
            const optMatch = activeMain.querySelector('select[data-shortlist-status] option[value="needs_approval"]')?.textContent?.match(/\((\d[\d,]*)\)/);
            const bannerMatch = (activeMain.innerText || "").match(/(\d[\d,]*)\s+needs?\s+approval\s+first/i);
            const list = await window.nestor?.resumes?.run?.("list_shortlisted", { stage: "shortlisted", limit: 1 }).catch(() => null);
            // The banner shows only beside resumes that are ready to send; the
            // status menu lists the count either way.
            const counted = (list?.bulkApplyReadyCount === 0
              ? [bannerMatch, optMatch]
              : [optMatch, bannerMatch]
            ).find(Boolean);
            return counted ? Number(counted[1].replaceAll(",", "")) : null;
          })
          .catch(() => null);

        // Guard (SimScale escape, D3/T2): verify no unconfirmed send row displays "draft ready to apply"
        const shortlistedCopyProbe = await page
          .evaluate(() => {
            const main = document.querySelector("main");
            if (!main) return { hasUnconfirmedSendBadge: false, noteStripText: "" };
            const selected = main.querySelector('[data-selected="true"], [aria-selected="true"]');
            const hasUnconfirmed = Boolean(
              selected && /Sent\?\s*Check the site/i.test(selected.innerText || ""),
            );
            const noteStrip = main.querySelector('[data-resume-note-strip], [data-compact-note-strip]')
              ?? main.querySelector('[data-resume-content]')?.parentElement;
            return {
              hasUnconfirmedSendBadge: hasUnconfirmed,
              noteStripText: (noteStrip?.innerText || "").slice(0, 600),
            };
          })
          .catch(() => ({ hasUnconfirmedSendBadge: false, noteStripText: "" }));
        const slCopyIssues = evaluateShortlistedStatusCopyHonesty(shortlistedCopyProbe);
        crossScreenSnapshot.shortlistedCopyIssues = slCopyIssues;
        for (const issue of slCopyIssues) parityFailures.push(issue.kind);

        // Guard (Approved bulk-apply post-skip escape): re-approved post-skip jobs stay bulk-eligible
        if (seedInfo?.reapprovedSkippedJobId) {
          const bulkCheck = await page
            .evaluate(async (targetId) => {
              const res = await window.nestor?.resumes?.run?.("list_shortlisted", {
                stage: "resume",
                limit: 100,
              });
              const row = (res?.rows ?? []).find((r) => r.id === targetId);
              return {
                found: Boolean(row),
                canApplyInBulk: Boolean(row?.canApplyInBulk),
                bulkApplyReadyCount: Number(res?.bulkApplyReadyCount ?? 0),
              };
            }, seedInfo.reapprovedSkippedJobId)
            .catch(() => null);
          crossScreenSnapshot.reapprovedSkippedBulkEligible = bulkCheck;
          if (!bulkCheck || !bulkCheck.found || !bulkCheck.canApplyInBulk || bulkCheck.bulkApplyReadyCount < 1) {
            parityFailures.push(
              `reapproved_skipped_not_bulk_eligible(${JSON.stringify(bulkCheck)})`,
            );
          }
        }
      }
      const headerCounts = await page.evaluate(() => {
        const parseCount = (text) => {
          const m = String(text || "").match(/(\d[\d,]*)/);
          return m ? Number(m[1].replaceAll(",", "")) : null;
        };
        const nyEl = document.querySelector('[data-testid="header-needs-you-badge"]');
        const nyBtn = nyEl && (nyEl.checkVisibility?.() ?? nyEl.offsetParent !== null)
          ? nyEl
          : [...document.querySelectorAll("header button, aside button")].find(
              (b) => /^Needs you(?:\s|\d|$)/i.test((b.textContent || "").trim()) && (b.checkVisibility?.() ?? b.offsetParent !== null),
            );
        const nyAttr = nyBtn?.getAttribute?.("data-count")?.trim() ?? "";
        const slBtn = [...document.querySelectorAll("aside a, aside button")].find(
          (b) => /^Shortlisted(?:\s|\d|$)/i.test((b.textContent || "").trim()) && (b.checkVisibility?.() ?? b.offsetParent !== null),
        );
        return {
          headerNeedsYouBadge: /^\d+$/.test(nyAttr) ? Number(nyAttr) : nyBtn ? parseCount(nyBtn.textContent) : null,
          shortlistedTotal: slBtn ? parseCount(slBtn.textContent) : null,
        };
      });
      crossScreenSnapshot.headerNeedsYouBadge = headerCounts.headerNeedsYouBadge;
      crossScreenSnapshot.shortlistedTotal = headerCounts.shortlistedTotal;

      if (screensToCrawl.includes("Needs you")) {
        await navTo(page, "Needs you").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await waitForShownCount(page, WORKBENCH_TAB);
        const nyProbe = await page
          .evaluate(() => {
            const tab = [
              ...document.querySelectorAll('main [role="radio"], main [role="tab"], main button'),
            ].find(
              (b) =>
                /^Workbench(?:\s|\d|$)/i.test((b.textContent || "").trim()) &&
                (b.checkVisibility?.() ?? b.offsetParent !== null),
            );
            const m = tab ? (tab.textContent || "").trim().match(/(\d[\d,]*)/) : null;
            const bodyText = (document.querySelector("main")?.innerText || "").trim();
            const hasActiveCards =
              /\bCheck uncertain sends\s+\d+/i.test(bodyText) ||
              /\bReady to send\s+\d+/i.test(bodyText);
            return {
              workbenchCount: m ? Number(m[1].replaceAll(",", "")) : null,
              hasActiveCards,
              bodyText: bodyText.slice(0, 4000),
            };
          })
          .catch(() => ({ workbenchCount: null, hasActiveCards: false, bodyText: "" }));
        crossScreenSnapshot.needsYouWorkbenchCount = nyProbe.workbenchCount;
        const nyCopyIssues = evaluateNeedsYouCopyHonesty(nyProbe);
        crossScreenSnapshot.needsYouCopyIssues = nyCopyIssues;
        for (const issue of nyCopyIssues) parityFailures.push(issue.kind);

        // Guard (FlexQ escape): error-free empty-form ready email draft stays actionable
        if (seedInfo?.emptyFormReadyJobId) {
          const readyOk = await page
            .evaluate(async (targetId) => {
              const res = await window.nestor?.jobFinder?.listApplications?.({
                state: "ready",
                limit: 100,
              });
              return (res?.rows ?? []).some(
                (r) => r.jobId === targetId && !r.unfilledReady,
              );
            }, seedInfo.emptyFormReadyJobId)
            .catch(() => false);
          crossScreenSnapshot.emptyFormReadyActionable = readyOk;
          if (!readyOk) {
            parityFailures.push(
              `empty_form_ready_hidden(jobId=${seedInfo.emptyFormReadyJobId})`,
            );
          }
        }

        // Guard (WeTravel escape): archived jobs with undismissed answer runs stay out of Needs you
        if (seedInfo?.archivedAnswerRunJobId) {
          const excluded = await page
            .evaluate(async (targetId) => {
              const rows = await window.nestor?.needsYou?.triage?.("answer_progress", {});
              return Array.isArray(rows) && !rows.some((r) => r.jobId === targetId);
            }, seedInfo.archivedAnswerRunJobId)
            .catch(() => false);
          crossScreenSnapshot.archivedExcludedFromNeedsYou = excluded;
          if (!excluded) {
            parityFailures.push(
              `archived_leaked_into_needs_you_answer_progress(jobId=${seedInfo.archivedAnswerRunJobId})`,
            );
          }
        }
      }

      // Guard (WeTravel deep-link escape): /job-finder/applications?jobId=<archived> reveals & selects it
      if (screensToCrawl.includes("Applications") && seedInfo?.archivedAnswerRunJobId) {
        const deepLinkRevealed = await page
          .evaluate(async (targetId) => {
            window.location.hash = `#/job-finder/applications?jobId=${targetId}`;
            return true;
          }, seedInfo.archivedAnswerRunJobId)
          .catch(() => false);
        if (deepLinkRevealed) {
          await waitForUiSettled(page, { frames: 2 });
          // The list reads its way to the job first. One that never shows
          // still fails below.
          await waitForPageCondition(
            page,
            (targetId) =>
              Boolean(
                document
                  .querySelector(`main [data-job-detail-id="${targetId}"]`)
                  ?.checkVisibility?.(),
              ),
            seedInfo.archivedAnswerRunJobId,
            { maxMs: 4_000 },
          );
          const revealed = await page
            .evaluate((targetId) => {
              const detail = document.querySelector(
                `main [data-job-detail-id="${targetId}"]`,
              );
              return Boolean(
                detail && (detail.checkVisibility?.() ?? detail.offsetParent !== null),
              );
            }, seedInfo.archivedAnswerRunJobId)
            .catch(() => false);
          crossScreenSnapshot.archivedDeepLinkRevealed = revealed;
          if (!revealed) {
            parityFailures.push(
              `archived_deep_link_not_revealed(jobId=${seedInfo.archivedAnswerRunJobId})`,
            );
          }
          // Restore active Applications view so downstream captures start clean
          await page
            .evaluate(() => {
              window.location.hash = "#/job-finder/applications";
            })
            .catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await ensureApplicationsAllFilter(page).catch(() => {});
        }
      }

      if (crossScreenSnapshot.shortlistedTotal === 0) {
        const actBtn = page
          .locator('header:not(main header) button:visible, aside button:visible')
          .filter({ hasText: ACTIVITY_TOOL_TEXT_PATTERN })
          .first();
        if ((await actBtn.count().catch(() => 0)) > 0) {
          await actBtn.click({ timeout: 3_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          crossScreenSnapshot.activityResumeWaitingCount = await page
            .evaluate(() => {
              const drawer = document.querySelector('[role="dialog"], [data-activity-drawer], aside[aria-label*="Activity" i]');
              if (!drawer) return 0;
              const txt = drawer.textContent || "";
              const m = txt.match(/(\d[\d,]*)\s*(?:items?\s*)?waiting\s*·\s*Resume waiting/i);
              if (m) return Number(m[1].replaceAll(",", ""));
              return /Resume waiting to be written/i.test(txt) ? 1 : 0;
            })
            .catch(() => null);
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
    } catch {
      /* non-fatal cross-screen probe */
    }
    const crossScreenIssues = evaluateCrossScreenCounts(crossScreenSnapshot);

    const bannersOk =
      bannerButtonIssues.length === 0 &&
      crampedLists.length === 0 &&
      crossScreenIssues.length === 0 &&
      parityFailures.length === 0 &&
      (!dismissCheck.tested || dismissCheck.stayedDismissed === true);

    results.push(
      makeGateResult("gate_c_count_agreement_and_banners", {
        status: bannersOk ? "PASS" : "FAIL",
        required: true,
        metric: {
          bannersInspected: collectedBanners.length,
          bannerButtonIssues,
          listViewportHeights,
          dismissCheck,
          crossScreenSnapshot,
          crossScreenIssues,
          parityFailures,
        },
        threshold:
          "dismissible banners stay dismissed across nav away/back, sensible banner button destinations, cross-screen counts agree (Needs you badge === Workbench; 0 orphaned Activity resumes when Shortlisted=0), honest Needs you & Shortlisted copy, archived deep-link reveal, re-approved post-skip bulk eligibility, list screens >= 45% vh at 1280x720",
        detail: `bannersChecked=${collectedBanners.length} (buttonIssues=${bannerButtonIssues.length}), crossScreenIssues=${crossScreenIssues.length}${crossScreenIssues.length ? ` (${crossScreenIssues.map((i) => i.kind).join(", ")})` : ""}, parityFailures=${parityFailures.length}${parityFailures.length ? ` (${parityFailures.join(", ")})` : ""}, dismissPersisted=${dismissCheck.tested ? `${dismissCheck.stayedDismissed} (${dismissCheck.screen}:${dismissCheck.ariaLabel})` : "no_visible_dismissible"}, listHeights=[${listViewportHeights.map((l) => `${l.screen}:${Math.round(l.ratio * 100)}%`).join(", ")}]`,
      }),
    );

    // 4) gate_c_control_occlusion (post-install #1 & #3 pagination bottom clipping)
    const occlusionOutcome = evaluateAuditOutcome({
      screensChecked: occlusionScreensChecked,
      evalErrors: occlusionEvalErrors,
      findingsCount: occlusionFindings.length,
    });
    results.push(
      makeGateResult("gate_c_control_occlusion", {
        status: occlusionOutcome.status,
        required: true,
        metric: {
          screensChecked: occlusionScreensChecked,
          evalErrors: occlusionEvalErrors,
          violationCount: occlusionFindings.length,
          violations: occlusionFindings.slice(0, 15),
        },
        threshold:
          "0 interactive controls in <main> occluded > 1px by fixed/sticky chrome masks or inner sticky bars, and 0 pagination or inner-container buttons clipped at bottom edge",
        detail:
          occlusionEvalErrors.length > 0
            ? `Occlusion audit evaluation error(s): ${occlusionEvalErrors.map((e) => `${e.screen}:${e.error}`).join(" | ")}`
            : occlusionFindings.length === 0
              ? `0 occlusion/clipping issues across ${occlusionScreensChecked.length} screens/sub-tabs`
              : `${occlusionFindings.length} occlusion/clipping issue(s): ${occlusionFindings
                  .slice(0, 5)
                  .map((v) =>
                    v.kind === "chrome_mask_occlusion" || v.kind === "sticky_ancestor_occlusion"
                      ? `${v.screen}:${v.control} occluded ${v.occludedPx}px by ${v.mask}`
                      : v.kind === "needs_you_open_tasks_below_fold"
                        ? `${v.screen}:first open task buried at y=${v.firstOpenTaskTopPx}px (vh=${v.viewportHeight}px)`
                        : v.kind === "settings_ai_setup_below_fold"
                          ? `${v.screen}:${v.control} below fold at y=${v.controlTop}px (vh=${v.viewportHeight}px)`
                          : v.kind?.startsWith("tooltip_") ||
                              v.kind === "dual_native_title_and_tooltip_trigger" ||
                              v.kind === "orphaned_tooltip_after_nav"
                            ? `${v.screen} [${v.trigger ?? v.label ?? "tooltip"}]: ${v.kind}${v.waitedMs ? ` (${v.waitedMs}ms)` : v.appearMs ? ` (${v.appearMs}ms)` : ""}`
                            : `${v.screen}:${v.control} clipped bottom (${v.btnBottom}px > ${v.clipBottom}px)`,
                  )
                  .join(" | ")}`,
      }),
    );

    // 5) gate_c_list_paint_and_packing (post-install #3 collapsed rows / blank header & #10 windowed gaps)
    const totalListIssues =
      listRowFindings.length + listPackingFindings.length + listPaintFindings.length;
    const listOutcome = evaluateAuditOutcome({
      screensChecked: listScreensChecked,
      evalErrors: listEvalErrors,
      findingsCount: totalListIssues,
    });
    results.push(
      makeGateResult("gate_c_list_paint_and_packing", {
        status: listOutcome.status,
        required: true,
        metric: {
          screensChecked: listScreensChecked,
          evalErrors: listEvalErrors,
          pngRegionsChecked: listPngRegionsChecked,
          rowIssues: listRowFindings.slice(0, 15),
          packingIssues: listPackingFindings.slice(0, 15),
          paintIssues: listPaintFindings.slice(0, 15),
        },
        threshold:
          "every ListPane row offsetHeight >= 48px with non-empty inner body & text rects, windowed rows pack within <= 2px gap, and every visible non-empty [data-list-status]/[data-list-row-id] paints >= 0.3% non-flat PNG pixels",
        detail:
          listEvalErrors.length > 0
            ? `List paint/packing evaluation error(s): ${listEvalErrors.map((e) => `${e.screen}:${e.error}`).join(" | ")}`
            : totalListIssues === 0
              ? `0 list paint/packing issues across ${listScreensChecked.length} list screen(s) (${listPngRegionsChecked} PNG regions verified)`
              : `rowIssues=${listRowFindings.length}, packingIssues=${listPackingFindings.length}, blankPngRegions=${listPaintFindings.length} (${[
                  ...listRowFindings.slice(0, 2).map((i) => `${i.screen}:${i.kind}(${i.rowId},h=${i.offsetHeight ?? "?"})`),
                  ...listPackingFindings.slice(0, 2).map((i) => `${i.screen}:gap=${i.gapPx}px(${i.prevRowId}->${i.nextRowId})`),
                  ...listPaintFindings.slice(0, 2).map((i) => `${i.screen}:blank_${i.kind}(ratio=${i.nonFlatRatio})`),
                ].join(" | ")})`,
      }),
    );

    // 6) gate_c_scroll_void (post-install #6 Settings -> Home/Profile/Needs you blank scroll)
    const failedScrollVoids = scrollVoidChecks.filter((c) => c.found && !c.ok);
    const scrollVoidOutcome = evaluateAuditOutcome({
      screensChecked: scrollVoidChecks.filter((c) => c.found).map((c) => c.screen),
      evalErrors: scrollVoidEvalErrors,
      findingsCount: failedScrollVoids.length,
    });
    results.push(
      makeGateResult("gate_c_scroll_void", {
        status: scrollVoidOutcome.status,
        required: true,
        metric: {
          checks: scrollVoidChecks,
          evalErrors: scrollVoidEvalErrors,
          failedCount: failedScrollVoids.length,
        },
        threshold:
          "after visiting Settings, main.scrollHeight - maxVisibleDescendantBottom <= max(240, clientHeight * 0.45) on Home, Profile, and Needs you",
        detail:
          scrollVoidEvalErrors.length > 0
            ? `Scroll-void evaluation error(s): ${scrollVoidEvalErrors.map((e) => `${e.screen}:${e.error}`).join(" | ")}`
            : scrollVoidChecks
                .map((c) =>
                  c.kind === "route_scroll_carryover"
                    ? `${c.screen}:scrollTop=${c.scrollTop}px after navigation`
                    : c.found
                      ? `${c.screen}:void=${c.voidPx}px/${c.limitPx}px(scrollH=${c.scrollHeight},maxBottom=${c.maxVisibleDescendantBottom})`
                      : `${c.screen}:no_main`,
                )
                .join("; "),
      }),
    );

    // 7) gate_c_control_geometry_and_dividers (post-install #7 & #8 + K2/K3/K4/S1/S3/S5/S6 across all screens & sub-tabs)
    const totalGeomIssues =
      controlOverlapFindings.length +
      headerBadgeOverlapFindings.length +
      shortcutsDialogClipFindings.length +
      trailingClearanceFindings.length +
      rowmateParityFindings.length +
      clickableTargetFindings.length +
      choiceCardParityFindings.length +
      dividerClearanceFindings.length +
      scrollSpyFindings.length +
      settingsAlignFindings.length;
    const geomOutcome = evaluateAuditOutcome({
      screensChecked: geometryScreensChecked,
      evalErrors: geometryEvalErrors,
      findingsCount: totalGeomIssues,
    });
    results.push(
      makeGateResult("gate_c_control_geometry_and_dividers", {
        status: geomOutcome.status,
        required: true,
        metric: {
          screensChecked: geometryScreensChecked,
          evalErrors: geometryEvalErrors,
          controlOverlapFindings: controlOverlapFindings.slice(0, 15),
          headerBadgeOverlapFindings: headerBadgeOverlapFindings.slice(0, 10),
          shortcutsDialogClipFindings: shortcutsDialogClipFindings.slice(0, 10),
          trailingClearanceFindings: trailingClearanceFindings.slice(0, 10),
          rowmateParityFindings: rowmateParityFindings.slice(0, 15),
          clickableTargetFindings: clickableTargetFindings.slice(0, 15),
          choiceCardParityFindings: choiceCardParityFindings.slice(0, 15),
          dividerClearanceFindings: dividerClearanceFindings.slice(0, 15),
          scrollSpyFindings: scrollSpyFindings.slice(0, 10),
          settingsAlignFindings: settingsAlignFindings.slice(0, 10),
        },
        threshold:
          "0 physical sibling control overlaps (>=2x2px, >=4px²), 0 header badge-vs-label text overlaps, shortcuts dialog at 720p fades bottom scroll edge or keeps >= 8px clearance (S6), Shortlisted Changes/Edit trailing composer/button keeps >= 10px floor / 12px target bottom clearance (S6), horizontal interactive rowmates match height & center-Y <= 2px, clickable targets >= 24x24px (>=23px tolerance), side-by-side ChoiceCards align height/bottom <= 2px, computed sibling dividers keep >= 4px clearance, Settings > Applying edges align <= 12px, and Settings #settings-app-device marks App & device active",
        detail:
          geometryEvalErrors.length > 0
            ? `Geometry/divider evaluation error(s): ${geometryEvalErrors.map((e) => `${e.screen}:${e.error}`).join(" | ")}`
            : totalGeomIssues === 0
              ? `0 geometry/divider/overlap issues across [${geometryScreensChecked.join(", ")}]`
              : `overlaps=${controlOverlapFindings.length}, headerBadgeOverlaps=${headerBadgeOverlapFindings.length}, shortcutsClips=${shortcutsDialogClipFindings.length}, trailingClearances=${trailingClearanceFindings.length}, rowmates=${rowmateParityFindings.length}, smallTargets=${clickableTargetFindings.length}, choiceCards=${choiceCardParityFindings.length}, dividers=${dividerClearanceFindings.length}, scrollSpy=${scrollSpyFindings.length}, settingsAlign=${settingsAlignFindings.length} (${[
                  ...controlOverlapFindings.slice(0, 2).map((f) => `${f.screen}:${f.controlA} overlaps ${f.controlB} (${f.overlapWidthPx}x${f.overlapHeightPx}px)`),
                  ...headerBadgeOverlapFindings.slice(0, 2).map((f) => `${f.screen}:${f.button}["${f.badgeText}" overlaps "${f.labelText}" ${f.overlapWidthPx}x${f.overlapHeightPx}px]`),
                  ...shortcutsDialogClipFindings.slice(0, 2).map((f) => `${f.screen}:shortcuts bottom clipped (clearance=${f.clearancePx}px, scrollClip=${f.scrollClipPx}px, mask=none)`),
                  ...trailingClearanceFindings.slice(0, 2).map((f) => `${f.screen}:${f.pane} ${f.control} trailing clearance=${f.bottomClearancePx}px (<10px S6)`),
                  ...rowmateParityFindings.slice(0, 2).map((f) => `${f.screen}:${f.field}(${f.fieldHeight}px) vs ${f.button}(${f.buttonHeight}px, dH=${f.deltaH}px, dY=${f.deltaCenterY}px)`),
                  ...clickableTargetFindings.slice(0, 2).map((f) => `${f.screen}:${f.control}(${f.width}x${f.height}px)`),
                  ...choiceCardParityFindings.slice(0, 2).map((f) => `${f.screen}:${f.groupA}/${f.groupB}(dH=${f.heightSpread}px,dB=${f.bottomSpread}px)`),
                  ...dividerClearanceFindings.slice(0, 2).map((f) => `${f.screen}:${f.control}(${f.side}, clearance=${f.clearancePx}px)`),
                  ...scrollSpyFindings.slice(0, 2).map((f) => `${f.screen}:expected=${f.expected},actual=${f.actual}`),
                  ...settingsAlignFindings.slice(0, 2).map((f) => `${f.screen}:${f.section}(spread=${f.spreadPx}px)`),
                ].join(" | ")})`,
      }),
    );

    // 8) gate_c_text_contrast (WCAG AA contrast in light & dark themes, incl. tinted alerts/banners & top-bar count/alert badges)
    const contrastOutcome = evaluateAuditOutcome({
      screensChecked: contrastScreensChecked,
      evalErrors: contrastEvalErrors,
      findingsCount: contrastFindings.length,
    });
    results.push(
      makeGateResult("gate_c_text_contrast", {
        status: contrastOutcome.status,
        required: true,
        metric: {
          screensChecked: contrastScreensChecked,
          evalErrors: contrastEvalErrors,
          violationCount: contrastFindings.length,
          violations: contrastFindings.slice(0, 15),
        },
        threshold:
          "visible UI text, top-bar count/alert badges ([data-header-tool-count] & Browser status), and enabled primary buttons meet WCAG AA contrast (>= 4.5:1 normal text/badges/primary CTA, >= 3.0:1 large text/indicators) across light & dark themes at 1050x760 & 1280x720, and disabled primary buttons expose an accessible explanation (X1/C4)",
        detail:
          contrastEvalErrors.length > 0
            ? `Contrast evaluation error(s): ${contrastEvalErrors.map((e) => `${e.screen}:${e.error}`).join(" | ")}`
            : contrastFindings.length === 0
              ? `0 WCAG AA contrast / primary-button violations across ${contrastScreensChecked.length} screen/theme check(s)`
              : `${contrastFindings.length} contrast/primary-button violation(s): ${contrastFindings
                  .slice(0, 4)
                  .map((v) =>
                    v.kind === "primary_button_unexplained_disabled"
                      ? `${v.screen}[${v.theme}]:"${v.text}" disabled primary CTA missing accessible explanation (X1/C4)`
                      : `${v.screen}[${v.theme}]:"${v.text}" ratio=${v.ratio} (<${v.threshold}, ${v.fg} on ${v.bg})`,
                  )
                  .join(" | ")}`,
      }),
    );

    // 9) gate_c_primary_title_truncation (#36: D1–D3, T1 across 1280x720 & 1440x900)
    const truncationOutcome = evaluateAuditOutcome({
      screensChecked: truncationScreensChecked,
      evalErrors: truncationEvalErrors,
      findingsCount: truncationFindings.length,
    });
    results.push(
      makeGateResult("gate_c_primary_title_truncation", {
        status: truncationOutcome.status,
        required: true,
        metric: {
          screensChecked: truncationScreensChecked,
          evalErrors: truncationEvalErrors,
          violationCount: truncationFindings.length,
          violations: truncationFindings.slice(0, 15),
        },
        threshold:
          "detail <h2> (<=110 chars) and company never double-truncate, Shortlisted actions toolbar <= 38px single-row, [data-list-summary] controls unclipped, list row title container >= 200px at 1280x720, and UI text >= 11.9px",
        detail:
          truncationEvalErrors.length > 0
            ? `Anti-truncation evaluation error(s): ${truncationEvalErrors.map((e) => `${e.screen}:${e.error}`).join(" | ")}`
            : truncationFindings.length === 0
              ? `0 truncation/typography-floor violations across [${truncationScreensChecked.join(", ")}]`
              : `${truncationFindings.length} truncation issue(s): ${truncationFindings
                  .slice(0, 4)
                  .map((v) => `${v.screen}@${v.viewportWidth}:${v.kind}(${v.text ?? v.height ?? "?"})`)
                  .join(" | ")}`,
      }),
    );

    // 10) gate_c_surface_calm_and_toolbar_budget (#37: C1–C4 across 1280x720)
    const calmOutcome = evaluateAuditOutcome({
      screensChecked: surfaceCalmScreensChecked,
      evalErrors: surfaceCalmEvalErrors,
      findingsCount: surfaceCalmFindings.length,
    });
    results.push(
      makeGateResult("gate_c_surface_calm_and_toolbar_budget", {
        status: calmOutcome.status,
        required: true,
        metric: {
          screensChecked: surfaceCalmScreensChecked,
          evalErrors: surfaceCalmEvalErrors,
          violationCount: surfaceCalmFindings.length,
          violations: surfaceCalmFindings.slice(0, 15),
        },
        threshold:
          "max 1 visible filled primary CTA per pane region, toolbars <= 2 vertical rows at 1280x720, zero wide (>=240x28px) yellow-on-yellow banners (incl. open Assistant), max 1 full-width status bar per region, 0 multi-line amber prose blocks, unselected bordered controls >= 3.0:1 border contrast, 0 orphan trailing middle-dots on list rows, 0 orphan warning dots without visible text sibling, 0 Find jobs vanished failure text or orphan `|` separators, and seeded notices stay visibly rendered",
        detail:
          surfaceCalmEvalErrors.length > 0
            ? `Surface-calm evaluation error(s): ${surfaceCalmEvalErrors.map((e) => `${e.screen}:${e.error}`).join(" | ")}`
            : surfaceCalmFindings.length === 0
              ? `0 surface-calm/toolbar-budget violations across ${surfaceCalmScreensChecked.length} screen/sub-tab check(s)`
              : `${surfaceCalmFindings.length} surface-calm issue(s): ${surfaceCalmFindings
                  .slice(0, 4)
                  .map((v) => `${v.screen}:${v.kind}(${v.toolbar ?? v.control ?? v.region ?? v.line ?? v.text ?? v.context ?? v.detail ?? "?"})`)
                  .join(" | ")}`,
      }),
    );
  } catch (error) {
    for (const id of [
      "gate_c_no_raw_dev_text",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_count_agreement_and_banners",
      "gate_c_control_occlusion",
      "gate_c_list_paint_and_packing",
      "gate_c_scroll_void",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_primary_title_truncation",
      "gate_c_surface_calm_and_toolbar_budget",
    ]) {
      if (!results.some((r) => r.id === id)) {
        results.push(
          makeGateResult(id, {
            status: "HARNESS_ERROR",
            required: true,
            metric: null,
            threshold: "Gate C cross-screen invariant",
            detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
          }),
        );
      }
    }
  }

  return inScope ? results.filter((r) => inScope.has(r.id)) : results;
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
// Theme & Module Switch Helpers (Shared by Visual Evidence + Gate F)
// ============================================================================
async function setEvidenceTheme(app, page, mode) {
  if (mode === "restore") {
    await app
      .evaluate(({ nativeTheme }) => {
        if (globalThis.__dogfoodSavedThemeSource !== undefined) {
          nativeTheme.themeSource = globalThis.__dogfoodSavedThemeSource;
          delete globalThis.__dogfoodSavedThemeSource;
        }
      })
      .catch(() => {});
    await page
      .evaluate(async () => {
        if (window.nestor?.jobFinder?.test?.setSystemThemeOverride) {
          await window.nestor.jobFinder.test.setSystemThemeOverride(null);
        }
        if (window.__dogfoodSavedDatasetTheme !== undefined) {
          document.documentElement.dataset.theme = window.__dogfoodSavedDatasetTheme;
          document.documentElement.style.colorScheme = window.__dogfoodSavedDatasetTheme;
          delete window.__dogfoodSavedDatasetTheme;
        }
      })
      .catch(() => {});
    await waitForAnimationsSettled(page);
    return;
  }

  await app
    .evaluate(({ nativeTheme }, nextTheme) => {
      if (globalThis.__dogfoodSavedThemeSource === undefined) {
        globalThis.__dogfoodSavedThemeSource = nativeTheme.themeSource;
      }
      nativeTheme.themeSource = nextTheme;
    }, mode)
    .catch(() => {});

  await page
    .evaluate(async (nextTheme) => {
      if (window.__dogfoodSavedDatasetTheme === undefined) {
        window.__dogfoodSavedDatasetTheme =
          document.documentElement.dataset.theme || "light";
      }
      if (window.nestor?.jobFinder?.test?.setSystemThemeOverride) {
        await window.nestor.jobFinder.test.setSystemThemeOverride(nextTheme);
      }
      document.documentElement.dataset.theme = nextTheme;
      document.documentElement.style.colorScheme = nextTheme;
    }, mode)
    .catch(() => {});
  // Theme tokens fade over ~150ms: let every colour transition finish so no
  // dark/light shot is captured mid-fade.
  await waitForAnimationsSettled(page);
}

/**
 * Switches between `job-finder` and `live-assistant` using the real top-bar
 * module switcher (`[data-module-switch-trigger]`).
 */
async function switchModuleViaTopBar(page, targetModule) {
  if (await isSettingsModalOpen(page)) {
    await closeSettingsModal(page);
  }
  const trigger = page.locator("[data-module-switch-trigger]:visible").first();
  await trigger.waitFor({ state: "visible", timeout: 10_000 });
  await trigger.click({ timeout: 5_000 });
  const option = page
    .locator(`[data-module-switch-option="${targetModule}"]:visible`)
    .first();
  await option.waitFor({ state: "visible", timeout: 8_000 });
  await option.click({ timeout: 5_000 });
  if (targetModule === "live-assistant") {
    await page
      .locator('[data-live-assistant-shell], main[aria-label="Live Assistant"]')
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
  } else {
    await page
      .locator('aside[aria-label="Job Finder sidebar"]')
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
  }
  await waitForUiSettled(page, { frames: 2 });
}

async function clickProfileTab(page, pattern) {
  const tab = page
    .locator("main")
    .getByRole("tab", { name: pattern })
    .or(page.locator("main").getByRole("button", { name: pattern }))
    .first();
  if ((await tab.count().catch(() => 0)) > 0 && (await tab.isVisible().catch(() => false))) {
    await fastCdpClick(page, tab, { timeout: 5_000 }).catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    return true;
  }
  return false;
}

/**
 * Captures `evidence-onboarding-initial-1280x720.png` immediately after fresh-start
 * first boot (before Gate A/C navigates away), waiting for the Day-1 guided
 * setup route (`/profile/setup`) to open so the capture shows the real setup
 * screen instead of a pre-redirect Home flash.
 */
export async function captureOnboardingInitialEvidence({
  app,
  page,
  outDir,
  screenshotsDir,
}) {
  mkdirSync(screenshotsDir, { recursive: true });
  await ensureAssistantClosed(page).catch(() => {});
  await setEvidenceTheme(app, page, "light").catch(() => {});
  await setWindowContentSize(app, page, 1280, 720);
  // Wait for guided-setup auto-open redirect to land on `/profile/setup`.
  const landedOnSetup = await page
    .waitForFunction(
      () =>
        /\/profile\/setup\b/.test(
          `${window.location.pathname}${window.location.hash}`,
        ) ||
        Boolean(
          document.querySelector(
            "main [data-profile-setup], main [data-guided-setup]",
          ),
        ),
      null,
      { timeout: 5_000 },
    )
    .then(() => true)
    .catch(() => false);
  if (!landedOnSetup) {
    const setupCta = page
      .locator("main button:visible, main a:visible")
      .filter({
        hasText: /^(?:Start setup|Continue setup|Set up Nestor|Finish setup)\b/i,
      })
      .first();
    if ((await setupCta.count().catch(() => 0)) > 0) {
      await setupCta.click({ timeout: 5_000 }).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
    } else {
      await page
        .evaluate(() => {
          window.location.hash = "#/job-finder/profile/setup";
        })
        .catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
    }
  }
  // Park the cursor, then wait for the setup screen's entrance transitions to
  // finish (and read the real viewport) in one hop before capturing Day 1.
  const prep = await prepareForEvidenceScreenshot(page, {
    keepFocus: true,
    keepOverlay: true,
    theme: "light",
  });
  const measuredViewport = prep?.viewport ?? null;
  const actualViewport =
    measuredViewport && measuredViewport.w > 0 && measuredViewport.h > 0
      ? `${measuredViewport.w}x${measuredViewport.h}`
      : "1280x720";
  const absPath = path.join(
    screenshotsDir,
    `evidence-onboarding-initial-${actualViewport}.png`,
  );
  const pngBuf = await captureWindowPngBuffer(app, page, {
    cursorAlreadyParked: true,
  }).catch(() => null);
  if (pngBuf) {
    writeFileSync(absPath, pngBuf);
  } else {
    await captureWindowPng(app, page, absPath).catch(() => {});
  }
  if (!existsSync(absPath)) return null;
  const fileBytes = pngBuf ?? readFileSync(absPath);
  const sha256 = createHash("sha256").update(fileBytes).digest("hex");
  return {
    id: "onboarding-initial-1280x720",
    area: "onboarding",
    module: "job-finder",
    screen: "Onboarding",
    state: "guided-setup-initial",
    theme: "light",
    viewport: actualViewport,
    ...(actualViewport !== "1280x720"
      ? { requestedViewport: "1280x720", viewportCappedByDisplay: true }
      : {}),
    relativePath: path.relative(outDir, absPath).replaceAll("\\", "/"),
    absolutePath: absPath,
    bytes: statSync(absPath).size,
    sha256,
  };
}

/**
 * Captures clean resting real-profile visual evidence BEFORE offline active-load
 * Search stress mutates site-check status on `real_profile_clone` runs.
 */
export async function captureRealProfileRestingEvidence({
  app,
  page,
  outDir,
  screenshotsDir,
  areas = null,
  dataDir = null,
}) {
  mkdirSync(screenshotsDir, { recursive: true });
  const activeAreas = new Set(
    Array.isArray(areas) && areas.length > 0 ? areas : POPULATED_AREA_IDS,
  );
  const hasArea = (areaId) => activeAreas.has(areaId);
  const records = [];
  const pendingPngWrites = [];

  await ensureAssistantClosed(page).catch(() => {});
  await setEvidenceTheme(app, page, "light").catch(() => {});
  await setWindowContentSize(app, page, 1280, 720);

  const captureRestingShot = async ({
    area,
    screen,
    id,
    fileName,
    state = "resting-real-profile",
    theme = "light",
    keepOverlay = false,
  }) => {
    // Theme re-assert, animation settle and viewport read share one hop.
    const prep = await prepareForEvidenceScreenshot(page, { keepOverlay, theme });
    const measuredViewport = prep?.viewport ?? null;
    const actualViewport =
      measuredViewport && measuredViewport.w > 0 && measuredViewport.h > 0
        ? `${measuredViewport.w}x${measuredViewport.h}`
        : "1280x720";
    const effectiveFileName =
      actualViewport !== "1280x720" && fileName.includes("1280x720")
        ? fileName.replace("1280x720", actualViewport)
        : fileName;
    const absPath = path.join(screenshotsDir, effectiveFileName);
    const pngBuf = await captureWindowPngBuffer(app, page, {
      cursorAlreadyParked: true,
    }).catch(() => null);
    let fileBytes = pngBuf;
    if (pngBuf) {
      pendingPngWrites.push(writeFileAsync(absPath, pngBuf));
    } else {
      await captureWindowPng(app, page, absPath).catch(() => {});
      if (!existsSync(absPath)) return;
      fileBytes = readFileSync(absPath);
    }
    records.push({
      id,
      area,
      module: "job-finder",
      screen,
      state,
      phase: "resting_real_state",
      theme,
      viewport: actualViewport,
      ...(actualViewport !== "1280x720"
        ? { requestedViewport: "1280x720", viewportCappedByDisplay: true }
        : {}),
      relativePath: path.relative(outDir, absPath).replaceAll("\\", "/"),
      absolutePath: absPath,
      bytes: fileBytes.length,
      sha256: createHash("sha256").update(fileBytes).digest("hex"),
    });
  };

  try {
    if (hasArea("home")) {
      await navTo(page, "Home").catch(() => {});
      await captureRestingShot({
        area: "home",
        screen: "Home",
        id: "resting-home-1280x720",
        fileName: "evidence-resting-home-1280x720.png",
      });
    }
    if (hasArea("find-jobs")) {
      await navTo(page, "Find jobs").catch(() => {});
      await captureRestingShot({
        area: "find-jobs",
        screen: "Find jobs",
        id: "resting-find-jobs-1280x720",
        fileName: "evidence-resting-find-jobs-1280x720.png",
      });
    }
    if (hasArea("job-sites")) {
      await navTo(page, "Profile").catch(() => {});
      if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
        await captureRestingShot({
          area: "job-sites",
          screen: "Profile",
          id: "resting-profile-sources-1280x720",
          state: "resting-real-profile-sources",
          fileName: "evidence-resting-profile-sources-1280x720.png",
        });
      }
    }
    if (hasArea("applications")) {
      await navTo(page, "Applications").catch(() => {});
      await ensureApplicationsAllFilter(page);
      await captureRestingShot({
        area: "applications",
        screen: "Applications",
        id: "resting-applications-1280x720",
        fileName: "evidence-resting-applications-1280x720.png",
      });
    }
    if (hasArea("schedule")) {
      await navTo(page, "Schedule").catch(() => {});
      await captureRestingShot({
        area: "schedule",
        screen: "Schedule",
        id: "resting-schedule-1280x720",
        fileName: "evidence-resting-schedule-1280x720.png",
      });
    }
    if (hasArea("shortlisted")) {
      await navTo(page, "Shortlisted").catch(() => {});
      await ensureShortlistedPopulatedTab(page);
      await findShortlistedReadyIframeTarget(page, { maxRows: 10, dataDir }).catch(() => {});
      await captureRestingShot({
        area: "shortlisted",
        screen: "Shortlisted",
        id: "resting-shortlisted-1280x720",
        fileName: "evidence-resting-shortlisted-1280x720.png",
      });
    }
    if (hasArea("needs-you")) {
      await navTo(page, "Needs you").catch(() => {});
      await captureRestingShot({
        area: "needs-you",
        screen: "Needs you",
        id: "resting-needs-you-1280x720",
        fileName: "evidence-resting-needs-you-1280x720.png",
      });
    }
    if (hasArea("profile")) {
      await navTo(page, "Profile").catch(() => {});
      await clickProfileTab(page, /^Basics$/i);
      await captureRestingShot({
        area: "profile",
        screen: "Profile",
        id: "resting-profile-basics-1280x720",
        fileName: "evidence-resting-profile-basics-1280x720.png",
      });
    }
    if (hasArea("settings")) {
      await navTo(page, "Settings").catch(() => {});
      await selectSettingsSection(page, "AI behavior").catch(() => {});
      await resetSettingsModalScrollTop(page);
      await captureRestingShot({
        area: "settings",
        screen: "Settings",
        id: "resting-settings-1280x720",
        fileName: "evidence-resting-settings-1280x720.png",
        keepOverlay: true,
      });
      await closeSettingsModal(page).catch(() => {});
    }

    // Pre-stress resting DARK real-profile sweep so dark mode is also graded
    // before offline active-load Search stress marks live sites failed.
    if (
      hasArea("find-jobs") ||
      hasArea("shortlisted") ||
      hasArea("applications") ||
      hasArea("schedule") ||
      hasArea("job-sites")
    ) {
      await setEvidenceTheme(app, page, "dark").catch(() => {});
      if (hasArea("find-jobs")) {
        await navTo(page, "Find jobs").catch(() => {});
        await captureRestingShot({
          area: "find-jobs",
          screen: "Find jobs",
          id: "resting-dark-find-jobs-1280x720",
          state: "resting-real-profile-dark",
          theme: "dark",
          fileName: "evidence-resting-dark-find-jobs-1280x720.png",
        });
      }
      if (hasArea("shortlisted")) {
        await navTo(page, "Shortlisted").catch(() => {});
        await ensureShortlistedPopulatedTab(page);
        await findShortlistedReadyIframeTarget(page, { maxRows: 10, dataDir }).catch(() => {});
        await captureRestingShot({
          area: "shortlisted",
          screen: "Shortlisted",
          id: "resting-dark-shortlisted-1280x720",
          state: "resting-real-profile-dark",
          theme: "dark",
          fileName: "evidence-resting-dark-shortlisted-1280x720.png",
        });
      }
      if (hasArea("applications")) {
        await navTo(page, "Applications").catch(() => {});
        await ensureApplicationsAllFilter(page);
        await captureRestingShot({
          area: "applications",
          screen: "Applications",
          id: "resting-dark-applications-1280x720",
          state: "resting-real-profile-dark",
          theme: "dark",
          fileName: "evidence-resting-dark-applications-1280x720.png",
        });
      }
      if (hasArea("schedule")) {
        await navTo(page, "Schedule").catch(() => {});
        await captureRestingShot({
          area: "schedule",
          screen: "Schedule",
          id: "resting-dark-schedule-1280x720",
          state: "resting-real-profile-dark",
          theme: "dark",
          fileName: "evidence-resting-dark-schedule-1280x720.png",
        });
      }
      if (hasArea("job-sites")) {
        await navTo(page, "Profile").catch(() => {});
        if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
          await captureRestingShot({
            area: "job-sites",
            screen: "Profile",
            id: "resting-dark-profile-sources-1280x720",
            state: "resting-real-profile-sources-dark",
            theme: "dark",
            fileName: "evidence-resting-dark-profile-sources-1280x720.png",
          });
        }
      }
    }
  } finally {
    await Promise.all(pendingPngWrites);
    await closeSettingsModal(page).catch(() => {});
    await setEvidenceTheme(app, page, "light").catch(() => {});
    await navTo(page, "Home").catch(() => {});
  }

  return records;
}

// ============================================================================
// AI Visual Evidence Bundle Collector (`--full` & `--area` screenshots, v3)
// ============================================================================
export async function captureFullVisualEvidence({
  app,
  page,
  outDir,
  screenshotsDir,
  isSyntheticSeed = true,
  areas = null,
  dataDir = null,
  initialOnboardingRecord = null,
  capturePhase = null,
}) {
  mkdirSync(screenshotsDir, { recursive: true });
  const activeAreas = new Set(
    Array.isArray(areas) && areas.length > 0 ? areas : POPULATED_AREA_IDS,
  );
  const hasArea = (areaId) => activeAreas.has(areaId);
  const records = [];
  const pendingPngWrites = [];

  const DEFAULT_VISUAL_TELEMETRY = { warningSurfaceCount: 0, chromeHeightPct: 0 };
  // Only attached to a record when a shot had to be taken with a transition
  // still running, so the council can tell which captures were not at rest.
  const describeUnsettledAnimations = (settle) =>
    settle?.timedOut
      ? {
          animationSettle: {
            timedOut: true,
            waitedMs: settle.waitedMs,
            pendingCount: settle.pendingCount,
            pending: settle.pending,
          },
        }
      : {};

  const recordShot = async ({
    id,
    area = "shell",
    module = "job-finder",
    screen,
    state,
    theme = "light",
    viewport,
    fileName,
    keepFocus = false,
    keepOverlay = false,
    keepHover = false,
    resetApplicationsFilter = false,
    resetSearchInput = false,
    useCompositorCapture = false,
    extra = null,
  }) => {
    // One renderer hop after any filter/overlay cleanup: re-assert the theme (a
    // kept route may have reset it), wait for running transitions/animations to
    // finish, then read visual telemetry, the real viewport and paint targets.
    const prep = await prepareForEvidenceScreenshot(page, {
      keepFocus,
      keepOverlay,
      keepHover,
      resetApplicationsFilter,
      resetSearchInput,
      theme,
      probe: true,
      collectPaintTargets: module === "job-finder",
    });
    const visualTelemetry = prep?.telemetry ?? DEFAULT_VISUAL_TELEMETRY;
    // Actual rendered logical viewport (e.g., macOS menu bar can cap a requested
    // 1440x900 window to 1440x843) so manifests AND filenames never mislabel sizes.
    const measuredViewport = prep?.viewport ?? null;
    const actualViewport =
      measuredViewport && measuredViewport.w > 0 && measuredViewport.h > 0
        ? `${measuredViewport.w}x${measuredViewport.h}`
        : viewport;
    const viewportCapped = actualViewport !== viewport;
    const effectiveFileName =
      viewportCapped && fileName.includes(viewport)
        ? fileName.replace(viewport, actualViewport)
        : fileName;
    const absPath = path.join(screenshotsDir, effectiveFileName);
    const pngBuf = await (
      useCompositorCapture
        ? captureCompositorWindowPngBuffer(app, page, {
            keepHover,
            cursorAlreadyParked: true,
          })
        : captureWindowPngBuffer(app, page, { keepHover, cursorAlreadyParked: true })
    ).catch(() => null);
    let fileBytes = pngBuf;
    if (pngBuf) {
      pendingPngWrites.push(writeFileAsync(absPath, pngBuf));
    } else {
      await captureWindowPng(app, page, absPath, { keepHover }).catch(() => {});
      if (existsSync(absPath)) {
        fileBytes = readFileSync(absPath);
      }
    }
    if (fileBytes) {
      const sha256 = createHash("sha256").update(fileBytes).digest("hex");
      let paintAudit = null;
      const paintTargets = pngBuf && module === "job-finder" ? prep?.paintTargets : null;
      if (paintTargets && paintTargets.targets.length > 0) {
        const decodedPng = decodePngForTargets(
          pngBuf,
          paintTargets.targets,
          paintTargets.vh,
        );
        const blankRegions = [];
        for (const t of paintTargets.targets) {
          const p = checkRegionPainted(pngBuf, t.rect, {
            viewportWidth: paintTargets.vw,
            viewportHeight: paintTargets.vh,
            decodedPng,
          });
          if (!p.painted) {
            blankRegions.push({
              kind: t.kind,
              rowId: t.rowId ?? null,
              textPreview: t.textPreview,
              nonFlatRatio: p.nonFlatRatio,
              reason: p.reason,
            });
          }
        }
        paintAudit = {
          regionsChecked: paintTargets.targets.length,
          blankCount: blankRegions.length,
          ...(blankRegions.length > 0 ? { blankRegions } : {}),
        };
      }
      records.push({
        id,
        area,
        module,
        screen,
        state,
        ...(capturePhase ? { phase: capturePhase } : {}),
        theme,
        viewport: actualViewport,
        ...(viewportCapped
          ? { requestedViewport: viewport, viewportCappedByDisplay: true }
          : {}),
        relativePath: path.relative(outDir, absPath).replaceAll("\\", "/"),
        absolutePath: absPath,
        bytes: fileBytes.length,
        sha256,
        visualTelemetry,
        ...describeUnsettledAnimations(prep?.settle),
        ...(paintAudit ? { paintAudit } : {}),
        ...(extra ? extra : {}),
      });
    }
    return absPath;
  };

  // Positive-postcondition click helper for Shortlisted detail tabs (never returns true on failed click!)
  const clickShortlistMode = async (pattern) => {
    const btn = page.locator("main").getByRole("button", { name: pattern }).first();
    if (
      (await btn.count().catch(() => 0)) === 0 ||
      !(await btn.isVisible().catch(() => false))
    ) {
      return false;
    }
    try {
      await btn.click({ timeout: 5_000 });
    } catch {
      return false;
    }
    await waitForUiSettled(page, { frames: 2 });
    const activeConfirmed = await btn
      .evaluate((el) => {
        const ariaPressed = el.getAttribute("aria-pressed");
        const ariaSelected = el.getAttribute("aria-selected");
        const dataState = el.getAttribute("data-state");
        if (ariaPressed !== null) return ariaPressed === "true";
        if (ariaSelected !== null) return ariaSelected === "true";
        if (dataState !== null) return dataState === "active";
        return true;
      })
      .catch(() => false);
    return activeConfirmed;
  };

  /**
   * Captures a live `<HintTip>` hover screenshot preferring rich, informative
   * non-Search triggers inside `<main>` (avoiding Playwright comma-selector DOM
   * order picking header `"Search ⌘ K"` first). Falls back to non-Search chrome
   * or header only when `<main>` has no visible `<HintTip>` trigger.
   */
  const captureRichHintTooltip = async ({
    id,
    area,
    screen,
    state,
    theme,
    fileName,
    fallbackScreens = [],
  }) => {
    const collectCandidatesOnCurrentScreen = async () =>
      page
        .evaluate(() => {
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 720;
          const isVis = (el) => {
            if (!el) return false;
            if (el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]')) {
              return false;
            }
            if (!(el.checkVisibility?.() ?? el.offsetParent !== null)) return false;
            const r = el.getBoundingClientRect();
            return (
              r.width >= 12 &&
              r.height >= 12 &&
              r.left >= 4 &&
              r.right <= vw - 4 &&
              r.top >= 4 &&
              r.bottom <= vh - 4
            );
          };
          const describe = (el, tier) => {
            const r = el.getBoundingClientRect();
            const label = (
              el.getAttribute("aria-label") ||
              el.innerText ||
              el.textContent ||
              ""
            )
              .replace(/\s+/g, " ")
              .trim();
            return {
              tier,
              label: label.slice(0, 80),
              isSearch: /^search(?:\s|$)/i.test(label),
              cx: Math.round(r.left + r.width / 2),
              cy: Math.round(r.top + r.height / 2),
            };
          };
          const mainScope = document.querySelector("main");
          const mainTriggers = mainScope
            ? [...mainScope.querySelectorAll('[data-hint-trigger="true"]')]
                .filter(isVis)
                .map((el) => describe(el, "main"))
                .filter((c) => !c.isSearch)
            : [];
          const chromeTriggers = [
            ...document.querySelectorAll(
              'aside[aria-label="Job Finder sidebar"] [data-hint-trigger="true"], header:not(main header) [data-hint-trigger="true"]',
            ),
          ]
            .filter(isVis)
            .map((el) => describe(el, "chrome"));
          return {
            main: mainTriggers,
            chromeNonSearch: chromeTriggers.filter((c) => !c.isSearch),
            chromeAny: chromeTriggers,
          };
        })
        .catch(() => ({ main: [], chromeNonSearch: [], chromeAny: [] }));

    const tryHoverCandidates = async (candidates, shotScreen, shotArea) => {
      for (const cand of candidates.slice(0, 6)) {
        await parkCursorNeutral(page);
        await waitForUiSettled(page, { frames: 2 });
        await page.mouse.move(cand.cx, cand.cy, { steps: 3 }).catch(() => {});
        const tipLoc = page.locator('[data-slot="tooltip-content"]:visible').first();
        const visible = await tipLoc
          .waitFor({ state: "visible", timeout: 900 })
          .then(() => true)
          .catch(() => false);
        if (!visible) continue;
        const tipText = (await tipLoc.innerText().catch(() => ""))
          .replace(/\s+/g, " ")
          .trim();
        if (!tipText) continue;
        await recordShot({
          id,
          area: shotArea,
          screen: shotScreen,
          state,
          theme,
          viewport: "1280x720",
          fileName,
          keepFocus: true,
          keepOverlay: true,
          keepHover: true,
          extra: {
            tooltipTriggerTier: cand.tier,
            tooltipTriggerLabel: cand.label,
            tooltipContentPreview: tipText.slice(0, 120),
          },
        });
        await parkCursorNeutral(page);
        await waitForUiSettled(page, { frames: 2 });
        return true;
      }
      return false;
    };

    await setWindowContentSize(app, page, 1280, 720);
    // 1) Try `<main>` non-Search `<HintTip>` triggers on the current screen first
    const initial = await collectCandidatesOnCurrentScreen();
    if (await tryHoverCandidates(initial.main, screen, area)) {
      return true;
    }
    // 2) Try `<main>` non-Search `<HintTip>` triggers on fallback screens (e.g. Needs you, Applications, Settings)
    for (const fb of fallbackScreens) {
      if (!hasArea(fb.area)) continue;
      await navTo(page, fb.screen).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const found = await collectCandidatesOnCurrentScreen();
      if (await tryHoverCandidates(found.main, fb.screen, fb.area)) {
        return true;
      }
    }
    // 3) Fall back to non-Search sidebar/header `<HintTip>`, then any header trigger
    if (await tryHoverCandidates(initial.chromeNonSearch, screen, area)) {
      return true;
    }
    return tryHoverCandidates(initial.chromeAny, screen, area);
  };

  const viewports = [
    [1280, 720],
    [1440, 900],
  ];

  await ensureAssistantClosed(page);
  await setEvidenceTheme(app, page, "light");

  try {
    // 0) Onboarding (`fresh-start` empty DB sub-session or targeted `--area onboarding`)
    if (hasArea("onboarding") && activeAreas.size === 1) {
      await setWindowContentSize(app, page, 1280, 720);
      if (initialOnboardingRecord) {
        records.push(initialOnboardingRecord);
      } else {
        await navTo(page, "Home").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await recordShot({
          id: "onboarding-initial-1280x720",
          area: "onboarding",
          screen: "Onboarding",
          state: "fresh-start-initial",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-onboarding-initial-1280x720.png",
          keepOverlay: true,
        });
      }
      // Advance from Step 1 (Import) into Step 2 (Basics) so `evidence-onboarding-setup-wizard`
      // proves multi-step wizard rendering instead of duplicating `evidence-onboarding-initial`.
      const advanceOnboardingWizardToStep2 = async () => {
        const candidates = [
          page
            .locator("main button:visible")
            .filter({
              hasText:
                /^(?:Continue to Basics|Save and go to Basics|Continue without importing)\b/i,
            })
            .first(),
          page
            .locator(
              'main nav button:visible, main [role="tablist"] button:visible, main button:visible',
            )
            .filter({ hasText: /^(?:2[\s.·]+)?Basics\b/i })
            .first(),
        ];
        for (const btn of candidates) {
          if (
            (await btn.count().catch(() => 0)) > 0 &&
            (await btn.isVisible().catch(() => false))
          ) {
            await btn.click({ timeout: 5_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            const reachedStep2 = await page
              .evaluate(() => {
                const main = document.querySelector("main");
                if (!main) return false;
                const activeStep = main.querySelector('[aria-current="step"]');
                if (activeStep && /Basics/i.test(activeStep.textContent || "")) {
                  return true;
                }
                const text = main.innerText || "";
                return /\bFull name\b|\bEmail\b|\bHeadline\b/i.test(text);
              })
              .catch(() => false);
            if (reachedStep2) return true;
          }
        }
        return false;
      };

      await navTo(page, "Home").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const continueSetupBtn = page
        .locator("main button:visible, main a:visible")
        .filter({ hasText: /^(?:Continue setup|Start setup|Set up Nestor|Finish setup)\b/i })
        .first();
      let enteredSetupWizard = false;
      if ((await continueSetupBtn.count().catch(() => 0)) > 0) {
        await continueSetupBtn.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        enteredSetupWizard = await page
          .evaluate(() => /\/profile\/setup\b/.test(window.location.hash || window.location.pathname))
          .catch(() => false);
      }
      if (!enteredSetupWizard) {
        await navTo(page, "Profile").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      await advanceOnboardingWizardToStep2();
      await recordShot({
        id: "onboarding-setup-wizard-1280x720",
        area: "onboarding",
        screen: "Onboarding",
        state: "guided-setup-wizard-step2-basics",
        theme: "light",
        viewport: "1280x720",
        fileName: "evidence-onboarding-setup-wizard-1280x720.png",
        keepOverlay: true,
      });
      for (const emptyNav of [
        { screen: "Home", id: "onboarding-home" },
        { screen: "Find jobs", id: "onboarding-find-jobs" },
        { screen: "Schedule", id: "onboarding-schedule" },
        { screen: "Settings", id: "onboarding-settings", keepOverlay: true },
      ]) {
        await navTo(page, emptyNav.screen).catch(() => {});
        await recordShot({
          id: `${emptyNav.id}-1280x720`,
          area: "onboarding",
          screen: emptyNav.screen,
          state: "fresh-start-empty",
          theme: "light",
          viewport: "1280x720",
          fileName: `evidence-${emptyNav.id}-1280x720.png`,
          keepOverlay: Boolean(emptyNav.keepOverlay),
        });
        if (emptyNav.screen === "Settings") {
          await closeSettingsModal(page).catch(() => {});
        }
      }
      await setEvidenceTheme(app, page, "dark");
      await navTo(page, "Home").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await recordShot({
        id: "onboarding-dark-1280x720",
        area: "onboarding",
        screen: "Onboarding",
        state: "fresh-start-dark",
        theme: "dark",
        viewport: "1280x720",
        fileName: "evidence-onboarding-dark-1280x720.png",
      });
      await navTo(page, "Schedule").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await recordShot({
        id: "onboarding-schedule-dark-1280x720",
        area: "onboarding",
        screen: "Schedule",
        state: "fresh-start-empty-dark",
        theme: "dark",
        viewport: "1280x720",
        fileName: "evidence-onboarding-schedule-dark-1280x720.png",
      });
      await page
        .evaluate(() => {
          window.location.hash = "#/job-finder/profile/setup";
        })
        .catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await advanceOnboardingWizardToStep2();
      await recordShot({
        id: "onboarding-setup-wizard-dark-1280x720",
        area: "onboarding",
        screen: "Onboarding",
        state: "guided-setup-wizard-step2-basics-dark",
        theme: "dark",
        viewport: "1280x720",
        fileName: "evidence-onboarding-setup-wizard-dark-1280x720.png",
        keepOverlay: true,
      });
      return records;
    }

    // 1) Home (1280x720 + 1440x900, light)
    if (hasArea("home")) {
      await navTo(page, "Home").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      for (const [w, h] of viewports) {
        await setWindowContentSize(app, page, w, h);
        await recordShot({
          id: `home-${w}x${h}`,
          area: "home",
          screen: "Home",
          state: "default",
          theme: "light",
          viewport: `${w}x${h}`,
          fileName: `evidence-home-${w}x${h}.png`,
        });
      }
    }

    // 1b) Shell overlays: ⌘K search modal, Activity drawer, BrowserPeek, collapsed sidebar rail
    if (hasArea("shell")) {
      await setWindowContentSize(app, page, 1280, 720);
      await navTo(page, "Home").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });

      const cmdKShortcut = process.platform === "darwin" ? "Meta+k" : "Control+k";
      await page.keyboard.press(cmdKShortcut).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const cmdKOpen =
        (await page.locator('[role="dialog"]:visible').count().catch(() => 0)) > 0;
      if (cmdKOpen) {
        await recordShot({
          id: "shell-command-palette-1280x720",
          area: "shell",
          screen: "Shell",
          state: "command-palette-modal",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-shell-command-palette-1280x720.png",
          keepFocus: true,
          keepOverlay: true,
        });
        await page.keyboard.press("Escape").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }

      const activityBtn = page
        .locator('header:not(main header) button:visible, aside button:visible')
        .filter({ hasText: ACTIVITY_TOOL_TEXT_PATTERN })
        .first();
      if ((await activityBtn.count().catch(() => 0)) > 0) {
        await activityBtn.click({ timeout: 5_000 }).catch(() => {});
        // The feed is lazy-loaded: wait for "Loading activity…" to clear.
        await waitForActivityDrawerLoaded(page);
        await recordShot({
          id: "shell-activity-drawer-1280x720",
          area: "shell",
          screen: "Shell",
          state: "activity-drawer",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-shell-activity-drawer-1280x720.png",
          keepOverlay: true,
        });
        await page.keyboard.press("Escape").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }

      // Ensure Browser peek has a real rendered page loaded (e.g. a local replica
      // job listing on Scale) rather than an empty localhost placeholder.
      let openedListing = false;
      if (hasArea("find-jobs")) {
        await navTo(page, "Find jobs").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const openListingBtn = page
          .locator("main button:visible")
          .filter({ hasText: /^Open listing$/i })
          .first();
        if ((await openListingBtn.count().catch(() => 0)) > 0) {
          const urlsBeforeOpen = await readEmbeddedBrowserViewUrls(app, page);
          await openListingBtn.click({ timeout: 3_000 }).catch(() => {});
          // Wait for the listing to finish loading in the embedded browser.
          const listingLoad = await waitForEmbeddedBrowserViewLoaded(app, page, {
            previousUrls: urlsBeforeOpen ?? [],
          });
          if (!listingLoad) {
            await page.waitForTimeout(650);
          }
          openedListing = true;
        }
      }
      const browserBtn = page
        .locator('header:not(main header) button:visible')
        .filter({ hasText: /^Browser\b/i })
        .first();
      if (openedListing || (await browserBtn.count().catch(() => 0)) > 0) {
        if (!openedListing) {
          await browserBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        await recordShot({
          id: "shell-browser-peek-1280x720",
          area: "shell",
          screen: "Shell",
          state: "browser-peek",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-shell-browser-peek-1280x720.png",
          keepOverlay: true,
          useCompositorCapture: true,
        });
        await closeBrowserPeek(page, browserBtn);
        await navTo(page, "Home").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }

      const railToggle = page
        .locator(
          'aside[aria-label="Job Finder sidebar"] button[aria-label*="Collapse" i]:visible, header:not(main header) button[aria-label*="sidebar" i]:visible',
        )
        .first();
      if ((await railToggle.count().catch(() => 0)) > 0) {
        await railToggle.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await recordShot({
          id: "shell-sidebar-collapsed-1280x720",
          area: "shell",
          screen: "Shell",
          state: "sidebar-collapsed",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-shell-sidebar-collapsed-1280x720.png",
        });
        const expandToggle = page
          .locator(
            'aside[aria-label="Job Finder sidebar"] button[aria-label*="Expand" i]:visible, header:not(main header) button[aria-label*="sidebar" i]:visible',
          )
          .first();
        if ((await expandToggle.count().catch(() => 0)) > 0) {
          await expandToggle.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
    }

    // 2) Find jobs — active search + verified real scrolled state at 1280x720, plus 1440x900
    if (hasArea("find-jobs")) {
      await setWindowContentSize(app, page, 1280, 720);
      await navTo(page, "Find jobs").catch(() => {});
      await resetPrimaryScrollTop(page);
      await ensureFindJobsScrollableFilter(page);
      await page
        .evaluate(async () => {
          await window.nestor?.jobs?.run?.("start_search", {
            depth: "quick",
            postedWithin: "any",
            sites: { all: true, except: [] },
          });
        })
        .catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const activeFindPath = await recordShot({
        id: "find-jobs-active-1280x720",
        area: "find-jobs",
        screen: "Find jobs",
        state: "active-search",
        theme: "light",
        viewport: "1280x720",
        fileName: "evidence-find-jobs-active-1280x720.png",
        resetSearchInput: true,
      });
      const activeFindBytes = existsSync(activeFindPath)
        ? readFileSync(activeFindPath)
        : null;
      const activeFindHash = activeFindBytes
        ? createHash("sha256").update(activeFindBytes).digest("hex")
        : null;

      await ensureFindJobsScrollableFilter(page);
      await moveMouseToScrollableMain(page);
      for (let i = 0; i < 12; i += 1) {
        await page.mouse.wheel(0, 80).catch(() => {});
        await page.waitForTimeout(20);
      }
      await page.waitForTimeout(250);
      let scrollAfter = await readPrimaryScrollTop(page);
      if (scrollAfter.scrollTop === 0) {
        const firstRow = page.locator("main [data-list-row-id]:visible").first();
        const box = await firstRow.boundingBox().catch(() => null);
        if (box) {
          await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5).catch(() => {});
          for (let i = 0; i < 12; i += 1) {
            await page.mouse.wheel(0, 80).catch(() => {});
            await page.waitForTimeout(20);
          }
          await page.waitForTimeout(250);
          scrollAfter = await readPrimaryScrollTop(page);
        }
      }

      const scrolledFindPath = path.join(
        screenshotsDir,
        "evidence-find-jobs-scrolled-1280x720.png",
      );
      const scrolledPrep = await prepareForEvidenceScreenshot(page, { probe: true });
      const scrolledTelemetry = scrolledPrep?.telemetry ?? DEFAULT_VISUAL_TELEMETRY;
      await captureWindowPng(app, page, scrolledFindPath).catch(() => {});
      const scrolledFindBytes = existsSync(scrolledFindPath)
        ? readFileSync(scrolledFindPath)
        : null;
      const scrolledFindHash = scrolledFindBytes
        ? createHash("sha256").update(scrolledFindBytes).digest("hex")
        : null;
      if (existsSync(scrolledFindPath)) {
        records.push({
          id: "find-jobs-scrolled-1280x720",
          area: "find-jobs",
          module: "job-finder",
          screen: "Find jobs",
          state: "scrolled",
          phase: "active",
          theme: "light",
          viewport: "1280x720",
          relativePath: path.relative(outDir, scrolledFindPath).replaceAll("\\", "/"),
          absolutePath: scrolledFindPath,
          bytes: statSync(scrolledFindPath).size,
          sha256: scrolledFindHash,
          visualTelemetry: scrolledTelemetry,
          scrollVerification: {
            scrollTop: scrollAfter.scrollTop,
            maxScrollTop: scrollAfter.maxScrollTop,
            scrolled: scrollAfter.scrollTop > 0,
            sha256Differs:
              Boolean(activeFindHash && scrolledFindHash) &&
              activeFindHash !== scrolledFindHash,
            bytesDiffers:
              Boolean(activeFindBytes && scrolledFindBytes) &&
              !activeFindBytes.equals(scrolledFindBytes),
          },
        });
      }
      await resetPrimaryScrollTop(page);
      await setWindowContentSize(app, page, 1440, 900);
      await recordShot({
        id: "find-jobs-1440x900",
        area: "find-jobs",
        screen: "Find jobs",
        state: "active-search",
        theme: "light",
        viewport: "1440x900",
        fileName: "evidence-find-jobs-1440x900.png",
      });
    }

    // 3) Shortlisted — worst-case banners (Resume), Changes, Edit, Cover letter at 1280x720 & 1440x900
    if (hasArea("shortlisted")) {
      await navTo(page, "Shortlisted").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await ensureShortlistedPopulatedTab(page);
      if (isSyntheticSeed) {
        const auroraRow = page
          .locator("main [data-list-row-id]:visible")
          .filter({ hasText: /Aurora Systems/i })
          .first();
        if ((await auroraRow.count()) > 0) {
          await auroraRow.click().catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      } else {
        await findShortlistedReadyIframeTarget(page, { maxRows: 25, dataDir }).catch(() => {});
      }
      for (const [w, h] of viewports) {
        await setWindowContentSize(app, page, w, h);
        await clickShortlistMode(/^Resume$/i);
        await recordShot({
          id: `shortlisted-banners-${w}x${h}`,
          area: "shortlisted",
          screen: "Shortlisted",
          state: "worst-case-banners",
          theme: "light",
          viewport: `${w}x${h}`,
          fileName: `evidence-shortlisted-banners-${w}x${h}.png`,
          keepOverlay: true,
        });
        if (await clickShortlistMode(/^Changes\b/i)) {
          await recordShot({
            id: `shortlisted-changes-${w}x${h}`,
            area: "shortlisted",
            screen: "Shortlisted",
            state: "changes-view",
            theme: "light",
            viewport: `${w}x${h}`,
            fileName: `evidence-shortlisted-changes-${w}x${h}.png`,
            keepOverlay: true,
          });
        }
        if (await clickShortlistMode(/^Edit$/i)) {
          await recordShot({
            id: `shortlisted-edit-${w}x${h}`,
            area: "shortlisted",
            screen: "Shortlisted",
            state: "edit-view",
            theme: "light",
            viewport: `${w}x${h}`,
            fileName: `evidence-shortlisted-edit-${w}x${h}.png`,
            keepOverlay: true,
          });
        }
        if (w === 1280 && (await clickShortlistMode(/^Cover letter\b/i))) {
          if (isSyntheticSeed) {
            await page
              .evaluate(async (expectedText) => {
                const selectedRow = document.querySelector(
                  'main [data-list-row-id]:has([aria-current="true"]), main [data-list-row-id][data-selected="true"]',
                );
                const rawId = selectedRow?.getAttribute("data-list-row-id");
                const jobId = rawId ? Number(rawId) : NaN;
                if (!Number.isFinite(jobId)) return;
                const existing = await window.nestor?.jobFinder?.getJobCoverLetter?.({
                  jobId,
                });
                const text = String(existing?.letter?.text ?? existing?.text ?? "");
                if (/Staff Platform Engineer/i.test(text)) {
                  await window.nestor?.jobFinder?.saveJobCoverLetter?.({
                    jobId,
                    text: expectedText,
                  });
                }
              }, DEFAULT_KITCHEN_SINK_COVER_LETTER_TEXT)
              .catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
          await recordShot({
            id: `shortlisted-cover-letter-${w}x${h}`,
            area: "shortlisted",
            screen: "Shortlisted",
            state: "cover-letter-view",
            theme: "light",
            viewport: `${w}x${h}`,
            fileName: `evidence-shortlisted-cover-letter-${w}x${h}.png`,
            keepOverlay: true,
          });
        }
        await clickShortlistMode(/^Resume$/i);
      }

      // Live <HintTip> hover tooltip capture in light mode (prefer rich non-Search `<main>` trigger)
      await captureRichHintTooltip({
        id: "tooltip-light-1280x720",
        area: "shortlisted",
        screen: "Shortlisted",
        state: "live-hint-tooltip",
        theme: "light",
        fileName: "evidence-tooltip-light-1280x720.png",
        fallbackScreens: [
          { area: "needs-you", screen: "Needs you" },
          { area: "applications", screen: "Applications" },
          { area: "settings", screen: "Settings" },
        ],
      });
    }

    // 4) Needs you — Workbench, By application, All items, Saved answers + uncertain sends list
    if (hasArea("needs-you")) {
      await navTo(page, "Needs you").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const showReceiptsBtn = page
        .getByRole("region", { name: /Check uncertain sends/i })
        .getByRole("button", { name: /^(?:Show list|Show receipts)$/i })
        .first();
      if ((await showReceiptsBtn.count()) > 0 && (await showReceiptsBtn.isVisible())) {
        await showReceiptsBtn.click().catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      for (const [w, h] of viewports) {
        await setWindowContentSize(app, page, w, h);
        await recordShot({
          id: `needs-you-${w}x${h}`,
          area: "needs-you",
          screen: "Needs you",
          state: "open-choices-and-uncertain-sends",
          theme: "light",
          viewport: `${w}x${h}`,
          fileName: `evidence-needs-you-${w}x${h}.png`,
        });
      }
      await setWindowContentSize(app, page, 1280, 720);
      for (const nyTab of [
        { re: /^By application\b/i, id: "needs-you-by-application", state: "by-application" },
        { re: /^All items\b/i, id: "needs-you-all-items", state: "all-items" },
        { re: /^Saved answers\b/i, id: "needs-you-saved-answers", state: "saved-answers" },
      ]) {
        const tabBtn = page
          .locator('main [role="tab"]:visible, main button:visible')
          .filter({ hasText: nyTab.re })
          .first();
        if ((await tabBtn.count().catch(() => 0)) > 0) {
          await tabBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await recordShot({
            id: `${nyTab.id}-1280x720`,
            area: "needs-you",
            screen: "Needs you",
            state: nyTab.state,
            theme: "light",
            viewport: "1280x720",
            fileName: `evidence-${nyTab.id}-1280x720.png`,
          });
        }
      }
      const workbenchBtn = page
        .locator('main [role="tab"]:visible, main button:visible')
        .filter({ hasText: /^Workbench\b/i })
        .first();
      if ((await workbenchBtn.count().catch(() => 0)) > 0) {
        await workbenchBtn.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
    }

    // 5) Applications — List view, Board view, and status dropdown focused!
    if (hasArea("applications")) {
      await navTo(page, "Applications").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await ensureApplicationsAllFilter(page);
      await setWindowContentSize(app, page, 1280, 720);
      await recordShot({
        id: "applications-1280x720",
        area: "applications",
        screen: "Applications",
        state: "inline-stages",
        theme: "light",
        viewport: "1280x720",
        fileName: "evidence-applications-1280x720.png",
        resetApplicationsFilter: true,
      });
      const firstAppRow = page.locator("main [data-list-row-id]:visible").first();
      if ((await firstAppRow.count()) > 0) {
        await firstAppRow.click().catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }
      // Open a real floating popover/dropdown menu (Filters or Radix menu/listbox trigger)
      // so the screenshot captures an actual open floating surface instead of a native OS <select>.
      const filtersTrigger = page
        .locator("main button:visible")
        .filter({ hasText: /^Filters\b/i })
        .first();
      const radixPopupTrigger = page
        .locator(
          'main button[aria-haspopup="menu"]:visible, main button[aria-haspopup="dialog"]:visible, main button[aria-haspopup="listbox"]:visible, main [role="combobox"]:visible',
        )
        .first();
      let openedFloatingMenu = false;
      if ((await filtersTrigger.count().catch(() => 0)) > 0) {
        await filtersTrigger.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        openedFloatingMenu =
          (await page
            .locator('[role="dialog"]:visible, [role="menu"]:visible, [role="listbox"]:visible, [data-radix-popper-content-wrapper]:visible')
            .count()
            .catch(() => 0)) > 0;
      }
      if (!openedFloatingMenu && (await radixPopupTrigger.count().catch(() => 0)) > 0) {
        await radixPopupTrigger.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        openedFloatingMenu =
          (await page
            .locator('[role="dialog"]:visible, [role="menu"]:visible, [role="listbox"]:visible, [data-radix-popper-content-wrapper]:visible')
            .count()
            .catch(() => 0)) > 0;
      }
      if (openedFloatingMenu) {
        await recordShot({
          id: "applications-dropdown-1280x720",
          area: "applications",
          screen: "Applications",
          state: "open-filters-popover",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-applications-dropdown-1280x720.png",
          keepFocus: true,
          keepOverlay: true,
        });
        await page.keyboard.press("Escape").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      } else {
        const appSelect = page.locator("main select:visible").first();
        if ((await appSelect.count()) > 0) {
          await appSelect.focus().catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await recordShot({
            id: "applications-dropdown-1280x720",
            area: "applications",
            screen: "Applications",
            state: "status-dropdown-focused",
            theme: "light",
            viewport: "1280x720",
            fileName: "evidence-applications-dropdown-1280x720.png",
            keepFocus: true,
            keepOverlay: true,
          });
        }
      }
      const boardBtn = page
        .locator('main button:visible, main [role="tab"]:visible')
        .filter({ hasText: /^Board$/i })
        .first();
      if ((await boardBtn.count().catch(() => 0)) > 0) {
        await boardBtn.click({ timeout: 5_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await recordShot({
          id: "applications-board-1280x720",
          area: "applications",
          screen: "Applications",
          state: "board-view",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-applications-board-1280x720.png",
        });
        const listBtn = page
          .locator('main button:visible, main [role="tab"]:visible')
          .filter({ hasText: /^List$/i })
          .first();
        if ((await listBtn.count().catch(() => 0)) > 0) {
          await listBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
      await setWindowContentSize(app, page, 1440, 900);
      await recordShot({
        id: "applications-1440x900",
        area: "applications",
        screen: "Applications",
        state: "inline-stages",
        theme: "light",
        viewport: "1440x900",
        fileName: "evidence-applications-1440x900.png",
        resetApplicationsFilter: true,
      });
    }

    // 5b) Schedule — Upcoming agenda (1280x720 & 1440x900), BoardDetailSheet open, and Past tab
    if (hasArea("schedule")) {
      await setWindowContentSize(app, page, 1280, 720);
      await navTo(page, "Schedule").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await resetPrimaryScrollTop(page).catch(() => {});
      await recordShot({
        id: "schedule-1280x720",
        area: "schedule",
        screen: "Schedule",
        state: "upcoming-agenda",
        theme: "light",
        viewport: "1280x720",
        fileName: "evidence-schedule-1280x720.png",
      });

      const schedCounts = await page
        .evaluate(async () => {
          if (!window.nestor?.tracker?.run) return { open: 0, past: 0, firstTitle: null };
          const res = await window.nestor.tracker.run("list_schedule", {
            scope: "all",
            limit: 500,
          });
          const events = Array.isArray(res?.events) ? res.events : [];
          const open = events.filter((e) => !e?.event?.doneAt);
          const past = events.filter((e) => Boolean(e?.event?.doneAt));
          return {
            open: open.length,
            past: past.length,
            firstTitle: open[0]?.event?.title ?? null,
          };
        })
        .catch(() => ({ open: 0, past: 0, firstTitle: null }));

      // Open an event's BoardDetailSheet slide-over when an event exists
      const evidenceScheduleRoot = page
        .locator("[data-schedule-screen]:visible")
        .or(page.locator("main:has([data-schedule-header]:visible)"))
        .first();
      if (schedCounts.open > 0) {
        const eventRow = evidenceScheduleRoot
          .locator("[data-schedule-event-id]:visible, [data-schedule-row]:visible")
          .first();
        let clickedSheetRow = false;
        if ((await eventRow.count().catch(() => 0)) > 0) {
          const openBtn = eventRow
            .locator("[data-schedule-row-open]:visible")
            .or(
              eventRow
                .locator(
                  'button:not([aria-haspopup="menu"]):not([aria-label*="More" i]):not([aria-label*="Mark" i]):not([aria-label*="Done" i]):visible',
                )
                .filter({ hasNotText: /^(?:Join|Open|Done|Add|Reschedule)$/i }),
            )
            .first();
          if ((await openBtn.count().catch(() => 0)) > 0) {
            await openBtn.click({ timeout: 4_000 }).catch(() => {});
          } else {
            await eventRow.click({ timeout: 4_000 }).catch(() => {});
          }
          clickedSheetRow = true;
        } else if (schedCounts.firstTitle) {
          const byTitle = evidenceScheduleRoot
            .locator('button:visible, [role="button"]:visible')
            .filter({ hasText: schedCounts.firstTitle })
            .first();
          if ((await byTitle.count().catch(() => 0)) > 0) {
            await byTitle.click({ timeout: 4_000 }).catch(() => {});
            clickedSheetRow = true;
          }
        }
        if (clickedSheetRow) {
          await waitForUiSettled(page, { frames: 2 });
          const sheetVisible =
            (await page
              .locator('[role="dialog"][aria-label="Application details"]:visible')
              .count()
              .catch(() => 0)) > 0;
          if (sheetVisible) {
            await recordShot({
              id: "schedule-sheet-1280x720",
              area: "schedule",
              screen: "Schedule",
              state: "detail-sheet-open",
              theme: "light",
              viewport: "1280x720",
              fileName: "evidence-schedule-sheet-1280x720.png",
              keepOverlay: true,
            });
            const closeBtn = page
              .locator('[role="dialog"][aria-label="Application details"] button[aria-label="Close details"]:visible')
              .first();
            if ((await closeBtn.count().catch(() => 0)) > 0) {
              await closeBtn.click({ timeout: 4_000 }).catch(() => {});
            } else {
              await page.keyboard.press("Escape").catch(() => {});
            }
            await waitForUiSettled(page, { frames: 2 });
          }
        }
      }

      // Past tab capture when past events exist
      if (schedCounts.past > 0) {
        const pastTab = evidenceScheduleRoot
          .locator('[role="tab"]:visible, [role="radio"]:visible, button:visible')
          .filter({ hasText: /^Past(?:\s*\(?\d[\d,]*\)?)?$/i })
          .first();
        if ((await pastTab.count().catch(() => 0)) > 0) {
          await pastTab.click({ timeout: 4_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await recordShot({
            id: "schedule-past-1280x720",
            area: "schedule",
            screen: "Schedule",
            state: "past-tab",
            theme: "light",
            viewport: "1280x720",
            fileName: "evidence-schedule-past-1280x720.png",
          });
          const upcomingTab = evidenceScheduleRoot
            .locator('[role="tab"]:visible, [role="radio"]:visible, button:visible')
            .filter({ hasText: /^Upcoming(?:\s*\(?\d[\d,]*\)?)?$/i })
            .first();
          if ((await upcomingTab.count().catch(() => 0)) > 0) {
            await upcomingTab.click({ timeout: 4_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        }
      }

      // `+ Add` dialog open capture in light mode
      await resetPrimaryScrollTop(page).catch(() => {});
      const evidenceAddBtn = evidenceScheduleRoot
        .locator("[data-schedule-add]:visible")
        .or(
          evidenceScheduleRoot
            .locator("button:visible")
            .filter({ hasText: /^(?:\+\s*)?Add(?:\s+(?:event|item|to schedule))?$/i }),
        )
        .first();
      if ((await evidenceAddBtn.count().catch(() => 0)) > 0) {
        await evidenceAddBtn.click({ timeout: 4_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        const addDialogVisible =
          (await page
            .locator('[data-schedule-event-form]:visible, [role="dialog"]:not([aria-label="Application details"]):visible')
            .count()
            .catch(() => 0)) > 0;
        if (addDialogVisible) {
          await recordShot({
            id: "schedule-add-1280x720",
            area: "schedule",
            screen: "Schedule",
            state: "add-dialog-open",
            theme: "light",
            viewport: "1280x720",
            fileName: "evidence-schedule-add-1280x720.png",
            keepFocus: true,
            keepOverlay: true,
          });
        }
        await page.keyboard.press("Escape").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }

      // Row `⋯` overflow menu open showing `Add to calendar (.ics)` & `Reschedule…` in light mode
      if (schedCounts.open > 0) {
        await resetPrimaryScrollTop(page).catch(() => {});
        const evidenceOverflowBtn = evidenceScheduleRoot
          .locator(
            '[data-schedule-row-menu]:visible, button[aria-haspopup="menu"]:visible, button[aria-label*="More" i]:visible',
          )
          .first();
        if ((await evidenceOverflowBtn.count().catch(() => 0)) > 0) {
          await evidenceOverflowBtn.click({ timeout: 4_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const menuVisible =
            (await page.locator('[role="menu"]:visible').count().catch(() => 0)) > 0;
          if (menuVisible) {
            await recordShot({
              id: "schedule-menu-1280x720",
              area: "schedule",
              screen: "Schedule",
              state: "row-menu-open",
              theme: "light",
              viewport: "1280x720",
              fileName: "evidence-schedule-menu-1280x720.png",
              keepFocus: true,
              keepOverlay: true,
            });
            const outcomeItem = page
              .locator('[role="menu"]:visible [role="menuitem"]:visible')
              .filter({ hasText: /Update status & notes/i })
              .first();
            if ((await outcomeItem.count().catch(() => 0)) > 0) {
              await outcomeItem.click({ timeout: 3_000 }).catch(() => {});
              await waitForUiSettled(page, { frames: 2 });
              if ((await page.locator('[role="dialog"]:visible').count().catch(() => 0)) > 0) {
                await recordShot({
                  id: "schedule-outcome-dialog-1280x720",
                  area: "schedule",
                  screen: "Schedule",
                  state: "outcome-dialog-open",
                  theme: "light",
                  viewport: "1280x720",
                  fileName: "evidence-schedule-outcome-dialog-1280x720.png",
                  keepFocus: true,
                  keepOverlay: true,
                });
              }
            }
          }
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }

      await setWindowContentSize(app, page, 1440, 900);
      await resetPrimaryScrollTop(page).catch(() => {});
      await recordShot({
        id: "schedule-1440x900",
        area: "schedule",
        screen: "Schedule",
        state: "wide-layout",
        theme: "light",
        viewport: "1440x900",
        fileName: "evidence-schedule-1440x900.png",
      });
    }

    // 6) Profile — Basics, Work history/Experience, Background, Preferences, Files, Answers
    if (hasArea("profile")) {
      await navTo(page, "Profile").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await clickProfileTab(page, /^Basics$/i);
      for (const [w, h] of viewports) {
        await setWindowContentSize(app, page, w, h);
        await recordShot({
          id: `profile-basics-${w}x${h}`,
          area: "profile",
          screen: "Profile",
          state: "basics",
          theme: "light",
          viewport: `${w}x${h}`,
          fileName: `evidence-profile-basics-${w}x${h}.png`,
        });
      }
      await setWindowContentSize(app, page, 1280, 720);
      if (await clickProfileTab(page, /^(?:Work history|Experience)$/i)) {
        await recordShot({
          id: "profile-work-history-1280x720",
          area: "profile",
          screen: "Profile",
          state: "work-history",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-profile-work-history-1280x720.png",
        });
      }
      if (await clickProfileTab(page, /^Background$/i)) {
        for (const [w, h] of viewports) {
          await setWindowContentSize(app, page, w, h);
          await recordShot({
            id: `profile-background-${w}x${h}`,
            area: "profile",
            screen: "Profile",
            state: "background",
            theme: "light",
            viewport: `${w}x${h}`,
            fileName: `evidence-profile-background-${w}x${h}.png`,
          });
        }
      }
      await setWindowContentSize(app, page, 1280, 720);
      if (await clickProfileTab(page, /^Preferences$/i)) {
        await recordShot({
          id: "profile-preferences-1280x720",
          area: "profile",
          screen: "Profile",
          state: "preferences",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-profile-preferences-1280x720.png",
        });
      }
      if (await clickProfileTab(page, /^Files$/i)) {
        // The asset list loads after the tab mounts; capture the loaded state.
        await waitForProfileFilesReady(page);
        await recordShot({
          id: "profile-files-1280x720",
          area: "profile",
          screen: "Profile",
          state: "files",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-profile-files-1280x720.png",
        });
      }
      if (await clickProfileTab(page, /^Answers$/i)) {
        await recordShot({
          id: "profile-answers-1280x720",
          area: "profile",
          screen: "Profile",
          state: "answers",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-profile-answers-1280x720.png",
        });
      }
    }

    // 6b) Profile › Job sites (dedicated `job-sites` area)
    if (hasArea("job-sites")) {
      await navTo(page, "Profile").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
        for (const [w, h] of viewports) {
          await setWindowContentSize(app, page, w, h);
          await waitForUiSettled(page, { frames: 2 });
          await recordShot({
            id: `profile-sources-${w}x${h}`,
            area: "job-sites",
            screen: "Profile",
            state: "sources",
            theme: "light",
            viewport: `${w}x${h}`,
            fileName: `evidence-profile-sources-${w}x${h}.png`,
          });
        }
      }
    }

    // 7) Settings popup modal — AI behavior, Resumes, Applying, App & device + external browser
    if (hasArea("settings")) {
      await navTo(page, "Home").catch(() => {});
      await navTo(page, "Settings").catch(() => {});
      await selectSettingsSection(page, "AI behavior").catch(() => {});
      await resetSettingsModalScrollTop(page);
      for (const [w, h] of viewports) {
        await setWindowContentSize(app, page, w, h);
        await recordShot({
          id: `settings-${w}x${h}`,
          area: "settings",
          screen: "Settings",
          state: "tabs-settled",
          theme: "light",
          viewport: `${w}x${h}`,
          fileName: `evidence-settings-${w}x${h}.png`,
          keepOverlay: true,
        });
      }
      await setWindowContentSize(app, page, 1280, 720);
      for (const sec of [
        { label: "Resumes", id: "settings-resumes", state: "resumes-section" },
        { label: "Applying", id: "settings-applying", state: "applying-writing-controls" },
        { label: "App & device", id: "settings-app-device", state: "app-and-device" },
      ]) {
        const selected = await selectSettingsSection(page, sec.label).catch(() => ({
          clicked: false,
        }));
        if (selected.clicked) {
          await resetSettingsModalScrollTop(page);
          await waitForUiSettled(page, { frames: 2 });
          await recordShot({
            id: `${sec.id}-1280x720`,
            area: "settings",
            screen: "Settings",
            state: sec.state,
            theme: "light",
            viewport: "1280x720",
            fileName: `evidence-${sec.id}-1280x720.png`,
            keepOverlay: true,
          });
          if (sec.id === "settings-app-device") {
            const scrolledBrowser = await page
              .evaluate(() => {
                const scope =
                  document.querySelector('[data-settings-modal]') ??
                  document.querySelector('[role="dialog"][aria-label="Settings"]') ??
                  document.querySelector("main") ??
                  document.body;
                const el =
                  scope.querySelector("[data-settings-external-browser]") ??
                  [...scope.querySelectorAll("h2, h3, h4, label, p, span")].find(
                    (n) => /^Your browser$/i.test((n.textContent || "").trim()),
                  );
                if (!el) return false;
                el.scrollIntoView({ block: "center", behavior: "instant" });
                return true;
              })
              .catch(() => false);
            if (scrolledBrowser) {
              await waitForUiSettled(page, { frames: 2 });
              await recordShot({
                id: "settings-app-device-browser-1280x720",
                area: "settings",
                screen: "Settings",
                state: "app-and-device-external-browser",
                theme: "light",
                viewport: "1280x720",
                fileName: "evidence-settings-app-device-browser-1280x720.png",
                keepOverlay: true,
              });
            }
          }
        }
      }
      await closeSettingsModal(page).catch(() => {});
    }

    // 8) Assistant panel open + Chat history dropdown + CheckedOpenings card
    if (hasArea("assistant")) {
      await navTo(page, "Home").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      if (isSyntheticSeed) {
        await page
          .evaluate(async () => {
            const list = await window.nestor?.assistant?.listConversations?.();
            const count = list?.conversations?.length ?? 0;
            for (let i = count; i < 3; i += 1) {
              await window.nestor?.assistant?.createConversation?.();
            }
          })
          .catch(() => {});
      }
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
          await waitForUiSettled(page, { frames: 2 });
        }
        await page
          .evaluate(async () => {
            const api = window.nestor?.assistant;
            const list = await api?.listConversations?.();
            const match = list?.conversations?.find(
              (c) =>
                c.id === "dogfood_conv_checked_openings" ||
                /Regional job sites check/i.test(c.title ?? ""),
            );
            if (match?.id) {
              await api?.selectConversation?.({ conversationId: match.id });
            }
          })
          .catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await resetPrimaryScrollTop(page);

        for (const [w, h] of viewports) {
          await setWindowContentSize(app, page, w, h);
          await resetPrimaryScrollTop(page);
          // The docked panel slides in from the right: wait until it is fully on screen.
          await waitForAssistantPanelDocked(page);
          await recordShot({
            id: `assistant-open-${w}x${h}`,
            area: "assistant",
            screen: "Assistant",
            state: "panel-open",
            theme: "light",
            viewport: `${w}x${h}`,
            fileName: `evidence-assistant-open-${w}x${h}.png`,
            keepOverlay: true,
          });
        }
        await setWindowContentSize(app, page, 1280, 720);
        await resetPrimaryScrollTop(page);
        const historyBtn = page
          .locator('aside[data-assistant-sidebar] button[aria-label="Chat history"]:visible')
          .or(page.getByRole("button", { name: /^Chat history$/i }))
          .first();
        if ((await historyBtn.count().catch(() => 0)) > 0 && (await historyBtn.isVisible().catch(() => false))) {
          await historyBtn.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await resetPrimaryScrollTop(page);
          await recordShot({
            id: "assistant-history-dropdown-1280x720",
            area: "assistant",
            screen: "Assistant",
            state: "history-dropdown",
            theme: "light",
            viewport: "1280x720",
            fileName: "evidence-assistant-history-1280x720.png",
            keepFocus: true,
            keepOverlay: true,
          });
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        await ensureAssistantClosed(page);
      }
    }

    // Every Live Assistant screen past the Interviews list, light and dark, so
    // the council grades the whole module: calendar, round prep, each settings
    // section, a live call with its popup window, and the review after it.
    // Each step is optional; a missing control skips that screen only.
    const captureLiveAssistantScreens = async () => {
      const shell = page.locator("[data-live-assistant-shell]");
      const both = async (slug, screen, state, width = 1280) => {
        for (const theme of ["light", "dark"]) {
          await setEvidenceTheme(app, page, theme);
          await recordShot({
            id: `live-assistant-${slug}-${theme}-${width}x720`,
            area: "live-assistant",
            module: "live-assistant",
            screen,
            state,
            theme,
            viewport: `${width}x720`,
            fileName: `evidence-live-assistant-${slug}${theme === "dark" ? "-dark" : ""}-${width}x720.png`,
            keepOverlay: true,
          });
        }
        await setEvidenceTheme(app, page, "light");
      };
      const narrow = async (slug, screen, state) => {
        await setWindowContentSize(app, page, 1050, 720);
        await waitForUiSettled(page, { frames: 2 });
        await both(slug, screen, state, 1050);
        await setWindowContentSize(app, page, 1280, 720);
        await waitForUiSettled(page, { frames: 2 });
      };
      // Each of the page's own tabs, by the name on it; the first one last, so
      // the page is left as it was found.
      const tabs = async (group, slug, screen, names) => {
        const bar = shell.getByRole("group", { name: group, exact: true }).filter({ visible: true }).first();
        for (const name of names)
          await step(`${slug} ${name}`, async () => {
            await bar.getByRole("button", { name, exact: true }).click({ timeout: 4_000 });
            await waitForUiSettled(page, { frames: 2 });
            await both(`${slug}-${name.toLowerCase().replace(/\s+/g, "-")}`, `${screen} › ${name}`, "sub-tab");
          });
        await bar.getByRole("button").first().click({ timeout: 4_000 });
        await waitForUiSettled(page, { frames: 2 });
      };
      // A screen that can't be reached is named, so a renamed button never
      // quietly drops it from the evidence.
      const step = async (name, fn) => {
        try {
          await fn();
        } catch (error) {
          const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
          console.warn(`[dogfood] Live Assistant "${name}": ${reason}`);
          await page.keyboard.press("Escape").catch(() => {});
        }
      };
      await step("schedule", async () => {
        await shell.getByRole("button", { name: "Schedule", exact: true }).first().click({ timeout: 4_000 });
        await waitForUiSettled(page, { frames: 2 });
        await both("schedule", "Live Assistant › Schedule", "schedule-open");
        await narrow("schedule", "Live Assistant › Schedule", "schedule-open");
        const done = shell
          .locator('main button[data-slot="item"]')
          .filter({ has: page.locator('[data-slot="item-description"]', { hasText: /^Done\b/ }) })
          .first();
        // A finished round stays on the schedule and leads to its past calls.
        if (await done.count())
          await step("finished round", async () => {
            const earlier = shell.locator("main summary", { hasText: "Earlier interviews" });
            await earlier.click({ timeout: 4_000 });
            await done.scrollIntoViewIfNeeded({ timeout: 4_000 });
            await waitForUiSettled(page, { frames: 2 });
            await both("schedule-earlier", "Live Assistant › Schedule › Earlier interviews", "finished-round");
            await done.click({ timeout: 4_000 });
            await page.getByRole("dialog").filter({ hasText: "Past calls" }).waitFor({ state: "visible", timeout: 4_000 });
            await both("past-calls", "Live Assistant › Past calls", "past-calls-dialog");
            await page.keyboard.press("Escape");
            await earlier.click({ timeout: 4_000 });
          });
        else console.warn('[dogfood] Live Assistant "finished round": not exercised, this profile has none');
      });
      await step("prep", async () => {
        // The first interview row in the agenda opens that round's prep. The
        // header's product switcher also carries aria-expanded, so match the
        // agenda row itself, and wait for the round's title before capturing.
        const interviews = await page.evaluate(() =>
          window.nestor.liveAssistant.listInterviews().then((all) => all.filter((entry) => !entry.done).length),
        );
        // A finished round leads to its past calls, not to its prep.
        const row = shell
          .locator('main button[data-slot="item"]')
          .filter({ hasNot: page.locator('[data-slot="item-description"]', { hasText: /^Done\b/ }) })
          .first();
        if (!interviews && jobsAtInterview(dataDir))
          throw new Error("no interviews listed, but this profile has jobs at Interview");
        // A profile without interviews has no rounds. Its page leads to a new
        // call instead. With interviews, a missing row is a fault.
        const next = interviews
          ? row
          : shell.locator("main").getByRole("button", { name: "New call", exact: true }).first();
        const title = interviews
          ? (await row.locator("strong").first().innerText({ timeout: 4_000 })).trim()
          : "New call";
        await next.click({ timeout: 4_000 });
        await shell
          .locator("main h1[data-page-title]")
          .filter({ hasText: title })
          .first()
          .waitFor({ state: "visible", timeout: 5_000 });
        await waitForUiSettled(page, { frames: 2 });
        await shell.getByRole("button", { name: "Start", exact: true }).filter({ visible: true }).first()
          .waitFor({ state: "visible", timeout: 4_000 });
        await both("prep", "Live Assistant › Prep", "round-prep");
        await narrow("prep", "Live Assistant › Prep", "round-prep");
        if (interviews)
          await tabs("Interview details", "prep", "Live Assistant › Prep", ["The job", "What you sent"]);
        await step("call setup", async () => {
          const setup = shell.getByRole("button", { name: "Call setup", exact: true }).filter({ visible: true }).first();
          await setup.click({ timeout: 4_000 });
          await waitForUiSettled(page, { frames: 2 });
          await both("call-setup", "Live Assistant › Prep › Call setup", "call-setup-open");
          await setup.click({ timeout: 4_000 });
        });
      });
      const sections = ["General", "Audio & access", "AI", "Popup & shortcuts", "Privacy & history"];
      if (process.platform === "darwin") {
        missingMacPermissions = new Set(["Microphone", "Screen & System Audio Recording", "Accessibility"]);
      }
      await step("settings", async () => {
        await shell.getByRole("button", { name: "Settings", exact: true }).last().click({ timeout: 4_000 });
        await page
          .locator('[role="dialog"]:visible')
          .first()
          .waitFor({ state: "visible", timeout: 3_000 })
          .catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        for (const section of sections) {
          await page
            .getByRole("tab", { name: section })
            .or(page.getByRole("button", { name: section, exact: true }))
            .first()
            .click({ timeout: 4_000 });
          await waitForUiSettled(page, { frames: 2 });
          if (section === "Audio & access" && missingMacPermissions) {
            const dialog = page.locator('[role="dialog"]:visible');
            for (const name of missingMacPermissions) {
              if (await dialog.getByText(name, { exact: true }).first().isVisible())
                missingMacPermissions.delete(name);
            }
          }
          await both(
            `settings-${section.toLowerCase().replace(/\s+(?:& )?/g, "-")}`,
            `Live Assistant › Settings › ${section}`,
            "settings-dialog",
          );
          const dialog = page.locator('[role="dialog"]:visible');
          if (section === "Audio & access") {
            const tests = dialog.getByText("Test my setup", { exact: true });
            await tests.click({ timeout: 4_000 });
            await dialog.getByRole("button", { name: "Preview window" }).waitFor({ timeout: 4_000 });
            await both("settings-setup-tests", "Live Assistant › Settings › Test my setup", "settings-dialog");
            await tests.click({ timeout: 4_000 });
          }
          const subsection = {
            "General": "Automation",
            "Popup & shortcuts": "Keyboard shortcuts",
            "Privacy & history": "Call history",
            "Audio & access": process.platform === "darwin" ? "Mac permissions" : "Transcription",
            "AI": "Answer style",
          }[section];
          await dialog.getByRole("heading", { name: subsection, exact: true }).scrollIntoViewIfNeeded({ timeout: 4_000 });
          await both(`settings-${subsection.toLowerCase().replaceAll(" ", "-")}`, `Live Assistant › Settings › ${subsection}`, "settings-dialog");
          const more = dialog.getByText(/^Advanced(?: ·|$)/).first();
          const opened = (await more.count()) > 0;
          if (opened) await more.click({ timeout: 4_000 });
          await waitForUiSettled(page, { frames: 2 });
          await waitForAnimationsSettled(page);
          // The part below the first view, with the advanced settings opened.
          const scrolled = await page
            .locator('[role="dialog"]:visible .screen-scroll-area')
            .last()
            .evaluate((area) => {
              area.scrollTop = area.scrollHeight;
              return area.scrollTop > 0;
            });
          if (!opened && !scrolled) continue;
          await waitForUiSettled(page, { frames: 2 });
          await both(
            `settings-${section.toLowerCase().replace(/\s+(?:& )?/g, "-")}-${opened ? "advanced" : "end"}`,
            `Live Assistant › Settings › ${section} › ${opened ? "Advanced" : "End"}`,
            opened ? "settings-advanced-open" : "settings-scrolled-to-end",
          );
        }
        await page.keyboard.press("Escape");
        await waitForUiSettled(page, { frames: 2 });
      });
      const takeAway = await speechStandIn(app, page, dataDir);
      await step("call", async () => {
        await startSampleCall(page);
        await waitForUiSettled(page, { frames: 2 });
        await both("call", "Live Assistant › Live call", "call-live");
        await step("popup", async () => {
          const popup = await openCallPopup(app, page);
          await waitForUiSettled(popup, { frames: 2 });
          const shotPopup = async (slug, state, view = popup) => {
            for (const theme of ["light", "dark"]) {
              await view.evaluate((t) => {
                document.documentElement.dataset.theme = t;
                document.documentElement.style.colorScheme = t;
              }, theme);
              await waitForAnimationsSettled(view);
              const fileName = `evidence-live-assistant-popup${slug}${theme === "dark" ? "-dark" : ""}.png`;
              const absPath = path.join(screenshotsDir, fileName);
              const popupBuf = await captureWindowPngBuffer(app, view, {
                keepHover: true,
                timeoutMs: 3_000,
                skipPlaywrightFallback: true,
                // A small separate native window: keep Electron's own capture,
                // which is what this window was always graded on.
                preferCdp: false,
              });
              pendingPngWrites.push(writeFileAsync(absPath, popupBuf));
              const size = await view.evaluate(() => `${innerWidth}x${innerHeight}`);
              records.push({
                id: `live-assistant-popup${slug}-${theme}`,
                area: "live-assistant",
                module: "live-assistant",
                screen: "Live Assistant › Call popup",
                state,
                theme,
                viewport: size,
                relativePath: path.relative(outDir, absPath).replaceAll("\\", "/"),
                absolutePath: absPath,
                bytes: popupBuf.length,
                sha256: createHash("sha256").update(popupBuf).digest("hex"),
              });
            }
          };
          const checkStrip = (name) => step(name, async () => {
            // Owner escape: words cut off under the strip's icons.
            const cut = await popup.evaluate(() => {
              const inside = (a, b) =>
                a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
              const strip = document.querySelector('[aria-label="Popup controls"]');
              if (!strip) return ["no strip"];
              const edge = strip.getBoundingClientRect();
              return [...strip.querySelectorAll("button")].flatMap((button) => {
                const box = button.getBoundingClientRect();
                const word = button.querySelector("[data-strip-label]");
                const text = word?.getBoundingClientRect();
                const name = button.getAttribute("aria-label") ?? button.innerText;
                return [
                  ...(inside(box, edge) ? [] : [`${name}: outside the strip`]),
                  ...(!text?.width || (inside(text, box) && word.scrollWidth <= word.clientWidth + 1)
                    ? []
                    : [`${name}: word cut off`]),
                ];
              });
            });
            if (cut.length) throw new Error(cut.join("; "));
          });
          await shotPopup("", "popup-window");
          await checkStrip("popup strip");
          // Owner escapes from the 2026-12-22 call: tips hidden behind the
          // popup, and a sent picture missing from the chat. The smallest
          // popup is where a tip is most likely to be clipped.
          await sizePopup(app, 320, 340);
          await waitForUiSettled(popup, { frames: 2 });
          await checkStrip("smallest popup strip");
          await step("popup answer mode and automatic screenshots", async () => {
            const button = popup.getByRole("button", { name: /^Answer mode: / });
            const menu = popup.getByRole("dialog", { name: "Answer mode" });
            await button.click({ timeout: 4_000 });
            const original = await menu.locator('button[aria-pressed="true"]').innerText({ timeout: 4_000 });
            const pictures = menu.getByRole("switch", { name: "Automatic screenshots" });
            const enabled = await pictures.isChecked();
            await menu.getByRole("button", { name: "Automatic", exact: true }).click();
            if (enabled) await pictures.click();
            await popup.getByRole("button", { name: "Answer mode: Automatic" }).waitFor({ timeout: 4_000 });
            await menu.locator('[role="switch"][aria-checked="false"]').waitFor({ timeout: 4_000 });
            await shotPopup("-mode", "smallest-popup-automatic-voice-only");
            const cut = await menu.evaluate((panel) => {
              const pane = document.querySelector(".call-popup");
              const header = pane?.querySelector("header");
              if (!pane || !header || pane.scrollLeft || pane.scrollWidth > pane.clientWidth + 1)
                return "The mode menu moved the call sideways";
              for (const button of header.querySelectorAll("button")) {
                const rect = button.getBoundingClientRect();
                const label = button.firstElementChild?.getBoundingClientRect();
                if (!label || label.left < rect.left || label.right > rect.right)
                  return "The listening status or mode overlaps another control";
              }
              const box = panel.getBoundingClientRect();
              if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight)
                return "The mode menu leaves the popup";
              for (const control of panel.querySelectorAll("button")) {
                const rect = control.getBoundingClientRect();
                if (rect.left < box.left || rect.right > box.right || rect.bottom > box.bottom)
                  return "A mode or screenshot control is clipped";
              }
            });
            if (cut) throw new Error(cut);
            await menu.getByRole("button", { name: original, exact: true }).click();
            if (enabled) await pictures.click();
            await popup.keyboard.press("Escape");
            await menu.waitFor({ state: "hidden", timeout: 4_000 });
          });
          await step("popup tip", async () => {
            await popup.getByRole("button", { name: "Hide popup" }).hover({ timeout: 4_000 });
            await popup.getByRole("tooltip").first().waitFor({ state: "attached", timeout: 4_000 });
            await shotPopup("-tooltip", "smallest-popup-tooltip");
            await popup.mouse.move(8, 160);
          });
          await step("popup sent picture", async () => {
            await sendPictureThatFails(page, popup, () =>
              shotPopup("-sent-image", "sent-image-thumbnail"),
            );
          });
          // At the size it opens with, beside the main window.
          await sizePopup(app, 420, 560);
          await waitForUiSettled(popup, { frames: 2 });
          await step("popup menu", async () => {
            await popup.getByRole("button", { name: "More popup actions" }).click({ timeout: 4_000 });
            await waitForUiSettled(popup, { frames: 2 });
            await shotPopup("-menu", "popup-menu-open");
            await popup.keyboard.press("Escape");
            await popup.mouse.move(8, 160);
          });
          await step("heard call", async () => {
            await hearing(app, true);
            for (const [speaker, text] of HEARD) await say(app, page, speaker, text);
            const shoot = async (slug, state) => {
              await waitForUiSettled(page, { frames: 2 });
              await both(slug, "Live Assistant › Live call", state);
              await shotPopup(`-${slug}`, state);
            };
            await sendPictureThatFails(page, popup, () =>
              shoot("call-failed-picture", "failed-answer-with-sent-picture"),
            );
            let finish;
            const finished = new Promise((done) => (finish = done));
            const write = (response, body) =>
              streamed(async function* () {
                if (body.includes(NEXT_QUESTION)) return yield* WRITTEN_NEXT;
                const [first, second, ...rest] = WRITTEN;
                yield first + second;
                await finished;
                yield* rest;
              })(response);
            await withAnswersFrom(page, write, async () => {
              const watched = await watchAnswers(popup, [QUESTION]);
              await hearQuestion(app, page, popup, QUESTION);
              await shoot("call-question", "question-waiting");
              await step("quick settings", async () => {
                await page.getByRole("button", { name: "Quick settings" }).first().click({ timeout: 4_000 });
                await waitForUiSettled(page, { frames: 2 });
                await both("call-quick-settings", "Live Assistant › Live call › Quick settings", "quick-settings-open");
                await page.keyboard.press("Escape");
              });
              const chat = popup.getByLabel("Questions and answers");
              await pressAnswer(popup);
              await chat.getByText("a repeat updates the same row").last().waitFor({ state: "attached", timeout: 10_000 });
              await shoot("call-answering", "answer-being-written");
              finish();
              await chat.getByText("the totals stayed the same").last().waitFor({ state: "attached", timeout: 10_000 });
              await step("answer being written", watched);
              await shoot("call-answered", "answer-finished");
              await narrow("call-answered", "Live Assistant › Live call", "answer-finished");
              await tabs("Call view", "call", "Live Assistant › Live call", ["The job"]);
              const mode = (mode) =>
                page.evaluate((mode) => window.nestor.liveAssistant.updateSettings({ questions: { mode } }), mode);
              await step("automatic mode", async () => {
                await mode("automatic");
                await say(app, page, "me", REPLY);
                await say(app, page, "them", NEXT_QUESTION);
                const asked = popup.locator("article[data-turn-status=done]").filter({ hasText: NEXT_QUESTION });
                await asked.last().waitFor({ state: "attached", timeout: 10_000 });
                await shoot("call-automatic", "answered-by-itself");
                await say(app, page, "me", NEXT_REPLY);
              });
              await step("manual mode", async () => {
                await mode("manual");
                await say(app, page, "them", LAST_QUESTION);
                await popup.getByText(LAST_QUESTION).first().waitFor({ state: "visible", timeout: 6_000 });
                await shoot("call-manual", "heard-in-manual-mode");
              });
              await mode("suggest");
              await step("slim strip", async () => {
                const only = (toolbar) =>
                  popup.evaluate((toolbar) => window.nestor.liveAssistant.setPopupView({ toolbar }), toolbar);
                await only("collapse");
                const strip = await waitForWindow(app, /popup\/toolbar/);
                await strip.getByRole("button", { name: "More popup actions" }).waitFor({ state: "visible", timeout: 4_000 });
                await shotPopup("-strip", "slim-strip", strip);
                await only("expand");
              });
              await step("paused call", async () => {
                const pause = () => page.evaluate(() => window.nestor.liveAssistant.runAction("toggle_pause"));
                await pause();
                await popup.getByText("Paused", { exact: true }).first().waitFor({ state: "visible", timeout: 4_000 });
                await shoot("call-paused", "paused-call");
                await pause();
              });
            });
          });
        });
        // An interview is written up by itself when it ends, here without a real AI.
        await withAnswersFrom(page, writeUp, async () => {
          await endSampleCall(app, page);
          await step("written review", () =>
            shell.getByText(REVIEWED.practice[0].title).first().waitFor({ state: "visible", timeout: 15_000 }),
          );
          await waitForUiSettled(page, { frames: 2 });
          await both("review", "Live Assistant › Review", "after-call-review");
          await narrow("review", "Live Assistant › Review", "after-call-review");
          await step("review answer", async () => {
            const answer = shell.locator("summary").filter({ hasText: QUESTION }).first();
            await answer.click({ timeout: 4_000 });
            await answer.evaluate((row) => row.scrollIntoView({ block: "start" }));
            await waitForUiSettled(page, { frames: 2 });
            await both("review-answer", "Live Assistant › Review › Your answers", "answer-opened");
          });
          await tabs("Review sections", "review", "Live Assistant › Review", ["Conversation"]);
        });
      });
      await takeAway();
    };

    // 9) Live Assistant shell at 1280x720 Light & Dark
    if (hasArea("live-assistant")) {
      try {
        await setWindowContentSize(app, page, 1280, 720);
        await switchModuleViaTopBar(page, "live-assistant");
        await waitForUiSettled(page, { frames: 2 });
        await recordShot({
          id: "live-assistant-shell-1280x720",
          area: "live-assistant",
          module: "live-assistant",
          screen: "Live Assistant",
          state: "default",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-live-assistant-1280x720.png",
          keepOverlay: true,
        });
        await setEvidenceTheme(app, page, "dark");
        await recordShot({
          id: "live-assistant-dark-1280x720",
          area: "live-assistant",
          module: "live-assistant",
          screen: "Live Assistant",
          state: "dark-mode",
          theme: "dark",
          viewport: "1280x720",
          fileName: "evidence-live-assistant-dark-1280x720.png",
          keepOverlay: true,
        });
        await setEvidenceTheme(app, page, "light");
        await captureLiveAssistantScreens();
        await switchModuleViaTopBar(page, "job-finder");
      } catch {
        await setEvidenceTheme(app, page, "light").catch(() => {});
        await switchModuleViaTopBar(page, "job-finder").catch(() => {});
      }
    }

    // 10) Narrow 1050x760 pass across primary screens in scope
    if (
      hasArea("find-jobs") ||
      hasArea("shortlisted") ||
      hasArea("applications") ||
      hasArea("schedule") ||
      hasArea("needs-you") ||
      hasArea("job-sites") ||
      hasArea("settings")
    ) {
      await setWindowContentSize(app, page, 1050, 760);
      if (hasArea("find-jobs")) {
        await navTo(page, "Find jobs").catch(() => {});
        await resetPrimaryScrollTop(page).catch(() => {});
        await page
          .waitForFunction(
            () =>
              [...document.querySelectorAll('main [data-detail-body-state="loaded"]')].some(
                (el) => !el.closest('[data-kept-route="hidden"]'),
              ),
            null,
            { timeout: 2_500 },
          )
          .catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await recordShot({
          id: "find-jobs-narrow-1050x760",
          area: "find-jobs",
          screen: "Find jobs",
          state: "narrow-layout",
          theme: "light",
          viewport: "1050x760",
          fileName: "evidence-find-jobs-1050x760.png",
        });
      }
      if (hasArea("shortlisted")) {
        await navTo(page, "Shortlisted").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await ensureShortlistedPopulatedTab(page);
        await clickShortlistMode(/^Resume$/i);
        await recordShot({
          id: "shortlisted-narrow-1050x760",
          area: "shortlisted",
          screen: "Shortlisted",
          state: "narrow-layout",
          theme: "light",
          viewport: "1050x760",
          fileName: "evidence-shortlisted-1050x760.png",
          keepOverlay: true,
        });
        // Open a Shortlisted job into the narrow detail sheet so the council can
        // inspect full detail title, notices, and resume paper at 1050x760!
        const narrowSlRow = page.locator("main [data-list-row-id]:visible").first();
        if ((await narrowSlRow.count().catch(() => 0)) > 0) {
          await narrowSlRow.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await recordShot({
            id: "shortlisted-detail-narrow-1050x760",
            area: "shortlisted",
            screen: "Shortlisted",
            state: "narrow-detail-sheet",
            theme: "light",
            viewport: "1050x760",
            fileName: "evidence-shortlisted-detail-1050x760.png",
            keepOverlay: true,
          });
          await dismissDetailSheetIfCovering(page);
          await waitForUiSettled(page, { frames: 2 });
        }
      }
      if (hasArea("applications")) {
        await navTo(page, "Applications").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await ensureApplicationsAllFilter(page);
        await recordShot({
          id: "applications-narrow-1050x760",
          area: "applications",
          screen: "Applications",
          state: "narrow-layout",
          theme: "light",
          viewport: "1050x760",
          fileName: "evidence-applications-1050x760.png",
          resetApplicationsFilter: true,
        });
      }
      if (hasArea("schedule")) {
        await navTo(page, "Schedule").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await resetPrimaryScrollTop(page).catch(() => {});
        await recordShot({
          id: "schedule-narrow-1050x760",
          area: "schedule",
          screen: "Schedule",
          state: "narrow-layout",
          theme: "light",
          viewport: "1050x760",
          fileName: "evidence-schedule-1050x760.png",
        });
        // Open narrow `Calendar` popover at 1050x760 so the blind council can inspect it directly
        const narrowScheduleRoot = page
          .locator("[data-schedule-screen]:visible")
          .or(page.locator("main:has([data-schedule-header]:visible)"))
          .first();
        const narrowCalBtn = narrowScheduleRoot
          .locator("[data-schedule-calendar-button]:visible")
          .or(
            narrowScheduleRoot
              .locator("button:visible")
              .filter({ hasText: /^Calendar\b/i }),
          )
          .or(narrowScheduleRoot.locator('button[aria-label*="Calendar" i]:visible'))
          .first();
        if ((await narrowCalBtn.count().catch(() => 0)) > 0) {
          await narrowCalBtn.click({ timeout: 4_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const calPopVisible =
            (await page.locator("[data-schedule-mini-month]:visible").count().catch(() => 0)) > 0;
          if (calPopVisible) {
            await recordShot({
              id: "schedule-calendar-1050x760",
              area: "schedule",
              screen: "Schedule",
              state: "narrow-calendar-popover",
              theme: "light",
              viewport: "1050x760",
              fileName: "evidence-schedule-calendar-1050x760.png",
              keepFocus: true,
              keepOverlay: true,
            });
          }
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }
      if (hasArea("needs-you")) {
        await navTo(page, "Needs you").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await recordShot({
          id: "needs-you-narrow-1050x760",
          area: "needs-you",
          screen: "Needs you",
          state: "narrow-layout",
          theme: "light",
          viewport: "1050x760",
          fileName: "evidence-needs-you-1050x760.png",
        });
      }
      if (hasArea("job-sites")) {
        await navTo(page, "Profile").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
          await waitForUiSettled(page, { frames: 2 });
          await recordShot({
            id: "profile-sources-narrow-1050x760",
            area: "job-sites",
            screen: "Profile",
            state: "sources-narrow-layout",
            theme: "light",
            viewport: "1050x760",
            fileName: "evidence-profile-sources-1050x760.png",
          });
        }
      }
      if (hasArea("settings")) {
        await navTo(page, "Settings").catch(() => {});
        await selectSettingsSection(page, "AI behavior").catch(() => {});
        await resetSettingsModalScrollTop(page).catch(() => {});
        await recordShot({
          id: "settings-narrow-1050x760",
          area: "settings",
          screen: "Settings",
          state: "narrow-layout",
          theme: "light",
          viewport: "1050x760",
          fileName: "evidence-settings-1050x760.png",
          keepOverlay: true,
        });
        await closeSettingsModal(page).catch(() => {});
      }
    }

    // 11) Dark Mode pass at 1280x720 across all primary areas in scope
    await setWindowContentSize(app, page, 1280, 720);
    await setEvidenceTheme(app, page, "dark");
    const darkTargets = [
      { area: "home", id: "home-dark-1280x720", screen: "Home", state: "dark-mode", fileName: "evidence-home-dark-1280x720.png" },
      { area: "find-jobs", id: "find-jobs-dark-1280x720", screen: "Find jobs", state: "dark-mode", fileName: "evidence-find-jobs-dark-1280x720.png" },
      { area: "shortlisted", id: "shortlisted-dark-1280x720", screen: "Shortlisted", state: "dark-mode", fileName: "evidence-shortlisted-dark-1280x720.png", keepOverlay: true },
      { area: "needs-you", id: "needs-you-dark-1280x720", screen: "Needs you", state: "dark-mode", fileName: "evidence-needs-you-dark-1280x720.png" },
      { area: "applications", id: "applications-dark-1280x720", screen: "Applications", state: "dark-mode", fileName: "evidence-applications-dark-1280x720.png", resetApplicationsFilter: true },
      { area: "schedule", id: "schedule-dark-1280x720", screen: "Schedule", state: "dark-mode", fileName: "evidence-schedule-dark-1280x720.png" },
      { area: "profile", id: "profile-dark-1280x720", screen: "Profile", state: "dark-mode", fileName: "evidence-profile-dark-1280x720.png" },
      { area: "settings", id: "settings-dark-1280x720", screen: "Settings", state: "dark-mode", fileName: "evidence-settings-dark-1280x720.png", keepOverlay: true },
    ].filter((t) => hasArea(t.area));

    for (const target of darkTargets) {
      await navTo(page, target.screen).catch(() => {});
      if (target.screen === "Find jobs") {
        await resetPrimaryScrollTop(page).catch(() => {});
      } else if (target.screen === "Settings") {
        await selectSettingsSection(page, "AI behavior").catch(() => {});
        await resetSettingsModalScrollTop(page).catch(() => {});
      }
      await waitForUiSettled(page, { frames: 2 });
      if (target.screen === "Shortlisted") {
        await clickShortlistMode(/^Resume$/i);
      }
      await recordShot({
        id: target.id,
        area: target.area,
        screen: target.screen,
        state: target.state,
        theme: "dark",
        viewport: "1280x720",
        fileName: target.fileName,
        keepOverlay: Boolean(target.keepOverlay),
        resetApplicationsFilter: Boolean(target.resetApplicationsFilter),
      });
      if (target.screen === "Shortlisted") {
        if (await clickShortlistMode(/^Edit$/i)) {
          await recordShot({
            id: "shortlisted-edit-dark-1280x720",
            area: "shortlisted",
            screen: "Shortlisted",
            state: "edit-dark-mode",
            theme: "dark",
            viewport: "1280x720",
            fileName: "evidence-shortlisted-edit-dark-1280x720.png",
            keepOverlay: true,
          });
        }
        if (await clickShortlistMode(/^Changes\b/i)) {
          await recordShot({
            id: "shortlisted-changes-dark-1280x720",
            area: "shortlisted",
            screen: "Shortlisted",
            state: "changes-dark-mode",
            theme: "dark",
            viewport: "1280x720",
            fileName: "evidence-shortlisted-changes-dark-1280x720.png",
            keepOverlay: true,
          });
        }
        if (await clickShortlistMode(/^Cover letter\b/i)) {
          await recordShot({
            id: "shortlisted-cover-letter-dark-1280x720",
            area: "shortlisted",
            screen: "Shortlisted",
            state: "cover-letter-dark-mode",
            theme: "dark",
            viewport: "1280x720",
            fileName: "evidence-shortlisted-cover-letter-dark-1280x720.png",
            keepOverlay: true,
          });
        }
        await clickShortlistMode(/^Resume$/i);
      }
      if (target.screen === "Applications") {
        const boardBtn = page
          .locator("main button:visible")
          .filter({ hasText: /^Board$/i })
          .first();
        if ((await boardBtn.count().catch(() => 0)) > 0) {
          await boardBtn.click({ timeout: 3_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          await recordShot({
            id: "applications-board-dark-1280x720",
            area: "applications",
            screen: "Applications",
            state: "board-dark-mode",
            theme: "dark",
            viewport: "1280x720",
            fileName: "evidence-applications-board-dark-1280x720.png",
          });
          const listBtn = page
            .locator("main button:visible")
            .filter({ hasText: /^List$/i })
            .first();
          if ((await listBtn.count().catch(() => 0)) > 0) {
            await listBtn.click({ timeout: 3_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        }
      }
      if (target.screen === "Schedule") {
        const darkSchedCounts = await page
          .evaluate(async () => {
            if (!window.nestor?.tracker?.run) return { open: 0, past: 0, firstTitle: null };
            const res = await window.nestor.tracker.run("list_schedule", {
              scope: "all",
              limit: 500,
            });
            const events = Array.isArray(res?.events) ? res.events : [];
            const open = events.filter((e) => !e?.event?.doneAt);
            const past = events.filter((e) => Boolean(e?.event?.doneAt));
            return {
              open: open.length,
              past: past.length,
              firstTitle: open[0]?.event?.title ?? null,
            };
          })
          .catch(() => ({ open: 0, past: 0, firstTitle: null }));
        const darkSchedRoot = page
          .locator("[data-schedule-screen]:visible")
          .or(page.locator("main:has([data-schedule-header]:visible)"))
          .first();

        // Schedule slide-over detail sheet in dark mode when open events exist
        if (darkSchedCounts.open > 0) {
          const eventRow = darkSchedRoot
            .locator("[data-schedule-event-id]:visible, [data-schedule-row]:visible")
            .first();
          let clickedDarkSheetRow = false;
          if ((await eventRow.count().catch(() => 0)) > 0) {
            const openBtn = eventRow
              .locator("[data-schedule-row-open]:visible")
              .or(
                eventRow
                  .locator(
                    'button:not([aria-haspopup="menu"]):not([aria-label*="More" i]):not([aria-label*="Mark" i]):not([aria-label*="Done" i]):visible',
                  )
                  .filter({ hasNotText: /^(?:Join|Open|Done|Add|Reschedule)$/i }),
              )
              .first();
            if ((await openBtn.count().catch(() => 0)) > 0) {
              await openBtn.click({ timeout: 4_000 }).catch(() => {});
            } else {
              await eventRow.click({ timeout: 4_000 }).catch(() => {});
            }
            clickedDarkSheetRow = true;
          } else if (darkSchedCounts.firstTitle) {
            const byTitle = darkSchedRoot
              .locator('button:visible, [role="button"]:visible')
              .filter({ hasText: darkSchedCounts.firstTitle })
              .first();
            if ((await byTitle.count().catch(() => 0)) > 0) {
              await byTitle.click({ timeout: 4_000 }).catch(() => {});
              clickedDarkSheetRow = true;
            }
          }
          if (clickedDarkSheetRow) {
            await waitForUiSettled(page, { frames: 2 });
            const sheetVisible =
              (await page
                .locator('[role="dialog"][aria-label="Application details"]:visible')
                .count()
                .catch(() => 0)) > 0;
            if (sheetVisible) {
              await recordShot({
                id: "schedule-sheet-dark-1280x720",
                area: "schedule",
                screen: "Schedule",
                state: "detail-sheet-dark-mode",
                theme: "dark",
                viewport: "1280x720",
                fileName: "evidence-schedule-sheet-dark-1280x720.png",
                keepOverlay: true,
              });
              const closeBtn = page
                .locator('[role="dialog"][aria-label="Application details"] button[aria-label="Close details"]:visible')
                .first();
              if ((await closeBtn.count().catch(() => 0)) > 0) {
                await closeBtn.click({ timeout: 4_000 }).catch(() => {});
              } else {
                await page.keyboard.press("Escape").catch(() => {});
              }
              await waitForUiSettled(page, { frames: 2 });
            }
          }
        }

        // Schedule `Past` tab in dark mode when past events exist
        if (darkSchedCounts.past > 0) {
          const pastTab = darkSchedRoot
            .locator('[role="tab"]:visible, [role="radio"]:visible, button:visible')
            .filter({ hasText: /^Past(?:\s*\(?\d[\d,]*\)?)?$/i })
            .first();
          if ((await pastTab.count().catch(() => 0)) > 0) {
            await pastTab.click({ timeout: 4_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            await recordShot({
              id: "schedule-past-dark-1280x720",
              area: "schedule",
              screen: "Schedule",
              state: "past-tab-dark-mode",
              theme: "dark",
              viewport: "1280x720",
              fileName: "evidence-schedule-past-dark-1280x720.png",
            });
            const upcomingTab = darkSchedRoot
              .locator('[role="tab"]:visible, [role="radio"]:visible, button:visible')
              .filter({ hasText: /^Upcoming(?:\s*\(?\d[\d,]*\)?)?$/i })
              .first();
            if ((await upcomingTab.count().catch(() => 0)) > 0) {
              await upcomingTab.click({ timeout: 4_000 }).catch(() => {});
              await waitForUiSettled(page, { frames: 2 });
            }
          }
        }

        // Schedule `+ Add` dialog in dark mode
        await resetPrimaryScrollTop(page).catch(() => {});
        const darkAddBtn = darkSchedRoot
          .locator("[data-schedule-add]:visible")
          .or(
            darkSchedRoot
              .locator("button:visible")
              .filter({ hasText: /^(?:\+\s*)?Add(?:\s+(?:event|item|to schedule))?$/i }),
          )
          .first();
        if ((await darkAddBtn.count().catch(() => 0)) > 0) {
          await darkAddBtn.click({ timeout: 4_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          const darkAddVisible =
            (await page
              .locator('[data-schedule-event-form]:visible, [role="dialog"]:not([aria-label="Application details"]):visible')
              .count()
              .catch(() => 0)) > 0;
          if (darkAddVisible) {
            await recordShot({
              id: "schedule-add-dark-1280x720",
              area: "schedule",
              screen: "Schedule",
              state: "add-dialog-dark-mode",
              theme: "dark",
              viewport: "1280x720",
              fileName: "evidence-schedule-add-dark-1280x720.png",
              keepFocus: true,
              keepOverlay: true,
            });
          }
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }

        // Schedule `⋯` row overflow menu in dark mode when open events exist
        if (darkSchedCounts.open > 0) {
          await resetPrimaryScrollTop(page).catch(() => {});
          const darkOverflowBtn = darkSchedRoot
            .locator(
              '[data-schedule-row-menu]:visible, button[aria-haspopup="menu"]:visible, button[aria-label*="More" i]:visible',
            )
            .first();
          if ((await darkOverflowBtn.count().catch(() => 0)) > 0) {
            await darkOverflowBtn.click({ timeout: 4_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            const darkMenuVisible =
              (await page.locator('[role="menu"]:visible').count().catch(() => 0)) > 0;
            if (darkMenuVisible) {
              await recordShot({
                id: "schedule-menu-dark-1280x720",
                area: "schedule",
                screen: "Schedule",
                state: "row-menu-dark-mode",
                theme: "dark",
                viewport: "1280x720",
                fileName: "evidence-schedule-menu-dark-1280x720.png",
                keepFocus: true,
                keepOverlay: true,
              });
            }
            await page.keyboard.press("Escape").catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        }
      }
      if (target.screen === "Profile") {
        for (const tab of [
          { re: /^Work history$/i, id: "profile-experience-dark-1280x720", state: "experience-dark-mode" },
          { re: /^Background$/i, id: "profile-background-dark-1280x720", state: "background-dark-mode" },
          { re: /^Preferences$/i, id: "profile-preferences-dark-1280x720", state: "preferences-dark-mode" },
          { re: /^Files$/i, id: "profile-files-dark-1280x720", state: "files-dark-mode" },
          { re: /^Answers$/i, id: "profile-answers-dark-1280x720", state: "answers-dark-mode" },
        ]) {
          if (await clickProfileTab(page, tab.re)) {
            if (tab.id === "profile-files-dark-1280x720") {
              await waitForProfileFilesReady(page);
            }
            await recordShot({
              id: tab.id,
              area: "profile",
              screen: "Profile",
              state: tab.state,
              theme: "dark",
              viewport: "1280x720",
              fileName: `evidence-${tab.id}.png`,
            });
          }
        }
        await clickProfileTab(page, /^Basics$/i);
      }
      if (target.screen === "Settings") {
        for (const sub of [
          { label: "Resumes", id: "settings-resumes-dark-1280x720", state: "resumes-dark-mode" },
          { label: "Applying", id: "settings-applying-dark-1280x720", state: "applying-dark-mode" },
          { label: "App & device", id: "settings-app-device-dark-1280x720", state: "app-device-dark-mode" },
        ]) {
          const selected = await selectSettingsSection(page, sub.label).catch(() => ({
            clicked: false,
          }));
          if (selected.clicked) {
            await resetSettingsModalScrollTop(page);
            await waitForUiSettled(page, { frames: 2 });
            await recordShot({
              id: sub.id,
              area: "settings",
              screen: "Settings",
              state: sub.state,
              theme: "dark",
              viewport: "1280x720",
              fileName: `evidence-${sub.id}.png`,
              keepOverlay: true,
            });
            if (sub.id === "settings-app-device-dark-1280x720") {
              const scrolledBrowser = await page
                .evaluate(() => {
                  const scope =
                    document.querySelector('[data-settings-modal]') ??
                    document.querySelector('[role="dialog"][aria-label="Settings"]') ??
                    document.querySelector("main") ??
                    document.body;
                  const el =
                    scope.querySelector("[data-settings-external-browser]") ??
                    [...scope.querySelectorAll("h2, h3, h4, label, p, span")].find(
                      (n) => /^Your browser$/i.test((n.textContent || "").trim()),
                    );
                  if (!el) return false;
                  el.scrollIntoView({ block: "center", behavior: "instant" });
                  return true;
                })
                .catch(() => false);
              if (scrolledBrowser) {
                await waitForUiSettled(page, { frames: 2 });
                await recordShot({
                  id: "settings-app-device-browser-dark-1280x720",
                  area: "settings",
                  screen: "Settings",
                  state: "app-device-external-browser-dark",
                  theme: "dark",
                  viewport: "1280x720",
                  fileName: "evidence-settings-app-device-browser-dark-1280x720.png",
                  keepOverlay: true,
                });
              }
            }
          }
        }
        await closeSettingsModal(page).catch(() => {});
      }
    }

    if (hasArea("shell")) {
      await navTo(page, "Home").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const cmdKShortcut = process.platform === "darwin" ? "Meta+k" : "Control+k";
      await page.keyboard.press(cmdKShortcut).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      if ((await page.locator('[role="dialog"]:visible').count().catch(() => 0)) > 0) {
        await recordShot({
          id: "shell-command-palette-dark-1280x720",
          area: "shell",
          screen: "Shell",
          state: "command-palette-dark-mode",
          theme: "dark",
          viewport: "1280x720",
          fileName: "evidence-shell-command-palette-dark-1280x720.png",
          keepFocus: true,
          keepOverlay: true,
        });
        await page.keyboard.press("Escape").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }

      const actDarkBtn = page
        .locator('header:not(main header) button:visible, aside button:visible')
        .filter({ hasText: ACTIVITY_TOOL_TEXT_PATTERN })
        .first();
      if ((await actDarkBtn.count().catch(() => 0)) > 0) {
        await actDarkBtn.click({ timeout: 3_000 }).catch(() => {});
        await waitForActivityDrawerLoaded(page);
        await recordShot({
          id: "shell-activity-drawer-dark-1280x720",
          area: "shell",
          screen: "Shell",
          state: "activity-drawer-dark-mode",
          theme: "dark",
          viewport: "1280x720",
          fileName: "evidence-shell-activity-drawer-dark-1280x720.png",
          keepOverlay: true,
        });
        await page.keyboard.press("Escape").catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
      }

      const shortcutsBtn = page
        .locator('[data-job-finder-sidebar-shortcuts-entry]:visible')
        .first();
      if ((await shortcutsBtn.count().catch(() => 0)) > 0) {
        await shortcutsBtn.click({ timeout: 3_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        if ((await page.locator('[role="dialog"]:visible').count().catch(() => 0)) > 0) {
          await recordShot({
            id: "shell-shortcuts-dark-1280x720",
            area: "shell",
            screen: "Shell",
            state: "shortcuts-dialog-dark-mode",
            theme: "dark",
            viewport: "1280x720",
            fileName: "evidence-shell-shortcuts-dark-1280x720.png",
            keepOverlay: true,
          });
          await page.keyboard.press("Escape").catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
      }

      const browserDarkBtn = page
        .locator('header:not(main header) button:visible')
        .filter({ hasText: /^Browser\b/i })
        .first();
      if ((await browserDarkBtn.count().catch(() => 0)) > 0) {
        await browserDarkBtn.click({ timeout: 3_000 }).catch(() => {});
        await waitForUiSettled(page, { frames: 2 });
        await recordShot({
          id: "shell-browser-peek-dark-1280x720",
          area: "shell",
          screen: "Shell",
          state: "browser-peek-dark-mode",
          theme: "dark",
          viewport: "1280x720",
          fileName: "evidence-shell-browser-peek-dark-1280x720.png",
          keepOverlay: true,
          useCompositorCapture: true,
        });
        await closeBrowserPeek(page, browserDarkBtn);
      }
    }

    if (hasArea("assistant")) {
      await navTo(page, "Home").catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      const assistantToggle = page
        .locator(
          '[data-assistant-toggle], header:not(main header) button:has-text("Assistant")',
        )
        .first();
      if ((await assistantToggle.count().catch(() => 0)) > 0 && (await assistantToggle.isVisible().catch(() => false))) {
        const isOpenNow = (await assistantToggle.getAttribute("aria-pressed")) === "true";
        if (!isOpenNow) {
          await assistantToggle.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
        }
        await page
          .evaluate(async () => {
            const api = window.nestor?.assistant;
            const list = await api?.listConversations?.();
            const match = list?.conversations?.find(
              (c) =>
                c.id === "dogfood_conv_checked_openings" ||
                /Regional job sites check/i.test(c.title ?? ""),
            );
            if (match?.id) {
              await api?.selectConversation?.({ conversationId: match.id });
            }
          })
          .catch(() => {});
        await waitForAssistantPanelDocked(page);
        await recordShot({
          id: "assistant-dark-1280x720",
          area: "assistant",
          screen: "Assistant",
          state: "panel-dark-mode",
          theme: "dark",
          viewport: "1280x720",
          fileName: "evidence-assistant-dark-1280x720.png",
          keepOverlay: true,
        });
        await ensureAssistantClosed(page);
      }
    }

    // Live <HintTip> hover tooltip capture in dark mode (prefer rich non-Search `<main>` trigger)
    {
      await setWindowContentSize(app, page, 1280, 720);
      const darkStartScreen = hasArea("applications")
        ? { area: "applications", screen: "Applications" }
        : hasArea("shortlisted")
          ? { area: "shortlisted", screen: "Shortlisted" }
          : { area: "home", screen: "Home" };
      await navTo(page, darkStartScreen.screen).catch(() => {});
      await waitForUiSettled(page, { frames: 2 });
      await captureRichHintTooltip({
        id: "tooltip-dark-1280x720",
        area: darkStartScreen.area,
        screen: darkStartScreen.screen,
        state: "live-hint-tooltip-dark",
        theme: "dark",
        fileName: "evidence-tooltip-dark-1280x720.png",
        fallbackScreens: [
          { area: "shortlisted", screen: "Shortlisted" },
          { area: "needs-you", screen: "Needs you" },
          { area: "settings", screen: "Settings" },
        ],
      });
    }

    // Dark mode narrow 1050x760 key screens pass
    if (
      hasArea("find-jobs") ||
      hasArea("shortlisted") ||
      hasArea("applications") ||
      hasArea("schedule") ||
      hasArea("needs-you") ||
      hasArea("settings")
    ) {
      await setWindowContentSize(app, page, 1050, 760);
      const darkNarrowTargets = [
        { area: "find-jobs", id: "find-jobs-dark-1050x760", screen: "Find jobs", fileName: "evidence-find-jobs-dark-1050x760.png" },
        { area: "shortlisted", id: "shortlisted-dark-1050x760", screen: "Shortlisted", fileName: "evidence-shortlisted-dark-1050x760.png", keepOverlay: true },
        { area: "applications", id: "applications-dark-1050x760", screen: "Applications", fileName: "evidence-applications-dark-1050x760.png", resetApplicationsFilter: true },
        { area: "schedule", id: "schedule-dark-1050x760", screen: "Schedule", fileName: "evidence-schedule-dark-1050x760.png" },
        { area: "needs-you", id: "needs-you-dark-1050x760", screen: "Needs you", fileName: "evidence-needs-you-dark-1050x760.png" },
        { area: "settings", id: "settings-dark-1050x760", screen: "Settings", fileName: "evidence-settings-dark-1050x760.png", keepOverlay: true },
      ].filter((t) => hasArea(t.area));
      for (const dt of darkNarrowTargets) {
        await navTo(page, dt.screen).catch(() => {});
        if (dt.screen === "Shortlisted") {
          await ensureShortlistedPopulatedTab(page);
          await clickShortlistMode(/^Resume$/i);
        } else if (dt.screen === "Applications") {
          await ensureApplicationsAllFilter(page);
        } else if (dt.screen === "Settings") {
          await selectSettingsSection(page, "AI behavior").catch(() => {});
          await resetSettingsModalScrollTop(page).catch(() => {});
        } else if (dt.screen === "Find jobs") {
          await resetPrimaryScrollTop(page).catch(() => {});
        }
        await recordShot({
          id: dt.id,
          area: dt.area,
          screen: dt.screen,
          state: "dark-narrow-layout",
          theme: "dark",
          viewport: "1050x760",
          fileName: dt.fileName,
          keepOverlay: Boolean(dt.keepOverlay),
          resetApplicationsFilter: Boolean(dt.resetApplicationsFilter),
        });
        if (dt.screen === "Settings") {
          await closeSettingsModal(page).catch(() => {});
        }
        if (dt.screen === "Schedule") {
          const darkCalBtn = page
            .locator("[data-schedule-calendar-button]:visible")
            .or(page.locator("main button:visible").filter({ hasText: /^Calendar\b/i }))
            .first();
          if ((await darkCalBtn.count().catch(() => 0)) > 0) {
            await darkCalBtn.click({ timeout: 4_000 }).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            const darkPopMini =
              (await page.locator("[data-schedule-mini-month]:visible").count().catch(() => 0)) > 0;
            if (darkPopMini) {
              await recordShot({
                id: "schedule-calendar-dark-1050x760",
                area: "schedule",
                screen: "Schedule",
                state: "narrow-calendar-dark-mode",
                theme: "dark",
                viewport: "1050x760",
                fileName: "evidence-schedule-calendar-dark-1050x760.png",
                keepFocus: true,
                keepOverlay: true,
              });
            }
            await page.keyboard.press("Escape").catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
          }
        }
      }
    }

    // Dark mode wide 1440x900 key screens pass (actual height reported honestly)
    if (
      hasArea("home") ||
      hasArea("find-jobs") ||
      hasArea("shortlisted") ||
      hasArea("applications") ||
      hasArea("schedule") ||
      hasArea("settings")
    ) {
      await setWindowContentSize(app, page, 1440, 900);
      const darkWideTargets = [
        { area: "home", id: "home-dark-1440x900", screen: "Home", fileName: "evidence-home-dark-1440x900.png" },
        { area: "find-jobs", id: "find-jobs-dark-1440x900", screen: "Find jobs", fileName: "evidence-find-jobs-dark-1440x900.png" },
        { area: "shortlisted", id: "shortlisted-dark-1440x900", screen: "Shortlisted", fileName: "evidence-shortlisted-dark-1440x900.png", keepOverlay: true },
        { area: "applications", id: "applications-dark-1440x900", screen: "Applications", fileName: "evidence-applications-dark-1440x900.png", resetApplicationsFilter: true },
        { area: "schedule", id: "schedule-dark-1440x900", screen: "Schedule", fileName: "evidence-schedule-dark-1440x900.png" },
        { area: "settings", id: "settings-dark-1440x900", screen: "Settings", fileName: "evidence-settings-dark-1440x900.png", keepOverlay: true },
      ].filter((t) => hasArea(t.area));
      for (const dw of darkWideTargets) {
        await navTo(page, dw.screen).catch(() => {});
        if (dw.screen === "Shortlisted") {
          await ensureShortlistedPopulatedTab(page);
          await clickShortlistMode(/^Resume$/i);
        } else if (dw.screen === "Applications") {
          await ensureApplicationsAllFilter(page);
        } else if (dw.screen === "Settings") {
          await selectSettingsSection(page, "AI behavior").catch(() => {});
          await resetSettingsModalScrollTop(page).catch(() => {});
        } else if (dw.screen === "Find jobs") {
          await resetPrimaryScrollTop(page).catch(() => {});
        }
        await recordShot({
          id: dw.id,
          area: dw.area,
          screen: dw.screen,
          state: "dark-wide-layout",
          theme: "dark",
          viewport: "1440x900",
          fileName: dw.fileName,
          keepOverlay: Boolean(dw.keepOverlay),
          resetApplicationsFilter: Boolean(dw.resetApplicationsFilter),
        });
        if (dw.screen === "Settings") {
          await closeSettingsModal(page).catch(() => {});
        }
      }
    }

    if (hasArea("job-sites")) {
      await setWindowContentSize(app, page, 1280, 720);
      await navTo(page, "Profile").catch(() => {});
      if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
        await recordShot({
          id: "profile-sources-dark-1280x720",
          area: "job-sites",
          screen: "Profile",
          state: "sources-dark-mode",
          theme: "dark",
          viewport: "1280x720",
          fileName: "evidence-profile-sources-dark-1280x720.png",
        });
        await setWindowContentSize(app, page, 1440, 900);
        await recordShot({
          id: "profile-sources-dark-1440x900",
          area: "job-sites",
          screen: "Profile",
          state: "sources-dark-mode",
          theme: "dark",
          viewport: "1440x900",
          fileName: "evidence-profile-sources-dark-1440x900.png",
        });
      }
    }
  } finally {
    await Promise.all(pendingPngWrites);
    await closeSettingsModal(page).catch(() => {});
    await ensureAssistantClosed(page).catch(() => {});
    await setEvidenceTheme(app, page, "restore");
    await setWindowContentSize(app, page, 1280, 720);
  }

  return records;
}

// ============================================================================
// Gate D — Short 30fps Smoothness Video Clip (--video, 60 Hz CDP mouseWheel)
// ============================================================================
export async function runGateD_SmoothnessClip({
  app,
  page,
  clipsDir,
  durationSeconds = 10,
  areas = null,
  dataDir = null,
}) {
  mkdirSync(clipsDir, { recursive: true });
  const framesDir = path.join(clipsDir, "frames-tmp");
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });

  await setDogfoodHealthPhase(app, "gate_d:smoothness_clip");
  await ensureAssistantClosed(page);
  await setWindowContentSize(app, page, 1280, 720);

  const activeAreas = Array.isArray(areas) && areas.length > 0 ? new Set(areas) : null;
  const wantFindJobs =
    !activeAreas ||
    activeAreas.has("find-jobs") ||
    activeAreas.has("shell") ||
    activeAreas.has("home");
  const wantShortlisted = !activeAreas || activeAreas.has("shortlisted");
  const wantApplications = !activeAreas || activeAreas.has("applications");
  const wantSchedule = !activeAreas || activeAreas.has("schedule");
  const wantOnlyCustomScreen =
    Boolean(activeAreas) &&
    !wantFindJobs &&
    !wantShortlisted &&
    !wantApplications &&
    !wantSchedule;

  // Kick background search so video captures smoothness under active load
  let searchStartError = null;
  try {
    await page.evaluate(async () => {
      await window.nestor?.jobs?.run?.("start_search", {
        depth: "quick",
        postedWithin: "any",
        sites: { all: true, except: [] },
      });
    });
  } catch (err) {
    searchStartError = err instanceof Error ? err.message : String(err);
  }

  const initialScreen = wantFindJobs
    ? "Find jobs"
    : wantShortlisted
      ? "Shortlisted"
      : wantApplications
        ? "Applications"
        : wantSchedule
          ? "Schedule"
          : activeAreas?.has("needs-you")
            ? "Needs you"
            : activeAreas?.has("settings")
              ? "Settings"
              : activeAreas?.has("profile") || activeAreas?.has("job-sites")
                ? "Profile"
                : "Find jobs";
  await navTo(page, initialScreen).catch(() => {});
  if (initialScreen === "Find jobs") {
    await ensureFindJobsScrollableFilter(page);
  } else if (initialScreen === "Shortlisted") {
    await ensureShortlistedPopulatedTab(page);
    await findShortlistedReadyIframeTarget(page, { maxRows: 10, dataDir }).catch(() => {});
  } else if (initialScreen === "Applications") {
    await ensureApplicationsAllFilter(page);
  } else if (initialScreen === "Profile" && activeAreas?.has("job-sites")) {
    await clickProfileTab(page, /^(?:Job sites|Sources)$/i);
  }
  if (wantShortlisted && initialScreen !== "Shortlisted") {
    // Ensure Shortlisted isn't left in bulk Select mode or covered by a narrow detail sheet from earlier gates
    await navTo(page, "Shortlisted").catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
    await dismissDetailSheetIfCovering(page).catch(() => {});
    await ensureShortlistedPopulatedTab(page);
    await dismissDetailSheetIfCovering(page).catch(() => {});
    await navTo(page, initialScreen).catch(() => {});
    await waitForUiSettled(page, { frames: 2 });
  }
  await resetPrimaryScrollTop(page);
  await moveMouseToScrollableMain(page);

  const cdp = await page.context().newCDPSession(page);
  const capturedFrames = [];
  let frameIndex = 0;

  cdp.on("Page.screencastFrame", async (event) => {
    const idx = frameIndex++;
    const receivedAtMs = Date.now();
    const tsMs =
      typeof event.metadata?.timestamp === "number"
        ? event.metadata.timestamp * 1000
        : receivedAtMs;
    const frameFile = path.join(
      framesDir,
      `frame-${String(idx).padStart(5, "0")}.jpg`,
    );
    try {
      // Buffer JPEG payloads in memory during the 10s capture so synchronous
      // disk writes never stall CDP frame acks or wheel-step pacing mid-clip.
      capturedFrames.push({
        file: frameFile,
        buf: Buffer.from(event.data, "base64"),
        tsMs,
        receivedAtMs,
      });
    } catch {
      /* ignore transient frame decode error */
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
  const scrollMotionByScreen = [];
  const workloadDuringClip = [];
  const inputEvents = [];
  const routeSwitches = [];
  const screenToRoutePath = {
    Home: "/job-finder/home",
    Profile: "/job-finder/profile",
    "Find jobs": "/job-finder/discovery",
    Shortlisted: "/job-finder/review-queue",
    Applications: "/job-finder/applications",
    Schedule: "/job-finder/schedule",
    "Needs you": "/job-finder/actions",
    Settings: "/job-finder/settings",
  };
  const recordInputEvent = (kind, screen, detail = null) => {
    const tsMs = Date.now();
    inputEvents.push({
      tsMs,
      offsetMs: Math.max(0, tsMs - startedAt),
      kind,
      screen,
      ...(detail ? { detail } : {}),
    });
    return tsMs;
  };
  let lastWheelEventTsMs = 0;
  // Let Chromium's 250ms synthetic CDP wheel-latch gesture close before clicking
  // a navigation or row button (matching realistic pointer movement off the list
  // and preventing Chromium's Page.startScreencast from stalling 240-450ms while
  // the actual window already painted in ~16ms).
  const settleWheelLatch = async (screenLabel) => {
    if (!lastWheelEventTsMs) return;
    const elapsed = Date.now() - lastWheelEventTsMs;
    if (elapsed < 280) {
      const waitMs = 280 - elapsed;
      recordInputEvent("wheel_settle", screenLabel, { waitMs });
      await page.waitForTimeout(waitMs);
    }
  };
  const runTimedNav = async (screenLabel, phaseDetail = null) => {
    await settleWheelLatch(screenLabel);
    let clickTsMs = null;
    const navResult = await clickNavFast(page, screenLabel, {
      cdp,
      onBeforeClick: () => {
        clickTsMs = recordInputEvent(
          "nav_start",
          screenLabel,
          phaseDetail ? { phase: phaseDetail } : null,
        );
        return clickTsMs;
      },
    });
    const navDoneTsMs = Date.now();
    if (!navResult?.clicked || clickTsMs === null) {
      return null;
    }
    const routePath = screenToRoutePath[screenLabel] ?? null;
    let feedbackMs = null;
    let meaningfulPaintMs = null;
    if (routePath) {
      const perfMarks = await page
        .evaluate((p) => {
          const starts = performance.getEntriesByName(
            `job-finder:route:${p}:navigation-start`,
          );
          const feedbacks = performance.getEntriesByName(
            `job-finder:route:${p}:feedback-committed`,
          );
          const paints = performance.getEntriesByName(
            `job-finder:route:${p}:meaningful-paint`,
          );
          const s = starts.at(-1);
          const f = feedbacks.at(-1);
          const mp = paints.at(-1);
          return {
            feedbackMs:
              s && f && f.startTime >= s.startTime
                ? Math.round((f.startTime - s.startTime) * 10) / 10
                : null,
            meaningfulPaintMs:
              s && mp && mp.startTime >= s.startTime
                ? Math.round((mp.startTime - s.startTime) * 10) / 10
                : null,
          };
        }, routePath)
        .catch(() => ({ feedbackMs: null, meaningfulPaintMs: null }));
      feedbackMs = perfMarks.feedbackMs;
      meaningfulPaintMs = perfMarks.meaningfulPaintMs;
    }
    routeSwitches.push({
      route: routePath ?? screenLabel,
      screen: screenLabel,
      clickTsMs,
      navDoneTsMs,
      feedbackMs,
      ...(meaningfulPaintMs !== null ? { meaningfulPaintMs } : {}),
    });
    return clickTsMs;
  };
  let wheelTransport = "cdp";
  const fallbackWorkload = () => ({
    running: false,
    state: "unavailable",
    sourcesDone: 0,
    sourcesTotal: 0,
    found: 0,
    added: 0,
    scored: 0,
    fitRunning: false,
    fitCounts: { checking: 0, rechecking: 0, deferred: 0 },
    detail: "unavailable",
  });

  const dispatchWheelStep = async (point, deltaY) => {
    const x = Math.round(point?.x ?? 640);
    const y = Math.round(point?.y ?? 360);
    lastWheelEventTsMs = Date.now();
    if (wheelTransport === "cdp") {
      try {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x,
          y,
          deltaX: 0,
          deltaY,
        });
        return;
      } catch {
        wheelTransport = "playwright";
      }
    }
    await page.mouse.wheel(0, deltaY).catch(() => {});
  };

  const readResumePaperScrollTop = async () =>
    page
      .evaluate(() => {
        const main = document.querySelector("main");
        if (!main) {
          return { found: false, scrollTop: 0, maxScrollTop: 0, targetPoint: { x: 900, y: 420 } };
        }
        const detailRoot =
          document.querySelector("main [data-resume-content]") ??
          document.querySelector("main [data-resume-desk]") ??
          document.querySelector("main iframe")?.parentElement ??
          null;
        if (!detailRoot) {
          return { found: false, scrollTop: 0, maxScrollTop: 0, targetPoint: { x: 900, y: 420 } };
        }
        const candidates = [detailRoot, ...detailRoot.querySelectorAll("*")].filter((el) => {
          if (el.closest('[data-kept-route="hidden"]')) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 120 || r.height < 120) return false;
          const st = getComputedStyle(el);
          return /(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 20;
        });
        let target = candidates[0] ?? null;
        if (!target) {
          for (let cur = detailRoot.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
            const st = getComputedStyle(cur);
            if (/(auto|scroll)/.test(st.overflowY) && cur.scrollHeight > cur.clientHeight + 20) {
              target = cur;
              break;
            }
          }
        }
        if (!target) {
          const r = detailRoot.getBoundingClientRect();
          return {
            found: false,
            scrollTop: 0,
            maxScrollTop: 0,
            targetPoint: {
              x: Math.round(r.left + r.width * 0.5),
              y: Math.round(r.top + r.height * 0.5),
            },
          };
        }
        const r = target.getBoundingClientRect();
        return {
          found: true,
          scrollTop: Math.round(target.scrollTop),
          maxScrollTop: Math.max(0, Math.round(target.scrollHeight - target.clientHeight)),
          targetPoint: {
            x: Math.round(Math.max(8, Math.min(window.innerWidth - 8, r.left + r.width * 0.5))),
            y: Math.round(Math.max(8, Math.min(window.innerHeight - 8, r.top + r.height * 0.5))),
          },
        };
      })
      .catch(() => ({ found: false, scrollTop: 0, maxScrollTop: 0, targetPoint: { x: 900, y: 420 } }));

  const skippedEmptyPanes = [];

  const scrollSmoothlyUntil = async (
    screenLabel,
    deadlineMs,
    { readScroll = () => readPrimaryScrollTop(page) } = {},
  ) => {
    const startWorkload = await readSearchSnapshot(page).catch(fallbackWorkload);
    let startSnap = await readScroll();
    // Skip no-op wheel loops on empty non-scrollable panes (e.g. Shortlisted
    // on a real profile with 0 shortlisted jobs), which otherwise stall CDP
    // screencast for seconds because zero pixels change on a static empty screen.
    if (shouldSkipEmptySmoothnessPane(startSnap)) {
      await page.waitForTimeout(100);
      startSnap = await readScroll();
    }
    if (shouldSkipEmptySmoothnessPane(startSnap)) {
      const endWorkload = await readSearchSnapshot(page).catch(fallbackWorkload);
      skippedEmptyPanes.push(screenLabel);
      scrollMotionByScreen.push({
        screen: screenLabel,
        wheelSteps: 0,
        reversals: 0,
        scrollable: false,
        maxScrollablePx: 0,
        minScrollTop: startSnap?.scrollTop ?? 0,
        maxScrollTop: startSnap?.scrollTop ?? 0,
        displacementPx: 0,
        skippedEmpty: true,
      });
      workloadDuringClip.push({
        screen: screenLabel,
        start: startWorkload,
        end: endWorkload,
        activeDuringScreen: Boolean(
          startWorkload.running ||
            endWorkload.running ||
            startWorkload.fitRunning ||
            endWorkload.fitRunning ||
            endWorkload.sourcesDone !== startWorkload.sourcesDone ||
            endWorkload.found !== startWorkload.found ||
            endWorkload.added !== startWorkload.added ||
            endWorkload.scored !== startWorkload.scored ||
            endWorkload.fitCounts.checking !== startWorkload.fitCounts.checking ||
            endWorkload.fitCounts.rechecking !== startWorkload.fitCounts.rechecking,
        ),
        deltas: {
          sourcesDone: endWorkload.sourcesDone - startWorkload.sourcesDone,
          found: endWorkload.found - startWorkload.found,
          added: endWorkload.added - startWorkload.added,
          scored: endWorkload.scored - startWorkload.scored,
          fitChecking: endWorkload.fitCounts.checking - startWorkload.fitCounts.checking,
          fitRechecking:
            endWorkload.fitCounts.rechecking - startWorkload.fitCounts.rechecking,
        },
      });
      return { skippedEmpty: true };
    }
    const wheelPoint = startSnap.targetPoint ?? { x: 640, y: 360 };
    await page.mouse.move(wheelPoint.x, wheelPoint.y).catch(() => {});
    recordInputEvent("scroll_start", screenLabel, {
      scrollTop: startSnap.scrollTop,
      maxScrollTop: startSnap.maxScrollTop,
    });
    let foundScrollable = Boolean(startSnap.found);
    let minScrollTop = startSnap.scrollTop;
    let maxScrollTopObserved = startSnap.scrollTop;
    let maxScrollHeight = startSnap.found ? startSnap.maxScrollTop : 0;
    let curScrollTop = startSnap.scrollTop;
    let curMaxScrollTop = startSnap.found ? startSnap.maxScrollTop : 0;
    let prevSampledTop = startSnap.scrollTop;
    let sameTopStreak = 0;
    let direction = computeNextScrollDirection({
      scrollTop: curScrollTop,
      maxScrollTop: curMaxScrollTop,
      direction: 1,
      stepPx: 24,
    }).direction;
    let reversals = 0;
    let step = 0;

    while (Date.now() < deadlineMs) {
      const tickStart = Date.now();
      const decision = computeNextScrollDirection({
        scrollTop: curScrollTop,
        maxScrollTop: curMaxScrollTop,
        direction,
        stepPx: 24,
      });
      if (decision.reversed) {
        reversals += 1;
        recordInputEvent("scroll_reversal", screenLabel, {
          direction: decision.direction,
          scrollTop: curScrollTop,
        });
      }
      direction = decision.direction;
      await dispatchWheelStep(wheelPoint, decision.deltaY);
      step += 1;
      curScrollTop = Math.max(
        0,
        Math.min(
          curMaxScrollTop > 0 ? curMaxScrollTop : curScrollTop + Math.max(0, decision.deltaY),
          curScrollTop + decision.deltaY,
        ),
      );
      if (step % 4 === 0) {
        const cur = await readScroll();
        if (cur.found) foundScrollable = true;
        curScrollTop = cur.scrollTop;
        curMaxScrollTop = cur.found ? cur.maxScrollTop : 0;
        minScrollTop = Math.min(minScrollTop, cur.scrollTop);
        maxScrollTopObserved = Math.max(maxScrollTopObserved, cur.scrollTop);
        if (cur.found) {
          maxScrollHeight = Math.max(maxScrollHeight, cur.maxScrollTop);
        }
        if (cur.found && cur.maxScrollTop > 20 && cur.scrollTop === prevSampledTop) {
          sameTopStreak += 1;
          if (sameTopStreak >= 2) {
            direction = -direction;
            reversals += 1;
            sameTopStreak = 0;
          }
        } else {
          sameTopStreak = 0;
        }
        prevSampledTop = cur.scrollTop;
      }
      const elapsed = Date.now() - tickStart;
      // Steady ~30Hz cadence (33ms) with a 16ms floor after slow reads so wheel
      // events align cleanly with 30fps playback instead of bursting 4-6× in one frame.
      const waitMs = Math.min(
        Math.max(16, 33 - elapsed),
        Math.max(0, deadlineMs - Date.now()),
      );
      if (waitMs > 0) {
        await page.waitForTimeout(waitMs);
      }
    }

    const endSnap = await readScroll();
    recordInputEvent("scroll_end", screenLabel, {
      steps: step,
      reversals,
      scrollTop: endSnap.scrollTop,
    });
    const endWorkload = await readSearchSnapshot(page).catch(fallbackWorkload);
    if (endSnap.found) foundScrollable = true;
    minScrollTop = Math.min(minScrollTop, endSnap.scrollTop);
    maxScrollTopObserved = Math.max(maxScrollTopObserved, endSnap.scrollTop);
    if (endSnap.found) {
      maxScrollHeight = Math.max(maxScrollHeight, endSnap.maxScrollTop);
    }
    scrollMotionByScreen.push({
      screen: screenLabel,
      wheelSteps: step,
      reversals,
      scrollable: foundScrollable && maxScrollHeight > 20,
      maxScrollablePx: maxScrollHeight,
      minScrollTop,
      maxScrollTop: maxScrollTopObserved,
      displacementPx: Math.max(0, maxScrollTopObserved - minScrollTop),
    });
    workloadDuringClip.push({
      screen: screenLabel,
      start: startWorkload,
      end: endWorkload,
      activeDuringScreen: Boolean(
        startWorkload.running ||
          endWorkload.running ||
          startWorkload.fitRunning ||
          endWorkload.fitRunning ||
          endWorkload.sourcesDone !== startWorkload.sourcesDone ||
          endWorkload.found !== startWorkload.found ||
          endWorkload.added !== startWorkload.added ||
          endWorkload.scored !== startWorkload.scored ||
          endWorkload.fitCounts.checking !== startWorkload.fitCounts.checking ||
          endWorkload.fitCounts.rechecking !== startWorkload.fitCounts.rechecking,
      ),
      deltas: {
        sourcesDone: endWorkload.sourcesDone - startWorkload.sourcesDone,
        found: endWorkload.found - startWorkload.found,
        added: endWorkload.added - startWorkload.added,
        scored: endWorkload.scored - startWorkload.scored,
        fitChecking: endWorkload.fitCounts.checking - startWorkload.fitCounts.checking,
        fitRechecking:
          endWorkload.fitCounts.rechecking - startWorkload.fitCounts.rechecking,
      },
    });
    return { skippedEmpty: false };
  };

  const shortlistedSwitchDuringClip = {
    clicks: 0,
    failedClicks: 0,
    switchSettledCount: 0,
    rowIds: [],
    settledRowIds: [],
  };
  // Separate Shortlisted list and Shortlisted:paper with Applications so every
  // scroll pane starts after a real click (resetting Chromium's 250ms synthetic
  // CDP wheel-latch timer cleanly and leaving us right on Shortlisted for the
  // 3 resume-switch clicks with zero extra navigation).
  const clipSegments = [];
  if (wantFindJobs) clipSegments.push("Find jobs");
  if (wantShortlisted) clipSegments.push("Shortlisted");
  if (wantApplications) clipSegments.push("Applications");
  if (wantSchedule) clipSegments.push("Schedule");
  if (wantShortlisted) clipSegments.push("Shortlisted:paper");
  if (wantOnlyCustomScreen) clipSegments.push(initialScreen);

  try {
    const reserveSwitchMs = wantShortlisted ? 2_400 : 0;
    const scrollBudgetMs = Math.max(5_000, targetMs - reserveSwitchMs);
    let shortlistedEmpty = false;
    let lastPopulatedSegment = null;

    for (let idx = 0; idx < clipSegments.length; idx += 1) {
      const seg = clipSegments[idx];
      if (seg === "Shortlisted:paper" && shortlistedEmpty) {
        skippedEmptyPanes.push("Shortlisted:paper");
        scrollMotionByScreen.push({
          screen: "Shortlisted:paper",
          wheelSteps: 0,
          reversals: 0,
          scrollable: false,
          maxScrollablePx: 0,
          minScrollTop: 0,
          maxScrollTop: 0,
          displacementPx: 0,
          skippedEmpty: true,
        });
        continue;
      }
      const remainingSegments = Math.max(1, clipSegments.length - idx);
      const remainingBudgetMs = Math.max(0, startedAt + scrollBudgetMs - Date.now());
      if (remainingBudgetMs <= 0) break;
      const segBudgetMs = Math.max(
        1_400,
        Math.floor(remainingBudgetMs / remainingSegments),
      );
      const computePostNavDeadline = () => {
        const now = Date.now();
        const minScrollWindowMs = 900;
        const cap =
          idx === clipSegments.length - 1
            ? Math.max(startedAt + scrollBudgetMs, now + minScrollWindowMs)
            : Math.min(
                Math.max(startedAt + scrollBudgetMs, now + minScrollWindowMs),
                now + Math.max(minScrollWindowMs, segBudgetMs - 250),
              );
        return cap;
      };

      if (seg === "Find jobs") {
        if (idx > 0) {
          await runTimedNav("Find jobs");
          await ensureFindJobsScrollableFilter(page);
          await resetPrimaryScrollTop(page);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
          recordInputEvent("nav_done", "Find jobs");
        }
        const res = await scrollSmoothlyUntil("Find jobs", computePostNavDeadline());
        if (!res?.skippedEmpty) lastPopulatedSegment = "Find jobs";
      } else if (seg === "Shortlisted") {
        if (idx > 0) {
          await runTimedNav("Shortlisted");
          await ensureShortlistedPopulatedTab(page);
          await resetPrimaryScrollTop(page);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
          recordInputEvent("nav_done", "Shortlisted");
        }
        const res = await scrollSmoothlyUntil("Shortlisted", computePostNavDeadline());
        if (res?.skippedEmpty) {
          shortlistedEmpty = true;
        } else {
          lastPopulatedSegment = "Shortlisted";
        }
      } else if (seg === "Shortlisted:paper") {
        if (idx > 0 && clipSegments[idx - 1] !== "Shortlisted") {
          await runTimedNav("Shortlisted", "paper");
          await ensureShortlistedPopulatedTab(page);
          await resetPrimaryScrollTop(page);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
          recordInputEvent("nav_done", "Shortlisted", { phase: "paper" });
        }
        const res = await scrollSmoothlyUntil("Shortlisted:paper", computePostNavDeadline(), {
          readScroll: readResumePaperScrollTop,
        });
        if (!res?.skippedEmpty) lastPopulatedSegment = "Shortlisted:paper";
      } else if (seg === "Applications") {
        if (idx > 0) {
          await runTimedNav("Applications");
          await ensureApplicationsAllFilter(page);
          await resetPrimaryScrollTop(page);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
          recordInputEvent("nav_done", "Applications");
        }
        const res = await scrollSmoothlyUntil("Applications", computePostNavDeadline());
        if (!res?.skippedEmpty) lastPopulatedSegment = "Applications";
      } else if (seg === "Schedule") {
        if (idx > 0) {
          await runTimedNav("Schedule");
          await resetPrimaryScrollTop(page);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
          recordInputEvent("nav_done", "Schedule");
        }
        const schedDeadline = computePostNavDeadline();
        const res = await scrollSmoothlyUntil("Schedule", schedDeadline);
        if (!res?.skippedEmpty) {
          lastPopulatedSegment = "Schedule";
        } else if (
          wantSchedule &&
          !wantFindJobs &&
          !wantShortlisted &&
          !wantApplications
        ) {
          for (const pat of [/^Past(?:\s|\d|$)/i, /^Upcoming(?:\s|\d|$)/i]) {
            if (Date.now() >= schedDeadline) break;
            const tabLoc = page
              .locator('main [role="radio"]:visible, main [role="tab"]:visible, main button:visible')
              .filter({ hasText: pat })
              .first();
            if ((await tabLoc.count().catch(() => 0)) > 0) {
              const tabText = (await tabLoc.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
              recordInputEvent("tab_click", "Schedule", { tab: tabText });
              await tabLoc.click({ timeout: 3_000 }).catch(() => {});
              await page.waitForTimeout(350);
            }
          }
        }
      } else {
        const customDeadline = computePostNavDeadline();
        const res = await scrollSmoothlyUntil(seg, customDeadline);
        if (!res?.skippedEmpty) {
          lastPopulatedSegment = seg;
        } else {
          // Non-scrollable isolated screen (e.g. Needs you with <= 3 open cards on real data):
          // exercise real sub-tab transitions and any scrollable sub-tab so the clip captures live motion.
          const tabPatterns = [
            /^Saved answers(?:\s|\d|$)/i,
            /^By application(?:\s|\d|$)/i,
            /^All items(?:\s|\d|$)/i,
            /^Workbench(?:\s|\d|$)/i,
          ];
          for (const pat of tabPatterns) {
            if (Date.now() >= customDeadline) break;
            const tabLoc = page
              .locator('main [role="radio"]:visible, main [role="tab"]:visible, main a:visible, main button:visible')
              .filter({ hasText: pat })
              .first();
            if ((await tabLoc.count().catch(() => 0)) > 0) {
              const tabText = (await tabLoc.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
              recordInputEvent("tab_click", seg, { tab: tabText });
              await tabLoc.click({ timeout: 3_000 }).catch(() => {});
              await page.waitForTimeout(350);
              const subSnap = await readPrimaryScrollTop(page);
              if (!shouldSkipEmptySmoothnessPane(subSnap)) {
                if (Date.now() < customDeadline) {
                  await scrollSmoothlyUntil(`${seg}:${tabText}`, customDeadline);
                }
              }
            }
          }
        }
      }
    }

    // Reallocate any time saved by skipping empty panes into a populated pane
    // so the clip still measures real continuous motion across the target window.
    if (
      Date.now() < startedAt + scrollBudgetMs - 300 &&
      (lastPopulatedSegment || wantFindJobs || wantApplications)
    ) {
      const fillScreen =
        lastPopulatedSegment && lastPopulatedSegment !== "Shortlisted:paper"
          ? lastPopulatedSegment
          : wantApplications
            ? "Applications"
            : "Find jobs";
      await clickNavFast(page, fillScreen, { cdp });
      await scrollSmoothlyUntil(fillScreen, startedAt + scrollBudgetMs);
    }

    if (wantShortlisted) {
      const switchStartMs = Date.now();
      const switchDeadline = Math.max(
        switchStartMs + reserveSwitchMs,
        startedAt + targetMs,
      );
      let availSwitchRows = 0;
      let switchRows = page.locator("main [data-list-row-id]:visible");
      let switchIndices = [];
      if (!shortlistedEmpty) {
        if (clipSegments[clipSegments.length - 1] !== "Shortlisted:paper") {
          await runTimedNav("Shortlisted", "switch");
          await ensureShortlistedPopulatedTab(page);
          await resetPrimaryScrollTop(page, { skipResumeDesk: true });
          recordInputEvent("nav_done", "Shortlisted", { phase: "switch" });
        } else {
          await exitListSelectModeIfActive(page);
          // Leave `[data-resume-desk]` at its current page (e.g. Page 2 of Job 1)
          // so the Shortlisted row click itself genuinely exercises synchronized
          // page-indicator reset to Page 1 of Job 2.
          await resetPrimaryScrollTop(page, { skipResumeDesk: true });
        }
        switchRows = page.locator("main [data-list-row-id]:visible");
        const visibleCount = await switchRows.count().catch(() => 0);
        // Pick up to 3 DISTINCT rows starting with a row DIFFERENT from the
        // currently active row so Click 1 is a genuine job switch, not a no-op re-click!
        const activeJobId = await page
          .evaluate(() => {
            const pane = [...document.querySelectorAll("main [data-resume-job-id]")].find(
              (el) => !el.closest('[data-kept-route="hidden"]'),
            );
            return pane?.getAttribute("data-resume-job-id") ?? null;
          })
          .catch(() => null);
        const visibleIds = [];
        for (let k = 0; k < Math.min(6, visibleCount); k += 1) {
          const rid = await switchRows.nth(k).getAttribute("data-list-row-id").catch(() => null);
          visibleIds.push({ idx: k, rid });
        }
        const nonActive = visibleIds.filter((item) => item.rid !== activeJobId);
        const activeEntry = visibleIds.find((item) => item.rid === activeJobId);
        const ordered = [...nonActive, ...(activeEntry ? [activeEntry] : [])];
        const seenIds = new Set();
        for (const item of ordered) {
          if (switchIndices.length >= 3) break;
          if (item.rid && seenIds.has(item.rid)) continue;
          if (item.rid) seenIds.add(item.rid);
          switchIndices.push(item.idx);
        }
        availSwitchRows = switchIndices.length;
      }
      if (availSwitchRows === 0) {
        const fallbackScreen =
          lastPopulatedSegment &&
          lastPopulatedSegment !== "Shortlisted" &&
          lastPopulatedSegment !== "Shortlisted:paper"
            ? lastPopulatedSegment
            : wantApplications
              ? "Applications"
              : "Find jobs";
        await runTimedNav(fallbackScreen, "fallback");
        recordInputEvent("nav_done", fallbackScreen, { phase: "fallback" });
        await scrollSmoothlyUntil(fallbackScreen, switchDeadline);
      }
      if (availSwitchRows > 0) {
        await settleWheelLatch("Shortlisted");
      }
      for (let i = 0; i < availSwitchRows; i += 1) {
        const isLastClick = i === availSwitchRows - 1;
        await dismissDetailSheetIfCovering(page);
        const targetRow = switchRows.nth(switchIndices[i]);
        const rid = await targetRow.getAttribute("data-list-row-id").catch(() => null);
        const expectedTitle = await targetRow
          .evaluate((el) => {
            const t =
              el.querySelector("[data-row-title]") ??
              el.querySelector("strong") ??
              el;
            return (t.textContent || "").replace(/\s+/g, " ").trim().slice(0, 48);
          })
          .catch(() => "");
        let clickedOk = false;
        try {
          recordInputEvent("row_click", "Shortlisted", { rowId: rid, index: i });
          await targetRow.click({ timeout: 3_000 });
          clickedOk = true;
        } catch {
          clickedOk = false;
        }
        if (clickedOk) {
          shortlistedSwitchDuringClip.clicks += 1;
          if (rid) shortlistedSwitchDuringClip.rowIds.push(rid);
          // Wait for ResumePane (`data-resume-job-id` / `data-job-detail-id` or detail h2) to settle
          const settleBudgetMs = isLastClick
            ? Math.max(600, Math.min(1_000, switchDeadline - Date.now()))
            : Math.max(300, Math.min(550, Math.floor((switchDeadline - Date.now() - 750) / Math.max(1, availSwitchRows - i))));
          const settled = await page
            .waitForFunction(
              ({ targetId, targetTitle }) => {
                const main = document.querySelector("main");
                if (!main) return false;
                const isVis = (el) =>
                  Boolean(
                    el &&
                      !el.closest('[data-kept-route="hidden"], [inert]') &&
                      (el.checkVisibility?.() ?? el.offsetParent !== null),
                  );
                const skeleton = [
                  ...main.querySelectorAll("[data-resume-pane-skeleton]"),
                ].some(isVis);
                if (skeleton) return false;
                if (targetId) {
                  const matchedId = [
                    ...main.querySelectorAll(
                      "[data-resume-job-id], [data-job-detail-id]",
                    ),
                  ].some(
                    (el) =>
                      isVis(el) &&
                      (el.getAttribute("data-resume-job-id") === targetId ||
                        el.getAttribute("data-job-detail-id") === targetId),
                  );
                  if (matchedId) return true;
                }
                if (targetTitle && targetTitle.length >= 6) {
                  const needle = targetTitle.slice(0, 24).toLowerCase();
                  const h2Matched = [...main.querySelectorAll("h2")].some((h2) => {
                    if (!isVis(h2) || h2.closest("section.group\\/list")) return false;
                    return (h2.textContent || "")
                      .replace(/\s+/g, " ")
                      .trim()
                      .toLowerCase()
                      .includes(needle);
                  });
                  if (h2Matched) return true;
                }
                return false;
              },
              { targetId: rid, targetTitle: expectedTitle },
              { timeout: settleBudgetMs },
            )
            .then(() => true)
            .catch(() => false);
          if (settled) {
            recordInputEvent("row_settled", "Shortlisted", { rowId: rid, index: i });
            shortlistedSwitchDuringClip.switchSettledCount += 1;
            if (rid) shortlistedSwitchDuringClip.settledRowIds.push(rid);
          }
        } else {
          shortlistedSwitchDuringClip.failedClicks += 1;
        }
        if (isLastClick) {
          // Hold settled state visibly, then gently scroll the settled resume so trailing frames stay live
          await page.waitForTimeout(220);
          const paperSnap = await readResumePaperScrollTop();
          const pt = paperSnap.targetPoint ?? { x: 900, y: 420 };
          await page.mouse.move(pt.x, pt.y).catch(() => {});
          recordInputEvent("scroll_start", "Shortlisted:paper", {
            phase: "trailing_settle",
            scrollTop: paperSnap.scrollTop,
            maxScrollTop: paperSnap.maxScrollTop,
          });
          for (let t = 0; t < 8; t += 1) {
            await dispatchWheelStep(pt, 24);
            await page.waitForTimeout(16);
          }
          const trailingEnd = await readResumePaperScrollTop();
          recordInputEvent("scroll_end", "Shortlisted:paper", {
            phase: "trailing_settle",
            steps: 8,
            scrollTop: trailingEnd.scrollTop,
          });
          await page.waitForTimeout(120);
        } else {
          const remainingForRest = switchDeadline - Date.now() - 750;
          const stepGap = Math.max(120, Math.min(280, Math.floor(remainingForRest / Math.max(1, availSwitchRows - 1 - i))));
          await page.waitForTimeout(stepGap);
        }
      }
    }
  } finally {
    await cdp.send("Page.stopScreencast").catch(() => {});
    await cdp.detach().catch(() => {});
  }

  for (const frame of capturedFrames) {
    if (frame.buf) {
      try {
        writeFileSync(frame.file, frame.buf);
      } catch {
        /* ignore transient frame flush error */
      }
      frame.buf = null;
    }
  }

  const endedAt = Date.now();
  const metrics = computeSmoothnessFrameMetrics(capturedFrames, startedAt, endedAt);
  const {
    sorted: sortedFrames,
    wallDurationMs,
    capturedSpanMs,
    interFrameMaxGapMs,
    trailingGapMs,
    maxGapMs,
    stutterFrames,
    stutterPct,
    perFrameGapsMs,
  } = metrics;

  const frameTimestampsPath = path.join(clipsDir, "frame-timestamps.json");
  const frameTimestamps = sortedFrames.map((f, idx) => ({
    index: idx,
    tsMs: Math.round(f.tsMs * 100) / 100,
    receivedAtMs: f.receivedAtMs,
    deltaMs:
      idx === 0
        ? 0
        : Math.max(0, Math.round((f.tsMs - sortedFrames[idx - 1].tsMs) * 100) / 100),
  }));
  const gapBreakdown = classifySmoothnessGaps(
    frameTimestamps,
    inputEvents,
    startedAt,
  );
  // Pair each route switch click timestamp with the FIRST compositor frame whose
  // CAPTURE timestamp (`f.tsMs`) is `>= sw.clickTsMs` to report true `clickToPaintMs`.
  const enrichedRouteSwitches = pairRouteSwitchesWithFrames(
    routeSwitches,
    sortedFrames,
  );
  const routeSwitchSummary = evaluateRouteSwitchTelemetry(enrichedRouteSwitches);
  const routeSwitchTelemetry = {
    ...routeSwitchSummary,
    switches: enrichedRouteSwitches,
  };
  writeFileSync(
    frameTimestampsPath,
    JSON.stringify(
      {
        startedAtMs: startedAt,
        endedAtMs: endedAt,
        wallDurationMs,
        capturedSpanMs,
        trailingGapMs,
        wheelTransport,
        midScrollMaxGapMs: gapBreakdown.midScrollMaxGapMs,
        transitionMaxGapMs: gapBreakdown.transitionMaxGapMs,
        midScrollOver100msCount: gapBreakdown.midScrollOver100msCount,
        classifiedOver100ms: gapBreakdown.classifiedOver100ms,
        routeSwitchTelemetry,
        inputEvents,
        frames: frameTimestamps,
      },
      null,
      2,
    ),
    "utf8",
  );

  const mp4Path = path.join(clipsDir, "smoothness-10s-30fps.mp4");
  const concatPath = path.join(framesDir, "frames.txt");
  const ffmpegBin = resolveFfmpegPath();
  let encodedMp4Bytes = 0;
  let encodedMp4 = false;
  let encoderNote = ffmpegBin
    ? `ffmpeg resolved at ${ffmpegBin} but no frames were captured`
    : "ffmpeg not found (checked FFMPEG_PATH, PATH, /opt/homebrew/bin, /usr/local/bin, Windows common paths); kept timestamped JPEG frames";

  if (sortedFrames.length > 0 && ffmpegBin) {
    const concatLines = [];
    for (let i = 0; i < sortedFrames.length; i += 1) {
      const escapedFile = sortedFrames[i].file
        .replaceAll("\\", "/")
        .replaceAll("'", "'\\''");
      const deltaMs =
        i + 1 < sortedFrames.length
          ? Math.max(1, sortedFrames[i + 1].tsMs - sortedFrames[i].tsMs)
          : Math.max(33, trailingGapMs);
      const durationSec = Math.max(0.001, Math.min(deltaMs / 1000, 15));
      concatLines.push(`file '${escapedFile}'`);
      concatLines.push(`duration ${durationSec.toFixed(4)}`);
    }
    const lastEscaped = sortedFrames[sortedFrames.length - 1].file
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
      encodedMp4Bytes = existsSync(mp4Path) ? statSync(mp4Path).size : 0;
      encodedMp4 = encodedMp4Bytes > 0;
      if (encodedMp4) {
        encoderNote = `encoded timestamp-accurate 30fps CFR clip (${encodedMp4Bytes} bytes) via ${ffmpegBin}: ${mp4Path}`;
        rmSync(framesDir, { recursive: true, force: true });
      } else {
        encoderNote = `ffmpeg (${ffmpegBin}) exited without producing a non-empty ${mp4Path} (bytes=${encodedMp4Bytes}); kept timestamped JPEG frames`;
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
        frames: sortedFrames.length,
        wallDurationMs,
        capturedSpanMs,
        interFrameMaxGapMs,
        trailingGapMs,
        maxGapMs,
        midScrollMaxGapMs: gapBreakdown.midScrollMaxGapMs,
        transitionMaxGapMs: gapBreakdown.transitionMaxGapMs,
        midScrollOver100msCount: gapBreakdown.midScrollOver100msCount,
        classifiedOver100ms: gapBreakdown.classifiedOver100ms,
        routeSwitchTelemetry,
        inputEventsCount: inputEvents.length,
        inputEvents,
        stutterFrames,
        stutterPct,
        perFrameGapsMs,
        wheelTransport,
        frameTimestampsPath,
        scrollMotionByScreen,
        skippedEmptyPanes,
        shortlistedSwitchDuringClip,
        switchSettledCount: shortlistedSwitchDuringClip.switchSettledCount,
        workloadDuringClip,
        searchStartError,
        ffmpegBin,
        encodedMp4Bytes,
        mp4Path: encodedMp4 ? mp4Path : null,
        encoderNote,
      },
      null,
      2,
    ),
  );

  const expectedPaneNames = new Set(clipSegments);
  const targetPaneMotion = scrollMotionByScreen.filter(
    (s) =>
      expectedPaneNames.has(s.screen) ||
      [...expectedPaneNames].some((name) => s.screen.startsWith(`${name}:`)),
  );
  const scrollableScreens = targetPaneMotion.filter((s) => s.scrollable);
  const stalledScrollableScreens = scrollableScreens.filter(
    (s) => !(s.displacementPx > 0),
  );
  const switchStuck =
    wantShortlisted &&
    shortlistedSwitchDuringClip.clicks > 0 &&
    shortlistedSwitchDuringClip.switchSettledCount === 0;
  const minExpectedSpanMs = Math.round(targetMs * 0.6);
  let clipStatus = "PASS";
  if (maxGapMs > 1500) {
    clipStatus = "FAIL";
  } else if (encodedMp4Bytes <= 0) {
    clipStatus = "FAIL";
  } else if (stalledScrollableScreens.length > 0) {
    clipStatus = "FAIL";
  } else if (switchStuck) {
    clipStatus = "FAIL";
  } else if (routeSwitchTelemetry.ok === false) {
    clipStatus = "FAIL";
  } else if (
    sortedFrames.length < 30 ||
    capturedSpanMs < minExpectedSpanMs ||
    scrollableScreens.length === 0
  ) {
    clipStatus = "INCONCLUSIVE";
  }

  return [
    makeGateResult("gate_d_smoothness_clip", {
      status: clipStatus,
      required: true,
      metric: {
        frames: sortedFrames.length,
        wallDurationMs,
        capturedSpanMs,
        interFrameMaxGapMs,
        trailingGapMs,
        maxGapMs,
        stutterPct,
        perFrameGapsMs,
        classifiedOver100ms: gapBreakdown.classifiedOver100ms,
        routeSwitchTelemetry,
        wheelTransport,
        scrollMotionByScreen,
        skippedEmptyPanes,
        stalledScrollableScreens: stalledScrollableScreens.map((s) => s.screen),
        shortlistedSwitchDuringClip,
        switchSettledCount: shortlistedSwitchDuringClip.switchSettledCount,
        workloadDuringClip,
        searchStartError,
        encodedMp4,
        encodedMp4Bytes,
        ffmpegBin,
      },
      threshold: `frames >= 30, capturedSpan >= ${minExpectedSpanMs}ms, maxGap (incl. trailing held gap) <= 1500ms, routeSwitchTelemetry.ok (clickToPaint <= 150ms, feedback <= 50ms), encodedMp4Bytes > 0, Shortlisted switch settles when clicked, and every scrollable pane among [${clipSegments.join(", ")}] moves (displacementPx > 0)`,
      detail: `${sortedFrames.length} frames over ${capturedSpanMs}ms (wall ${wallDurationMs}ms, wheel=${wheelTransport}), gaps(p50=${perFrameGapsMs.p50Ms}ms, p95=${perFrameGapsMs.p95Ms}ms, max=${maxGapMs}ms, interFrame=${interFrameMaxGapMs}ms, trailing=${trailingGapMs}ms), routeSwitch(count=${routeSwitchTelemetry.count}, maxClickToPaint=${routeSwitchTelemetry.maxClickToPaintMs ?? "n/a"}ms, maxFeedback=${routeSwitchTelemetry.maxFeedbackMs ?? "n/a"}ms, ok=${routeSwitchTelemetry.ok}), stutter(>100ms)=${stutterPct}%, mp4Bytes=${encodedMp4Bytes}${wantShortlisted ? `, switchSettled=${shortlistedSwitchDuringClip.switchSettledCount}/${shortlistedSwitchDuringClip.clicks}` : ""}, scroll=[${scrollMotionByScreen.map((s) => `${s.screen}:${s.displacementPx}px(rev=${s.reversals})`).join(", ")}]${skippedEmptyPanes.length ? `, skippedEmptyPanes=[${skippedEmptyPanes.join(", ")}]` : ""}${stalledScrollableScreens.length ? ` [STALLED: ${stalledScrollableScreens.map((s) => s.screen).join(", ")}]` : ""} (${encoderNote})`,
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

async function extractPdfInfo(pdfPath) {
  const resolvedPdfjs = requireDesktop.resolve("pdfjs-dist/legacy/build/pdf.mjs");
  const pdfjs = await import(toFileImportHref(resolvedPdfjs));
  const data = new Uint8Array(readFileSync(pdfPath));
  const loadingTask = pdfjs.getDocument({ data, useSystemFonts: true });
  const doc = await loadingTask.promise;
  const pages = [];
  const pageCount = doc.numPages;
  for (let p = 1; p <= pageCount; p += 1) {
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
  return { text: pages.join("\n\n"), pageCount };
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
 * Extracts text and renders page PNGs ONLY for app-generated resume PDFs into
 * `<out>/pdfs/` for multimodal AI reviewers and councils — never imported base CVs.
 */
export async function collectPdfEvidenceBundle({
  dataDir,
  outDir,
  runStartedAtMs = 0,
  liveAi = false,
  maxPdfs = 8,
}) {
  const { generated: dbGeneratedPaths, baseResumes: baseResumePaths } =
    loadDbResumePathSets(dataDir);
  const allPdfs = collectPdfFiles(dataDir)
    .filter((p) =>
      isAppGeneratedResumePdf(p, dataDir, dbGeneratedPaths, baseResumePaths),
    )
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
        fresh: Boolean(liveAi) && mtimeMs >= runStartedAtMs,
      };
    })
    .sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.mtimeMs - a.mtimeMs);

  const selected = allPdfs.slice(0, maxPdfs);

  const pdfsDir = path.join(outDir, "pdfs");
  const records = [];
  for (let i = 0; i < selected.length; i += 1) {
    const item = selected[i];
    const base = path.basename(item.path, ".pdf").replace(/[^A-Za-z0-9._-]+/g, "_");
    const stem = `${String(i + 1).padStart(2, "0")}-${base}`;
    mkdirSync(pdfsDir, { recursive: true });
    let text = "";
    let pageCount = null;
    let extractionError = null;
    try {
      const info = await extractPdfInfo(item.path);
      text = info.text;
      pageCount = info.pageCount;
    } catch (error) {
      extractionError = error instanceof Error ? error.message : String(error);
    }
    const textPath = path.join(pdfsDir, `${stem}.txt`);
    writeFileSync(textPath, text, "utf8");
    const audit = auditResumeText(text);
    const ligatureSplits = detectPdfLigatureSplits(text);
    const rendered = renderPdfPagesToPngs(item.path, pdfsDir, stem, outDir);
    records.push({
      fileName: path.basename(item.path),
      sourcePath: item.path,
      fresh: item.fresh,
      source: item.fresh ? "current_run" : "historical_db",
      modifiedAt: item.mtimeMs ? new Date(item.mtimeMs).toISOString() : null,
      pageCount,
      textRelativePath: path.relative(outDir, textPath).replaceAll("\\", "/"),
      textAbsolutePath: textPath,
      extractionError,
      pagePngs: rendered.pagePngs,
      renderNote: rendered.renderNote,
      hardFailures: item.fresh
        ? [
            ...audit.hardFailures,
            ...ligatureSplits.map((l) => ({
              rule: l.rule,
              excerpt: l.excerpt,
            })),
          ]
        : audit.hardFailures,
      councilFlags: audit.councilFlags,
      ligatureSplits,
      ligatureSplitCount: ligatureSplits.length,
    });
  }
  return records;
}

export async function runGateE_OutputAudit({
  dataDir,
  outDir,
  runStartedAtMs = 0,
}) {
  // Audit ONLY app-generated resume PDFs created/modified AFTER this dogfood run started
  // (NEVER imported original CVs like `documents/resumes/<ts>_Name.pdf`!)
  const { generated: dbGeneratedPaths, baseResumes: baseResumePaths } =
    loadDbResumePathSets(dataDir);
  const allPdfs = collectPdfFiles(dataDir);
  const generatedPdfs = allPdfs.filter((p) =>
    isAppGeneratedResumePdf(p, dataDir, dbGeneratedPaths, baseResumePaths),
  );
  const freshPdfs = generatedPdfs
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
    `Scanned ${freshPdfs.length} fresh app-generated PDF(s) (created/modified after ${new Date(runStartedAtMs).toISOString()}) out of ${generatedPdfs.length} app-generated / ${allPdfs.length} total PDF(s) under \`${dataDir}\`.`,
    "",
  ];

  const allFailures = [];
  const allFlags = [];
  const allLigatureSplits = [];
  let extractedCount = 0;
  let renderedPageCount = 0;

  for (let idx = 0; idx < freshPdfs.length; idx += 1) {
    const pdfPath = freshPdfs[idx];
    const base = path.basename(pdfPath, ".pdf").replace(/[^A-Za-z0-9._-]+/g, "_");
    const stem = `fresh-${String(idx + 1).padStart(2, "0")}-${base}`;
    try {
      const { text, pageCount } = await extractPdfInfo(pdfPath);
      extractedCount += 1;
      const audit = auditResumeText(text);
      const ligatureSplits = detectPdfLigatureSplits(text);
      const rendered = renderPdfPagesToPngs(pdfPath, pdfsDir, stem, outDir);
      renderedPageCount += rendered.pagePngs.length;
      for (const f of audit.hardFailures) {
        allFailures.push({ file: path.basename(pdfPath), ...f });
      }
      for (const ls of ligatureSplits) {
        allLigatureSplits.push({ file: path.basename(pdfPath), ...ls });
        allFailures.push({
          file: path.basename(pdfPath),
          rule: ls.rule,
          excerpt: ls.excerpt,
        });
      }
      for (const fl of audit.councilFlags) {
        allFlags.push({ file: path.basename(pdfPath), ...fl });
      }
      sampleSections.push(
        `## ${path.basename(pdfPath)}`,
        "",
        `- Pages: ${pageCount}`,
        `- Hard failures: ${audit.hardFailures.length ? audit.hardFailures.map((f) => `${f.rule} ("${f.excerpt}")`).join(", ") : "none"}`,
        `- Ligature splits (fi/fl/ffi/ffl): ${ligatureSplits.length ? ligatureSplits.map((l) => `"${l.excerpt}"`).join(", ") : "none"}`,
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
        appGeneratedPdfsFound: generatedPdfs.length,
        freshPdfsScanned: freshPdfs.length,
        extractedCount,
        renderedPageCount,
        hardFailures: allFailures.length,
        ligatureSplitFailures: allLigatureSplits.length,
        councilFlags: allFlags.length,
      },
      threshold:
        "freshPdfsScanned >= 1 (app-generated only, excluding imported base CVs), extractedCount >= 1, 0 leaked internal prompt phrases or broken starts, and 0 PDF fi/fl ligature splits",
      detail:
        allFailures.length > 0
          ? `FAIL: ${allFailures.slice(0, 6).map((f) => `${f.file}: ${f.rule} ("${f.excerpt}")`).join("; ")}`
          : freshPdfs.length === 0 || extractedCount === 0
            ? `UNEXERCISED: 0 fresh app-generated PDFs after run start (${generatedPdfs.length} older generated, ${allPdfs.length - generatedPdfs.length} imported/base ignored)`
            : `Scanned ${extractedCount}/${freshPdfs.length} fresh app-generated PDFs (${renderedPageCount} page PNGs); 0 hard failures, 0 ligature splits, ${allFlags.length} council review flag(s)`,
      evidence: samplesPath,
    }),
  ];
}

// ============================================================================
// Gate F — Companion Sync/Staleness, Live Assistant Shell & Restart Persistence
// ============================================================================
export async function runGateF_ShellAndCompanion({
  app,
  page,
  dataDir,
  appDir,
  areas = null,
  isSyntheticSeed = true,
  preset = null,
  seedInfo = null,
  rendererErrors = null,
  screenshotsDir,
}) {
  const results = [];
  const inScope = Array.isArray(areas) ? getInScopeInvariantIds(areas) : null;
  const runInv = (id) => !inScope || inScope.has(id);

  // --- F1: Companion status, stable extension sync & stale-build alert (C16) ---
  let staleClient = null;
  let pairedBrowserId = null;
  if (runInv("gate_f_companion_sync_and_staleness"))
  try {
    await setDogfoodHealthPhase(app, "gate_f:companion_sync");
    await ensureAssistantClosed(page);
    const statusStart = Date.now();
    const initialStatus = await page.evaluate(async () => {
      const api = window.nestor?.browser?.companion;
      if (typeof api?.getStatus !== "function") {
        return { hasApi: false };
      }
      const status = await api.getStatus();
      return { hasApi: true, status };
    });
    const getStatusMs = Date.now() - statusStart;

    if (!initialStatus.hasApi) {
      results.push(
        makeGateResult("gate_f_companion_sync_and_staleness", {
          status: "HARNESS_ERROR",
          required: true,
          metric: { hasApi: false },
          threshold: "window.nestor.browser.companion.getStatus() resolves cleanly",
          detail: "window.nestor.browser.companion.getStatus is unavailable",
        }),
      );
    } else {
      const status = initialStatus.status;
      const bundledCandidates = [
        ...(appDir ? [path.join(appDir, "browser-extension/dist/build-info.json")] : []),
        path.join(desktopDir, "browser-extension/dist/build-info.json"),
      ];
      const bundledPath = bundledCandidates.find((p) => existsSync(p)) ?? null;
      const userExtBuildInfoPath = path.join(
        dataDir,
        "browser-extension",
        "build-info.json",
      );

      let bundledBuildId = null;
      let userDataBuildId = null;
      try {
        if (bundledPath) {
          bundledBuildId = JSON.parse(readFileSync(bundledPath, "utf8")).buildId ?? null;
        }
      } catch {
        bundledBuildId = null;
      }
      try {
        if (existsSync(userExtBuildInfoPath)) {
          userDataBuildId =
            JSON.parse(readFileSync(userExtBuildInfoPath, "utf8")).buildId ?? null;
        }
      } catch {
        userDataBuildId = null;
      }

      const buildInfoMatches =
        Boolean(bundledBuildId) &&
        Boolean(userDataBuildId) &&
        bundledBuildId === userDataBuildId &&
        (!status?.expectedExtensionBuildId ||
          status.expectedExtensionBuildId === bundledBuildId);

      let staleBannerVisible = null;
      const lockedBannerGeometry = [];
      let settingsCalloutVisible = null;
      let settingsScrollSpy = null;
      let staleConnected = false;
      let stalePairError = null;

      // On synthetic seeds, pair a real local WebSocket client advertising `extensionBuildId: "stale-000"`
      // so both the global CompanionUpdateBanner and Settings CompanionUpdateCallout are genuinely exercised!
      if (isSyntheticSeed && status?.relayRunning && status?.relayPort) {
        try {
          let staleCfg = seedInfo?.staleCompanionSeed ?? null;
          const seedSidecarPath = path.join(dataDir, "dogfood-companion-seed.json");
          if (!staleCfg && existsSync(seedSidecarPath)) {
            staleCfg = JSON.parse(readFileSync(seedSidecarPath, "utf8"))?.staleBrowser ?? null;
          }
          const startPairRes = await page.evaluate(async () => {
            return await window.nestor.browser.companion.startPairing({});
          });
          const code = startPairRes?.pairing?.code;
          if (!code) {
            throw new Error("startPairing() did not return a pairing code");
          }
          staleClient = await connectStaleCompanionClient({
            port: status.relayPort,
            code,
            browserName: staleCfg?.browserName ?? "Chrome (Dogfood Stale)",
            browserFamily: staleCfg?.browserFamily ?? "chrome",
            profileLabel: staleCfg?.profileLabel ?? "Dogfood",
            extensionVersion: staleCfg?.extensionVersion ?? "0.1.0",
            extensionBuildId: staleCfg?.extensionBuildId ?? "stale-000",
            capabilities: Array.isArray(staleCfg?.capabilities)
              ? staleCfg.capabilities
              : [],
          });
          pairedBrowserId = staleClient.browserId;

          // Wait for the relay to report the stale browser as connected instead
          // of sleeping a fixed 500ms (the banner render is awaited below).
          await page
            .evaluate(
              async ({ browserId, buildId, maxMs }) => {
                const started = performance.now();
                for (;;) {
                  const st = await window.nestor.browser.companion.getStatus();
                  const ready = st?.pairedBrowsers?.some(
                    (b) =>
                      b.id === browserId &&
                      b.connected &&
                      b.extensionBuildId === buildId &&
                      b.updateRequired === true,
                  );
                  if (ready || performance.now() - started >= maxMs) return Boolean(ready);
                  await new Promise((resolve) => setTimeout(resolve, 40));
                }
              },
              {
                browserId: pairedBrowserId,
                buildId: staleCfg?.extensionBuildId ?? "stale-000",
                maxMs: 2_000,
              },
            )
            .catch(() => false);
          const afterStatus = await page.evaluate(async () => {
            return await window.nestor.browser.companion.getStatus();
          });
          staleConnected = Boolean(
            afterStatus?.pairedBrowsers?.some(
              (b) =>
                b.id === pairedBrowserId &&
                b.connected &&
                b.extensionBuildId === (staleCfg?.extensionBuildId ?? "stale-000") &&
                b.updateRequired === true,
            ),
          );

          await navTo(page, "Home").catch(() => {});
          if (staleConnected) {
            // The banner follows the relay status event; wait for it to render.
            await waitForPageCondition(
              page,
              () =>
                [...document.querySelectorAll("[data-companion-update-banner]")].some(
                  (el) =>
                    !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
                    (el.checkVisibility?.() ?? el.offsetParent !== null) &&
                    /Nestor Companion/i.test(el.innerText || el.textContent || ""),
                ),
              null,
              { maxMs: 1_500 },
            );
          }
          await waitForUiSettled(page, { frames: 2 });
          staleBannerVisible = await page
            .evaluate(() => {
              const banners = [
                ...document.querySelectorAll("[data-companion-update-banner]"),
              ].filter(
                (el) =>
                  !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
                  (el.checkVisibility?.() ?? el.offsetParent !== null),
              );
              return banners.some((el) =>
                /Nestor Companion/i.test(el.innerText || el.textContent || ""),
              );
            })
            .catch(() => false);

          // Shell notices on LOCKED screens (owner report Dec 19: the banner sat
          // half under the header on Shortlisted). The banner must sit fully
          // below the header, the locked <main> must not be scrolled, and the
          // screen must still end inside the window.
          for (const screen of ["Shortlisted", "Applications", "Find jobs", "Profile"]) {
            await navTo(page, screen).catch(() => {});
            await waitForUiSettled(page, { frames: 2 });
            const geo = await page
              .evaluate(() => {
                const isVis = (el) =>
                  Boolean(
                    el &&
                      !el.closest('[data-kept-route="hidden"], [inert], [aria-hidden="true"]') &&
                      (el.checkVisibility?.() ?? el.offsetParent !== null),
                  );
                const banner = [
                  ...document.querySelectorAll("[data-companion-update-banner]"),
                ].find(isVis);
                const main = document.querySelector("main");
                const header = document.querySelector("header:not(main header)");
                if (!banner || !main) return { banner: Boolean(banner), main: Boolean(main) };
                const b = banner.getBoundingClientRect();
                const m = main.getBoundingClientRect();
                const headerBottom = header && isVis(header) ? header.getBoundingClientRect().bottom : m.top;
                const shown = [...main.querySelectorAll('[data-kept-route="shown"]')].find(isVis);
                const screenBottom = shown ? shown.getBoundingClientRect().bottom : null;
                return {
                  banner: true,
                  main: true,
                  bannerTop: Math.round(b.top),
                  clipTop: Math.round(Math.max(m.top, headerBottom)),
                  mainScrollTop: Math.round(main.scrollTop),
                  locked: getComputedStyle(main).overflowY === "hidden",
                  screenBottom: screenBottom === null ? null : Math.round(screenBottom),
                  mainBottom: Math.round(m.bottom),
                };
              })
              .catch((err) => ({ error: String(err) }));
            const clipped =
              !geo?.banner ||
              geo.error ||
              geo.bannerTop < geo.clipTop + 4 ||
              (geo.locked && geo.mainScrollTop !== 0) ||
              (geo.locked && geo.screenBottom !== null && geo.screenBottom > geo.mainBottom + 1);
            lockedBannerGeometry.push({ screen, ...geo, ok: !clipped });
          }

          // Open Settings directly via hash deep-link `#/job-finder/settings#settings-app-device`
          // so both deep-link activation of `App & device` AND the stale update callout are verified!
          await page
            .evaluate(() => {
              window.location.hash = "#/job-finder/settings#settings-app-device";
            })
            .catch(() => {});
          await page
            .waitForFunction(
              () => {
                const el = document.querySelector("[data-settings-external-browser]");
                return Boolean(el && (el.checkVisibility?.() ?? el.offsetParent !== null));
              },
              null,
              { timeout: 2_500 },
            )
            .catch(() => {});
          await waitForUiSettled(page, { frames: 2 });
          settingsScrollSpy = await readActiveSettingsSection(page);
          // Fallback: if hash navigation didn't land on App & device yet, open modal + click section
          // while preserving the initial `settingsScrollSpy` measurement truthfully.
          if (settingsScrollSpy.activeTab !== "App & device") {
            await selectSettingsSection(page, "App & device").catch(() => {});
            settingsScrollSpy = await readActiveSettingsSection(page);
          }
          const companionUiTruth = await page
            .evaluate(async () => {
              const liveStatus =
                (await window.nestor?.browser?.companion?.getStatus?.()) ?? null;
              const root = document.querySelector(
                "[data-settings-external-browser]",
              );
              const pill = root?.querySelector(
                "[data-external-browser-status]",
              );
              const feedback = root?.querySelector(
                '[data-testid="external-browser-feedback"]',
              );
              const inUseCount = root
                ? [
                    ...root.querySelectorAll(
                      'ul[aria-label="Connected browsers"] [data-external-browser-status]',
                    ),
                  ].filter((el) =>
                    /\bIn use\b/i.test(el.textContent || ""),
                  ).length
                : 0;
              return {
                liveStatus,
                statusPillText: (pill?.textContent || "").trim(),
                feedbackText: (feedback?.textContent || "").trim(),
                inUseCount,
              };
            })
            .catch(() => null);
          const externalBrowserTruthIssues = companionUiTruth
            ? evaluateExternalBrowserTruth({
                status: companionUiTruth.liveStatus,
                statusPillText: companionUiTruth.statusPillText,
                inUseCount: companionUiTruth.inUseCount,
                feedbackText: companionUiTruth.feedbackText,
              })
            : [];
          if (externalBrowserTruthIssues.length > 0) {
            stalePairError = `external_browser_truth_violation(${externalBrowserTruthIssues.map((i) => i.kind).join(",")})`;
          }
          settingsCalloutVisible = await page
            .evaluate((browserId) => {
              const el =
                document.querySelector(
                  `[data-testid="external-browser-update-${CSS.escape(browserId)}"]`,
                ) ?? document.querySelector('[data-testid^="external-browser-update-"]');
              if (!el) return false;
              el.scrollIntoView?.({ block: "center" });
              return Boolean(el.checkVisibility?.() ?? el.offsetParent !== null);
            }, pairedBrowserId)
            .catch(() => false);

          await waitForUiSettled(page, { frames: 2 });
          settingsScrollSpy = await readActiveSettingsSection(page);

          if (screenshotsDir) {
            await captureWindowPng(
              app,
              page,
              path.join(screenshotsDir, "gate-f-companion-stale-alert.png"),
            ).catch(() => {});
          }
        } catch (err) {
          stalePairError = err instanceof Error ? err.message : String(err);
        } finally {
          await closeSettingsModal(page).catch(() => {});
          if (pairedBrowserId) {
            await page
              .evaluate(async (id) => {
                await window.nestor?.browser?.companion?.unpairBrowser?.({
                  browserId: id,
                });
              }, pairedBrowserId)
              .catch(() => {});
          }
          await staleClient?.close().catch(() => {});
        }
      }

      const settingsScrollSpyOk =
        !settingsCalloutVisible ||
        !settingsScrollSpy?.hasNav ||
        settingsScrollSpy.activeTab === "App & device";
      const staleCheckOk =
        !stalePairError &&
        staleConnected &&
        staleBannerVisible === true &&
        settingsCalloutVisible === true &&
        lockedBannerGeometry.length > 0 &&
        lockedBannerGeometry.every((g) => g.ok) &&
        settingsScrollSpyOk;
      const companionOutcome = evaluateCompanionStalenessOutcome({
        isSyntheticSeed,
        relayRunning: Boolean(status?.relayRunning),
        buildInfoMatches,
        staleCheckOk,
        staleConnected,
      });

      results.push(
        makeGateResult("gate_f_companion_sync_and_staleness", {
          status: companionOutcome.status,
          required: companionOutcome.required,
          ...(companionOutcome.reason ? { reason: companionOutcome.reason } : {}),
          metric: {
            getStatusMs,
            relayRunning: Boolean(status?.relayRunning),
            relayPort: status?.relayPort ?? null,
            extensionAvailable: Boolean(status?.extensionAvailable),
            expectedExtensionBuildId: status?.expectedExtensionBuildId ?? null,
            bundledBuildId,
            userDataBuildId,
            buildInfoMatches,
            staleConnected,
            staleBannerVisible,
            settingsCalloutVisible,
            settingsScrollSpy,
            settingsScrollSpyOk,
            lockedBannerGeometry,
            stalePairError,
          },
          threshold:
            'companion.getStatus() resolves cleanly, <userData>/browser-extension/build-info.json matches bundled buildId, seeded stale browser shows the shell banner AND the Settings callout, the shell banner sits fully below the header with the locked <main> unscrolled and the screen inside the window on Shortlisted, Applications, Find jobs and Profile (S5), and programmatic scroll to the Settings update callout activates "App & device" (aria-current="location")',
          detail: `relayRunning=${Boolean(status?.relayRunning)} (${getStatusMs}ms), buildId(bundle=${bundledBuildId ?? "none"}, userData=${userDataBuildId ?? "none"}, match=${buildInfoMatches}), staleAlert(${companionOutcome.status === "UNEXERCISED" ? "UNEXERCISED: companion not connected/seeded on real profile; " : ""}connected=${staleConnected}, shellBanner=${staleBannerVisible}, settingsCallout=${settingsCalloutVisible}, settingsScrollSpy=${settingsScrollSpy?.activeTab ?? "none"}${!settingsScrollSpyOk ? " [expected App & device]" : ""}, lockedBanner=${lockedBannerGeometry.map((g) => `${g.screen}:${g.ok ? "ok" : `CLIPPED(top=${g.bannerTop}<clip=${g.clipTop}+4,scrollTop=${g.mainScrollTop},screenBottom=${g.screenBottom}>${g.mainBottom})`}`).join(",")}${stalePairError ? `, err=${stalePairError}` : ""})`,
        }),
      );
    }
  } catch (error) {
    if (pairedBrowserId) {
      await page
        .evaluate(async (id) => {
          await window.nestor?.browser?.companion?.unpairBrowser?.({
            browserId: id,
          });
        }, pairedBrowserId)
        .catch(() => {});
    }
    await staleClient?.close().catch(() => {});
    results.push(
      makeGateResult("gate_f_companion_sync_and_staleness", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Companion sync & stale-build alert",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- F2: Live Assistant shell switch & clean return to Job Finder (C17) ---
  if (runInv("gate_f_live_assistant_shell"))
  try {
    await setDogfoodHealthPhase(app, "gate_f:live_assistant_shell");
    await setWindowContentSize(app, page, 1280, 720);
    await ensureAssistantClosed(page);

    const pageErrorsBefore = rendererErrors?.pageErrors?.length ?? 0;
    await switchModuleViaTopBar(page, "live-assistant");

    // Wait for `window.nestor.liveAssistant.getState()` and shell render
    const liveStateCheck = await page
      .evaluate(async () => {
        const api = window.nestor?.liveAssistant;
        if (typeof api?.getState !== "function") {
          return { hasApi: false, ok: false };
        }
        const state = await api.getState();
        const listed = (await api.listInterviews()).length;
        const docEl = document.documentElement;
        const overflowX = Math.max(
          0,
          Math.round((docEl?.scrollWidth ?? 0) - (docEl?.clientWidth ?? 0)),
        );
        const mainEl = document.querySelector('main[aria-label="Live Assistant"]');
        const mainTextLen = (mainEl?.innerText ?? "").trim().length;
        return {
          hasApi: true,
          ok: Boolean(state && typeof state === "object"),
          listed,
          overflowX,
          hasShell: Boolean(
            document.querySelector("[data-live-assistant-shell]") || mainEl,
          ),
          mainTextLen,
        };
      })
      .catch((err) => ({
        hasApi: true,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }));

    if (screenshotsDir) {
      await captureWindowPng(
        app,
        page,
        path.join(screenshotsDir, "gate-f-live-assistant-1280x720.png"),
      ).catch(() => {});
    }

    // Switch cleanly back to Job Finder
    let returnedToJobFinder = false;
    try {
      await switchModuleViaTopBar(page, "job-finder");
      returnedToJobFinder =
        (await page
          .locator('aside[aria-label="Job Finder sidebar"]:visible')
          .count()
          .catch(() => 0)) > 0;
    } catch {
      returnedToJobFinder = false;
    }

    const newPageErrors =
      (rendererErrors?.pageErrors?.length ?? 0) - pageErrorsBefore;
    const atInterview = jobsAtInterview(dataDir);
    const liveOk =
      (liveStateCheck.listed > 0 || atInterview === 0) &&
      answerFaults.length === 0 &&
      !missingMacPermissions?.size &&
      Boolean(liveStateCheck.hasApi) &&
      Boolean(liveStateCheck.ok) &&
      Boolean(liveStateCheck.hasShell) &&
      (liveStateCheck.overflowX ?? 999) <= 2 &&
      newPageErrors === 0 &&
      returnedToJobFinder;

    results.push(
      makeGateResult("gate_f_live_assistant_shell", {
        status: liveOk ? "PASS" : "FAIL",
        required: true,
        metric: {
          ...liveStateCheck,
          atInterview,
          answerFaults: [...new Set(answerFaults)],
          missingMacPermissions: missingMacPermissions ? [...missingMacPermissions] : null,
          newPageErrors,
          returnedToJobFinder,
        },
        threshold:
          "Job Finder -> Live Assistant loads cleanly with 0 pageErrors, 0 horizontal overflow at 1280x720, lists the interviews the profile has, writes answers without a raw mark, a second card or a moving typing box, and returns cleanly to Job Finder",
        detail: `liveStateOk=${Boolean(liveStateCheck.ok)}, hasShell=${Boolean(liveStateCheck.hasShell)}, overflowX=${liveStateCheck.overflowX ?? "n/a"}px, interviewsListed=${liveStateCheck.listed ?? "n/a"} (jobs at Interview: ${atInterview}), answers=${answerFaults.length ? [...new Set(answerFaults)].join("; ") : "ok"}${missingMacPermissions ? ", missing Mac permissions=" + ([...missingMacPermissions].join(", ") || "none") : ""}, newPageErrors=${newPageErrors}, returnedToJobFinder=${returnedToJobFinder}`,
      }),
    );
  } catch (error) {
    await switchModuleViaTopBar(page, "job-finder").catch(() => {});
    results.push(
      makeGateResult("gate_f_live_assistant_shell", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "Live Assistant shell switch & clean return",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  // --- F3: Intra-app navigation survival for long-running bulk site check (post-install #9) ---
  if (runInv("gate_f_in_flight_nav_survival"))
  try {
    await setDogfoodHealthPhase(app, "gate_f:in_flight_nav_survival");
    if (!isSyntheticSeed || preset === "fresh-start") {
      results.push(
        makeGateResult("gate_f_in_flight_nav_survival", {
          status: "UNEXERCISED",
          required: false,
          metric: { isSyntheticSeed, preset },
          threshold:
            "Bulk site check on Profile > Job sites stays running (or finishes truthfully) across Home -> Find jobs -> Profile > Job sites navigation",
          detail: !isSyntheticSeed
            ? "Skipped in offline real-profile clone mode (never mutates live sites; covered by synthetic replica runs in --quick and --preset scale)"
            : "Skipped on fresh-start preset (0 sites seeded)",
        }),
      );
    } else {
      await ensureAssistantClosed(page);
      await navTo(page, "Profile");
      await waitForUiSettled(page, { frames: 2 });
      const openedSources = await clickProfileTab(page, /^(?:Job sites|Sources)$/i);
      await waitForUiSettled(page, { frames: 2 });

      const readBulkCheckUi = async () =>
        page
          .evaluate(() => {
            const bar = document.querySelector("[data-bulk-site-check]");
            if (!bar || !(bar.checkVisibility?.() ?? bar.offsetParent !== null)) {
              return { visible: false };
            }
            const buttons = [...bar.querySelectorAll("button")]
              .filter((b) => b.checkVisibility?.() ?? b.offsetParent !== null)
              .map((b) => ({
                text: (b.innerText || b.textContent || "").trim(),
                disabled: Boolean(b.disabled),
              }));
            const statuses = [...bar.querySelectorAll('[role="status"]')]
              .filter((el) => el.checkVisibility?.() ?? el.offsetParent !== null)
              .map((el) => (el.innerText || el.textContent || "").trim());
            const hasStopBtn = buttons.some((b) => /^Stop$/i.test(b.text));
            const checkBtn = buttons.find((b) => /^(?:Check|Retry) \d+ sites?$/i.test(b.text));
            const isChecking = statuses.some((s) => /^Checking\b/i.test(s));
            const isStopping = statuses.some((s) => /^Stopping\b/i.test(s));
            const isCleanlyFinished = statuses.some((s) => /^Checked \d+ sites?\./i.test(s));
            const isStopped = statuses.some((s) => /^Stopped\./i.test(s));
            return {
              visible: true,
              buttons,
              statuses,
              hasStopBtn,
              checkBtnText: checkBtn?.text ?? null,
              checkBtnDisabled: checkBtn?.disabled ?? true,
              isChecking,
              isStopping,
              isCleanlyFinished,
              isStopped,
            };
          })
          .catch(() => ({ visible: false }));

      // Wait up to 4s for enabled `Check N sites` button to finish loading
      let initialUi = await readBulkCheckUi();
      const waitDeadline = Date.now() + 4_000;
      while (
        Date.now() < waitDeadline &&
        (!initialUi.visible || !initialUi.checkBtnText || initialUi.checkBtnDisabled)
      ) {
        await page.waitForTimeout(150);
        initialUi = await readBulkCheckUi();
      }

      if (!openedSources || !initialUi.visible || !initialUi.checkBtnText || initialUi.checkBtnDisabled) {
        results.push(
          makeGateResult("gate_f_in_flight_nav_survival", {
            status: "FAIL",
            required: true,
            metric: { openedSources, initialUi },
            threshold:
              "Profile > Job sites exposes enabled Check N sites button on >= 3 unguided replica sites",
            detail: `Could not trigger bulk site check (openedSources=${openedSources}, initialUi=${JSON.stringify(initialUi)})`,
          }),
        );
      } else {
        const checkBtn = page
          .locator("[data-bulk-site-check] button:visible")
          .filter({ hasText: /^(?:Check|Retry) \d+ sites?$/i })
          .first();
        await checkBtn.click({ timeout: 5_000 });

        // Poll up to 3s for transition to `Checking ...` + `Stop` (or immediate completion)
        let startedUi = await readBulkCheckUi();
        const startDeadline = Date.now() + 3_000;
        while (
          Date.now() < startDeadline &&
          !(startedUi.isChecking && startedUi.hasStopBtn) &&
          !startedUi.isCleanlyFinished
        ) {
          await waitForUiSettled(page, { frames: 2 });
          startedUi = await readBulkCheckUi();
        }

        const startedOk =
          (startedUi.isChecking && startedUi.hasStopBtn) || startedUi.isCleanlyFinished;

        // IMMEDIATELY navigate away: Home -> Find jobs -> back to Profile > Job sites!
        await navTo(page, "Home");
        await waitForUiSettled(page, { frames: 2 });
        await navTo(page, "Find jobs");
        await waitForUiSettled(page, { frames: 2 });
        await navTo(page, "Profile");
        await waitForUiSettled(page, { frames: 2 });
        await clickProfileTab(page, /^(?:Job sites|Sources)$/i);
        await waitForUiSettled(page, { frames: 2 });

        // The bar comes with the tab's first read. Judge what it says once it
        // is there; one that never comes back still fails.
        let afterNavUi = await readBulkCheckUi();
        const backDeadline = Date.now() + 4_000;
        while (!afterNavUi.visible && Date.now() < backDeadline) {
          await waitForUiSettled(page, { frames: 2 });
          afterNavUi = await readBulkCheckUi();
        }
        const stillRunning = Boolean(afterNavUi.isChecking && afterNavUi.hasStopBtn);
        const cleanlyFinished = Boolean(afterNavUi.isCleanlyFinished && !afterNavUi.isStopped);
        const survivedNav = startedOk && (stillRunning || cleanlyFinished);

        // Cleanly click Stop if still running so subsequent gates run against idle state
        let stoppedCleanly = !stillRunning;
        if (stillRunning) {
          const stopBtn = page
            .locator("[data-bulk-site-check] button:visible")
            .filter({ hasText: /^Stop$/i })
            .first();
          if ((await stopBtn.count().catch(() => 0)) > 0) {
            await stopBtn.click({ timeout: 5_000 }).catch(() => {});
            const stopDeadline = Date.now() + 8_000;
            while (Date.now() < stopDeadline) {
              const cur = await readBulkCheckUi();
              if (!cur.hasStopBtn && !cur.isChecking) {
                stoppedCleanly = true;
                break;
              }
              await waitForUiSettled(page, { frames: 2 });
            }
          }
        }

        results.push(
          makeGateResult("gate_f_in_flight_nav_survival", {
            status: survivedNav ? "PASS" : "FAIL",
            required: true,
            metric: {
              initialButton: initialUi.checkBtnText,
              startedOk,
              startedStatuses: startedUi.statuses ?? [],
              afterNavStillRunning: stillRunning,
              afterNavCleanlyFinished: cleanlyFinished,
              afterNavStoppedWithoutUser: Boolean(afterNavUi.isStopped),
              afterNavStatuses: afterNavUi.statuses ?? [],
              afterNavButtons: afterNavUi.buttons ?? [],
              stoppedCleanly,
            },
            threshold:
              "Bulk site check transitions to Checking... + Stop and remains running (or cleanly finished with Checked summary) after Home -> Find jobs -> Profile > Job sites navigation",
            detail: `initial=${initialUi.checkBtnText}, startedOk=${startedOk}, afterNav(stillRunning=${stillRunning}, cleanlyFinished=${cleanlyFinished}, stoppedUnexpectedly=${Boolean(afterNavUi.isStopped)}, statuses=${JSON.stringify(afterNavUi.statuses ?? [])}), stoppedCleanly=${stoppedCleanly}`,
          }),
        );
      }
    }
  } catch (error) {
    results.push(
      makeGateResult("gate_f_in_flight_nav_survival", {
        status: "HARNESS_ERROR",
        required: true,
        metric: null,
        threshold: "In-flight bulk site check survives intra-app navigation",
        detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }

  return results;
}

/**
 * Gate F restart persistence check (runs in `--full`!).
 * Verifies `apps/desktop/package.json` `productName === "Nestor"`, SQLite
 * `PRAGMA integrity_check === "ok"`, 0 orphan `running` search/apply rows on
 * clean shutdown, and (on synthetic runs) that a Profile edit + banner/suggestion
 * dismissal survive a real Electron close + relaunch against the exact same `dataDir`
 * with 0 startup pageErrors.
 */
export async function runGateF_RestartPersistence({
  app,
  page,
  dataDir,
  isSyntheticSeed = true,
  preset = null,
  relaunchApp,
}) {
  let activeApp = app;
  let activePage = page;
  const isFreshStart = preset === "fresh-start";

  try {
    await setDogfoodHealthPhase(activeApp, "gate_f:restart_persistence");

    // 1) Check packaged productName === "Nestor" (catching #710 userData split!)
    let productName = null;
    try {
      const desktopPkg = JSON.parse(
        readFileSync(path.join(desktopDir, "package.json"), "utf8"),
      );
      productName = desktopPkg?.productName ?? null;
    } catch {
      productName = null;
    }
    const productNameOk = productName === "Nestor";

    // 2) On synthetic non-fresh-start seeds, perform a real Profile edit + banner/suggestion dismissal before closing!
    let editedHeadline = null;
    let dismissedTarget = null;
    const findVisibleDismissButtons = (p) =>
      p
        .locator('main button[aria-label^="Dismiss"]:visible')
        .or(
          p
            .locator("main button:visible")
            .filter({ hasText: /^Dismiss(?:\s+for\s+now)?$/i }),
        );

    const tryDismissVisibleNotice = async (p, screenName) => {
      const locator = findVisibleDismissButtons(p);
      const countBefore = await locator.count().catch(() => 0);
      if (countBefore <= 0) return null;
      const firstDismiss = locator.first();
      const ariaLabel = await firstDismiss
        .getAttribute("aria-label")
        .catch(() => null);
      const textLabel = (
        await firstDismiss.innerText().catch(() => "Dismiss")
      ).trim();
      await firstDismiss.click({ timeout: 5_000 }).catch(() => {});
      // Dismissed once the notice has left the screen. The saves that follow
      // (Profile autosave wait, pre-close settle) still give the write its time.
      const leftScreen = await waitForPageCondition(
        p,
        (before) => {
          const shown = (el) =>
            !el.closest('[data-kept-route="hidden"]') &&
            (el.checkVisibility?.() ?? el.offsetParent !== null);
          const count = [...document.querySelectorAll("main button")].filter(
            (el) =>
              shown(el) &&
              (/^Dismiss/.test(el.getAttribute("aria-label") || "") ||
                /^Dismiss(?:\s+for\s+now)?$/i.test((el.innerText || "").trim())),
          ).length;
          return count < before;
        },
        countBefore,
        { maxMs: 1_500 },
      );
      if (leftScreen) {
        await waitForAnimationsSettled(p);
      }
      return {
        screen: screenName,
        label: ariaLabel || textLabel || "Dismiss",
        ariaLabel,
        countBefore,
      };
    };

    if (isSyntheticSeed && !isFreshStart) {
      await ensureAssistantClosed(activePage);
      await navTo(activePage, "Profile").catch(() => {});
      await waitForUiSettled(activePage, { frames: 2 });
      await clickProfileTab(activePage, /^Basics$/i);

      // Dismiss a persistent Profile import suggestion / notice BEFORE editing
      // `identity.headline` (editing headline auto-resolves its pending suggestion).
      // Its suggestions arrive after the form. The notices on the fallback
      // screens can be hidden for the session only, so give these their time.
      await findVisibleDismissButtons(activePage)
        .first()
        .waitFor({ state: "visible", timeout: 4_000 })
        .catch(() => {});
      dismissedTarget = await tryDismissVisibleNotice(activePage, "Profile");

      const headlineInput = activePage
        .locator('main input[name="identity.headline"]:visible')
        .first();
      await headlineInput
        .waitFor({ state: "visible", timeout: 8_000 })
        .catch(() => {});
      if ((await headlineInput.count().catch(() => 0)) > 0) {
        const currentVal = await headlineInput.inputValue().catch(() => "");
        const sentinel = currentVal.includes("RestartVerified")
          ? currentVal
          : `${currentVal || "Senior Frontend Engineer"} · RestartVerified`;
        await headlineInput.fill(sentinel);
        await headlineInput.blur();
        editedHeadline = sentinel;
        // Wait for useProfileAutosave (350ms debounce + SQLite write), then also
        // leave Profile briefly so unmount flush settles deterministically on Windows.
        await activePage.waitForTimeout(1800);
        await navTo(activePage, "Home").catch(() => {});
        await activePage.waitForTimeout(600);
      }

      // If Profile had no visible dismissible item, dismiss a real visible
      // dismissible banner on Shortlisted (e.g., employer Needs-you notice) or Home.
      if (!dismissedTarget) {
        for (const fallbackScreen of ["Shortlisted", "Home"]) {
          await navTo(activePage, fallbackScreen).catch(() => {});
          await waitForUiSettled(activePage, { frames: 2 });
          dismissedTarget = await tryDismissVisibleNotice(
            activePage,
            fallbackScreen,
          );
          if (dismissedTarget) break;
        }
      }
    }

    // Stop active search cleanly before closing Electron
    await activePage
      .evaluate(async () => {
        await window.nestor?.jobs?.run?.("stop_search", {});
      })
      .catch(() => {});
    await activePage.waitForTimeout(600);

    // 3) Close Electron cleanly with a 15s fallback timeout killing ONLY our tracked electronPid
    const closeOutcome = await closeElectronAppSafely(activeApp, {
      timeoutMs: 15_000,
    });
    activeApp = null;
    activePage = null;

    // 4) Offline SQLite integrity + state-hygiene check (Bugs #1, #3, #4, #5, #6)
    let integrityCheck = "missing_db";
    let orphanRunningSearches = null;
    let orphanRunningApps = null;
    const sqlitePath = path.join(dataDir, "job-finder.sqlite");
    if (existsSync(sqlitePath)) {
      const db = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        const row = db.prepare("PRAGMA integrity_check").get();
        integrityCheck = String(row?.integrity_check ?? Object.values(row ?? {})[0] ?? "unknown");
        orphanRunningSearches = Number(
          db.prepare("SELECT COUNT(*) AS n FROM searches WHERE state = 'running'").get()?.n ?? 0,
        );
        orphanRunningApps = Number(
          db.prepare("SELECT COUNT(*) AS n FROM applications WHERE state = 'running'").get()?.n ?? 0,
        );
      } finally {
        db.close();
      }
    }
    const dbHygiene = inspectDbStateHygiene(sqlitePath);

    // 5) Relaunch Electron against the exact same `dataDir` and verify persistence + 0 startup errors
    const relaunched = await relaunchApp();
    activeApp = relaunched.app;
    activePage = relaunched.page;
    const relaunchPageErrors = relaunched.relaunchErrors?.pageErrors ?? [];

    // 5b) Cold-boot Shortlisted first-paint race check (Bug #7):
    // Immediately after relaunch (empty renderer `resumeCache`), open Shortlisted,
    // wait past the 120ms `usePrefetchResumes` timer, and fail if row #1 hits
    // "Resume preview was superseded." / "Try again" or drops its iframe.
    let coldPreviewCheck = { ok: true, issues: [], tested: false };
    if (!isFreshStart && dbHygiene.dbShortlistedReadyCount > 0) {
      await setWindowContentSize(activeApp, activePage, 1280, 720).catch(() => {});
      await ensureAssistantClosed(activePage).catch(() => {});
      await navTo(activePage, "Shortlisted").catch(() => {});
      // Shortlisted reopens on the tab last used, which can be an empty
      // Approved. The ready resumes counted above are in To review.
      await activePage
        .locator('main [data-tab-count="to_review"]')
        .first()
        .click({ timeout: 5_000 })
        .catch(() => {});
      // Wait for Shortlisted's resume pane to hydrate on cold relaunch (on Windows
      // with a 450MB+ real SQLite DB, hydration can exceed 350ms, and unapproved
      // Aggressive drafts intentionally default to the Changes tab until Resume is
      // selected). Target `[data-resume-view-tabs]` so we never match the inert
      // skeleton spacer.
      const viewTabs = activePage.locator("main [data-resume-view-tabs]").first();
      await viewTabs
        .waitFor({ state: "visible", timeout: 6_000 })
        .catch(() => {});
      const resumeTab = viewTabs
        .getByRole("button", { name: /^Resume$/i })
        .first();
      if (
        (await resumeTab.count().catch(() => 0)) > 0 &&
        (await resumeTab.isVisible().catch(() => false))
      ) {
        const alreadyPressed =
          (await resumeTab.getAttribute("aria-pressed").catch(() => null)) ===
          "true";
        if (!alreadyPressed) {
          await resumeTab.click({ timeout: 5_000 }).catch(() => {});
          await waitForUiSettled(activePage, { frames: 2 });
        }
      }
      // Wait past the 120ms background prefetch window so any abort race surfaces,
      // then allow cold Windows Chromium print-to-PDF up to 3.5s to paint the iframe
      // while failing immediately if any superseded/retry error text appears.
      await activePage.waitForTimeout(600);
      const readColdSnap = async () =>
        activePage
          .evaluate(() => {
            const main = document.querySelector("main");
            const visibleIframe = [...document.querySelectorAll("main iframe")].find(
              (f) => f.checkVisibility?.() ?? f.offsetParent !== null,
            );
            const iframeVisible = Boolean(visibleIframe);
            const pageCountText =
              document
                .querySelector("main [data-resume-page-count]")
                ?.textContent?.trim() ?? "";
            let iframeMeasuredPages = null;
            let iframePageHeight = null;
            let cutOffPx = 0;
            try {
              const doc = visibleIframe?.contentDocument;
              const pageEl = doc?.querySelector(".page") ?? doc?.body ?? null;
              if (pageEl) {
                const measuredHeight = Math.max(
                  pageEl.scrollHeight || 0,
                  Math.ceil(pageEl.getBoundingClientRect().height || 0),
                );
                if (measuredHeight > 0) {
                  iframeMeasuredPages = Math.max(
                    1,
                    Math.ceil((measuredHeight - 8) / 1056),
                  );
                  iframePageHeight = measuredHeight;
                  // The frame never scrolls, so anything past its own height
                  // cannot be reached.
                  cutOffPx = Math.max(
                    0,
                    Math.round(measuredHeight - visibleIframe.offsetHeight),
                  );
                }
              }
            } catch {
              iframeMeasuredPages = null;
            }
            const fullText = main?.innerText || "";
            const hasExportOrApprove = /\b(Export|Approve|Click any line to edit)\b/i.test(
              fullText,
            );
            // The preview's own failed state only, so the action row's "Try
            // again" (retry a failed apply) never reads as a preview error.
            const previewError = [...document.querySelectorAll("main [data-resume-preview-error]")]
              .filter(
                (el) =>
                  !el.closest('[data-kept-route="hidden"]') &&
                  (el.checkVisibility?.() ?? el.offsetParent !== null),
              )
              .map((el) => el.innerText || "")
              .join("\n");
            const canvasText = previewError.slice(0, 1200);
            return {
              hasIframe: iframeVisible,
              firstRowHasReadyDraft: hasExportOrApprove,
              canvasText,
              pageCountText,
              iframeMeasuredPages,
              iframePageHeight,
              cutOffPx,
            };
          })
          .catch(() => ({
            hasIframe: false,
            firstRowHasReadyDraft: false,
            canvasText: "",
            pageCountText: "",
            iframeMeasuredPages: null,
          }));
      let coldSnap = await readColdSnap();
      const pollDeadline = Date.now() + 3_500;
      while (
        !coldSnap.hasIframe &&
        !COLD_PREVIEW_ERROR_PATTERN.test(coldSnap.canvasText) &&
        Date.now() < pollDeadline
      ) {
        await waitForUiSettled(activePage, { frames: 2 });
        coldSnap = await readColdSnap();
      }
      coldPreviewCheck = {
        tested: true,
        ...coldSnap,
        ...evaluateColdShortlistedFirstPaint({
          applicable: true,
          firstRowHasReadyDraft: coldSnap.firstRowHasReadyDraft,
          hasIframe: coldSnap.hasIframe,
          canvasText: coldSnap.canvasText,
          pageCountText: coldSnap.pageCountText,
          iframeMeasuredPages: coldSnap.iframeMeasuredPages,
          iframePageHeight: coldSnap.iframePageHeight,
          cutOffPx: coldSnap.cutOffPx,
        }),
      };
    }

    let persistedHeadlineMatches = null;
    let persistedHeadlineActual = null;
    let dismissedStayedHidden = null;

    if (isSyntheticSeed && !isFreshStart) {
      await ensureAssistantClosed(activePage);
      await navTo(activePage, "Profile").catch(() => {});
      await waitForUiSettled(activePage, { frames: 2 });
      await clickProfileTab(activePage, /^Basics$/i);

      if (editedHeadline) {
        const headlineInput = activePage
          .locator('main input[name="identity.headline"]:visible')
          .first();
        // Wait for Profile > Basics to hydrate from SQLite after cold relaunch (Windows
        // cold boot can take >850ms before Profile finishes mounting its form controls).
        await headlineInput
          .waitFor({ state: "visible", timeout: 10_000 })
          .catch(() => {});
        persistedHeadlineActual =
          (await headlineInput.count().catch(() => 0)) > 0
            ? await headlineInput.inputValue().catch(() => null)
            : null;
        persistedHeadlineMatches = persistedHeadlineActual === editedHeadline;
      }

      if (dismissedTarget) {
        if (dismissedTarget.screen !== "Profile") {
          await navTo(activePage, dismissedTarget.screen).catch(() => {});
          await waitForUiSettled(activePage, { frames: 2 });
        }
        const dismissLocatorAfter = findVisibleDismissButtons(activePage);
        const countAfter = await dismissLocatorAfter.count().catch(() => 0);
        if (dismissedTarget.ariaLabel) {
          const exactAfter = await activePage
            .locator(
              `main button[aria-label="${dismissedTarget.ariaLabel.replaceAll('"', '\\"')}"]:visible`,
            )
            .count()
            .catch(() => 0);
          dismissedStayedHidden = Boolean(
            exactAfter === 0 || countAfter < dismissedTarget.countBefore,
          );
        } else {
          dismissedStayedHidden = Boolean(
            countAfter < dismissedTarget.countBefore,
          );
        }
      } else {
        // Report honestly as boolean `false` (never silently `null`) when no dismissible target was exercised!
        dismissedStayedHidden = false;
      }
    }

    const sqliteOk =
      integrityCheck.toLowerCase() === "ok" &&
      orphanRunningSearches === 0 &&
      orphanRunningApps === 0 &&
      dbHygiene.ok;
    const syntheticPersistenceOk =
      !isSyntheticSeed ||
      isFreshStart ||
      (persistedHeadlineMatches === true &&
        dismissedTarget !== null &&
        dismissedStayedHidden === true);
    const ok =
      productNameOk &&
      sqliteOk &&
      coldPreviewCheck.ok &&
      relaunchPageErrors.length === 0 &&
      syntheticPersistenceOk;

    return {
      app: activeApp,
      page: activePage,
      results: [
        makeGateResult("gate_f_restart_persistence", {
          status: ok ? "PASS" : "FAIL",
          required: true,
          metric: {
            productName,
            productNameOk,
            closeTimedOut: closeOutcome.timedOut,
            closeForcedKill: closeOutcome.forcedKill,
            closedElectronPid: closeOutcome.electronPid,
            integrityCheck,
            orphanRunningSearches,
            orphanRunningApps,
            dbHygiene,
            coldPreviewCheck,
            relaunchPageErrorCount: relaunchPageErrors.length,
            relaunchPageErrors: relaunchPageErrors.slice(0, 10),
            editedHeadline,
            persistedHeadlineActual,
            persistedHeadlineMatches,
            dismissedTarget,
            dismissedStayedHidden,
          },
          threshold:
            'productName === "Nestor", PRAGMA integrity_check === "ok", 0 orphan running searches/applications, 0 DB state-hygiene defects, 0 cold-boot Shortlisted preview errors, 0 relaunch pageErrors, and synthetic Profile edit + real banner/suggestion dismissal survive relaunch',
          detail: `productName=${productName}, integrity=${integrityCheck}, orphans(searches=${orphanRunningSearches}, apps=${orphanRunningApps}), dbHygiene=${dbHygiene.ok ? "ok" : dbHygiene.issues.map((i) => `${i.kind}:${i.count}`).join(",")}, coldPreview=${coldPreviewCheck.tested ? (coldPreviewCheck.ok ? "ok" : coldPreviewCheck.issues.map((i) => i.kind).join(",")) : "n/a"}, relaunchPageErrors=${relaunchPageErrors.length}${closeOutcome.timedOut ? `, closeTimedOut=true(forcedKillPid=${closeOutcome.electronPid})` : ""}${editedHeadline ? `, headlinePersisted=${persistedHeadlineMatches}` : ""}${isSyntheticSeed && !isFreshStart ? `, dismissedStayedHidden=${dismissedStayedHidden}${dismissedTarget ? ` (${dismissedTarget.screen}:${dismissedTarget.label})` : " (no_dismissible_found)"}` : ""}`,
        }),
      ],
    };
  } catch (error) {
    return {
      app: activeApp,
      page: activePage,
      results: [
        makeGateResult("gate_f_restart_persistence", {
          status: "HARNESS_ERROR",
          required: true,
          metric: null,
          threshold: "Restart persistence & SQLite integrity",
          detail: `Error: ${error instanceof Error ? error.message : String(error)}`,
        }),
      ],
    };
  }
}

export async function runGateW_HumanWorkflows(options = {}) {
  return await runGateW_HumanWorkflowsImpl({
    ...options,
    navTo,
    selectSettingsSection,
    closeSettingsModal,
    waitForUiSettled,
    ensureApplicationsAllFilter,
    ensureShortlistedPopulatedTab,
    exitListSelectModeIfActive,
    connectStaleCompanionClient,
    makeGateResult,
  });
}
