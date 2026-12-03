import {
  SubmissionActionRequestSchema,
  SubmissionBrowserActionDiagnosticsSchema,
} from "@nestor/contracts";
import { EventEmitter } from "node:events";
import { JSDOM } from "jsdom";
import type { Page } from "playwright";
import { afterEach, expect, test, vi } from "vitest";
import { watchFormMutations, watchPagePress } from "./page-press-facts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function answer(request: object, status = 200, type = "application/json") {
  return {
    request: () => request,
    status: () => status,
    headers: () => ({ "content-type": type }),
  };
}

test.each([
  { duringPress: true, contentType: "Text/HTML; charset=UTF-8", status: 400 },
  { duringPress: false, contentType: "text/plain", status: 200 },
])(
  "keeps only bounded visible HTML response facts ($contentType, $status)",
  async ({ duringPress, contentType, status }) => {
    vi.useFakeTimers();
    const { window } = new JSDOM();
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("NodeFilter", window.NodeFilter);
    const url = new URL("https://replica.test/apply/engineer");
    const page = Object.assign(new EventEmitter(), {
      url: () => url.href,
      isClosed: () => false,
      evaluate: (read: (markup: string) => string, markup: string) =>
        Promise.resolve(read(markup)),
    });
    const browserPage = page as unknown as Page;
    const press =
      duringPress && watchPagePress(browserPage, { applicationSend: true });
    const watch =
      !duringPress && watchFormMutations(browserPage, url.origin, () => true);
    const request = {
      url: () => url.href,
      method: () => "POST",
      resourceType: () => "fetch",
      postDataBuffer: () => null,
    };
    const markup = `<!DOCTYPE html><html><head><title>Application &amp; verification</title>
    <script src="IN/AwliWidget" data-api-key="widget-key">widget-payload</script>
    <script data-apikey="bugsnag-key">${"x".repeat(740_000)}</script>
    <style>.private-style { color: red }</style></head><body>
    <noscript>hidden-noscript</noscript><svg><text>hidden-svg</text></svg>
    <div hidden>hidden-content</div><div style="display: none">inline-hidden</div>
    <p>Application to Engineer</p><p>${" Unrelated page copy ".repeat(600)}</p>
    <div role="alert">Security verification &nbsp; failed. <b>Please use another browser.</b></div>
    </body></html>`;
    try {
      page.emit("request", request);
      page.emit("response", {
        ...answer(request, status, contentType),
        text: () => Promise.resolve(markup),
      });
      page.emit("requestfinished", request);
      let entry;
      if (press) {
        const facts = press.finish();
        await vi.advanceTimersByTimeAsync(1000);
        [entry] = (await facts).requestsAfterClick;
      } else if (watch) [entry] = await watch.flush();
      expect(entry).toMatchObject({
        method: "POST",
        host: url.host,
        path: url.pathname,
        status,
        finalSubmit: true,
      });
      expect(entry?.responseText).toMatch(
        /^Application & verification\nSecurity verification failed\. Please use another browser\.\nApplication to Engineer/u,
      );
      expect(entry?.responseText?.length).toBeLessThan(8500);
      expect(entry?.responseText).toMatch(/…$/u);
      expect(entry?.responseText).not.toMatch(
        /<|widget-key|widget-payload|bugsnag-key|private-style|hidden-|inline-hidden/u,
      );
    } finally {
      if (watch) watch.stop();
      window.close();
    }
  },
);

test.each([
  [
    "application/problem+json",
    JSON.stringify(
      {
        detail: "a".repeat(20_000),
        error: { field: "Work location", choices: ["Remote", "Office"] },
      },
      null,
      2,
    ),
  ],
  ["text/plain; charset=utf-8", "Choose a location.\nUse the dropdown."],
])("preserves the complete %s API error body", async (type, body) => {
  vi.useFakeTimers();
  const page = Object.assign(new EventEmitter(), {
    url: () => "https://replica.test/apply",
  });
  const press = watchPagePress(page as unknown as Page, {
    applicationSend: true,
  });
  const request = {
    url: page.url,
    method: () => "POST",
    resourceType: () => "xhr",
    postDataBuffer: () => null,
  };
  page.emit("request", request);
  page.emit("response", {
    ...answer(request, 422, type),
    text: () => Promise.resolve(body),
  });
  page.emit("requestfinished", request);
  const facts = press.finish();
  await vi.advanceTimersByTimeAsync(1000);
  expect((await facts).requestsAfterClick).toMatchObject([
    { status: 422, responseText: body },
  ]);
});

