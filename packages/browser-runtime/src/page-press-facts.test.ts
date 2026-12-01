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
  const submit = {
    method: () => "POST",
    resourceType: () => "fetch",
    url: () => "https://replica.test/apply",
    response: () => Promise.resolve({ status: () => 201 }),
  };
  page.emit("request", submit);
  page.emit("requestfinished", submit);

  const { requestsAfterClick } = await press.finish();
  expect(
    SubmissionActionRequestSchema.array().parse(requestsAfterClick),
  ).toEqual([
    {
      method: "POST",
      host: "replica.test",
      path: "/apply",
      status: 201,
      failure: null,
      finalSubmit: false,
    },
  ]);
  const browserAction = {
    reason: "action_issued",
    actionIssued: true,
    requestsAfterClick,
  };
  expect(SubmissionBrowserActionDiagnosticsSchema.parse(browserAction)).toEqual(
    browserAction,
  );
});
