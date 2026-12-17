import { createServer, type Server } from "node:http";
import { chromium, type Browser, type Page, type Request } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";

let browser: Browser;
let server: Server;
let origin: string;
const background = `
  new EventSource("/events");
  const poll = () => fetch("/poll");
  poll(); setInterval(poll, 1000);
`;

beforeAll(async () => {
  server = createServer((req, res) => {
    switch (req.url) {
      case "/events":
      case "/stream":
      case "/blocking.js": {
        const script = req.url === "/blocking.js";
        const chunk = script ? "// tick\n" : "data: tick\n\n";
        res.writeHead(200, {
          "Content-Type": script
            ? "application/javascript"
            : "text/event-stream",
        });
        res.write(chunk);
        const timer = setInterval(() => res.write(chunk), 200);
        res.on("close", () => clearInterval(timer));
        break;
      }
      case "/poll":
        res.end("heartbeat");
        break;
      case "/held":
      case "/beacon":
        // No response headers until the test closes the page.
        break;
      case "/submit": {
        res.writeHead(422, { "Content-Type": "text/plain" });
        res.write("Please choose ");
        const timer = setTimeout(() => res.end("a location."), 1_500);
        res.on("close", () => clearTimeout(timer));
        break;
      }
      case "/slow-document": {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.write("<!doctype html><title>Loading</title>");
        const chunks = setInterval(
          () => res.write("<!-- still receiving -->"),
          2_000,
        );
        const end = setTimeout(() => res.end("<h1>Loaded</h1>"), 16_500);
        res.on("close", () => {
          clearInterval(chunks);
          clearTimeout(end);
        });
        break;
      }
      case "/stalled":
        res
          .writeHead(200, { "Content-Type": "text/html" })
          .end(
            `<script>${background}</script><script src="/blocking.js"></script>`,
          );
        break;
      default:
        res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected TCP port");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/**
 * Whether a request to `url` has finished or failed since this call. The
 * fixtures below never finish theirs, so `false` after an action returns
 * proves the action did not wait for that request, on any machine speed.
 */
function requestEnded(page: Page, url: string): () => boolean {
  let ended = false;
  const end = (request: Request) => {
    if (request.url() === url) ended = true;
  };
  page.on("requestfinished", end);
  page.on("requestfailed", end);
  return () => ended;
}

async function clickFixture(
  action: string,
  use: (page: Page, ref: string) => Promise<void>,
) {
  const page = await browser.newPage();
  try {
    await page.route("**/form", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<button id="next">Page 2</button><script>
        ${background}
        next.onclick = () => { next.textContent = "Opened"; ${action} };
      </script>`,
      }),
    );
    const events = page.waitForResponse(origin + "/events");
    const poll = page.waitForResponse(origin + "/poll");
    await page.goto(origin + "/form");
    await Promise.all([events, poll]);
    const observation =
      await createPlaywrightApplyPageMechanics(page).readPage();
    const button = observation.actions.find(
      (action) => action.label === "Page 2",
    )!;
    await use(page, button.ref ?? `a${button.index}`);
  } finally {
    await page.close();
  }
}

test.each(["held", "stream", "beacon"])(
  "pagination returns while a %s POST, SSE and polling are still open",
  async (kind) => {
    const action =
      kind === "beacon"
        ? 'navigator.sendBeacon("/beacon", "event")'
        : `fetch("/${kind}", {method: "POST", body: "page=2"})`;
    await clickFixture(action, async (page, ref) => {
      const request = page.waitForRequest(origin + "/" + kind);
      const ended = requestEnded(page, origin + "/" + kind);
      const result =
        await createPlaywrightApplyPageMechanics(page).clickElement(ref);
      // The server never finishes this POST: the click did not wait for it.
      expect(ended()).toBe(false);
      expect((await request).method()).toBe("POST");
      expect(result).toMatchObject({ ok: true });
      expect(await page.locator("button").textContent()).toBe("Opened");
    });
  },
  6_000,
);

test("send records a slow submit refusal without waiting for a streaming POST, while polls continue", async () => {
  await clickFixture(
    'fetch("/stream", {method: "POST", body: "updates"}); fetch("/submit", {method: "POST", body: "form"});',
    async (page, ref) => {
      const poll = page.waitForResponse(origin + "/poll");
      const streamEnded = requestEnded(page, origin + "/stream");
      const result = await createPlaywrightApplyPageMechanics(
        page,
      ).clickElement(ref, { applicationSend: true });
      // The refusal's last words arrive 1.5 s after its headers, so the
      // whole text below proves the send waited for them; the stream never
      // ends, so it is still open.
      expect(streamEnded()).toBe(false);
      await poll;
      expect(result.ok).toBe(true);
      expect(result.clickFacts?.requestsAfterClick).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: "/stream",
            status: 200,
            finalSubmit: false,
          }),
          expect.objectContaining({
            path: "/submit",
            status: 422,
            finalSubmit: true,
            responseText: "Please choose a location.",
          }),
        ]),
      );
    },
  );
}, 7_000);

test("a click into a stalled document releases the caller while the new page polls and streams", async () => {
  await clickFixture('location.href = "/stalled"', async (page, ref) => {
    let polls = 0;
    let scriptFinished = false;
    page.on("response", (response) => {
      if (response.url() === origin + "/poll") polls++;
    });
    page.on("requestfinished", (request) => {
      if (request.url() === origin + "/blocking.js") scriptFinished = true;
    });
    const scriptAborted = page.waitForEvent(
      "requestfailed",
      (request) => request.url() === origin + "/blocking.js",
    );
    const result =
      await createPlaywrightApplyPageMechanics(page).clickElement(ref);
    expect(page.url()).toBe(origin + "/stalled");
    expect(result.ok).toBe(false);
    expect(polls).toBeGreaterThan(8);
    // The blocking script never finishes; releasing the stalled navigation
    // stops it via window.stop() rather than waiting forever.
    expect(scriptFinished).toBe(false);
    expect((await scriptAborted).failure()?.errorText).toContain("ERR_ABORTED");
  });
}, 21_000);

test("a click waits beyond one idle interval while its main document is arriving", async () => {
  await clickFixture('location.href = "/slow-document"', async (page, ref) => {
    const result =
      await createPlaywrightApplyPageMechanics(page).clickElement(ref);
    expect(result.ok).toBe(true);
    expect(await page.locator("h1").textContent()).toBe("Loaded");
  });
}, 22_000);

test("an in-place click on a loading document does not wait for its blocked script", async () => {
  const page = await browser.newPage();
  try {
    await page.route("**/form", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<button onclick="this.textContent='Page 2'; history.pushState({}, '', '?page=2')">Next</button>
      <script>${background}</script><script src="/blocking.js"></script>`,
      }),
    );
    await page.goto(origin + "/form", { waitUntil: "commit" });
    await page.locator("button").waitFor();
    const result =
      await createPlaywrightApplyPageMechanics(page).clickElement("a0");
    expect(result.ok).toBe(true);
    expect(await page.evaluate(() => document.readyState)).toBe("loading");
    expect(await page.locator("button").textContent()).toBe("Page 2");
  } finally {
    await page.close();
  }
}, 3_000);

test("Stop releases a send waiting for headers and a new run can click the same page", async () => {
  await clickFixture('fetch("/held", {method: "POST"})', async (page, ref) => {
    const stop = new AbortController();
    const sent = page.waitForRequest(origin + "/held");
    const result = createPlaywrightApplyPageMechanics(
      page,
      stop.signal,
    ).clickElement(ref, { applicationSend: true });
    await sent;
    stop.abort();
    expect((await result).clickFacts?.requestsAfterClick).toContainEqual(
      expect.objectContaining({ path: "/held", status: null }),
    );
    await page.evaluate(() => {
      document.querySelector("button")!.onclick = () =>
        (document.body.dataset.again = "yes");
    });
    expect(
      (await createPlaywrightApplyPageMechanics(page).clickElement(ref)).ok,
    ).toBe(true);
    expect(await page.locator("body").getAttribute("data-again")).toBe("yes");
  });
}, 4_000);
