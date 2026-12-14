import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { createBrowserAgentRuntime } from "./playwright-browser-runtime";

const url = "https://site.test/account";
const label = "Review account";
let browser: Browser;
let context: BrowserContext;
let existing: Page;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
beforeEach(async () => {
  context = await browser.newContext({ offline: true });
  await context.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<title>Account</title>
        <input aria-label="Display name">
        <input aria-label="Document" type="file">
        <button onclick="window.open('/step')">Next step</button>`,
    }),
  );
  existing = await context.newPage();
  await existing.goto(url);
  await existing.locator("input").first().fill("Already open");
});
afterEach(() => context.close());
afterAll(() => browser.close());

function taskRuntime() {
  return createBrowserAgentRuntime({
    userDataDir: "unused",
    browserHost: {
      connect: () => Promise.resolve(browser),
      getOpenBrowser: () => Promise.resolve(browser),
      close: vi.fn(),
      assertAutomationSafe: vi.fn(),
    },
  });
}

test("a task reads and uploads in a dedicated tab, then parks that exact page without its auxiliary tab", async () => {
  const signal = new AbortController().signal;
  const claimed: Page[] = [];
  const parkPage = vi.fn((page: Page) => {
    expect(page).toBe(claimed[0]);
    expect(claimed[1]!.isClosed()).toBe(true);
    return Promise.resolve("native-tab");
  });
  const bytes = Buffer.from("%PDF-1.4 synthetic document");
  const result = await taskRuntime().withTaskPage!(
    {
      url,
      label,
      signal,
      host: {
        onAutomationPage(page) {
          expect(page.url()).toBe("about:blank");
          claimed.push(page);
        },
        parkPage,
      },
    },
    async (hands, received) => {
      expect(received).toBe(signal);
      const view = await hands.readPage();
      expect(view.title).toBe("Account");
      const [name, file] = view.controls;
      expect(
        await hands.fillText(name!.ref ?? `c${name!.index}`, "New name"),
      ).toMatchObject({
        ok: true,
      });
      expect(
        await hands.uploadFile(file!.ref ?? `c${file!.index}`, {
          name: "original.pdf",
          mimeType: "application/pdf",
          bytes,
        }),
      ).toMatchObject({ ok: true });
      expect(await hands.openTab!("https://site.test/other")).toMatchObject({
        ok: true,
      });
      return { value: { reviewed: true }, keepOpen: true };
    },
  );
  expect(result).toEqual({ value: { reviewed: true }, tabId: "native-tab" });
  expect(parkPage).toHaveBeenCalledOnce();
  expect(context.pages()).toEqual([existing, claimed[0]]);
  expect(await existing.locator("input").first().inputValue()).toBe(
    "Already open",
  );
  expect(await claimed[0]!.locator("input").first().inputValue()).toBe(
    "New name",
  );
  const attached = await claimed[0]!
    .locator("input[type=file]")
    .evaluate(async (node: HTMLInputElement) => {
      const file = node.files![0]!;
      return { name: file.name, type: file.type, text: await file.text() };
    });
  expect(attached).toEqual({
    name: "original.pdf",
    type: "application/pdf",
    text: bytes.toString(),
  });
});

test.each(["finish", "failure", "stop"])(
  "a task releases only its own tabs on %s",
  async (outcome) => {
    const controller = new AbortController();
    const parkPage = vi.fn(() => Promise.resolve("wrong"));
    const pending = taskRuntime().withTaskPage!(
      { url, label, signal: controller.signal, host: { parkPage } },
      async (hands) => {
        const page = context.pages()[1]!;
        const popup = page.waitForEvent("popup");
        await page.locator("button").click();
        await popup;
        await hands.openTab!("https://site.test/other");
        if (outcome === "failure") throw new Error("task error");
        if (outcome === "stop") controller.abort();
        return { value: 42, keepOpen: outcome === "stop" };
      },
    );
    if (outcome === "failure")
      await expect(pending).rejects.toThrow("task error");
    else if (outcome === "stop")
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    else await expect(pending).resolves.toEqual({ value: 42, tabId: null });
    expect(parkPage).not.toHaveBeenCalled();
    expect(context.pages()).toEqual([existing]);
  },
);

test("handoff retains the original page and its live popup return path without a host id", async () => {
  const result = await taskRuntime().withTaskPage!(
    { url, label, signal: new AbortController().signal },
    async (hands) => {
      const page = context.pages()[1]!;
      const popup = page.waitForEvent("popup");
      await page.locator("button").click();
      await popup;
      const view = await hands.readPage();
      expect(view.openedTabs).toHaveLength(1);
      expect(
        await hands.adoptOpenedTab!(view.openedTabs[0]!.index),
      ).toMatchObject({ ok: true });
      expect((await hands.readPage()).accountWindow?.pathname).toBe("/step");
      return { value: "review", keepOpen: true };
    },
  );
  expect(result).toEqual({ value: "review", tabId: null });
  const [, primary, popup] = context.pages();
  expect(await popup!.opener()).toBe(primary);
  expect(primary!.url()).toBe(url);
});

test("Stop during the opening navigation cancels before the callback and leaves the existing page alone", async () => {
  const controller = new AbortController();
  const run = vi.fn(() => Promise.resolve({ value: null, keepOpen: false }));
  await context.route(url, (route) => {
    controller.abort();
    return route.abort();
  });
  await expect(
    taskRuntime().withTaskPage!({ url, label, signal: controller.signal }, run),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(run).not.toHaveBeenCalled();
  expect(context.pages()).toEqual([existing]);
});
