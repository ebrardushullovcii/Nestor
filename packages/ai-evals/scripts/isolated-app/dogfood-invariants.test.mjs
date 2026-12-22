import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import util from "node:util";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import {
  DOGFOOD_PRESETS,
  annotateCouncilBriefWithTruthStatus,
  buildFinalScreenTruthSummary,
  buildLaunchEnv,
  collectSupplementaryCaptures,
  computeInstallEligibility,
  extractAllowedAiHosts,
  parseDogfoodArgs,
  reconcileVerdictGates,
  renderReportMarkdown,
} from "./dogfood.mjs";
import {
  DOGFOOD_AREAS,
  DOGFOOD_AREA_IDS,
  POPULATED_AREA_IDS,
  VISUAL_CRAFT_RUBRIC,
  formatDogfoodAreasList,
  getInScopeInvariantIds,
  renderCouncilBriefMarkdown,
  resolveDefaultPresetForAreas,
  resolveDogfoodAreas,
} from "./dogfood-areas.mjs";
import {
  DOGFOOD_INVARIANT_IDS,
  DOGFOOD_INVARIANTS,
  ANIMATION_SETTLE_DEFAULT_MAX_MS,
  ANIMATION_SETTLE_MAX_FINITE_DURATION_MS,
  DOGFOOD_STATUSES,
  auditBannerButtons,
  auditControlGeometryAndDividers,
  auditResumeText,
  buildFfmpegSmoothnessArgs,
  captureCdpPngBuffer,
  captureWindowPngBuffer,
  checkRegionPainted,
  classifySmoothnessGaps,
  clusterVerticalRows,
  compositeOverOpaque,
  computeContrastRatio,
  computeHeaderDriftPx,
  computeGateAActiveWindowMs,
  computeNextScrollDirection,
  computeSmoothnessFrameMetrics,
  computeTrailingScrollVoid,
  createCompanionPairingClientCrypto,
  decodePngRgb,
  detectPdfLigatureSplits,
  evaluateCompanionStalenessOutcome,
  evaluateCrossScreenCounts,
  evaluateActivityDrawerBottomClipping,
  evaluateApplicationsStageDivider,
  evaluateApplicationsUnconfirmedFilter,
  evaluateSendNumbering,
  evaluateSendNumberingOutcome,
  evaluateUnconfirmedFilterOutcome,
  evaluateAuditOutcome,
  evaluateDenseActionRowBudget,
  evaluateDetailAtomicFrames,
  evaluateDetailHorizontalOverflow,
  evaluateHeaderBadgeContrast,
  evaluateHeaderBadgeLabelOverlaps,
  evaluateHonestSiteStatusCopy,
  evaluateNeedsYouCopyHonesty,
  evaluateShortlistedStatusCopyHonesty,
  evaluateExternalBrowserTruth,
  evaluateTruthEquations,
  readSqlTruthSnapshot,
  summarizeRendererInteractions,
  evaluateScheduleAddDialogGeometry,
  evaluateNeedsYouFirstOpenTaskAboveFold,
  evaluatePaneTrailingClearance,
  evaluatePrimaryButtonHealth,
  evaluateRouteSwitchTelemetry,
  evaluateScheduleElapsedTruth,
  evaluateSchedulePastTabActions,
  evaluateScheduleScreenSnapshot,
  evaluateScheduleSidebarBadge,
  evaluateScheduleUndatedCardGeometry,
  evaluateSearchStatusOrphanSeparator,
  evaluateShortcutsDialogBottomClip,
  evaluateSurfaceCalmSnapshot,
  evaluateTitleTruncationSnapshot,
  evaluateToggleDriftPx,
  evaluateToolbarCountEchoes,
  evaluateTooltipHygieneSnapshot,
  evaluateUnconfiguredAiSetupAboveFold,
  findOrphanWarningDots,
  findOverlappingControls,
  findWindowedRowPackingIssues,
  isAppGeneratedResumePdf,
  isWarmAmberTone,
  pairRouteSwitchesWithFrames,
  parseCssColor,
  scanForRawDevText,
  shouldSkipEmptySmoothnessPane,
  settleAndProbeEvidenceInPage,
  shouldStopGateALoopEarly,
  toFileImportHref,
  waitForAnimationsSettled,
  waitForUiSettled,
} from "./dogfood-invariants.mjs";

function runInstancePatchWithFetch({
  netMode = "replica",
  authorized,
  allowAiHosts,
  holdScoreboardReads = false,
  sitesUrl = "http://127.0.0.1:4321",
} = {}) {
  const logs = [];
  const forwardedCalls = [];
  const writtenFiles = new Map();
  let provenance = { kind: "unknown" };

  class Window {
    setOpacity() {}
    setIgnoreMouseEvents() {}
    showInactive() {}
  }
  class Menu {
    popup() {}
  }
  const makeSession = () => ({
    webRequest: {
      onBeforeRequest(fn) {
        this.listener = fn;
      },
    },
  });
  const electron = {
    ipcMain: { handle() {} },
    BrowserWindow: Window,
    Menu,
    dialog: {},
    shell: {},
    app: { on() {} },
    session: {
      defaultSession: makeSession(),
      fromPartition: () => makeSession(),
    },
  };
  const fsMock = {
    appendFileSync: (file, text) =>
      logs.push({ file, entry: JSON.parse(text) }),
    existsSync: (file) => writtenFiles.has(file),
    readFileSync: (file) => {
      if (file.endsWith("state.json")) {
        return JSON.stringify({ sitesUrl });
      }
      return JSON.stringify(provenance);
    },
    writeFileSync: (file, text) => {
      writtenFiles.set(file, text);
      if (file.endsWith("nestor-profile-provenance.json")) {
        provenance = JSON.parse(text);
      }
    },
    rmSync() {},
    mkdirSync() {},
  };

  const mockInnerFetch = async (input, options) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const method = (options?.method ?? input?.method ?? "GET").toUpperCase();
    forwardedCalls.push({ url, method });
    return { ok: true, status: 200, url, method };
  };

  const env = {
    NESTOR_USER_DATA_DIR: "/tmp/nestor-test-data",
    NESTOR_VERIFY_STATE: "/state",
    NESTOR_VERIFY_EVIDENCE: "/evidence",
    NESTOR_VERIFY_NET: netMode,
    ...(authorized !== undefined
      ? { NESTOR_LIVE_APPLY_AUTHORIZED: authorized }
      : {}),
    ...(allowAiHosts !== undefined
      ? { NESTOR_VERIFY_ALLOW_AI_HOSTS: allowAiHosts }
      : {}),
    ...(holdScoreboardReads
      ? { NESTOR_SCOREBOARD_HOLD_SETUP_READS: "1" }
      : {}),
  };

  const forwardedSpawns = [];
  const forwardedExecFiles = [];
  const mockExecFile = function mockExecFile(file, ...rest) {
    const args = Array.isArray(rest[0]) ? rest[0] : [];
    const cb =
      typeof rest[0] === "function"
        ? rest[0]
        : typeof rest[1] === "function"
          ? rest[1]
          : typeof rest[2] === "function"
            ? rest[2]
            : null;
    forwardedExecFiles.push({ file, args });
    if (cb) queueMicrotask(() => cb(null, "ok", ""));
    const emitter = new EventEmitter();
    emitter.pid = 4242;
    return emitter;
  };
  Object.defineProperty(mockExecFile, util.promisify.custom, {
    value: async (file, ...rest) => {
      const args = Array.isArray(rest[0]) ? rest[0] : [];
      forwardedExecFiles.push({ file, args });
      return { stdout: "ok", stderr: "" };
    },
    configurable: true,
  });
  const childProcessMock = {
    spawn(command, args = [], options = {}) {
      forwardedSpawns.push({ command, args, options });
      const emitter = new EventEmitter();
      emitter.pid = 4242;
      emitter.unref = () => emitter;
      emitter.kill = () => true;
      queueMicrotask(() => emitter.emit("spawn"));
      return emitter;
    },
    execFile: mockExecFile,
  };

  const sandbox = {
    require: (id) =>
      ({
        "node:module": { _load() {} },
        "node:fs": fsMock,
        "node:path": {
          join: (...parts) => parts.join("/"),
          basename: (value) => value.split("/").at(-1),
        },
        "node:child_process": childProcessMock,
        "node:events": { EventEmitter },
        "node:util": util,
        electron,
        "./provider-fixture.cjs": {
          loadProviderFixture: () => null,
          installProviderTransport() {},
        },
      })[id],
    process: { env, platform: "darwin" },
    URL,
    Request,
    fetch: mockInnerFetch,
    queueMicrotask,
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(
    readFileSync(new URL("./instance-patch.cjs", import.meta.url), "utf8"),
    sandbox,
  );

  return {
    fetch: sandbox.fetch,
    childProcess: childProcessMock,
    releaseScoreboardReads: sandbox.__nestorReleaseScoreboardReads,
    forwardedCalls,
    forwardedSpawns,
    forwardedExecFiles,
    logs,
  };
}

test("instance-patch replica mode blocks all non-loopback Node fetch calls and logs type=node-fetch", async () => {
  const ctx = runInstancePatchWithFetch({ netMode: "replica" });

  // Loopback calls always pass through
  for (const url of [
    "http://127.0.0.1:8080/jobs",
    "http://127.0.0.12:9000/v1/responses",
    "http://localhost:3000/api",
    "http://[::1]:4000/health",
  ]) {
    const res = await ctx.fetch(url, { method: "POST" });
    assert.equal(res.ok, true);
  }
  assert.equal(ctx.forwardedCalls.length, 4);

  // Remote job-board GETs and POSTs are blocked and logged without query secrets
  for (const [input, init] of [
    ["https://boards-api.greenhouse.io/v1/boards/stripe/jobs?token=secret123", undefined],
    [new URL("https://api.lever.co/v0/postings/acme"), { method: "GET" }],
    [new Request("https://jobs.ashbyhq.com/api/non-user-graphql", { method: "POST" }), undefined],
  ]) {
    await assert.rejects(
      () => ctx.fetch(input, init),
      (err) =>
        Boolean(err) &&
        err.code === "NESTOR_NET_BLOCKED" &&
        /Blocked outbound fetch/.test(err.message),
    );
  }

  assert.equal(ctx.forwardedCalls.length, 4);
  const blocked = ctx.logs.filter((l) =>
    l.file.endsWith("blocked-requests.jsonl"),
  );
  assert.equal(blocked.length, 3);
  for (const { entry } of blocked) {
    assert.equal(entry.type, "node-fetch");
    assert.equal(entry.mode, "replica");
  }
  assert.equal(JSON.stringify(blocked).includes("secret123"), false);
});

test("instance-patch allows only NESTOR_VERIFY_ALLOW_AI_HOSTS in replica mode", async () => {
  const ctx = runInstancePatchWithFetch({
    netMode: "replica",
    allowAiHosts: "opencode.ai, API.OpenAI.com ",
  });

  const aiRes1 = await ctx.fetch("https://opencode.ai/zen/go/v1/responses", {
    method: "POST",
  });
  const aiRes2 = await ctx.fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
  });
  assert.equal(aiRes1.ok, true);
  assert.equal(aiRes2.ok, true);
  assert.equal(ctx.forwardedCalls.length, 2);

  await assert.rejects(
    () => ctx.fetch("https://boards-api.greenhouse.io/v1/boards/acme/jobs"),
    (err) =>
      Boolean(err) &&
      err.code === "NESTOR_NET_BLOCKED" &&
      /Blocked outbound fetch/.test(err.message),
  );
  assert.equal(ctx.forwardedCalls.length, 2);
});

test("instance-patch web mode allows non-loopback GET fetch and blocks non-GET fetch", async () => {
  const ctx = runInstancePatchWithFetch({ netMode: "web" });

  const getRes = await ctx.fetch("https://boards-api.greenhouse.io/v1/jobs");
  assert.equal(getRes.ok, true);
  assert.equal(ctx.forwardedCalls.length, 1);

  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    await assert.rejects(
      () => ctx.fetch("https://employer.example/apply", { method }),
      (err) =>
        Boolean(err) &&
        err.code === "NESTOR_NET_BLOCKED" &&
        /Blocked outbound fetch/.test(err.message),
    );
  }
  assert.equal(ctx.forwardedCalls.length, 1);
  assert.equal(
    ctx.logs.filter((l) => l.entry.type === "node-fetch").length,
    4,
  );
});

test("instance-patch live mode does not block Node fetch", async () => {
  const ctx = runInstancePatchWithFetch({
    netMode: "live",
    authorized: "1",
  });

  const res = await ctx.fetch("https://employer.example/submit", {
    method: "POST",
  });
  assert.equal(res.ok, true);
  assert.equal(ctx.forwardedCalls.length, 1);
  assert.equal(ctx.logs.length, 0);
});

test("instance-patch Node fetch guard composes cleanly with NESTOR_SCOREBOARD_HOLD_SETUP_READS", async () => {
  const ctx = runInstancePatchWithFetch({
    netMode: "replica",
    holdScoreboardReads: true,
    sitesUrl: "http://127.0.0.1:4321",
  });

  // Remote request rejects immediately even while scoreboard setup reads are held
  await assert.rejects(
    () => ctx.fetch("https://boards-api.greenhouse.io/v1/boards/stripe/jobs"),
    (err) =>
      Boolean(err) &&
      err.code === "NESTOR_NET_BLOCKED" &&
      /Blocked outbound fetch/.test(err.message),
  );

  // Loopback GET to fixtureOrigin is held (not blocked!), then succeeds once released
  let resolved = false;
  const heldPromise = ctx.fetch("http://127.0.0.1:4321/greenhouse").then((r) => {
    resolved = true;
    return r;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(resolved, false);

  ctx.releaseScoreboardReads();
  const res = await heldPromise;
  assert.equal(res.ok, true);
  assert.equal(ctx.forwardedCalls.length, 1);
});

test("extractAllowedAiHosts extracts custom base URL hosts or configured provider defaults", () => {
  assert.deepEqual(
    extractAllowedAiHosts({
      NESTOR_AI_BASE_URL: "https://opencode.ai/zen/go/v1",
      NESTOR_AI_VISION_BASE_URL: "https://api.openai.com/v1",
      NESTOR_AI_API_KEY: "sk-test",
    }),
    ["opencode.ai", "api.openai.com"],
  );

  // Custom proxy base URL does not blindly add unrelated provider hosts
  assert.deepEqual(
    extractAllowedAiHosts({
      NESTOR_AI_BASE_URL: "https://my-gateway.example.com/v1",
      NESTOR_AI_API_KEY: "sk-test",
    }),
    ["my-gateway.example.com"],
  );

  // Default provider host when only NESTOR_AI_API_KEY is set without custom URL
  assert.deepEqual(
    extractAllowedAiHosts({ NESTOR_AI_API_KEY: "sk-opencode" }),
    ["opencode.ai"],
  );

  // Provider-specific defaults when configured without custom URL
  assert.deepEqual(
    extractAllowedAiHosts({ NESTOR_AI_PROVIDER: "anthropic" }),
    ["api.anthropic.com"],
  );
  assert.deepEqual(
    extractAllowedAiHosts({ GEMINI_API_KEY: "gem-key" }),
    ["generativelanguage.googleapis.com"],
  );
  assert.deepEqual(extractAllowedAiHosts({}), []);
});

test("buildLaunchEnv leaves NESTOR_VERIFY_ALLOW_AI_HOSTS unset when liveAi is false", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "nestor-dogfood-env-test-"));
  const prevAllow = process.env.NESTOR_VERIFY_ALLOW_AI_HOSTS;
  process.env.NESTOR_VERIFY_ALLOW_AI_HOSTS = "evil.example.com";
  try {
    const blockedEnv = buildLaunchEnv(tmp, path.join(tmp, "data"), {
      liveAi: false,
      modelEnv: { NESTOR_AI_BASE_URL: "http://127.0.0.1:4123/v1" },
    });
    assert.equal(blockedEnv.NESTOR_VERIFY_NET, "replica");
    assert.equal(blockedEnv.NESTOR_VERIFY_ALLOW_AI_HOSTS, undefined);

    const liveAiEnv = buildLaunchEnv(tmp, path.join(tmp, "data"), {
      liveAi: true,
      aiEnvOverride: {
        NESTOR_AI_BASE_URL: "https://opencode.ai/zen/go/v1",
        NESTOR_AI_API_KEY: "sk-live",
      },
    });
    assert.equal(liveAiEnv.NESTOR_VERIFY_NET, "replica");
    assert.equal(liveAiEnv.NESTOR_VERIFY_ALLOW_AI_HOSTS, "opencode.ai");
  } finally {
    if (prevAllow === undefined) {
      delete process.env.NESTOR_VERIFY_ALLOW_AI_HOSTS;
    } else {
      process.env.NESTOR_VERIFY_ALLOW_AI_HOSTS = prevAllow;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildFfmpegSmoothnessArgs adds even-dimension scale filter right before libx264", () => {
  const args = buildFfmpegSmoothnessArgs("/tmp/frames.txt", "/tmp/out.mp4");
  const vfIdx = args.indexOf("-vf");
  const cvIdx = args.indexOf("-c:v");
  assert.notEqual(vfIdx, -1);
  assert.equal(args[vfIdx + 1], "scale=trunc(iw/2)*2:trunc(ih/2)*2");
  assert.equal(cvIdx, vfIdx + 2);
  assert.equal(args[cvIdx + 1], "libx264");
  assert.equal(args[args.indexOf("-pix_fmt") + 1], "yuv420p");
});

test("DOGFOOD_INVARIANTS registry and auditResumeText remain intact", () => {
  assert.equal(DOGFOOD_INVARIANTS.length, DOGFOOD_INVARIANT_IDS.length);
  assert.equal(new Set(DOGFOOD_INVARIANT_IDS).size, DOGFOOD_INVARIANT_IDS.length);
  assert.equal(DOGFOOD_INVARIANTS.length, 41);
  for (const requiredId of [
    "gate_a_memory_and_process_ceiling",
    "gate_a_no_focus_theft",
    "gate_a_cls_and_header_stability",
    "gate_b_19_schedule_and_seams",
    "gate_b_applications_unconfirmed_filter",
    "gate_b_application_send_numbering",
    "gate_b_transition_stability",
    "gate_c_no_raw_dev_text",
    "gate_c_count_agreement_and_banners",
    "gate_c_overflow_and_wheel_scroll",
    "gate_c_control_occlusion",
    "gate_c_list_paint_and_packing",
    "gate_c_scroll_void",
    "gate_c_control_geometry_and_dividers",
    "gate_c_text_contrast",
    "gate_c_primary_title_truncation",
    "gate_c_surface_calm_and_toolbar_budget",
    "gate_f_restart_persistence",
    "gate_f_companion_sync_and_staleness",
    "gate_f_live_assistant_shell",
    "gate_f_in_flight_nav_survival",
    "gate_w_human_workflows",
  ]) {
    assert.ok(
      DOGFOOD_INVARIANT_IDS.includes(requiredId),
      `Missing required invariant ID: ${requiredId}`,
    );
  }
  assert.deepEqual(DOGFOOD_STATUSES, [
    "PASS",
    "FAIL",
    "UNEXERCISED",
    "INCONCLUSIVE",
    "HARNESS_ERROR",
  ]);
  const bad = auditResumeText("Summary\nApplying recorded experience to systems originally helped");
  assert.equal(bad.hardFailures.length, 2);
});

test("DOGFOOD_PRESETS and parseDogfoodArgs support fresh-start preset", () => {
  assert.ok(DOGFOOD_PRESETS.includes("fresh-start"));
  const parsed = parseDogfoodArgs(["--preset", "fresh-start"]);
  assert.equal(parsed.preset, "fresh-start");
  assert.equal(parsed.mode, "quick");
  assert.equal(parsed.explicitPreset, true);
});

test("computeSmoothnessFrameMetrics includes trailing held-frame gap in maxGapMs", () => {
  // 4 frames spaced 33ms apart, then 3,200ms stationary trailing freeze before clip ends!
  const startedAt = 1_700_000_000_000;
  const frames = [
    { tsMs: startedAt + 20, receivedAtMs: startedAt + 20 },
    { tsMs: startedAt + 53, receivedAtMs: startedAt + 53 },
    { tsMs: startedAt + 86, receivedAtMs: startedAt + 86 },
    { tsMs: startedAt + 119, receivedAtMs: startedAt + 119 },
  ];
  const endedAt = startedAt + 3_319;
  const metrics = computeSmoothnessFrameMetrics(frames, startedAt, endedAt);
  assert.equal(metrics.interFrameMaxGapMs, 33);
  assert.equal(metrics.trailingGapMs, 3200);
  assert.equal(metrics.maxGapMs, 3200);
  assert.ok(metrics.maxGapMs > 1500);
});

test("toFileImportHref converts Windows and POSIX module paths into file:// URLs", () => {
  const posixUrl = toFileImportHref("/Users/test/node_modules/pdfjs-dist/legacy/build/pdf.mjs");
  assert.match(posixUrl, /^file:\/\/\/(?:[A-Za-z]:\/)?Users\/test\/.*pdf\.mjs$/);

  const winUrl = toFileImportHref(
    "D:\\Projects-Personal\\Nestor\\node_modules\\pdfjs-dist\\legacy\\build\\pdf.mjs",
  );
  assert.match(winUrl, /^file:\/\/\/D:\/Projects-Personal\/Nestor\/.*pdf\.mjs$/i);

  assert.equal(
    toFileImportHref("file:///C:/already/url.mjs"),
    "file:///C:/already/url.mjs",
  );
});

test("isAppGeneratedResumePdf audits only app-generated resumes and skips imported base CVs", () => {
  const dataDir = "/tmp/nestor-profile";
  const dbGenerated = new Set([
    "/tmp/nestor-profile/custom-generated/role-42-resume.pdf",
  ]);
  const baseResumes = new Set([
    "/tmp/nestor-profile/documents/resumes/1793953887560_Ebrar-Dushullovci-Resume.pdf",
  ]);

  // App-generated PDFs MUST be included
  assert.equal(
    isAppGeneratedResumePdf(
      "/tmp/nestor-profile/documents/resumes/applications/1793999_abc/aurora-resume.pdf",
      dataDir,
      dbGenerated,
      baseResumes,
    ),
    true,
  );
  assert.equal(
    isAppGeneratedResumePdf(
      "/tmp/nestor-profile/documents/resumes/generated/1793999_xyz/tailored.pdf",
      dataDir,
      dbGenerated,
      baseResumes,
    ),
    true,
  );
  assert.equal(
    isAppGeneratedResumePdf(
      "/tmp/nestor-profile/custom-generated/role-42-resume.pdf",
      dataDir,
      dbGenerated,
      baseResumes,
    ),
    true,
  );

  // Imported original CVs and synthetic base fixture MUST be excluded
  assert.equal(
    isAppGeneratedResumePdf(
      "/tmp/nestor-profile/documents/resumes/1793953887560_Ebrar-Dushullovci-Resume.pdf",
      dataDir,
      dbGenerated,
      baseResumes,
    ),
    false,
  );
  assert.equal(
    isAppGeneratedResumePdf(
      "/tmp/nestor-profile/documents/resumes/1799999999999_Imported-CV.pdf",
      dataDir,
      dbGenerated,
      baseResumes,
    ),
    false,
  );
  assert.equal(
    isAppGeneratedResumePdf(
      "/tmp/nestor-profile/riley-okafor-resume.pdf",
      dataDir,
      dbGenerated,
      baseResumes,
    ),
    false,
  );
});

test("scanForRawDevText catches machine/dev leaks without false-positiving on ordinary prose", () => {
  const cleanProse =
    "Senior Systems Engineer\nPrevent undefined behavior and null pointer bugs in TypeScript.\nSalary: €110,000 - €130,000";
  assert.deepEqual(scanForRawDevText(cleanProse), []);

  const leaks = [
    "Failed to open page: net::ERR_CONNECTION_REFUSED",
    "Error: page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to ...",
    "TypeError: Cannot read properties of undefined\n    at Object.run (/app/main.js:12)",
    "ReferenceError: foo is not defined",
    "Employer: [object Object]",
    "Fit score: NaN%",
    "Location: undefined",
    "Header\nnull\nFooter",
  ];
  for (const sample of leaks) {
    assert.ok(
      scanForRawDevText(sample).length > 0,
      `Expected raw dev text hit for: ${sample}`,
    );
  }
});

test("auditBannerButtons rejects AI-unavailable banners pointing to Review changes", () => {
  const bad = auditBannerButtons([
    {
      screen: "Applications",
      text: "AI was unavailable. Check your AI connection in Settings.",
      buttons: ["Review changes", "Dismiss"],
    },
  ]);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].rule, "ai_unavailable_points_to_review_changes");

  const good = auditBannerButtons([
    {
      screen: "Home",
      text: "AI service is temporarily unavailable.",
      buttons: ["Open Settings", "Dismiss"],
    },
  ]);
  assert.deepEqual(good, []);
});