test("keeps the Submit request when the page also loads non-network URLs", async () => {
  const page = Object.assign(new EventEmitter(), {
    url: () => "https://replica.test/apply",
  });
  const press = watchPagePress(page as unknown as Page, {
    applicationSend: true,
  });
  for (const url of [
    "data:image/png;base64,AA==",
    "blob:https://replica.test/preview",
    "about:blank",
    "javascript:void(0)",
    "chrome-extension://extension/preview",
  ]) {
    const request = {
      method: () => "GET",
      resourceType: () => "fetch",
      url: () => url,
    };
    page.emit("request", request);
    page.emit("response", answer(request));
    page.emit("requestfinished", request);
  }
  for (const [url, body] of [
    ["https://replica.test/analytics/event", null],
    ["https://metrics.other.test/event", null],
    [
      "https://replica.test/graphql",
      JSON.stringify({ query: "query { job { id } }" }),
    ],
  ] as const) {
    const request = {
      method: () => "POST",
      resourceType: () => "fetch",
      url: () => url,
      postData: () => body,
    };
    page.emit("request", request);
    page.emit("response", answer(request));
    page.emit("requestfinished", request);
  }
  const blocked = {
    method: () => "PATCH",
    resourceType: () => "fetch",
    url: () => "https://replica.test/apply",
    failure: () => ({ errorText: "net::ERR_BLOCKED_BY_CLIENT" }),
  };
  page.emit("request", blocked);
  page.emit("requestfailed", blocked);
  const submit = {
    method: () => "POST",
    resourceType: () => "fetch",
    url: () => "https://replica.test/apply",
  };
  page.emit("request", submit);
  page.emit("response", answer(submit));
  page.emit("requestfinished", submit);

  const { requestsAfterClick } = await press.finish();
  expect(
    SubmissionActionRequestSchema.array()
      .parse(requestsAfterClick)
      .filter((entry) => entry.finalSubmit),
  ).toEqual([
    {
      method: "POST",
      host: "replica.test",
      path: "/apply",
      status: 200,
      failure: null,
      finalSubmit: true,
    },
  ]);
  expect(requestsAfterClick).toHaveLength(5);
  const browserAction = {
    reason: "action_issued",
    actionIssued: true,
    requestsAfterClick,
  };
  expect(SubmissionBrowserActionDiagnosticsSchema.parse(browserAction)).toEqual(
    browserAction,
  );
});

test("a form mutation after an ordinary button press has no send marker", async () => {
  const page = Object.assign(new EventEmitter(), {
    url: () => "https://replica.test/apply",
  });
  const press = watchPagePress(page as unknown as Page);
  const request = {
    method: () => "POST",
    resourceType: () => "fetch",
    url: () => "https://replica.test/apply",
  };
  page.emit("request", request);
  page.emit("response", answer(request));

  expect((await press.finish()).requestsAfterClick).toMatchObject([
    { method: "POST", status: 200, finalSubmit: false },
  ]);
});

