import {
  SubmissionActionRequestSchema,
  SubmissionBrowserActionDiagnosticsSchema,
} from "@nestor/contracts";
import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { expect, test } from "vitest";
import { watchPagePress } from "./page-press-facts";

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
      response: () => Promise.resolve({ status: () => 200 }),
    };
    page.emit("request", request);
    page.emit("requestfinished", request);
  }
  const blocked = {
    method: () => "PATCH",
    resourceType: () => "fetch",
    url: () => "https://replica.test/apply",
    response: () => Promise.resolve(null),
    failure: () => ({ errorText: "net::ERR_BLOCKED_BY_CLIENT" }),
  };
  page.emit("request", blocked);
  page.emit("requestfailed", blocked);
  const submit = {
    method: () => "POST",
    resourceType: () => "fetch",
    url: () => "https://replica.test/apply",
    response: () => Promise.resolve({ status: () => 200 }),
  };
  page.emit("request", submit);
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
  page.emit("request", {
    method: () => "POST",
    resourceType: () => "fetch",
    url: () => "https://replica.test/apply",
    response: () => Promise.resolve({ status: () => 200 }),
  });

  expect((await press.finish()).requestsAfterClick).toMatchObject([
    { method: "POST", status: 200, finalSubmit: false },
  ]);
});
