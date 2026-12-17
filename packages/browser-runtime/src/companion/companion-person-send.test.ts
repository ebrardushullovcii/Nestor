import { expect, test, vi } from "vitest";
import { createCompanionBrowserRuntime } from "./companion-browser-runtime";
import type {
  CompanionCdpEvent,
  CompanionPersonSendEvent,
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

test("extension push watch catches fast full-page POST navigations that unload before CDP reads, with zero idle traffic and zero Runtime.enable", async () => {
  const cdpListeners = new Set<(event: CompanionCdpEvent) => void>();
  const pressListeners = new Set<(event: CompanionPersonSendEvent) => void>();
  const calls: {
    method: string;
    params: Record<string, unknown>;
    sessionId?: string | undefined;
  }[] = [];
  const watchCalls: { tabId: number; enabled: boolean }[] = [];
  let unloaded = false;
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
      cdpListeners.add(listener);
      return () => cdpListeners.delete(listener);
    },
    watchPersonSend: (_browserId, tabId, enabled) => {
      watchCalls.push({ tabId, enabled });
      return Promise.resolve();
    },
    onPersonSendPressed: (_browserId, _tabId, listener) => {
      pressListeners.add(listener);
      return () => pressListeners.delete(listener);
    },
    sendCdp: <T>(
      _browserId: string,
      _tabId: number,
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ) => {
      calls.push({ method, params, sessionId });
      if (method === "Page.getFrameTree")
        return Promise.resolve({
          frameTree: { frame: { id: "main", loaderId: "l1", url: formUrl } },
        } as T);
      if (method === "Page.createIsolatedWorld")
        return Promise.resolve({ executionContextId: 11 } as T);
      if (method === "Runtime.evaluate")
        return Promise.resolve({ result: { objectId: "world-main" } } as T);
      if (method === "Runtime.callFunctionOn") {
        if (unloaded)
          return Promise.reject(new Error("Execution context was destroyed."));
        return Promise.resolve({ result: { value: null } } as T);
      }
      if (method === "Page.addScriptToEvaluateOnNewDocument")
        return Promise.resolve({ identifier: "observer" } as T);
      if (method === "DOM.getDocument")
        return Promise.reject(new Error("Document unloaded during navigation."));
      return Promise.resolve({} as T);
    },
  };

  const runtime = createCompanionBrowserRuntime({ transport });
  await runtime.openApplicationHandoff!(source, "application_2_attempt_1", {
    url: formUrl,
    detail: "Submit the application here.",
    companionBrowserId: "pinned",
  });
  expect(watchCalls).toEqual([{ tabId: 7, enabled: true }]);
  expect(calls.some((call) => call.method === "Runtime.enable")).toBe(false);

  // Idle checks cost zero relay calls.
  const idleBefore = calls.length;
  for (let i = 0; i < 10; i += 1) {
    expect(
      await runtime.readApplicationPageWithPerson!(
        source,
        "application_2_attempt_1",
        { onlyIfSendPressed: true },
      ),
    ).toBeNull();
  }
  expect(calls.length).toBe(idleBefore);
  expect(watchCalls).toHaveLength(1);

  // Fast full-page POST: capture-phase extension listener pushes pressedAt synchronously
  // right before the document unloads and destroys the CDP execution context.
  const pressed = Date.parse("2026-12-17T11:30:00.000Z");
  unloaded = true;
  for (const listener of [...pressListeners]) {
    listener({
      tabId: 7,
      pressedAt: pressed,
      origin: "https://jobs.employer.test",
    });
  }
  for (const listener of [...cdpListeners]) {
    listener({
      tabId: 7,
      method: "Network.requestWillBeSent",
      params: {
        requestId: "fast-post",
        type: "Document",
        documentURL: formUrl,
        request: { url: formUrl, method: "POST" },
      },
    });
  }

  // Because the extension push already delivered pressedAt, no CDP READ_PERSON_SEND
  // round-trip is issued to the unloaded document.
  expect(
    calls.filter(
      (call) =>
        call.method === "Runtime.callFunctionOn" &&
        String(call.params.functionDeclaration).includes(READ_MARKER),
    ),
  ).toHaveLength(0);

  const page = await runtime.readApplicationPageWithPerson!(
    source,
    "application_2_attempt_1",
    { onlyIfSendPressed: true },
  );
  expect(page?.sendPressedAt).toBe("2026-12-17T11:30:00.000Z");
  expect(page?.url).toBe(formUrl);

  // Reported once; further reads while idle cost no relay calls.
  const afterReport = calls.length;
  expect(
    await runtime.readApplicationPageWithPerson!(
      source,
      "application_2_attempt_1",
      { onlyIfSendPressed: true },
    ),
  ).toBeNull();
  expect(calls.length).toBe(afterReport);

  // Closing the hold disarms extension watching.
  await runtime.closeApplicationFormAction!(source, "application_2_attempt_1");
  expect(watchCalls).toEqual([
    { tabId: 7, enabled: true },
    { tabId: 7, enabled: false },
  ]);
  expect(calls.some((call) => call.method === "Runtime.enable")).toBe(false);
  await runtime.close();
});

