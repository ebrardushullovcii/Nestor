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
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { inflateSync } from "node:zlib";
import { desktopDir, requireDesktop } from "./common.mjs";
import {
  p95,
  processTreeMemory,
  readMainHealth,
  sampleApp,
  watchMainHealth,
  workState,
} from "./perf-sample.mjs";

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

export async function captureWindowPngBuffer(app, page) {
  try {
    const win = await app.browserWindow(page);
    const pngBase64 = await win.evaluate(async (browserWindow) =>
      (await browserWindow.webContents.capturePage()).toPNG().toString("base64"),
    );
    return Buffer.from(pngBase64, "base64");
  } catch {
    return await page.screenshot({ fullPage: false });
  }
}

export async function captureWindowPng(app, page, filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const buf = await captureWindowPngBuffer(app, page);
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
function decodePngRgb(pngBuffer, maxRowExclusive = Infinity) {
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
  const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG buffer passed to checkRegionPainted");
  }
  const pngWidth = buf.readUInt32BE(16);
  const pngHeight = buf.readUInt32BE(20);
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

  const decoded = decodePngRgb(buf, y1);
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
      if (browserWindow.isFullScreen?.()) {
        browserWindow.setFullScreen(false);
      }
      if (browserWindow.isMaximized?.()) {
        browserWindow.unmaximize();
      }
      browserWindow.setMinimumSize(Math.min(w, 960), Math.min(h, 640));
      browserWindow.setContentSize(w, h);
    },
    { w: width, h: height },
  );
  await page.waitForTimeout(450);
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
      await page.waitForTimeout(350);
      return true;
    }
  }
  return false;
}

/**
 * Ensures Shortlisted is showing a populated tab (`To review` or `Approved`)
 * instead of sitting on a persisted empty tab (e.g. `Approved 0` while `To review 421`
 * holds real resumes). Mirrors `ensureApplicationsAllFilter` so Gates B/C/D and
 * evidence captures exercise actual Shortlisted rows on real-profile clones too.
 */
async function ensureShortlistedPopulatedTab(page) {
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
    await page.waitForTimeout(450);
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
        await page.waitForTimeout(350);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Finds a Shortlisted row with a rendered resume preview `<iframe>` so
 * click-to-edit, Changes persistence, paper height, transition flicker, and
 * evidence captures don't falsely mark real-profile runs as UNEXERCISED when
 * the top rows are still writing/queued.
 * Scans up to `maxRows` (default 25) rows, and if none are ready yet tries the
 * `Needs approval` / `Resume ready` / `Ready` status filter and alternate tab.
 */
async function findShortlistedReadyIframeTarget(
  page,
  { maxRows = 25, preferCompanyRegex = null, excludeRowIds = [] } = {},
) {
  const excluded = new Set(excludeRowIds.map(String));
  const hasVisibleIframe = async () =>
    (await page.locator("main iframe:visible").count().catch(() => 0)) > 0;
  const activateResumeTabIfVisible = async () => {
    const tab = page
      .locator("main")
      .getByRole("button", { name: /^Resume$/i })
      .first();
    if ((await tab.count().catch(() => 0)) > 0 && (await tab.isVisible().catch(() => false))) {
      await tab.click({ timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(350);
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

  if (excluded.size === 0 && !preferCompanyRegex) {
    await activateResumeTabIfVisible();
    if (await hasVisibleIframe()) {
      return {
        hasIframe: true,
        rowsChecked: 1,
        matchedRowIndex: 0,
        matchedRowId: await readActiveRowId(),
        usedFilter: null,
        switchedTab: false,
      };
    }
    const sheetState = await getDetailSheetOverlayState(page);
    if (sheetState.covering) {
      if (sheetState.hasResumeBtn) {
        await activateResumeTabIfVisible();
        if (await hasVisibleIframe()) {
          return {
            hasIframe: true,
            rowsChecked: 1,
            matchedRowIndex: 0,
            matchedRowId: await readActiveRowId(),
            usedFilter: null,
            switchedTab: false,
          };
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
          await page.waitForTimeout(450);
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
        await page.waitForTimeout(420);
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
        await page.waitForTimeout(250);
      }
    }
    return { matched: false, matchedRowIndex: null, matchedRowId: null };
  };

  // Pass 1: scan currently displayed Shortlisted list (up to maxRows)
  const pass1 = await scanCurrentList(maxRows);
  if (pass1.matched) {
    return {
      hasIframe: true,
      rowsChecked,
      matchedRowIndex: pass1.matchedRowIndex,
      matchedRowId: pass1.matchedRowId,
      usedFilter: null,
      switchedTab: false,
    };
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
            /Needs approval|Resume ready|Ready to send|Available to Apply/i.test(o.label)
          ) {
            ranked.push(o);
          }
        }
        return ranked;
      })
      .catch(() => []);

    for (const opt of readyOptions.slice(0, 3)) {
      await statusSelect.selectOption(opt.value).catch(() => {});
      await page.waitForTimeout(450);
      const pass2 = await scanCurrentList(rowsChecked + 8);
      if (pass2.matched) {
        return {
          hasIframe: true,
          rowsChecked,
          matchedRowIndex: pass2.matchedRowIndex,
          matchedRowId: pass2.matchedRowId,
          usedFilter: opt.value,
          switchedTab: false,
        };
      }
    }
    // Restore default filter if none matched so downstream state stays clean
    await statusSelect.selectOption("").catch(() => {});
    await page.waitForTimeout(250);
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
    await page.waitForTimeout(450);
    const pass3 = await scanCurrentList(rowsChecked + 8);
    if (pass3.matched) {
      return {
        hasIframe: true,
        rowsChecked,
        matchedRowIndex: pass3.matchedRowIndex,
        matchedRowId: pass3.matchedRowId,
        usedFilter: null,
        switchedTab: true,
      };
    }
  }

  return {
    hasIframe: false,
    rowsChecked: Math.max(rowsChecked, 1),
    matchedRowIndex: null,
    matchedRowId: null,
    usedFilter: null,
    switchedTab: false,
  };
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
      const main = document.querySelector("main");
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

async function resetPrimaryScrollTop(page) {
  await page
    .evaluate(() => {
      const main = document.querySelector("main");
      if (!main) return;
      for (const el of [main, ...main.querySelectorAll("*")]) {
        if (el.scrollTop > 0) {
          const style = getComputedStyle(el);
          if (/(auto|scroll)/.test(style.overflowY)) {
            el.scrollTop = 0;
          }
        }
      }
    })
    .catch(() => {});
}

/**
 * Resets transient filters, blurs stray focus rings, and closes unintended
 * overlays before capturing clean `evidence-*.png` screenshots.
 */
async function prepareForEvidenceScreenshot(
  page,
  {
    keepFocus = false,
    keepOverlay = false,
    resetApplicationsFilter = false,
    resetSearchInput = false,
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
        await page.waitForTimeout(200);
      }
    }
  }
  if (!keepOverlay) {
    await dismissDetailSheetIfCovering(page);
    await page
      .evaluate(() => {
        const tooltip = document.querySelector('[role="tooltip"]');
        if (tooltip) {
          document.body.dispatchEvent(
            new MouseEvent("mousemove", { clientX: 4, clientY: 4, bubbles: true }),
          );
        }
      })
      .catch(() => {});
  }
  if (!keepFocus) {
    await page
      .evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      })
      .catch(() => {});
    await page.waitForTimeout(100);
  }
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
export function computeHeaderDriftPx(snapshots = []) {
  const baseline = new Map();
  const maxByKey = new Map();
  let maxDriftPx = 0;

  for (const snap of snapshots) {
    if (!Array.isArray(snap?.buttons)) continue;
    for (const btn of snap.buttons) {
      if (!btn?.key || !Number.isFinite(btn.left) || !Number.isFinite(btn.right)) {
        continue;
      }
      if (!baseline.has(btn.key)) {
        baseline.set(btn.key, { left: btn.left, right: btn.right });
        maxByKey.set(btn.key, 0);
      } else {
        const ref = baseline.get(btn.key);
        const drift = Math.round(
          Math.max(Math.abs(btn.left - ref.left), Math.abs(btn.right - ref.right)) * 10,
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
    trackedButtons: baseline.size,
    perButton: Object.fromEntries(maxByKey.entries()),
  };
}

async function captureHeaderToolsSnapshot(page, routeLabel) {
  const buttons = await page
    .evaluate(() => {
      const container =
        document.querySelector(
          "header[data-job-finder-shell-header] [data-header-tools]",
        ) ?? document.querySelector("header:not(main header)");
      if (!container) return [];
      const seen = new Map();
      return [...container.querySelectorAll("button")]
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
          return {
            key,
            left: Math.round(rect.left * 10) / 10,
            right: Math.round(rect.right * 10) / 10,
            width: Math.round(rect.width * 10) / 10,
          };
        });
    })
    .catch(() => []);
  return { route: routeLabel, buttons };
}

const RAW_DEV_TEXT_PATTERNS = [
  { name: "net_err", re: /\bnet::ERR_[A-Z0-9_]+/g },
  { name: "playwright_page_goto", re: /\bpage\.goto:/g },
  { name: "playwright_call_log", re: /\bCall log:/g },
  { name: "js_stack_at_object", re: /\bat Object\./g },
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
    re: /(?:[:|·–—(\[]\s*)(?:undefined|null)(?=\s*(?:$|\n|[|·–—)\],]))/gm,
  },
  {
    name: "internal_resume_field_key",
    re: /\b(?:section|entry|identity):[a-z_]+(?::[a-z0-9_]+)+\b/gi,
  },
];