test("computeHeaderDriftPx measures horizontal button drift across routes", () => {
  const stable = computeHeaderDriftPx([
    {
      route: "Home",
      buttons: [
        { key: "search", left: 820, right: 900 },
        { key: "needs you", left: 1120, right: 1240 },
      ],
    },
    {
      route: "Find jobs",
      buttons: [
        { key: "search", left: 821, right: 901 },
        { key: "needs you", left: 1120, right: 1240 },
      ],
    },
  ]);
  assert.equal(stable.maxDriftPx, 1);

  const drifting = computeHeaderDriftPx([
    {
      route: "Home",
      buttons: [{ key: "search", left: 820, right: 900 }],
    },
    {
      route: "Find jobs",
      buttons: [{ key: "search", left: 804, right: 884 }],
    },
  ]);
  assert.equal(drifting.maxDriftPx, 16);
});

test("createCompanionPairingClientCrypto derives valid P-256 key and matching proofs", async () => {
  const { createECDH, createHmac, pbkdf2Sync } = await import("node:crypto");
  const code = "ABCD-2345";
  const endpoint = "127.0.0.1:19978/extension";
  const client = await createCompanionPairingClientCrypto({ code, endpoint });

  const pubBytes = Buffer.from(client.extensionKey, "base64url");
  assert.equal(pubBytes.length, 65);
  assert.equal(pubBytes[0], 4);

  // Simulate CompanionRelay server-side pairingChallenge() math
  const material = pbkdf2Sync(
    "ABCD2345",
    "nestor-browser-pairing-v1|code",
    100000,
    32,
    "sha256",
  ).toString("hex");
  const serverDh = createECDH("prime256v1");
  const relayKey = serverDh.generateKeys("base64url", "uncompressed");
  const relayNonce = "relay-nonce-test-value";
  const hmac = (key, data) =>
    createHmac("sha256", key).update(`nestor-browser-pairing-v1|${data}`);
  const sessionKey = hmac(
    material,
    [
      "session",
      endpoint,
      client.extensionNonce,
      relayNonce,
      client.extensionKey,
      relayKey,
      "",
    ].join("|"),
  )
    .update(serverDh.computeSecret(pubBytes))
    .digest();
  const serverRelayProof = hmac(sessionKey, "proof|relay").digest("base64url");
  const serverExpectedExtensionProof = hmac(
    sessionKey,
    "proof|extension",
  ).digest("base64url");

  const clientProofs = client.computeProofs({ relayNonce, relayKey });
  assert.equal(clientProofs.expectedRelayProof, serverRelayProof);
  assert.equal(clientProofs.extensionProof, serverExpectedExtensionProof);
});

test("scanForRawDevText catches internal resume field keys while ignoring ordinary colon prose", () => {
  const cleanProse =
    "Interview time: 10:30 CET\nSection: Summary\nEntry: Experience at Northwind Studio\nIdentity: verified";
  assert.deepEqual(scanForRawDevText(cleanProse), []);

  for (const sample of [
    "Last revision · section:summary:text",
    "Changed entry:experience:exp_1:bullet:b_1 in draft",
    "Field identity:contact:email updated",
  ]) {
    const hits = scanForRawDevText(sample);
    assert.ok(
      hits.some((h) => h.rule === "internal_resume_field_key"),
      `Expected internal_resume_field_key hit for: ${sample} (got ${JSON.stringify(hits)})`,
    );
  }
});

test("instance-patch blocks external system Chrome/browser spawns in replica/block mode while allowing Node/Electron/Playwright", async () => {
  for (const netMode of ["replica", "block"]) {
    const ctx = runInstancePatchWithFetch({ netMode });

    const waitSpawnError = (child) =>
      new Promise((resolve, reject) => {
        child.once("error", resolve);
        child.once("spawn", () =>
          reject(new Error("Expected external browser spawn to be blocked")),
        );
      });

    // External system browsers & --profile-directory= against real user profiles MUST be blocked
    const blockedCalls = [
      [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        ["--profile-directory=Profile 6"],
      ],
      [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ["--profile-directory=Default"],
      ],
      [
        "/usr/bin/open",
        [
          "-g",
          "-n",
          "-a",
          "/Applications/Google Chrome.app",
          "--args",
          "--profile-directory=Profile 6",
        ],
      ],
      ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", []],
      ["C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe", []],
      ["C:\\Users\\ebrar\\AppData\\Local\\Arc\\Arc.exe", []],
      ["/usr/bin/chromium", ["https://example.com"]],
    ];

    for (const [cmd, args] of blockedCalls) {
      const err = await waitSpawnError(ctx.childProcess.spawn(cmd, args));
      assert.equal(err.code, "NESTOR_EXTERNAL_BROWSER_BLOCKED");
    }

    // execFile (both callback and promisified) MUST also block external browsers
    const execErr = await new Promise((resolve) => {
      ctx.childProcess.execFile(
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        ["--profile-directory=Profile 6"],
        (err) => resolve(err),
      );
    });
    assert.equal(execErr?.code, "NESTOR_EXTERNAL_BROWSER_BLOCKED");

    const execFileAsync = util.promisify(ctx.childProcess.execFile);
    await assert.rejects(
      () =>
        execFileAsync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", []),
      (err) => err?.code === "NESTOR_EXTERNAL_BROWSER_BLOCKED",
    );

    assert.equal(ctx.forwardedSpawns.length, 0);
    assert.equal(ctx.forwardedExecFiles.length, 0);

    const blockedLogs = ctx.logs.filter(
      (l) =>
        l.file.endsWith("blocked-requests.jsonl") &&
        l.entry.type === "external-browser-spawn",
    );
    assert.equal(blockedLogs.length, blockedCalls.length + 2);

    // Ordinary Node, Electron, Playwright isolated browsers, and OS helpers MUST pass through!
    const allowedCalls = [
      ["/usr/local/bin/node", ["worker.js"]],
      [
        "/Users/test/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
        ["--type=renderer"],
      ],
      [
        "/Users/test/Library/Caches/ms-playwright/chromium-1148/chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        ["--headless=new"],
      ],
      [
        "powershell.exe",
        ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name = 'chrome.exe'\""],
      ],
    ];
    for (const [cmd, args] of allowedCalls) {
      await new Promise((resolve, reject) => {
        const child = ctx.childProcess.spawn(cmd, args);
        child.once("spawn", resolve);
        child.once("error", reject);
      });
    }
    assert.equal(ctx.forwardedSpawns.length, allowedCalls.length);
  }

  // Live mode NEVER installs the external browser spawn guard
  const liveCtx = runInstancePatchWithFetch({
    netMode: "live",
    authorized: "1",
  });
  await new Promise((resolve, reject) => {
    const child = liveCtx.childProcess.spawn(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      ["--profile-directory=Profile 6"],
    );
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  assert.equal(liveCtx.forwardedSpawns.length, 1);
});

test("computeNextScrollDirection reverses cleanly before 0 and maxScrollTop without jamming", () => {
  // Simulate Shortlisted pane with maxScrollTop = 479px and 24px wheel steps (Astra 6.3 regression!)
  const maxScrollTop = 479;
  const stepPx = 24;
  let scrollTop = 0;
  let direction = 1;
  let reversals = 0;
  let staticTicks = 0;
  let maxObserved = 0;

  for (let tick = 0; tick < 120; tick += 1) {
    const decision = computeNextScrollDirection({
      scrollTop,
      maxScrollTop,
      direction,
      stepPx,
    });
    if (decision.reversed) reversals += 1;
    direction = decision.direction;
    const nextTop = Math.max(0, Math.min(maxScrollTop, scrollTop + decision.deltaY));
    if (nextTop === scrollTop) staticTicks += 1;
    scrollTop = nextTop;
    maxObserved = Math.max(maxObserved, scrollTop);
  }

  assert.equal(staticTicks, 0, "Scroll loop must never jam against 0 or maxScrollTop");
  assert.ok(reversals >= 4, `Expected multiple clean reversals, got ${reversals}`);
  assert.ok(
    maxObserved > 350 && maxObserved < maxScrollTop,
    `Expected reversal cleanly before maxScrollTop=479 (maxObserved=${maxObserved})`,
  );

  // Starting already at maxScrollTop immediately reverses upward
  const atBottom = computeNextScrollDirection({
    scrollTop: 479,
    maxScrollTop: 479,
    direction: 1,
    stepPx: 24,
  });
  assert.equal(atBottom.direction, -1);
  assert.equal(atBottom.deltaY, -24);
  assert.equal(atBottom.reversed, true);

  // Near top while moving up reverses cleanly back down before hitting 0
  const nearTop = computeNextScrollDirection({
    scrollTop: 48,
    maxScrollTop: 479,
    direction: -1,
    stepPx: 24,
  });
  assert.equal(nearTop.direction, 1);
  assert.equal(nearTop.deltaY, 24);
  assert.equal(nearTop.reversed, true);
});

test("computeSmoothnessFrameMetrics retains perFrameGapsMs summary and >100ms timestamps", () => {
  const startedAt = 1_700_000_000_000;
  const frames = [
    { tsMs: startedAt + 0, receivedAtMs: startedAt + 0 },
    { tsMs: startedAt + 33, receivedAtMs: startedAt + 33 },
    { tsMs: startedAt + 66, receivedAtMs: startedAt + 66 },
    { tsMs: startedAt + 216, receivedAtMs: startedAt + 216 }, // 150ms gap
    { tsMs: startedAt + 250, receivedAtMs: startedAt + 250 },
  ];
  const endedAt = startedAt + 270; // 20ms trailing gap
  const metrics = computeSmoothnessFrameMetrics(frames, startedAt, endedAt);

  assert.equal(metrics.perFrameGapsMs.count, 5);
  assert.equal(metrics.perFrameGapsMs.p50Ms, 33);
  assert.equal(metrics.perFrameGapsMs.maxMs, 150);
  assert.equal(metrics.perFrameGapsMs.over100msCount, 1);
  assert.equal(metrics.perFrameGapsMs.over100msTimestamps.length, 1);
  assert.equal(metrics.perFrameGapsMs.over100msTimestamps[0].gapMs, 150);
  assert.equal(metrics.perFrameGapsMs.over100msTimestamps[0].trailing, false);
});

function makeTestPng(width, height, pixelFn, { colorType = 6, filterType = 0 } = {}) {
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * channels;
  const rawRows = [];
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(stride);
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = pixelFn(x, y);
      const off = x * channels;
      if (colorType === 6) {
        row[off] = r;
        row[off + 1] = g;
        row[off + 2] = b;
        row[off + 3] = a;
      } else if (colorType === 2) {
        row[off] = r;
        row[off + 1] = g;
        row[off + 2] = b;
      } else {
        row[off] = r;
      }
    }
    rawRows.push(row);
  }
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const filtered = Buffer.alloc(height * (1 + stride));
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const ft = typeof filterType === "function" ? filterType(y) : filterType;
    filtered[pos++] = ft;
    const cur = rawRows[y];
    const prev = y > 0 ? rawRows[y - 1] : new Uint8Array(stride);
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let enc = cur[i];
      if (ft === 1) enc = (cur[i] - a) & 0xff;
      else if (ft === 2) enc = (cur[i] - b) & 0xff;
      else if (ft === 3) enc = (cur[i] - ((a + b) >> 1)) & 0xff;
      else if (ft === 4) enc = (cur[i] - paeth(a, b, c)) & 0xff;
      filtered[pos++] = enc;
    }
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(filtered)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("checkRegionPainted detects blank/flat regions and painted regions across PNG filters & HiDPI scaling", () => {
  // 1) Completely blank header bar (with a 1px bottom border that inset skips) MUST fail
  const blankBarPng = makeTestPng(200, 80, (_x, y) =>
    y === 59 ? [200, 200, 200, 255] : [250, 249, 246, 255],
  );
  const blankRes = checkRegionPainted(blankBarPng, {
    x: 0,
    y: 20,
    width: 200,
    height: 40,
  });
  assert.equal(blankRes.painted, false);
  assert.equal(blankRes.reason, "flat_or_blank_region");
  assert.equal(blankRes.nonFlatRatio, 0);
  assert.deepEqual(blankRes.medianRgb, [250, 249, 246]);

  // 2) Painted header bar with dark text strokes inside the rect MUST pass (using cycling filters 0..4!)
  const paintedBarPng = makeTestPng(
    200,
    80,
    (x, y) => {
      const isTextGlyph = y >= 32 && y <= 46 && x >= 16 && x <= 110 && (x % 3 === 0 || y % 4 === 0);
      return isTextGlyph ? [28, 30, 35, 255] : [250, 249, 246, 255];
    },
    { colorType: 6, filterType: (y) => y % 5 },
  );
  const paintedRes = checkRegionPainted(paintedBarPng, {
    x: 0,
    y: 20,
    width: 200,
    height: 40,
  });
  assert.equal(paintedRes.painted, true);
  assert.ok(paintedRes.nonFlatRatio > 0.05);
  assert.deepEqual(paintedRes.medianRgb, [250, 249, 246]);

  // 3) HiDPI 2x PNG (400x160 for 200x80 viewport) + RGB (colorType 2) with Paeth filter (4)
  const retinaRgbPng = makeTestPng(
    400,
    160,
    (x, y) => {
      // Paint text only in the lower-right CSS quadrant x=[100..200], y=[40..80] -> PNG x=[200..400], y=[80..160]
      const inPaintedQuad = x >= 220 && x <= 340 && y >= 96 && y <= 130 && x % 2 === 0;
      return inPaintedQuad ? [20, 24, 30] : [245, 245, 245];
    },
    { colorType: 2, filterType: 4 },
  );
  const blankQuad = checkRegionPainted(
    retinaRgbPng,
    { x: 0, y: 0, width: 100, height: 40 },
    { viewportWidth: 200, viewportHeight: 80 },
  );
  assert.equal(blankQuad.painted, false);
  const paintedQuad = checkRegionPainted(
    retinaRgbPng,
    { x: 100, y: 40, width: 100, height: 40 },
    { viewportWidth: 200, viewportHeight: 80 },
  );
  assert.equal(paintedQuad.painted, true);

  // 4) Sub-threshold RGB noise (diff <= 12) stays flagged as blank
  const subtleNoisePng = makeTestPng(100, 40, (x, y) =>
    (x + y) % 2 === 0 ? [240, 240, 240, 255] : [232, 232, 232, 255],
  );
  const noiseRes = checkRegionPainted(subtleNoisePng, {
    x: 0,
    y: 0,
    width: 100,
    height: 40,
  });
  assert.equal(noiseRes.painted, false);

  // 5) Empty or out-of-bounds rect fails gracefully without throwing
  assert.equal(
    checkRegionPainted(blankBarPng, { x: 0, y: 0, width: 0, height: 10 }).painted,
    false,
  );
  assert.equal(
    checkRegionPainted(blankBarPng, { x: 500, y: 500, width: 40, height: 20 }).painted,
    false,
  );
});

test("DOGFOOD_AREAS registry covers all 13 canonical areas and maps every invariant with zero orphans", () => {
  assert.equal(DOGFOOD_AREAS.length, 13);
  assert.equal(DOGFOOD_AREA_IDS.length, 13);
  assert.equal(POPULATED_AREA_IDS.length, 12);
  assert.equal(POPULATED_AREA_IDS.includes("onboarding"), false);
  assert.equal(POPULATED_AREA_IDS.includes("schedule"), true);
  assert.equal(
    DOGFOOD_AREA_IDS.indexOf("schedule"),
    DOGFOOD_AREA_IDS.indexOf("applications") + 1,
  );
  assert.equal(VISUAL_CRAFT_RUBRIC.length, 7);
  const rubric7 = VISUAL_CRAFT_RUBRIC[6];
  assert.equal(rubric7?.id, "state_and_copy_coherence");
  assert.deepEqual(rubric7?.ruleIds, ["D3", "T2", "C3"]);

  // gate_w_human_workflows is mapped across all 7 primary workflow areas
  for (const areaId of [
    "shortlisted",
    "needs-you",
    "applications",
    "schedule",
    "settings",
    "home",
    "find-jobs",
  ]) {
    const area = DOGFOOD_AREAS.find((a) => a.id === areaId);
    assert.ok(
      area?.invariants.includes("gate_w_human_workflows"),
      `Area "${areaId}" must include gate_w_human_workflows`,
    );
  }

  // Onboarding includes Schedule so Day-1 fresh-start captures the calm empty Schedule state
  const onboardingArea = DOGFOOD_AREAS.find((a) => a.id === "onboarding");
  assert.ok(onboardingArea?.screens.includes("Schedule"));

  // gate_b_19_schedule_and_seams is registered on schedule, home, find-jobs, and applications
  for (const areaId of ["schedule", "home", "find-jobs", "applications"]) {
    const area = DOGFOOD_AREAS.find((a) => a.id === areaId);
    assert.ok(
      area?.invariants.includes("gate_b_19_schedule_and_seams"),
      `Area "${areaId}" must include gate_b_19_schedule_and_seams`,
    );
  }

  // Every invariant in DOGFOOD_INVARIANT_IDS is mapped by at least one area
  const allMapped = getInScopeInvariantIds(DOGFOOD_AREA_IDS);
  for (const id of DOGFOOD_INVARIANT_IDS) {
    assert.ok(
      allMapped.has(id),
      `Orphan invariant not mapped in DOGFOOD_AREAS: ${id}`,
    );
  }
  // And every area only references valid registered invariants
  for (const area of DOGFOOD_AREAS) {
    for (const invId of area.invariants) {
      assert.ok(
        DOGFOOD_INVARIANT_IDS.includes(invId),
        `Area "${area.id}" references unknown invariant "${invId}"`,
      );
    }
  }

  // Deduplication, comma splitting, and validation
  assert.deepEqual(
    resolveDogfoodAreas(["shortlisted,applications", "schedule", "shortlisted", "job-sites"]),
    ["shortlisted", "applications", "schedule", "job-sites"],
  );
  assert.throws(() => resolveDogfoodAreas("nonexistent-area"), /Unknown --area/);
  assert.throws(() => resolveDogfoodAreas(" , "), /requires at least one/);

  // Default preset selection
  assert.equal(resolveDefaultPresetForAreas(["onboarding"]), "fresh-start");
  assert.equal(resolveDefaultPresetForAreas(["needs-you"]), "needs-you-storm");
  assert.equal(resolveDefaultPresetForAreas(["shortlisted"]), "scale");
  assert.equal(resolveDefaultPresetForAreas(["schedule"]), "scale");
  assert.equal(resolveDefaultPresetForAreas(["settings"]), "quick");
  assert.equal(resolveDefaultPresetForAreas(["settings", "shortlisted"]), "scale");

  // --list-areas formatter lists all 13 areas
  const listText = formatDogfoodAreasList();
  assert.match(listText, /13 total/);
  for (const id of DOGFOOD_AREA_IDS) {
    assert.ok(listText.includes(id), `formatDogfoodAreasList missing ${id}`);
  }
});

test("parseDogfoodArgs supports --area, --list-areas, --no-video, --replica-delay-ms, --load-seconds, --no-onboarding and removes implicit --video mode switch", () => {
  // Targeted --area run: dedup, default video=true, default loadSeconds=15, default preset from area
  const targeted = parseDogfoodArgs([
    "--area",
    "shortlisted,applications",
    "--area",
    "shortlisted",
  ]);
  assert.equal(targeted.mode, "targeted");
  assert.equal(targeted.scope, "targeted");
  assert.deepEqual(targeted.areas, ["shortlisted", "applications"]);
  assert.equal(targeted.video, true);
  assert.equal(targeted.loadSeconds, 15);
  assert.equal(targeted.replicaDelayMs, 120);
  assert.equal(targeted.preset, "scale");

  // --full defaults video=true and includes all 13 areas on synthetic runs
  const fullSynth = parseDogfoodArgs(["--full"]);
  assert.equal(fullSynth.mode, "full");
  assert.equal(fullSynth.scope, "full");
  assert.equal(fullSynth.video, true);
  assert.equal(fullSynth.areas.length, 13);
  assert.ok(fullSynth.areas.includes("schedule"));
  assert.ok(fullSynth.areas.includes("onboarding"));

  // --full --no-onboarding skips onboarding sub-session
  const fullNoOnboarding = parseDogfoodArgs(["--full", "--no-onboarding"]);
  assert.equal(fullNoOnboarding.noOnboarding, true);
  assert.equal(fullNoOnboarding.areas.length, 12);
  assert.equal(fullNoOnboarding.areas.includes("onboarding"), false);

  // --full --no-video opts out of video
  const fullNoVideo = parseDogfoodArgs(["--full", "--no-video"]);
  assert.equal(fullNoVideo.mode, "full");
  assert.equal(fullNoVideo.video, false);

  // --quick defaults video=false, AND `--video` no longer silently switches mode to full!
  const quickDefault = parseDogfoodArgs(["--quick"]);
  assert.equal(quickDefault.mode, "quick");
  assert.equal(quickDefault.video, false);

  const videoOnly = parseDogfoodArgs(["--video"]);
  assert.equal(videoOnly.mode, "quick");
  assert.equal(videoOnly.video, true);

  // --list-areas parses cleanly
  const listAreas = parseDogfoodArgs(["--list-areas"]);
  assert.equal(listAreas.listAreas, true);

  // Custom --replica-delay-ms and --load-seconds
  const tuned = parseDogfoodArgs([
    "--area=find-jobs",
    "--preset=daily-run",
    "--replica-delay-ms=250",
    "--load-seconds=22",
    "--no-video",
  ]);
  assert.equal(tuned.preset, "daily-run");
  assert.equal(tuned.replicaDelayMs, 250);
  assert.equal(tuned.loadSeconds, 22);
  assert.equal(tuned.video, false);

  // Rejections before Electron launch
  assert.throws(
    () => parseDogfoodArgs(["--area", "bogus"]),
    /Unknown --area/,
  );
  assert.throws(
    () => parseDogfoodArgs(["--area", "shortlisted", "--full"]),
    /Cannot combine --area with --full or --quick/,
  );
  assert.throws(
    () => parseDogfoodArgs(["--area", "shortlisted", "--quick"]),
    /Cannot combine --area with --full or --quick/,
  );
  assert.throws(
    () => parseDogfoodArgs(["--area", "onboarding", "--data", "/tmp/profile"]),
    /--area onboarding cannot be combined with --data/,
  );
  assert.throws(
    () => parseDogfoodArgs(["--video", "--no-video"]),
    /Cannot combine --video and --no-video/,
  );
});

test("reconcileVerdictGates reconciles 100% of registered invariants and computeInstallEligibility enforces strict full-video-clean rules", () => {
  // Full run with liveAi=false emits gate_e_resume_copy_audit as optional UNEXERCISED (live_ai_not_enabled)
  const executedFull = DOGFOOD_INVARIANTS.filter(
    (m) => m.id !== "gate_e_resume_copy_audit",
  ).map((m) => ({
    id: m.id,
    bugRef: m.bugRef,
    gate: m.gate,
    status: "PASS",
    pass: true,
    required: true,
    detail: "ok",
  }));
  const fullRec = reconcileVerdictGates({
    executedGates: executedFull,
    mode: "full",
    areas: DOGFOOD_AREA_IDS,
    liveAi: false,
    videoIncluded: true,
  });
  assert.equal(fullRec.registeredInvariantCount, 41);
  assert.equal(fullRec.inScopeInvariantCount, 41);
  assert.equal(fullRec.gates.length, 41);
  assert.equal(fullRec.outOfScopeInvariants.length, 0);
  const gateE = fullRec.gates.find((g) => g.id === "gate_e_resume_copy_audit");
  assert.equal(gateE?.status, "UNEXERCISED");
  assert.equal(gateE?.required, false);
  assert.equal(gateE?.reason, "live_ai_not_enabled");

  // Targeted run separates in-scope vs SKIPPED_OUT_OF_SCOPE cleanly so totals reconcile
  const onboardingScope = getInScopeInvariantIds(["onboarding"]);
  const executedOnboarding = [...onboardingScope].map((id) => ({
    id,
    status: "PASS",
    pass: true,
    required: true,
    detail: "ok",
  }));
  const targetedRec = reconcileVerdictGates({
    executedGates: executedOnboarding,
    mode: "targeted",
    areas: ["onboarding"],
    liveAi: false,
    videoIncluded: false,
  });
  assert.equal(
    targetedRec.inScopeInvariantCount + targetedRec.outOfScopeInvariants.length,
    targetedRec.registeredInvariantCount,
  );
  assert.equal(targetedRec.inScopeInvariantCount, onboardingScope.size);
  assert.ok(
    targetedRec.outOfScopeInvariants.every(
      (entry) => entry.status === "SKIPPED_OUT_OF_SCOPE",
    ),
  );

  // computeInstallEligibility strict matrix
  assert.equal(
    computeInstallEligibility({
      mode: "full",
      scope: "full",
      passed: true,
      dirty: false,
      allAreasCovered: true,
      videoIncluded: true,
    }),
    true,
  );
  assert.equal(
    computeInstallEligibility({
      mode: "targeted",
      scope: "targeted",
      passed: true,
      dirty: false,
      allAreasCovered: false,
      videoIncluded: true,
    }),
    false,
  );
  assert.equal(
    computeInstallEligibility({
      mode: "full",
      scope: "full",
      passed: true,
      dirty: false,
      allAreasCovered: true,
      videoIncluded: false,
    }),
    false,
  );
  assert.equal(
    computeInstallEligibility({
      mode: "full",
      scope: "full",
      passed: true,
      dirty: true,
      allAreasCovered: true,
      videoIncluded: true,
    }),
    false,
  );
  assert.equal(
    computeInstallEligibility({
      mode: "quick",
      scope: "quick",
      passed: true,
      dirty: false,
      allAreasCovered: false,
      videoIncluded: false,
    }),
    false,
  );
});

