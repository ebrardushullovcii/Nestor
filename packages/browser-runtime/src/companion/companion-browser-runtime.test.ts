import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCompanionBrowserRuntime,
  type CompanionBrowserRuntimeOptions,
} from "./companion-browser-runtime";
import type { CompanionCdpEvent } from "./companion-transport";

const source = "target_site";
const formUrl = "https://jobs.employer.test/acme/role-1/apply";
const READ_MARKER = "sendPressedAt;return";

function createTestHarness(options: {
  watchPersonSend: NonNullable<
    CompanionBrowserRuntimeOptions["transport"]["watchPersonSend"]
  >;
}) {
  const cdpListeners = new Set<(event: CompanionCdpEvent) => void>();
  const cdpCalls: { method: string; params: Record<string, unknown> }[] = [];
  const reportExtensionMethodUnsupported = vi.fn<
    (browserId: string, method: string) => void
  >();
  let pressedAt: number | null = null;
  const noop = () => Promise.resolve();

  const transport: CompanionBrowserRuntimeOptions["transport"] = {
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
    watchPersonSend: options.watchPersonSend,
    reportExtensionMethodUnsupported,
    sendCdp: <T>(
      _browserId: string,
      _tabId: number,
      method: string,
      params: Record<string, unknown> = {},
    ) => {
      cdpCalls.push({ method, params });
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
      if (method === "DOM.getDocument")
        return Promise.reject(new Error("No document in this fake."));
      return Promise.resolve({} as T);
    },
  };

  return {
    runtime: createCompanionBrowserRuntime({ transport }),
    cdpCalls,
    reportExtensionMethodUnsupported,
    press: (at: number) => {
      pressedAt = at;
    },
    emitFormPost: () => {
      for (const listener of [...cdpListeners]) {
        listener({
          tabId: 7,
          method: "Network.requestWillBeSent",
          params: {
            requestId: "send-1",
            type: "Document",
            documentURL: formUrl,
            request: { url: formUrl, method: "POST" },
          },
        });
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("companion-browser-runtime personSend.watch error handling", () => {
  it("leaves extWatching=false, warns, reports unsupported method, and keeps CDP fallback working on Unknown method", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const watchCalls: Array<{ browserId: string; tabId: number; enabled: boolean }> = [];
    const h = createTestHarness({
      watchPersonSend: (browserId, tabId, enabled) => {
        watchCalls.push({ browserId, tabId, enabled });
        return Promise.reject(
          Object.assign(new Error("Unknown method personSend.watch"), {
            code: "unknown_method",
          }),
        );
      },
    });

    await h.runtime.openApplicationHandoff!(source, "app_old_ext", {
      url: formUrl,
      detail: "Finish and send it here.",
      companionBrowserId: "pinned",
    });

    expect(watchCalls).toEqual([
      { browserId: "pinned", tabId: 7, enabled: true },
    ]);
    expect(h.reportExtensionMethodUnsupported).toHaveBeenCalledExactlyOnceWith(
      "pinned",
      "personSend.watch",
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("personSend.watch"),
    );

    // CDP fallback observer was still installed cleanly.
    expect(
      h.cdpCalls.some(
        (call) =>
          call.method === "Page.addScriptToEvaluateOnNewDocument" &&
          call.params.worldName === "nestor_isolated",
      ),
    ).toBe(true);
    expect(
      h.cdpCalls.some(
        (call) =>
          call.method === "Runtime.callFunctionOn" &&
          String(call.params.functionDeclaration).includes(
            "__nestorPrepareOnlyMutationGuardV1={finalActionAllowed:true}",
          ),
      ),
    ).toBe(true);

    // Manual send still detected through the CDP fallback path.
    h.press(Date.parse("2026-12-17T14:00:00.000Z"));
    h.emitFormPost();
    await vi.waitFor(async () => {
      const page = await h.runtime.readApplicationPageWithPerson!(
        source,
        "app_old_ext",
        { onlyIfSendPressed: true },
      );
      expect(page?.sendPressedAt).toBe("2026-12-17T14:00:00.000Z");
    });

    // Closing the hold must NOT send watchPersonSend(..., false) because extWatching stayed false.
    await h.runtime.closeApplicationFormAction!(source, "app_old_ext");
    await h.runtime.close();
    expect(watchCalls).toEqual([
      { browserId: "pinned", tabId: 7, enabled: true },
    ]);
  });

  it("reports unsupported method on plain Unknown method errors without an explicit error code", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const h = createTestHarness({
      watchPersonSend: () =>
        Promise.reject(new Error("Unknown method personSend.watch")),
    });

    await h.runtime.openApplicationHandoff!(source, "app_old_ext_msg", {
      url: formUrl,
      detail: "Submit here.",
      companionBrowserId: "pinned",
    });

    expect(h.reportExtensionMethodUnsupported).toHaveBeenCalledExactlyOnceWith(
      "pinned",
      "personSend.watch",
    );
    await h.runtime.close();
  });

  it("logs a warning and leaves extWatching=false on transient errors without flagging unsupported method", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const watchCalls: Array<{ enabled: boolean }> = [];
    const h = createTestHarness({
      watchPersonSend: (_browserId, _tabId, enabled) => {
        watchCalls.push({ enabled });
        return Promise.reject(new Error("The tab was temporarily unreachable."));
      },
    });

    await h.runtime.openApplicationHandoff!(source, "app_transient_err", {
      url: formUrl,
      detail: "Submit here.",
      companionBrowserId: "pinned",
    });

    expect(warnSpy).toHaveBeenCalledOnce();
    expect(h.reportExtensionMethodUnsupported).not.toHaveBeenCalled();

    await h.runtime.closeApplicationFormAction!(source, "app_transient_err");
    await h.runtime.close();
    expect(watchCalls).toEqual([{ enabled: true }]);
  });

  it("sets extWatching=true only after watchPersonSend resolves and disarms cleanly on close", async () => {
    const watchCalls: Array<{ tabId: number; enabled: boolean }> = [];
    let resolveWatch!: () => void;
    const h = createTestHarness({
      watchPersonSend: (_browserId, tabId, enabled) => {
        watchCalls.push({ tabId, enabled });
        if (enabled) {
          return new Promise<void>((resolve) => {
            resolveWatch = resolve;
          });
        }
        return Promise.resolve();
      },
    });

    const handoff = h.runtime.openApplicationHandoff!(source, "app_ok", {
      url: formUrl,
      detail: "Submit here.",
      companionBrowserId: "pinned",
    });
    await vi.waitFor(() => expect(watchCalls).toEqual([{ tabId: 7, enabled: true }]));
    resolveWatch();
    await handoff;

    await h.runtime.closeApplicationFormAction!(source, "app_ok");
    expect(watchCalls).toEqual([
      { tabId: 7, enabled: true },
      { tabId: 7, enabled: false },
    ]);
    await h.runtime.close();
  });
});