/**
 * Pure scanner catching raw machine/developer text leaks in visible UI strings
 * (`gate_c_no_raw_dev_text`).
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
  return hits;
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

// ============================================================================
// Gate A — Active-Load Responsiveness, Disk I/O, Memory, Focus & Stability
// ============================================================================
export async function runGateA_ActiveLoad({
  app,
  page,
  mode = "quick",
  minutes = 1,
  isSyntheticSeed = true,
  preset = null,
  rendererErrors = null,
  screenshotsDir,
}) {
  const results = [];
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
  const headerSnapshots = [];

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

      const memTick = await sampleApp(app).catch(() => null);
      if (memTick?.workingSetMB) {
        peakWorkingSetMB = Math.max(peakWorkingSetMB, memTick.workingSetMB);
      }

      const dest = navCycle[cycleIdx % navCycle.length];
      await navTo(page, dest).catch(() => {});
      cycleIdx += 1;
      headerSnapshots.push(await captureHeaderToolsSnapshot(page, dest));
      await page.mouse.wheel(0, cycleIdx % 2 === 0 ? 360 : -360).catch(() => {});
      await page.waitForTimeout(500);
    }
  } finally {
    await page.evaluate(() => window.__dogfoodStopRafMeter?.()).catch(() => {});
  }

  // Also sample Settings & Needs you header tool stability at the fixed 1280x720 viewport
  for (const extraRoute of ["Needs you", "Settings"]) {
    await navTo(page, extraRoute).catch(() => {});
    headerSnapshots.push(await captureHeaderToolsSnapshot(page, extraRoute));
  }

  // Passive background focus-theft check (C03): blur window, wait 2.5s under active Search/Fit
  // with ZERO harness input, and verify 0 spurious focus/show/fullscreen/visible-window events!
  await setDogfoodHealthPhase(app, "gate_a:focus_watch");
  let focusWatchMetric = {
    spuriousFocusEvents: [],
    unexpectedShowEvents: [],
    visibleExtraWindows: [],
    fullscreenChanges: [],
    observedMs: 0,
  };
  try {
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
  }

  // Test BOTH Applications AND Shortlisted <select> dropdown stability under active load (#2)
  await setDogfoodHealthPhase(app, "gate_a:dropdown_stability");
  const dropdownScreens = [];
  for (const targetScreen of ["Applications", "Shortlisted"]) {
    await navTo(page, targetScreen).catch(() => {});
    await page.waitForTimeout(300);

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
        (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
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
        await page.waitForTimeout(200);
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
  try {
    await navTo(page, "Home");
    await page.waitForTimeout(400);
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
        await page.waitForTimeout(500);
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
      await page.waitForTimeout(300);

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
        await page.waitForTimeout(200);
      }

      // Click `Continue reading` if visible to confirm zero deferral collision crash (#15)
      const continueBtn = page
        .getByRole("button", { name: /Continue reading/i })
        .first();
      if ((await continueBtn.count()) > 0 && (await continueBtn.isVisible())) {
        await continueBtn.click().catch(() => {});
        continueClicked = true;
        await page.waitForTimeout(350);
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

  const rendererMetrics = await page.evaluate(
    ({ sinceEvents, sinceLoafs, sinceRaf, sinceCls, sinceLayoutShifts }) => {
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
      sinceLoafs: loafsBefore,
      sinceRaf: rafBefore,
      sinceCls: clsBefore,
      sinceLayoutShifts: layoutShiftsBefore,
    },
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
  const settledMem = await sampleProcessTreeMetrics(app, pid);
  if (settledMem.workingSetMB) {
    peakWorkingSetMB = Math.max(peakWorkingSetMB, settledMem.workingSetMB);
  }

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
  let dropdownStatus = "PASS";
  if (isFreshStart && testedDropdowns.length === 0) {
    dropdownStatus = "UNEXERCISED";
  } else if (testedDropdowns.length === 0) {
    dropdownStatus = isSyntheticSeed ? "FAIL" : "UNEXERCISED";
  } else if (isSyntheticSeed && !isFreshStart && testedDropdowns.length < 2) {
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

  // 9) Active CLS <= 0.1 AND top-bar header buttons stay horizontally stable (<= 4px drift) (C15)
  const headerDrift = computeHeaderDriftPx(headerSnapshots);
  const clsOk = rendererMetrics.activeCls <= 0.1;
  const headerOk =
    headerDrift.trackedButtons > 0 && headerDrift.maxDriftPx <= 4;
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
        routesSampled: headerSnapshots.map((s) => s.route),
      },
      threshold:
        "active CLS <= 0.1 AND top-bar header buttons stay horizontally stable (<= 4px drift)",
      detail: `activeCLS=${rendererMetrics.activeCls} (total=${rendererMetrics.cls}), maxHeaderDrift=${headerDrift.maxDriftPx}px across ${headerDrift.trackedButtons} button(s) (${JSON.stringify(headerDrift.perButton)})`,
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
        await singularSkipBtn.click({ timeout: 5_000 });
        skipExercised = true;
        await page.waitForTimeout(550);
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
          await page.waitForTimeout(650);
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
    await ensureShortlistedPopulatedTab(page);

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
    // Scan up to 25 rows + try Needs approval / Ready filters + alternate tab so real-profile
    // clones reliably reach a rendered resume preview instead of falling into UNEXERCISED.
    const iframeSearch = await findShortlistedReadyIframeTarget(page, {
      maxRows: 25,
    });
    const hasIframe = iframeSearch.hasIframe;
    let clickToEditStatus = hasIframe ? "FAIL" : isSyntheticSeed ? "FAIL" : "UNEXERCISED";
    let clickToEditDetail = `No visible resume preview iframe on Shortlisted (checked ${iframeSearch.rowsChecked} row(s), filter=${iframeSearch.usedFilter ?? "none"}, switchedTab=${iframeSearch.switchedTab})`;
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
      const nextIdx = iframeSearch.matchedRowIndex === 1 ? 0 : 1;
      await listRows.nth(nextIdx).click({ timeout: 5_000 });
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

    // After clicking Resumes, Applying, and App & device, scroll cleanly back to the top
    // (`scrollTop = 0`, releasing the click-hold via a genuine wheel event) and verify the
    // scroll-spy highlight returns to `AI behavior`.
    const topTarget = await page
      .evaluate(() => {
        const scroller =
          document.querySelector(".screen-scroll-area") ??
          document.querySelector("main");
        if (!scroller) return { x: 640, y: 360 };
        const rect = scroller.getBoundingClientRect();
        return {
          x: Math.round(rect.left + rect.width * 0.5),
          y: Math.round(rect.top + Math.min(rect.height * 0.5, 240)),
        };
      })
      .catch(() => ({ x: 640, y: 360 }));
    await page.mouse.move(topTarget.x, topTarget.y).catch(() => {});
    await page.mouse.wheel(0, -120).catch(() => {});
    await page.waitForTimeout(100);
    const scrollTopAfterReset = await page
      .evaluate(() => {
        const scroller =
          document.querySelector(".screen-scroll-area") ??
          document.querySelector("main");
        if (!scroller) return null;
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event("scroll"));
        return Math.round(scroller.scrollTop);
      })
      .catch(() => null);
    await page.waitForTimeout(450);
    const currentAtTop = await page.evaluate(() => {
      const active = document.querySelector(
        'nav[aria-label="Settings sections"] a[aria-current="location"]',
      );
      return active?.textContent?.trim() ?? null;
    });
    tabOutcomes.push({
      label: "AI behavior (scrollTop=0)",
      expected: "AI behavior",
      ok: scrollTopAfterReset === 0 && currentAtTop === "AI behavior",
      current: currentAtTop,
      scrollTopAfter: scrollTopAfterReset,
    });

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
          'each clicked Settings section keeps aria-current="location" 1.5s after scroll settles, and scrolling cleanly back to scrollTop=0 restores "AI behavior"',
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

  // --- post-install #4 & #5: Sub-500ms transition flicker + pagination pointer stability ---
  try {
    await ensureAssistantClosed(page);
    await setWindowContentSize(app, page, 1280, 720);

    // Part A (#5): Shortlisted job-switch 500ms flicker probe (Job 1 -> Job 2 -> Job 1)
    const shortlistProbe = {
      tested: false,
      skippedReason: null,
      job1Id: null,
      job2Id: null,
      transitions: [],
      ok: true,
    };

    await navTo(page, "Shortlisted");
    await page.waitForTimeout(450);
    await ensureShortlistedPopulatedTab(page);

    const firstReady = await findShortlistedReadyIframeTarget(page, {
      maxRows: 25,
    });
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
        await page.waitForTimeout(450);
        const resBtn = page.locator("main").getByRole("button", { name: /^Resume$/i }).first();
        if ((await resBtn.count().catch(() => 0)) > 0 && (await resBtn.isVisible().catch(() => false))) {
          await resBtn.click({ timeout: 5_000 }).catch(() => {});
          await page.waitForTimeout(350);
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
          await page.waitForTimeout(450);
          const resBtn = page.locator("main").getByRole("button", { name: /^Resume$/i }).first();
          if ((await resBtn.count().catch(() => 0)) > 0 && (await resBtn.isVisible().catch(() => false))) {
            await resBtn.click({ timeout: 5_000 }).catch(() => {});
            await page.waitForTimeout(350);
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
            const topEl = initialDesk ?? initialContent;
            const initialTop = topEl ? topEl.getBoundingClientRect().top : null;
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
              skeletonFrames: 0,
              noVisibleIframeFrames: 0,
              iframeDetachedWithoutReplacement: false,
              topSamples: initialTop !== null ? [Math.round(initialTop * 10) / 10] : [],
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
                  delete state.topSamples;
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
          const ok =
            sample.hadInitialContent &&
            !sample.contentRemounted &&
            sample.contentVanishedFrames === 0 &&
            !sample.deskRemounted &&
            sample.skeletonFrames === 0 &&
            sample.noVisibleIframeFrames === 0 &&
            !sample.iframeDetachedWithoutReplacement &&
            sample.overshootPx <= 4 &&
            sample.intermediateStops === 0 &&
            sample.directionReversals === 0;
          return { label, ok, ...sample };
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

    // Part B (#4): Pagination pointer-stability check
    // Sub-probe B1: Profile > Job sites (`Next sites` / `Previous sites`)
    const sitesPagerProbe = {
      tested: false,
      skippedReason: null,
      steps: [],
      ok: true,
    };
    await navTo(page, "Profile");
    await page.waitForTimeout(350);
    if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
      await page.waitForTimeout(450);
      const nextSitesBtn = page
        .locator('main nav[aria-label="Site pages"] button:visible')
        .filter({ hasText: /^Next sites$/i })
        .first();
      const prevSitesBtn = page
        .locator('main nav[aria-label="Site pages"] button:visible')
        .filter({ hasText: /^Previous sites$/i })
        .first();
      if (
        (await nextSitesBtn.count().catch(() => 0)) > 0 &&
        (await nextSitesBtn.isEnabled().catch(() => false))
      ) {
        await nextSitesBtn.scrollIntoViewIfNeeded().catch(() => {});
        await page.waitForTimeout(150);
        const beforeNext = await nextSitesBtn.boundingBox().catch(() => null);
        await nextSitesBtn.click({ timeout: 5_000 });
        await page.waitForTimeout(450);
        const afterNext = await nextSitesBtn.boundingBox().catch(() => null);
        if (beforeNext && afterNext) {
          sitesPagerProbe.tested = true;
          const dx = Math.round(Math.abs(afterNext.x - beforeNext.x) * 10) / 10;
          const dy = Math.round(Math.abs(afterNext.y - beforeNext.y) * 10) / 10;
          const driftPx = Math.max(dx, dy);
          sitesPagerProbe.steps.push({
            action: "Next sites",
            dx,
            dy,
            driftPx,
            ok: driftPx <= 2,
          });
        }
        if (
          (await prevSitesBtn.count().catch(() => 0)) > 0 &&
          (await prevSitesBtn.isEnabled().catch(() => false))
        ) {
          const beforePrev = await prevSitesBtn.boundingBox().catch(() => null);
          await prevSitesBtn.click({ timeout: 5_000 });
          await page.waitForTimeout(450);
          const afterPrev = await prevSitesBtn.boundingBox().catch(() => null);
          if (beforePrev && afterPrev) {
            const dx = Math.round(Math.abs(afterPrev.x - beforePrev.x) * 10) / 10;
            const dy = Math.round(Math.abs(afterPrev.y - beforePrev.y) * 10) / 10;
            const driftPx = Math.max(dx, dy);
            sitesPagerProbe.steps.push({
              action: "Previous sites",
              dx,
              dy,
              driftPx,
              ok: driftPx <= 2,
            });
          }
        }
        sitesPagerProbe.ok =
          sitesPagerProbe.tested && sitesPagerProbe.steps.every((s) => s.ok);
      } else {
        sitesPagerProbe.skippedReason = "site_pages_nav_not_present_or_single_page";
        if (isSyntheticSeed) sitesPagerProbe.ok = false;
      }
    } else {
      sitesPagerProbe.skippedReason = "job_sites_tab_not_found";
      if (isSyntheticSeed) sitesPagerProbe.ok = false;
    }

    // Sub-probe B2: Assistant CheckedOpenings (`Next openings` clicked twice)
    const openingsPagerProbe = {
      tested: false,
      status: "skipped_no_card",
      steps: [],
      ok: true,
    };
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
          await page.waitForTimeout(450);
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
          await page.waitForTimeout(450);
        }

        if (
          (await nextOpeningsLoc.count().catch(() => 0)) > 0 &&
          (await nextOpeningsLoc.isEnabled().catch(() => false))
        ) {
          await nextOpeningsLoc.scrollIntoViewIfNeeded().catch(() => {});
          await page.waitForTimeout(200);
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
            await page.waitForTimeout(350);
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

    const anyExercised =
      shortlistProbe.tested || sitesPagerProbe.tested || openingsPagerProbe.tested;
    const allOk =
      shortlistProbe.ok && sitesPagerProbe.ok && openingsPagerProbe.ok;
    const transitionStatus = !anyExercised
      ? isSyntheticSeed
        ? "FAIL"
        : "UNEXERCISED"
      : allOk
        ? "PASS"
        : "FAIL";

    results.push(
      makeGateResult("gate_b_transition_stability", {
        status: transitionStatus,
        required: isSyntheticSeed || anyExercised,
        metric: {
          shortlistProbe,
          sitesPagerProbe,
          openingsPagerProbe,
        },
        threshold:
          "Shortlisted job switch: 0 [data-resume-content] remounts, 0 blank/skeleton frames, 0 missing-iframe frames, <= 12px bounce over 500ms; pagination: <= 2px button pointer drift and <= 8px card-top drift",
        detail: `shortlist(${shortlistProbe.tested ? shortlistProbe.transitions.map((t) => `${t.label}:ok=${t.ok},remount=${t.contentRemounted},skel=${t.skeletonFrames},noIframe=${t.noVisibleIframeFrames},bounce=${t.maxTopBouncePx}px`).join("; ") : shortlistProbe.skippedReason}); sitesPager(${sitesPagerProbe.tested ? sitesPagerProbe.steps.map((s) => `${s.action}:${s.driftPx}px`).join(", ") : sitesPagerProbe.skippedReason}); openingsPager(${openingsPagerProbe.status}${openingsPagerProbe.steps.length ? ":" + openingsPagerProbe.steps.map((s) => `#${s.click}(btn=${s.btnDriftPx}px,card=${s.cardTopDriftPx}px)`).join(",") : ""})`,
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
    await ensureShortlistedPopulatedTab(page);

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
      // scan up to 25 rows + ready filters + alternate tab so we measure an actual rendered resume preview.
      if (!isSyntheticSeed && !(await hasVisiblePaperTarget())) {
        await findShortlistedReadyIframeTarget(page, { maxRows: 25 });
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
    await page.waitForTimeout(450);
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

  // --- Gate C (new): No raw machine/dev text leaks across every visited screen ---
  try {
    await setDogfoodHealthPhase(app, "gate_c:raw_dev_text_and_overflow");
    await setWindowContentSize(app, page, 1280, 720);
    await ensureAssistantClosed(page);

    const screensToCrawl = [
      "Home",
      "Find jobs",
      "Shortlisted",
      "Needs you",
      "Applications",
      "Profile",
      "Settings",
    ];
    const devTextFindings = [];
    const overflowScreens = [];
    const wheelScrollChecks = [];
    const collectedBanners = [];
    const listViewportHeights = [];
    const occlusionFindings = [];
    const occlusionScreensChecked = [];
    const listRowFindings = [];
    const listPackingFindings = [];
    const listPaintFindings = [];
    const listScreensChecked = [];
    let listPngRegionsChecked = 0;
    const rowmateParityFindings = [];
    const choiceCardParityFindings = [];
    const dividerClearanceFindings = [];
    const geometryScreensChecked = [];
    const scrollVoidChecks = [];
    const populatedListScreens = new Set([
      "Find jobs",
      "Shortlisted",
      "Applications",
      "Needs you",
    ]);

    const runOcclusionAudit = async (label) => {
      occlusionScreensChecked.push(label);
      const findings = await page
        .evaluate(() => {
          const main = document.querySelector("main");
          if (!main) return [];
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
          return issues;
        })
        .catch(() => []);
      for (const issue of findings) {
        occlusionFindings.push({ screen: label, ...issue });
      }
    };

    const runListPaintAndPackingAudit = async (label) => {
      const domAudit = await page
        .evaluate(() => {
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
          const packingIssues = [];
          const paintTargets = [];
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
                paintTargets.push({
                  kind: "list_status_header",
                  pane: paneLabel,
                  textPreview: text.replace(/\s+/g, " ").slice(0, 60),
                  rect: {
                    x: clipped.x,
                    y: clipped.y,
                    width: clipped.width,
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

            const windowedRows = [];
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
                windowedRows.push({
                  rowId,
                  top: rect.top,
                  bottom: rect.bottom,
                  height: rect.height,
                  parent: row.parentElement,
                });
              }
            }

            // Check adjacent windowed rows pack tightly (0px-2px gap) within each list container
            const byParent = new Map();
            for (const wr of windowedRows) {
              const bucket = byParent.get(wr.parent) ?? [];
              bucket.push(wr);
              byParent.set(wr.parent, bucket);
            }
            for (const bucket of byParent.values()) {
              bucket.sort((a, b) => a.top - b.top);
              for (let i = 0; i + 1 < bucket.length; i += 1) {
                const prev = bucket[i];
                const next = bucket[i + 1];
                const gapPx = Math.round((next.top - prev.bottom) * 10) / 10;
                if (Math.abs(gapPx) > 2) {
                  packingIssues.push({
                    pane: paneLabel,
                    prevRowId: prev.rowId,
                    nextRowId: next.rowId,
                    gapPx,
                    prevHeight: Math.round(prev.height),
                  });
                }
              }
            }
          }

          return {
            hasListPane: true,
            viewportWidth: vw,
            viewportHeight: vh,
            rowIssues,
            packingIssues,
            paintTargets,
          };
        })
        .catch(() => ({ hasListPane: false }));

      if (!domAudit.hasListPane) return;
      listScreensChecked.push(label);
      for (const issue of domAudit.rowIssues ?? []) {
        listRowFindings.push({ screen: label, ...issue });
      }
      for (const issue of domAudit.packingIssues ?? []) {
        listPackingFindings.push({ screen: label, ...issue });
      }
      if ((domAudit.paintTargets?.length ?? 0) > 0) {
        const pngBuf = await captureWindowPngBuffer(app, page).catch(() => null);
        if (pngBuf) {
          for (const target of domAudit.paintTargets) {
            listPngRegionsChecked += 1;
            const paint = checkRegionPainted(pngBuf, target.rect, {
              viewportWidth: domAudit.viewportWidth,
              viewportHeight: domAudit.viewportHeight,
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

    const runGeometryAndDividerAudit = async (label) => {
      geometryScreensChecked.push(label);
      const audit = await page
        .evaluate(() => {
          const main = document.querySelector("main");
          if (!main) return { rowmates: [], choiceCards: [], dividers: [] };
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

          const rowmates = [];
          const choiceCards = [];
          const dividers = [];

          // 1) Rowmate Input/Select + Button height parity (<= 2px)
          const fields = [
            ...main.querySelectorAll(
              'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]), select',
            ),
          ].filter(isVisible);
          const buttons = [...main.querySelectorAll("button")].filter(isVisible);
          const seenPairs = new Set();

          for (const field of fields) {
            const fr = field.getBoundingClientRect();
            if (fr.width < 12 || fr.height < 16) continue;
            const fCenterY = (fr.top + fr.bottom) / 2;
            const fParent = field.parentElement;
            const fGrandParent = fParent?.parentElement ?? null;

            for (const btn of buttons) {
              const br = btn.getBoundingClientRect();
              if (br.width < 12 || br.height < 16) continue;
              // Must share a nearby horizontal flex/grid row container
              const sharesContainer =
                btn.parentElement === fParent ||
                (fGrandParent &&
                  fGrandParent.contains(btn) &&
                  /flex|grid/.test(getComputedStyle(fGrandParent).display));
              if (!sharesContainer) continue;
              // Skip icon-only buttons (no visible text) or tiny pill badges
              const btnText = (btn.innerText || "").trim();
              if (!btnText) continue;
              const btnStyle = getComputedStyle(btn);
              if (br.height <= 24 && parseFloat(btnStyle.borderRadius || "0") >= 99) {
                continue;
              }
              const bCenterY = (br.top + br.bottom) / 2;
              if (Math.abs(fCenterY - bCenterY) > 4) continue;
              const gapRight = br.left - fr.right;
              const gapLeft = fr.left - br.right;
              const horizGap =
                gapRight >= -2 ? gapRight : gapLeft >= -2 ? gapLeft : Infinity;
              if (horizGap > 40) continue;

              const pairKey = `${Math.round(fr.left)}:${Math.round(fr.top)}|${Math.round(br.left)}:${Math.round(br.top)}`;
              if (seenPairs.has(pairKey)) continue;
              seenPairs.add(pairKey);

              const deltaH = Math.round(Math.abs(fr.height - br.height) * 10) / 10;
              if (deltaH > 2) {
                rowmates.push({
                  field: `${field.tagName.toLowerCase()}(${(field.getAttribute("aria-label") || field.getAttribute("placeholder") || field.id || "").slice(0, 40)})`,
                  button: btnText.replace(/\s+/g, " ").slice(0, 40),
                  fieldHeight: Math.round(fr.height * 10) / 10,
                  buttonHeight: Math.round(br.height * 10) / 10,
                  deltaH,
                });
              }
            }
          }

          // 2) Adjacent side-by-side ChoiceCards ([role="radiogroup"]) height & bottom-edge parity (<= 2px)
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

          // 3) Divider clearance (#8): controls above a top-bordered sibling keep >= 4px clearance
          const stackContainers = new Set();
          for (const el of main.querySelectorAll('[data-resume-pane="edit"]')) {
            if (isVisible(el)) stackContainers.add(el);
          }
          for (const el of main.querySelectorAll("div, section")) {
            if (!isVisible(el)) continue;
            const cls = typeof el.className === "string" ? el.className : "";
            if (cls.includes("[&>*+*]:border-t") || cls.includes("divide-y")) {
              stackContainers.add(el);
            }
          }
          for (const container of stackContainers) {
            const children = [...container.children].filter(isVisible);
            for (let i = 0; i + 1 < children.length; i += 1) {
              const prev = children[i];
              const next = children[i + 1];
              const nextBorderTop = parseFloat(getComputedStyle(next).borderTopWidth || "0");
              if (nextBorderTop < 0.5) continue;
              const nextTop = next.getBoundingClientRect().top;
              const prevControls = [
                ...prev.querySelectorAll(
                  'select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
                ),
              ].filter(isVisible);
              for (const ctrl of prevControls) {
                const cr = ctrl.getBoundingClientRect();
                if (cr.height < 12) continue;
                const clearancePx = Math.round((nextTop - cr.bottom) * 10) / 10;
                if (clearancePx < 4) {
                  dividers.push({
                    container:
                      container.getAttribute("data-resume-pane") ||
                      container.getAttribute("aria-label") ||
                      "divider-stack",
                    control: `${ctrl.tagName.toLowerCase()}(${(ctrl.getAttribute("aria-label") || ctrl.closest("label")?.textContent?.trim() || ctrl.id || "").replace(/\s+/g, " ").slice(0, 40)})`,
                    clearancePx,
                  });
                }
              }
            }
          }

          return { rowmates, choiceCards, dividers };
        })
        .catch(() => ({ rowmates: [], choiceCards: [], dividers: [] }));

      for (const item of audit.rowmates ?? []) {
        rowmateParityFindings.push({ screen: label, ...item });
      }
      for (const item of audit.choiceCards ?? []) {
        choiceCardParityFindings.push({ screen: label, ...item });
      }
      for (const item of audit.dividers ?? []) {
        dividerClearanceFindings.push({ screen: label, ...item });
      }
    };

    const runScrollVoidAudit = async (label) => {
      await resetPrimaryScrollTop(page);
      await page.waitForTimeout(200);
      const voidMetrics = await page
        .evaluate(() => {
          const main = document.querySelector("main");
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
          const voidPx = Math.max(0, scrollHeight - maxBottom);
          const limitPx = Math.max(240, Math.round(clientHeight * 0.45));
          return {
            found: true,
            scrollHeight,
            clientHeight,
            maxVisibleDescendantBottom: maxBottom,
            voidPx,
            limitPx,
            ok: voidPx <= limitPx,
          };
        })
        .catch(() => ({ found: false }));
      scrollVoidChecks.push({ screen: label, ...voidMetrics });
    };

    for (const screenName of screensToCrawl) {
      await navTo(page, screenName).catch(() => {});
      await page.waitForTimeout(400);
      if (screenName === "Applications") {
        await ensureApplicationsAllFilter(page);
      } else if (screenName === "Shortlisted") {
        await ensureShortlistedPopulatedTab(page);
      }

      const inspectScreen = async (label) => {
        const snapshot = await page
          .evaluate(() => {
            const docEl = document.documentElement;
            const main = document.querySelector("main");
            const visibleText = main?.innerText ?? document.body?.innerText ?? "";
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
            ].filter((el) => el.checkVisibility?.() ?? el.offsetParent !== null);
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
                (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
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
            };
          })
          .catch(() => null);

        if (!snapshot) return;
        const hits = scanForRawDevText(snapshot.visibleText);
        if (hits.length > 0) {
          devTextFindings.push({ screen: label, hits });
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

      // Also scan Shortlisted -> Edit and Changes tabs for raw dev text, occlusion, and divider clearance (#8)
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
          await page.waitForTimeout(350);
          await inspectScreen("Shortlisted:Edit");
          await runOcclusionAudit("Shortlisted:Edit");
          await runGeometryAndDividerAudit("Shortlisted:Edit");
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
          await page.waitForTimeout(350);
          await inspectScreen("Shortlisted:Changes");
          await runOcclusionAudit("Shortlisted:Changes");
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
          await page.waitForTimeout(300);
        }
      }

      // Expand details / ALL Profile sub-tabs (`Background`, `Preferences`, `Job sites`, `Answers`)
      if (screenName === "Profile") {
        const profileSubTabs = [
          { label: "Background", pattern: /^Background$/i },
          { label: "Preferences", pattern: /^Preferences$/i },
          { label: "Job sites", pattern: /^(?:Job sites|Sources)$/i },
          { label: "Answers", pattern: /^Answers$/i },
        ];
        for (const sub of profileSubTabs) {
          if (await clickProfileTab(page, sub.pattern)) {
            await page.waitForTimeout(350);
            const subLabel = `Profile:${sub.label}`;
            await inspectScreen(subLabel);
            await runOcclusionAudit(subLabel);
            if (sub.label === "Job sites") {
              await runListPaintAndPackingAudit(subLabel);
            }
            if (sub.label === "Answers") {
              await runGeometryAndDividerAudit(subLabel);
            }
          }
        }
      }

      // Settings: check AI provider (#settings-ai-provider) AND scroll Settings > Applying into view!
      if (screenName === "Settings") {
        await runGeometryAndDividerAudit("Settings:AI");
        const scrolledApplying = await page
          .evaluate(() => {
            const target =
              document.querySelector('[data-testid="settings-ai-applying"]') ??
              document.querySelector("#settings-application-authority");
            if (!target) return false;
            target.scrollIntoView({ block: "start", behavior: "instant" });
            return true;
          })
          .catch(() => false);
        if (scrolledApplying) {
          await page.waitForTimeout(350);
          await inspectScreen("Settings:Applying");
          await runOcclusionAudit("Settings:Applying");
          await runGeometryAndDividerAudit("Settings:Applying");
        }
      }

      // Real wheel-scroll verification on populated list panes (`gate_c_overflow_and_wheel_scroll`)
      if (populatedListScreens.has(screenName)) {
        await resetPrimaryScrollTop(page);
        await page.waitForTimeout(100);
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

    // Path-dependent post-Settings revisits (#6 scroll void + occlusion on Home/Profile/Needs you)
    for (const postScreen of ["Home", "Profile", "Needs you"]) {
      await navTo(page, postScreen).catch(() => {});
      await page.waitForTimeout(350);
      await runScrollVoidAudit(`${postScreen}:after-Settings`);
      if (postScreen === "Home") {
        await runOcclusionAudit("Home:after-Settings");
      }
    }

    // 1) gate_c_no_raw_dev_text
    results.push(
      makeGateResult("gate_c_no_raw_dev_text", {
        status: devTextFindings.length === 0 ? "PASS" : "FAIL",
        required: true,
        metric: {
          screensChecked: overflowScreens.map((s) => s.screen),
          findingCount: devTextFindings.length,
          findings: devTextFindings.slice(0, 10),
        },
        threshold:
          "0 raw machine/dev error tokens (net::ERR_, page.goto:, Call log:, at Object., TypeError:, ReferenceError:, [object Object], NaN, standalone null/undefined, or internal resume field keys like section:summary:text / entry:experience:exp_1:bullet:b_1)",
        detail:
          devTextFindings.length === 0
            ? `0 raw dev-text leaks across ${overflowScreens.length} screens/tabs`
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
      overflowing.length === 0 && deadWheelPanes.length === 0;
    results.push(
      makeGateResult("gate_c_overflow_and_wheel_scroll", {
        status: overflowScrollOk ? "PASS" : "FAIL",
        required: true,
        metric: {
          overflowScreens,
          overflowingCount: overflowing.length,
          wheelScrollChecks,
          deadWheelPaneCount: deadWheelPanes.length,
        },
        threshold:
          "documentElement.scrollWidth <= clientWidth + 2 on all screens at 1280x720 AND real wheel scroll moves scrollTop on populated list panes",
        detail: `overflowing=${overflowing.length}/${overflowScreens.length}${overflowing.length ? ` (${overflowing.map((s) => `${s.screen}:+${s.overflowX}px`).join(", ")})` : ""}; wheelScrolled=${scrollableChecked.length - deadWheelPanes.length}/${scrollableChecked.length} scrollable panes${deadWheelPanes.length ? ` (dead: ${deadWheelPanes.map((d) => d.screen).join(", ")})` : ""}`,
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
    for (const screenName of dismissCandidateScreens) {
      await navTo(page, screenName).catch(() => {});
      await page.waitForTimeout(350);
      const dismissBtn = page
        .locator('main button[aria-label^="Dismiss"]:visible')
        .first();
      if ((await dismissBtn.count().catch(() => 0)) > 0) {
        const ariaLabel = await dismissBtn.getAttribute("aria-label").catch(() => "Dismiss");
        await dismissBtn.click({ timeout: 5_000 }).catch(() => {});
        await page.waitForTimeout(300);
        const goneImmediately =
          (await page
            .locator(`main button[aria-label="${ariaLabel.replaceAll('"', '\\"')}"]:visible`)
            .count()
            .catch(() => 0)) === 0;
        // Navigate away and back to confirm dismissal persists across route switches!
        await navTo(page, "Settings").catch(() => {});
        await page.waitForTimeout(300);
        await navTo(page, screenName).catch(() => {});
        await page.waitForTimeout(400);
        const stillGoneAfterNav =
          (await page
            .locator(`main button[aria-label="${ariaLabel.replaceAll('"', '\\"')}"]:visible`)
            .count()
            .catch(() => 0)) === 0;
        dismissCheck = {
          tested: true,
          screen: screenName,
          ariaLabel,
          goneImmediately,
          stayedDismissed: goneImmediately && stillGoneAfterNav,
        };
        // If we dismissed Shortlisted's list blocker notice, re-open it AFTER verifying persistence
        // so downstream full visual evidence screenshots still capture worst-case banners cleanly!
        if (screenName === "Shortlisted" && /employer Needs you/i.test(ariaLabel)) {
          const showBlockedBtn = page
            .locator("main button:visible")
            .filter({ hasText: /^Show blocked employer/i })
            .first();
          if ((await showBlockedBtn.count().catch(() => 0)) > 0) {
            await showBlockedBtn.click().catch(() => {});
            await page.waitForTimeout(200);
          }
        }
        break;
      }
    }

    const bannersOk =
      bannerButtonIssues.length === 0 &&
      crampedLists.length === 0 &&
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
        },
        threshold:
          "dismissible banners stay dismissed across nav away/back, sensible banner button destinations (AI-unavailable never points to Review changes), list screens >= 45% vh at 1280x720",
        detail: `bannersChecked=${collectedBanners.length} (buttonIssues=${bannerButtonIssues.length}), dismissPersisted=${dismissCheck.tested ? `${dismissCheck.stayedDismissed} (${dismissCheck.screen}:${dismissCheck.ariaLabel})` : "no_visible_dismissible"}, listHeights=[${listViewportHeights.map((l) => `${l.screen}:${Math.round(l.ratio * 100)}%`).join(", ")}]`,
      }),
    );

    // 4) gate_c_control_occlusion (post-install #1 & #3 pagination bottom clipping)
    results.push(
      makeGateResult("gate_c_control_occlusion", {
        status: occlusionFindings.length === 0 ? "PASS" : "FAIL",
        required: true,
        metric: {
          screensChecked: occlusionScreensChecked,
          violationCount: occlusionFindings.length,
          violations: occlusionFindings.slice(0, 15),
        },
        threshold:
          "0 interactive controls in <main> occluded > 1px by fixed/sticky chrome masks (incl. [data-job-finder-shell-header-mask]) and 0 pagination buttons clipped at bottom edge",
        detail:
          occlusionFindings.length === 0
            ? `0 occlusion/clipping issues across ${occlusionScreensChecked.length} screens/sub-tabs`
            : `${occlusionFindings.length} occlusion/clipping issue(s): ${occlusionFindings
                .slice(0, 5)
                .map((v) =>
                  v.kind === "chrome_mask_occlusion"
                    ? `${v.screen}:${v.control} occluded ${v.occludedPx}px by ${v.mask}`
                    : `${v.screen}:${v.control} clipped bottom (${v.btnBottom}px > ${v.clipBottom}px)`,
                )
                .join(" | ")}`,
      }),
    );

    // 5) gate_c_list_paint_and_packing (post-install #3 collapsed rows / blank header & #10 windowed gaps)
    const totalListIssues =
      listRowFindings.length + listPackingFindings.length + listPaintFindings.length;
    results.push(
      makeGateResult("gate_c_list_paint_and_packing", {
        status: totalListIssues === 0 ? "PASS" : "FAIL",
        required: true,
        metric: {
          screensChecked: listScreensChecked,
          pngRegionsChecked: listPngRegionsChecked,
          rowIssues: listRowFindings.slice(0, 15),
          packingIssues: listPackingFindings.slice(0, 15),
          paintIssues: listPaintFindings.slice(0, 15),
        },
        threshold:
          "every ListPane row offsetHeight >= 48px with non-empty inner body & text rects, windowed rows pack within <= 2px gap, and every visible non-empty [data-list-status]/[data-list-row-id] paints >= 0.3% non-flat PNG pixels",
        detail:
          totalListIssues === 0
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
    results.push(
      makeGateResult("gate_c_scroll_void", {
        status: failedScrollVoids.length === 0 ? "PASS" : "FAIL",
        required: true,
        metric: {
          checks: scrollVoidChecks,
          failedCount: failedScrollVoids.length,
        },
        threshold:
          "after visiting Settings, main.scrollHeight - maxVisibleDescendantBottom <= max(240, clientHeight * 0.45) on Home, Profile, and Needs you",
        detail: scrollVoidChecks
          .map((c) =>
            c.found
              ? `${c.screen}:void=${c.voidPx}px/${c.limitPx}px(scrollH=${c.scrollHeight},maxBottom=${c.maxVisibleDescendantBottom})`
              : `${c.screen}:no_main`,
          )
          .join("; "),
      }),
    );

    // 7) gate_c_control_geometry_and_dividers (post-install #7 & #8)
    const totalGeomIssues =
      rowmateParityFindings.length +
      choiceCardParityFindings.length +
      dividerClearanceFindings.length;
    results.push(
      makeGateResult("gate_c_control_geometry_and_dividers", {
        status: totalGeomIssues === 0 ? "PASS" : "FAIL",
        required: true,
        metric: {
          screensChecked: geometryScreensChecked,
          rowmateParityFindings: rowmateParityFindings.slice(0, 15),
          choiceCardParityFindings: choiceCardParityFindings.slice(0, 15),
          dividerClearanceFindings: dividerClearanceFindings.slice(0, 15),
        },
        threshold:
          "rowmate Input/Select + Button height delta <= 2px, side-by-side ChoiceCards height & bottom spread <= 2px, and divider clearance >= 4px above bordered siblings",
        detail:
          totalGeomIssues === 0
            ? `0 geometry/divider issues across [${geometryScreensChecked.join(", ")}]`
            : `rowmates=${rowmateParityFindings.length}, choiceCards=${choiceCardParityFindings.length}, dividers=${dividerClearanceFindings.length} (${[
                ...rowmateParityFindings.slice(0, 2).map((f) => `${f.screen}:${f.field}(${f.fieldHeight}px) vs ${f.button}(${f.buttonHeight}px)`),
                ...choiceCardParityFindings.slice(0, 2).map((f) => `${f.screen}:${f.groupA}/${f.groupB}(dH=${f.heightSpread}px,dB=${f.bottomSpread}px)`),
                ...dividerClearanceFindings.slice(0, 2).map((f) => `${f.screen}:${f.control}(clearance=${f.clearancePx}px)`),
              ].join(" | ")})`,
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
    await page.waitForTimeout(250);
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
  await page.waitForTimeout(300);
}

/**
 * Switches between `job-finder` and `live-assistant` using the real top-bar
 * module switcher (`[data-module-switch-trigger]`).
 */
