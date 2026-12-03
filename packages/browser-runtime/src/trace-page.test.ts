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
  withVerificationPrivacy,
} from "@nestor/core/run-trace";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";
import { activeTaskPage } from "./task-page-tabs";
import {
  bindTracePage,
  captureModelPageImage,
  configureTraceCapture,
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

test("omits retained screenshot when an emailed code is typed into an ordinary employer input, but retains normal post-mailbox screenshots", async () => {
  const browser = await chromium.launch({ headless: true });
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-ordinary-otp-shot-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await withVerificationPrivacy(async () => {
      rememberPrivateMailboxText(
        "Date: Dec 3, 2026\nSent: Dec 3\n1947 is your verification code.",
      );
      await page.setContent(`
        <form>
          <label for="notes">Additional notes</label>
          <input id="notes" type="text" value="1947" />
        </form>
      `);
      const pngBytes = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
      bindTracePage(page, "ordinary-otp-shot", () => Promise.resolve(pngBytes));
      await traceFinalPage(page);

      // Code inside an open shadow root ordinary input also suppresses the screenshot.
      await page.setContent(`<div id="host"></div>`);
      await page.evaluate(() => {
        const host = document.getElementById("host")!;
        const root = host.attachShadow({ mode: "open" });
        const input = document.createElement("input");
        input.type = "text";
        input.value = "1947";
        root.appendChild(input);
      });
      await traceFinalPage(page);

      // Hidden confirmation forms (display:none, visibility:hidden, opacity:0) retain confirmation PNGs
      // even on Playwright's real screenshot fallback path (no native capture mock).
      const plainContext = await browser.newContext();
      const plainPage = await plainContext.newPage();
      bindTracePage(plainPage, "hidden-confirm-playwright");
      for (const hiddenStyle of [
        "display: none",
        "visibility: hidden",
        "opacity: 0",
      ]) {
        await plainPage.setContent(`
          <form style="${hiddenStyle}">
            <textarea>2026</textarea>
          </form>
          <h1>Application submitted</h1>
        `);
        await traceFinalPage(plainPage);
      }

      // A visibility:visible descendant overriding a visibility:hidden ancestor IS visible -> shot omitted.
      await plainPage.setContent(`
        <form style="visibility: hidden">
          <textarea style="visibility: visible">1947</textarea>
        </form>
        <h1>Application submitted</h1>
      `);
      await traceFinalPage(plainPage);

      // A transient textarea inside a brand-new shadow root created during capture -> shot omitted.
      await page.setContent(`<h1>Application submitted</h1>`);
      bindTracePage(page, "ordinary-otp-shot", async () => {
        await page.evaluate(() => {
          const host = document.createElement("div");
          document.body.appendChild(host);
          const root = host.attachShadow({ mode: "open" });
          const ta = document.createElement("textarea");
          ta.value = "1947";
          root.appendChild(ta);
          host.remove();
        });
        return pngBytes;
      });
      await traceFinalPage(page);
      // A hidden field briefly shown via CSS during capture and hidden again before the final scan -> shot omitted.
      await page.setContent(`
        <form id="brief-form" style="display: none">
          <input id="brief-input" type="text" value="1947" />
        </form>
        <h1>Application submitted</h1>
      `);
      bindTracePage(page, "ordinary-otp-shot", async () => {
        await page.evaluate(() => {
          const form = document.getElementById("brief-form")!;
          form.style.display = "block";
          form.style.display = "none";
        });
        return pngBytes;
      });
      await traceFinalPage(page);
      await plainContext.close();
    });
    const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"))!;
    const events = readFileSync(path.join(dir, file), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event: string; shot?: string | null })
      .filter((entry) => entry.event === "page_snapshot");
    expect(events).toHaveLength(8);
    expect(events[0]?.shot).toBeNull();
    expect(events[1]?.shot).toBeNull();
    expect(events[2]?.shot).toMatch(/^shots\/.+\.png$/u);
    expect(events[3]?.shot).toMatch(/^shots\/.+\.png$/u);
    expect(events[4]?.shot).toMatch(/^shots\/.+\.png$/u);
    expect(events[5]?.shot).toBeNull();
    expect(events[6]?.shot).toBeNull();
    expect(events[7]?.shot).toBeNull();
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("post-mailbox capture omits screenshots for moving shadow-root textareas under strict CSP and overlapping captures without mutating DOM", async () => {
  const browser = await chromium.launch({ headless: true });
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-moving-shadow-shot-"));
  vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
  try {
    const context = await browser.newContext({
      viewport: { width: 400, height: 200 },
    });
    const page = await context.newPage();
    await context.route("https://csp.example.test/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        headers: { "Content-Security-Policy": "style-src 'none'" },
        body: `
          <div id="host"></div>
          <iframe style="display:none" src="about:blank"></iframe>
          <p>Application form</p>
        `,
      }),
    );
    await page.goto("https://csp.example.test/apply");
    await page.evaluate(() => {
      const host = document.getElementById("host")!;
      const root = host.attachShadow({ mode: "open" });
      const ta = document.createElement("textarea");
      ta.id = "moving-ta";
      ta.value = "SECRET-CODE";
      root.appendChild(ta);
    });
    await withVerificationPrivacy(async () => {
      rememberPrivateMailboxText("Date: Dec 3, 2026\nCode: 847291");
      bindTracePage(page, "moving-shadow-textarea");
      // Concurrent overlapping captures must never leak a PNG or hide the live DOM element.
      await Promise.all([traceFinalPage(page), traceFinalPage(page)]);
    });
    const isStillVisible = await page.evaluate(() => {
      const ta = document
        .getElementById("host")
        ?.shadowRoot?.getElementById("moving-ta");
      return Boolean(ta && getComputedStyle(ta).visibility === "visible");
    });
    expect(isStillVisible).toBe(true);
    const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"))!;
    const snapshots = readFileSync(path.join(dir, file), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event: string; shot?: string | null })
      .filter((entry) => entry.event === "page_snapshot");
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]?.shot).toBeNull();
    expect(snapshots[1]?.shot).toBeNull();
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
