import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import util from "node:util";
import vm from "node:vm";
import { deflateSync } from "node:zlib";
import {
  DOGFOOD_PRESETS,
  buildLaunchEnv,
  extractAllowedAiHosts,
  parseDogfoodArgs,
} from "./dogfood.mjs";
import {
  DOGFOOD_INVARIANT_IDS,
  DOGFOOD_INVARIANTS,
  DOGFOOD_STATUSES,
  auditBannerButtons,
  auditResumeText,
  buildFfmpegSmoothnessArgs,
  checkRegionPainted,
  computeHeaderDriftPx,
  computeNextScrollDirection,
  computeSmoothnessFrameMetrics,
  createCompanionPairingClientCrypto,
  isAppGeneratedResumePdf,
  scanForRawDevText,
  toFileImportHref,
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
  assert.equal(DOGFOOD_INVARIANTS.length, 34);
  for (const requiredId of [
    "gate_a_memory_and_process_ceiling",
    "gate_a_no_focus_theft",
    "gate_a_cls_and_header_stability",
    "gate_b_transition_stability",
    "gate_c_no_raw_dev_text",
    "gate_c_count_agreement_and_banners",
    "gate_c_overflow_and_wheel_scroll",
    "gate_c_control_occlusion",
    "gate_c_list_paint_and_packing",
    "gate_c_scroll_void",
    "gate_c_control_geometry_and_dividers",
    "gate_f_restart_persistence",
    "gate_f_companion_sync_and_staleness",
    "gate_f_live_assistant_shell",
    "gate_f_in_flight_nav_survival",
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