async function switchModuleViaTopBar(page, targetModule) {
  const trigger = page.locator("[data-module-switch-trigger]:visible").first();
  await trigger.waitFor({ state: "visible", timeout: 10_000 });
  await trigger.click({ timeout: 5_000 });
  await page.waitForTimeout(200);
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
  await page.waitForTimeout(450);
}

async function clickProfileTab(page, pattern) {
  const tab = page
    .locator("main")
    .getByRole("tab", { name: pattern })
    .or(page.locator("main").getByRole("button", { name: pattern }))
    .first();
  if ((await tab.count().catch(() => 0)) > 0 && (await tab.isVisible().catch(() => false))) {
    await tab.click({ timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(350);
    return true;
  }
  return false;
}

// ============================================================================
// AI Visual Evidence Bundle Collector (`--full` multi-state screenshots, v2)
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
  const recordShot = async ({
    id,
    module = "job-finder",
    screen,
    state,
    theme = "light",
    viewport,
    fileName,
    keepFocus = false,
    keepOverlay = false,
    resetApplicationsFilter = false,
    resetSearchInput = false,
    extra = null,
  }) => {
    await prepareForEvidenceScreenshot(page, {
      keepFocus,
      keepOverlay,
      resetApplicationsFilter,
      resetSearchInput,
    });
    // Re-assert theme attribute right before capture in case a kept route reset it
    await page
      .evaluate((t) => {
        document.documentElement.dataset.theme = t;
        document.documentElement.style.colorScheme = t;
      }, theme)
      .catch(() => {});
    const absPath = path.join(screenshotsDir, fileName);
    const pngBuf = await captureWindowPngBuffer(app, page).catch(() => null);
    if (pngBuf) {
      mkdirSync(path.dirname(absPath), { recursive: true });
      writeFileSync(absPath, pngBuf);
    } else {
      await captureWindowPng(app, page, absPath).catch(() => {});
    }
    if (existsSync(absPath)) {
      let paintAudit = null;
      if (pngBuf && module === "job-finder") {
        const paintTargets = await page
          .evaluate(() => {
            const main = document.querySelector("main");
            if (!main) return null;
            const panes = [...main.querySelectorAll("section")].filter(
              (el) =>
                el.classList.contains("group/list") &&
                !el.closest('[data-kept-route="hidden"], [inert]') &&
                (el.checkVisibility?.() ?? el.offsetParent !== null),
            );
            if (panes.length === 0) return null;
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 720;
            const targets = [];
            for (const pane of panes) {
              for (const bar of pane.querySelectorAll("[data-list-status]")) {
                if (!(bar.checkVisibility?.() ?? bar.offsetParent !== null)) continue;
                const txt = (bar.textContent || "").trim();
                if (!txt) continue;
                const r = bar.getBoundingClientRect();
                const w = Math.round(Math.min(vw, r.right) - Math.max(0, r.left));
                const h = Math.round(Math.min(vh, r.bottom) - Math.max(0, r.top));
                if (w >= 20 && h >= 12) {
                  targets.push({
                    kind: "list_status_header",
                    textPreview: txt.replace(/\s+/g, " ").slice(0, 60),
                    rect: { x: Math.round(Math.max(0, r.left)), y: Math.round(Math.max(0, r.top)), width: w, height: h },
                  });
                }
              }
              const allDomRows = [...pane.querySelectorAll("[data-list-row-id]:not([data-exiting])")];
              const scrollRegion = pane.querySelector("[data-list-scroll-region]");
              if (allDomRows.length > 0 && scrollRegion) {
                const sr = scrollRegion.getBoundingClientRect();
                if (sr.height < 48) {
                  targets.push({
                    kind: "collapsed_scroll_region",
                    textPreview: `${allDomRows.length} DOM rows in ${Math.round(sr.height)}px scroll region`,
                    rect: { x: Math.round(Math.max(0, sr.left)), y: Math.round(Math.max(0, sr.top)), width: Math.max(0, Math.round(sr.width)), height: Math.max(0, Math.round(sr.height)) },
                  });
                }
              }
              let rowsAdded = 0;
              for (const row of allDomRows) {
                if (rowsAdded >= 2) break;
                if (!(row.checkVisibility?.() ?? row.offsetParent !== null)) continue;
                const txt = (row.textContent || "").trim();
                if (!txt) continue;
                const r = row.getBoundingClientRect();
                const w = Math.round(Math.min(vw, r.right) - Math.max(0, r.left));
                const h = Math.round(Math.min(vh, r.bottom) - Math.max(0, r.top));
                if (w >= 40 && h >= 24) {
                  rowsAdded += 1;
                  targets.push({
                    kind: "list_row",
                    rowId: row.getAttribute("data-list-row-id"),
                    textPreview: txt.replace(/\s+/g, " ").slice(0, 60),
                    rect: { x: Math.round(Math.max(0, r.left)), y: Math.round(Math.max(0, r.top)), width: w, height: h },
                  });
                }
              }
            }
            return { vw, vh, targets };
          })
          .catch(() => null);
        if (paintTargets && paintTargets.targets.length > 0) {
          const blankRegions = [];
          for (const t of paintTargets.targets) {
            const p = checkRegionPainted(pngBuf, t.rect, {
              viewportWidth: paintTargets.vw,
              viewportHeight: paintTargets.vh,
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
      }
      records.push({
        id,
        module,
        screen,
        state,
        theme,
        viewport,
        relativePath: path.relative(outDir, absPath).replaceAll("\\", "/"),
        absolutePath: absPath,
        bytes: statSync(absPath).size,
        ...(paintAudit ? { paintAudit } : {}),
        ...(extra ? extra : {}),
      });
    }
    return absPath;
  };

  const viewports = [
    [1280, 720],
    [1440, 900],
  ];

  await ensureAssistantClosed(page);
  await setEvidenceTheme(app, page, "light");

  try {
    // 1) Home (1280x720 + 1440x900, light)
    await navTo(page, "Home").catch(() => {});
    await page.waitForTimeout(350);
    for (const [w, h] of viewports) {
      await setWindowContentSize(app, page, w, h);
      await recordShot({
        id: `home-${w}x${h}`,
        screen: "Home",
        state: "default",
        theme: "light",
        viewport: `${w}x${h}`,
        fileName: `evidence-home-${w}x${h}.png`,
      });
    }

    // 2) Find jobs — active search + verified real scrolled state at 1280x720, plus 1440x900
    await setWindowContentSize(app, page, 1280, 720);
    await navTo(page, "Find jobs").catch(() => {});
    await resetPrimaryScrollTop(page);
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
    const activeFindPath = await recordShot({
      id: "find-jobs-active-1280x720",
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

    // Position mouse over the real scrollable Find jobs pane and smoothly scroll down!
    await moveMouseToScrollableMain(page);
    for (let i = 0; i < 12; i += 1) {
      await page.mouse.wheel(0, 80).catch(() => {});
      await page.waitForTimeout(20);
    }
    await page.waitForTimeout(250);
    let scrollAfter = await readPrimaryScrollTop(page);
    if (scrollAfter.scrollTop === 0) {
      // Retry directly over first visible job row if the outer container did not capture wheel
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
    await prepareForEvidenceScreenshot(page);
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
        module: "job-finder",
        screen: "Find jobs",
        state: "scrolled",
        theme: "light",
        viewport: "1280x720",
        relativePath: path.relative(outDir, scrolledFindPath).replaceAll("\\", "/"),
        absolutePath: scrolledFindPath,
        bytes: statSync(scrolledFindPath).size,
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
      screen: "Find jobs",
      state: "active-search",
      theme: "light",
      viewport: "1440x900",
      fileName: "evidence-find-jobs-1440x900.png",
    });

    // 3) Shortlisted — worst-case banners (Resume), Changes view, and Edit view at 1280x720 & 1440x900
    await navTo(page, "Shortlisted").catch(() => {});
    await page.waitForTimeout(450);
    await ensureShortlistedPopulatedTab(page);
    if (isSyntheticSeed) {
      const auroraRow = page
        .locator("main [data-list-row-id]:visible")
        .filter({ hasText: /Aurora Systems/i })
        .first();
      if ((await auroraRow.count()) > 0) {
        await auroraRow.click().catch(() => {});
        await page.waitForTimeout(400);
      }
    } else {
      // On real-profile clones, scan up to 25 rows + ready filters so Changes & Resume capture real drafts
      await findShortlistedReadyIframeTarget(page, { maxRows: 25 }).catch(() => {});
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
        theme: "light",
        viewport: `${w}x${h}`,
        fileName: `evidence-shortlisted-banners-${w}x${h}.png`,
        keepOverlay: true,
      });
      if (await clickShortlistMode(/^Changes\b/i)) {
        await recordShot({
          id: `shortlisted-changes-${w}x${h}`,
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
          screen: "Shortlisted",
          state: "edit-view",
          theme: "light",
          viewport: `${w}x${h}`,
          fileName: `evidence-shortlisted-edit-${w}x${h}.png`,
          keepOverlay: true,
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
        theme: "light",
        viewport: `${w}x${h}`,
        fileName: `evidence-needs-you-${w}x${h}.png`,
      });
    }

    // 5) Applications — ALWAYS click `All` filter pill first so list is populated!
    await navTo(page, "Applications").catch(() => {});
    await page.waitForTimeout(450);
    await ensureApplicationsAllFilter(page);
    await setWindowContentSize(app, page, 1280, 720);
    await recordShot({
      id: "applications-1280x720",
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
        theme: "light",
        viewport: "1280x720",
        fileName: "evidence-applications-dropdown-1280x720.png",
        keepFocus: true,
        keepOverlay: true,
      });
    }
    await setWindowContentSize(app, page, 1440, 900);
    await recordShot({
      id: "applications-1440x900",
      screen: "Applications",
      state: "inline-stages",
      theme: "light",
      viewport: "1440x900",
      fileName: "evidence-applications-1440x900.png",
      resetApplicationsFilter: true,
    });

    // 6) Profile — Basics, Background, Preferences & Sources (Job sites)
    await navTo(page, "Profile").catch(() => {});
    await page.waitForTimeout(400);
    await clickProfileTab(page, /^Basics$/i);
    for (const [w, h] of viewports) {
      await setWindowContentSize(app, page, w, h);
      await recordShot({
        id: `profile-basics-${w}x${h}`,
        screen: "Profile",
        state: "basics",
        theme: "light",
        viewport: `${w}x${h}`,
        fileName: `evidence-profile-basics-${w}x${h}.png`,
      });
    }
    if (await clickProfileTab(page, /^Background$/i)) {
      for (const [w, h] of viewports) {
        await setWindowContentSize(app, page, w, h);
        await recordShot({
          id: `profile-background-${w}x${h}`,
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
        screen: "Profile",
        state: "preferences",
        theme: "light",
        viewport: "1280x720",
        fileName: "evidence-profile-preferences-1280x720.png",
      });
    }
    if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
      for (const [w, h] of viewports) {
        await setWindowContentSize(app, page, w, h);
        await page.waitForTimeout(300);
        await recordShot({
          id: `profile-sources-${w}x${h}`,
          screen: "Profile",
          state: "sources",
          theme: "light",
          viewport: `${w}x${h}`,
          fileName: `evidence-profile-sources-${w}x${h}.png`,
        });
      }
    }

    // 7) Settings — tabs settled at 1280x720 & 1440x900 + Settings > Applying scrolled into view
    await navTo(page, "Settings").catch(() => {});
    await page.waitForTimeout(450);
    for (const [w, h] of viewports) {
      await setWindowContentSize(app, page, w, h);
      await recordShot({
        id: `settings-${w}x${h}`,
        screen: "Settings",
        state: "tabs-settled",
        theme: "light",
        viewport: `${w}x${h}`,
        fileName: `evidence-settings-${w}x${h}.png`,
      });
    }
    await setWindowContentSize(app, page, 1280, 720);
    const scrolledApplyingEvidence = await page
      .evaluate(() => {
        const target =
          document.querySelector('[data-testid="settings-ai-applying"]') ??
          document.querySelector("#settings-application-authority");
        if (!target) return false;
        target.scrollIntoView({ block: "start", behavior: "instant" });
        return true;
      })
      .catch(() => false);
    if (scrolledApplyingEvidence) {
      await page.waitForTimeout(350);
      await recordShot({
        id: "settings-applying-1280x720",
        screen: "Settings",
        state: "applying-writing-controls",
        theme: "light",
        viewport: "1280x720",
        fileName: "evidence-settings-applying-1280x720.png",
      });
      await resetPrimaryScrollTop(page);
    }

    // 8) Assistant panel open + Chat history dropdown open (`#710`)
    await navTo(page, "Home").catch(() => {});
    await page.waitForTimeout(300);
    if (isSyntheticSeed) {
      // Ensure multiple threads exist so the Chat history dropdown renders a real populated menu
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
        await page.waitForTimeout(450);
      }
      for (const [w, h] of viewports) {
        await setWindowContentSize(app, page, w, h);
        await recordShot({
          id: `assistant-open-${w}x${h}`,
          screen: "Assistant",
          state: "panel-open",
          theme: "light",
          viewport: `${w}x${h}`,
          fileName: `evidence-assistant-open-${w}x${h}.png`,
          keepOverlay: true,
        });
      }
      await setWindowContentSize(app, page, 1280, 720);
      const historyBtn = page
        .locator('aside[data-assistant-sidebar] button[aria-label="Chat history"]:visible')
        .or(page.getByRole("button", { name: /^Chat history$/i }))
        .first();
      if ((await historyBtn.count().catch(() => 0)) > 0 && (await historyBtn.isVisible().catch(() => false))) {
        await historyBtn.click({ timeout: 5_000 }).catch(() => {});
        await page.waitForTimeout(350);
        await recordShot({
          id: "assistant-history-dropdown-1280x720",
          screen: "Assistant",
          state: "history-dropdown",
          theme: "light",
          viewport: "1280x720",
          fileName: "evidence-assistant-history-1280x720.png",
          keepFocus: true,
          keepOverlay: true,
        });
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(200);
      }
      await ensureAssistantClosed(page);
    }

    // 9) Live Assistant shell at 1280x720 (switch via top-bar module switcher, then switch back)
    try {
      await setWindowContentSize(app, page, 1280, 720);
      await switchModuleViaTopBar(page, "live-assistant");
      await page.waitForTimeout(500);
      await recordShot({
        id: "live-assistant-shell-1280x720",
        module: "live-assistant",
        screen: "Live Assistant",
        state: "default",
        theme: "light",
        viewport: "1280x720",
        fileName: "evidence-live-assistant-1280x720.png",
        keepOverlay: true,
      });
      await switchModuleViaTopBar(page, "job-finder");
    } catch {
      /* Ensure we are back in Job Finder even if switch failed */
      await switchModuleViaTopBar(page, "job-finder").catch(() => {});
    }

    // 10) Narrow 1050x760 pass (Shortlisted + Applications, light)
    await setWindowContentSize(app, page, 1050, 760);
    await navTo(page, "Shortlisted").catch(() => {});
    await page.waitForTimeout(400);
    await ensureShortlistedPopulatedTab(page);
    await clickShortlistMode(/^Resume$/i);
    await recordShot({
      id: "shortlisted-narrow-1050x760",
      screen: "Shortlisted",
      state: "narrow-layout",
      theme: "light",
      viewport: "1050x760",
      fileName: "evidence-shortlisted-1050x760.png",
      keepOverlay: true,
    });
    await navTo(page, "Applications").catch(() => {});
    await page.waitForTimeout(400);
    await ensureApplicationsAllFilter(page);
    await recordShot({
      id: "applications-narrow-1050x760",
      screen: "Applications",
      state: "narrow-layout",
      theme: "light",
      viewport: "1050x760",
      fileName: "evidence-applications-1050x760.png",
      resetApplicationsFilter: true,
    });

    // 11) Dark Mode pass at 1280x720 (Home, Shortlisted, Needs you, Applications, Settings)
    await setWindowContentSize(app, page, 1280, 720);
    await setEvidenceTheme(app, page, "dark");
    const darkTargets = [
      { id: "home-dark-1280x720", screen: "Home", state: "dark-mode", fileName: "evidence-home-dark-1280x720.png" },
      { id: "shortlisted-dark-1280x720", screen: "Shortlisted", state: "dark-mode", fileName: "evidence-shortlisted-dark-1280x720.png", keepOverlay: true },
      { id: "needs-you-dark-1280x720", screen: "Needs you", state: "dark-mode", fileName: "evidence-needs-you-dark-1280x720.png" },
      { id: "applications-dark-1280x720", screen: "Applications", state: "dark-mode", fileName: "evidence-applications-dark-1280x720.png", resetApplicationsFilter: true },
      { id: "settings-dark-1280x720", screen: "Settings", state: "dark-mode", fileName: "evidence-settings-dark-1280x720.png" },
    ];
    for (const target of darkTargets) {
      await navTo(page, target.screen).catch(() => {});
      await page.waitForTimeout(400);
      if (target.screen === "Shortlisted") {
        await clickShortlistMode(/^Resume$/i);
      }
      await recordShot({
        id: target.id,
        screen: target.screen,
        state: target.state,
        theme: "dark",
        viewport: "1280x720",
        fileName: target.fileName,
        keepOverlay: Boolean(target.keepOverlay),
        resetApplicationsFilter: Boolean(target.resetApplicationsFilter),
      });
    }
    // Dark Mode Profile > Job sites at 1440x900 (showing rows + bottom pagination!)
    await setWindowContentSize(app, page, 1440, 900);
    await navTo(page, "Profile").catch(() => {});
    await page.waitForTimeout(400);
    if (await clickProfileTab(page, /^(?:Job sites|Sources)$/i)) {
      await page.waitForTimeout(350);
      await recordShot({
        id: "profile-sources-dark-1440x900",
        screen: "Profile",
        state: "sources-dark-mode",
        theme: "dark",
        viewport: "1440x900",
        fileName: "evidence-profile-sources-dark-1440x900.png",
      });
    }
  } finally {
    await setEvidenceTheme(app, page, "restore");
    await setWindowContentSize(app, page, 1280, 720);
  }

  return records;
}

// ============================================================================
// Gate D — Short 30fps Smoothness Video Clip (--video, 60 Hz continuous scroll)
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

  await setDogfoodHealthPhase(app, "gate_d:smoothness_clip");
  await ensureAssistantClosed(page);
  await setWindowContentSize(app, page, 1280, 720);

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

  // Position on Find jobs BEFORE starting screencast so frame 0 begins immediately in motion
  await navTo(page, "Find jobs").catch(() => {});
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
      writeFileSync(frameFile, Buffer.from(event.data, "base64"));
      capturedFrames.push({ file: frameFile, tsMs, receivedAtMs });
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
  const scrollMotionByScreen = [];
  const workloadDuringClip = [];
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

  // Smooth continuous 60 Hz wheel motion (~24px every 16ms) with dynamic
  // boundary-reversing scrollTop tracking and per-screen workload sampling!
  const scrollSmoothlyUntil = async (screenLabel, deadlineMs) => {
    const startWorkload = await readSearchSnapshot(page).catch(fallbackWorkload);
    const startSnap = await readPrimaryScrollTop(page);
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
      }
      direction = decision.direction;
      await page.mouse.wheel(0, decision.deltaY).catch(() => {});
      step += 1;
      // Estimate incremental scroll between DOM reads so we react immediately
      // while re-syncing against real DOM scrollTop every 2 wheel steps.
      curScrollTop = Math.max(
        0,
        Math.min(
          curMaxScrollTop > 0 ? curMaxScrollTop : curScrollTop + Math.max(0, decision.deltaY),
          curScrollTop + decision.deltaY,
        ),
      );
      if (step % 2 === 0) {
        const cur = await readPrimaryScrollTop(page);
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
      const waitMs = Math.min(Math.max(0, 16 - elapsed), Math.max(0, deadlineMs - Date.now()));
      if (waitMs > 0) {
        await page.waitForTimeout(waitMs);
      }
    }

    const endSnap = await readPrimaryScrollTop(page);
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
  };

  const shortlistedSwitchDuringClip = { clicks: 0, rowIds: [] };
  try {
    // Reserve ~1.5s at the end for Shortlisted job click-switching while keeping full
    // continuous 60 Hz scrolling on Find jobs, Shortlisted, and Applications!
    const scrollBudgetMs = Math.max(6_500, targetMs - 1_500);

    // 1) Find jobs (36% of scroll budget, continuous 60 Hz scrolling with boundary-aware reversal)
    await scrollSmoothlyUntil("Find jobs", startedAt + Math.round(scrollBudgetMs * 0.36));

    // 2) Shortlisted (32% of scroll budget, continuous 60 Hz scrolling with boundary-aware reversal)
    if (Date.now() - startedAt < scrollBudgetMs) {
      await clickNavFast(page, "Shortlisted");
      await ensureShortlistedPopulatedTab(page);
      await resetPrimaryScrollTop(page);
      await moveMouseToScrollableMain(page);
      await scrollSmoothlyUntil("Shortlisted", startedAt + Math.round(scrollBudgetMs * 0.68));
    }

    // 3) Applications — click `All` filter pill FIRST so populated applications scroll smoothly!
    if (Date.now() - startedAt < scrollBudgetMs) {
      await clickNavFast(page, "Applications");
      await ensureApplicationsAllFilter(page);
      await resetPrimaryScrollTop(page);
      await moveMouseToScrollableMain(page);
      await scrollSmoothlyUntil("Applications", startedAt + scrollBudgetMs);
    }

    // 4) Shortlisted job click-switch (~1.5s, clicking 2-3 rows so video reviewers see transitions too!)
    const switchDeadline = Math.max(Date.now() + 1_500, startedAt + targetMs);
    await clickNavFast(page, "Shortlisted");
    await ensureShortlistedPopulatedTab(page);
    await resetPrimaryScrollTop(page);
    const switchRows = page.locator("main [data-list-row-id]:visible");
    const availSwitchRows = Math.min(3, await switchRows.count().catch(() => 0));
    for (let i = 0; i < availSwitchRows && Date.now() < switchDeadline; i += 1) {
      await dismissDetailSheetIfCovering(page);
      const targetRow = switchRows.nth(i);
      const rid = await targetRow.getAttribute("data-list-row-id").catch(() => null);
      await targetRow.click({ timeout: 3_000 }).catch(() => {});
      shortlistedSwitchDuringClip.clicks += 1;
      if (rid) shortlistedSwitchDuringClip.rowIds.push(rid);
      const remaining = switchDeadline - Date.now();
      if (remaining > 60) {
        await page.waitForTimeout(Math.min(480, remaining));
      }
    }
  } finally {
    await cdp.send("Page.stopScreencast").catch(() => {});
    await cdp.detach().catch(() => {});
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

  // Preserve real wall-clock timestamps via FFmpeg concat demuxer + `-fps_mode cfr -r 30`
  // so a genuine UI freeze (including any trailing held frame!) is NEVER compressed out!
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
        stutterFrames,
        stutterPct,
        perFrameGapsMs,
        scrollMotionByScreen,
        shortlistedSwitchDuringClip,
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

  const expectedPaneNames = new Set(["Find jobs", "Shortlisted", "Applications"]);
  const targetPaneMotion = scrollMotionByScreen.filter((s) =>
    expectedPaneNames.has(s.screen),
  );
  const scrollableScreens = targetPaneMotion.filter((s) => s.scrollable);
  const stalledScrollableScreens = scrollableScreens.filter(
    (s) => !(s.displacementPx > 0),
  );
  const minExpectedSpanMs = Math.round(targetMs * 0.6);
  let clipStatus = "PASS";
  if (maxGapMs > 1500) {
    clipStatus = "FAIL";
  } else if (encodedMp4Bytes <= 0) {
    clipStatus = "FAIL";
  } else if (stalledScrollableScreens.length > 0) {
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
        scrollMotionByScreen,
        stalledScrollableScreens: stalledScrollableScreens.map((s) => s.screen),
        workloadDuringClip,
        searchStartError,
        encodedMp4,
        encodedMp4Bytes,
        ffmpegBin,
      },
      threshold: `frames >= 30, capturedSpan >= ${minExpectedSpanMs}ms, maxGap (incl. trailing held gap) <= 1500ms, encodedMp4Bytes > 0, and every scrollable pane among [Find jobs, Shortlisted, Applications] moves (displacementPx > 0)`,
      detail: `${sortedFrames.length} frames over ${capturedSpanMs}ms (wall ${wallDurationMs}ms), gaps(p50=${perFrameGapsMs.p50Ms}ms, p95=${perFrameGapsMs.p95Ms}ms, max=${maxGapMs}ms, interFrame=${interFrameMaxGapMs}ms, trailing=${trailingGapMs}ms), stutter(>100ms)=${stutterPct}%, mp4Bytes=${encodedMp4Bytes}, scroll=[${scrollMotionByScreen.map((s) => `${s.screen}:${s.displacementPx}px(rev=${s.reversals})`).join(", ")}]${stalledScrollableScreens.length ? ` [STALLED: ${stalledScrollableScreens.map((s) => s.screen).join(", ")}]` : ""} (${encoderNote})`,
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
        fresh: mtimeMs >= runStartedAtMs,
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
    const rendered = renderPdfPagesToPngs(item.path, pdfsDir, stem, outDir);
    records.push({
      fileName: path.basename(item.path),
      sourcePath: item.path,
      fresh: item.fresh,
      pageCount,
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
        `- Pages: ${pageCount}`,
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
        appGeneratedPdfsFound: generatedPdfs.length,
        freshPdfsScanned: freshPdfs.length,
        extractedCount,
        renderedPageCount,
        hardFailures: allFailures.length,
        councilFlags: allFlags.length,
      },
      threshold:
        "freshPdfsScanned >= 1 (app-generated only, excluding imported base CVs), extractedCount >= 1, and 0 leaked internal prompt phrases or broken starts",
      detail:
        allFailures.length > 0
          ? `FAIL: ${allFailures.map((f) => `${f.file}: ${f.rule} ("${f.excerpt}")`).join("; ")}`
          : freshPdfs.length === 0 || extractedCount === 0
            ? `UNEXERCISED: 0 fresh app-generated PDFs after run start (${generatedPdfs.length} older generated, ${allPdfs.length - generatedPdfs.length} imported/base ignored)`
            : `Scanned ${extractedCount}/${freshPdfs.length} fresh app-generated PDFs (${renderedPageCount} page PNGs); 0 hard failures, ${allFlags.length} council review flag(s)`,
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
  isSyntheticSeed = true,
  preset = null,
  seedInfo = null,
  rendererErrors = null,
  screenshotsDir,
}) {
  const results = [];

  // --- F1: Companion status, stable extension sync & stale-build alert (C16) ---
  let staleClient = null;
  let pairedBrowserId = null;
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
      let settingsCalloutVisible = null;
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

          // Wait briefly for relay status propagation + React banner render
          await page.waitForTimeout(500);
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
          await page.waitForTimeout(450);
          staleBannerVisible = await page
            .evaluate(() => {
              const alerts = [...document.querySelectorAll('[role="alert"]')].filter(
                (el) => el.checkVisibility?.() ?? el.offsetParent !== null,
              );
              return alerts.some((el) =>
                /Nestor Companion/i.test(el.innerText || el.textContent || ""),
              );
            })
            .catch(() => false);

          await navTo(page, "Settings").catch(() => {});
          await page.waitForTimeout(450);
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

      const staleCheckOk =
        !isSyntheticSeed ||
        (!stalePairError &&
          staleConnected &&
          (staleBannerVisible === true || settingsCalloutVisible === true));
      const companionOk =
        Boolean(status?.relayRunning) &&
        buildInfoMatches &&
        staleCheckOk;

      results.push(
        makeGateResult("gate_f_companion_sync_and_staleness", {
          status: companionOk ? "PASS" : "FAIL",
          required: true,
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
            stalePairError,
          },
          threshold:
            "companion.getStatus() resolves cleanly, <userData>/browser-extension/build-info.json matches bundled buildId, and seeded stale browser triggers visible update alert",
          detail: `relayRunning=${Boolean(status?.relayRunning)} (${getStatusMs}ms), buildId(bundle=${bundledBuildId ?? "none"}, userData=${userDataBuildId ?? "none"}, match=${buildInfoMatches}), staleAlert(connected=${staleConnected}, shellBanner=${staleBannerVisible}, settingsCallout=${settingsCalloutVisible}${stalePairError ? `, err=${stalePairError}` : ""})`,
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
    const liveOk =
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
          newPageErrors,
          returnedToJobFinder,
        },
        threshold:
          "Job Finder -> Live Assistant loads cleanly with 0 pageErrors, 0 horizontal overflow at 1280x720, and returns cleanly to Job Finder",
        detail: `liveStateOk=${Boolean(liveStateCheck.ok)}, hasShell=${Boolean(liveStateCheck.hasShell)}, overflowX=${liveStateCheck.overflowX ?? "n/a"}px, newPageErrors=${newPageErrors}, returnedToJobFinder=${returnedToJobFinder}`,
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
      await page.waitForTimeout(350);
      const openedSources = await clickProfileTab(page, /^(?:Job sites|Sources)$/i);
      await page.waitForTimeout(450);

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
            const checkBtn = buttons.find((b) => /^Check \d+ sites?$/i.test(b.text));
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
          .filter({ hasText: /^Check \d+ sites?$/i })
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
          await page.waitForTimeout(100);
          startedUi = await readBulkCheckUi();
        }

        const startedOk =
          (startedUi.isChecking && startedUi.hasStopBtn) || startedUi.isCleanlyFinished;

        // IMMEDIATELY navigate away: Home -> Find jobs -> back to Profile > Job sites!
        await navTo(page, "Home");
        await page.waitForTimeout(250);
        await navTo(page, "Find jobs");
        await page.waitForTimeout(250);
        await navTo(page, "Profile");
        await page.waitForTimeout(300);
        await clickProfileTab(page, /^(?:Job sites|Sources)$/i);
        await page.waitForTimeout(350);

        const afterNavUi = await readBulkCheckUi();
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
              await page.waitForTimeout(200);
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
      await p.waitForTimeout(600);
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
      await activePage.waitForTimeout(450);
      await clickProfileTab(activePage, /^Basics$/i);

      // Dismiss a persistent Profile import suggestion / notice BEFORE editing
      // `identity.headline` (editing headline auto-resolves its pending suggestion).
      dismissedTarget = await tryDismissVisibleNotice(activePage, "Profile");

      const headlineInput = activePage
        .locator('main input[name="identity.headline"]:visible')
        .first();
      if ((await headlineInput.count().catch(() => 0)) > 0) {
        const currentVal = await headlineInput.inputValue().catch(() => "");
        const sentinel = currentVal.includes("RestartVerified")
          ? currentVal
          : `${currentVal || "Senior Frontend Engineer"} · RestartVerified`;
        await headlineInput.fill(sentinel);
        await headlineInput.blur();
        editedHeadline = sentinel;
        await activePage.waitForTimeout(1500);
      }

      // If Profile had no visible dismissible item, dismiss a real visible
      // dismissible banner on Shortlisted (e.g., employer Needs-you notice) or Home.
      if (!dismissedTarget) {
        for (const fallbackScreen of ["Shortlisted", "Home"]) {
          await navTo(activePage, fallbackScreen).catch(() => {});
          await activePage.waitForTimeout(450);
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

    // 4) Offline SQLite integrity check + 0 orphan `running` search/apply rows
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

    // 5) Relaunch Electron against the exact same `dataDir` and verify persistence + 0 startup errors
    const relaunched = await relaunchApp();
    activeApp = relaunched.app;
    activePage = relaunched.page;
    const relaunchPageErrors = relaunched.relaunchErrors?.pageErrors ?? [];

    let persistedHeadlineMatches = null;
    let persistedHeadlineActual = null;
    let dismissedStayedHidden = null;

    if (isSyntheticSeed && !isFreshStart) {
      await ensureAssistantClosed(activePage);
      await navTo(activePage, "Profile").catch(() => {});
      await activePage.waitForTimeout(500);
      await clickProfileTab(activePage, /^Basics$/i);

      if (editedHeadline) {
        const headlineInput = activePage
          .locator('main input[name="identity.headline"]:visible')
          .first();
        persistedHeadlineActual =
          (await headlineInput.count().catch(() => 0)) > 0
            ? await headlineInput.inputValue().catch(() => null)
            : null;
        persistedHeadlineMatches = persistedHeadlineActual === editedHeadline;
      }

      if (dismissedTarget) {
        if (dismissedTarget.screen !== "Profile") {
          await navTo(activePage, dismissedTarget.screen).catch(() => {});
          await activePage.waitForTimeout(500);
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
      orphanRunningApps === 0;
    const syntheticPersistenceOk =
      !isSyntheticSeed ||
      isFreshStart ||
      (persistedHeadlineMatches === true &&
        dismissedTarget !== null &&
        dismissedStayedHidden === true);
    const ok =
      productNameOk &&
      sqliteOk &&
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
            relaunchPageErrorCount: relaunchPageErrors.length,
            relaunchPageErrors: relaunchPageErrors.slice(0, 10),
            editedHeadline,
            persistedHeadlineActual,
            persistedHeadlineMatches,
            dismissedTarget,
            dismissedStayedHidden,
          },
          threshold:
            'productName === "Nestor", PRAGMA integrity_check === "ok", 0 orphan running searches/applications, 0 relaunch pageErrors, and synthetic Profile edit + real banner/suggestion dismissal survive relaunch',
          detail: `productName=${productName}, integrity=${integrityCheck}, orphans(searches=${orphanRunningSearches}, apps=${orphanRunningApps}), relaunchPageErrors=${relaunchPageErrors.length}${closeOutcome.timedOut ? `, closeTimedOut=true(forcedKillPid=${closeOutcome.electronPid})` : ""}${editedHeadline ? `, headlinePersisted=${persistedHeadlineMatches}` : ""}${isSyntheticSeed && !isFreshStart ? `, dismissedStayedHidden=${dismissedStayedHidden}${dismissedTarget ? ` (${dismissedTarget.screen}:${dismissedTarget.label})` : " (no_dismissible_found)"}` : ""}`,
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
