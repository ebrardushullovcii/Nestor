import { afterEach, expect, test, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright";
import {
  rememberPrivateMailboxText,
  rememberVerificationSecret,
  withVerificationPrivacy,
} from "@nestor/core/run-trace";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";
import { activeTaskPage } from "./task-page-tabs";
import {
  bindTracePage,
  captureModelPageImage,
  configureTraceCapture,
  tracePage,
  tracePageHands,
  traceFinalPage,
  type TracePageCapture,
} from "./trace-page";

afterEach(() => vi.unstubAllEnvs());
test("tracing off preserves the original hands and performs no browser work", () => {
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", "");
  const hands = { fillText: vi.fn() };
  expect(tracePageHands({} as Page, hands)).toBe(hands);
});
test("action capture uses the exact native-owned Page, masks secrets and never waits for Playwright screenshots", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-page-trace-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    const secretBox = { x: 10, y: 20, width: 100, height: 25 };
    const native = vi.fn<TracePageCapture>(() =>
      Promise.resolve(new Uint8Array([1, 2, 3])),
    );
    const screenshot = vi.fn(() => {
      throw Error("This screenshot path must never run");
    });
    const context = {};
    const page = {
      context: () => context,
      frames: () => [
        {
          locator: () => ({
            evaluateAll: () => Promise.resolve([]),
            count: () => Promise.resolve(1),
            all: () =>
              Promise.resolve([
                { boundingBox: () => Promise.resolve(secretBox) },
              ]),
          }),
        },
      ],
      evaluate: () => Promise.resolve({ width: 800, height: 600 }),
      locator: () => ({
        evaluate: () => Promise.resolve("Visible application text"),
      }),
      url: () => "https://replica.invalid/application-1",
      screenshot,
    } as unknown as Page;
    bindTracePage(page, "application_1_attempt_1", native);
    const result = { ok: true, observedValue: "changed" };
    const hands = tracePageHands(page, {
      fillText: () => Promise.resolve(result),
    });
    expect(await hands.fillText()).toBe(result);
    await vi.waitFor(() =>
      expect(native).toHaveBeenCalledWith(page, {
        masks: [secretBox],
        viewport: { width: 800, height: 600 },
      }),
    );
    expect(screenshot).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(readdirSync(dir).some((f) => f.endsWith(".jsonl"))).toBe(true),
    );
    const file = readdirSync(dir).find((f) => f.endsWith(".jsonl"))!;
    const raw = readFileSync(path.join(dir, file), "utf8");
    expect(raw).toContain('"applicationKey":"application_1_attempt_1"');
    expect(raw).toContain('"action":"fillText"');
    expect(raw).toContain("Visible application text");
    await traceFinalPage(page);
    expect(readFileSync(path.join(dir, file), "utf8")).toContain(
      '"action":"final_outcome"',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["locator", "viewport", "capture"])(
  "a stalled %s capture never holds the browser action",
  async (stage) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-detached-trace-"));
    vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
    const never = () => new Promise<never>(() => {});
    const page = {
      context: () => context,
      frames: () => [
        {
          locator: () => ({
            evaluateAll: () => Promise.resolve([]),
            count: stage === "locator" ? never : () => Promise.resolve(0),
            all: () => Promise.resolve([]),
          }),
        },
      ],
      evaluate:
        stage === "viewport"
          ? never
          : () => Promise.resolve({ width: 800, height: 600 }),
      url: () => "https://replica.invalid/form",
    } as unknown as Page;
    const context = {};
    bindTracePage(page, "application_stalled", never);
    const action = vi.fn(() => Promise.resolve("the action result"));
    const hands = tracePageHands(page, { readPage: action });
    try {
      expect(await hands.readPage()).toBe("the action result");
      expect(action).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("traceFinalPage persists screenshot bytes cleanly when the page navigates mid-capture", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-nav-trace-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const emitter = new EventEmitter();
    const mainFrame = {
      locator: () => ({
        evaluateAll: () => Promise.resolve([]),
        all: () => Promise.resolve([]),
      }),
    };
    let captureAttempts = 0;
    const pngBytes = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
    const native = vi.fn(() => {
      captureAttempts += 1;
      if (captureAttempts === 1) {
        queueMicrotask(() => emitter.emit("framenavigated", mainFrame));
        return new Promise<Uint8Array>(() => {});
      }
      return Promise.resolve(pngBytes);
    });
    const context = {};
    const page = Object.assign(emitter, {
      context: () => context,
      mainFrame: () => mainFrame,
      frames: () => [mainFrame],
      waitForLoadState: () => Promise.resolve(),
      evaluate: () => Promise.resolve({ width: 800, height: 600 }),
      locator: () => ({
        evaluate: () => Promise.resolve("Navigated confirmation text"),
      }),
      url: () => "https://replica.invalid/confirmation",
    }) as unknown as Page;

    bindTracePage(page, "application_nav_1", native);
    await traceFinalPage(page);

    expect(warn).not.toHaveBeenCalled();
    const file = readdirSync(dir).find((f) => f.endsWith(".jsonl"))!;
    const lines = readFileSync(path.join(dir, file), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const snapshot = lines.find((line) => line.event === "page_snapshot");
    expect(snapshot?.shot).toEqual(expect.stringMatching(/^shots\/.*\.png$/u));
    const shotPath = path.join(dir, String(snapshot!.shot));
    expect(existsSync(shotPath)).toBe(true);
    expect(Buffer.compare(readFileSync(shotPath), pngBytes)).toBe(0);
  } finally {
    warn.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mailbox and OTP snapshots stay private while employer confirmation capture resumes", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-verification-trace-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const browser = await chromium.launch({ headless: true });
  try {
    const formUrl = "https://employer.example.test/confirm";
    const mailUrl = "https://mail.google.com/mail/u/0/#private-message";
    const code = "ZQ7TWB3P";
    const context = await browser.newContext();
    const page = await context.newPage();
    await context.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: route.request().url().startsWith("https://mail.google.com/")
          ? `<p>Private message has code ${code}</p>`
          : `<label>Verification code <input autocomplete="one-time-code"></label>`,
      }),
    );
    await page.goto(formUrl);
    bindTracePage(page, "verification-replica");
    const hands = createPlaywrightApplyPageMechanics(page);
    await withVerificationPrivacy(async () => {
      await traceFinalPage(page);
      await hands.readPage();
      expect((await hands.openTab!(mailUrl)).ok).toBe(true);
      const mail = activeTaskPage(page);
      expect((await hands.readPage()).bodyText).toContain("Private message");
      await traceFinalPage(mail);
      expect((await hands.closeTab!("tab1")).ok).toBe(true);
      const form = await hands.readPage();
      expect(
        (await hands.fillText(form.controls[0]?.ref ?? "c0", code)).ok,
      ).toBe(true);
      await page.setContent(
        `<h1>Application received</h1><p>Accepted code ${code}</p>`,
      );
      await hands.readPage();
    });
    // Final capture runs outside the model's privacy scope.
    await traceFinalPage(page);
    await page.setContent("<h1>Application received</h1>");
    await traceFinalPage(page);
    const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"))!;
    const trace = readFileSync(path.join(dir, file), "utf8");
    for (const secret of [
      code,
      "mail.google.com",
      "Private message",
      "private-message",
    ])
      expect(trace).not.toContain(secret);
    const snapshots = trace
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(
        (line) =>
          line.event === "page_snapshot" && line.action === "final_outcome",
      );
    expect(snapshots).toHaveLength(3);
    expect(snapshots[0]).toMatchObject({
      shot: null,
      omitted: "verification privacy",
    });
    expect(snapshots[1]?.shot).toBeNull();
    expect(snapshots[1]?.visibleText).toContain("Accepted code [code omitted]");
    expect(snapshots[2]).toMatchObject({
      url: formUrl,
      visibleText: "Application received",
    });
    expect(snapshots[2]?.shot).toMatch(/^shots\//u);
    const confirmation = readFileSync(
      path.join(dir, String(snapshots.at(-1)?.shot)),
    );
    expect(confirmation.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("captureModelPageImage masks Greenhouse security_code inputs by name, id, hyphenated name, and aria-label", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.setContent(`
      <form>
        <input name="security_code" value="482910" style="width:80px;height:24px">
        <input id="gh_security_code_0" value="A7B9C2D4" style="width:80px;height:24px">
        <input name="applicant-security-code" value="123456" style="width:80px;height:24px">
        <input aria-label="Enter security code" value="999888" style="width:80px;height:24px">
        <input name="first_name" value="Robin" style="width:80px;height:24px">
      </form>
    `);
    const native = vi.fn<TracePageCapture>(() =>
      Promise.resolve(new Uint8Array([1, 2, 3])),
    );
    configureTraceCapture(context, native);
    await captureModelPageImage(page);
    expect(native).toHaveBeenCalledTimes(1);
    const call = native.mock.calls[0]?.[1];
    expect(call?.masks).toHaveLength(4);
  } finally {
    await browser.close();
  }
});

test.each([
  {
    name: "fieldset legend",
    markup:
      "<fieldset><legend>Security Code</legend><div>{boxes}</div></fieldset>",
  },
  {
    name: "aria-labelledby",
    markup:
      '<div role="group" aria-labelledby="verification-title"><h2 id="verification-title">Enter the code</h2><div>{boxes}</div></div>',
    attribute: 'inputmode="numeric"',
  },
  {
    name: "paragraph",
    markup:
      "<section><p>Enter the 8-character code to confirm your email.</p><div>{boxes}</div></section>",
  },
  {
    name: "wrapping label",
    markup: "<label>Enter the code<div>{boxes}</div></label>",
  },
  {
    name: "label bound to the first box",
    markup:
      '<section><label for="slot-0">Security code</label><div>{boxes}</div></section>',
  },
  {
    name: "div prompt",
    markup:
      '<section><div class="label">Security code</div><div>{boxes}</div></section>',
  },
  {
    name: "span prompt",
    markup:
      "<section><span>Enter the 8-character code</span><div>{boxes}</div></section>",
  },
  {
    name: "nested heading",
    markup:
      "<section><header><h2>Security code</h2></header><div>{boxes}</div></section>",
  },
  {
    name: "preceding prompt in a mixed form",
    markup:
      '<label>Email <input type="email"></label><p>Enter the 8-character code</p><div class="boxes">{boxes}</div>',
  },
  {
    name: "autocomplete group in a short-only form",
    markup: '<div class="boxes">{boxes}</div>',
    autocomplete: true,
  },
])(
  "omits segmented code traces and masks only the eight image fields for $name",
  async ({ markup, attribute = 'maxlength="1"', autocomplete }) => {
    const browser = await chromium.launch({ headless: true });
    const dir = mkdtempSync(
      path.join(os.tmpdir(), "nestor-segmented-code-trace-"),
    );
    vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      const code = "12734965";
      const inputs = Array.from(
        code,
        (character, index) =>
          `<input id="slot-${index}" ${attribute} value="${character}" ${autocomplete && index === 0 ? 'autocomplete="one-time-code"' : ""}>`,
      ).join("");
      await page.setContent(`<form>
      <label>Middle initial <input maxlength="1" value="J"></label>
      ${markup.replace("{boxes}", inputs)}
      <div><h2>Available weekdays</h2><input inputmode="numeric" maxlength="1" value="1"><input inputmode="numeric" maxlength="1" value="5"></div>
    </form>`);
      const capture = vi.fn<TracePageCapture>(() =>
        Promise.resolve(new Uint8Array([1, 2, 3])),
      );
      bindTracePage(page, "segmented-code", capture);
      await traceFinalPage(page);
      expect(capture).not.toHaveBeenCalled();
      const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"))!;
      expect(readFileSync(path.join(dir, file), "utf8")).toContain(
        '"omitted":"verification privacy"',
      );
      await captureModelPageImage(page);
      const expected = await Promise.all(
        Array.from(code, (_, index) =>
          page.locator(`#slot-${index}`).boundingBox(),
        ),
      );
      expect(capture.mock.calls[0]?.[1].masks).toEqual(expected);
    } finally {
      await browser.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("omits retained screenshot when a typed OTP code is visible on the employer page, while preserving employer screenshots after the mailbox tab closes", async () => {
  const browser = await chromium.launch({ headless: true });
  const dir = mkdtempSync(
    path.join(os.tmpdir(), "nestor-employer-post-mailbox-shot-"),
  );
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pngBytes = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
    await withVerificationPrivacy(async () => {
      rememberPrivateMailboxText(
        "Inbox (1) — Your verification code is 847 291.",
      );

      // 1. After closing a mailbox check (no OTP visible on employer tab), employer-tab screenshot survives cleanly!
      await page.setContent(`
        <form>
          <div role="alert">There was an error verifying your application.</div>
          <label>Full name <input name="name" type="text" value="Robin Ashford" /></label>
          <label>Email <input name="email" type="email" value="robin@example.test" /></label>
          <label>Postal code <input name="zip" type="text" value="10000" /></label>
        </form>
      `);
      bindTracePage(page, "creatio-employer-shot");
      await traceFinalPage(page);

      // 2. Once an exact OTP code is typed, any visible input or body text showing that exact code omits the PNG and scrubs text.
      rememberVerificationSecret("847 291", "c0");
      await page.setContent(`
        <form>
          <label for="notes">Code</label>
          <input id="notes" type="text" value="847291" />
        </form>
      `);
      bindTracePage(page, "typed-otp-in-input", () => Promise.resolve(pngBytes));
      await traceFinalPage(page);

      await page.setContent(`<p>Entered verification code 847 291</p>`);
      bindTracePage(page, "typed-otp-in-body", () => Promise.resolve(pngBytes));
      await traceFinalPage(page);

      // 3. Once the employer page moves to a clean confirmation screen, screenshots resume intact.
      await page.setContent(`<h1>Application submitted</h1><p>Reference HTTP 200</p>`);
      bindTracePage(page, "employer-confirmed", () => Promise.resolve(pngBytes));
      await traceFinalPage(page);
    });

    const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"))!;
    const raw = readFileSync(path.join(dir, file), "utf8");
    expect(raw).not.toContain("847291");
    expect(raw).not.toContain("847 291");
    const snapshots = raw
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            event: string;
            applicationKey?: string;
            shot?: string | null;
            visibleText?: string;
          },
      )
      .filter((entry) => entry.event === "page_snapshot");
    expect(snapshots).toHaveLength(4);
    expect(snapshots[0]?.shot).toMatch(/^shots\/.+\.png$/u);
    expect(snapshots[0]?.visibleText).toContain(
      "There was an error verifying your application.",
    );
    expect(snapshots[1]?.shot).toBeNull();
    expect(snapshots[2]?.shot).toBeNull();
    expect(snapshots[2]?.visibleText).toContain("[code omitted]");
    expect(snapshots[3]?.shot).toMatch(/^shots\/.+\.png$/u);
    expect(snapshots[3]?.visibleText).toContain("Application submitted");
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("omits screenshot when a registered code echoes transiently during capture or on secret write actions, then resumes on clean employer state", async () => {
  const browser = await chromium.launch({ headless: true });
  const dir = mkdtempSync(
    path.join(os.tmpdir(), "nestor-transient-code-shot-"),
  );
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pngBytes = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
    const code = "KQXJZP";

    await withVerificationPrivacy(async () => {
      rememberPrivateMailboxText(`Your security code is ${code}.`);
      rememberVerificationSecret(code, "c0");

      await page.setContent(`
        <main>
          <div id="status">Verifying your email...</div>
          <label>Notes <input id="notes" type="text" value="" /></label>
        </main>
      `);

      // 1. Transient echo between before/after reads during capture: must omit PNG and create no file in shots/.
      bindTracePage(page, "transient-echo", async (targetPage) => {
        await targetPage.evaluate((secret) => {
          const el = document.getElementById("status");
          if (el) {
            el.textContent = `Accepted code ${secret}`;
            el.textContent = "Verifying your email...";
          }
        }, code);
        return pngBytes;
      });
      await traceFinalPage(page);

      // 2. Write action capture (fillText) and pre-captured bytes while secret is active: must omit PNG.
      bindTracePage(page, "secret-write-action", () => Promise.resolve(pngBytes));
      const hands = tracePageHands(page, {
        fillText: () => Promise.resolve({ ok: true, observedValue: "" }),
      });
      await hands.fillText();
      await tracePage(page, "pre_captured", pngBytes);
      await vi.waitFor(() => {
        const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"));
        if (!file) return false;
        const lines = readFileSync(path.join(dir, file), "utf8")
          .trim()
          .split("\n");
        return lines.length >= 3;
      });

      expect(existsSync(path.join(dir, "shots"))).toBe(false);

      // 3. Clean post-verification employer screen with no transient echo: screenshots resume cleanly.
      await page.setContent(
        `<h1>Application submitted</h1><p>Thank you for applying.</p>`,
      );
      bindTracePage(page, "clean-post-verify", () => Promise.resolve(pngBytes));
      await traceFinalPage(page);
    });

    const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"))!;
    const raw = readFileSync(path.join(dir, file), "utf8");
    expect(raw).not.toContain(code);
    const snapshots = raw
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            event: string;
            applicationKey?: string;
            action?: string;
            shot?: string | null;
            visibleText?: string;
          },
      )
      .filter((entry) => entry.event === "page_snapshot");
    expect(
      snapshots.find((entry) => entry.applicationKey === "transient-echo")
        ?.shot,
    ).toBeNull();
    expect(
      snapshots.find((entry) => entry.action === "fillText")?.shot,
    ).toBeNull();
    expect(
      snapshots.find((entry) => entry.action === "pre_captured")?.shot,
    ).toBeNull();
    const cleanSnapshot = snapshots.find(
      (entry) => entry.applicationKey === "clean-post-verify",
    );
    expect(cleanSnapshot?.shot).toMatch(/^shots\/.+\.png$/u);
    expect(cleanSnapshot?.visibleText).toContain("Application submitted");
    expect(existsSync(path.join(dir, String(cleanSnapshot?.shot)))).toBe(true);
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("omits screenshot when a registered secret appears transiently inside an open shadow root during capture", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-shadow-transient-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <h1>Verify</h1>
      <div id="host"></div>
      <script>
        const host = document.getElementById("host");
        const shadow = host.attachShadow({ mode: "open" });
        const slot = document.createElement("span");
        slot.id = "echo";
        shadow.appendChild(slot);
      </script>
    `);
    const code = "839204";
    const pngBytes = Buffer.from("synthetic-png-bytes");

    await withVerificationPrivacy(async () => {
      rememberVerificationSecret(code);
      bindTracePage(page, "shadow-transient-echo", async () => {
        await page.evaluate((secret) => {
          const shadow = document.getElementById("host")?.shadowRoot;
          const slot = shadow?.getElementById("echo");
          if (slot) slot.textContent = secret;
        }, code);
        await page.evaluate(() => {
          const shadow = document.getElementById("host")?.shadowRoot;
          const slot = shadow?.getElementById("echo");
          if (slot) slot.textContent = "";
        });
        return pngBytes;
      });
      await traceFinalPage(page);
    });

    const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"))!;
    const raw = readFileSync(path.join(dir, file), "utf8");
    expect(raw).not.toContain(code);
    const snapshots = raw
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            event: string;
            applicationKey?: string;
            shot?: string | null;
          },
      )
      .filter((entry) => entry.event === "page_snapshot");
    expect(
      snapshots.find((entry) => entry.applicationKey === "shadow-transient-echo")
        ?.shot,
    ).toBeNull();
    expect(existsSync(path.join(dir, "shots"))).toBe(false);
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