test("scanForRawDevText catches snake_case enum tokens and .env.local leaks while ignoring URLs, emails, and filenames", () => {
  const enumLeak = scanForRawDevText("Employment: fulltime_permanent • Schedule: part_time • Type: contract_only");
  assert.ok(
    enumLeak.some((h) => h.rule === "raw_snake_case_enum" && h.excerpt.includes("fulltime_permanent")),
    `Expected raw_snake_case_enum hit for fulltime_permanent, got ${JSON.stringify(enumLeak)}`,
  );
  assert.ok(
    enumLeak.some((h) => h.rule === "raw_snake_case_enum" && h.excerpt.includes("part_time")),
  );
  assert.ok(
    enumLeak.some((h) => h.rule === "raw_snake_case_enum" && h.excerpt.includes("contract_only")),
  );

  const envLeak = scanForRawDevText("Configure your key in .env.local before continuing");
  assert.ok(
    envLeak.some((h) => h.rule === "dev_env_file_leak" && h.excerpt.includes(".env.local")),
    `Expected dev_env_file_leak hit, got ${JSON.stringify(envLeak)}`,
  );

  // Clean human UI copy with URLs, emails, and attachment filenames must NOT false-positive
  const clean = scanForRawDevText(
    "Full-time permanent role at Aurora Systems. Contact jane_doe@aurora.example or see https://jobs.example.com/staff_eng_role and attached my_resume_v2.pdf",
  );
  assert.deepEqual(clean, []);
});

test("WCAG AA contrast math detects yellow-on-yellow / amber-on-amber low-contrast text and passes crisp text", () => {
  // Crisp dark ink on warm light surface: strong contrast (> 12:1)
  const darkInk = parseCssColor("rgb(24, 24, 27)");
  const paperBg = parseCssColor("rgb(250, 249, 246)");
  assert.ok(computeContrastRatio(darkInk, paperBg) >= 12);

  // Yellow/amber text on pale yellow alert surface: FAILS WCAG AA (< 4.5:1)
  const amberText = parseCssColor("rgb(217, 179, 52)");
  const amberBanner = compositeOverOpaque(
    parseCssColor("rgba(245, 198, 49, 0.28)"),
    parseCssColor("rgb(255, 255, 255)"),
  );
  const badRatio = computeContrastRatio(amberText, amberBanner);
  assert.ok(
    badRatio < 4.5,
    `Expected amber-on-amber contrast < 4.5, got ${badRatio}`,
  );

  // Dark-mode crisp light text on dark surface passes
  const lightText = parseCssColor("rgb(244, 244, 245)");
  const darkSurface = parseCssColor("rgb(24, 24, 27)");
  assert.ok(computeContrastRatio(lightText, darkSurface) >= 12);
});

test("renderCouncilBriefMarkdown produces a blind 7-point (35-pt) rubric prompt with screen-truth-summary and zero diff hints", () => {
  const md = renderCouncilBriefMarkdown({
    verdict: {
      sha: "abcdef1234567890",
      mode: "targeted",
      scope: "targeted",
      areas: ["shortlisted", "live-assistant"],
      platform: "darwin",
      dataKind: "synthetic_scale",
      preset: "scale",
      passed: true,
    },
    manifest: {
      screenshots: [
        {
          id: "evidence-shortlisted-1280x720",
          area: "shortlisted",
          screen: "Shortlisted",
          viewport: "1280x720",
          theme: "light",
          relativePath: "screenshots/evidence-shortlisted-1280x720.png",
          visualTelemetry: { warningSurfaceCount: 1, chromeHeightPct: 24 },
        },
      ],
      clips: [
        {
          id: "smoothness-10s-30fps",
          mp4RelativePath: "clips/smoothness-10s-30fps.mp4",
          frames: 240,
          maxGapMs: 66,
          stutterPct: 0.4,
          wheelTransport: "cdp",
        },
      ],
      pdfs: [],
    },
    screenTruthSummary: {
      ok: true,
      checkedEquations: ["needs_you_coherence", "home_apply_working_coherence"],
      missingObservations: [],
      issues: [],
      sqlite: { activeInFlight: 0, bulkApplyReadyApprovedCount: 3 },
      screens: {
        header: { needsYouBadge: 2 },
        home: { applyWorking: 2, applyWorkingDisplayed: 0, readyToApply: 3 },
        needsYou: { workbenchCount: 2, authoritativeCount: 2 },
        shortlistedApproved: { bulkReadyCount: 3 },
      },
    },
  });

  assert.match(md, /Blind Visual & UX Craft Council Brief/);
  assert.match(md, /7-Point Visual & UX Craft Council Rubric \(35 Points Total\)/);
  assert.match(md, /screen-truth-summary\.json/);
  assert.match(md, /abcdef1234567890/);
  assert.match(md, /Color restraint & semantic calm/);
  assert.match(md, /Toolbar hierarchy & control parity/);
  assert.match(md, /Density, whitespace & layout balance/);
  assert.match(md, /Copy honesty & zero developer leaks/);
  assert.match(md, /Dark-mode parity/);
  assert.match(md, /Motion continuity & live responsiveness/);
  assert.match(md, /State & copy coherence/);
  assert.match(md, /state_and_copy_coherence/);
  assert.match(md, /evidence-shortlisted-1280x720\.png/);
  assert.match(md, /smoothness-10s-30fps\.mp4/);
  assert.match(md, /coordinat.*Vigan/i);
  assert.match(md, /docs\/UI_DESIGN_RULES\.md/);
  assert.match(md, /T1–T4/);
  assert.match(md, /K1–K4/);
  assert.match(md, /S1–S6/);
  assert.match(md, /D1–D4/);
  assert.match(md, /C1–C4/);
  assert.match(md, /X1–X2/);
});

test("evaluateAuditOutcome never silently passes on evaluation errors or zero exercised screens", () => {
  assert.deepEqual(
    evaluateAuditOutcome({
      screensChecked: ["Shortlisted"],
      evalErrors: [{ screen: "Settings", error: "Execution context was destroyed" }],
      findingsCount: 0,
    }),
    { status: "HARNESS_ERROR", reason: "evaluate_error" },
  );
  assert.deepEqual(
    evaluateAuditOutcome({
      screensChecked: [],
      evalErrors: [],
      findingsCount: 0,
    }),
    { status: "UNEXERCISED", reason: "no_targets_exercised" },
  );
  assert.deepEqual(
    evaluateAuditOutcome({
      screensChecked: ["Shortlisted"],
      evalErrors: [],
      findingsCount: 2,
    }),
    { status: "FAIL", reason: "violations_detected" },
  );
  assert.deepEqual(
    evaluateAuditOutcome({
      screensChecked: ["Shortlisted"],
      evalErrors: [],
      findingsCount: 0,
    }),
    { status: "PASS", reason: "ok" },
  );
});

test("evaluateTitleTruncationSnapshot enforces D1–D3 anti-truncation and T1 >= 12px floor", () => {
  const clean = evaluateTitleTruncationSnapshot(
    {
      detailHeadings: [
        {
          text: "Frontend Desktop Engineer — Cross-Platform Electron & TypeScript Core",
          scrollWidth: 420,
          clientWidth: 420,
          scrollHeight: 48,
          clientHeight: 48,
          lineCount: 2,
        },
      ],
      detailCompanies: [
        {
          text: "Tether Operations Limited · Remote (Europe)",
          scrollWidth: 320,
          clientWidth: 320,
          longestTokenExceedsContainer: false,
        },
      ],
      resumeActionRow: { height: 32, width: 420 },
      listSummaryControls: [
        { text: "Show all 40", width: 84, scrollWidth: 84, clientWidth: 84 },
      ],
      listRowTitles: [
        {
          rowId: "1",
          text: "Frontend Desktop Engineer — Cross-Platform Electron & TypeScript Core",
          textLength: 69,
          width: 260,
          paneWidth: 380,
          isFlexGrow: true,
          clippedX: false,
        },
      ],
      smallTextNodes: [],
    },
    { screenName: "Shortlisted", viewportWidth: 1280 },
  );
  assert.deepEqual(clean, []);

  const broken = evaluateTitleTruncationSnapshot(
    {
      detailHeadings: [
        {
          text: "Frontend Desktop Engineer — Cross-Platform Electron & TypeScript Core",
          scrollWidth: 510,
          clientWidth: 360,
          scrollHeight: 24,
          clientHeight: 24,
          lineCount: 1,
        },
      ],
      detailCompanies: [
        {
          text: "Tether Operations Limited",
          scrollWidth: 260,
          clientWidth: 180,
          longestTokenExceedsContainer: false,
        },
      ],
      resumeActionRow: { height: 70, width: 420 },
      listSummaryControls: [
        { text: "Show all 40", width: 50, scrollWidth: 88, clientWidth: 50 },
      ],
      listRowTitles: [
        {
          rowId: "1",
          text: "Frontend Desktop Engineer — Cross-Platform Electron & TypeScript Core",
          textLength: 69,
          width: 165,
          paneWidth: 360,
          isFlexGrow: true,
          clippedX: true,
        },
      ],
      smallTextNodes: [{ tag: "span", text: "tiny badge", fontSizePx: 9 }],
    },
    { screenName: "Shortlisted", viewportWidth: 1280 },
  );
  const kinds = new Set(broken.map((v) => v.kind));
  assert.ok(kinds.has("detail_title_truncated"));
  assert.ok(kinds.has("detail_company_truncated"));
  assert.ok(kinds.has("shortlisted_actions_toolbar_wrapped"));
  assert.ok(kinds.has("list_summary_control_clipped"));
  assert.ok(kinds.has("list_row_title_too_narrow"));
  assert.ok(kinds.has("sub_12px_ui_text"));
});

test("isWarmAmberTone, clusterVerticalRows, and evaluateSurfaceCalmSnapshot enforce C1–C4 calm-surface rules", () => {
  // Light & dark warning tokens register as warm amber; neutral paper/charcoal do not
  assert.equal(isWarmAmberTone("rgb(248, 237, 213)"), true); // #f8edd5 light warning-surface
  assert.equal(isWarmAmberTone("rgb(138, 90, 0)"), true); // #8a5a00 light warning-text
  assert.equal(isWarmAmberTone("rgb(46, 36, 22)"), true); // #2e2416 dark warning-surface
  assert.equal(isWarmAmberTone("rgb(226, 168, 75)"), true); // #e2a84b dark warning-text
  assert.equal(isWarmAmberTone("rgb(251, 250, 247)"), false); // #fbfaf7 neutral card
  assert.equal(isWarmAmberTone("rgb(28, 27, 25)"), false); // #1c1b19 dark neutral card
  assert.equal(isWarmAmberTone("rgb(29, 28, 26)"), false); // #1d1c1a ink foreground
  assert.equal(isWarmAmberTone("rgb(236, 233, 228)"), false); // #ece9e4 dark foreground

  assert.equal(clusterVerticalRows([100, 102, 140, 141]).length, 2);
  assert.equal(clusterVerticalRows([100, 140, 180]).length, 3);

  // Calm neutral notice passes (including anti-gaming requireVisibleNotice)
  const calm = evaluateSurfaceCalmSnapshot(
    {
      primaryCtasByRegion: [{ region: "resume-pane", buttons: ["Approve"] }],
      toolbarGroups: [{ label: "resume-toolbar", tops: [100, 100, 138, 138] }],
      wideBannerCandidates: [
        {
          width: 480,
          height: 40,
          bg: { r: 251, g: 250, b: 247, a: 1 },
          fg: { r: 29, g: 28, b: 26, a: 1 },
          text: "Needs review before applying",
        },
        // Compact pill (< 240px) is allowed to keep warning surface + text
        {
          width: 90,
          height: 24,
          bg: { r: 248, g: 237, b: 213, a: 1 },
          fg: { r: 138, g: 90, b: 0, a: 1 },
          text: "Needs you",
        },
      ],
      visibleNoticeCount: 2,
    },
    { screenName: "Shortlisted", requireVisibleNotice: true },
  );
  assert.deepEqual(calm, []);

  // Violations: 2 primary CTAs, 3 toolbar rows, wide yellow-on-yellow banner, missing expected notice
  const noisy = evaluateSurfaceCalmSnapshot(
    {
      primaryCtasByRegion: [
        { region: "resume-pane", buttons: ["Approve", "Apply now"] },
      ],
      toolbarGroups: [{ label: "resume-toolbar", tops: [100, 140, 182] }],
      wideBannerCandidates: [
        {
          width: 520,
          height: 44,
          bg: { r: 248, g: 237, b: 213, a: 1 },
          fg: { r: 138, g: 90, b: 0, a: 1 },
          text: "Yellow-on-yellow warning banner",
        },
      ],
      visibleNoticeCount: 0,
    },
    { screenName: "Shortlisted", requireVisibleNotice: true },
  );
  const noisyKinds = new Set(noisy.map((v) => v.kind));
  assert.ok(noisyKinds.has("multiple_primary_ctas_in_region"));
  assert.ok(noisyKinds.has("toolbar_exceeds_two_rows"));
  assert.ok(noisyKinds.has("wide_yellow_on_yellow_banner"));
  assert.ok(noisyKinds.has("missing_expected_notice_text"));
});

test("findOverlappingControls and auditControlGeometryAndDividers catch physical sibling control overlaps without false positives", () => {
  // Real Home + Assistant-open regression: 22x6px overlap between sibling buttons
  const controls = [
    {
      id: 1,
      label: "button(Location restriction (396))",
      left: 320,
      top: 410,
      right: 510,
      bottom: 442,
      surfaceId: "main",
      ancestorIds: [],
    },
    {
      id: 2,
      label: "button(Open location restriction →)",
      left: 488,
      top: 436,
      right: 680,
      bottom: 468,
      surfaceId: "main",
      ancestorIds: [],
    },
    // Touching by 1px only (< 2px threshold) MUST NOT fail
    {
      id: 3,
      label: "button(Adjacent clean)",
      left: 679,
      top: 436,
      right: 760,
      bottom: 468,
      surfaceId: "main",
      ancestorIds: [],
    },
    // Ancestor/descendant pair MUST NOT fail
    {
      id: 4,
      label: "button(Child inside button 1)",
      left: 340,
      top: 414,
      right: 380,
      bottom: 438,
      surfaceId: "main",
      ancestorIds: [1],
    },
    // Different surface/z-layer (e.g. z-10 quick-action over full-row SelectableRow) MUST NOT fail
    {
      id: 5,
      label: "button(Mark no reply)",
      left: 330,
      top: 414,
      right: 450,
      bottom: 438,
      surfaceId: "main>z10#1",
      ancestorIds: [],
    },
  ];

  const overlaps = findOverlappingControls(controls, {
    screenName: "Home:AssistantOpen",
  });
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0].kind, "control_overlap");
  assert.equal(overlaps[0].rule, "K2/S1");
  assert.equal(overlaps[0].overlapWidthPx, 22);
  assert.equal(overlaps[0].overlapHeightPx, 6);
  assert.equal(overlaps[0].overlapAreaPx, 132);

  const agg = auditControlGeometryAndDividers(
    { controls, rowmates: [], smallTargets: [], choiceCards: [], dividers: [] },
    { screenName: "Home:AssistantOpen" },
  );
  assert.equal(agg.totalIssues, 1);
  assert.equal(agg.controlOverlaps.length, 1);
});

test("scanForRawDevText catches Activity drawer Playwright/ZodError/stack-frame leaks", () => {
  const activityLeaks = [
    "Job check failed: page.goto: net::ERR_BLOCKED_BY_CLIENT at https://boards.example.com/jobs",
    "Validation error: ZodError at payload.skills",
    "Unhandled rejection\n    at async runSearch (/app/dist/main.js:412:18)",
  ];
  for (const sample of activityLeaks) {
    assert.ok(
      scanForRawDevText(sample).length > 0,
      `Expected raw dev text hit for: ${sample}`,
    );
  }
  assert.deepEqual(
    scanForRawDevText("Checked 12 sites at Aurora (Remote) with 0 issues."),
    [],
  );
});

test("evaluateSurfaceCalmSnapshot enforces C3 stacked status bars, C2 amber prose, X1 unselected border contrast, and D2/T4 orphan middle-dots", () => {
  // Clean case: 1 status bar per region, short amber status, >= 3.0 border contrast, clean list row lines
  const clean = evaluateSurfaceCalmSnapshot(
    {
      stackedStatusBarsByRegion: [
        {
          region: "list-pane",
          bars: [
            { width: 340, containerWidth: 380, height: 40, text: "1 notice in list pane" },
          ],
        },
        {
          region: "resume-pane",
          bars: [
            { width: 520, containerWidth: 640, height: 40, text: "1 notice in detail pane" },
          ],
        },
      ],
      amberProseCandidates: [
        {
          text: "Short 1-line warning hint.",
          textLength: 26,
          height: 20,
          fg: { r: 138, g: 90, b: 0, a: 1 },
          matchesWarningToken: true,
        },
      ],
      borderedControlCandidates: [
        // Unselected chip with `--control-border` (#857f75) on light `--card` (#fbfaf7): >= 3.0:1 PASS
        {
          label: "All",
          selected: false,
          borderColor: { r: 133, g: 127, b: 117, a: 1 },
          bg: { r: 251, g: 250, b: 247, a: 1 },
          parentBg: { r: 251, g: 250, b: 247, a: 1 },
        },
        // Selected chip skipped even with soft active border
        {
          label: "Applying",
          selected: true,
          borderColor: { r: 31, g: 106, b: 94, a: 0.55 },
          bg: { r: 230, g: 242, b: 239, a: 1 },
          parentBg: { r: 251, g: 250, b: 247, a: 1 },
        },
      ],
      listRowLines: [
        { rowId: "job-1", lines: ["Staff Engineer", "Aurora Systems · Remote", "88 •••• · Today"] },
      ],
    },
    { screenName: "Applications" },
  );
  assert.deepEqual(clean, []);

  // Violation case: 2 stacked bars in same region, multi-line amber prose, 1.30:1 border, orphan trailing `·`
  const violations = evaluateSurfaceCalmSnapshot(
    {
      stackedStatusBarsByRegion: [
        {
          region: "main",
          bars: [
            { width: 900, containerWidth: 1000, height: 42, text: "First full-width status bar" },
            { width: 900, containerWidth: 1000, height: 44, text: "Second stacked full-width status bar" },
          ],
        },
      ],
      amberProseCandidates: [
        {
          text: "Aggressive tailoring allows the model to rewrite resume bullets aggressively across sections and requires manual review before every application.",
          textLength: 145,
          height: 54,
          fg: { r: 138, g: 90, b: 0, a: 1 },
          matchesWarningToken: true,
        },
      ],
      borderedControlCandidates: [
        // Dark `--surface-panel-border` (#35322e) on dark `--card` (#1c1b19): ~1.30:1 FAIL!
        {
          label: "Assessment",
          selected: false,
          borderColor: { r: 53, g: 50, b: 46, a: 1 },
          bg: { r: 28, g: 27, b: 25, a: 1 },
          parentBg: { r: 28, g: 27, b: 25, a: 1 },
        },
      ],
      listRowLines: [
        { rowId: "job-2", lines: ["Staff Engineer", "88 •••• ·"] },
      ],
    },
    { screenName: "Applications" },
  );
  const kinds = new Set(violations.map((v) => v.kind));
  assert.ok(kinds.has("stacked_status_bars"));
  assert.ok(kinds.has("multiline_amber_body_prose"));
  assert.ok(kinds.has("low_contrast_control_border"));
  assert.ok(kinds.has("orphan_trailing_middle_dot"));
});

test("findOrphanWarningDots and evaluateSurfaceCalmSnapshot catch orphaned warning dots without false positives (C2)", () => {
  // Legitimate paired dots, non-warning dots, and non-dot shapes MUST pass
  const clean = findOrphanWarningDots(
    [
      {
        width: 6,
        height: 6,
        isCircular: true,
        bg: { r: 138, g: 90, b: 0, a: 1 }, // light --warning-text
        matchesWarningToken: true,
        visibleTextSiblingCount: 1,
        hasVisibleTextSibling: true,
        nextSiblingFitNone: false,
        parentTag: "div",
        context: "Last search stopped with 2 issues",
      },
      {
        width: 8,
        height: 8,
        isCircular: true,
        bg: { r: 31, g: 106, b: 94, a: 1 }, // primary pine dot (not amber)
        matchesWarningToken: false,
        visibleTextSiblingCount: 0,
        hasVisibleTextSibling: false,
        nextSiblingFitNone: false,
        parentTag: "span",
        context: "",
      },
      {
        width: 24,
        height: 6,
        isCircular: false,
        bg: { r: 226, g: 168, b: 75, a: 1 }, // progress bar segment (> 10px, not a circular dot)
        matchesWarningToken: true,
        visibleTextSiblingCount: 0,
        hasVisibleTextSibling: false,
        nextSiblingFitNone: false,
        parentTag: "div",
        context: "",
      },
    ],
    { screenName: "Find jobs" },
  );
  assert.deepEqual(clean, []);

  // Orphaned light & dark warning dots (including collapsed <FitText data-fit-none>) MUST fail
  const orphanCandidates = [
    {
      width: 6,
      height: 6,
      isCircular: true,
      bg: { r: 138, g: 90, b: 0, a: 1 },
      matchesWarningToken: true,
      visibleTextSiblingCount: 0,
      hasVisibleTextSibling: false,
      nextSiblingFitNone: true,
      parentTag: "div",
      context: "Search",
    },
    {
      width: 6,
      height: 6,
      isCircular: true,
      bg: { r: 226, g: 168, b: 75, a: 1 }, // dark --warning-text warm amber
      matchesWarningToken: false,
      visibleTextSiblingCount: 0,
      hasVisibleTextSibling: false,
      nextSiblingFitNone: false,
      parentTag: "span",
      context: "",
    },
  ];
  const directViolations = findOrphanWarningDots(orphanCandidates, {
    screenName: "Find jobs",
  });
  assert.equal(directViolations.length, 2);
  assert.equal(directViolations[0].rule, "C2");
  assert.equal(directViolations[0].kind, "orphan_warning_dot");
  assert.equal(directViolations[0].nextSiblingFitNone, true);
  assert.equal(directViolations[1].kind, "orphan_warning_dot");

  // Also wired into evaluateSurfaceCalmSnapshot
  const viaCalm = evaluateSurfaceCalmSnapshot(
    { warningDotCandidates: orphanCandidates },
    { screenName: "Find jobs" },
  );
  assert.equal(
    viaCalm.filter((v) => v.kind === "orphan_warning_dot").length,
    2,
  );
});

test("computeTrailingScrollVoid ignores non-scrollable empty screens while catching genuine scrollable blank voids", () => {
  // Empty Needs you on Windows: scrollHeight === clientHeight (752px), content ends at 217px -> scrollablePx=0 -> voidPx=0
  const emptyNonScrollable = computeTrailingScrollVoid({
    scrollHeight: 752,
    clientHeight: 752,
    maxVisibleDescendantBottom: 217,
  });
  assert.equal(emptyNonScrollable.scrollablePx, 0);
  assert.equal(emptyNonScrollable.voidPx, 0);
  assert.equal(emptyNonScrollable.ok, true);

  // Genuine phantom trailing scroll void on Home (e.g., hidden kept-route inflating scrollHeight to 2400px)
  const phantomVoid = computeTrailingScrollVoid({
    scrollHeight: 2400,
    clientHeight: 720,
    maxVisibleDescendantBottom: 1400,
  });
  assert.equal(phantomVoid.scrollablePx, 1680);
  assert.equal(phantomVoid.voidPx, 1000);
  assert.equal(phantomVoid.ok, false);

  // Healthy scrollable screen with normal 73px bottom breathing room
  const healthyScrollable = computeTrailingScrollVoid({
    scrollHeight: 1502,
    clientHeight: 672,
    maxVisibleDescendantBottom: 1429,
  });
  assert.equal(healthyScrollable.scrollablePx, 830);
  assert.equal(healthyScrollable.voidPx, 73);
  assert.equal(healthyScrollable.ok, true);
});

