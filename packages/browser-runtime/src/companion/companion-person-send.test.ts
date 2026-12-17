import { expect, test, vi } from "vitest";
import { createCompanionBrowserRuntime } from "./companion-browser-runtime";
import type {
  CompanionCdpEvent,
  CompanionTransport,
} from "./companion-transport";

/**
 * The person's own press of Send on a form held in their paired Chrome is
 * observed in Nestor's isolated world and reported once, with no relay call
 * while the page is idle (no polling), so Job Finder can record a personal
 * send there just as it does in the built-in browser.
 */

const source = "target_site";
const formUrl = "https://jobs.employer.test/acme/role-1/apply";
const READ_MARKER = "sendPressedAt;return";

function harness() {
  const listeners = new Set<(event: CompanionCdpEvent) => void>();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let pressedAt: number | null = null;
  const noop = () => Promise.resolve();
  const transport: CompanionTransport = {
    getPinnedState: () => ({
      pinnedBrowserId: "pinned",
      browserName: "Chrome",
      profileLabel: "Person",
      connected: true,
    }),
    createTab: () => Promise.resolve({ tabId: 7, windowId: 1 }),
    closeTab: noop,
    focusTab: noop,
    attachDebugger: noop,
    detachDebugger: noop,
    setPageStatus: noop,
    waitForNetworkQuiet: noop,
    writeVerifiedTempUploadFile: vi.fn(),
    onTabDetached: () => () => undefined,
    onPageContinue: () => () => undefined,
    onCdpEvent: (_browserId, _tabId, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sendCdp: <T>(
      _browserId: string,
      _tabId: number,
      method: string,
      params: Record<string, unknown> = {},
    ) => {
      calls.push({ method, params });
      if (method === "Page.getFrameTree")
        return Promise.resolve({
          frameTree: { frame: { id: "main", loaderId: "l1", url: formUrl } },
        } as T);
      if (method === "Page.createIsolatedWorld")
        return Promise.resolve({ executionContextId: 11 } as T);
      if (method === "Runtime.evaluate")
        return Promise.resolve({ result: { objectId: "world-main" } } as T);
      if (method === "Runtime.callFunctionOn") {
        const declaration = String(params.functionDeclaration);
        return Promise.resolve({
          result: {
            value: declaration.includes(READ_MARKER) ? pressedAt : undefined,
          },
        } as T);
      }
      if (method === "Page.addScriptToEvaluateOnNewDocument")
        return Promise.resolve({ identifier: "observer" } as T);
      // A full page capture is not part of this check; its failure must
      // still let the press through with the tab's address.
      if (method === "DOM.getDocument")
        return Promise.reject(new Error("No document in this fake."));
      return Promise.resolve({} as T);
    },
  };
  const emit = (params: Record<string, unknown>) => {
    for (const listener of [...listeners])
      listener({ tabId: 7, method: "Network.requestWillBeSent", params });
  };
  return {
    runtime: createCompanionBrowserRuntime({ transport }),
    calls,
    emit,
    press: (at: number) => {
      pressedAt = at;
    },
    reads: () =>
      calls.filter(
        (call) =>
          call.method === "Runtime.callFunctionOn" &&
          String(call.params.functionDeclaration).includes(READ_MARKER),
      ).length,
  };
}

async function heldForm(h: ReturnType<typeof harness>) {
  await h.runtime.openApplicationHandoff!(source, "application_1_attempt_2", {
    url: formUrl,
    detail: "Finish and send it here.",
    companionBrowserId: "pinned",
  });
  // The observer goes into Nestor's isolated world of this document and of
  // every later one; the page's own scripts never share that world.
  await vi.waitFor(() =>
    expect(
      h.calls.find(
        (call) => call.method === "Page.addScriptToEvaluateOnNewDocument",
      )?.params,
    ).toMatchObject({ worldName: "nestor_isolated" }),
  );
  await vi.waitFor(() =>
    expect(
      h.calls.some(
        (call) =>
          call.method === "Runtime.callFunctionOn" &&
          String(call.params.functionDeclaration).includes(
            "__nestorPrepareOnlyMutationGuardV1={finalActionAllowed:true}",
          ),
      ),
    ).toBe(true),
  );
}

test("an idle held Chrome form costs no relay call, however often Job Finder asks", async () => {
  const h = harness();
  await heldForm(h);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const before = h.calls.length;
  for (let i = 0; i < 20; i += 1)
    expect(
      await h.runtime.readApplicationPageWithPerson!(
        source,
        "application_1_attempt_2",
        { onlyIfSendPressed: true },
      ),
    ).toBeNull();
  expect(h.calls.length).toBe(before);
  await h.runtime.close();
});

test("a press of Send in Chrome is read when the form writes to its own site and is reported once", async () => {
  const h = harness();
  await heldForm(h);
  // Background traffic to another site (analytics) never reads the page.
  h.emit({
    requestId: "beacon",
    type: "XHR",
    documentURL: formUrl,
    request: { url: "https://analytics.example.test/collect", method: "POST" },
  });
  // Reads of the page itself never count as a send either.
  h.emit({
    requestId: "asset",
    type: "XHR",
    documentURL: formUrl,
    request: { url: `${formUrl}/config`, method: "GET" },
  });
  expect(h.reads()).toBe(0);

  const pressed = Date.parse("2026-12-17T10:15:00.000Z");
  h.press(pressed);
  h.emit({
    requestId: "send",
    type: "Document",
    documentURL: formUrl,
    request: { url: formUrl, method: "POST" },
  });
  await vi.waitFor(() => expect(h.reads()).toBe(1));

  const page = await h.runtime.readApplicationPageWithPerson!(
    source,
    "application_1_attempt_2",
    { onlyIfSendPressed: true },
  );
  expect(page?.sendPressedAt).toBe("2026-12-17T10:15:00.000Z");
  expect(page?.url).toBe(formUrl);

  // Handed over once: asking again issues no further relay call.
  const after = h.calls.length;
  expect(
    await h.runtime.readApplicationPageWithPerson!(
      source,
      "application_1_attempt_2",
      { onlyIfSendPressed: true },
    ),
  ).toBeNull();
  expect(h.calls.length).toBe(after);
  // Once a press is seen, later writes stop reading the page.
  h.emit({
    requestId: "after",
    type: "XHR",
    documentURL: formUrl,
    request: { url: `${formUrl}/thanks`, method: "POST" },
  });
  expect(h.reads()).toBe(1);
  await h.runtime.close();
});

test("a same-site write without a recorded press reports nothing", async () => {
  const h = harness();
  await heldForm(h);
  h.emit({
    requestId: "autosave",
    type: "Fetch",
    documentURL: formUrl,
    request: { url: "https://api.employer.test/drafts", method: "PUT" },
  });
  await vi.waitFor(() => expect(h.reads()).toBe(1));
  expect(
    await h.runtime.readApplicationPageWithPerson!(
      source,
      "application_1_attempt_2",
      { onlyIfSendPressed: true },
    ),
  ).toBeNull();
  await h.runtime.close();
});
