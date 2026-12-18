import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { buildLaunchEnv, extractAllowedAiHosts } from "./dogfood.mjs";
import {
  DOGFOOD_INVARIANT_IDS,
  DOGFOOD_INVARIANTS,
  DOGFOOD_STATUSES,
  auditResumeText,
  buildFfmpegSmoothnessArgs,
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

  const sandbox = {
    require: (id) =>
      ({
        "node:module": { _load() {} },
        "node:fs": fsMock,
        "node:path": {
          join: (...parts) => parts.join("/"),
          basename: (value) => value.split("/").at(-1),
        },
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
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(
    readFileSync(new URL("./instance-patch.cjs", import.meta.url), "utf8"),
    sandbox,
  );

  return {
    fetch: sandbox.fetch,
    releaseScoreboardReads: sandbox.__nestorReleaseScoreboardReads,
    forwardedCalls,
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
