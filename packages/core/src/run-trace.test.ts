import { afterEach, expect, test, vi } from "vitest";
import { traceSafe, traceEvent, traceArtifact } from "./run-trace";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isVerificationMailboxUrl,
  setVerificationPagePrivate,
  withVerificationPrivacy,
  setAuxiliaryVerificationTraceOmitted,
  traceApplyLifecycle,
  tracePrivateToolProgress,
  withTraceScope,
  markVerificationPrivate,
  verificationIsPrivate,
  holdVerificationTrace,
  rememberVerificationSecret,
  rememberPrivateMailboxText,
  snapshotObservedMailboxTexts,
  wasObservedInPrivateMailbox,
  redactVerificationData,
  sanitizeDurableMailboxEvidence,
} from "./run-trace";
afterEach(() => vi.unstubAllEnvs());

const traceLines = (dir: string): Record<string, unknown>[] =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) =>
      readFileSync(path.join(dir, file), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );

test("verification lifecycle records keep only origin, outcome and an opaque send reference", async () => {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), "nestor-verification-lifecycle-"),
  );
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const privateData = {
    url: "https://some-user:some-password@apply.example.test/verify/925318?token=private-token",
    sendCallId: "model-reported-925318",
    mailboxSubject: "Email verification code 925318",
    body: "Private message text",
    cookie: "private-cookie",
  };
  try {
    await withTraceScope({ runId: "application_1_attempt_2" }, () =>
      withVerificationPrivacy(() => {
        setAuxiliaryVerificationTraceOmitted(true);
        traceApplyLifecycle({
          ...privateData,
          event: "verification_wait",
          outcome: "waiting",
        });
        traceApplyLifecycle({
          ...privateData,
          event: "verification_wait",
          outcome: "handed_off",
        });
        traceApplyLifecycle({
          ...privateData,
          event: "verification_resolved",
          outcome: "confirmed",
        });
        return Promise.resolve();
      }),
    );
    const lines = traceLines(dir);
    const sendCallIdHash = lines[0]?.sendCallIdHash;
    expect(sendCallIdHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(lines).toEqual(
      [
        ["verification_wait", "waiting"],
        ["verification_wait", "handed_off"],
        ["verification_resolved", "confirmed"],
      ].map(([event, outcome]) => ({
        event,
        outcome,
        sendCallIdHash,
        origin: "https://apply.example.test",
        runId: "application_1_attempt_2",
        at: expect.any(String) as unknown,
        pid: process.pid,
        seq: expect.any(Number) as unknown,
      })),
    );
    expect(JSON.stringify(lines)).not.toMatch(
      /925318|some-user|some-password|private-token|private-cookie|Private message text/u,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a mailbox window's evidence is written when the run ends with only the code it used masked, and other runs write at once", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-mailbox-trace-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const code = randomBytes(5).toString("hex");
  const image = `data:image/png;base64,${Buffer.from(code).toString("base64")}`;
  try {
    await Promise.all([
      withVerificationPrivacy(async () => {
        markVerificationPrivate();
        await Promise.resolve();
        const request = {
          model: "deepseek-v4.1-flash",
          messages: [{ content: `Mailbox message: your code is ${code}` }],
          images: [{ dataUrl: image, label: "Mailbox viewport" }],
        };
        traceEvent("provider_request", { request });
        const shot = traceArtifact("shots", Buffer.from(code), "png", {
          mailboxPage: true,
        });
        traceEvent("page_snapshot", {
          shot,
          visibleText: `Inbox: ${code}`,
          mailboxPage: true,
        });
        // The live payload is untouched; nothing is on disk yet.
        expect(request.messages[0]?.content).toContain(code);
        expect(
          traceLines(dir).filter((line) => line.event === "provider_request"),
        ).toEqual([]);
        rememberVerificationSecret(code);
        expect(
          JSON.stringify(
            redactVerificationData({ reason: `Entered ${code}` }),
          ).includes(code),
        ).toBe(false);
      }),
      withVerificationPrivacy(async () => {
        await Promise.resolve();
        traceEvent("other_run", { request: "Other task facts" });
        expect(
          traceLines(dir).find((line) => line.event === "other_run"),
        ).toMatchObject({ request: "Other task facts" });
      }),
    ]);
    const lines = traceLines(dir);
    const raw = JSON.stringify(lines);
    expect(raw.includes(code)).toBe(false);
    expect(lines.find((line) => line.event === "provider_request")).toEqual(
      expect.objectContaining({
        request: {
          model: "deepseek-v4.1-flash",
          messages: [
            { content: "Mailbox message: your code is [code omitted]" },
          ],
          images: [
            {
              dataUrl: "[image omitted: code used]",
              label: "Mailbox viewport",
            },
          ],
        },
      }),
    );
    expect(lines.find((line) => line.event === "page_snapshot")).toMatchObject({
      shot: null,
      omitted: "verification privacy",
    });
    expect(existsSync(path.join(dir, "shots"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a mailbox window without a code keeps its requests, tool payloads and images", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-mailbox-send-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const image = `data:image/png;base64,${Buffer.from("compose").toString("base64")}`;
  try {
    await withVerificationPrivacy(async () => {
      markVerificationPrivate();
      await Promise.resolve();
      traceEvent("provider_request", {
        request: { model: "deepseek-v4.1-flash", images: [{ dataUrl: image }] },
      });
      traceEvent("tool_call", {
        name: "submit_application",
        arguments: JSON.stringify({ ref: "send" }),
        result: "Send ledger: sendCallId=send-1",
      });
      const shot = traceArtifact("shots", Buffer.from("png"), "png", {
        mailboxPage: true,
      });
      traceEvent("page_snapshot", {
        shot,
        url: "https://mail.google.com/mail/u/0/#inbox?compose=new",
        visibleText: "Message sent",
        mailboxPage: true,
      });
    });
    const lines = traceLines(dir);
    expect(lines.map((line) => line.event)).toEqual([
      "provider_request",
      "tool_call",
      "page_snapshot",
    ]);
    expect(lines[0]).toMatchObject({
      request: { model: "deepseek-v4.1-flash", images: [{ dataUrl: image }] },
    });
    expect(lines[1]).toMatchObject({
      name: "submit_application",
      arguments: '{"ref":"send"}',
      result: "Send ledger: sendCallId=send-1",
    });
    expect(lines[2]).toMatchObject({ visibleText: "Message sent" });
    expect(lines[2]).not.toHaveProperty("mailboxPage");
    expect(existsSync(path.join(dir, String(lines[2]!.shot)))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a code typed one box at a time is masked as the joined code", async () => {
  await withVerificationPrivacy(async () => {
    markVerificationPrivate();
    await Promise.resolve();
    for (const digit of "481516") rememberVerificationSecret(digit);
    expect(
      redactVerificationData({ text: "Your code is 481516 (sent 2026-11-07)" }),
    ).toEqual({ text: "Your code is [code omitted] (sent 2026-11-07)" });
  });
});

test("trace arguments mask verification box writes while retaining ordinary one-character values", () =>
  withVerificationPrivacy(() => {
    rememberVerificationSecret("Z", "c3");
    rememberVerificationSecret("Q", "c4");
    rememberVerificationSecret("7", "c5");
    const argumentsJson = JSON.stringify({
      fields: [
        { tool: "type", ref: "c3", text: "Z" },
        { tool: "type", ref: "c4", text: "Q" },
        { tool: "type", ref: "c8", text: "Q" },
      ],
    });
    expect(
      traceSafe({
        arguments: argumentsJson,
        keypress: { ref: "c5", key: "7" },
      }),
    ).toEqual({
      arguments: JSON.stringify({
        fields: [
          { tool: "type", ref: "c3", text: "[secret omitted]" },
          { tool: "type", ref: "c4", text: "[secret omitted]" },
          { tool: "type", ref: "c8", text: "Q" },
        ],
      }),
      keypress: { ref: "c5", key: "[secret omitted]" },
    });
    return Promise.resolve();
  }));

test("trace redacts underscore verification controls and retains postal codes", () => {
  expect(
    traceSafe([
      { name: "verification_code", value: "482913", nativeValue: "482913" },
      { name: "security_code", value: "735162", nativeValue: "735162" },
      { name: "postal_code", value: "90210", nativeValue: "90210" },
    ]),
  ).toEqual([
    {
      name: "verification_code",
      value: "[secret omitted]",
      nativeValue: "[secret omitted]",
    },
    {
      name: "security_code",
      value: "[secret omitted]",
      nativeValue: "[secret omitted]",
    },
    { name: "postal_code", value: "90210", nativeValue: "90210" },
  ]);
});

test("URL credentials are masked without consuming neighbouring JSON fields", () => {
  expect(
    traceSafe(
      '{"origin":"https://wd103.myworkdayjobs.com","username":"person@gmail.com"}',
    ),
  ).toBe(
    '{"origin":"https://wd103.myworkdayjobs.com","username":"person@gmail.com"}',
  );
  expect(traceSafe("https://user:pass@example.test/path")).toBe(
    "https://[secret omitted]@example.test/path",
  );
});
test("one-time link tokens are masked; ordinary job and page addresses stay readable", () => {
  const token =
    "Xk9fQ2mLp7Rt4Vw8Zb3Nc6Hd1Js5Ga0Ye2Uo4Ii7Lk9Mn3Bv6Cx8Tq1Wr5Ep0Za2Sd4Fg6Hj8Kl0Pq3Rs5Tu7Vw9Xy1Za3Bc5De";
  const masked = {
    // R8 05: the Workday activation link from the account email.
    workday: [
      `https://jdpa.wd501.myworkdayjobs.com/JDPower/activate/${token}/?redirect=%2Fen-US%2FJDPower%2Fjob`,
      "https://jdpa.wd501.myworkdayjobs.com/JDPower/activate/[secret omitted]/?redirect=%2Fen-US%2FJDPower%2Fjob",
    ],
    reset: [
      "https://app.example.test/users/password/reset/MQ/5xk-1f2e3d4c5b6a79881a2b3c4d5e6f7a8b",
      "https://app.example.test/users/password/reset/MQ/[secret omitted]",
    ],
    verify: [
      "https://careers.example.test/verify-email?verification_code=482913&email=a%40b.test",
      "https://careers.example.test/verify-email?verification_code=[secret omitted]&email=a%40b.test",
    ],
    magic: [
      "https://jobs.example.test/login?magic_token=abc123def456",
      "https://jobs.example.test/login?magic_token=[secret omitted]",
    ],
    fragment: [
      "https://auth.example.test/callback#access_token=eyJhbGci.eyJzdWIi.sig",
      "https://auth.example.test/callback#access_token=[secret omitted]",
    ],
    opaque: [
      `https://login.example.test/l/${token}`,
      "https://login.example.test/l/[secret omitted]",
    ],
  };
  for (const [input, output] of Object.values(masked))
    expect(traceSafe(input)).toBe(output);
  expect(
    traceSafe(JSON.stringify({ text: `Open ${masked.workday[0]}.` })),
  ).toBe(JSON.stringify({ text: `Open ${masked.workday[1]}.` }));
  for (const kept of [
    "https://jdpa.wd501.myworkdayjobs.com/en-US/JDPower/job/UK---Remote-AV/Software-Engineer_R-100576/apply/applyManually",
    "https://circle.wd1.myworkdayjobs.com/en-US/Circle/job/San-Francisco---remote-first-in-US/Distinguished-Software-Engineer_JR100849",
    "https://job-boards.greenhouse.io/monumentsoftwareinc/jobs/4959710007/confirmation",
    "https://jobs.lever.co/acme/8f3e2d1c-4b5a-4c6d-9e8f-0a1b2c3d4e5f/apply",
    "https://candidateportal.ceipal.com/job-details/cVbpJOo00RXqqaubHy2xKhYqVIRFkfn1PmqGmlQs58M",
    "https://himalayas.app/companies/xperteez-technology/jobs/sr-full-stack-software-engineer-remote-6677362412",
    "https://kombo-api.notion.site/Join-Kombo-05435d42f09a4b85b2083ae2266543af?pvs=4",
    "https://www.arbeitnow.com/jobs/companies/mozilla/staff-software-engineer-firefox-enterprise-365209/apply",
    "https://job-boards.greenhouse.io/mozilla/jobs/8142616?utm_source=arbeitnow.com&ref=arbeitnow.com",
    "https://www.indeed.com/viewjob?jk=4f8c2a9e1b3d5f70&from=serp",
  ])
    expect(traceSafe(kept)).toBe(kept);
});

test("signed URL credentials are redacted inside provider payloads and embedded links", () => {
  const parameters = [
    "X-Amz-Signature",
    "X-Amz-Credential",
    "X-Amz-Security-Token",
    "X-Goog-Signature",
    "X-Goog-Credential",
    "Signature",
    "GoogleAccessId",
    "sig",
    "token",
    "access_token",
    "id_token",
    "auth",
    "key",
    "policy",
    "Policy",
    "Key-Pair-Id",
    "Expires",
    "X-Amz%2dCredential",
  ];
  const prefix = "https://uploads.example.test/cv.pdf?partNumber=1&";
  const url =
    prefix +
    parameters.map((key, index) => `${key}=signed-value-${index}`).join("&");
  const masked =
    prefix + parameters.map((key) => `${key}=[secret omitted]`).join("&");
  const payload = {
    request: JSON.stringify({ content: `Upload to ${url}`, url }),
  };
  const expected = {
    request: JSON.stringify({ content: `Upload to ${masked}`, url: masked }),
  };
  expect(traceSafe(payload)).toEqual(expected);
  expect(traceSafe(expected)).toEqual(expected);
});
test("trace omits credentials, MFA answers and private reasoning but retains the person's facts", () => {
  vi.stubEnv("NESTOR_TEST_API_KEY", "test-api-secret");
  const text = JSON.stringify(
    traceSafe({
      model: "deepseek",
      reasoning: { effort: "high" },
      reasoning_content: "PRIVATE",
      continuation: { kind: "reasoning_content", text: "PRIVATE" },
      headers: {
        Authorization: "Bearer test-api-secret",
        Cookie: "cookie-secret",
      },
      body: "My experience",
      tool: JSON.stringify({
        password: "password-secret",
        label: "MFA code",
        value: "123456",
      }),
      url: "https://example.test/?code=oauth-secret",
      output: [
        { type: "reasoning", text: "PRIVATE" },
        { type: "message", text: "Visible answer" },
      ],
    }),
  );
  for (const secret of [
    "PRIVATE",
    "test-api-secret",
    "password-secret",
    "cookie-secret",
    "123456",
    "oauth-secret",
  ])
    expect(text).not.toContain(secret);
  for (const fact of ["My experience", "Visible answer", "high"])
    expect(text).toContain(fact);
});
test("an environment secret is masked as its own token, never inside another word", () => {
  // Windows CI images set PGPASSWORD=root machine-wide.
  vi.stubEnv("PGPASSWORD", "root");
  vi.stubEnv("NESTOR_TEST_API_KEY", "sk-test.key+1");
  expect(
    traceSafe({
      description: "a button, link, custom element, shadow-root control",
      path: "/srv/rootfs/app",
      login: "user root on db",
      header: "key=sk-test.key+1&x=1",
      quoted: '{"note":"sk-test.key+1"}',
      longer: "sk-test.key+12",
    }),
  ).toEqual({
    description: "a button, link, custom element, shadow-root control",
    path: "/srv/rootfs/app",
    login: "user [secret omitted] on db",
    header: "key=[secret omitted]&x=1",
    quoted: '{"note":"[secret omitted]"}',
    longer: "sk-test.key+12",
  });
});
test("unwritable evidence cannot change execution", () => {
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", "\0");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(() => traceEvent("test", { value: 1 })).not.toThrow();
  warn.mockRestore();
});

test("ordinary JSON message formatting and credential tool schemas remain exact", () => {
  const content = '{\n  "ordinary": "profile facts"\n}';
  expect(traceSafe(content)).toBe(content);
  const tools = {
    properties: {
      password: { type: "string", description: "A schema, not a secret value" },
    },
  };
  expect(traceSafe(tools)).toEqual(tools);
  const applicationState = {
    continuation: {
      url: "https://example.test/step-2",
      completedFields: ["name"],
    },
  };
  expect(traceSafe(applicationState)).toEqual(applicationState);
});

test("async work spawned inside an outer privacy run gets its own lifecycle after the outer run ends", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-zombie-privacy-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    let runDeferred!: () => void;
    const deferredReady = new Promise<void>((resolve) => {
      runDeferred = resolve;
    });
    let deferredChain!: Promise<void>;

    await withVerificationPrivacy(async () => {
      await Promise.resolve();
      // Mirrors inventory search scheduling long-lived card-wave work inside onCards.
      deferredChain = deferredReady.then(async () => {
        await withVerificationPrivacy(async () => {
          await Promise.resolve();
          markVerificationPrivate();
          expect(verificationIsPrivate()).toBe(true);
          traceEvent("inner_private_event", { step: 1 });
        });
        expect(verificationIsPrivate()).toBe(false);
        traceEvent("after_inner_event", { step: 2 });
        await withVerificationPrivacy(async () => {
          await Promise.resolve();
          expect(verificationIsPrivate()).toBe(false);
          traceEvent("later_listing_event", { step: 3 });
        });
      });
    });

    runDeferred();
    await deferredChain;

    const lines = traceLines(dir);
    expect(lines.map((line) => line.event)).toEqual([
      "inner_private_event",
      "after_inner_event",
      "later_listing_event",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent nested privacy runs stay isolated while the outer run is still active", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-concurrent-privacy-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    let releaseOuter!: () => void;
    let releaseInner!: () => void;
    const outerDone = new Promise<void>((resolve) => {
      releaseOuter = resolve;
    });
    const innerDone = new Promise<void>((resolve) => {
      releaseInner = resolve;
    });
    let innerEntered!: () => void;
    const innerReady = new Promise<void>((resolve) => {
      innerEntered = resolve;
    });
    let innerPromise!: Promise<void>;

    const outerPromise = withVerificationPrivacy(async () => {
      innerPromise = Promise.resolve().then(() =>
        withVerificationPrivacy(async () => {
          markVerificationPrivate();
          expect(verificationIsPrivate()).toBe(true);
          traceEvent("inner_held", { secret: "ok" });
          innerEntered();
          await innerDone;
        }),
      );
      await innerReady;
      expect(verificationIsPrivate()).toBe(false);
      traceEvent("outer_immediate", { step: "inventory" });
      expect(traceLines(dir).map((line) => line.event)).toEqual([
        "outer_immediate",
      ]);
      await outerDone;
    });

    releaseOuter();
    await outerPromise;
    // Inner run is still active; its held event must remain held until inner ends.
    expect(
      traceLines(dir).filter((line) => line.event === "inner_held"),
    ).toEqual([]);

    releaseInner();
    await innerPromise;
    expect(traceLines(dir).map((line) => line.event)).toEqual([
      "outer_immediate",
      "inner_held",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a late callback on a released privacy store cannot re-arm privacy or swallow traces", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-released-privacy-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    let runLate!: () => void;
    const lateReady = new Promise<void>((resolve) => {
      runLate = resolve;
    });
    let lateWork!: Promise<void>;

    await withVerificationPrivacy(async () => {
      await Promise.resolve();
      lateWork = lateReady.then(() => {
        markVerificationPrivate();
        rememberVerificationSecret("998877");
        expect(verificationIsPrivate()).toBe(false);
        expect(holdVerificationTrace(() => {})).toBe(false);
        traceEvent("post_release_event", { ok: true });
      });
    });

    runLate();
    await lateWork;

    expect(traceLines(dir).map((line) => line.event)).toEqual([
      "post_release_event",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unwritable artifact and event warnings include safe error diagnostics without secrets", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-unwritable-trace-"));
  const blockingFile = path.join(dir, "sk-secret-value-123");
  writeFileSync(blockingFile, "not a directory");
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", blockingFile);
  vi.stubEnv("NESTOR_TEST_API_KEY", "sk-secret-value-123");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(traceArtifact("shots", Buffer.from("png"), "png")).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "[run-trace] Could not persist an artifact; evidence is incomplete.",
      expect.stringMatching(/EEXIST|ENOTDIR|file already exists/iu),
    );
    expect(String(warn.mock.calls[0]?.[1] ?? "")).not.toContain(
      "sk-secret-value-123",
    );
    warn.mockClear();

    traceEvent("test", { value: 1 });
    expect(warn).toHaveBeenCalledWith(
      "[run-trace] Could not persist an event; evidence is incomplete.",
      expect.stringMatching(/EEXIST|ENOTDIR|file already exists/iu),
    );
    expect(String(warn.mock.calls[0]?.[1] ?? "")).not.toContain(
      "sk-secret-value-123",
    );
    warn.mockClear();

    vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
    expect(
      traceArtifact("shots", {} as unknown as Uint8Array, "png"),
    ).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "[run-trace] Could not persist an artifact; evidence is incomplete.",
      expect.stringMatching(/ERR_INVALID_ARG_TYPE/u),
    );
  } finally {
    warn.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("private tab progress is immediate and its trace cannot retain mailbox data", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-private-progress-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    await withVerificationPrivacy(async () => {
      traceEvent("tool_call_started", {
        name: "open_tab",
        arguments: '{"url":"https://mail.example.test/search?query=private"}',
      });
      setAuxiliaryVerificationTraceOmitted(true);
      await Promise.resolve();
      withTraceScope(
        { runId: "application_79_attempt_1", subject: "private scope subject" },
        () => tracePrivateToolProgress("press_key", "start", "tab1"),
      );
      traceEvent("provider_request", {
        request: "Message subject and code 123456",
      });
      expect(traceArtifact("shots", Buffer.from("private"), "png")).toBeNull();
      expect(traceLines(dir)).toEqual([
        expect.objectContaining({
          event: "tool_call_started",
          arguments: "[secret omitted]",
        }),
        expect.objectContaining({
          event: "private_tool_progress",
          name: "press_key",
          phase: "start",
          tabId: "tab1",
          runId: "application_79_attempt_1",
        }),
        expect.objectContaining({
          event: "provider_request",
          request: { payload: "[verification history omitted]" },
        }),
      ]);
      tracePrivateToolProgress("press_key", "finish", "tab1");
      setAuxiliaryVerificationTraceOmitted(false);
      expect(verificationIsPrivate()).toBe(false);
      traceEvent("provider_request", {
        request: "Message subject and code 123456",
      });
      traceEvent("page_snapshot", { visibleText: "Employer confirmation" });
    });
    expect(traceLines(dir)).toHaveLength(6);
    expect(traceLines(dir).at(-1)).toMatchObject({
      event: "page_snapshot",
      visibleText: "Employer confirmation",
    });
    const [progress] = traceLines(dir).filter(
      ({ event }) => event === "private_tool_progress",
    );
    expect(Object.keys(progress ?? {}).sort()).toEqual([
      "at",
      "event",
      "name",
      "phase",
      "pid",
      "runId",
      "seq",
      "tabId",
    ]);
    expect(JSON.stringify(traceLines(dir))).not.toMatch(
      /mail\.example\.test|private"|123456|private scope subject/u,
    );
    expect(existsSync(path.join(dir, "shots"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verification trace keeps dispatch counts and model telemetry while dropping every private payload", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-otp-telemetry-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const code = "487192";
  const url = "https://mail.example.test/private-inbox";
  const message = `Private mailbox snippet ${code} at ${url}`;
  const omitted = "[verification history omitted]";
  try {
    await withVerificationPrivacy(() => {
      setVerificationPagePrivate(true);
      setAuxiliaryVerificationTraceOmitted(true);
      withTraceScope(
        {
          runId: "application_79_attempt_1",
          applicationKey: "application_79",
          title: message,
        },
        () => {
          traceEvent("tool_call_started", {
            name: "read_page",
            arguments: message,
          });
          traceEvent("tool_call", {
            tool: "read_page",
            result: { snippet: message },
            durationMs: 12,
            outcome: "completed",
          });
          traceEvent("provider_request", {
            id: "79abc-request",
            ts: 790,
            purpose: "apply:read_page",
            endpoint: url,
            request: {
              model: "provider/example-model",
              reasoning_effort: "high",
              reasoning: { effort: "high", summary: message },
              messages: [{ content: message }],
              prompt: message,
              [message]: message,
            },
          });
          traceEvent("provider_response", {
            id: "79abc-request",
            durationMs: 124,
            httpStatus: 200,
            response: {
              model: "provider/example-model",
              output: [{ text: message }],
              usage: { input_tokens: 81, output_tokens: 24, title: message },
            },
          });
          traceEvent("provider_finished", {
            id: "79abc-request",
            model: "provider/example-model",
            effort: "high",
            reasoningEffort: "high",
            purpose: "apply:read_page",
            outcome: "completed",
            durationMs: 124,
            usage: {
              inputTokens: 81,
              outputTokens: 24,
              reasoningTokens: 3,
              body: message,
            },
          });
          traceEvent("page_snapshot", {
            shot: "shots/mailbox.png",
            screenshot: Buffer.from(message),
            url,
            body: message,
          });
          expect(
            traceArtifact("shots", Buffer.from(message), "png"),
          ).toBeNull();
        },
      );
      setAuxiliaryVerificationTraceOmitted(false);
      setVerificationPagePrivate(false);
      traceEvent("tool_call_started", { name: "click", arguments: message });
      traceEvent("model_turn_started", {
        request: { prompt: message, messages: [message] },
      });
      return Promise.resolve();
    });

    const lines = traceLines(dir);
    expect(lines.map(({ event }) => event)).toEqual([
      "tool_call_started",
      "tool_call",
      "provider_request",
      "provider_response",
      "provider_finished",
      "tool_call_started",
      "model_turn_started",
    ]);
    expect(lines[0]).toMatchObject({
      name: "read_page",
      arguments: omitted,
      pid: process.pid,
      applicationKey: "application_79",
      runId: "application_79_attempt_1",
      title: omitted,
    });
    expect(typeof lines[0]?.seq).toBe("number");
    expect(typeof lines[0]?.at).toBe("string");
    expect(lines[1]).toMatchObject({
      tool: "read_page",
      result: omitted,
      durationMs: 12,
      outcome: "completed",
    });
    expect(lines[2]).toMatchObject({
      id: "79abc-request",
      ts: 790,
      purpose: "apply:read_page",
      endpoint: omitted,
      request: {
        model: "provider/example-model",
        reasoning_effort: "high",
        reasoning: { effort: "high" },
        messages: omitted,
        prompt: omitted,
      },
    });
    expect(lines[3]).toMatchObject({
      id: "79abc-request",
      durationMs: 124,
      httpStatus: 200,
      response: {
        output: omitted,
        usage: { input_tokens: 81, output_tokens: 24 },
      },
    });
    expect(lines[4]).toMatchObject({
      effort: "high",
      reasoningEffort: "high",
      purpose: "apply:read_page",
      outcome: "completed",
      durationMs: 124,
      usage: { inputTokens: 81, outputTokens: 24, reasoningTokens: 3 },
    });
    expect(lines[5]).toMatchObject({ name: "click", arguments: omitted });
    expect(lines[6]).toMatchObject({
      request: { prompt: omitted, messages: omitted },
    });
    expect(JSON.stringify(lines)).not.toMatch(
      /487192|mail\.example\.test|Private mailbox snippet|mailbox\.png/u,
    );
    expect(existsSync(path.join(dir, "shots"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mailbox-read outputs and verification-code lookups are redacted while provider telemetry survives and exact typed OTPs are scrubbed across ours.reason and tool traces", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-tab-scoped-privacy-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const otp = "739184";
  const spacedOtp = "712 834";
  const mailUrl = "https://mail.google.com/mail/u/0/#inbox/msg999";
  const privateSubject = "Private Tax Statement 2026";
  const employerUrl = "https://jobs.eu.lever.co/example/abc-123/apply";
  const omitted = "[verification history omitted]";
  try {
    await withVerificationPrivacy(async () => {
      // 1. Mailbox tab reads and verification-code lookup outputs are redacted at trace-write time.
      setAuxiliaryVerificationTraceOmitted(true);
      rememberPrivateMailboxText(
        `Subject: ${privateSubject}\nYour verification code is ${otp}. Backup: ${spacedOtp}.`,
      );
      traceEvent("tool_call_started", {
        id: "call-mail-1",
        name: "open_tab",
        arguments: JSON.stringify({ url: mailUrl }),
      });
      traceEvent("tool_call", {
        id: "call-mail-1",
        name: "open_tab",
        arguments: JSON.stringify({ url: mailUrl }),
        result: `Page: ${mailUrl}\n${privateSubject}\nYour code is ${otp}`,
        durationMs: 410,
      });
      traceEvent("tool_call", {
        id: "call-lookup-1",
        name: "record_verification_code_lookup",
        arguments: JSON.stringify({ status: "matched" }),
        result: `Matched code ${otp} in mailbox`,
      });

      // Raw unvalidated provider_response_raw omits usage; validated provider_finished keeps exact-path accounting.
      traceEvent("provider_response_raw", {
        id: "req-raw-private",
        response: {
          model: "provider/example-model",
          choices: [{ message: { role: "assistant", content: `Code ${otp}` } }],
          usage: {
            prompt_tokens: 58660,
            completion_tokens: 412,
            cost: 0.005,
            opencode: {
              billing_source: "go",
              list_cost: 0.00499236,
              allowance: 0.00299542,
              tokens: { name: privateSubject, input: Number(otp) },
            },
          },
        },
      });
      traceEvent("provider_finished", {
        id: "req-finished-valid",
        model: "provider/example-model",
        outcome: "completed",
        durationMs: 215,
        usage: {
          inputTokens: 58660,
          cachedInputTokens: 54000,
          outputTokens: 412,
          reasoningTokens: 310,
          cost: 0,
          name: privateSubject,
          opencode: {
            billing_source: "go",
            list_cost: 0.00499236,
            allowance: 0.00299542,
            tokens: { name: privateSubject, input: Number(otp), output: 412 },
            secretField: privateSubject,
          },
        },
      });
      traceEvent("provider_response", {
        id: "req-response-evil-billing",
        durationMs: 120,
        httpStatus: 200,
        response: {
          model: "provider/example-model",
          usage: {
            input_tokens: 1000,
            output_tokens: 210,
            cost: 0.002,
            opencode: {
              billing_source: "leaked_private_billing_tag",
              list_cost: 0.0031,
              allowance: 0.00186,
              tokens: { name: "leaked_token_name", input: Number(otp) },
            },
          },
        },
      });

      // 2. Close mailbox tab and return to the employer form tab.
      setAuxiliaryVerificationTraceOmitted(false);
      setVerificationPagePrivate(false);

      // 3. Typing an OTP registers the exact code (and collapsed/spaced digits) and scrubs subsequent traces.
      traceEvent("tool_call_started", {
        id: "call-type-otp",
        name: "type",
        arguments: JSON.stringify({ ref: "c0", text: otp }),
      });
      rememberVerificationSecret(spacedOtp, "c1");
      traceEvent("tool_call", {
        id: "call-type-otp",
        name: "type",
        arguments: JSON.stringify({ ref: "c0", text: otp }),
        result: `Filled c0 with ${otp} on ${employerUrl}`,
        durationMs: 88,
        status: "done",
      });
      traceEvent("ours", {
        id: "ours-typed-code",
        applicationKey: "app_2",
        by: "apply-agent.ts:finish",
        kind: "asked_person",
        reason: `Tried codes ${otp}, ${spacedOtp}, 712834, and 712\u202F834 before HTTP 400 rejection.`,
      });
      // Subsequent model/provider payloads stay omitted because conversation history saw mailbox.
      traceEvent("provider_request", {
        id: "req-post-mail",
        request: {
          model: "provider/example-model",
          messages: [{ role: "tool", content: `${privateSubject} ${otp}` }],
        },
      });

      // 4. Employer-tab tool_call, apply_outcome, and lifecycle events survive intact after closing mailbox tab!
      traceEvent("tool_call", {
        id: "employer-submit",
        name: "submit_application",
        arguments: JSON.stringify({ ref: "a0" }),
        result:
          "HTTP 400: There was an error verifying your application (hCaptcha refused).",
      });
      traceEvent("apply_outcome", {
        outcome: "paused",
        pauseCount: 1,
        failedCount: 1,
        uncertainCount: 0,
        waitingCount: 0,
        uploadResetCount: 1,
        pauses: [
          {
            code: "page_blocked",
            blocker: {
              code: "browser_blocked",
              detail:
                "Lever rejected submission with HTTP 400: There was an error verifying your application.",
            },
          },
        ],
        notes: [
          `HTTP 400 after trying ${otp}: There was an error verifying your application.`,
        ],
      });
      traceApplyLifecycle({
        event: "apply_send_press",
        url: employerUrl,
        sendCallId: `send-${otp}`,
        outcome: "outcome_uncertain",
        httpStatus: 400,
        requestCount: 1,
        httpErrorCount: 1,
        transportFailureCount: 0,
        sendControlPresent: true,
        uploadResetCount: 1,
      });
      return Promise.resolve();
    });

    const lines = traceLines(dir);
    const raw = JSON.stringify(lines);
    expect(raw).not.toContain(otp);
    expect(raw).not.toContain(spacedOtp);
    expect(raw).not.toContain("712834");
    expect(raw).not.toContain("712\u202F834");
    expect(raw).not.toContain(privateSubject);
    expect(raw).not.toContain("mail.google.com");
    expect(raw).not.toContain("leaked_private_billing_tag");
    expect(raw).not.toContain("leaked_token_name");

    // Mailbox reads & lookup outputs are omitted.
    expect(
      lines.find((line) => line.event === "tool_call" && line.id === "call-mail-1"),
    ).toMatchObject({ arguments: omitted, result: omitted });
    expect(
      lines.find((line) => line.event === "tool_call" && line.id === "call-lookup-1"),
    ).toMatchObject({ arguments: omitted, result: omitted });

    // Raw provider_response_raw omits usage; provider_finished keeps exact-path billing telemetry.
    const rawResp = lines.find(
      (line) =>
        line.event === "provider_response_raw" && line.id === "req-raw-private",
    );
    expect(rawResp?.response).not.toHaveProperty("usage");
    const finished = lines.find(
      (line) =>
        line.event === "provider_finished" && line.id === "req-finished-valid",
    );
    expect(finished).toMatchObject({
      usage: {
        inputTokens: 58660,
        cachedInputTokens: 54000,
        outputTokens: 412,
        reasoningTokens: 310,
        cost: 0,
        opencode: {
          billing_source: "go",
          list_cost: 0.00499236,
          allowance: 0.00299542,
        },
      },
    });
    const respEvil = lines.find(
      (line) =>
        line.event === "provider_response" &&
        line.id === "req-response-evil-billing",
    );
    expect(
      (
        (respEvil?.response as Record<string, unknown>)?.usage as Record<
          string,
          unknown
        >
      )?.opencode,
    ).toEqual({ list_cost: 0.0031, allowance: 0.00186 });

    // Exact typed OTPs (including spaced/collapsed variants) are scrubbed in ours.reason without harming HTTP 400.
    expect(
      lines.find((line) => line.event === "ours" && line.id === "ours-typed-code"),
    ).toMatchObject({
      reason:
        "Tried codes [code omitted], [code omitted], [code omitted], and [code omitted] before HTTP 400 rejection.",
    });

    // Employer-tab submit tool_call and apply_outcome survive intact after mailbox closes!
    expect(
      lines.find(
        (line) => line.event === "tool_call" && line.id === "employer-submit",
      ),
    ).toMatchObject({
      result:
        "HTTP 400: There was an error verifying your application (hCaptcha refused).",
    });
    expect(lines.find((line) => line.event === "apply_outcome")).toMatchObject({
      outcome: "paused",
      pauseCount: 1,
      failedCount: 1,
      uploadResetCount: 1,
      notes: [
        "HTTP 400 after trying [code omitted]: There was an error verifying your application.",
      ],
    });
    expect(
      lines.find(
        (line) => line.event === "provider_request" && line.id === "req-post-mail",
      ),
    ).toMatchObject({
      request: { messages: omitted, payload: omitted },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizeDurableMailboxEvidence redacts secrets, mailbox URLs, explicit email headers, and observed mailbox excerpts in place while preserving model prose and employer evidence", async () => {
  // Negative/waitlist disposition and Needs you instructions mentioning Gmail stay intact verbatim.
  expect(
    sanitizeDurableMailboxEvidence(
      "Gmail had no receipt, employer says waitlisted",
    ),
  ).toBe("Gmail had no receipt, employer says waitlisted");
  expect(
    sanitizeDurableMailboxEvidence(
      "Please check Gmail for the employer's magic link and continue in your browser.",
    ),
  ).toBe(
    "Please check Gmail for the employer's magic link and continue in your browser.",
  );

  // Mailbox URLs are redacted in place while preserving surrounding prose.
  expect(
    sanitizeDurableMailboxEvidence(
      "Checked https://mail.google.com/mail/u/0/#inbox/abc123; no receipt found.",
    ),
  ).toBe("Checked [mailbox address omitted]; no receipt found.");

  // Explicit raw email headers redact sensitive values in place (keeping sender domain and date).
  expect(
    sanitizeDurableMailboxEvidence(
      "From: apply@lemon.io\nSubject: Application to Lemon.io platform\nDate: 2026-11-10",
    ),
  ).toBe("From: @lemon.io\nSubject: [mailbox text omitted]\nDate: 2026-11-10");
  expect(
    sanitizeDurableMailboxEvidence(
      "Already applied (From: Jane Doe <apply@lemon.io>; Subject: Application to Lemon.io platform)",
    ),
  ).toBe("Already applied (From: @lemon.io; Subject: [mailbox text omitted])");

  // Clean employer-page evidence (including employer contact emails) stays verbatim.
  expect(
    sanitizeDurableMailboxEvidence(
      "Already applied on jobs.employer.test; contact recruiting@employer.test",
    ),
  ).toBe(
    "Already applied on jobs.employer.test; contact recruiting@employer.test",
  );
  expect(
    sanitizeDurableMailboxEvidence(
      "You have already applied for this position on 2026-11-10.",
    ),
  ).toBe("You have already applied for this position on 2026-11-10.");

  // Remembered OTP codes and observed mailbox excerpts are redacted in place while preserving disposition, domain, and date.
  let observedSnapshot: string[] = [];
  await withVerificationPrivacy(() => {
    rememberPrivateMailboxText(
      [
        "From: apply@lemon.io",
        "Subject: Application to Lemon.io platform",
        "November 28, 2026",
        "Thank you for applying to Lemon.io. Your profile is under review.",
        "Your security code is 847291.",
      ].join("\n"),
    );
    rememberVerificationSecret("847291");
    observedSnapshot = snapshotObservedMailboxTexts();
    expect(
      sanitizeDurableMailboxEvidence(
        'Already applied on November 28, 2026 per Gmail from apply@lemon.io with subject "Application to Lemon.io platform" and code 847291.',
      ),
    ).toBe(
      'Already applied on November 28, 2026 per Gmail from @lemon.io with subject "[mailbox text omitted]" and code [code omitted].',
    );
    return Promise.resolve();
  });

  // Post-run callers passing observedMailboxTexts redact observed excerpts in place after the async scope closes.
  expect(
    sanitizeDurableMailboxEvidence(
      'Already applied on 2026-11-28: email from apply@lemon.io stating "Thank you for applying to Lemon.io."',
      { observedMailboxTexts: observedSnapshot },
    ),
  ).toBe(
    'Already applied on 2026-11-28: email from @lemon.io stating "[mailbox text omitted]"',
  );
});

test("isVerificationMailboxUrl recognizes common webmail hosts and path mailboxes without over-matching employer sites", () => {
  for (const mailboxUrl of [
    "https://mail.google.com/mail/u/0/#inbox",
    "https://gmail.com/",
    "https://outlook.live.com/mail/0/",
    "https://outlook.office.com/mail/",
    "https://outlook.office365.com/mail/",
    "https://icloud.com/mail",
    "https://www.icloud.com/mail/inbox",
    "https://fastmail.com/mail/Inbox",
    "https://app.fastmail.com/mail/Inbox",
    "https://hey.com/",
    "https://app.hey.com/topics",
    "https://tuta.com/",
    "https://app.tuta.com/mail",
    "https://mail.tutanota.com/mail",
    "https://mail.zoho.com/zm/#mail/folder/inbox",
    "https://zoho.com/mail",
    "https://www.zoho.com/mail/login.html",
    "https://proton.me/",
    "https://mail.proton.me/u/0/inbox",
    "https://mail.yahoo.com/d/folders/1",
    "https://webmail.example.test/",
  ]) {
    expect(isVerificationMailboxUrl(mailboxUrl), mailboxUrl).toBe(true);
  }

  for (const nonMailboxUrl of [
    "https://zoho.com/careers",
    "https://icloud.com/photos",
    "https://fastmail.com.evil.example/mail",
    "https://jobs.example.test/apply",
    "not-a-url",
    null,
    undefined,
  ]) {
    expect(isVerificationMailboxUrl(nonMailboxUrl), String(nonMailboxUrl)).toBe(
      false,
    );
  }
});

test("tracePrivateToolProgress includes safe applicationKey from active trace scope while omitting private fields", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-private-appkey-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    await withVerificationPrivacy(async () => {
      setAuxiliaryVerificationTraceOmitted(true);
      withTraceScope(
        {
          runId: "application_42_attempt_1",
          applicationKey: "application_42_attempt_1",
          subject: "Private OTP 994411",
        },
        () => {
          tracePrivateToolProgress("wait", "start", "tab2");
          tracePrivateToolProgress("wait", "finish", "tab2");
        },
      );
      withTraceScope(
        {
          runId: "application_43_attempt_1",
          applicationKey: "https://mail.google.com/mail/u/0/#inbox",
        },
        () => tracePrivateToolProgress("read_page", "start", "tab3"),
      );
      return Promise.resolve();
    });

    const lines = traceLines(dir);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      event: "private_tool_progress",
      name: "wait",
      phase: "start",
      tabId: "tab2",
      runId: "application_42_attempt_1",
      applicationKey: "application_42_attempt_1",
    });
    expect(Object.keys(lines[0] ?? {}).sort()).toEqual([
      "applicationKey",
      "at",
      "event",
      "name",
      "phase",
      "pid",
      "runId",
      "seq",
      "tabId",
    ]);
    // URL-like applicationKey values are never written to private progress traces.
    expect(lines[2]).toMatchObject({
      event: "private_tool_progress",
      runId: "application_43_attempt_1",
    });
    expect(lines[2]).not.toHaveProperty("applicationKey");
    expect(JSON.stringify(lines)).not.toMatch(/994411|mail\.google\.com/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("wasObservedInPrivateMailbox matches exact and spaced digit codes and letters-only codes without false positives on names or dates", async () => {
  await withVerificationPrivacy(() => {
    rememberPrivateMailboxText(
      [
        "Google Account: Robin Ashford <robin@example.test>",
        "Date: Dec 3, 2026",
        "Your verification code is 847291.",
        "Spaced code: 712 834",
        "Hyphenated reference: ABC-999-DEF",
        "Letters-only code: KQXJZP",
        "No results for Creatio.",
      ].join("\n"),
    );
    expect(wasObservedInPrivateMailbox("847291")).toBe(true);
    expect(wasObservedInPrivateMailbox("712834")).toBe(true);
    expect(wasObservedInPrivateMailbox("712 834")).toBe(true);
    expect(wasObservedInPrivateMailbox("ABC-999-DEF")).toBe(true);
    expect(wasObservedInPrivateMailbox("KQXJZP")).toBe(true);
    expect(wasObservedInPrivateMailbox("kqxjzp")).toBe(true);
    expect(wasObservedInPrivateMailbox("999")).toBe(false);
    expect(wasObservedInPrivateMailbox("2026")).toBe(false);
    expect(wasObservedInPrivateMailbox("Robin Ashford")).toBe(false);
    expect(wasObservedInPrivateMailbox("Robin")).toBe(false);
    expect(wasObservedInPrivateMailbox("Creatio")).toBe(false);
    expect(wasObservedInPrivateMailbox("robin@example.test")).toBe(false);
    expect(wasObservedInPrivateMailbox("verification")).toBe(false);
    expect(wasObservedInPrivateMailbox("456")).toBe(false);
    return Promise.resolve();
  });
});

test("scrubs verbatim observed mailbox excerpts in finish args, tool output, and apply_outcome pauses after the mailbox tab closes while preserving employer evidence", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-post-mail-excerpt-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    const bareSubject = "Application to Lemon.io platform";
    const bareBody =
      "Thank you for applying to Lemon.io. Your profile is under review.";
    const employerEvidence =
      'Lever returned HTTP 400 "There was an error verifying your application."';

    await withVerificationPrivacy(() => {
      setAuxiliaryVerificationTraceOmitted(true);
      rememberPrivateMailboxText(
        [
          "From: apply@lemon.io",
          `Subject: ${bareSubject}`,
          bareBody,
        ].join("\n"),
      );
      // Close the mailbox tab; trace writing resumes for employer-tab events.
      setAuxiliaryVerificationTraceOmitted(false);
      setVerificationPagePrivate(false);

      // Verbatim mailbox excerpts with no mailbox URL echoed after mailbox closes.
      traceEvent("tool_call_started", {
        id: "call-finish-1",
        name: "finish",
        arguments: JSON.stringify({
          outcome: "paused",
          reason: `${employerEvidence} Earlier note: ${bareBody}`,
          alreadyApplied: { evidence: bareSubject },
        }),
      });
      traceEvent("tool_call", {
        id: "call-finish-1",
        name: "finish",
        arguments: JSON.stringify({
          outcome: "paused",
          reason: `${employerEvidence} Earlier note: ${bareBody}`,
          alreadyApplied: { evidence: bareSubject },
        }),
        result: `Finished after reading ${bareSubject} and ${bareBody}. ${employerEvidence}`,
      });
      traceEvent("apply_outcome", {
        outcome: "paused",
        pauseCount: 1,
        failedCount: 1,
        uncertainCount: 0,
        waitingCount: 0,
        uploadResetCount: 1,
        pauses: [
          {
            code: "page_blocked",
            summary: `Blocked after seeing ${bareBody}`,
            blocker: {
              code: "browser_blocked",
              detail: `${employerEvidence} (${bareSubject})`,
            },
          },
        ],
        notes: [employerEvidence],
      });
      return Promise.resolve();
    });

    const lines = traceLines(dir);
    const raw = JSON.stringify(lines);
    expect(raw).not.toContain(bareSubject);
    expect(raw).not.toContain("Thank you for applying to Lemon.io");
    expect(raw).not.toContain("Your profile is under review");
    expect(raw).not.toContain("apply@lemon.io");

    // Clean employer-page evidence and outcome counts survive intact.
    const finishStarted = lines.find(
      (line) => line.event === "tool_call_started" && line.id === "call-finish-1",
    );
    const finishArgs = JSON.parse(String(finishStarted?.arguments)) as {
      reason: string;
      alreadyApplied: { evidence: string };
    };
    expect(finishArgs.reason).toContain(employerEvidence);
    expect(finishArgs.reason).toContain("[mailbox text omitted]");
    expect(finishArgs.alreadyApplied.evidence).toBe("[mailbox text omitted]");
    const finishCall = lines.find(
      (line) => line.event === "tool_call" && line.id === "call-finish-1",
    );
    expect(finishCall?.result).toContain(employerEvidence);
    expect(finishCall?.result).toContain("[mailbox text omitted]");
    const applyOutcome = lines.find((line) => line.event === "apply_outcome");
    expect(applyOutcome).toMatchObject({
      outcome: "paused",
      pauseCount: 1,
      failedCount: 1,
      uploadResetCount: 1,
      notes: [employerEvidence],
    });
    const pauses = applyOutcome?.pauses as Array<{
      summary: string;
      blocker: { detail: string };
    }>;
    expect(pauses[0]?.summary).toBe(
      "Blocked after seeing [mailbox text omitted]",
    );
    expect(pauses[0]?.blocker.detail).toBe(
      `${employerEvidence} ([mailbox text omitted])`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("registers letters-only emailed code before emitting tool_call_started and redacts it from subsequent traces", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-letters-otp-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    const code = "KQXJZP";
    await withVerificationPrivacy(() => {
      setAuxiliaryVerificationTraceOmitted(true);
      rememberPrivateMailboxText(`Your security code is ${code}.`);
      setAuxiliaryVerificationTraceOmitted(false);
      setVerificationPagePrivate(false);

      traceEvent("tool_call_started", {
        id: "call-type-letters",
        name: "type",
        arguments: JSON.stringify({ ref: "c0", text: code }),
      });
      traceEvent("tool_call", {
        id: "call-type-letters",
        name: "type",
        arguments: JSON.stringify({ ref: "c0", text: code }),
        result: `Typed ${code} into ordinary employer field.`,
      });
      traceEvent("ours", {
        id: "after-letters-type",
        reason: `Submitted ${code} and got HTTP 400.`,
      });
      return Promise.resolve();
    });

    const lines = traceLines(dir);
    const raw = JSON.stringify(lines);
    expect(raw).not.toContain(code);
    const started = lines.find(
      (line) =>
        line.event === "tool_call_started" && line.id === "call-type-letters",
    );
    expect(started?.arguments).toContain("[code omitted]");
    const completed = lines.find(
      (line) => line.event === "tool_call" && line.id === "call-type-letters",
    );
    expect(completed?.result).toBe(
      "Typed [code omitted] into ordinary employer field.",
    );
    const ours = lines.find(
      (line) => line.event === "ours" && line.id === "after-letters-type",
    );
    expect(ours?.reason).toBe("Submitted [code omitted] and got HTTP 400.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("redacts short mailbox Subject headers, Title-Case/common-word explicit security codes, and never misattributes unrelated employer emails", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-sol-r2-privacy-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    await withVerificationPrivacy(() => {
      setAuxiliaryVerificationTraceOmitted(true);
      rememberPrivateMailboxText(
        "From: alerts@other-vendor.test\nSubject: Offer\nYour security code is Qvtrx.\nYour security code is APPLY.",
      );
      setAuxiliaryVerificationTraceOmitted(false);
      setVerificationPagePrivate(false);

      // 1) Short Subject header value ("Offer") redacted in traceSafe and durable sanitizer
      expect(traceSafe("Offer")).toBe("[mailbox text omitted]");
      expect(sanitizeDurableMailboxEvidence("Offer")).toBe(
        "[mailbox text omitted]",
      );

      // 2) Title-Case and common-word letters-only codes in explicit code context
      for (const code of ["Qvtrx", "APPLY"]) {
        traceEvent("tool_call_started", {
          id: `call-type-${code}`,
          name: "type",
          arguments: JSON.stringify({ ref: "c0", text: code }),
        });
      }

      // 3) Employer confirmation with an unrelated contact email survives verbatim
      const employerConfirm =
        "Application submitted. For questions contact recruiting@employer.test.";
      expect(sanitizeDurableMailboxEvidence(employerConfirm)).toBe(
        employerConfirm,
      );
      return Promise.resolve();
    });

    // 4) Non-mailbox "From:" prose, semicolon subjects, parenthetical dates, and post-scope snapshots
    expect(
      sanitizeDurableMailboxEvidence(
        "From: employer portal. The applicant is waitlisted.",
      ),
    ).toBe("From: employer portal. The applicant is waitlisted.");
    expect(
      sanitizeDurableMailboxEvidence(
        "Subject: Private receipt; confidential role",
      ),
    ).toBe("Subject: [mailbox text omitted]");
    expect(
      sanitizeDurableMailboxEvidence(
        "Subject: Private receipt (applied November 28, 2026)",
      ),
    ).toBe("Subject: [mailbox text omitted] (applied November 28, 2026)");
    const savedSnapshot = ["Subject: Offer\nDate: November 28, 2026"];
    expect(
      sanitizeDurableMailboxEvidence('The email subject was "Offer".', {
        observedMailboxTexts: savedSnapshot,
      }),
    ).toBe('The email subject was "[mailbox text omitted]".');
    expect(
      sanitizeDurableMailboxEvidence(
        "The portal confirmed on Date: November 28, 2026.",
        { observedMailboxTexts: savedSnapshot },
      ),
    ).toBe("The portal confirmed on Date: November 28, 2026.");

    const lines = traceLines(dir);
    const raw = JSON.stringify(lines);
    expect(raw).not.toContain("Qvtrx");
    expect(raw).not.toContain("APPLY");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mailbox excerpt redaction keeps pure generic job titles intact while still redacting subjects, personal names, and qualifiers", async () => {
  await withVerificationPrivacy(() => {
    rememberPrivateMailboxText(
      [
        "From: recruiting@cloudscale.example.test",
        "Subject: Application update - Senior Software Engineer, Alex Rivera",
        "Hi Alex, thanks for submitting your application for Senior Software Engineer.",
      ].join("\n"),
    );

    // Full subject, sender, and any qualifier carrying personal text are redacted.
    expect(
      sanitizeDurableMailboxEvidence(
        "Saw email from recruiting@cloudscale.example.test with subject Application update - Senior Software Engineer, Alex Rivera",
      ),
    ).toBe(
      "Saw email from @cloudscale.example.test with subject [mailbox text omitted]",
    );
    expect(
      sanitizeDurableMailboxEvidence(
        "Copied line: Senior Software Engineer, Alex Rivera",
      ),
    ).toBe("Copied line: [mailbox text omitted]");

    // Pure generic job titles in Nestor's own blocker/review prose are NOT over-redacted.
    const blockerSummary =
      "On Cloudscale's application form for Senior Software Engineer, the Submit button stopped responding.";
    expect(sanitizeDurableMailboxEvidence(blockerSummary)).toBe(blockerSummary);
    expect(traceSafe(blockerSummary)).toBe(blockerSummary);

    return Promise.resolve();
  });
});