test("findWindowedRowPackingIssues ignores offscreen pinned active row while catching visible packing gaps", () => {
  // Pinned activeIndex=0 row at y=0 (offscreen above scrolled viewport 1000..1500)
  // alongside tightly packed visible rows 15, 16, 17 -> 0 packing issues!
  const withPinnedOffscreen = findWindowedRowPackingIssues([
    {
      pane: "Find jobs",
      parentKey: "Find jobs:p1",
      rowId: "11000",
      index: 0,
      isPinnedOffscreen: true,
      top: 0,
      bottom: 91,
      height: 91,
      clipTop: 1000,
      clipBottom: 1500,
    },
    {
      pane: "Find jobs",
      parentKey: "Find jobs:p1",
      rowId: "12354",
      index: 15,
      isPinnedOffscreen: false,
      top: 1027.5,
      bottom: 1118.5,
      height: 91,
      clipTop: 1000,
      clipBottom: 1500,
    },
    {
      pane: "Find jobs",
      parentKey: "Find jobs:p1",
      rowId: "12355",
      index: 16,
      isPinnedOffscreen: false,
      top: 1118.5,
      bottom: 1209.5,
      height: 91,
      clipTop: 1000,
      clipBottom: 1500,
    },
  ]);
  assert.equal(withPinnedOffscreen.length, 0);

  // Real consecutive row gap inside visible viewport -> MUST FAIL
  const realConsecutiveGap = findWindowedRowPackingIssues([
    {
      pane: "Find jobs",
      parentKey: "Find jobs:p1",
      rowId: "12354",
      index: 15,
      isPinnedOffscreen: false,
      top: 1027.5,
      bottom: 1118.5,
      height: 91,
      clipTop: 1000,
      clipBottom: 1500,
    },
    {
      pane: "Find jobs",
      parentKey: "Find jobs:p1",
      rowId: "12355",
      index: 16,
      isPinnedOffscreen: false,
      top: 1132.5,
      bottom: 1223.5,
      height: 91,
      clipTop: 1000,
      clipBottom: 1500,
    },
  ]);
  assert.equal(realConsecutiveGap.length, 1);
  assert.equal(realConsecutiveGap[0].gapPx, 14);

  // Missing row inside the visible viewport (index 15 -> 17 both visible) -> MUST FAIL
  const missingVisibleRow = findWindowedRowPackingIssues([
    {
      pane: "Find jobs",
      parentKey: "Find jobs:p1",
      rowId: "12354",
      index: 15,
      isPinnedOffscreen: false,
      top: 1027.5,
      bottom: 1118.5,
      height: 91,
      clipTop: 1000,
      clipBottom: 1500,
    },
    {
      pane: "Find jobs",
      parentKey: "Find jobs:p1",
      rowId: "12356",
      index: 17,
      isPinnedOffscreen: false,
      top: 1209.5,
      bottom: 1300.5,
      height: 91,
      clipTop: 1000,
      clipBottom: 1500,
    },
  ]);
  assert.equal(missingVisibleRow.length, 1);
  assert.equal(missingVisibleRow[0].gapPx, 91);
});

test("shouldSkipEmptySmoothnessPane skips static non-scrollable panes and keeps scrollable panes", () => {
  assert.equal(shouldSkipEmptySmoothnessPane(null), true);
  assert.equal(
    shouldSkipEmptySmoothnessPane({ found: false, maxScrollTop: 0 }),
    true,
  );
  assert.equal(
    shouldSkipEmptySmoothnessPane({ found: true, maxScrollTop: 0 }),
    true,
  );
  assert.equal(
    shouldSkipEmptySmoothnessPane({ found: true, maxScrollTop: 640 }),
    false,
  );
});

test("durable capability guards catch Needs you buried tasks, Applications detail overflow, Settings AI below fold, and Activity bottom clipping", () => {
  // 1) Needs you: open tasks buried below fold under completed history cards
  const buriedNeedsYou = evaluateNeedsYouFirstOpenTaskAboveFold({
    openTaskCount: 3,
    firstOpenTaskTopPx: 740,
    viewportHeight: 720,
  });
  assert.equal(buriedNeedsYou?.kind, "needs_you_open_tasks_below_fold");
  assert.equal(
    evaluateNeedsYouFirstOpenTaskAboveFold({
      openTaskCount: 3,
      firstOpenTaskTopPx: 210,
      viewportHeight: 720,
    }),
    null,
  );
  assert.equal(
    evaluateNeedsYouFirstOpenTaskAboveFold({
      openTaskCount: 0,
      firstOpenTaskTopPx: null,
      viewportHeight: 720,
    }),
    null,
  );

  // 2) Applications: detail prose / Submission record URL horizontal clipping
  const detailOverflow = evaluateDetailHorizontalOverflow([
    {
      screen: "Applications:Detail",
      tag: "p",
      scrollWidth: 680,
      clientWidth: 420,
      right: 1280,
      containerRight: 1240,
      excerpt: "https://job-boards.greenhouse.io/zonecompanysoftwareconsultingllc/jobs/550374",
    },
    {
      screen: "Applications:Detail",
      tag: "p",
      scrollWidth: 420,
      clientWidth: 420,
      right: 1220,
      containerRight: 1240,
      excerpt: "Cleanly wrapped note",
    },
  ]);
  assert.equal(detailOverflow.length, 1);
  assert.equal(detailOverflow[0].kind, "detail_horizontal_overflow");
  assert.equal(detailOverflow[0].overflowPx, 260);

  // 3) Settings > AI: unconfigured API key input pushed below 720px fold
  const buriedAiSetup = evaluateUnconfiguredAiSetupAboveFold({
    hasApiKey: false,
    apiKeyControlTopPx: 810,
    providerControlTopPx: 620,
    viewportHeight: 720,
  });
  assert.equal(buriedAiSetup?.kind, "settings_ai_setup_below_fold");
  assert.equal(
    evaluateUnconfiguredAiSetupAboveFold({
      hasApiKey: false,
      apiKeyControlTopPx: 540,
      providerControlTopPx: 320,
      viewportHeight: 720,
    }),
    null,
  );
  assert.equal(
    evaluateUnconfiguredAiSetupAboveFold({
      hasApiKey: true,
      apiKeyControlTopPx: 920,
      providerControlTopPx: 760,
      viewportHeight: 720,
    }),
    null,
  );

  // 4) Activity drawer bottom row clipped when scrolled to bottom
  const clippedActivity = evaluateActivityDrawerBottomClipping({
    panelBottom: 620,
    lastRowBottom: 642,
    viewportHeight: 720,
  });
  assert.equal(clippedActivity?.kind, "activity_drawer_bottom_clipped");
  assert.equal(
    evaluateActivityDrawerBottomClipping({
      panelBottom: 620,
      lastRowBottom: 604,
      viewportHeight: 720,
    }),
    null,
  );
});

test("Round 4 harness upgrades catch clipped placeholders, cross-screen count mismatches, and classify smoothness gaps", () => {
  // 1) Clipped input placeholder (`D2`)
  const clipped = evaluateTitleTruncationSnapshot(
    {
      inputPlaceholders: [
        { placeholder: "Company or role", innerWidth: 74, placeholderWidth: 96 },
        { placeholder: "Filter…", innerWidth: 74, placeholderWidth: 38 },
      ],
    },
    { screenName: "Applications", viewportWidth: 1280 },
  );
  assert.equal(clipped.length, 1);
  assert.equal(clipped[0].kind, "input_placeholder_clipped");
  assert.equal(clipped[0].rule, "D2");

  // 2) Cross-screen counts
  assert.deepEqual(
    evaluateCrossScreenCounts({
      headerNeedsYouBadge: 3,
      needsYouWorkbenchCount: 3,
      shortlistedTotal: 0,
      activityResumeWaitingCount: 0,
    }),
    [],
  );
  const badCounts = evaluateCrossScreenCounts({
    headerNeedsYouBadge: 48,
    needsYouWorkbenchCount: 45,
    shortlistedTotal: 0,
    activityResumeWaitingCount: 272,
  });
  assert.equal(badCounts.length, 2);
  assert.equal(badCounts[0].kind, "needs_you_badge_vs_workbench_mismatch");
  assert.equal(
    badCounts[1].kind,
    "orphaned_activity_resumes_when_shortlisted_empty",
  );

  // 3) Smoothness gap classification with input timestamps
  const frames = [
    { index: 0, tsMs: 1000, deltaMs: 0 },
    { index: 1, tsMs: 1017, deltaMs: 17 },
    { index: 2, tsMs: 1034, deltaMs: 17 },
    { index: 3, tsMs: 1290, deltaMs: 256 }, // aligns with nav_start at offset 40ms..260ms
    { index: 4, tsMs: 1310, deltaMs: 20 },
    { index: 5, tsMs: 1470, deltaMs: 160 }, // mid-scroll hitch at offset 310ms..470ms
  ];
  const inputs = [{ tsMs: 1050, offsetMs: 50, kind: "nav_start", screen: "Applications" }];
  const classified = classifySmoothnessGaps(frames, inputs, 1000);
  assert.equal(classified.transitionMaxGapMs, 256);
  assert.equal(classified.midScrollMaxGapMs, 160);
  assert.equal(classified.midScrollOver100msCount, 1);
});

test("Round 8 council harness upgrades catch blank detail frames, toggle drift, stray detail separators, bare Incomplete status, Settings right-edge drift, and historical PDF provenance", () => {
  // 1) Atomic detail header+body synchronization (`evaluateDetailAtomicFrames`)
  const atomicPass = evaluateDetailAtomicFrames(
    [
      { headerJobId: "101", bodyJobId: "101", bodyTextLen: 320, bodyEmpty: false },
      { headerJobId: "202", bodyJobId: "202", bodyTextLen: 28, bodyEmpty: false },
    ],
    { screenName: "Find jobs:row1->row2" },
  );
  assert.equal(atomicPass.ok, true);
  assert.equal(atomicPass.mismatches.length, 0);
  assert.equal(atomicPass.emptyBodyFrames.length, 0);

  const atomicFail = evaluateDetailAtomicFrames(
    [
      { headerJobId: "202", bodyJobId: "202", bodyTextLen: 0, bodyEmpty: true },
      { headerJobId: "202", bodyJobId: "101", bodyTextLen: 240, bodyEmpty: false },
    ],
    { screenName: "Find jobs:row1->row2" },
  );
  assert.equal(atomicFail.ok, false);
  assert.equal(atomicFail.emptyBodyFrames.length, 1);
  assert.equal(atomicFail.mismatches.length, 1);

  // 2) Stateful toolbar toggle horizontal stability (`evaluateToggleDriftPx`)
  const steadyToggle = evaluateToggleDriftPx(
    [
      { key: "query_input", left: 260, right: 620 },
      { key: "search_toggle_btn", left: 1120, right: 1248 },
    ],
    [
      { key: "query_input", left: 260, right: 620 },
      { key: "search_toggle_btn", left: 1120, right: 1248 },
    ],
    { label: "Search<->Stop", maxDriftPx: 2 },
  );
  assert.equal(steadyToggle.ok, true);
  assert.equal(steadyToggle.maxDriftPx, 0);

  const driftedToggle = evaluateToggleDriftPx(
    [{ key: "search_toggle_btn", left: 1136, right: 1248 }],
    [{ key: "search_toggle_btn", left: 1120, right: 1248 }],
    { label: "Search<->Stop", maxDriftPx: 2 },
  );
  assert.equal(driftedToggle.ok, false);
  assert.equal(driftedToggle.maxDriftPx, 16);

  // 3) Detail header stray leading "·" & bare "Incomplete" FitText status
  const trunc = evaluateTitleTruncationSnapshot(
    {
      detailStraySeparators: [{ text: "Long Employer Name · Remote" }],
      bareIncompleteStatuses: [{ text: "Incomplete" }],
    },
    { screenName: "Find jobs", viewportWidth: 1280 },
  );
  assert.equal(trunc.length, 2);
  assert.equal(trunc[0].kind, "detail_header_stray_leading_separator");
  assert.equal(trunc[1].kind, "search_status_bare_incomplete");

  // 4) Settings > Applying right-edge alignment aggregation
  const geom = auditControlGeometryAndDividers(
    {
      settingsAlignments: [{ section: "Settings > Applying", spreadPx: 68 }],
    },
    { screenName: "Settings:Applying" },
  );
  assert.equal(geom.totalIssues, 1);
  assert.equal(geom.settingsAlignments[0].spreadPx, 68);

  // 5) Council brief labels pre-existing historical PDFs honestly
  const brief = renderCouncilBriefMarkdown({
    verdict: { sha: "abc1234", passed: true, scope: "full", areas: ["shortlisted"] },
    pdfs: [
      {
        fileName: "resume-01.pdf",
        pageCount: 2,
        fresh: false,
        source: "historical_db",
        modifiedAt: "2026-12-10T12:00:00.000Z",
      },
    ],
  });
  assert.match(brief, /historical DB file, modified 2026-12-10/);
  assert.match(brief, /source: "historical_db"/);
});