test("CDP fallback installs the observer on post-takeover OOPIF sessions and detects sends inside them without Runtime.enable", async () => {
  const cdpListeners = new Set<(event: CompanionCdpEvent) => void>();
  const calls: {
    method: string;
    params: Record<string, unknown>;
    sessionId?: string | undefined;
  }[] = [];
  let iframePressedAt: number | null = null;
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
      cdpListeners.add(listener);
      return () => cdpListeners.delete(listener);
    },
    sendCdp: <T>(
      _browserId: string,
      _tabId: number,
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ) => {
      calls.push({ method, params, sessionId });
      if (method === "Page.getFrameTree") {
        return Promise.resolve({
          frameTree: {
            frame:
              sessionId === "oopif-1"
                ? {
                    id: "child-frame",
                    parentId: "main",
                    loaderId: "l-child",
                    url: "https://apply.ats.test/embed",
                  }
                : { id: "main", loaderId: "l1", url: formUrl },
          },
        } as T);
      }
      if (method === "Page.createIsolatedWorld")
        return Promise.resolve({
          executionContextId: sessionId === "oopif-1" ? 22 : 11,
        } as T);
      if (method === "Runtime.evaluate")
        return Promise.resolve({
          result: {
            objectId: sessionId === "oopif-1" ? "world-oopif" : "world-main",
          },
        } as T);
      if (method === "Runtime.callFunctionOn") {
        const declaration = String(params.functionDeclaration);
        const value = declaration.includes(READ_MARKER)
          ? sessionId === "oopif-1"
            ? iframePressedAt
            : null
          : undefined;
        return Promise.resolve({ result: { value } } as T);
      }
      if (method === "Page.addScriptToEvaluateOnNewDocument")
        return Promise.resolve({ identifier: "observer" } as T);
      if (method === "DOM.getDocument")
        return Promise.reject(new Error("No document in this fake."));
      return Promise.resolve({} as T);
    },
  };

  const runtime = createCompanionBrowserRuntime({ transport });
  await runtime.openApplicationHandoff!(source, "application_3_attempt_1", {
    url: formUrl,
    detail: "Finish inside the embedded form.",
    companionBrowserId: "pinned",
  });
  const initialMainInstalls = calls.filter(
    (call) =>
      call.method === "Runtime.callFunctionOn" &&
      !call.sessionId &&
      String(call.params.functionDeclaration).includes(
        "__nestorPrepareOnlyMutationGuardV1={finalActionAllowed:true}",
      ),
  ).length;
  expect(initialMainInstalls).toBe(1);

  // A cross-origin iframe attaches AFTER takeover.
  for (const listener of [...cdpListeners]) {
    listener({
      tabId: 7,
      method: "Target.attachedToTarget",
      params: {
        sessionId: "oopif-1",
        targetInfo: { type: "iframe", parentFrameId: "main" },
      },
    });
  }

  await vi.waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.method === "Page.addScriptToEvaluateOnNewDocument" &&
          call.sessionId === "oopif-1" &&
          call.params.worldName === "nestor_isolated",
      ),
    ).toBe(true),
  );
  await vi.waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.method === "Runtime.callFunctionOn" &&
          call.sessionId === "oopif-1" &&
          String(call.params.functionDeclaration).includes(
            "__nestorPrepareOnlyMutationGuardV1={finalActionAllowed:true}",
          ),
      ),
    ).toBe(true),
  );

  // Installing on the new OOPIF never re-runs the observer on the main frame (preserving main-frame state).
  expect(
    calls.filter(
      (call) =>
        call.method === "Runtime.callFunctionOn" &&
        !call.sessionId &&
        String(call.params.functionDeclaration).includes(
          "__nestorPrepareOnlyMutationGuardV1={finalActionAllowed:true}",
        ),
    ),
  ).toHaveLength(initialMainInstalls);

  // Press Submit inside the post-takeover OOPIF.
  const pressed = Date.parse("2026-12-17T12:00:00.000Z");
  iframePressedAt = pressed;
  for (const listener of [...cdpListeners]) {
    listener({
      tabId: 7,
      sessionId: "oopif-1",
      method: "Network.requestWillBeSent",
      params: {
        requestId: "iframe-send",
        type: "Fetch",
        documentURL: "https://apply.ats.test/embed",
        request: { url: "https://apply.ats.test/submit", method: "POST" },
      },
    });
  }

  await vi.waitFor(async () => {
    const page = await runtime.readApplicationPageWithPerson!(
      source,
      "application_3_attempt_1",
      { onlyIfSendPressed: true },
    );
    expect(page?.sendPressedAt).toBe("2026-12-17T12:00:00.000Z");
  });

  expect(calls.some((call) => call.method === "Runtime.enable")).toBe(false);
  await runtime.close();
});
