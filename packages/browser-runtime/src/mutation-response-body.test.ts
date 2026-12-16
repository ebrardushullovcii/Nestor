import { chromium, type Page, type Response } from "playwright";
import { expect, test } from "vitest";
import {
  installMutationResponseBodyObserver,
  readPageMutationResponseText,
} from "./mutation-response-body";

test("a clone with no reader stays unreadable rather than publishing an empty success", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("http://fixture.example.test/**", (route) =>
      route.fulfill({
        status: 200,
        contentType:
          route.request().method() === "POST"
            ? "application/json"
            : "text/html",
        body:
          route.request().method() === "POST"
            ? '{"uploadId":"synthetic-file-1"}'
            : "<p>Fixture</p>",
      }),
    );
    await page.goto("http://fixture.example.test/form");
    await page.evaluate(() => {
      const clone: unknown = Reflect.get(
        globalThis.Response.prototype,
        "clone",
      );
      if (typeof clone !== "function")
        throw new Error("Missing response clone");
      globalThis.Response.prototype.clone = function (
        this: globalThis.Response,
      ) {
        const copy = Reflect.apply(clone, this, []) as globalThis.Response;
        Object.defineProperty(copy, "body", { value: null });
        return copy;
      };
    });
    await page.evaluate(installMutationResponseBodyObserver);
    const text = await page.evaluate(async () => {
      await (
        await fetch("/upload", { method: "POST", body: "synthetic-file" })
      ).text();
      const entries = (window as unknown as Record<string, unknown>)
        .__nestorMutationResponses as { text: string | null }[];
      return entries.at(-1)?.text;
    });
    expect(text).toBeNull();
  } finally {
    await browser.close();
  }
});

test("recovers unique page-captured JSON receipt when an async multipart upload has opaque postDataBuffer() and CDP response.text() fails", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("http://fixture.example.test/**", (route) =>
      route.fulfill({
        status: 200,
        contentType:
          route.request().method() === "POST"
            ? "application/json"
            : "text/html",
        body:
          route.request().method() === "POST"
            ? '{"uploadId":"opaque-multipart-1","fileName":"candidate-resume.pdf"}'
            : "<p>Fixture</p>",
      }),
    );
    await page.goto("http://fixture.example.test/form");
    await page.evaluate(installMutationResponseBodyObserver);

    const [realResponse] = await Promise.all([
      page.waitForResponse("http://fixture.example.test/upload"),
      page.evaluate(async () => {
        const form = new FormData();
        form.append(
          "resume",
          new File([new Uint8Array([37, 80, 68, 70])], "candidate-resume.pdf", {
            type: "application/pdf",
          }),
        );
        await (await fetch("/upload", { method: "POST", body: form })).text();
      }),
    ]);

    // Simulate Electron/Chromium omitting postDataBuffer() for multipart File
    // payloads AND CDP evicting response.text().
    const realRequest = realResponse.request();
    const opaqueResponse = {
      status: () => realResponse.status(),
      headers: () => realResponse.headers(),
      url: () => realResponse.url(),
      text: () => Promise.reject(new Error("CDP body evicted")),
      request: () => ({
        method: () => realRequest.method(),
        url: () => realRequest.url(),
        headers: () => realRequest.headers(),
        postDataBuffer: () => null,
        postData: () => null,
        frame: () => realRequest.frame(),
      }),
    } as unknown as Response;

    const recovered = await readPageMutationResponseText(page, opaqueResponse);
    expect(JSON.parse(recovered)).toEqual({
      uploadId: "opaque-multipart-1",
      fileName: "candidate-resume.pdf",
    });

    // Two concurrent unclaimed opaque uploads to the same URL remain ambiguous
    // and fail closed rather than guessing.
    await page.evaluate(() => {
      const entries = (window as unknown as Record<string, unknown>)
        .__nestorMutationResponses as Array<Record<string, unknown>>;
      const now = Date.now();
      entries.push(
        {
          method: "POST",
          url: "http://fixture.example.test/ambiguous",
          bodyKey: '["files",[["resume","a.pdf",4]]]',
          startedAt: now,
          status: 200,
          text: '{"uploadId":"a"}',
        },
        {
          method: "POST",
          url: "http://fixture.example.test/ambiguous",
          bodyKey: '["files",[["resume","b.pdf",4]]]',
          startedAt: now,
          status: 200,
          text: '{"uploadId":"b"}',
        },
      );
    });
    const ambiguousResponse = {
      status: () => 200,
      headers: () => ({ "content-type": "application/json" }),
      url: () => "http://fixture.example.test/ambiguous",
      text: () => Promise.reject(new Error("CDP body evicted")),
      request: () => ({
        method: () => "POST",
        url: () => "http://fixture.example.test/ambiguous",
        headers: () => ({ "content-type": "multipart/form-data; boundary=x" }),
        postDataBuffer: () => null,
        postData: () => null,
        frame: () => page.mainFrame(),
      }),
    } as unknown as Response;
    await expect(
      readPageMutationResponseText(page, ambiguousResponse),
    ).rejects.toThrow();

    // A body-less POST (no content-type / content-length) must never claim a
    // captured upload response at the same URL.
    await page.evaluate(() => {
      const entries = (window as unknown as Record<string, unknown>)
        .__nestorMutationResponses as Array<Record<string, unknown>>;
      entries.push({
        method: "POST",
        url: "http://fixture.example.test/empty-post",
        bodyKey: '["files",[["resume","a.pdf",4]]]',
        startedAt: Date.now(),
        status: 200,
        text: '{"uploadId":"real-upload"}',
      });
    });
    const bodylessPost = {
      status: () => 200,
      headers: () => ({ "content-type": "application/json" }),
      url: () => "http://fixture.example.test/empty-post",
      text: () => Promise.reject(new Error("CDP body evicted")),
      request: () => ({
        method: () => "POST",
        url: () => "http://fixture.example.test/empty-post",
        headers: () => ({}),
        postDataBuffer: () => null,
        postData: () => null,
        frame: () => page.mainFrame(),
      }),
    } as unknown as Response;
    await expect(
      readPageMutationResponseText(page, bodylessPost),
    ).rejects.toThrow();
  } finally {
    await browser.close();
  }
});