test("Round 9 harness upgrades: route-switch telemetry, tagged gap causes, tooltip hygiene, count-echo/honest-copy/dense-row evaluators, header badgeSignature, and historical PDF report notes", () => {
  // 1) evaluateRouteSwitchTelemetry
  const fastSwitches = evaluateRouteSwitchTelemetry([
    { route: "/job-finder/discovery", clickTsMs: 1000, paintTsMs: 1032, feedbackMs: 8 },
    { route: "/job-finder/applications", clickTsMs: 2000, paintTsMs: 2044, feedbackMs: 12 },
  ]);
  assert.equal(fastSwitches.ok, true);
  assert.equal(fastSwitches.maxClickToPaintMs, 44);
  assert.equal(fastSwitches.maxFeedbackMs, 12);

  const slowSwitches = evaluateRouteSwitchTelemetry([
    { route: "/job-finder/review-queue", clickTsMs: 3000, paintTsMs: 3220, feedbackMs: 85 },
  ]);
  assert.equal(slowSwitches.ok, false);
  const swKinds = new Set(slowSwitches.violations.map((v) => v.kind));
  assert.ok(swKinds.has("route_switch_click_to_paint_slow"));
  assert.ok(swKinds.has("route_switch_feedback_slow"));

  // 2) classifySmoothnessGaps cause tagging (route_switch, shortlisted_row_click, wheel_scroll, idle_before_click)
  const taggedFrames = [
    { index: 0, tsMs: 1000, deltaMs: 0 },
    { index: 1, tsMs: 1200, deltaMs: 200 }, // nav_start at offset 50ms -> route_switch
    { index: 2, tsMs: 1230, deltaMs: 30 },
    { index: 3, tsMs: 1410, deltaMs: 180 }, // inside scroll_start..scroll_end -> wheel_scroll
    { index: 4, tsMs: 1580, deltaMs: 170 }, // after scroll_end, no click -> idle_before_click
    { index: 5, tsMs: 1760, deltaMs: 180 }, // row_click at offset 600ms -> shortlisted_row_click
  ];
  const taggedInputs = [
    { tsMs: 1050, offsetMs: 50, kind: "nav_start", screen: "Applications" },
    { tsMs: 1220, offsetMs: 220, kind: "scroll_start", screen: "Applications" },
    { tsMs: 1420, offsetMs: 420, kind: "scroll_end", screen: "Applications" },
    { tsMs: 1620, offsetMs: 620, kind: "row_click", screen: "Shortlisted" },
  ];
  const taggedRes = classifySmoothnessGaps(taggedFrames, taggedInputs, 1000);
  const causesByFrame = Object.fromEntries(
    taggedRes.classifiedOver100ms.map((item) => [item.frameIndex, item.cause]),
  );
  assert.equal(causesByFrame[1], "route_switch");
  assert.equal(causesByFrame[3], "wheel_scroll");
  assert.equal(causesByFrame[4], "idle_before_click");
  assert.equal(causesByFrame[5], "shortlisted_row_click");

  // 3) evaluateTooltipHygieneSnapshot (D3/S4)
  assert.deepEqual(
    evaluateTooltipHygieneSnapshot(
      {
        dualTitleTriggers: [],
        liveTooltipProbes: [
          {
            triggerLabel: "Search",
            appeared: true,
            appearMs: 340,
            rect: { left: 820, top: 48, right: 980, bottom: 76 },
            viewportWidth: 1280,
            viewportHeight: 720,
          },
        ],
        orphanedTooltipCountAfterNav: 0,
      },
      { screenName: "Shell" },
    ),
    [],
  );
  const badTip = evaluateTooltipHygieneSnapshot(
    {
      dualTitleTriggers: [
        { tag: "button", label: "Browser", titleAttr: "Browser · Ready" },
      ],
      liveTooltipProbes: [
        {
          triggerLabel: "Needs you",
          appeared: true,
          appearMs: 650,
          rect: { left: 1180, top: 4, right: 1278, bottom: 32 },
          viewportWidth: 1280,
          viewportHeight: 720,
        },
      ],
      orphanedTooltipCountAfterNav: 1,
    },
    { screenName: "Shell" },
  );
  const tipKinds = new Set(badTip.map((v) => v.kind));
  assert.ok(tipKinds.has("dual_native_title_and_tooltip_trigger"));
  assert.ok(tipKinds.has("tooltip_appear_slow"));
  assert.ok(tipKinds.has("tooltip_viewport_margin_violation"));
  assert.ok(tipKinds.has("orphaned_tooltip_after_nav"));

  // 4) evaluateToolbarCountEchoes
  assert.deepEqual(
    evaluateToolbarCountEchoes(
      [{ label: "Applications", items: ["All 419", "Applying 12", "All stages"] }],
      { screenName: "Applications" },
    ),
    [],
  );
  const countEcho = evaluateToolbarCountEchoes(
    [{ label: "Applications", items: ["All 419", "All stages (419)", "Applying 12"] }],
    { screenName: "Applications" },
  );
  assert.equal(countEcho.length, 1);
  assert.equal(countEcho[0].kind, "duplicate_toolbar_count_echo");
  assert.equal(countEcho[0].count, 419);

  // 5) evaluateHonestSiteStatusCopy
  assert.deepEqual(
    evaluateHonestSiteStatusCopy(
      [{ screen: "Find jobs", text: "113 sites failed to respond · 2 sites need sign-in" }],
      { screenName: "Find jobs" },
    ),
    [],
  );
  const dishonestSite = evaluateHonestSiteStatusCopy(
    [{ screen: "Find jobs", text: "Search paused · 113 sites unread" }],
    { screenName: "Find jobs" },
  );
  assert.equal(dishonestSite.length, 1);
  assert.equal(dishonestSite[0].kind, "dishonest_unread_site_status");

  // 6) evaluateDenseActionRowBudget (Needs you uncertain-send rows at 1280px)
  assert.deepEqual(
    evaluateDenseActionRowBudget(
      [{ label: "Aurora Systems", actionButtonCount: 3, rowWidth: 1000, clusterWidth: 360 }],
      { screenName: "Needs you", viewportWidth: 1280 },
    ),
    [],
  );
  const crowdedRows = evaluateDenseActionRowBudget(
    [{ label: "Aurora Systems", actionButtonCount: 4, rowWidth: 1000, clusterWidth: 480 }],
    { screenName: "Needs you", viewportWidth: 1280 },
  );
  const crowdKinds = new Set(crowdedRows.map((v) => v.kind));
  assert.ok(crowdKinds.has("dense_action_row_too_many_buttons"));
  assert.ok(crowdKinds.has("dense_action_row_cluster_too_wide"));

  // 7) computeHeaderDriftPx strictly catches header shifts even when Activity badge appears/clears
  const badgeDrift = computeHeaderDriftPx([
    {
      route: "Resting:before_search",
      badgeSignature: "needs you:5",
      buttons: [
        { key: "search", left: 820, right: 900 },
        { key: "activity", left: 904, right: 990 },
      ],
    },
    {
      route: "Find jobs",
      badgeSignature: "activity:1|needs you:5",
      buttons: [
        { key: "search", left: 796, right: 876 },
        { key: "activity", left: 880, right: 990 },
      ],
    },
  ]);
  assert.equal(badgeDrift.maxDriftPx, 24);

  const cornerBadgeStable = computeHeaderDriftPx([
    {
      route: "Resting:before_search",
      badgeSignature: "needs you:5",
      buttons: [
        { key: "search", left: 820, right: 900 },
        { key: "activity", left: 904, right: 990 },
      ],
    },
    {
      route: "Find jobs",
      badgeSignature: "activity:1|needs you:5",
      buttons: [
        { key: "search", left: 820, right: 900 },
        { key: "activity", left: 904, right: 990 },
      ],
    },
  ]);
  assert.equal(cornerBadgeStable.maxDriftPx, 0);

  // 8) renderReportMarkdown surfaces historical pre-existing PDF findings cleanly
  const reportMd = renderReportMarkdown(
    {
      sha: "abc1234",
      dirty: false,
      mode: "full",
      scope: "full",
      passed: true,
      areas: ["shortlisted"],
      network: "block",
      host: "mac",
      platform: "darwin",
      dataKind: "real_profile_clone",
      dbBytes: 1024 * 1024,
      aiMode: "scripted",
      loadOn: true,
      startedAt: "2026-12-20T00:00:00Z",
      finishedAt: "2026-12-20T00:05:00Z",
      gates: [],
    },
    {
      pdfs: [
        {
          fileName: "old-resume.pdf",
          fresh: false,
          modifiedAt: "2026-12-01T00:00:00Z",
          hardFailures: [{ rule: "leaked_profile_record", excerpt: "profile record" }],
          councilFlags: [],
        },
      ],
    },
  );
  assert.match(reportMd, /Historical PDF Quality Notes \(Pre-Existing, fresh: false\)/);
  assert.match(reportMd, /old-resume\.pdf.*\(historical pre-existing PDF, fresh: false/);
  assert.match(reportMd, /leaked_profile_record/);

  // 9) renderCouncilBriefMarkdown notes resting real-profile vs post-active-load captures & capped viewports
  const splitBrief = renderCouncilBriefMarkdown({
    verdict: { sha: "abc1234", passed: true, scope: "full", areas: ["home"] },
    manifest: {
      screenshots: [
        {
          id: "resting-home-1280x720",
          area: "home",
          screen: "Home",
          state: "resting-real-profile",
          phase: "resting_real_state",
          theme: "light",
          viewport: "1280x720",
          relativePath: "screenshots/evidence-resting-home-1280x720.png",
        },
        {
          id: "home-1440x900",
          area: "home",
          screen: "Home",
          state: "default",
          phase: "post_active_load_stress",
          theme: "light",
          viewport: "1440x843",
          requestedViewport: "1440x900",
          relativePath: "screenshots/evidence-home-1440x843.png",
        },
      ],
      clips: [
        {
          id: "smoothness-10s-30fps",
          mp4RelativePath: "clips/smoothness-10s-30fps.mp4",
          metricsRelativePath: "clips/smoothness-metrics.json",
          frames: 240,
          maxGapMs: 66,
          routeSwitchMaxClickToPaintMs: 32,
        },
      ],
      pdfs: [],
    },
  });
  assert.match(splitBrief, /Real-profile capture split/);
  assert.match(splitBrief, /Display viewport note/);
  assert.match(splitBrief, /routeClickToPaintMax=32ms/);
});

test("Round 9 harness fixes: capture-ts route pairing, companion UNEXERCISED, primary CTA guard, PDF ligature sensor, supplementary manifest index", () => {
  // 1) pairRouteSwitchesWithFrames MUST pair on capture tsMs >= clickTsMs (never receivedAtMs)
  const clickTs = 1_700_000_001_000;
  const frames = [
    // Captured 32ms BEFORE click, delivered 13ms AFTER click — MUST be skipped!
    { tsMs: clickTs - 32, receivedAtMs: clickTs + 13 },
    // Captured 18ms BEFORE click, delivered 20ms AFTER click — MUST be skipped!
    { tsMs: clickTs - 18, receivedAtMs: clickTs + 20 },
    // First frame genuinely captured AFTER click (+42.4ms)
    { tsMs: clickTs + 42.4, receivedAtMs: clickTs + 55 },
    { tsMs: clickTs + 75.8, receivedAtMs: clickTs + 88 },
  ];
  const paired = pairRouteSwitchesWithFrames(
    [{ route: "/job-finder/review-queue", screen: "Shortlisted", clickTsMs: clickTs, feedbackMs: 12 }],
    frames,
  );
  assert.equal(paired.length, 1);
  assert.equal(paired[0].paintTsMs, clickTs + 42.4);
  assert.equal(paired[0].clickToPaintMs, 42.4);
  const telemetryPass = evaluateRouteSwitchTelemetry(paired);
  assert.equal(telemetryPass.ok, true);
  assert.equal(telemetryPass.maxClickToPaintMs, 42.4);

  const slowPaired = pairRouteSwitchesWithFrames(
    [{ route: "/job-finder/applications", screen: "Applications", clickTsMs: clickTs, feedbackMs: 14 }],
    [{ tsMs: clickTs + 210, receivedAtMs: clickTs + 225 }],
  );
  const telemetryFail = evaluateRouteSwitchTelemetry(slowPaired);
  assert.equal(telemetryFail.ok, false);
  assert.equal(telemetryFail.maxClickToPaintMs, 210);

  // 2) evaluateCompanionStalenessOutcome: Real profile without connected stale browser reports UNEXERCISED (never vacuous PASS)
  const realUnexercised = evaluateCompanionStalenessOutcome({
    isSyntheticSeed: false,
    relayRunning: true,
    buildInfoMatches: true,
    staleCheckOk: false,
    staleConnected: false,
  });
  assert.equal(realUnexercised.status, "UNEXERCISED");
  assert.equal(realUnexercised.required, false);

  const realRelayDown = evaluateCompanionStalenessOutcome({
    isSyntheticSeed: false,
    relayRunning: false,
    buildInfoMatches: true,
    staleCheckOk: false,
    staleConnected: false,
  });
  assert.equal(realRelayDown.status, "FAIL");
  assert.equal(realRelayDown.required, true);

  const synthPass = evaluateCompanionStalenessOutcome({
    isSyntheticSeed: true,
    relayRunning: true,
    buildInfoMatches: true,
    staleCheckOk: true,
    staleConnected: true,
  });
  assert.equal(synthPass.status, "PASS");
  assert.equal(synthPass.required, true);

  // 3) evaluatePrimaryButtonHealth (X1/C4): catches mid-fade 2.31:1 Shortlist [S] and unexplained disabled primary buttons
  const primaryViolations = evaluatePrimaryButtonHealth(
    [
      { label: "Approve", disabled: false, pending: false, contrastRatio: 6.4, fg: "rgb(255, 255, 255)", bg: "rgb(28, 92, 68)" },
      { label: "Shortlist [S]", disabled: false, pending: false, contrastRatio: 2.31, fg: "rgb(255, 255, 255)", bg: "rgb(149, 181, 167)", opacity: 0.45 },
      { label: "Apply now", disabled: true, pending: false, contrastRatio: 2.8, title: "", ariaDescribedByText: "", hasHintTrigger: false, hasExplicitStatusText: false },
      { label: "Finish setup", disabled: true, pending: false, contrastRatio: 2.8, hasHintTrigger: true },
      { label: "Save changes", disabled: true, pending: true, contrastRatio: 2.8 },
      { label: "Already shortlisted", disabled: true, pending: false, contrastRatio: 2.8, hasExplicitStatusText: true },
    ],
    { screenName: "Find jobs@1050x760", theme: "light" },
  );
  assert.equal(primaryViolations.length, 2);
  assert.equal(primaryViolations[0].kind, "primary_button_low_contrast");
  assert.equal(primaryViolations[0].text, "Shortlist [S]");
  assert.equal(primaryViolations[0].ratio, 2.31);
  assert.equal(primaryViolations[1].kind, "primary_button_unexplained_disabled");
  assert.equal(primaryViolations[1].text, "Apply now");

  // 4) detectPdfLigatureSplits (gate_e): catches split fi/fl/ffi/ffl words with zero false positives on normal prose
  const cleanResume =
    "Proficient in TypeScript workflows, verified by Chief Security Officer at Orderific in Miami, FL using Rust FFI, Wi-Fi, Wi Fi routers, and 12 fl oz bottles.";
  assert.deepEqual(detectPdfLigatureSplits(cleanResume), []);

  const brokenResume =
    "Experienced engineer pro fi cient in distributed work fl ow automation, veri fi ed as Chief Security Of fi cer at Orderi fi c, delivering e ffi cient solutions from fi rst principles with fl exible tooling.";
  const splitHits = detectPdfLigatureSplits(brokenResume);
  const splitExcerpts = splitHits.map((h) => h.excerpt);
  for (const expected of [
    "pro fi cient",
    "work fl ow",
    "veri fi ed",
    "Of fi cer",
    "Orderi fi c",
    "e ffi cient",
    "fi rst",
    "fl exible",
  ]) {
    assert.ok(
      splitExcerpts.includes(expected),
      `Expected detectPdfLigatureSplits to catch "${expected}", got ${JSON.stringify(splitExcerpts)}`,
    );
  }

  // Historical PDF ligature splits appear cleanly in report.md without failing offline runs
  const historicalLigReport = renderReportMarkdown(
    {
      sha: "def5678",
      dirty: false,
      mode: "full",
      scope: "full",
      passed: true,
      areas: ["shortlisted"],
      network: "block",
      host: "mac",
      platform: "darwin",
      dataKind: "real_profile_clone",
      dbBytes: 1024 * 1024,
      aiMode: "scripted",
      loadOn: true,
      startedAt: "2026-12-20T00:00:00Z",
      finishedAt: "2026-12-20T00:05:00Z",
      gates: [],
    },
    {
      pdfs: [
        {
          fileName: "historical-resume.pdf",
          fresh: false,
          modifiedAt: "2026-12-01T00:00:00Z",
          hardFailures: [],
          councilFlags: [],
          ligatureSplits: detectPdfLigatureSplits("pro fi cient work fl ow"),
        },
      ],
    },
  );
  assert.match(historicalLigReport, /ligatureSplits=2.*"pro fi cient".*"work fl ow"/);

  // 5) collectSupplementaryCaptures indexes extra gate-*.png files on disk
  const tmpOut = mkdtempSync(path.join(os.tmpdir(), "nestor-supp-captures-test-"));
  try {
    const ssDir = path.join(tmpOut, "screenshots");
    mkdirSync(ssDir, { recursive: true });
    writeFileSync(path.join(ssDir, "evidence-home-1280x720.png"), Buffer.from("ev-home"));
    writeFileSync(path.join(ssDir, "gate-a-active-load.png"), Buffer.from("gate-a"));
    writeFileSync(path.join(ssDir, "gate-f-companion-stale-alert.png"), Buffer.from("gate-f"));

    const supplementary = collectSupplementaryCaptures({
      screenshotsDir: ssDir,
      outDir: tmpOut,
      indexedScreenshots: [
        {
          id: "home-1280x720",
          relativePath: "screenshots/evidence-home-1280x720.png",
          absolutePath: path.join(ssDir, "evidence-home-1280x720.png"),
        },
      ],
    });
    assert.equal(supplementary.length, 2);
    assert.deepEqual(
      supplementary.map((s) => s.fileName),
      ["gate-a-active-load.png", "gate-f-companion-stale-alert.png"],
    );
    assert.equal(supplementary[0].category, "gate");
    assert.equal(supplementary[0].relativePath, "screenshots/gate-a-active-load.png");
    assert.ok(supplementary[0].bytes > 0);
    assert.equal(supplementary[0].sha256.length, 64);
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("evaluateHeaderBadgeLabelOverlaps catches Activity badge touching label text without false positives", () => {
  // Cleanly separated inline badge (Needs you 5) and shifted corner badge (Activity 1 past right edge of text)
  const cleanPairs = [
    {
      buttonLabel: "Needs you: 5 unresolved",
      badgeText: "5",
      labelText: "Needs you",
      labelRect: { left: 1120, top: 15, right: 1184, bottom: 33 },
      badgeRect: { left: 1190, top: 15, right: 1210, bottom: 33 },
    },
    {
      buttonLabel: "Activity: 1 running",
      badgeText: "1",
      labelText: "Activity",
      labelRect: { left: 960, top: 15, right: 1006, bottom: 33 },
      badgeRect: { left: 1008, top: 6, right: 1024, bottom: 22 },
    },
    // Subpixel 0.3px grazing stays below 0.5px tolerance
    {
      buttonLabel: "Activity: 1 running",
      badgeText: "1",
      labelText: "Activity",
      labelRect: { left: 960, top: 15, right: 1006, bottom: 33 },
      badgeRect: { left: 1005.7, top: 6, right: 1021.7, bottom: 22 },
    },
  ];
  assert.deepEqual(
    evaluateHeaderBadgeLabelOverlaps(cleanPairs, { screenName: "Home" }),
    [],
  );

  // Regression: Activity corner badge `1` physically overlapping the trailing `y` of `Activity`
  const overlappingPairs = [
    {
      buttonLabel: "Activity: 1 running",
      badgeText: "1",
      labelText: "Activity",
      labelRect: { left: 960, top: 15, right: 1008, bottom: 33 },
      badgeRect: { left: 1004, top: 6, right: 1020, bottom: 22 },
    },
  ];
  const hits = evaluateHeaderBadgeLabelOverlaps(overlappingPairs, {
    screenName: "Home",
  });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, "header_badge_label_overlap");
  assert.equal(hits[0].rule, "K2/S1");
  assert.equal(hits[0].badgeText, "1");
  assert.equal(hits[0].labelText, "Activity");
  assert.equal(hits[0].overlapWidthPx, 4);
  assert.equal(hits[0].overlapHeightPx, 7);

  // Wired through auditControlGeometryAndDividers
  const agg = auditControlGeometryAndDividers(
    { headerBadgeLabelPairs: overlappingPairs },
    { screenName: "Home" },
  );
  assert.equal(agg.headerBadgeOverlaps.length, 1);
  assert.equal(agg.totalIssues, 1);
});

test("evaluateShortcutsDialogBottomClip enforces bottom fade mask or >= 8px clearance at 720p (S6)", () => {
  // 1) Overflowing shortcuts list WITH Chromium-serialized vertical maskImage -> PASS
  assert.equal(
    evaluateShortcutsDialogBottomClip({
      dialogBottom: 696,
      scrollRegionBottom: 676,
      lastRowBottom: 780,
      scrollHeight: 620,
      clientHeight: 516,
      maskImage: "linear-gradient(rgb(0, 0, 0) calc(100% - 24px), rgba(0, 0, 0, 0))",
      webkitMaskImage: "",
      viewportHeight: 720,
    }),
    null,
  );

  // 2) Overflowing shortcuts list WITH webkitMaskImage only -> PASS
  assert.equal(
    evaluateShortcutsDialogBottomClip({
      dialogBottom: 696,
      scrollRegionBottom: 676,
      lastRowBottom: 780,
      scrollHeight: 620,
      clientHeight: 516,
      maskImage: "none",
      webkitMaskImage: "linear-gradient(to bottom, black 88%, transparent)",
      viewportHeight: 720,
    }),
    null,
  );

  // 3) Non-overflowing shortcuts list with >= 8px clearance above dialog bottom -> PASS
  assert.equal(
    evaluateShortcutsDialogBottomClip({
      dialogBottom: 696,
      scrollRegionBottom: 676,
      lastRowBottom: 660,
      scrollHeight: 500,
      clientHeight: 516,
      maskImage: "none",
      webkitMaskImage: "none",
      viewportHeight: 720,
    }),
    null,
  );

  // 4) Overflowing shortcuts list WITHOUT fade mask -> FAIL
  const clipped = evaluateShortcutsDialogBottomClip({
    dialogBottom: 696,
    scrollRegionBottom: 676,
    lastRowBottom: 740,
    scrollHeight: 580,
    clientHeight: 516,
    maskImage: "none",
    webkitMaskImage: "none",
    viewportHeight: 720,
  });
  assert.ok(clipped);
  assert.equal(clipped.kind, "shortcuts_dialog_bottom_clipped");
  assert.equal(clipped.rule, "S6");
  assert.equal(clipped.clearancePx, -44);
  assert.equal(clipped.scrollClipPx, 64);

  // 5) Subtle scroll-region clip inside dialog padding (10px clipped by scroll box, 10px above dialog edge) -> FAIL
  const subtleClip = evaluateShortcutsDialogBottomClip({
    dialogBottom: 696,
    scrollRegionBottom: 676,
    lastRowBottom: 686,
    scrollHeight: 526,
    clientHeight: 516,
    maskImage: "none",
    webkitMaskImage: "",
    viewportHeight: 720,
  });
  assert.ok(subtleClip);
  assert.equal(subtleClip.scrollClipPx, 10);

  // 6) Fits inside scroll box but < 8px clearance above dialog bottom edge -> FAIL (S6)
  const tightClearance = evaluateShortcutsDialogBottomClip({
    dialogBottom: 696,
    scrollRegionBottom: 692,
    lastRowBottom: 692,
    scrollHeight: 516,
    clientHeight: 516,
    maskImage: "none",
    webkitMaskImage: "",
    viewportHeight: 720,
  });
  assert.ok(tightClearance);
  assert.equal(tightClearance.clearancePx, 4);

  // 7) Horizontal-only mask does NOT excuse vertical bottom clip -> FAIL
  const horizMaskOnly = evaluateShortcutsDialogBottomClip({
    dialogBottom: 696,
    scrollRegionBottom: 676,
    lastRowBottom: 740,
    scrollHeight: 580,
    clientHeight: 516,
    maskImage: "linear-gradient(to right, black, transparent)",
    webkitMaskImage: "",
    viewportHeight: 720,
  });
  assert.ok(horizMaskOnly);

  // 8) Wired through auditControlGeometryAndDividers
  const agg = auditControlGeometryAndDividers(
    {
      shortcutsDialogClips: [
        {
          dialogBottom: 696,
          scrollRegionBottom: 676,
          lastRowBottom: 740,
          scrollHeight: 580,
          clientHeight: 516,
          maskImage: "none",
          webkitMaskImage: "none",
          viewportHeight: 720,
        },
      ],
    },
    { screenName: "Shell:Shortcuts" },
  );
  assert.equal(agg.shortcutsDialogClips.length, 1);
  assert.equal(agg.totalIssues, 1);
});

test("gate_b_19_schedule_and_seams evaluators enforce sidebar badge honesty, Schedule screen calm states, and Applications stage divider clearance", () => {
  // 1) Sidebar Schedule entry & quiet `N upcoming` badge honesty
  assert.deepEqual(
    evaluateScheduleSidebarBadge({
      exists: true,
      afterApplications: true,
      text: "Schedule 5 upcoming",
      hasWarningSurface: false,
      expectedThisWeekCount: 5,
    }),
    [],
  );
  assert.deepEqual(
    evaluateScheduleSidebarBadge({
      exists: true,
      afterApplications: true,
      text: "Schedule",
      hasWarningSurface: false,
      expectedThisWeekCount: 0,
    }),
    [],
  );
  // Stale `this week` noun MUST fail mismatch now that Schedule uses `N upcoming`
  const staleNoun = evaluateScheduleSidebarBadge({
    exists: true,
    afterApplications: true,
    text: "Schedule 5 this week",
    hasWarningSurface: false,
    expectedThisWeekCount: 5,
  });
  assert.equal(staleNoun.length, 1);
  assert.equal(staleNoun[0].kind, "schedule_nav_badge_mismatch");
  assert.equal(staleNoun[0].expected, 5);
  assert.equal(staleNoun[0].actual, null);

  const badBadge = evaluateScheduleSidebarBadge({
    exists: true,
    afterApplications: false,
    text: "Schedule 0 upcoming",
    hasWarningSurface: true,
    expectedThisWeekCount: 0,
  });
  const badBadgeKinds = new Set(badBadge.map((v) => v.kind));
  assert.ok(badBadgeKinds.has("schedule_nav_wrong_order"));
  assert.ok(badBadgeKinds.has("schedule_nav_warning_surface"));
  assert.ok(badBadgeKinds.has("schedule_nav_nonzero_badge_when_empty"));

  // 2) Applications Sending | Sent divider (S3 >= 4px both sides, C4 <= 2 rows)
  assert.deepEqual(
    evaluateApplicationsStageDivider({
      hasPreSend: true,
      hasPostSend: true,
      dividerRect: { left: 310, right: 311, top: 104, bottom: 118 },
      prevChipRect: { left: 220, right: 300, top: 96, bottom: 126 },
      nextChipRect: { left: 321, right: 440, top: 96, bottom: 126 },
      toolbarChipTops: [96, 96, 96, 134, 134],
    }),
    [],
  );
  // No pre-send chips visible -> no divider expected
  assert.deepEqual(
    evaluateApplicationsStageDivider({
      hasPreSend: false,
      hasPostSend: true,
      dividerRect: null,
      prevChipRect: null,
      nextChipRect: { left: 100, right: 220, top: 96, bottom: 126 },
      toolbarChipTops: [96, 96, 96],
    }),
    [],
  );
  const tightDivider = evaluateApplicationsStageDivider({
    hasPreSend: true,
    hasPostSend: true,
    dividerRect: { left: 302, right: 303, top: 104, bottom: 118 },
    prevChipRect: { left: 220, right: 300, top: 96, bottom: 126 },
    nextChipRect: { left: 305, right: 420, top: 96, bottom: 126 },
    toolbarChipTops: [96, 134, 172],
  });
  const dividerKinds = new Set(tightDivider.map((v) => v.kind));
  assert.ok(dividerKinds.has("applications_toolbar_exceeds_two_rows"));
  assert.ok(dividerKinds.has("applications_stage_divider_tight_left"));
  assert.ok(dividerKinds.has("applications_stage_divider_tight_right"));
  // At 1050 the stage chips must stay one row: a wrap that fits the two-row
  // budget (Unconfirmed alone on a second line) still fails.
  const wrappedAt1050 = evaluateApplicationsStageDivider({
    hasPreSend: true,
    hasPostSend: true,
    dividerRect: { left: 310, right: 311, top: 104, bottom: 118 },
    prevChipRect: { left: 220, right: 300, top: 96, bottom: 126 },
    nextChipRect: { left: 321, right: 440, top: 96, bottom: 126 },
    toolbarChipTops: [96, 96, 96, 124],
    maxRows: 1,
  });
  assert.deepEqual(
    wrappedAt1050.map((v) => v.kind),
    ["applications_stage_chips_wrap"],
  );

  // 3) Schedule screen snapshot evaluator (populated + calm empty + narrow collapse)
  assert.deepEqual(
    evaluateScheduleScreenSnapshot(
      {
        hasScreenRoot: true,
        painted: true,
        hasFake2359: false,
        pastDueSectionPresent: true,
        pastDueYellowOnYellow: false,
        pastDueHasDot: true,
        awaitingOutcomeWarningDotCount: 0,
        miniMonthVisibleAt1280: true,
        undatedVisibleAt1280: true,
        checkedNarrow1050: true,
        miniMonthInlineAt1050: false,
        calendarBtnVisibleAt1050: true,
      },
      {
        isPopulated: true,
        hasPastDue: true,
        hasAwaitingOutcome: true,
        hasUndated: true,
      },
    ),
    [],
  );
  // Calm Day-1 empty Schedule (0 apps, 0 events, 0 undated): calm empty card & no empty calendar grid!
  assert.deepEqual(
    evaluateScheduleScreenSnapshot(
      {
        hasScreenRoot: true,
        painted: true,
        hasFake2359: false,
        hasEmptyCard: true,
        miniMonthVisibleAt1280: false,
        undatedVisibleAt1280: false,
      },
      {
        isPopulated: false,
        isDayOne: true,
        hasPastDue: false,
        hasAwaitingOutcome: false,
        hasUndated: false,
      },
    ),
    [],
  );
  // Real-profile empty Schedule (apps exist, 0 events): calm empty card + mini-month rail allowed!
  assert.deepEqual(
    evaluateScheduleScreenSnapshot(
      {
        hasScreenRoot: true,
        painted: true,
        hasFake2359: false,
        hasEmptyCard: true,
        miniMonthVisibleAt1280: true,
        undatedVisibleAt1280: false,
      },
      {
        isPopulated: false,
        isDayOne: false,
        hasPastDue: false,
        hasAwaitingOutcome: false,
        hasUndated: false,
      },
    ),
    [],
  );
  const brokenEmpty = evaluateScheduleScreenSnapshot(
    {
      hasScreenRoot: true,
      painted: true,
      hasFake2359: false,
      hasEmptyCard: true,
      miniMonthVisibleAt1280: true,
    },
    { isPopulated: false, isDayOne: true, hasUndated: false },
  );
  assert.equal(brokenEmpty.length, 1);
  assert.equal(brokenEmpty[0].kind, "schedule_empty_shows_calendar_grid");

  const brokenPopulated = evaluateScheduleScreenSnapshot(
    {
      hasScreenRoot: true,
      painted: true,
      hasFake2359: true,
      pastDueSectionPresent: true,
      pastDueYellowOnYellow: true,
      pastDueHasDot: false,
      awaitingOutcomeWarningDotCount: 2,
      miniMonthVisibleAt1280: true,
      undatedVisibleAt1280: true,
      checkedNarrow1050: true,
      miniMonthInlineAt1050: true,
      calendarBtnVisibleAt1050: false,
    },
    {
      isPopulated: true,
      hasPastDue: true,
      hasAwaitingOutcome: true,
      hasUndated: true,
    },
  );
  const popKinds = new Set(brokenPopulated.map((v) => v.kind));
  assert.ok(popKinds.has("schedule_date_only_fake_2359"));
  assert.ok(popKinds.has("schedule_past_due_yellow_on_yellow"));
  assert.ok(popKinds.has("schedule_past_due_missing_dot"));
  assert.ok(popKinds.has("schedule_awaiting_outcome_warning_dot"));
  assert.ok(popKinds.has("schedule_rail_not_collapsed_at_1050"));
  assert.ok(popKinds.has("schedule_narrow_calendar_btn_missing"));
});

test("Schedule elapsed-event truth, Past-tab no-Join truth, and Needs a date D2/S6 geometry guards catch blind council regressions", () => {
  const nowMs = Date.parse("2026-12-20T22:00:00.000Z");

  // 1) Elapsed-event truth: `"Due now"` allowed only within <= 15 min, NEVER > 15 min ago
  assert.deepEqual(
    evaluateScheduleElapsedTruth({
      nowMs,
      homeComingUpItems: [
        // 5 minutes ago -> "Due now" is still truthful
        {
          title: "Imminent follow-up",
          whenText: "Due now 9:55 PM",
          dateTime: "2026-12-20T21:55:00.000Z",
        },
        // 18 hours ago -> honest copy ("Overdue" / "Past due" / "Due Dec 20") passes
        {
          title: "Frontend take-home challenge",
          whenText: "Overdue 4:00 AM",
          dateTime: "2026-12-20T04:00:00.000Z",
        },
        // Date-only item -> never flagged as timed >15m elapsed
        {
          title: "Architecture brief",
          whenText: "Due today",
          dateTime: "2026-12-20",
          isDateOnly: true,
        },
      ],
      detailSheetProbe: {
        checked: true,
        eventId: 101,
        title: "Hiring manager conversation",
        dueAt: "2026-12-20T00:00:00.000Z",
        nextStepText: "Past due: Hiring manager conversation · Dec 20, 1:00 AM",
      },
    }),
    [],
  );

  // Regression: >15m elapsed event still labeled "Due now" on BOTH Home › Coming up AND ScheduleDetailSheet
  const elapsedHits = evaluateScheduleElapsedTruth({
    nowMs,
    homeComingUpItems: [
      {
        title: "Frontend take-home challenge",
        whenText: "Due now 4:00 AM",
        dateTime: "2026-12-20T04:00:00.000Z",
      },
    ],
    detailSheetProbe: {
      checked: true,
      eventId: 102,
      title: "Hiring manager conversation",
      dueAt: "2026-12-20T00:00:00.000Z",
      nextStepText: "Due now: Hiring manager conversation · Dec 20, 1:00 AM",
    },
  });
  const elapsedKinds = new Set(elapsedHits.map((v) => v.kind));
  assert.equal(elapsedHits.length, 2);
  assert.ok(elapsedKinds.has("home_coming_up_elapsed_due_now"));
  assert.ok(elapsedKinds.has("schedule_detail_sheet_elapsed_due_now"));

  // 2) Schedule › Past tab action truth: NO past row renders a live `Join` button
  assert.deepEqual(
    evaluateSchedulePastTabActions([
      {
        eventId: "201",
        kind: "interview",
        done: true,
        title: "Northwind · Initial recruiter screen",
        buttons: [],
      },
      {
        eventId: "202",
        kind: "assessment",
        done: true,
        title: "Nimbus · Code review exercise",
        buttons: [],
      },
    ]),
    [],
  );
  const pastJoinHits = evaluateSchedulePastTabActions([
    {
      eventId: "203",
      kind: "interview",
      done: false,
      title: "Helios · Hiring manager conversation",
      buttons: ["Join"],
    },
  ]);
  assert.equal(pastJoinHits.length, 1);
  assert.equal(pastJoinHits[0].kind, "schedule_past_row_renders_join_button");
  assert.equal(pastJoinHits[0].rule, "D3");

  // 3) Schedule › Needs a date (`[data-schedule-undated]`) D2 row height & S6 bottom clearance
  assert.deepEqual(
    evaluateScheduleUndatedCardGeometry({
      expanded: true,
      rows: [
        { label: "Aurora Systems Interview Set date", height: 48 },
        { label: "Nimbus Cloud Assessment Set date", height: 46.5 },
      ],
      bottomClearancePx: 12,
    }),
    [],
  );
  // Subpixel tolerance floor (>= 46px height, >= 11px bottom clearance) passes cleanly
  assert.deepEqual(
    evaluateScheduleUndatedCardGeometry({
      expanded: true,
      rows: [{ label: "Aurora Systems", height: 46 }],
      bottomClearancePx: 11,
    }),
    [],
  );
  // Collapsed card does not fail
  assert.deepEqual(
    evaluateScheduleUndatedCardGeometry({
      expanded: false,
      rows: [],
      bottomClearancePx: 4,
    }),
    [],
  );
  // Regression: 36px tight row (< 46px D2) and 8px p-2 bottom padding (< 11px S6)
  const undatedHits = evaluateScheduleUndatedCardGeometry({
    expanded: true,
    rows: [
      { label: "Aurora Systems Interview Set date", height: 36 },
      { label: "Nimbus Cloud Assessment Set date", height: 48 },
    ],
    bottomClearancePx: 8,
  });
  const undatedKinds = new Set(undatedHits.map((v) => v.kind));
  assert.equal(undatedHits.length, 2);
  assert.ok(undatedKinds.has("schedule_undated_row_height_below_d2"));
  assert.ok(undatedKinds.has("schedule_undated_bottom_clearance_below_s6"));
});

test("Gate C non-Schedule P1 guards catch low-contrast header badges, Find jobs orphan `|` / vanished failure text, and Shortlisted S6 trailing clearance", () => {
  // 1) Header badge WCAG AA contrast (`[data-header-tool-count]` & `Browser (!)`) in light & dark modes
  // Light mode compliant: #f2f0ec on #8a5a00 (~5.12:1) + neutral #1c1917 on #ebe8e2
  assert.deepEqual(
    evaluateHeaderBadgeContrast(
      [
        {
          buttonLabel: "Needs you: 5",
          tone: "attention",
          badgeText: "5",
          fg: "rgb(242, 240, 236)",
          bg: "rgb(138, 90, 0)",
          fontSizePx: 12,
          fontWeight: 500,
        },
        {
          buttonLabel: "Browser · Needs you",
          tone: "browser-status",
          badgeText: "!",
          fg: "rgb(242, 240, 236)",
          bg: "rgb(138, 90, 0)",
          fontSizePx: 10,
          fontWeight: 800,
        },
      ],
      { screenName: "Home", theme: "light" },
    ),
    [],
  );
  // Dark mode compliant: #151413 on #e2a84b (~8.6:1)
  assert.deepEqual(
    evaluateHeaderBadgeContrast(
      [
        {
          buttonLabel: "Browser · Needs you",
          tone: "browser-status",
          badgeText: "!",
          fg: "rgb(21, 20, 19)",
          bg: "rgb(226, 168, 75)",
          fontSizePx: 10,
          fontWeight: 800,
        },
      ],
      { screenName: "Home", theme: "dark" },
    ),
    [],
  );
  // Regression: 3.07:1 dark-on-dark-amber `#1a1408` on `#8a5a00` light-mode Browser `(!)` badge
  const lowBadgeLight = evaluateHeaderBadgeContrast(
    [
      {
        buttonLabel: "Browser · Needs you",
        tone: "browser-status",
        badgeText: "!",
        fg: "rgb(26, 20, 8)",
        bg: "rgb(138, 90, 0)",
        fontSizePx: 10,
        fontWeight: 800,
      },
    ],
    { screenName: "Home", theme: "light" },
  );
  assert.equal(lowBadgeLight.length, 1);
  assert.equal(lowBadgeLight[0].kind, "header_badge_low_contrast");
  assert.equal(lowBadgeLight[0].rule, "X1");
  assert.ok(lowBadgeLight[0].ratio < 3.5);
  // Regression in dark mode: white text on bright amber `#e2a84b` (~2.1:1)
  const lowBadgeDark = evaluateHeaderBadgeContrast(
    [
      {
        buttonLabel: "Needs you: 5",
        tone: "attention",
        badgeText: "5",
        fg: "rgb(255, 255, 255)",
        bg: "rgb(226, 168, 75)",
        fontSizePx: 12,
        fontWeight: 600,
      },
    ],
    { screenName: "Home", theme: "dark" },
  );
  assert.equal(lowBadgeDark.length, 1);
  assert.equal(lowBadgeDark[0].theme, "dark");

  // 2) Find jobs `[data-search-status]` vanished failure text + orphan `|` separator
  assert.deepEqual(
    evaluateSearchStatusOrphanSeparator(
      {
        present: true,
        running: false,
        failedSitesCount: 48,
        hasFitNone: false,
        statusText: "48 failed",
        separators: [
          {
            kind: "border-l",
            hasVisibleContentToLeft: true,
            rightContext: "Score 260 jobs",
          },
        ],
      },
      { screenName: "Find jobs" },
    ),
    [],
  );
  // Regression: FitText collapsed to [data-fit-none], leaving orphan `|` before `Score 260 jobs`
  const searchCalmHits = evaluateSurfaceCalmSnapshot(
    {
      searchStatusProbe: {
        present: true,
        running: false,
        failedSitesCount: 48,
        hasFitNone: true,
        statusText: "",
        separators: [
          {
            kind: "border-l",
            hasVisibleContentToLeft: false,
            rightContext: "Score 260 jobs",
          },
        ],
      },
    },
    { screenName: "Find jobs" },
  );
  const searchCalmKinds = new Set(searchCalmHits.map((v) => v.kind));
  assert.ok(searchCalmKinds.has("search_status_orphan_separator"));
  assert.ok(searchCalmKinds.has("search_status_vanished_failure_text"));

  // 3) Shortlisted Changes / Edit S6 trailing composer/button bottom clearance (>= 10px floor / 12px target)
  assert.deepEqual(
    evaluatePaneTrailingClearance(
      [
        { pane: "Shortlisted:Changes", control: "textarea(Rewrite note)", bottomClearancePx: 12 },
        { pane: "Shortlisted:Edit", control: "button(Add section)", bottomClearancePx: 16 },
      ],
      { screenName: "Shortlisted:Changes" },
    ),
    [],
  );
  // Wired through auditControlGeometryAndDividers: py-2 (8px) tight composer fails S6 (< 10px floor)
  const tightClearanceAgg = auditControlGeometryAndDividers(
    {
      trailingClearances: [
        { pane: "Shortlisted:Changes", control: "button(Revise draft)", bottomClearancePx: 8 },
      ],
    },
    { screenName: "Shortlisted:Changes" },
  );
  assert.equal(tightClearanceAgg.trailingClearances.length, 1);
  assert.equal(tightClearanceAgg.trailingClearances[0].kind, "pane_trailing_clearance_below_s6");
  assert.equal(tightClearanceAgg.trailingClearances[0].rule, "S6");
  assert.equal(tightClearanceAgg.totalIssues, 1);
});

test("evaluateScheduleAddDialogGeometry and evaluateScheduleUndatedCardGeometry catch sliced dialog controls, compact picker rows, and clipped Needs-a-date stages", () => {
  // Clean Add dialog: S4 ok, zero clipped controls, 48px unclipped picker rows
  assert.deepEqual(
    evaluateScheduleAddDialogGeometry({
      opened: true,
      s4Ok: true,
      clippedControls: [],
      pickerRows: [
        { label: "Meridian Cloud · Frontend Platform Engineer", height: 48, visiblePx: 48, partiallyClipped: false },
        { label: "Redwood Analytics · Product Systems Engineer", height: 48, visiblePx: 48, partiallyClipped: false },
      ],
    }),
    [],
  );

  // Regression: sliced `Date only` checkbox + 44px picker row + clipped 4th picker row
  const badAdd = evaluateScheduleAddDialogGeometry({
    opened: true,
    s4Ok: true,
    clippedControls: [{ tag: "button", label: "Date only", clippedPx: 11.5 }],
    pickerRows: [
      { label: "Meridian Cloud · Frontend", height: 44, visiblePx: 44, partiallyClipped: false },
      { label: "Quarry Labs · Staff Architect", height: 48, visiblePx: 26, partiallyClipped: true },
    ],
  });
  const badKinds = new Set(badAdd.map((v) => v.kind));
  assert.ok(badKinds.has("schedule_add_dialog_clipped_control"));
  assert.ok(badKinds.has("schedule_add_picker_row_below_d2"));
  assert.ok(badKinds.has("schedule_add_picker_row_partially_clipped"));

  // Regression: Needs a date stage suffix or company name clipped behind ellipsis
  const clippedStage = evaluateScheduleUndatedCardGeometry({
    expanded: true,
    bottomClearancePx: 14,
    cardBottomPx: 748,
    viewportBottomPx: 708,
    rows: [
      {
        label: "Northwind Cloud · Senior Frontend Eng...",
        height: 52,
        stageVisible: false,
        stageText: "Assessment",
        companyClipped: true,
        companyText: "Northwind Cloud Infrastructure Holdings",
      },
    ],
  });
  const clippedKinds = new Set(clippedStage.map((v) => v.kind));
  assert.ok(clippedKinds.has("schedule_undated_stage_clipped"));
  assert.ok(clippedKinds.has("schedule_undated_company_clipped"));
  assert.ok(clippedKinds.has("schedule_undated_card_clipped_by_viewport"));
});

test("cross-screen needs_approval count parity and cold Shortlisted first-paint guards catch Bugs #6 and #7", async () => {
  const { evaluateColdShortlistedFirstPaint } = await import("./dogfood-state-hygiene.mjs");

  const countIssues = evaluateCrossScreenCounts({
    homeNeedsApprovalCount: 3,
    shortlistedNeedsApprovalCount: 3,
    sqlNeedsApprovalCount: 15,
  });
  const countKinds = new Set(countIssues.map((i) => i.kind));
  assert.ok(countKinds.has("home_needs_approval_vs_sqlite_mismatch"));
  assert.ok(countKinds.has("shortlisted_needs_approval_vs_sqlite_mismatch"));

  const cleanCounts = evaluateCrossScreenCounts({
    homeNeedsApprovalCount: 15,
    shortlistedNeedsApprovalCount: 15,
    sqlNeedsApprovalCount: 15,
  });
  assert.equal(cleanCounts.length, 0);

  const supersededFail = evaluateColdShortlistedFirstPaint({
    applicable: true,
    firstRowHasReadyDraft: true,
    hasIframe: false,
    canvasText: "Resume preview was superseded. Try again",
  });
  assert.equal(supersededFail.ok, false);
  assert.ok(supersededFail.issues.some((i) => i.kind === "cold_shortlisted_preview_error"));
  assert.ok(supersededFail.issues.some((i) => i.kind === "cold_shortlisted_first_row_missing_iframe"));

  const cleanPaint = evaluateColdShortlistedFirstPaint({
    applicable: true,
    firstRowHasReadyDraft: true,
    hasIframe: true,
    canvasText: "Page 1 of 2 Click any line to edit it",
    pageCountText: "Page 1 of 2",
    iframeMeasuredPages: 2,
  });
  assert.equal(cleanPaint.ok, true);

  const falseOnePage = evaluateColdShortlistedFirstPaint({
    applicable: true,
    firstRowHasReadyDraft: true,
    hasIframe: true,
    canvasText: "1 page Click any line to edit it",
    pageCountText: "1 page",
    iframeMeasuredPages: 2,
  });
  assert.equal(falseOnePage.ok, false);
  assert.ok(falseOnePage.issues.some((i) => i.kind === "cold_shortlisted_page_count_mismatch"));

  const opened = {
    applicable: true,
    firstRowHasReadyDraft: true,
    hasIframe: true,
    canvasText: "",
  };
  // A page loaded behind Changes, shown with only its first sheet.
  const cutOff = evaluateColdShortlistedFirstPaint({
    ...opened,
    pageCountText: "1 page",
    iframeMeasuredPages: 3,
    iframePageHeight: 2146,
    cutOffPx: 1090,
  });
  assert.deepEqual(
    cutOff.issues.map((i) => i.kind),
    ["cold_shortlisted_page_cut_off", "cold_shortlisted_page_count_mismatch"],
  );
  // One printed page that runs a few lines longer on screen, all of it shown.
  const looserOnScreen = evaluateColdShortlistedFirstPaint({
    ...opened,
    pageCountText: "1 page",
    iframeMeasuredPages: 2,
    iframePageHeight: 1100,
    cutOffPx: 0,
  });
  assert.equal(looserOnScreen.ok, true);

  // Regression: catch raw colon evidence IDs in assumption text without flagging prose
  const leakHits = scanForRawDevText(
    "supported by 7+ years overall (profile:yearsExperience, 2019-01 to present timeline)",
  );
  assert.ok(leakHits.some((h) => h.rule === "internal_evidence_id"));
  const proseHits = scanForRawDevText("Profile: Senior Full-Stack Software Engineer");
  assert.equal(proseHits.length, 0);
});

test("cloneProfileDataDir strips main-window-state.json and per_host_zoom_levels so real-profile clones stay at 100% zoom", async () => {
  const { existsSync } = await import("node:fs");
  const { cloneProfileDataDir } = await import("./dogfood.mjs");
  const root = mkdtempSync(path.join(os.tmpdir(), "nestor-clone-zoom-"));
  try {
    const src = path.join(root, "src");
    const dst = path.join(root, "dst");
    mkdirSync(src, { recursive: true });
    writeFileSync(
      path.join(src, "main-window-state.json"),
      JSON.stringify({ width: 1280, height: 720, zoomFactor: 1.1 }),
    );
    writeFileSync(
      path.join(src, "Preferences"),
      JSON.stringify({
        per_host_zoom_levels: { "": { "127.0.0.1": 0.5 } },
        partition: { per_host_zoom_levels: { "123": { localhost: 0.5 } }, other: true },
        keepMe: 42,
      }),
    );
    cloneProfileDataDir(src, dst);
    assert.equal(existsSync(path.join(dst, "main-window-state.json")), false);
    const clonedPrefs = JSON.parse(readFileSync(path.join(dst, "Preferences"), "utf8"));
    assert.equal(clonedPrefs.per_host_zoom_levels, undefined);
    assert.equal(clonedPrefs.partition.per_host_zoom_levels, undefined);
    assert.equal(clonedPrefs.partition.other, true);
    assert.equal(clonedPrefs.keepMe, 42);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("summarizeRendererInteractions preserves EventTiming primary metrics, falls back for sub-16ms fast clicks, and stays 0 when no clicks occurred", () => {
  const empty = summarizeRendererInteractions([], []);
  assert.equal(empty.count, 0);
  assert.equal(empty.source, "none");

  const fastOnly = summarizeRendererInteractions(
    [],
    [
      { dur: 6, name: "click", target: "button(Find jobs)" },
      { dur: 9, name: "click", target: "button(Settings)" },
    ],
  );
  assert.equal(fastOnly.count, 2);
  assert.equal(fastOnly.source, "raf-fast-fallback");
  assert.deepEqual(fastOnly.durations, [6, 9]);
  assert.equal(fastOnly.eventTimingCount, 0);
  assert.equal(fastOnly.fastInteractionCount, 2);

  const slowFastFallback = summarizeRendererInteractions(
    [],
    [{ dur: 260, name: "click", target: "button(Slow)" }],
  );
  assert.equal(slowFastFallback.durations[0], 260);

  const eventTimingPreferred = summarizeRendererInteractions(
    [{ dur: 24, name: "click", target: "button(Applications)" }],
    [{ dur: 8, name: "click", target: "button(Applications)" }],
  );
  assert.equal(eventTimingPreferred.count, 1);
  assert.equal(eventTimingPreferred.source, "event-timing");
  assert.deepEqual(eventTimingPreferred.durations, [24]);
});

test("Dec 21 escape guards catch contradictory Needs you caught-up copy, Shortlisted uncertain ready-to-apply copy, and employer-history fit_stale=4 false positives", async () => {
  // Needs you copy honesty (D3/T2)
  assert.equal(
    evaluateNeedsYouCopyHonesty({
      hasActiveCards: true,
      bodyText: "Check uncertain sends 1\nReady to send 1\nYou’re all caught up — nothing else needs you right now.",
    }).length,
    1,
  );
  assert.equal(
    evaluateNeedsYouCopyHonesty({
      hasActiveCards: true,
      bodyText: "Check uncertain sends 1\nReady to send 1",
    }).length,
    0,
  );
  assert.equal(
    evaluateNeedsYouCopyHonesty({
      hasActiveCards: false,
      bodyText: "You’re all caught up — nothing else needs you right now.",
    }).length,
    0,
  );

  // Shortlisted uncertain-send copy honesty (D3/T2)
  assert.equal(
    evaluateShortlistedStatusCopyHonesty({
      hasUnconfirmedSendBadge: true,
      noteStripText: "Aggressive draft ready to apply.",
    }).length,
    1,
  );
  assert.equal(
    evaluateShortlistedStatusCopyHonesty({
      hasUnconfirmedSendBadge: true,
      noteStripText: "Send unconfirmed — check the site or mailbox in Applications before applying again.",
    }).length,
    0,
  );

  // Settings external-browser UI truth (D3/T2, esc-20261221-07)
  assert.deepEqual(
    evaluateExternalBrowserTruth({
      status: {
        pinnedBrowserId: "orphaned-mac-id",
        pinnedBrowserOnline: false,
        pairedBrowsers: [{ id: "real-win-id", connected: true }],
      },
      statusPillText: "Connected · Google Chrome",
      inUseCount: 1,
      feedbackText: "",
    }).map((i) => i.kind),
    [
      "settings_claims_connected_while_pinned_offline_or_orphaned",
      "settings_claims_in_use_for_unpinned_or_orphaned_browser",
    ],
  );
  assert.deepEqual(
    evaluateExternalBrowserTruth({
      status: {
        pinnedBrowserId: "real-win-id",
        pinnedBrowserOnline: true,
        pairedBrowsers: [{ id: "real-win-id", connected: true }],
      },
      statusPillText: "Connected · Google Chrome",
      inUseCount: 1,
      feedbackText: "Opening Google Chrome…",
    }).map((i) => i.kind),
    ["settings_stale_opening_feedback_while_connected"],
  );
  assert.deepEqual(
    evaluateExternalBrowserTruth({
      status: {
        pinnedBrowserId: "real-win-id",
        pinnedBrowserOnline: false,
        pairedBrowsers: [{ id: "real-win-id", connected: false }],
      },
      statusPillText: "Pinned browser closed",
      inUseCount: 1,
      feedbackText: "",
    }).map((i) => i.kind),
    ["settings_claims_in_use_while_pinned_offline"],
  );
  assert.equal(
    evaluateExternalBrowserTruth({
      status: {
        pinnedBrowserId: "real-win-id",
        pinnedBrowserOnline: false,
        pairedBrowsers: [{ id: "real-win-id", connected: false }],
      },
      statusPillText: "Pinned browser closed",
      inUseCount: 0,
      feedbackText: "",
    }).length,
    0,
  );
  assert.equal(
    evaluateExternalBrowserTruth({
      status: {
        pinnedBrowserId: "real-win-id",
        pinnedBrowserOnline: true,
        pairedBrowsers: [{ id: "real-win-id", connected: true }],
      },
      statusPillText: "Connected · Google Chrome",
      inUseCount: 1,
      feedbackText: "",
    }).length,
    0,
  );

  // Employer-history fit_stale=4 exclusion vs unexplained false_fit_stale_matching_context
  const { DatabaseSync } = await import("node:sqlite");
  const { inspectDbStateHygiene } = await import("./dogfood-state-hygiene.mjs");
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-hygiene-emp-"));
  try {
    const dbPath = path.join(dir, "job-finder.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE fit_context (id INTEGER PRIMARY KEY, fingerprint TEXT);
      CREATE TABLE jobs (id INTEGER PRIMARY KEY, stage TEXT, company TEXT, fit_stale INTEGER, hide_owner TEXT);
      CREATE TABLE job_details (job_id INTEGER PRIMARY KEY, fit_json TEXT);
      CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER, state TEXT, posting_closed INTEGER);
      CREATE TABLE tracker (job_id INTEGER PRIMARY KEY, status TEXT);
      INSERT INTO fit_context(id, fingerprint) VALUES (1, 'fp-cur');
      INSERT INTO jobs(id, stage, company, fit_stale, hide_owner) VALUES
        (1, 'applied', 'Northwind Inc.', 0, NULL),
        (2, 'found', 'Northwind', 4, NULL),
        (3, 'found', 'UnappliedCo', 4, NULL);
      INSERT INTO job_details(job_id, fit_json) VALUES
        (2, '{"contextFingerprint":"fp-cur"}'),
        (3, '{"contextFingerprint":"fp-cur"}');
      INSERT INTO tracker(job_id, status) VALUES (1, 'rejected');
    `);
    db.close();

    const result = inspectDbStateHygiene(dbPath);
    assert.equal(result.employerHistoryFitStaleMatches, 1);
    assert.equal(result.falseFitStaleMatches, 1);
    assert.equal(result.ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("evaluateTruthEquations enforces algebraic coherence and NEVER silently passes on missing UI observations", () => {
  // 1) Clean green snapshot passes all 6 equations
  const clean = evaluateTruthEquations({
    headerNeedsYouBadge: 4,
    needsYouWorkbenchCount: 4,
    sqlActionableNeedsYouCount: 4,
    homeApplyWorking: 5,
    homeApplyWorkingDisplayed: 1,
    sqlActiveInFlight: 1,
    homeWaitingNeedsYou: 2,
    homeWaitingReady: 1,
    homeWaitingResumeApproval: 1,
    homeReadyToApply: 7,
    sqlBulkApplyReadyApprovedCount: 7,
    shortlistedApprovedBulkReadyCount: 7,
    applicationsReadyCount: 1,
    sqlActionableReadyApplicationsCount: 1,
    archivedLeakedNeedsYouCount: 0,
    externalBrowser: {
      status: {
        pinnedBrowserId: "win-chrome-1",
        pinnedBrowserOnline: true,
        pairedBrowsers: [{ id: "win-chrome-1", connected: true }],
      },
      statusPillText: "Connected · Google Chrome",
      inUseCount: 1,
      feedbackText: "",
    },
  });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.issues, []);
  assert.deepEqual(clean.missingObservations, []);
  assert.equal(clean.checkedEquations.length, 6);

  // 2) Missing UI observations when SQLite > 0 MUST fail deterministically
  const missing = evaluateTruthEquations({
    headerNeedsYouBadge: null,
    needsYouWorkbenchCount: null,
    sqlActionableNeedsYouCount: 3,
    homeApplyWorking: null,
    sqlActiveInFlight: 1,
    homeWaitingNeedsYou: 1,
    homeWaitingReady: 1,
    homeWaitingResumeApproval: 0,
    homeReadyToApply: null,
    sqlBulkApplyReadyApprovedCount: 5,
    shortlistedApprovedBulkReadyCount: null,
    applicationsReadyCount: null,
    sqlActionableReadyApplicationsCount: 1,
    archivedLeakedNeedsYouCount: null,
  });
  assert.equal(missing.ok, false);
  const missingKinds = new Set(missing.issues.map((i) => i.kind));
  for (const expectedKind of [
    "missing_ui_observation:headerNeedsYouBadge",
    "missing_ui_observation:needsYouWorkbenchCount",
    "missing_ui_observation:homeApplyWorking",
    "missing_ui_observation:homeReadyToApply",
    "missing_ui_observation:shortlistedApprovedBulkReadyCount",
    "missing_ui_observation:applicationsReadyCount",
    "missing_ui_observation:archivedLeakedNeedsYouCount",
  ]) {
    assert.ok(missingKinds.has(expectedKind), `Expected ${expectedKind}`);
  }

  // 3) Ghost "Apply is working" caught when sqlActiveInFlight === 0
  const ghostWorking = evaluateTruthEquations({
    homeApplyWorking: 3,
    homeApplyWorkingDisplayed: 2,
    sqlActiveInFlight: 0,
    homeWaitingNeedsYou: 1,
    homeWaitingReady: 0,
    homeWaitingResumeApproval: 0,
  });
  assert.equal(ghostWorking.ok, false);
  const ghostKinds = new Set(ghostWorking.issues.map((i) => i.kind));
  assert.ok(ghostKinds.has("ghost_home_apply_working"));
  assert.ok(ghostKinds.has("ghost_home_apply_working_copy"));

  // 4) homeReadyToApply vs Shortlisted Approved bulk eligibility & Applications Ready mismatch
  const mismatches = evaluateTruthEquations({
    homeReadyToApply: 2,
    sqlBulkApplyReadyApprovedCount: 4,
    shortlistedApprovedBulkReadyCount: 4,
    applicationsReadyCount: 3,
    homeWaitingReady: 1,
    archivedLeakedNeedsYouCount: 2,
    externalBrowser: {
      status: {
        pinnedBrowserId: "orphaned-mac-id",
        pinnedBrowserOnline: false,
        pairedBrowsers: [{ id: "win-chrome-1", connected: true }],
      },
      statusPillText: "Connected · Google Chrome",
      inUseCount: 1,
      feedbackText: "",
    },
  });
  assert.equal(mismatches.ok, false);
  const mismatchKinds = new Set(mismatches.issues.map((i) => i.kind));
  assert.ok(mismatchKinds.has("home_ready_to_apply_vs_sqlite_mismatch"));
  assert.ok(mismatchKinds.has("home_ready_to_apply_vs_shortlisted_approved_mismatch"));
  assert.ok(mismatchKinds.has("applications_ready_vs_home_waiting_ready_mismatch"));
  assert.ok(mismatchKinds.has("archived_leaked_into_needs_you"));
  assert.ok(
    mismatchKinds.has(
      "settings_claims_connected_while_pinned_offline_or_orphaned",
    ),
  );
  assert.ok(
    mismatchKinds.has("settings_claims_in_use_for_unpinned_or_orphaned_browser"),
  );
});

test("evaluateCrossScreenCounts catches missing UI observations when SQLite > 0", () => {
  const missingApproval = evaluateCrossScreenCounts({
    homeNeedsApprovalCount: null,
    shortlistedNeedsApprovalCount: null,
    sqlNeedsApprovalCount: 4,
    headerNeedsYouBadge: null,
    needsYouWorkbenchCount: null,
    sqlActionableNeedsYouCount: 2,
  });
  const kinds = new Set(missingApproval.map((i) => i.kind));
  assert.ok(kinds.has("missing_ui_observation:homeNeedsApprovalCount"));
  assert.ok(kinds.has("missing_ui_observation:shortlistedNeedsApprovalCount"));
  assert.ok(kinds.has("missing_ui_observation:headerNeedsYouBadge"));
  assert.ok(kinds.has("missing_ui_observation:needsYouWorkbenchCount"));

  // SQLite === 0 does not complain if UI banner isn't rendered (null)
  const zeroSql = evaluateCrossScreenCounts({
    homeNeedsApprovalCount: null,
    shortlistedNeedsApprovalCount: null,
    sqlNeedsApprovalCount: 0,
    headerNeedsYouBadge: 0,
    needsYouWorkbenchCount: 0,
    sqlActionableNeedsYouCount: 0,
  });
  assert.deepEqual(zeroSql, []);
});

test("readSqlTruthSnapshot matches real product schema (dismissed=0, HELD_UP_BY_NEEDS_YOU, DECLINED_TEXT_SQL, REAPPROVED_AFTER_STOP, CAN_QUEUE_BULK_APPLICATION)", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-truth-sql-"));
  try {
    const dbPath = path.join(dir, "job-finder.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE profile_settings (id INTEGER PRIMARY KEY, resume_application_mode TEXT, write_resumes_on_shortlist INTEGER);
      CREATE TABLE profile_goals (id INTEGER PRIMARY KEY, tailoring_mode TEXT);
      CREATE TABLE jobs (id INTEGER PRIMARY KEY, stage TEXT, stage_at INTEGER, company TEXT, title TEXT, hide_owner TEXT);
      CREATE TABLE resumes (job_id INTEGER PRIMARY KEY, level TEXT, state TEXT, approved_at INTEGER, updated_at INTEGER, draft_json TEXT);
      CREATE TABLE applications (
        id INTEGER PRIMARY KEY, job_id INTEGER, state TEXT, error TEXT,
        disposition TEXT, posting_closed INTEGER DEFAULT 0, submitted_at INTEGER,
        submission_outcome_json TEXT, site_quota_paused INTEGER DEFAULT 0,
        attempt INTEGER DEFAULT 0, updated_at INTEGER
      );
      CREATE TABLE application_details (application_id INTEGER PRIMARY KEY, execution_json TEXT, review_json TEXT);
      CREATE TABLE tracker (job_id INTEGER PRIMARY KEY, status TEXT, archived_at INTEGER);
      CREATE TABLE needs_you (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, resolved_at INTEGER, parked_at INTEGER);
      CREATE TABLE application_needs_you (application_id INTEGER NOT NULL, attempt INTEGER NOT NULL, field_key TEXT NOT NULL, task_id INTEGER NOT NULL);
      CREATE TABLE application_answer_runs (id INTEGER PRIMARY KEY, application_id INTEGER, dismissed INTEGER NOT NULL DEFAULT 0);

      INSERT INTO profile_settings VALUES (1, 'tailored_per_job', 1);
      INSERT INTO profile_goals VALUES (1, 'balanced');

      -- Job 1: Approved ready, no application -> bulk-apply ready
      INSERT INTO jobs VALUES (1, 'resume', 2000, 'Acme', 'SWE', NULL);
      INSERT INTO resumes VALUES (1, 'tailored', 'ready', 2000, 2000, '{"ok":true}');

      -- Job 2: Approved ready with older skipped/stopped application -> reapprovedAfterStop -> STILL bulk-apply ready!
      INSERT INTO jobs VALUES (2, 'resume', 3000, 'Beta', 'SWE', NULL);
      INSERT INTO resumes VALUES (2, 'tailored', 'ready', 3000, 3000, '{"ok":true}');
      INSERT INTO applications (id, job_id, state, error, disposition, updated_at) VALUES (20, 2, 'stopped', 'Skipped in Needs you.', 'skipped', 1000);

      -- Job 3: Queued application awaiting Aggressive resume approval -> NOT active in-flight
      INSERT INTO jobs VALUES (3, 'shortlisted', 2000, 'Gamma', 'SWE', NULL);
      INSERT INTO resumes VALUES (3, 'aggressive', 'ready', NULL, 2000, '{"ok":true}');
      INSERT INTO applications (id, job_id, state, updated_at) VALUES (30, 3, 'queued', 2000);

      -- Job 4: Running application (not held up) -> active in-flight = 1
      INSERT INTO jobs VALUES (4, 'shortlisted', 2000, 'Delta', 'SWE', NULL);
      INSERT INTO resumes VALUES (4, 'tailored', 'ready', 2000, 2000, '{"ok":true}');
      INSERT INTO applications (id, job_id, state, updated_at) VALUES (40, 4, 'running', 2000);

      -- Job 5: Legitimate error-free empty-form ready application -> actionable ready = 1
      INSERT INTO jobs VALUES (5, 'shortlisted', 2000, 'Epsilon', 'SWE', NULL);
      INSERT INTO applications (id, job_id, state, error, updated_at) VALUES (50, 5, 'ready', NULL, 2000);
      INSERT INTO application_details VALUES (50, '{"summary":"Email draft ready"}', '{"answers":[],"attachments":[]}');

      -- Job 6: Legacy declined ready application ('Did not apply...') -> unfilled/stale, NOT actionable ready
      INSERT INTO jobs VALUES (6, 'shortlisted', 2000, 'Zeta', 'SWE', NULL);
      INSERT INTO applications (id, job_id, state, error, updated_at) VALUES (60, 6, 'ready', 'Did not apply because not eligible', 2000);

      -- Job 7: Archived job with undismissed answer run (dismissed=0) -> flagged in sqlArchivedAnswerRunJobIds
      INSERT INTO jobs VALUES (7, 'applied', 2000, 'Omega', 'SWE', NULL);
      INSERT INTO applications (id, job_id, state, updated_at) VALUES (70, 7, 'stopped', 2000);
      INSERT INTO tracker VALUES (7, 'not_sent', 2500);
      INSERT INTO application_answer_runs VALUES (700, 70, 0);

      -- Job 8: Archived job with DISMISSED answer run (dismissed=1) -> NOT flagged in sqlArchivedAnswerRunJobIds
      INSERT INTO jobs VALUES (8, 'applied', 2000, 'Theta', 'SWE', NULL);
      INSERT INTO applications (id, job_id, state, updated_at) VALUES (80, 8, 'stopped', 2000);
      INSERT INTO tracker VALUES (8, 'not_sent', 2500);
      INSERT INTO application_answer_runs VALUES (800, 80, 1);

      -- Job 9: Queued application held up by open sign_in task (HELD_UP_BY_NEEDS_YOU) -> NOT active in-flight!
      INSERT INTO jobs VALUES (9, 'shortlisted', 2000, 'Iota', 'SWE', NULL);
      INSERT INTO applications (id, job_id, state, attempt, updated_at) VALUES (90, 9, 'queued', 1, 2000);
      INSERT INTO needs_you VALUES (900, 'sign_in', NULL, NULL);
      INSERT INTO application_needs_you VALUES (90, 1, 'sign_in', 900);

      -- Job 10: Approved ready with older failed+blocked row, later re-approved -> reapprovedAfterStop -> bulk-apply ready!
      INSERT INTO jobs VALUES (10, 'resume', 4000, 'Kappa', 'SWE', NULL);
      INSERT INTO resumes VALUES (10, 'tailored', 'ready', 4000, 4000, '{"ok":true}');
      INSERT INTO applications (id, job_id, state, disposition, updated_at) VALUES (100, 10, 'failed', 'blocked', 1000);

      -- Job 11: Approved ready with AI-access-waiting failed row (APPLICATION_AWAITS_AI) -> NOT bulk-apply ready!
      INSERT INTO jobs VALUES (11, 'resume', 2000, 'Lambda', 'SWE', NULL);
      INSERT INTO resumes VALUES (11, 'tailored', 'ready', 2000, 2000, '{"ok":true}');
      INSERT INTO applications (id, job_id, state, error, updated_at) VALUES (110, 11, 'failed', 'No AI model is available right now.', 2000);

      -- Job 12: Approved ready with archived tracker row -> excluded from bulk-apply ready!
      INSERT INTO jobs VALUES (12, 'resume', 2000, 'Mu', 'SWE', NULL);
      INSERT INTO resumes VALUES (12, 'tailored', 'ready', 2000, 2000, '{"ok":true}');
      INSERT INTO tracker VALUES (12, 'not_sent', 2100);

      -- Job 13: Ready row with verbatim DECLINED_TEXT_SQL ('The model finished without sending...') -> NOT actionable ready!
      INSERT INTO jobs VALUES (13, 'shortlisted', 2000, 'Nu', 'SWE', NULL);
      INSERT INTO applications (id, job_id, state, error, updated_at) VALUES (130, 13, 'ready', 'The model finished without sending the form.', 2000);

      -- Job 14: Ready row with filled answers whose detail mentions 'not eligible' (not verbatim decline) -> STILL actionable ready!
      INSERT INTO jobs VALUES (14, 'shortlisted', 2000, 'Xi', 'SWE', NULL);
      INSERT INTO applications (id, job_id, state, error, updated_at) VALUES (140, 14, 'ready', NULL, 2000);
      INSERT INTO application_details VALUES (140, '{"summary":"Checked not eligible note and filled form"}', '{"answers":[{"q":"x","a":"y"}],"attachments":[]}');

      -- Job 15 & 16: Approved job at 'Nimbus Systems Inc.' blocked behind open sibling Needs you task at 'Nimbus'
      INSERT INTO jobs VALUES (15, 'resume', 2000, 'Nimbus Systems Inc.', 'Staff SWE', NULL);
      INSERT INTO resumes VALUES (15, 'tailored', 'ready', 2000, 2000, '{"ok":true}');
      INSERT INTO jobs VALUES (16, 'applied', 2000, 'Nimbus', 'SWE', NULL);
      INSERT INTO applications (id, job_id, state, updated_at) VALUES (160, 16, 'needs_you', 2000);
      INSERT INTO needs_you VALUES (160, 'question', NULL, NULL);
      INSERT INTO application_needs_you VALUES (160, 0, 'notice', 160);
    `);
    db.close();

    const snap = readSqlTruthSnapshot(dbPath);
    assert.equal(snap.available, true);
    assert.equal(snap.sqlActiveInFlight, 1);
    assert.equal(snap.sqlBulkApplyReadyApprovedCount, 4);
    assert.deepEqual(snap.sqlBulkApplyReadyApprovedIds, [1, 2, 10, 15]);
    assert.equal(snap.sqlBulkApplyReadyUnblockedCount, 3);
    assert.deepEqual(snap.sqlBulkApplyReadyUnblockedIds, [1, 2, 10]);
    assert.equal(snap.sqlActionableReadyApplicationsCount, 2);
    assert.equal(snap.sqlUnfilledOrStaleReadyCount, 2);
    assert.deepEqual(snap.sqlArchivedTrackerJobIds, [7, 8, 12]);
    assert.deepEqual(snap.sqlArchivedAnswerRunJobIds, [7]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("buildFinalScreenTruthSummary never writes ok=true on Gate W error/fail/not-executed and surfaces status in council-brief", () => {
  const errSummary = buildFinalScreenTruthSummary({
    screenTruthSummary: null,
    gateWResult: {
      id: "gate_w_human_workflows",
      status: "HARNESS_ERROR",
      detail: "Error: no such column: ar.dismissed_at",
    },
    finishedAt: "2026-12-21T20:00:00.000Z",
    sha: "deadbeef",
    dataKind: "synthetic_scale",
  });
  assert.equal(errSummary.ok, false);
  assert.equal(errSummary.status, "HARNESS_ERROR");
  assert.match(errSummary.error, /dismissed_at/);
  assert.equal(errSummary.issues[0]?.kind, "gate_w_harness_error");

  const notExecuted = buildFinalScreenTruthSummary({
    screenTruthSummary: null,
    gateWResult: null,
    finishedAt: "2026-12-21T20:00:00.000Z",
    sha: "deadbeef",
    dataKind: "synthetic_quick",
  });
  assert.equal(notExecuted.ok, false);
  assert.equal(notExecuted.status, "NOT_EXECUTED");
  assert.equal(notExecuted.issues[0]?.kind, "gate_w_not_executed");

  const failEvenWithCleanSweep = buildFinalScreenTruthSummary({
    screenTruthSummary: {
      ok: true,
      checkedEquations: ["needs_you_coherence"],
      missingObservations: [],
      issues: [],
    },
    gateWResult: {
      id: "gate_w_human_workflows",
      status: "FAIL",
      detail: "1 workflow(s) failed: w4_assessment_status_notes_and_needs_a_date",
    },
    sha: "deadbeef",
    dataKind: "synthetic_scale",
  });
  assert.equal(failEvenWithCleanSweep.ok, false);
  assert.equal(failEvenWithCleanSweep.status, "FAIL");
  assert.equal(failEvenWithCleanSweep.issues[0]?.kind, "gate_w_fail");

  const brief = renderCouncilBriefMarkdown({
    verdict: { sha: "deadbeef", mode: "targeted", scope: "targeted", areas: ["home"], passed: false },
    manifest: { screenshots: [], clips: [], pdfs: [] },
    screenTruthSummary: errSummary,
  });
  const annotated = annotateCouncilBriefWithTruthStatus(brief, errSummary);
  assert.match(annotated, /\*\*Truth Equations Verdict:\*\* `FAIL`/);
  assert.match(annotated, /\*\*Gate W Truth Status:\*\* `HARNESS_ERROR` — Error: no such column: ar\.dismissed_at/);

  // DOM data-count parity checks inside evaluateTruthEquations
  const domDrift = evaluateTruthEquations({
    domParityChecks: [
      { metric: "homeApplyStepDataCount", domCount: 2, preloadCount: 5 },
      { metric: "applicationsReadyStageDataCount", domCount: null, preloadCount: 1 },
    ],
  });
  assert.equal(domDrift.ok, false);
  const domKinds = new Set(domDrift.issues.map((i) => i.kind));
  assert.ok(domKinds.has("dom_count_vs_preload_mismatch:homeApplyStepDataCount"));
  assert.ok(domKinds.has("missing_ui_observation:applicationsReadyStageDataCount"));
});

test("cloneProfileDataDir preserves messy-history shortlisted rows and does not filter promotions to zero-application rows", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { cloneProfileDataDir } = await import("./dogfood.mjs");
  const root = mkdtempSync(path.join(os.tmpdir(), "nestor-clone-messy-"));
  try {
    const src = path.join(root, "src");
    const dst = path.join(root, "dst");
    mkdirSync(src, { recursive: true });
    const draftJson = JSON.stringify({ summary: "x".repeat(150) });
    const db = new DatabaseSync(path.join(src, "job-finder.sqlite"));
    db.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY, stage TEXT, stage_at INTEGER, company TEXT, title TEXT);
      CREATE TABLE resumes (job_id INTEGER PRIMARY KEY, level TEXT, state TEXT, draft_json TEXT, updated_at INTEGER);
      CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER, state TEXT, submitted_at INTEGER);

      -- Existing messy-history shortlisted job (has historical stopped application): MUST stay untouched!
      INSERT INTO jobs VALUES (1, 'shortlisted', 1000, 'MessyCo', 'Staff Eng');
      INSERT INTO resumes VALUES (1, 'tailored', 'ready', '${draftJson}', 1000);
      INSERT INTO applications VALUES (10, 1, 'stopped', NULL);

      -- Found job with historical stopped application: SHOULD be eligible for unbiased promotion
      INSERT INTO jobs VALUES (2, 'found', 1000, 'RetryCo', 'Senior Eng');
      INSERT INTO resumes VALUES (2, 'tailored', 'ready', '${draftJson}', 2000);
      INSERT INTO applications VALUES (20, 2, 'stopped', NULL);

      -- Found job with submitted application: MUST NOT be promoted
      INSERT INTO jobs VALUES (3, 'found', 1000, 'SentCo', 'Principal Eng');
      INSERT INTO resumes VALUES (3, 'tailored', 'ready', '${draftJson}', 3000);
      INSERT INTO applications VALUES (30, 3, 'submitted', 3000);
    `);
    db.close();

    const cloned = cloneProfileDataDir(src, dst);
    assert.equal(cloned.existingShortlistedMessyCount, 1);
    assert.deepEqual(
      cloned.clonePromotedShortlisted.map((p) => p.id),
      [2],
    );

    const verifyDb = new DatabaseSync(path.join(dst, "job-finder.sqlite"), {
      readOnly: true,
    });
    const stages = Object.fromEntries(
      verifyDb
        .prepare("SELECT id, stage FROM jobs ORDER BY id")
        .all()
        .map((r) => [r.id, r.stage]),
    );
    verifyDb.close();
    assert.equal(stages[1], "shortlisted");
    assert.equal(stages[2], "shortlisted");
    assert.equal(stages[3], "found");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cloneProfileDataDir uses fast copyFileSync when -wal is absent or 0 bytes and VACUUM INTO when live -wal is non-empty", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { cloneProfileDataDir } = await import("./dogfood.mjs");
  const root = mkdtempSync(path.join(os.tmpdir(), "nestor-clone-wal-"));
  try {
    // Case 1: quiescent DB (no -wal or 0-byte -wal) -> fast copy_quiescent
    const srcQuiet = path.join(root, "src-quiet");
    const dstQuiet = path.join(root, "dst-quiet");
    mkdirSync(srcQuiet, { recursive: true });
    const quietDbPath = path.join(srcQuiet, "job-finder.sqlite");
    const qdb = new DatabaseSync(quietDbPath);
    qdb.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES (1, 'alpha');");
    qdb.close();
    writeFileSync(`${quietDbPath}-wal`, Buffer.alloc(0));

    const quietRes = cloneProfileDataDir(srcQuiet, dstQuiet);
    assert.equal(quietRes.cloneStrategy, "copy_quiescent");
    const checkQuiet = new DatabaseSync(path.join(dstQuiet, "job-finder.sqlite"), {
      readOnly: true,
    });
    assert.equal(checkQuiet.prepare("SELECT name FROM items WHERE id = 1").get()?.name, "alpha");
    checkQuiet.close();

    // Case 2: active WAL DB with uncheckpointed rows -> vacuum_into preserves WAL rows cleanly
    const srcWal = path.join(root, "src-wal");
    const dstWal = path.join(root, "dst-wal");
    mkdirSync(srcWal, { recursive: true });
    const walDbPath = path.join(srcWal, "job-finder.sqlite");
    const wdb = new DatabaseSync(walDbPath);
    wdb.exec("PRAGMA journal_mode = WAL;");
    wdb.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES (1, 'from-wal');");
    try {
      const walRes = cloneProfileDataDir(srcWal, dstWal);
      assert.equal(walRes.cloneStrategy, "vacuum_into");
      const checkWal = new DatabaseSync(path.join(dstWal, "job-finder.sqlite"), {
        readOnly: true,
      });
      assert.equal(checkWal.prepare("SELECT name FROM items WHERE id = 1").get()?.name, "from-wal");
      checkWal.close();
    } finally {
      wdb.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("computeGateAActiveWindowMs and shouldStopGateALoopEarly eliminate idle spinning without breaking explicit overrides", () => {
  // Default --full is 15s of navigation under a running Search, whatever --minutes says
  assert.equal(computeGateAActiveWindowMs({ mode: "full", minutes: 5, loadSeconds: null }), 15_000);
  assert.equal(computeGateAActiveWindowMs({ mode: "full", minutes: 1, loadSeconds: null }), 15_000);
  // Targeted and quick defaults unchanged
  assert.equal(computeGateAActiveWindowMs({ mode: "targeted", loadSeconds: null }), 15_000);
  assert.equal(computeGateAActiveWindowMs({ mode: "quick", loadSeconds: null }), 8_000);
  // fresh-start has 0 sites to search: 4s by default in every mode
  assert.equal(computeGateAActiveWindowMs({ mode: "full", loadSeconds: null, isFreshStart: true }), 4_000);
  assert.equal(computeGateAActiveWindowMs({ mode: "targeted", loadSeconds: null, isFreshStart: true }), 4_000);
  assert.equal(computeGateAActiveWindowMs({ mode: "quick", loadSeconds: null, isFreshStart: true }), 4_000);
  // Explicit --load-seconds honors up to 90s, on fresh-start too
  assert.equal(computeGateAActiveWindowMs({ mode: "full", loadSeconds: 60 }), 60_000);
  assert.equal(computeGateAActiveWindowMs({ mode: "full", loadSeconds: 120 }), 90_000);
  assert.equal(computeGateAActiveWindowMs({ mode: "full", loadSeconds: 30, isFreshStart: true }), 30_000);
  assert.equal(computeGateAActiveWindowMs({ mode: "targeted", loadSeconds: 4, isFreshStart: true }), 4_000);
  assert.equal(computeGateAActiveWindowMs({ mode: "targeted", loadSeconds: 4, isFreshStart: false }), 5_000);

  const stop = (overrides) =>
    shouldStopGateALoopEarly({
      mode: "full",
      loadSecondsExplicit: false,
      elapsedMs: 9_500,
      cycleIdx: 5,
      navCycleLength: 5,
      workloadObservedRunning: true,
      searchRunning: false,
      ...overrides,
    });
  // Early exit only when --full, no explicit --load-seconds, >=9s, every route in
  // the nav cycle visited, workload observed, and search finished
  assert.equal(stop({}), true);
  assert.equal(stop({ elapsedMs: 9_000 }), true);
  // Must NOT stop early while Search is still running
  assert.equal(stop({ elapsedMs: 14_000, cycleIdx: 12, searchRunning: true }), false);
  // Must NOT stop early before 9s or before every route was exercised
  assert.equal(stop({ elapsedMs: 8_999, cycleIdx: 12 }), false);
  assert.equal(stop({ elapsedMs: 14_000, cycleIdx: 4 }), false);
  assert.equal(stop({ elapsedMs: 14_000, cycleIdx: 2, navCycleLength: 3 }), false);
  // Must NOT stop early when no Search workload was ever observed (unless fresh-start)
  assert.equal(stop({ workloadObservedRunning: false }), false);
  assert.equal(stop({ workloadObservedRunning: false, isFreshStart: true }), true);
  // Must NOT stop early when --load-seconds was explicitly passed, or outside --full
  assert.equal(stop({ loadSecondsExplicit: true, elapsedMs: 20_000, cycleIdx: 12 }), false);
  assert.equal(stop({ mode: "targeted", elapsedMs: 20_000, cycleIdx: 12 }), false);
  assert.equal(stop({ mode: "quick", elapsedMs: 20_000, cycleIdx: 12 }), false);
});

// Runs `settleAndProbeEvidenceInPage` against a small fake renderer whose clock
// only advances on animation frames (16ms each) and timers.
async function runSettleInFakeRenderer(animations, opts = {}, { datasetTheme = "light" } = {}) {
  const saved = {};
  const names = [
    "document",
    "window",
    "performance",
    "requestAnimationFrame",
    "setTimeout",
    "getComputedStyle",
    "DocumentTimeline",
    "MouseEvent",
    "HTMLElement",
  ];
  for (const name of names) saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  let now = 0;
  const queue = [];
  const schedule = (fn, delay) => queue.push({ at: now + delay, fn });
  class FakeDocumentTimeline {}
  class FakeHTMLElement {}
  const dispatched = [];
  const active = new FakeHTMLElement();
  active.blurred = false;
  active.blur = () => {
    active.blurred = true;
  };
  const root = { dataset: { theme: datasetTheme }, style: { colorScheme: datasetTheme } };
  const fakeDocument = {
    documentElement: root,
    activeElement: active,
    body: { dispatchEvent: (event) => dispatched.push(event) },
    querySelector: (selector) => (selector === '[role="tooltip"]' ? {} : null),
    querySelectorAll: () => [],
    getAnimations: () =>
      animations.filter(
        (anim) =>
          (anim.startsAt === undefined || now >= anim.startsAt) &&
          (anim.endsAt === undefined || now < anim.endsAt),
      ),
  };
  const define = (name, value) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("document", fakeDocument);
  define("window", { innerWidth: 1280, innerHeight: 720 });
  define("performance", { now: () => now });
  define("requestAnimationFrame", (fn) => schedule(fn, 16));
  define("setTimeout", (fn, delay = 0) => schedule(fn, delay));
  define("getComputedStyle", () => ({ position: "static" }));
  define("DocumentTimeline", FakeDocumentTimeline);
  define("MouseEvent", class FakeMouseEvent {});
  define("HTMLElement", FakeHTMLElement);
  try {
    const pending = settleAndProbeEvidenceInPage(opts);
    let resolved;
    Promise.resolve(pending).then((value) => {
      resolved = value;
    });
    for (let guard = 0; guard < 10_000 && resolved === undefined; guard += 1) {
      await Promise.resolve();
      if (resolved !== undefined) break;
      if (queue.length === 0) break;
      queue.sort((x, y) => x.at - y.at);
      const next = queue.shift();
      now = Math.max(now, next.at);
      next.fn(now);
      await Promise.resolve();
    }
    return { state: resolved, now, dispatched, active, root };
  } finally {
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  }
}

function fakeAnimation({
  duration = 150,
  iterations = 1,
  delay = 0,
  localTime = delay,
  startsAt,
  endsAt,
  playState = "running",
  hiddenRoute = false,
  inert = false,
  rendered = true,
  scrollDriven = false,
  name = "fade",
} = {}) {
  return {
    playState,
    animationName: name,
    startsAt,
    endsAt,
    get timeline() {
      // Resolved lazily so it is an instance of the fake class installed for the run.
      return scrollDriven ? {} : new globalThis.DocumentTimeline();
    },
    effect: {
      getComputedTiming: () => ({
        duration,
        iterations,
        delay,
        localTime,
        activeDuration: duration * iterations,
      }),
      target: {
        tagName: "DIV",
        isConnected: true,
        closest: (selector) => {
          if (hiddenRoute && selector.includes('[data-kept-route="hidden"]')) return {};
          if (inert && selector === "[inert]") return {};
          return null;
        },
        checkVisibility: () => rendered,
      },
    },
  };
}

test("settleAndProbeEvidenceInPage waits for finite visible animations and never stalls on loops", async () => {
  assert.equal(ANIMATION_SETTLE_DEFAULT_MAX_MS, 450);
  assert.equal(ANIMATION_SETTLE_MAX_FINITE_DURATION_MS, 1200);

  // Nothing animating: resolves after one painted frame with zero animation wait.
  const idle = await runSettleInFakeRenderer([], { maxMs: 450 });
  assert.equal(idle.state.settle.waitedMs, 0);
  assert.equal(idle.state.settle.timedOut, false);
  assert.equal(idle.state.settle.initialCount, 0);
  assert.equal(idle.now, 16);
  assert.deepEqual(idle.state.viewport, { w: 1280, h: 720 });

  // A 150ms dialog fade is waited out, then one more frame paints its final state.
  const fade = await runSettleInFakeRenderer([fakeAnimation({ endsAt: 150 })], { maxMs: 450 });
  assert.equal(fade.state.settle.timedOut, false);
  assert.equal(fade.state.settle.initialCount, 1);
  assert.equal(fade.state.settle.pendingCount, 0);
  assert.ok(fade.state.settle.waitedMs >= 128 && fade.state.settle.waitedMs <= 160);
  assert.ok(fade.now >= 160 && fade.now <= 192);

  // A transition that only starts on the paint frame (a React commit after the
  // hop's own blur or theme re-assert) is caught by the re-check, not missed.
  const lateStart = await runSettleInFakeRenderer(
    [fakeAnimation({ startsAt: 10, endsAt: 130, name: "late-fade" })],
    { maxMs: 450 },
  );
  assert.equal(lateStart.state.settle.initialCount, 0);
  assert.equal(lateStart.state.settle.timedOut, false);
  assert.ok(lateStart.state.settle.waitedMs >= 112);
  assert.ok(lateStart.now >= 144);

  // Spinners, slow pulses, scroll-driven effects, paused and unrendered animations never stall it.
  const ignored = await runSettleInFakeRenderer(
    [
      fakeAnimation({ iterations: Infinity, name: "spin" }),
      fakeAnimation({ duration: Infinity, name: "forever" }),
      fakeAnimation({ duration: 1201, name: "slow-pulse" }),
      // Three 500ms ripples run 1.5s in total.
      fakeAnimation({ duration: 500, iterations: 3, name: "ripple" }),
      // 320ms ring that only starts after a 4.8s delay: nothing moves until then.
      fakeAnimation({ duration: 320, delay: 4800, localTime: 900, name: "ring-in" }),
      fakeAnimation({ scrollDriven: true, name: "scroll-fade" }),
      fakeAnimation({ playState: "paused" }),
      fakeAnimation({ playState: "finished" }),
      fakeAnimation({ hiddenRoute: true }),
      fakeAnimation({ rendered: false }),
    ],
    { maxMs: 450 },
  );
  assert.equal(ignored.state.settle.initialCount, 0);
  assert.equal(ignored.state.settle.waitedMs, 0);
  assert.equal(ignored.now, 16);

  // Inert but still on screen (exiting dialog, collapsing notice) is waited for.
  const inertExit = await runSettleInFakeRenderer(
    [fakeAnimation({ inert: true, endsAt: 120, name: "dialog-exit" })],
    { maxMs: 450 },
  );
  assert.equal(inertExit.state.settle.initialCount, 1);
  assert.ok(inertExit.state.settle.waitedMs >= 112);
  assert.equal(inertExit.state.settle.timedOut, false);

  // A short start delay that ends inside the wait is waited out with its animation.
  const shortDelay = await runSettleInFakeRenderer(
    [fakeAnimation({ duration: 100, delay: 80, localTime: 0, endsAt: 180, name: "staggered" })],
    { maxMs: 450 },
  );
  assert.equal(shortDelay.state.settle.initialCount, 1);
  assert.ok(shortDelay.state.settle.waitedMs >= 160);
  assert.equal(shortDelay.state.settle.timedOut, false);

  // A finite animation at the 1200ms limit still counts; past the budget the
  // capture proceeds and the unfinished animation is reported, never hidden.
  const slow = await runSettleInFakeRenderer(
    [fakeAnimation({ duration: 1200, endsAt: 1200, name: "long-slide" })],
    { maxMs: 450 },
  );
  assert.equal(slow.state.settle.timedOut, true);
  assert.equal(slow.state.settle.pendingCount, 1);
  assert.deepEqual(slow.state.settle.pending, ["long-slide@div"]);
  assert.ok(slow.state.settle.waitedMs >= 450 && slow.state.settle.waitedMs < 480);

  // The same hop clears a stray tooltip and focus ring and re-asserts the theme.
  const prepared = await runSettleInFakeRenderer(
    [],
    { maxMs: 450, dismissTooltip: true, blur: true, theme: "dark" },
    { datasetTheme: "light" },
  );
  assert.equal(prepared.dispatched.length, 1);
  assert.equal(prepared.active.blurred, true);
  assert.equal(prepared.root.dataset.theme, "dark");
  assert.equal(prepared.root.style.colorScheme, "dark");
  const kept = await runSettleInFakeRenderer([], { maxMs: 450, dismissTooltip: false, blur: false });
  assert.equal(kept.dispatched.length, 0);
  assert.equal(kept.active.blurred, false);
  assert.equal(kept.root.dataset.theme, "light");
});

test("waitForAnimationsSettled is one page.evaluate hop and degrades without throwing", async () => {
  const calls = [];
  const settle = await waitForAnimationsSettled({
    evaluate: async (fn, arg) => {
      calls.push({ fn, arg });
      return { settle: { waitedMs: 96, timedOut: false, initialCount: 2, pendingCount: 0, pending: [] } };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, settleAndProbeEvidenceInPage);
  assert.deepEqual(calls[0].arg, { maxMs: 450, maxFiniteDurationMs: 1200 });
  assert.equal(settle.waitedMs, 96);

  const custom = [];
  await waitForAnimationsSettled(
    { evaluate: async (_fn, arg) => (custom.push(arg), { settle: {} }) },
    { maxMs: 200 },
  );
  assert.equal(custom[0].maxMs, 200);

  const failed = await waitForAnimationsSettled({
    evaluate: async () => {
      throw new Error("Target closed");
    },
  });
  assert.equal(failed.unavailable, true);
  assert.equal(failed.timedOut, false);
});

test("captureWindowPngBuffer reuses one CDP session per page and falls back to capturePage", async () => {
  const PNG = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(40, 7),
  ]);
  const makePage = ({ failSends = 0, data = PNG.toString("base64") } = {}) => {
    const stats = { sessions: 0, sends: [], mouseMoves: 0, playwrightShots: 0 };
    let remainingFailures = failSends;
    const page = {
      stats,
      mouse: { move: async () => void (stats.mouseMoves += 1) },
      once: () => {},
      context: () => ({
        newCDPSession: async () => {
          stats.sessions += 1;
          const session = new EventEmitter();
          session.send = async (method, params) => {
            stats.sends.push({ method, params });
            if (remainingFailures > 0) {
              remainingFailures -= 1;
              throw new Error("Target closed");
            }
            return { data };
          };
          page.lastSession = session;
          return session;
        },
      }),
      screenshot: async () => {
        stats.playwrightShots += 1;
        return Buffer.from("playwright");
      },
    };
    return page;
  };
  const ELECTRON_PNG = Buffer.from("electron-capturePage-png");
  const makeApp = () => {
    const app = { capturePageCalls: 0 };
    app.browserWindow = async () => ({
      evaluate: async () => {
        app.capturePageCalls += 1;
        return ELECTRON_PNG.toString("base64");
      },
    });
    return app;
  };

  // Fast path: lossless PNG straight from CDP, one session for many captures.
  const page = makePage();
  const app = makeApp();
  const first = await captureWindowPngBuffer(app, page);
  const second = await captureWindowPngBuffer(app, page, { cursorAlreadyParked: true });
  assert.ok(first.equals(PNG));
  assert.ok(second.equals(PNG));
  assert.equal(page.stats.sessions, 1);
  assert.equal(app.capturePageCalls, 0);
  assert.deepEqual(page.stats.sends[0], {
    method: "Page.captureScreenshot",
    params: { format: "png", optimizeForSpeed: true },
  });
  // The cursor is parked once per capture unless the caller already parked it.
  assert.equal(page.stats.mouseMoves, 1);

  // A detached session is dropped and re-attached on the next capture.
  page.lastSession.emit("Inspector.detached");
  await captureWindowPngBuffer(app, page, { keepHover: true });
  assert.equal(page.stats.sessions, 2);
  assert.equal(page.stats.mouseMoves, 1);

  // One CDP error: that capture falls back to Electron capturePage(), the next retries CDP.
  const flaky = makePage({ failSends: 1 });
  const flakyApp = makeApp();
  const fallback = await captureWindowPngBuffer(flakyApp, flaky);
  assert.ok(fallback.equals(ELECTRON_PNG));
  assert.equal(flakyApp.capturePageCalls, 1);
  const recovered = await captureWindowPngBuffer(flakyApp, flaky);
  assert.ok(recovered.equals(PNG));
  assert.equal(flaky.stats.sessions, 2);
  assert.equal(flakyApp.capturePageCalls, 1);

  // A page whose CDP capture keeps failing stops paying for retries.
  const broken = makePage({ failSends: 99 });
  const brokenApp = makeApp();
  for (let i = 0; i < 4; i += 1) {
    assert.ok((await captureWindowPngBuffer(brokenApp, broken)).equals(ELECTRON_PNG));
  }
  assert.equal(broken.stats.sends.length, 2);
  assert.equal(brokenApp.capturePageCalls, 4);
  assert.equal(await captureCdpPngBuffer(broken), null);

  // Non-PNG CDP payloads are rejected instead of being written as evidence.
  const garbage = makePage({ data: Buffer.from("not a png at all, definitely not").toString("base64") });
  const garbageApp = makeApp();
  assert.ok((await captureWindowPngBuffer(garbageApp, garbage)).equals(ELECTRON_PNG));
  assert.equal(await captureCdpPngBuffer(null), null);
});

test("decodePngRgb partial row decode + pre-decoded checkRegionPainted matches full decode and report renders phaseTimingsMs", async () => {
  // Build a minimal valid 40x80 RGBA PNG with a painted bar in rows 4..16 and blank rows below
  const w = 40;
  const h = 80;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const rowOff = y * (w * 4 + 1);
    raw[rowOff] = 0; // filter None
    for (let x = 0; x < w; x += 1) {
      const p = rowOff + 1 + x * 4;
      const isInk = y >= 6 && y <= 14 && x >= 6 && x <= 26 && (x + y) % 2 === 0;
      raw[p] = isInk ? 20 : 250;
      raw[p + 1] = isInk ? 20 : 250;
      raw[p + 2] = isInk ? 20 : 250;
      raw[p + 3] = 255;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 6; // RGBA
  const pngBuf = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);

  const partial = decodePngRgb(pngBuf, 22);
  assert.equal(partial.rgbRows.length, 22);
  const directRes = checkRegionPainted(pngBuf, { x: 4, y: 4, width: 30, height: 14 });
  const preDecodedRes = checkRegionPainted(
    pngBuf,
    { x: 4, y: 4, width: 30, height: 14 },
    { decodedPng: partial },
  );
  assert.equal(directRes.painted, true);
  assert.deepEqual(preDecodedRes, directRes);

  // Verify waitForUiSettled invokes page.evaluate with frame count
  let evaluatedFrames = null;
  await waitForUiSettled(
    {
      evaluate: async (_fn, n) => {
        evaluatedFrames = n;
      },
      waitForTimeout: async () => {},
    },
    { frames: 2 },
  );
  assert.equal(evaluatedFrames, 2);

  // Verify renderReportMarkdown includes Phase Timings summary when phaseTimingsMs is present
  const md = renderReportMarkdown({
    sha: "abc123456",
    dirty: false,
    mode: "full",
    scope: "full",
    areas: ["home"],
    allAreasCovered: true,
    videoIncluded: true,
    installEligible: true,
    preset: "scale",
    network: "block",
    host: "test-host",
    platform: "win32",
    dataKind: "synthetic_scale",
    dbBytes: 1024 * 1024,
    aiMode: "scripted",
    loadOn: true,
    passed: true,
    startedAt: "2026-12-22T00:00:00.000Z",
    finishedAt: "2026-12-22T00:02:00.000Z",
    phaseTimingsMs: { setup: 3200, gateA: 24500, evidence: 31000 },
    gates: [],
  });
  assert.match(md, /\*\*Phase Timings:\*\* setup=3\.2s, gateA=24\.5s, evidence=31\.0s/);
});

test("gate_b_applications_unconfirmed_filter places Unconfirmed in exactly one spot and never passes on a row or menu it could not read", () => {
  const kinds = (snapshot) =>
    evaluateApplicationsUnconfirmedFilter(snapshot).map((v) => v.kind);
  // In the list's row with room, or in the menu when the row is full: both fine.
  assert.deepEqual(
    kinds({ layout: "list", inRow: true, inMenu: false, roomPx: 357, chipPx: 100 }),
    [],
  );
  assert.deepEqual(
    kinds({ layout: "list", inRow: false, inMenu: true, roomPx: 51, chipPx: 100 }),
    [],
  );
  // The owner's report: in the menu at 1050 with ~350px free in the row.
  assert.deepEqual(
    kinds({ layout: "list", inRow: false, inMenu: true, roomPx: 357, chipPx: 100 }),
    ["applications_unconfirmed_filter_hidden_with_room"],
  );
  // Room for the chip alone is not room for it in the row: there it also
  // takes its divider, gaps and focus ring.
  assert.deepEqual(
    kinds({ layout: "list", inRow: false, inMenu: true, roomPx: 124, chipPx: 100 }),
    [],
  );
  assert.deepEqual(
    kinds({ layout: "list", inRow: false, inMenu: false, roomPx: 40, chipPx: null }),
    ["applications_unconfirmed_filter_unreachable"],
  );
  assert.deepEqual(
    kinds({ layout: "list", inRow: true, inMenu: true, roomPx: 357, chipPx: 100 }),
    ["applications_unconfirmed_filter_duplicated"],
  );
  // The board keeps the chip in its one filter row; room is not its concern.
  assert.deepEqual(kinds({ layout: "board", inRow: true, inMenu: false }), []);
  assert.deepEqual(
    kinds({ layout: "board", inRow: false, inMenu: false, roomPx: 400, chipPx: 100 }),
    ["applications_unconfirmed_filter_unreachable"],
  );

  // A menu that did not open, or has no button, is a finding with the chip
  // in the row too: the check did not see the menu, so it cannot clear it.
  assert.deepEqual(
    kinds({
      layout: "list",
      inRow: true,
      inMenu: null,
      menu: "The Filters menu did not open when its button was pressed",
      roomPx: 357,
      chipPx: 100,
    }),
    ["applications_filters_menu_unreadable"],
  );
  assert.equal(
    evaluateApplicationsUnconfirmedFilter({
      layout: "list",
      inRow: false,
      inMenu: null,
      menu: "The Filters button was not found",
    })[0].detail,
    "The Filters button was not found",
  );
  // No filter row, or one that is neither the list's nor the board's.
  assert.deepEqual(kinds({ layout: null }), ["applications_filter_row_unreadable"]);
  assert.deepEqual(kinds({}), ["applications_filter_row_unreadable"]);

  const inRow = {
    layout: "list",
    inRow: true,
    inMenu: false,
    roomPx: 357,
    chipPx: 100,
    rowsShown: 12,
  };
  const passed = evaluateUnconfirmedFilterOutcome({
    snapshots: [
      { width: 1280, ...inRow },
      { width: 1050, ...inRow, inRow: false, inMenu: true, roomPx: 51 },
    ],
  });
  assert.equal(passed.status, "PASS");
  assert.equal(passed.required, true);
  assert.match(passed.detail, /1280px \(list\): Unconfirmed is in the filter row/);
  assert.match(passed.detail, /1050px \(list\): Unconfirmed is in the Filters menu/);

  // One width unreadable fails the gate, whatever the other width showed.
  const menuShut = evaluateUnconfirmedFilterOutcome({
    snapshots: [
      { width: 1280, ...inRow },
      {
        width: 1050,
        ...inRow,
        inMenu: null,
        menu: "The Filters menu did not open when its button was pressed",
      },
    ],
  });
  assert.equal(menuShut.status, "FAIL");
  assert.equal(menuShut.required, true);
  assert.deepEqual(menuShut.failures, [
    "applications@1050:applications_filters_menu_unreadable",
  ]);

  // Where the board was showing, its row is read and then the list's. The
  // board's row alone never checks the rule about room, so it cannot pass.
  const onBoard = { layout: "board", inRow: true, inMenu: false, rowsShown: 0 };
  const boardThenList = evaluateUnconfirmedFilterOutcome({
    snapshots: [
      { width: 1280, ...onBoard },
      { width: 1280, ...inRow },
      { width: 1050, ...inRow },
    ],
  });
  assert.equal(boardThenList.status, "PASS");
  assert.match(boardThenList.detail, /1280px \(board\): Unconfirmed is in the filter row/);
  const boardOnly = evaluateUnconfirmedFilterOutcome({
    snapshots: [
      { width: 1280, ...onBoard },
      { width: 1280, ...onBoard },
      { width: 1050, ...onBoard },
    ],
  });
  assert.equal(boardOnly.status, "FAIL");
  assert.equal(boardOnly.required, true);
  assert.deepEqual(boardOnly.failures, [
    "applications:applications_stage_row_not_shown",
  ]);
  assert.deepEqual(
    evaluateUnconfirmedFilterOutcome({
      snapshots: [
        { width: 1280, ...onBoard, inRow: false },
        { width: 1280, ...inRow },
      ],
    }).failures,
    ["applications@1280(board):applications_unconfirmed_filter_unreachable"],
  );

  // No filter row on the synthetic seed, or beside listed applications, fails.
  for (const options of [
    { isSyntheticSeed: true, rowsShown: 0 },
    { isSyntheticSeed: false, rowsShown: 9 },
    { isSyntheticSeed: false, rowsShown: null },
  ]) {
    const unread = evaluateUnconfirmedFilterOutcome({
      isSyntheticSeed: options.isSyntheticSeed,
      snapshots: [
        { width: 1280, layout: null, rowsShown: options.rowsShown },
        { width: 1050, layout: null, rowsShown: options.rowsShown },
      ],
    });
    assert.equal(unread.status, "FAIL");
    assert.equal(unread.required, true);
    assert.deepEqual(unread.failures, [
      "applications@1280:applications_filter_row_unreadable",
      "applications@1050:applications_filter_row_unreadable",
    ]);
  }
  // A real profile with no applications at all has no filter to place.
  const nothing = evaluateUnconfirmedFilterOutcome({
    isSyntheticSeed: false,
    snapshots: [
      { width: 1280, layout: null, rowsShown: 0 },
      { width: 1050, layout: null, rowsShown: 0 },
    ],
  });
  assert.equal(nothing.status, "UNEXERCISED");
  assert.equal(nothing.required, false);
  // No snapshot at all is the harness's failure, never a pass.
  assert.equal(
    evaluateUnconfirmedFilterOutcome({ snapshots: [] }).status,
    "HARNESS_ERROR",
  );
});

test("gate_b_application_send_numbering passes only on several sends read from the page and says when there were none to read", () => {
  const kinds = (entries) => evaluateSendNumbering(entries).map((v) => v.kind);
  const newest = "2026-12-09T12:20:00.000Z";
  const oldest = "2026-12-09T12:18:00.000Z";
  // The receipts list the one in effect first, then newest first.
  assert.deepEqual(
    kinds([
      { number: 2, text: "Send 2 of 2", attemptedAt: newest },
      { number: 1, text: "Send 1 of 2", attemptedAt: oldest },
    ]),
    [],
  );
  // An older confirmed send leads the list and is still send 1.
  assert.deepEqual(
    kinds([
      { number: 1, text: "Send 1 of 3", attemptedAt: oldest },
      { number: 3, text: "Send 3 of 3", attemptedAt: "2026-12-09T12:25:00.000Z" },
      { number: 2, text: "Send 2 of 3", attemptedAt: newest },
    ]),
    [],
  );
  // The owner's report: numbered in the order listed, newest as "Send 1 of 2".
  assert.deepEqual(
    kinds([
      { number: 1, text: "Send 1 of 2", attemptedAt: newest },
      { number: 2, text: "Send 2 of 2", attemptedAt: oldest },
    ]),
    ["application_send_numbered_against_time"],
  );
  assert.deepEqual(
    kinds([
      { number: 2, text: "Send 2 of 2", attemptedAt: newest },
      { number: 2, text: "Send 2 of 2", attemptedAt: oldest },
    ]),
    ["application_send_numbers_not_one_each"],
  );
  assert.deepEqual(
    kinds([
      { number: 2, text: "Send 1 of 2", attemptedAt: newest },
      { number: 1, text: "Send 1 of 2", attemptedAt: oldest },
    ]),
    ["application_send_label_mismatch"],
  );
  // One label, or none, is nothing to compare. The outcome below decides
  // what a run with nothing to compare is called; it is never a pass.
  assert.deepEqual(kinds([]), []);
  assert.deepEqual(
    kinds([{ number: 1, text: "Send 1 of 1", attemptedAt: oldest }]),
    [],
  );

  const found = { jobId: 41, applicationId: 7, sends: 2 };
  const search = { readable: true, total: 312, looked: 3, found };
  const right = [
    { number: 2, text: "Send 2 of 2", attemptedAt: newest },
    { number: 1, text: "Send 1 of 2", attemptedAt: oldest },
  ];
  const passed = evaluateSendNumberingOutcome({ search, labels: right });
  assert.equal(passed.status, "PASS");
  assert.equal(passed.required, true);

  // No application with several sends: not exercised, and not required.
  for (const none of [
    { readable: true, total: 0, looked: 0, found: null },
    { readable: true, total: 312, looked: 40, found: null },
  ]) {
    const outcome = evaluateSendNumberingOutcome({ search: none, labels: [] });
    assert.equal(outcome.status, "UNEXERCISED");
    assert.equal(outcome.required, false);
    assert.ok(
      outcome.detail.startsWith(
        `None of the ${none.looked} applications looked at (of ${none.total})`,
      ),
    );
  }
  // Labels on the page without an application found to own them prove nothing.
  assert.equal(
    evaluateSendNumberingOutcome({
      search: { readable: true, total: 5, looked: 5, found: null },
      labels: right,
    }).status,
    "UNEXERCISED",
  );

  // The applications could not be listed: a failure, not a skipped check.
  for (const unread of [
    null,
    undefined,
    { readable: false, reason: "the app offers no read of its applications" },
  ]) {
    const outcome = evaluateSendNumberingOutcome({ search: unread, labels: [] });
    assert.equal(outcome.status, "FAIL");
    assert.equal(outcome.required, true);
    assert.deepEqual(outcome.failures, [
      "applications:application_sends_unreadable",
    ]);
  }

  // The application has two sends on record but its details show fewer labels.
  for (const shown of [[], right.slice(0, 1)]) {
    const outcome = evaluateSendNumberingOutcome({ search, labels: shown });
    assert.equal(outcome.status, "FAIL");
    assert.equal(outcome.required, true);
    assert.deepEqual(outcome.failures, [
      "applications:application_send_labels_missing",
    ]);
  }

  // The owner's report, read from an opened application.
  const backwards = evaluateSendNumberingOutcome({
    search,
    labels: [
      { number: 1, text: "Send 1 of 2", attemptedAt: newest },
      { number: 2, text: "Send 2 of 2", attemptedAt: oldest },
    ],
  });
  assert.equal(backwards.status, "FAIL");
  assert.deepEqual(backwards.failures, [
    "applications:application_send_numbered_against_time",
  ]);
});

test("the two Applications checks are their own gates, run with the Applications area only", () => {
  for (const id of [
    "gate_b_applications_unconfirmed_filter",
    "gate_b_application_send_numbering",
  ]) {
    assert.ok(DOGFOOD_INVARIANT_IDS.includes(id), `Missing invariant ${id}`);
    assert.deepEqual(
      DOGFOOD_AREAS.filter((area) => area.invariants.includes(id)).map(
        (area) => area.id,
      ),
      ["applications"],
    );
  }
  // A send-numbering result that found nothing to test does not block a run,
  // and does not count as a pass either.
  const executed = DOGFOOD_INVARIANTS.map((m) => ({
    id: m.id,
    bugRef: m.bugRef,
    gate: m.gate,
    status: m.id === "gate_b_application_send_numbering" ? "UNEXERCISED" : "PASS",
    pass: m.id !== "gate_b_application_send_numbering",
    required: m.id !== "gate_b_application_send_numbering",
    detail: "ok",
  }));
  const reconciled = reconcileVerdictGates({
    executedGates: executed,
    mode: "full",
    areas: DOGFOOD_AREA_IDS,
    liveAi: true,
    videoIncluded: true,
  });
  const numbering = reconciled.gates.find(
    (g) => g.id === "gate_b_application_send_numbering",
  );
  assert.equal(numbering?.status, "UNEXERCISED");
  assert.equal(numbering?.required, false);
  assert.equal(numbering?.pass, false);
  // The same gate missing from a run it belongs to is the harness's error.
  const missing = reconcileVerdictGates({
    executedGates: executed.filter(
      (g) => g.id !== "gate_b_application_send_numbering",
    ),
    mode: "full",
    areas: DOGFOOD_AREA_IDS,
    liveAi: true,
    videoIncluded: true,
  }).gates.find((g) => g.id === "gate_b_application_send_numbering");
  assert.equal(missing?.status, "HARNESS_ERROR");
  assert.equal(missing?.required, true);
});
