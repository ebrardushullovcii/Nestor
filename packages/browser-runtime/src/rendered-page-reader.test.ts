import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { expect, it } from "vitest";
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