test.each(["deadline", "Stop"] as const)(
  "a held submit returns partial facts on %s",
  async (end) => {
    vi.useFakeTimers();
    const page = Object.assign(new EventEmitter(), {
      url: () => "http://replica.test/form",
    });
    const press = watchPagePress(page as unknown as Page, {
      applicationSend: true,
    });
    const stop = new AbortController();
    const request = {
      url: page.url,
      method: () => "POST",
      resourceType: () => "fetch",
    };
    page.emit("request", request);
    const facts = press.finish(stop.signal);
    if (end === "Stop") stop.abort();
    else await vi.advanceTimersByTimeAsync(15_000);
    expect((await facts).requestsAfterClick).toMatchObject([
      { status: null, finalSubmit: false },
    ]);
    expect(page.eventNames()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test.each(["deadline", "Stop"] as const)(
  "flush preserves status and releases an unfinished body on %s",
  async (end) => {
    vi.useFakeTimers();
    const page = Object.assign(new EventEmitter(), { isClosed: () => false });
    const watch = watchFormMutations(
      page as unknown as Page,
      "http://replica.test",
      () => true,
    );
    const request = {
      url: () => "http://replica.test/form",
      method: () => "POST",
      resourceType: () => "xhr",
      postDataBuffer: () => null,
    };
    const response = {
      ...answer(request, 422),
      text: () => new Promise(() => {}),
    };
    page.emit("request", request);
    page.emit("response", response);
    const stop = new AbortController();
    const batch = watch.flush(stop.signal);
    if (end === "Stop") stop.abort();
    else await vi.advanceTimersByTimeAsync(15_000);
    expect(await batch).toMatchObject([{ status: 422, finalSubmit: true }]);
    expect(await watch.flush()).toEqual([]);
    watch.stop();
    expect(page.eventNames()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a ten-second submit survives periodic POST polls without waiting for the next poll", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventEmitter(), {
    url: () => "http://replica.test/form",
  });
  const press = watchPagePress(page as unknown as Page, {
    applicationSend: true,
  });
  const submit = {
    url: page.url,
    method: () => "POST",
    resourceType: () => "fetch",
    postDataBuffer: () => null,
  };
  page.emit("request", submit);
  const result = press.finish();
  for (let second = 0; second < 10; second++) {
    await vi.advanceTimersByTimeAsync(1_000);
    const poll = { ...submit, url: () => "http://replica.test/poll" };
    page.emit("request", poll);
    page.emit("response", answer(poll));
    page.emit("requestfinished", poll);
  }
  page.emit("response", {
    ...answer(submit, 422),
    text: () => Promise.resolve("Choose a location"),
  });
  page.emit("requestfinished", submit);
  await vi.advanceTimersByTimeAsync(500);
  const poll = { ...submit, url: () => "http://replica.test/poll" };
  page.emit("request", poll);
  page.emit("response", answer(poll));
  page.emit("requestfinished", poll);
  await vi.advanceTimersByTimeAsync(500);
  expect((await result).requestsAfterClick).toContainEqual(
    expect.objectContaining({
      path: "/form",
      status: 422,
      responseText: "Choose a location",
    }),
  );
});

test("the form watcher can report a response arriving after the press stopped waiting", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventEmitter(), {
    url: () => "http://replica.test/form",
    isClosed: () => false,
  });
  const watch = watchFormMutations(
    page as unknown as Page,
    "http://replica.test",
    () => true,
  );
  const press = watchPagePress(page as unknown as Page, {
    applicationSend: true,
  });
  const request = {
    url: page.url,
    method: () => "POST",
    resourceType: () => "fetch",
    postDataBuffer: () => null,
  };
  page.emit("request", request);
  const result = press.finish();
  await vi.advanceTimersByTimeAsync(15_000);
  const facts = await result;
  page.emit("response", {
    ...answer(request, 422),
    text: () => Promise.resolve("Email is required"),
  });
  expect(await watch.flush()).toMatchObject([
    { status: 422, responseText: "Email is required" },
  ]);
  expect(facts.requestsAfterClick).toMatchObject([{ status: null }]);
  watch.stop();
});

test("passive POST resources and indefinite bodies release a send at headers, including a successful 204", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventEmitter(), {
    url: () => "http://replica.test/form",
  });
  const press = watchPagePress(page as unknown as Page, {
    applicationSend: true,
  });
  const text = vi.fn(() => new Promise(() => {}));
  for (const type of [
    "ping",
    "eventsource",
    "websocket",
    "image",
    "font",
    "media",
    "stylesheet",
    "script",
  ]) {
    const request = {
      url: () => "http://replica.test/" + type,
      method: () => "POST",
      resourceType: () => type,
    };
    page.emit("request", request);
    page.emit("response", { ...answer(request, 404), text });
  }
  for (const [status, contentType] of [
    [101, "text/plain"],
    [204, "text/plain"],
    [400, "Text/Event-Stream; charset=utf-8"],
    [422, "multipart/x-mixed-replace; boundary=part"],
  ] as const) {
    const request = {
      url: page.url,
      method: () => "POST",
      resourceType: () => "fetch",
    };
    page.emit("request", request);
    page.emit("response", { ...answer(request, status, contentType), text });
  }
  const facts = press.finish();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(
    (await facts).requestsAfterClick.filter((entry) => entry.finalSubmit),
  ).toMatchObject([{ status: 204 }]);
  expect(text).not.toHaveBeenCalled();
  expect(page.eventNames()).toEqual([]);
});
