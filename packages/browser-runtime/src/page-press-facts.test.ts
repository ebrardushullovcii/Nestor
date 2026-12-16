import {
  SubmissionActionRequestSchema,
  SubmissionBrowserActionDiagnosticsSchema,
} from "@nestor/contracts";
import { EventEmitter } from "node:events";
import { chromium, type Page } from "playwright";
import { afterEach, expect, test, vi } from "vitest";
import {
  compactResponseText,
  watchFormMutations,
  watchPagePress,
} from "./page-press-facts";

afterEach(() => vi.useRealTimers());

function answer(request: object, status = 200, type = "application/json") {
  return {
    request: () => request,
    status: () => status,
    headers: () => ({ "content-type": type }),
  };
}

test.each([
  {
    duringPress: true,
    contentType: "Text/HTML; charset=UTF-8",
    status: 400,
    pageError:
      "Execution context was destroyed, most likely because of a navigation",
  },
  {
    duringPress: false,
    contentType: "text/plain",
    status: 200,
    pageError: "This document requires 'TrustedHTML' assignment",
  },
])(
  "keeps bounded visible HTML response facts without evaluating the page ($contentType, $status)",
  async ({ duringPress, contentType, status, pageError }) => {
    vi.useFakeTimers();
    const url = new URL("https://replica.test/apply/engineer");
    const evaluate = vi.fn(() => {
      throw new Error(pageError);
    });
    const page = Object.assign(new EventEmitter(), {
      url: () => url.href,
      isClosed: () => false,
      evaluate,
    });
    const browserPage = page as unknown as Page;
    const press =
      duringPress && watchPagePress(browserPage, { applicationSend: true });
    const watch =
      !duringPress && watchFormMutations(browserPage, url.origin, () => true);
    const request = {
      url: () => url.href,
      method: () => "POST",
      resourceType: () => (duringPress ? "document" : "fetch"),
      postDataBuffer: () => null,
    };
    const markup = `<!DOCTYPE html><html><head><title>Application &amp; verification</title>
    <script src="IN/AwliWidget" data-api-key="widget-key">widget-payload</script>
    <script data-apikey="bugsnag-key">${"x".repeat(740_000)}</script>
    <style>.private-style { color: red }</style></head><body>
    <noscript>hidden-noscript</noscript><svg><text>hidden-svg</text></svg>
    <iframe data-api-key="iframe-key">hidden-iframe</iframe><noframes>hidden-noframes</noframes>
    <noembed>hidden-noembed</noembed><template>hidden-template</template>
    <div hidden>hidden-content</div><div style="display: none">inline-hidden</div>
    <div aria-hidden="true" role="alert">hidden-alert</div>
    <div style="visibility: hidden !important">inline-hidden</div>
    <p data-api-key="visible-element-key">Application to Engineer</p><p>${" Unrelated page copy ".repeat(600)}</p>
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
        /<|data-api-key|widget-key|widget-payload|bugsnag-key|iframe-key|visible-element-key|private-style|hidden-|inline-hidden/u,
      );
      expect(evaluate).not.toHaveBeenCalled();
    } finally {
      if (watch) watch.stop();
    }
  },
);

test("preserves an HTML refusal from a native POST navigation under Trusted Types", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const origin = "http://127.0.0.1:47139";
    await page.route(`${origin}/**`, (route) => {
      const post = route.request().method() === "POST";
      return route.fulfill({
        status: post ? 400 : 200,
        headers: {
          "content-type": "text/html",
          "content-security-policy": "require-trusted-types-for 'script'",
        },
        body: post
          ? '<title>Verification refused</title><h1>Review required</h1><div role="alertdialog"><p>Security verification failed.</p></div><div aria-live="assertive">Use another browser.</div><iframe>hidden-iframe</iframe>'
          : '<form method="POST" action="/submit"><button>Submit</button></form>',
      });
    });
    await page.goto(`${origin}/form`);
    await expect(
      page.evaluate(() => {
        document.createElement("template").innerHTML = "<p>Detached</p>";
      }),
    ).rejects.toThrow(/TrustedHTML/u);
    const press = watchPagePress(page, { applicationSend: true });
    await page.getByRole("button", { name: "Submit" }).click();
    const { requestsAfterClick } = await press.finish();
    expect(page.url()).toBe(`${origin}/submit`);
    expect(requestsAfterClick).toContainEqual({
      method: "POST",
      host: "127.0.0.1:47139",
      path: "/submit",
      status: 400,
      failure: null,
      finalSubmit: true,
      responseText:
        "Verification refused\nSecurity verification failed. Use another browser.\nReview required",
    });
  } finally {
    await browser.close();
  }
}, 15_000);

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

test("compactResponseText strips scripts from inline HTML fragments and prefixed HTML bodies", () => {
  const inline = compactResponseText(
    "<strong>Blocked</strong><script>alert('bad')</script><p>Try again</p>",
  );
  expect(inline).toContain("Blocked");
  expect(inline).toContain("Try again");
  expect(inline).not.toContain("<script");
  expect(inline).not.toContain("alert");

  const prefixed = compactResponseText(
    "HTTP 400: <html><head><script>var secret='x';</script></head><body><div role='alert'>Verification failed</div></body></html>",
  );
  expect(prefixed).toBe("HTTP 400: Verification failed");
  expect(prefixed).not.toContain("<script");

  const bracketed = compactResponseText(
    "[HTTP 400] <div>Blocked<script>window.__LEAK__='x'</script><p>Retry later</p></div>",
  );
  expect(bracketed).toBe("[HTTP 400] Blocked Retry later");
  expect(bracketed).not.toContain("<script");
  expect(bracketed).not.toContain("__LEAK__");

  const longPrefixHtml = `${"prefix-".repeat(100)}<div><script>alert('bad')</script><p>Failure</p></div>`;
  const capped = compactResponseText(longPrefixHtml, undefined, {
    maxChars: 120,
  });
  expect(capped).toBeDefined();
  expect(capped!.length).toBeLessThanOrEqual(120);
  expect(capped).toContain("[Response body truncated]");
  expect(capped).not.toContain("<script");
  expect(capped).not.toContain("alert");

  const jsonWithComment = JSON.stringify({
    error: "Unexpected <!-- token in input",
    field: "email",
  });
  expect(compactResponseText(jsonWithComment, "application/json")).toBe(
    jsonWithComment,
  );
  expect(compactResponseText(jsonWithComment)).toBe(jsonWithComment);
});

// Live Batches 2 and 3: Wellfound's RudderStack beacon and Greenhouse's
// Snowplow beacon go to the board's own subdomains and were stamped
// finalSubmit beside the real application request.
const RUDDERSTACK_TRACK = JSON.stringify({
  channel: "web",
  context: { library: { name: "RudderLabs JavaScript SDK", version: "3.0.0" } },
  type: "track",
  messageId: "f1c7c1b2-1a1b-4c4c-9d9d-000000000001",
  originalTimestamp: "2026-12-15T03:17:20.000Z",
  anonymousId: "anon-1",
  userId: "",
  event: "Application Submitted",
  properties: { name: "Easy Apply", page: "/jobs/123" },
  integrations: { All: true },
  sentAt: "2026-12-15T03:17:20.100Z",
});
const RUDDERSTACK_BATCH = JSON.stringify({
  batch: [JSON.parse(RUDDERSTACK_TRACK) as unknown],
  sentAt: "2026-12-15T03:17:20.100Z",
});
const SNOWPLOW_TP2 = JSON.stringify({
  schema:
    "iglu:com.snowplowanalytics.snowplow/payload_data/jsonschema/1-0-4",
  data: [{ e: "ue", url: "https://job-boards.greenhouse.io/acme/jobs/1", aid: "jben" }],
});

test.each([
  {
    name: "first-party page views",
    page: "https://jobs.example.test/openings/41",
    beacons: [
      ["https://jobs.example.test/pageview", ""],
      ["https://jobs.example.test/v1/page-views/", "{}"],
      ["https://jobs.example.test/events", '{"event":"page_view","path":"/jobs/41"}'],
    ],
    submit: [
      "https://jobs.example.test/pageview/applications",
      '{"event":"page_view","path":"/jobs/41","answers":["Yes"]}',
    ],
  },
  {
    name: "Wellfound Easy Apply",
    page: "https://wellfound.com/jobs/123-engineer",
    beacons: [
      ["https://rddrstck.wellfound.com/v1/track", RUDDERSTACK_TRACK],
      ["https://rddrstck.wellfound.com/v1/batch", RUDDERSTACK_BATCH],
    ],
    submit: [
      "https://wellfound.com/graphql",
      JSON.stringify({
        operationName: "SubmitApplication",
        query:
          "mutation SubmitApplication($input: ApplyInput!) { apply(input: $input) { id } }",
        variables: { input: { jobId: "123", note: "Hello" } },
      }),
    ],
  },
  {
    name: "Greenhouse",
    page: "https://job-boards.greenhouse.io/acme/jobs/1",
    beacons: [
      [
        "https://c.spl.greenhouse.io/com.snowplowanalytics.snowplow/tp2",
        SNOWPLOW_TP2,
      ],
    ],
    submit: [
      "https://job-boards.greenhouse.io/acme/jobs/1/applications",
      "first_name=Robin&last_name=Ashford&email=robin%40example.test",
    ],
  },
] as const)(
  "$name analytics beacons stay finalSubmit false while the real application send is final",
  async ({ page: pageUrl, beacons, submit }) => {
    const post = (url: string, body: string) => ({
      method: () => "POST",
      resourceType: () => "xhr",
      url: () => url,
      postData: () => body,
    });
    // During the Send press.
    const page = Object.assign(new EventEmitter(), { url: () => pageUrl });
    const press = watchPagePress(page as unknown as Page, {
      applicationSend: true,
    });
    for (const [url, body] of [...beacons, submit]) {
      const request = post(url, body);
      page.emit("request", request);
      page.emit("response", answer(request));
      page.emit("requestfinished", request);
    }
    const { requestsAfterClick } = await press.finish();
    const finals = SubmissionActionRequestSchema.array()
      .parse(requestsAfterClick)
      .filter((entry) => entry.finalSubmit)
      .map(({ host, path }) => `${host}${path}`);
    const submitUrl = new URL(submit[0]);
    expect(finals).toEqual([`${submitUrl.host}${submitUrl.pathname}`]);
    expect(requestsAfterClick).toHaveLength(beacons.length + 1);

    // Between presses, the form watcher reads the same requests the same way.
    const watched = Object.assign(new EventEmitter(), { isClosed: () => false });
    const watch = watchFormMutations(
      watched as unknown as Page,
      new URL(pageUrl).origin,
      () => true,
    );
    for (const [url, body] of [...beacons, submit]) {
      const request = post(url, body);
      watched.emit("request", request);
      watched.emit("response", {
        ...answer(request, 200),
        text: () => Promise.resolve("{}"),
      });
    }
    const batch = await watch.flush();
    watch.stop();
    expect(
      batch
        .filter((entry) => entry.finalSubmit)
        .map(({ host, path }) => `${host}${path}`),
    ).toEqual([`${submitUrl.host}${submitUrl.pathname}`]);
  },
);

test("preserves the full opening observation window after an early 204 save so a delayed cross-site submit is captured", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventEmitter(), {
    url: () => "https://replica.test/apply",
    isClosed: () => false,
  });
  const press = watchPagePress(page as unknown as Page, {
    applicationSend: true,
  });
  const preliminarySave = {
    url: () => "https://replica.test/apply/save",
    method: () => "POST",
    resourceType: () => "fetch",
  };
  const crossSiteSubmit = {
    url: () => "https://ats.other.test/applications/submit",
    method: () => "POST",
    resourceType: () => "fetch",
  };

  page.emit("request", preliminarySave);
  const factsPromise = press.finish();

  await vi.advanceTimersByTimeAsync(5);
  page.emit("response", answer(preliminarySave, 204, "text/plain"));
  page.emit("requestfinished", preliminarySave);

  await vi.advanceTimersByTimeAsync(315);
  page.emit("request", crossSiteSubmit);
  await vi.advanceTimersByTimeAsync(40);
  page.emit("response", answer(crossSiteSubmit, 200));
  page.emit("requestfinished", crossSiteSubmit);

  await vi.advanceTimersByTimeAsync(1_000);
  const { requestsAfterClick } = await factsPromise;
  expect(requestsAfterClick).toEqual([
    {
      method: "POST",
      host: "replica.test",
      path: "/apply/save",
      status: 204,
      failure: null,
      finalSubmit: true,
    },
    {
      method: "POST",
      host: "ats.other.test",
      path: "/applications/submit",
      status: 200,
      failure: null,
      finalSubmit: false,
    },
  ]);
  expect(page.eventNames()).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});
