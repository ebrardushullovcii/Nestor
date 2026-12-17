import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium, type BrowserContext, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import { readRenderedPageHtml } from "./rendered-page-reader";
import { createHostQueue } from "./host-queue";
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : chromium.executablePath());
it.skipIf(!existsSync(executablePath))(
  "lets scripted listings render with or without a readiness hint and closes only its own tab",
  async () => {
    const html = await readFile(
      new URL("./fixtures/script-rendered-listing.html", import.meta.url),
      "utf8",
    );
    const server = createServer((request, response) => {
      const errorStatus = /\/status\/(\d{3})/u.exec(request.url ?? "");
      if (errorStatus) response.statusCode = Number(errorStatus[1]);
      response.setHeader("Content-Type", "text/html");
      if (request.url === "/board") {
        response.end(`<nav>Browse companies</nav><main></main>
          <script>
            addEventListener("DOMContentLoaded", () => setTimeout(async () => {
              const data = await fetch('/results');
              document.querySelector('main').innerHTML = await data.text();
            }, 1100));
          </script>`);
        return;
      }
      if (request.url === "/results") {
        setTimeout(() => response.end('<a href="/posting">Research engineer</a>'), 425);
        return;
      }
      if (request.url === "/animated") {
        response.end(
          '<main id="clock"></main><script>setInterval(() => document.getElementById("clock").textContent = String(Date.now()), 1)</script>',
        );
        return;
      }
      response.end(html);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture port");
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
      const context = await browser.newContext();
      const personPage = await context.newPage();
      const result = await readRenderedPageHtml(
        context,
        `http://127.0.0.1:${address.port}/job`,
      );
      expect(result.html).toContain('<main id="listing"><h1>Product designer');
      expect(result.visibleText).toContain("Hours vary from 20 to 30");
      expect(result.html).toContain("Hours vary from 20 to 30");
      expect(context.pages()).toEqual([personPage]);
      // Some boards first paint only their navigation and schedule a request
      // for the actual index about one second after DOMContentLoaded.
      const board = await readRenderedPageHtml(
        context,
        `http://127.0.0.1:${address.port}/board`,
      );
      expect(board.visibleText).toContain("Research engineer");
      expect(board.html).toContain('<a href="/posting">');
      expect(context.pages()).toEqual([personPage]);
      const late = await readRenderedPageHtml(
        context,
        `http://127.0.0.1:${address.port}/job`,
        { ready: (markup) => markup.includes('<main id="listing"><h1>') },
      );
      expect(late.visibleText).toContain("Hours vary from 20 to 30");
      expect(late.html).toContain('<main id="listing"><h1>Product designer');
      expect(context.pages()).toEqual([personPage]);
      // A changing page with unrecognized inventory used to hold this slot
      // indefinitely before the browser agent received its first turn.
      const queue = createHostQueue({ limit: 1, perHost: 1 });
      const signal = new AbortController().signal;
      const animated = queue.run("fixture", signal, () =>
        readRenderedPageHtml(
          context,
          `http://127.0.0.1:${address.port}/animated`,
          { ready: () => false },
        ),
      );
      const next = queue.run("fixture", signal, () =>
        readRenderedPageHtml(context, `http://127.0.0.1:${address.port}/job`),
      );
      expect((await animated).html).toContain('id="clock"');
      expect((await next).html).toContain('id="listing"');
      await queue.idle();
      expect(queue.active).toBe(0);
      expect(context.pages()).toEqual([personPage]);
      for (const status of [401, 403, 404, 410, 500]) {
        await expect(
          readRenderedPageHtml(
            context,
            `http://127.0.0.1:${address.port}/status/${status}`,
          ),
        ).rejects.toMatchObject({ status });
        expect(context.pages()).toEqual([personPage]);
      }
      await expect(
        readRenderedPageHtml(context, "file:///private/tmp/a"),
      ).rejects.toThrow("website");
    } finally {
      await browser.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  30_000,
);

function createFakePage(options: {
  url: string;
  html?: string;
  visibleText?: string;
  goto?: () => Promise<{ status: () => number; url: () => string }>;
}) {
  const emitter = new EventEmitter();
  let closed = false;
  const mainFrame = {};
  const close = vi.fn((opts?: { runBeforeUnload?: boolean }) => {
    void opts;
    closed = true;
    emitter.emit("close");
    return Promise.resolve();
  });
  const page = {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener);
      return page;
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.off(event, listener);
      return page;
    },
    url: () => options.url,
    mainFrame: () => mainFrame,
    frames: () => [mainFrame],
    context: () => ({}),
    isClosed: () => closed,
    close,
    goto:
      options.goto ??
      (() => Promise.resolve({ status: () => 200, url: () => options.url })),
    content: () => Promise.resolve(options.html ?? "<main>Listing</main>"),
    locator: () => ({
      evaluate: () => Promise.resolve(options.visibleText ?? "Listing"),
    }),
    waitForLoadState: () => Promise.resolve(),
  };
  return {
    page: page as unknown as Page,
    emitter,
    close,
  };
}

it("closes spawned and nested popups with runBeforeUnload:false and detaches listeners on success and failure", async () => {
  const nestedPopup = createFakePage({ url: "https://example.test/nested" });
  const popup = createFakePage({ url: "https://example.test/popup" });
  const main = createFakePage({
    url: "https://example.test/job",
    html: "<main><h1>Engineer</h1></main>",
    visibleText: "Engineer",
    goto: () => {
      main.emitter.emit("popup", popup.page);
      popup.emitter.emit("popup", nestedPopup.page);
      return Promise.resolve({
        status: () => 200,
        url: () => "https://example.test/job",
      });
    },
  });
  const context = {
    newPage: vi.fn(() => Promise.resolve(main.page)),
  } as unknown as BrowserContext;

  const result = await readRenderedPageHtml(context, "https://example.test/job");
  expect(result).toEqual({
    html: "<main><h1>Engineer</h1></main>",
    finalUrl: "https://example.test/job",
    visibleText: "Engineer",
  });
  expect(main.close).toHaveBeenCalledWith({ runBeforeUnload: false });
  expect(popup.close).toHaveBeenCalledWith({ runBeforeUnload: false });
  expect(nestedPopup.close).toHaveBeenCalledWith({ runBeforeUnload: false });
  expect(main.emitter.listenerCount("request")).toBe(0);
  expect(main.emitter.listenerCount("requestfinished")).toBe(0);
  expect(main.emitter.listenerCount("popup")).toBe(0);
  expect(popup.emitter.listenerCount("popup")).toBe(0);
  expect(nestedPopup.emitter.listenerCount("popup")).toBe(0);

  // Also verify cleanup when navigation fails after spawning a popup.
  const failingPopup = createFakePage({ url: "https://example.test/err-popup" });
  const failingMain = createFakePage({
    url: "https://example.test/error",
    goto: () => {
      failingMain.emitter.emit("popup", failingPopup.page);
      return Promise.reject(new Error("Navigation failed"));
    },
  });
  const failingContext = {
    newPage: vi.fn(() => Promise.resolve(failingMain.page)),
  } as unknown as BrowserContext;

  await expect(
    readRenderedPageHtml(failingContext, "https://example.test/error"),
  ).rejects.toThrow("Navigation failed");
  expect(failingMain.close).toHaveBeenCalledWith({ runBeforeUnload: false });
  expect(failingPopup.close).toHaveBeenCalledWith({ runBeforeUnload: false });
  expect(failingMain.emitter.listenerCount("request")).toBe(0);
  expect(failingMain.emitter.listenerCount("requestfinished")).toBe(0);
  expect(failingMain.emitter.listenerCount("popup")).toBe(0);
  expect(failingPopup.emitter.listenerCount("popup")).toBe(0);
});
