import { chromium, type Response } from "playwright";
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