test("skips background frame.evaluate polling when native response.text() succeeds", async () => {
  let evaluateCalls = 0;
  const fakePage = {} as unknown as Page;
  const fakeFrame = {
    page: () => fakePage,
    evaluate: () => {
      evaluateCalls += 1;
      return Promise.resolve(null);
    },
  };
  const normalResponse = {
    status: () => 200,
    headers: () => ({ "content-type": "application/json" }),
    url: () => "http://fixture.example.test/submit",
    text: () => Promise.resolve('{"ok":true}'),
    request: () => ({
      method: () => "POST",
      url: () => "http://fixture.example.test/submit",
      headers: () => ({ "content-type": "application/json" }),
      postDataBuffer: () => Buffer.from('{"step":1}'),
      postData: () => '{"step":1}',
      frame: () => fakeFrame,
    }),
  } as unknown as Response;

  const text = await readPageMutationResponseText(fakePage, normalResponse);
  expect(text).toBe('{"ok":true}');
  // Wait beyond the 2ms head-start window to ensure fallback stays cancelled.
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(evaluateCalls).toBe(0);
});

test("never reuses a primary-consumed receipt for a second identical POST and captures fetch(new Request(...)) bodies", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    let postCount = 0;
    await page.route("http://fixture.example.test/**", (route) => {
      if (route.request().method() === "POST") {
        postCount += 1;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body:
            postCount === 1
              ? '{"result":"first accepted"}'
              : '{"result":"second rejected"}',
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<p>Fixture</p>",
      });
    });
    await page.goto("http://fixture.example.test/form");
    await page.evaluate(installMutationResponseBodyObserver);

    // First POST succeeds normally via CDP response.text().
    const [firstResp] = await Promise.all([
      page.waitForResponse("http://fixture.example.test/submit"),
      page.evaluate(async () => {
        await (
          await fetch("/submit", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: '{"answer":"yes"}',
          })
        ).text();
      }),
    ]);
    expect(await readPageMutationResponseText(page, firstResp)).toBe(
      '{"result":"first accepted"}',
    );

    // Second identical POST uses fetch(new Request(...)) and has CDP body evicted.
    const [secondResp] = await Promise.all([
      page.waitForResponse("http://fixture.example.test/submit"),
      page.evaluate(async () => {
        const req = new Request("/submit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"answer":"yes"}',
        });
        await (await fetch(req)).text();
      }),
    ]);
    const evictedSecond = {
      status: () => secondResp.status(),
      headers: () => secondResp.headers(),
      url: () => secondResp.url(),
      text: () => Promise.reject(new Error("CDP body evicted")),
      request: () => secondResp.request(),
    } as unknown as Response;
    expect(await readPageMutationResponseText(page, evictedSecond)).toBe(
      '{"result":"second rejected"}',
    );

    // A third evicted POST that was never captured by the page observer must
    // fail closed rather than reusing either earlier receipt.
    const uncapturedThird = {
      status: () => 200,
      headers: () => ({ "content-type": "application/json" }),
      url: () => "http://fixture.example.test/submit",
      text: () => Promise.reject(new Error("CDP body evicted")),
      request: () => ({
        method: () => "POST",
        url: () => "http://fixture.example.test/submit",
        headers: () => ({ "content-type": "application/json" }),
        postDataBuffer: () => Buffer.from('{"answer":"yes"}'),
        postData: () => '{"answer":"yes"}',
        frame: () => page.mainFrame(),
      }),
    } as unknown as Response;
    await expect(
      readPageMutationResponseText(page, uncapturedThird),
    ).rejects.toThrow();
  } finally {
    await browser.close();
  }
});

test("recovers a completed page receipt when navigation occurs at 10ms and CDP evicts at 40ms", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("http://fixture.example.test/**", (route) =>
      route.fulfill({
        status: 200,
        contentType:
          route.request().method() === "POST"
            ? "application/json"
            : "text/html",
        body:
          route.request().method() === "POST"
            ? '{"receipt":"saved-before-nav"}'
            : "<p>Fixture</p>",
      }),
    );
    await page.goto("http://fixture.example.test/form");
    await page.evaluate(installMutationResponseBodyObserver);

    const [realResp] = await Promise.all([
      page.waitForResponse("http://fixture.example.test/submit"),
      page.evaluate(async () => {
        await (
          await fetch("/submit", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: '{"step":2}',
          })
        ).text();
      }),
    ]);

    const slowEvicted = {
      status: () => realResp.status(),
      headers: () => realResp.headers(),
      url: () => realResp.url(),
      text: () =>
        new Promise<string>((_, reject) => {
          setTimeout(() => reject(new Error("CDP body evicted")), 40);
        }),
      request: () => realResp.request(),
    } as unknown as Response;

    setTimeout(() => {
      void page
        .goto("http://fixture.example.test/thanks")
        .catch(() => undefined);
    }, 10);

    expect(await readPageMutationResponseText(page, slowEvicted)).toBe(
      '{"receipt":"saved-before-nav"}',
    );
  } finally {
    await browser.close();
  }
});
