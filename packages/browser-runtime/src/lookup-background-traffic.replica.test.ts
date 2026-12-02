import { createServer, type Server } from "node:http";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createPlaywrightApplyPageMechanics } from "./apply-page-mechanics";
import { inspectPagePicker } from "./choose-page-option";

let browser: Browser;
let server: Server;
let origin: string;

beforeAll(async () => {
  server = createServer((request, response) => {
    switch (request.url) {
      case "/events":
      case "/blocking.js": {
        const eventStream = request.url === "/events";
        response.setHeader(
          "content-type",
          eventStream ? "text/event-stream" : "application/javascript",
        );
        const chunk = eventStream ? "data: tick\n\n" : "// tick\n";
        response.write(chunk);
        const ticker = setInterval(() => response.write(chunk), 250);
        response.on("close", () => clearInterval(ticker));
        break;
      }
      case "/held":
        response.setHeader("content-type", "application/json");
        response.write("[");
        break;
      case "/poll":
      case "/lookup": {
        const lookup = request.url === "/lookup";
        const timer = setTimeout(
          () => response.end(lookup ? "Porto" : "heartbeat"),
          lookup ? 1_450 : 450,
        );
        response.on("close", () => clearTimeout(timer));
        break;
      }
      case "/destination?":
      case "/destination":
        response.setHeader("content-type", "text/html");
        response.end(
          '<!doctype html><input value="replacement"><script src="/blocking.js"></script>',
        );
        break;
      default:
        response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No HTTP port");
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

type Background = "stream" | "poll" | "held";
const traffic = (background: Background) =>
  ({
    stream: 'new EventSource("/events"); fetch("/events");',
    poll: 'const poll = () => fetch("/poll"); poll(); setInterval(poll, 1000);',
    held: 'fetch("/held");',
  })[background];
const backgroundPath = { stream: "/events", poll: "/poll", held: "/held" };

async function withPage(html: string, use: (page: Page) => Promise<void>) {
  const page = await browser.newPage();
  try {
    await page.route("**/form", (route) =>
      route.fulfill({ contentType: "text/html", body: html }),
    );
    await page.goto(`${origin}/form`);
    await use(page);
  } finally {
    await page.close();
  }
}

const field = `
  <label>City <input id="city" role="combobox" aria-controls="cities"
    aria-expanded="true"></label>
  <div id="cities" role="listbox" style="min-height:1em"></div>
`;
const startFieldTraffic = (background: Background) => `
  ${field}
  <script>
    const start = () => { ${traffic(background)} };
    city.addEventListener("input", start, { once: true });
    city.addEventListener("keydown", (event) => {
      if (event.key === "Enter") start();
    });
  </script>
`;

const fieldActions = ["Enter", "typeKeys", "fillText"] as const;
function runFieldAction(page: Page, action: (typeof fieldActions)[number]) {
  const raw = createPlaywrightApplyPageMechanics(page);
  if (action === "Enter") return raw.pressKey("c0", "Enter");
  if (action === "typeKeys") return raw.typeKeys!("c0", "Por");
  return raw.fillText("c0", "Por");
}

test.each(
  (["stream", "poll", "held"] as const).flatMap((background) =>
    fieldActions.map((action) => [action, background] as const),
  ),
)(
  "%s settles with same-frame %s traffic",
  async (action, background) => {
    await withPage(startFieldTraffic(background), async (page) => {
      const requested = page.waitForRequest(
        origin + backgroundPath[background],
      );
      const started = Date.now();
      const result = await runFieldAction(page, action);
      await requested;
      expect(result).toMatchObject({
        ok: true,
        controlState: { present: true },
        optionList: { open: true, busy: false, options: [] },
      });
      expect(Date.now() - started).toBeLessThan(
        background === "stream" ? 3_000 : 7_000,
      );
    });
  },
  12_000,
);

test.each(["Enter", "typeKeys"] as const)(
  "%s returns a page-closed error when the page closes during lookup",
  async (action) => {
    await withPage(startFieldTraffic("held"), async (page) => {
      const requested = page.waitForRequest(`${origin}/held`);
      const result = runFieldAction(page, action);
      await requested;
      await page.evaluate(
        () => new Promise((resolve) => setTimeout(resolve, 250)),
      );
      const closing = Date.now();
      await page.close();
      const outcome = await result;
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? undefined : outcome.error).toMatch(/page closed/iu);
      expect(Date.now() - closing).toBeLessThan(2_000);
    });
  },
);

test("Enter ends the old field lookup when its document is replaced", async () => {
  await withPage(
    `<form action="/destination">${field}</form>`,
    async (page) => {
      const committed = page.waitForURL(/\/destination/u, {
        waitUntil: "commit",
      });
      const result = await runFieldAction(page, "Enter");
      await committed;
      expect(result).toEqual({
        ok: true,
        observedValue: "Enter",
        controlState: { present: false },
      });
      expect(await page.evaluate(() => document.readyState)).toBe("loading");
    },
  );
}, 5_000);

test("Enter does not observe a replacement input in the same document", async () => {
  await withPage(
    `${field}<script>
      city.onkeydown = (event) => {
        if (event.key !== "Enter") return;
        fetch("/held");
        city.outerHTML = '<input value="replacement">';
      };
    </script>`,
    async (page) => {
      expect(await runFieldAction(page, "Enter")).toEqual({
        ok: true,
        observedValue: "Enter",
        controlState: { present: false },
      });
      expect(await page.locator("input").inputValue()).toBe("replacement");
    },
  );
}, 3_000);

const xhr = `
  function lookup(offer) {
    const request = new XMLHttpRequest();
    request.open("GET", "/lookup");
    request.onload = () => offer(request.responseText);
    request.send();
  }
`;
const custom = (background: Background, slow: boolean) =>
  slow
    ? `
      ${field}
      <script>
        ${xhr}
        city.oninput = () => {
          ${traffic(background)}
          lookup((text) => {
            const row = document.createElement("div");
            row.setAttribute("role", "option");
            row.textContent = text;
            row.onclick = () => {
              city.value = text;
              city.setAttribute("aria-expanded", "false");
              cities.hidden = true;
            };
            cities.append(row);
          });
        };
      </script>
    `
    : `
      <button id="city" role="combobox" aria-expanded="false"
        aria-controls="cities">Choose city</button>
      <div id="cities" role="listbox" style="min-height:1em" hidden></div>
      <script>
        city.onclick = () => {
          ${traffic(background)}
          city.setAttribute("aria-expanded", "true");
          cities.hidden = false;
        };
        city.onkeydown = (event) => {
          if (event.key !== "Escape") return;
          city.setAttribute("aria-expanded", "false");
          cities.hidden = true;
        };
      </script>
    `;
const native = (background: Background, slow: boolean) => `
  <select id="city">
    <option value="">Select a city</option>
  </select>
  <script>
    ${xhr}
    city.onchange = () => {
      ${traffic(background)}
      ${slow ? "lookup((text) => city.add(new Option(text, text)));" : ""}
    };
  </script>
`;

test.each(["stream", "poll"] as const)(
  "custom and native pickers with %s traffic settle when the list stays empty",
  async (background) => {
    await withPage(custom(background, false), async (page) => {
      const raw = createPlaywrightApplyPageMechanics(page);
      expect(await raw.chooseOption("c0", "Porto")).toMatchObject({
        ok: false,
        optionList: { options: [], complete: false },
      });
    });
    await withPage(native(background, false), async (page) => {
      const raw = createPlaywrightApplyPageMechanics(page);
      const result = raw.chooseOption("c0", "Porto");
      await page.locator("select").dispatchEvent("change");
      const outcome = await result;
      expect(outcome.ok).toBe(false);
      expect(outcome.ok ? undefined : outcome.error).toContain(
        "no choices to read",
      );
    });
  },
  14_000,
);

test("inspecting an empty picker settles with periodic same-frame traffic", async () => {
  await withPage(custom("poll", false), async (page) => {
    await expect(
      inspectPagePicker(page, page.locator("#city")),
    ).resolves.toMatchObject({
      options: [],
    });
  });
}, 8_000);

test.each(["stream", "poll"] as const)(
  "custom and native pickers select a result from a slow XHR with %s traffic",
  async (background) => {
    for (const fixture of [custom, native]) {
      await withPage(fixture(background, true), async (page) => {
        const raw = createPlaywrightApplyPageMechanics(page);
        const result = raw.chooseOption("c0", "Porto");
        if (fixture === native)
          await page.locator("select").dispatchEvent("change");
        expect(await result).toMatchObject({
          ok: true,
          observedValue: "Porto",
        });
        expect(await page.locator("#city").inputValue()).toBe("Porto");
      });
    }
  },
  8_000,
);
