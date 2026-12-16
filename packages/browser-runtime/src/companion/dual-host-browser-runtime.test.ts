import { expect, test, vi } from "vitest";
import {
  ApplyExecutionResultSchema,
  DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
  DiscoveryPageReadError,
  type ApplyExecutionResult,
  type ApplyPageSession,
  type DiscoveryRunResult,
  type ExternalBrowserMode,
  type ExternalBrowserPreference,
} from "@nestor/contracts";
import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
  ExecuteApplicationFlowInput,
} from "../runtime-types";
import type { ExecuteExactlyOneFinalActionInput } from "../application-submission-browser-hands";
import { createCompanionBrowserRuntime } from "./companion-browser-runtime";
import { createDualHostBrowserRuntime } from "./dual-host-browser-runtime";
import type {
  CompanionPinnedState,
  CompanionTabDetachedEvent,
  CompanionTransport,
} from "./companion-transport";

const discovery = vi.hoisted(() => vi.fn());
vi.mock("./companion-discovery", () => ({ runCompanionDiscovery: discovery }));

const source = "target_site";
const url = "https://application.invalid/form";
function result(
  code?: string,
  userActionKind?: "captcha" | "other" | null,
): ApplyExecutionResult {
  return ApplyExecutionResultSchema.parse({
    summary: "Current step",
    detail: "Complete this step",
    submittedAt: null,
    state: code ? "paused" : "ready",
    outcome: null,
    nextActionLabel: "Continue",
    blocker: code ? { code, userActionKind, summary: "Blocked" } : null,
  });
}
function flow(
  key: string,
  prepareApplicationForm: ExecuteApplicationFlowInput["prepareApplicationForm"] = () =>
    Promise.resolve(result()),
) {
  return {
    job: { applicationUrl: url },
    applicationPageBindingKey: key,
    mode: "prepare_only",
    prepareApplicationForm,
  } as ExecuteApplicationFlowInput;
}
function pin(): CompanionPinnedState {
  return {
    pinnedBrowserId: "pinned",
    browserName: "My browser",
    profileLabel: "Profile 1",
    connected: true,
  };
}
function finalAction(key: string) {
  return { pageBindingKey: key } as ExecuteExactlyOneFinalActionInput;
}
function fakeHost() {
  const methods = {
    getSessionState: vi.fn(),
    openSession: vi.fn(),
    closeSession: vi.fn(),
    readRenderedPage: vi
      .fn<NonNullable<BrowserSessionRuntime["readRenderedPage"]>>()
      .mockResolvedValue({
        html: "<html><head><title>Jobs</title></head><body><h1>Open Roles</h1></body></html>",
        finalUrl: url,
        visibleText: "Open Roles",
      }),
    withTaskPage: vi.fn(),
    inspectSourceAccess: vi.fn(),
    captureVisualSnapshot: vi.fn(),
    runDiscovery: vi.fn(),
    runAgentDiscovery:
      vi.fn<NonNullable<BrowserSessionRuntime["runAgentDiscovery"]>>(),
    closeParkedTab: vi.fn().mockResolvedValue(undefined),
    executeEasyApply: vi.fn(),
    executeApplicationFlow: vi
      .fn<BrowserSessionRuntime["executeApplicationFlow"]>()
      .mockResolvedValue(result()),
    observeApplicationForm: vi.fn(),
    executeExactlyOneFinalAction: vi
      .fn()
      .mockResolvedValue({ outcome: "outcome_uncertain" }),
    releaseApplicationPageBinding: vi.fn(),
    readApplicationPageBinding: vi.fn(),
    focusApplicationPageBinding: vi.fn(),
    transferApplicationPageBinding: vi.fn().mockResolvedValue(true),
    renameApplicationPageBinding: vi.fn(),
    onApplicationSendPressed: vi.fn(),
  } satisfies BrowserSessionRuntime;
  return methods;
}
function dual(mode: ExternalBrowserMode = "auto_switch_on_issue") {
  const preference: ExternalBrowserPreference = {
    ...DEFAULT_EXTERNAL_BROWSER_PREFERENCE,
    mode,
    pinnedBrowserId: "pinned",
  };
  const state = pin();
  const builtIn = fakeHost();
  const companion = { ...fakeHost(), getPinnedState: () => state };
  const onAutoSwitch = vi.fn();
  const runtime = createDualHostBrowserRuntime({
    builtIn,
    companion,
    getPreference: () => preference,
    onAutoSwitch,
  });
  return { runtime, builtIn, companion, onAutoSwitch, preference, state };
}
test.each(["built_in_only", "always_external"] as const)(
  "%s pins the application host even when preferences change",
  async (mode) => {
    const { runtime, builtIn, companion, preference } = dual(mode);
    const [owner, other] =
      mode === "built_in_only" ? [builtIn, companion] : [companion, builtIn];
    owner.executeApplicationFlow.mockResolvedValue(result("browser_blocked"));
    await runtime.executeApplicationFlow(source, flow("form"));
    preference.mode =
      mode === "built_in_only" ? "always_external" : "built_in_only";
    await runtime.observeApplicationForm!(source, { pageBindingKey: "form" });
    await runtime.executeExactlyOneFinalAction!(source, finalAction("form"));
    await runtime.transferApplicationPageBinding!(
      source,
      "form",
      "replacement",
    );
    await runtime.focusApplicationPageBinding!(source, "replacement");
    await runtime.renameApplicationPageBinding!(
      source,
      "replacement",
      "renamed",
    );
    await runtime.readApplicationPageBinding!(source, "renamed");
    await runtime.releaseApplicationPageBinding!(source, "renamed");
    for (const name of [
      "executeApplicationFlow",
      "observeApplicationForm",
      "executeExactlyOneFinalAction",
      "focusApplicationPageBinding",
      "readApplicationPageBinding",
      "releaseApplicationPageBinding",
    ] as const) {
      expect(owner[name]).toHaveBeenCalledOnce();
      expect(other[name]).not.toHaveBeenCalled();
    }
    await runtime.openSession(source);
    expect(builtIn.openSession).toHaveBeenCalledOnce();
    expect(companion.openSession).not.toHaveBeenCalled();
    await runtime.withTaskPage!(
      { url, label: "Task", signal: new AbortController().signal },
      vi.fn(),
    );
    await runtime.captureVisualSnapshot!(
      source,
      {} as Parameters<
        NonNullable<BrowserSessionRuntime["captureVisualSnapshot"]>
      >[1],
    );
    await runtime.inspectSourceAccess!(
      source,
      {} as Parameters<
        NonNullable<BrowserSessionRuntime["inspectSourceAccess"]>
      >[1],
    );
    expect(builtIn.withTaskPage).toHaveBeenCalledOnce();
    expect(builtIn.captureVisualSnapshot).toHaveBeenCalledOnce();
    expect(builtIn.inspectSourceAccess).toHaveBeenCalledOnce();
  },
);
test.each([
  "browser_blocked",
  "site_login_required",
  "application_page_unreachable",
])(
  "switches once for %s, routes nested observation and all continuations",
  async (code) => {
    const { runtime, builtIn, companion, onAutoSwitch } = dual();
    builtIn.executeApplicationFlow.mockResolvedValue(result(code));
    companion.executeApplicationFlow.mockImplementation(async () => {
      await runtime.observeApplicationForm!(source, {
        pageBindingKey: "current",
      });
      return result(code);
    });
    await runtime.executeApplicationFlow(source, flow("current"));
    await runtime.executeApplicationFlow(source, flow("current"));
    expect(builtIn.executeApplicationFlow).toHaveBeenCalledOnce();
    expect(builtIn.releaseApplicationPageBinding).toHaveBeenCalledWith(
      source,
      "current",
    );
    expect(companion.executeApplicationFlow).toHaveBeenCalledTimes(2);
    expect(companion.observeApplicationForm).toHaveBeenCalledTimes(2);
    expect(onAutoSwitch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        applicationPageBindingKey: "current",
        reason: code,
        browserId: "pinned",
      }),
    );
  },
);
test("offline or mismatched pin keeps the built-in result with an actionable note, forced external never falls back", async () => {
  for (const mode of ["auto_switch_on_issue", "always_external"] as const) {
    for (const change of [
      { connected: false },
      { pinnedBrowserId: null },
      { pinnedBrowserId: "different" },
    ]) {
      const { runtime, builtIn, companion, onAutoSwitch, state } = dual(mode);
      Object.assign(state, change);
      builtIn.executeApplicationFlow.mockResolvedValue(
        result("browser_blocked"),
      );
      const outcome = await runtime.executeApplicationFlow(source, flow("a"));
      expect(outcome.state).toBe("paused");
      if (change.connected === false)
        expect(outcome.detail).toContain("My browser");
      if (mode === "auto_switch_on_issue")
        expect(outcome.blocker?.code).toBe("browser_blocked");
      else expect(builtIn.executeApplicationFlow).not.toHaveBeenCalled();
      expect(companion.executeApplicationFlow).not.toHaveBeenCalled();
      expect(builtIn.releaseApplicationPageBinding).not.toHaveBeenCalled();
      expect(onAutoSwitch).not.toHaveBeenCalled();
    }
  }
});
test("only a compatibility blocker can switch, and cancellation also stops a switch during cleanup", async () => {
  const { runtime, builtIn, companion } = dual();
  const controller = new AbortController();
  builtIn.executeApplicationFlow
    .mockResolvedValueOnce(result())
    .mockResolvedValueOnce(result("unknown"))
    .mockResolvedValue(result("site_login_required"));
  await runtime.executeApplicationFlow(source, flow("a"));
  await runtime.executeApplicationFlow(source, flow("b"));
  builtIn.releaseApplicationPageBinding.mockImplementation(() =>
    controller.abort(),
  );
  await runtime.executeApplicationFlow(source, flow("c"), {
    signal: controller.signal,
  });
  await runtime.executeApplicationFlow(source, flow("d"), {
    signal: controller.signal,
  });
  expect(companion.executeApplicationFlow).not.toHaveBeenCalled();
});
test.each(["not_submitted", "outcome_uncertain", "submitted", "throw"])(
  "even a %s final hand permanently prevents replay for that binding and its successor",
  async (outcome) => {
    const { runtime, builtIn, companion, onAutoSwitch } = dual();
    builtIn.executeExactlyOneFinalAction.mockImplementation(() =>
      outcome === "throw"
        ? Promise.reject(new Error("disconnected"))
        : Promise.resolve({ outcome }),
    );
    builtIn.executeApplicationFlow
      .mockImplementationOnce(async () => {
        await runtime.executeExactlyOneFinalAction!(
          source,
          finalAction("a"),
        ).catch(() => undefined);
        return result("browser_blocked");
      })
      .mockResolvedValue(result("browser_blocked"));
    await runtime.executeApplicationFlow(source, flow("a"));
    await runtime.transferApplicationPageBinding!(source, "a", "a2");
    await runtime.executeApplicationFlow(source, flow("a2"));
    expect(companion.executeApplicationFlow).not.toHaveBeenCalled();
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await runtime.executeApplicationFlow(source, flow("other"));
    expect(companion.executeApplicationFlow).toHaveBeenCalledOnce();
  },
);
test("send result, native press, and continuation via clickElement each suppress automatic replay", async () => {
  const { runtime, builtIn, companion } = dual();
  const blocker = result("browser_blocked");
  const session = { clickElement: vi.fn() } as unknown as ApplyPageSession;
  builtIn.executeApplicationFlow
    .mockResolvedValueOnce({ ...blocker, state: "submitted" })
    .mockResolvedValueOnce({
      ...blocker,
      outcome: "outcome_uncertain",
    } as unknown as ApplyExecutionResult)
    .mockResolvedValueOnce(blocker)
    .mockImplementationOnce((_, input) =>
      input.prepareApplicationForm({
        session,
        currentUrl: url,
        startedAt: new Date().toISOString(),
      }),
    );
  await runtime.executeApplicationFlow(source, flow("a"));
  await runtime.executeApplicationFlow(source, flow("b"));
  const listener = builtIn.onApplicationSendPressed.mock
    .calls[0]![0] as (press: { resultId: string }) => void;
  listener({ resultId: "c" });
  await runtime.executeApplicationFlow(source, flow("c"));
  await runtime.executeApplicationFlow(
    source,
    flow("d", async ({ session }) => {
      await session.clickElement("a0", { applicationSend: true });
      return blocker;
    }),
  );
  expect(companion.executeApplicationFlow).not.toHaveBeenCalled();
});

function external() {
  const state = pin();
  let nextId = 0;
  const detached = new Map<
    number,
    (event: CompanionTabDetachedEvent) => void
  >();
  const proceed = new Map<number, () => void>();
  const noop = () => Promise.resolve();
  const transport: CompanionTransport & {
    createTab: ReturnType<typeof vi.fn>;
    closeTab: ReturnType<typeof vi.fn>;
    focusTab: ReturnType<typeof vi.fn>;
    attachDebugger: ReturnType<typeof vi.fn>;
    detachDebugger: ReturnType<typeof vi.fn>;
    setPageStatus: ReturnType<typeof vi.fn>;
    writeVerifiedTempUploadFile: ReturnType<typeof vi.fn>;
  } = {
    getPinnedState: () => state,
    createTab: vi.fn(() => Promise.resolve({ tabId: ++nextId, windowId: 1 })),
    closeTab: vi.fn(noop),
    focusTab: vi.fn(noop),
    attachDebugger: vi.fn(noop),
    detachDebugger: vi.fn(noop),
    sendCdp: <T>() =>
      Promise.resolve({ frameTree: { frame: { id: "root", url } } } as T),
    setPageStatus: vi.fn(noop),
    waitForNetworkQuiet: noop,
    writeVerifiedTempUploadFile: vi.fn(),
    onCdpEvent: () => () => undefined,
    onTabDetached: (_, id, listener) => {
      detached.set(id, listener);
      return () => detached.delete(id);
    },
    onPageContinue: (_, id, listener) => {
      proceed.set(id, listener);
      return () => proceed.delete(id);
    },
  };
  const onPageContinue = vi.fn();
  const runtime = createCompanionBrowserRuntime({ transport, onPageContinue });
  return { runtime, transport, state, detached, proceed, onPageContinue };
}
test("the companion requires a live pin for both session and application tabs", async () => {
  const { runtime, state, transport } = external();
  for (const change of [
    { connected: false },
    { connected: true, pinnedBrowserId: null },
  ]) {
    Object.assign(state, change);
    expect((await runtime.openSession(source, { targetUrl: url })).status).toBe(
      "blocked",
    );
    expect(
      (await runtime.executeApplicationFlow(source, flow("a"))).state,
    ).toBe("paused");
  }
  expect(transport.createTab).not.toHaveBeenCalled();
});
test.each(["user_takeover", "debugger_bar_canceled"] as const)(
  "ADR 0034 %s aborts only that run, leaves the tab alone and retains the other waiting page",
  async (reason) => {
    const { runtime, transport, detached, proceed, onPageContinue } =
      external();
    const signals = new Map<string, AbortSignal>();
    let finish!: (result: ApplyExecutionResult) => void;
    const waiting = new Promise<ApplyExecutionResult>((resolve) => {
      finish = resolve;
    });
    const run = (key: string) =>
      runtime.executeApplicationFlow(
        source,
        flow(key, ({ signal }) => {
          signals.set(key, signal!);
          return waiting;
        }),
      );
    const first = run("first"),
      second = run("second");
    await vi.waitFor(() => expect(signals.size).toBe(2));
    detached.get(1)!({ tabId: 1, reason });
    expect(await first).toMatchObject({
      state: "cancelled",
      detail: "You took over this application.",
    });
    expect(signals.get("first")?.aborted).toBe(true);
    expect(signals.get("second")?.aborted).toBe(false);
    finish(result("site_login_required"));
    expect((await second).state).toBe("paused");
    expect(transport.setPageStatus).toHaveBeenCalledWith(
      "pinned",
      2,
      expect.objectContaining({ state: "running" }),
    );
    expect(transport.setPageStatus).toHaveBeenCalledWith(
      "pinned",
      2,
      expect.objectContaining({
        state: "waiting",
        detail: "Complete this step",
      }),
    );
    expect(transport.closeTab).not.toHaveBeenCalled();
    await runtime.transferApplicationPageBinding!(source, "second", "new");
    proceed.get(2)!();
    expect(onPageContinue).toHaveBeenCalledWith("new");
    await runtime.executeApplicationFlow(
      source,
      flow("new", () => Promise.resolve({ ...result(), state: "submitted" })),
    );
    expect(transport.createTab).toHaveBeenCalledTimes(2);
    expect(transport.setPageStatus).toHaveBeenCalledWith("pinned", 2, null);
    expect(transport.closeTab).toHaveBeenCalledExactlyOnceWith("pinned", 2);
    expect(detached.size).toBe(0);
    expect(proceed.size).toBe(0);
    await runtime.close();
  },
);

test("auxiliary tabs stay task-owned, waiting bindings survive source close, and preparation receives only page hands", async () => {
  const { runtime, transport } = external();
  const callback: ExecuteApplicationFlowInput["prepareApplicationForm"] =
    async ({ session }) => {
      expect(session).not.toHaveProperty("active");
      expect(session).not.toHaveProperty("transport");
      expect(await session.openTab!(url)).toEqual({ ok: true, url });
      expect(await session.switchTab!("99")).toMatchObject({ ok: false });
      expect(await session.closeTab!("1")).toMatchObject({ ok: false });
      expect(await session.switchTab!("1")).toEqual({ ok: true, url });
      expect(await session.closeTab!("2")).toEqual({ ok: true, url });
      await session.openTab!(url);
      return result("site_login_required");
    };
  await runtime.executeApplicationFlow(source, flow("first", callback));
  expect(transport.focusTab).not.toHaveBeenCalled();
  expect(await runtime.focusApplicationPageBinding!(source, "first")).toBe(true);
  expect(transport.focusTab).toHaveBeenCalledExactlyOnceWith("pinned", 1);
  expect(transport.closeTab).toHaveBeenCalledWith("pinned", 2);
  expect(transport.closeTab).toHaveBeenCalledWith("pinned", 3);
  await runtime.closeSession(source);
  expect(await runtime.hasApplicationPageBinding!(source, "first")).toBe(true);
  expect(transport.closeTab).not.toHaveBeenCalledWith("pinned", 1);
  await runtime.close();
  expect(transport.closeTab).toHaveBeenCalledWith("pinned", 1);
});
test("changing the pin while a page is retained cannot move that application to the new profile", async () => {
  const { runtime, state, transport } = external();
  await runtime.executeApplicationFlow(source, flow("bound"));
  state.pinnedBrowserId = "another-profile";
  const retry = await runtime.executeApplicationFlow(source, flow("bound"));
  expect(retry.state).toBe("paused");
  expect(transport.createTab).toHaveBeenCalledOnce();
  state.pinnedBrowserId = "pinned";
  await runtime.close();
});
test("a send that starts while the embedded blocker is being cleaned up wins over switching", async () => {
  const { runtime, builtIn, companion } = dual();
  builtIn.executeApplicationFlow.mockResolvedValue(
    result("application_page_unreachable"),
  );
  builtIn.releaseApplicationPageBinding.mockImplementation(() =>
    runtime.executeExactlyOneFinalAction!(source, finalAction("form")),
  );
  await runtime.executeApplicationFlow(source, flow("form"));
  expect(builtIn.executeExactlyOneFinalAction).toHaveBeenCalledOnce();
  expect(companion.executeApplicationFlow).not.toHaveBeenCalled();
});

test("companion runtime auto-connects a closed pinned profile before failing closed, and fails closed if still offline or pin changes", async () => {
  const { runtime, state, transport } = external();
  state.connected = false;
  const ensurePinnedConnected = vi.fn(() => {
    state.connected = true;
    return Promise.resolve({ ...state });
  });
  transport.ensurePinnedConnected = ensurePinnedConnected;
  const outcome = await runtime.executeApplicationFlow(source, flow("auto"));
  expect(outcome.state).toBe("ready");
  expect(ensurePinnedConnected).toHaveBeenCalledOnce();
  expect(transport.createTab).toHaveBeenCalledOnce();
  await runtime.close();

  state.connected = false;
  ensurePinnedConnected.mockResolvedValueOnce({ ...state, connected: false });
  const stillOffline = await runtime.executeApplicationFlow(
    source,
    flow("still-offline"),
  );
  expect(stillOffline.state).toBe("paused");
  expect(transport.createTab).toHaveBeenCalledOnce();

  state.connected = false;
  ensurePinnedConnected.mockResolvedValueOnce({
    ...state,
    pinnedBrowserId: "other-profile",
    connected: true,
  });
  const switched = await runtime.executeApplicationFlow(
    source,
    flow("switched-pin"),
  );
  expect(switched.state).toBe("paused");
  expect(transport.createTab).toHaveBeenCalledOnce();
});

test("always_external mode auto-launches a closed pinned profile before running on companion", async () => {
  const { runtime, builtIn, companion, state } = dual("always_external");
  state.connected = false;
  const ensurePinnedConnected = vi.fn(() => {
    state.connected = true;
    return Promise.resolve({ ...state });
  });
  (
    companion as typeof companion & {
      ensurePinnedConnected?: typeof ensurePinnedConnected;
    }
  ).ensurePinnedConnected = ensurePinnedConnected;

  const outcome = await runtime.executeApplicationFlow(source, flow("ext"));
  expect(outcome.state).toBe("ready");
  expect(ensurePinnedConnected).toHaveBeenCalledOnce();
  expect(companion.executeApplicationFlow).toHaveBeenCalledOnce();
  expect(builtIn.executeApplicationFlow).not.toHaveBeenCalled();
});

test.each(["other", null] as const)(
  "manual review with action %s keeps the built-in page",
  async (kind) => {
    const { runtime, builtIn, companion, onAutoSwitch } = dual();
    const blocked = result("requires_manual_review", kind);
    builtIn.executeApplicationFlow.mockResolvedValue(blocked);
    expect(await runtime.executeApplicationFlow(source, flow("review"))).toBe(
      blocked,
    );
    expect(builtIn.releaseApplicationPageBinding).not.toHaveBeenCalled();
    expect(companion.executeApplicationFlow).not.toHaveBeenCalled();
    expect(onAutoSwitch).not.toHaveBeenCalled();
  },
);

test.each([
  ["browser_blocked", null],
  ["requires_manual_review", "captcha"],
] as const)(
  "auto-launches and switches for %s (%s) only before a send attempt",
  async (code, kind) => {
    const { runtime, builtIn, companion, onAutoSwitch, state } = dual(
      "auto_switch_on_issue",
    );
    state.connected = false;
    const ensurePinnedConnected = vi.fn(() => {
      state.connected = true;
      return Promise.resolve({ ...state });
    });
    (
      companion as typeof companion & {
        ensurePinnedConnected?: typeof ensurePinnedConnected;
      }
    ).ensurePinnedConnected = ensurePinnedConnected;
    builtIn.executeApplicationFlow.mockResolvedValue(result(code, kind));
    companion.executeApplicationFlow.mockResolvedValue(result());

    const switched = await runtime.executeApplicationFlow(source, flow("open"));
    expect(switched.state).toBe("ready");
    expect(ensurePinnedConnected).toHaveBeenCalledOnce();
    expect(builtIn.releaseApplicationPageBinding).toHaveBeenCalledWith(
      source,
      "open",
    );
    expect(onAutoSwitch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        applicationPageBindingKey: "open",
        reason: code,
        browserId: "pinned",
      }),
    );
    expect(companion.executeApplicationFlow).toHaveBeenCalledOnce();

    // When auto-launch fails/times out, retain the built-in tab and fail closed.
    state.connected = false;
    ensurePinnedConnected.mockResolvedValueOnce({ ...state, connected: false });
    const offlineFallback = await runtime.executeApplicationFlow(
      source,
      flow("failed-launch"),
    );
    expect(offlineFallback.state).toBe("paused");
    expect(offlineFallback.blocker?.code).toBe(code);
    expect(ensurePinnedConnected).toHaveBeenCalledTimes(2);
    expect(builtIn.releaseApplicationPageBinding).toHaveBeenCalledOnce();
    expect(companion.executeApplicationFlow).toHaveBeenCalledOnce();

    // With sendAttempted === true, NEVER launch or switch.
    state.connected = false;
    const session = { clickElement: vi.fn() } as unknown as ApplyPageSession;
    builtIn.executeApplicationFlow.mockImplementationOnce((_, input) =>
      input.prepareApplicationForm({
        session,
        currentUrl: url,
        startedAt: new Date().toISOString(),
      }),
    );
    const afterSend = await runtime.executeApplicationFlow(
      source,
      flow("already-sent", async ({ session: s }) => {
        await s.clickElement("a0", { applicationSend: true });
        return result(code, kind);
      }),
    );
    expect(afterSend.blocker?.code).toBe(code);
    expect(ensurePinnedConnected).toHaveBeenCalledTimes(2);
    expect(companion.executeApplicationFlow).toHaveBeenCalledOnce();
  },
);

test("readRenderedPage respects built_in_only and always_external modes with fail-closed pinned enforcement", async () => {
  const builtInOnly = dual("built_in_only");
  builtInOnly.builtIn.readRenderedPage.mockRejectedValueOnce(
    new DiscoveryPageReadError(403, url),
  );
  await expect(builtInOnly.runtime.readRenderedPage!(url)).rejects.toThrow(
    "HTTP 403",
  );
  expect(builtInOnly.companion.readRenderedPage).not.toHaveBeenCalled();

  // always_external with connected pinned browser delegates directly to companion.
  const ext = dual("always_external");
  const companionPage = {
    html: "<html><body>Companion Jobs</body></html>",
    finalUrl: url,
    visibleText: "Companion Jobs",
  };
  ext.companion.readRenderedPage.mockResolvedValueOnce(companionPage);
  expect(await ext.runtime.readRenderedPage!(url)).toEqual(companionPage);
  expect(ext.companion.readRenderedPage).toHaveBeenCalledOnce();
  expect(ext.builtIn.readRenderedPage).not.toHaveBeenCalled();

  // always_external auto-launches closed pinned profile via ensurePinnedConnected.
  ext.state.connected = false;
  const ensurePinnedConnected = vi.fn(() => {
    ext.state.connected = true;
    return Promise.resolve({ ...ext.state });
  });
  (
    ext.companion as typeof ext.companion & {
      ensurePinnedConnected?: typeof ensurePinnedConnected;
    }
  ).ensurePinnedConnected = ensurePinnedConnected;
  ext.companion.readRenderedPage.mockResolvedValueOnce(companionPage);
  expect(await ext.runtime.readRenderedPage!(url)).toEqual(companionPage);
  expect(ensurePinnedConnected).toHaveBeenCalledOnce();
  expect(ext.builtIn.readRenderedPage).not.toHaveBeenCalled();

  // always_external fails closed when pinned browser is offline or pin mismatches (never touches built-in).
  ext.state.connected = false;
  ensurePinnedConnected.mockResolvedValueOnce({
    ...ext.state,
    connected: false,
  });
  await expect(ext.runtime.readRenderedPage!(url)).rejects.toThrow(
    "My browser",
  );
  expect(ext.builtIn.readRenderedPage).not.toHaveBeenCalled();

  ext.state.pinnedBrowserId = "different";
  ext.state.connected = true;
  await expect(ext.runtime.readRenderedPage!(url)).rejects.toThrow(
    "pinned profile changed",
  );
  expect(ext.builtIn.readRenderedPage).not.toHaveBeenCalled();

  // always_external falls back to built-in ONLY when no pinnedBrowserId is configured at all.
  ext.preference.pinnedBrowserId = null;
  ext.state.pinnedBrowserId = null;
  const builtInPage = {
    html: "<html><body>Built-in Jobs</body></html>",
    finalUrl: url,
    visibleText: "Built-in Jobs",
  };
  ext.builtIn.readRenderedPage.mockResolvedValueOnce(builtInPage);
  expect(await ext.runtime.readRenderedPage!(url)).toEqual(builtInPage);
  expect(ext.builtIn.readRenderedPage).toHaveBeenCalledOnce();
});

test("auto_switch_on_issue switches readRenderedPage to companion on HTTP 403, navigation errors, or verification challenges, and falls back cleanly when offline", async () => {
  const companionPage = {
    html: "<html><head><title>Careers</title></head><body><h1>Backend Engineer</h1></body></html>",
    finalUrl: url,
    visibleText: "Backend Engineer",
  };

  // 1. Normal built-in page stays on built-in without touching companion.
  {
    const { runtime, builtIn, companion } = dual("auto_switch_on_issue");
    const normalPage = {
      html: "<html><head><title>Open Roles</title></head><body><h1>Senior Engineer</h1><a href='/apply'>Apply</a></body></html>",
      finalUrl: url,
      visibleText: "Senior Engineer Apply",
    };
    builtIn.readRenderedPage.mockResolvedValueOnce(normalPage);
    expect(await runtime.readRenderedPage!(url)).toEqual(normalPage);
    expect(companion.readRenderedPage).not.toHaveBeenCalled();
  }

  // 2. Built-in DiscoveryPageReadError(403) auto-connects pinned browser and switches to companion.
  {
    const { runtime, builtIn, companion, state } = dual("auto_switch_on_issue");
    state.connected = false;
    const ensurePinnedConnected = vi.fn(() => {
      state.connected = true;
      return Promise.resolve({ ...state });
    });
    (
      companion as typeof companion & {
        ensurePinnedConnected?: typeof ensurePinnedConnected;
      }
    ).ensurePinnedConnected = ensurePinnedConnected;
    builtIn.readRenderedPage.mockRejectedValueOnce(
      new DiscoveryPageReadError(403, url),
    );
    companion.readRenderedPage.mockResolvedValueOnce(companionPage);
    expect(await runtime.readRenderedPage!(url)).toEqual(companionPage);
    expect(ensurePinnedConnected).toHaveBeenCalledOnce();
    expect(companion.readRenderedPage).toHaveBeenCalledWith(url, undefined);
  }

  // 3. Built-in generic verification challenge HTML page switches to companion.
  {
    const { runtime, builtIn, companion } = dual("auto_switch_on_issue");
    const challengePage = {
      html: "<html><head><title>Just a moment...</title></head><body><h1>Verify you are human</h1></body></html>",
      finalUrl: url,
      visibleText: "Verify you are human",
    };
    builtIn.readRenderedPage.mockResolvedValueOnce(challengePage);
    companion.readRenderedPage.mockResolvedValueOnce(companionPage);
    expect(await runtime.readRenderedPage!(url)).toEqual(companionPage);
    expect(companion.readRenderedPage).toHaveBeenCalledOnce();
  }

  // 4. Built-in navigation error switches to companion; invalid URL error does NOT.
  {
    const { runtime, builtIn, companion } = dual("auto_switch_on_issue");
    builtIn.readRenderedPage.mockRejectedValueOnce(
      new Error("page.goto: net::ERR_HTTP2_PROTOCOL_ERROR"),
    );
    companion.readRenderedPage.mockResolvedValueOnce(companionPage);
    expect(await runtime.readRenderedPage!(url)).toEqual(companionPage);
    expect(companion.readRenderedPage).toHaveBeenCalledOnce();

    builtIn.readRenderedPage.mockRejectedValueOnce(
      new Error("Only website pages can be read."),
    );
    await expect(runtime.readRenderedPage!("file:///tmp/test")).rejects.toThrow(
      "Only website pages can be read.",
    );
    expect(companion.readRenderedPage).toHaveBeenCalledOnce();
  }

  // 5. Offline pinned browser or companion failure cleanly preserves the original built-in error / result.
  {
    const { runtime, builtIn, companion, state } = dual("auto_switch_on_issue");
    state.connected = false;
    const err403 = new DiscoveryPageReadError(403, url);
    builtIn.readRenderedPage.mockRejectedValueOnce(err403);
    await expect(runtime.readRenderedPage!(url)).rejects.toBe(err403);
    expect(companion.readRenderedPage).not.toHaveBeenCalled();

    const challengePage = {
      html: "<html><head><title>Access Denied</title></head><body>Access denied</body></html>",
      finalUrl: url,
      visibleText: "Access denied",
    };
    builtIn.readRenderedPage.mockResolvedValueOnce(challengePage);
    expect(await runtime.readRenderedPage!(url)).toEqual(challengePage);
    expect(companion.readRenderedPage).not.toHaveBeenCalled();

    state.connected = true;
    builtIn.readRenderedPage.mockResolvedValueOnce(challengePage);
    companion.readRenderedPage.mockRejectedValueOnce(new Error("Tab detached"));
    expect(await runtime.readRenderedPage!(url)).toEqual(challengePage);
    expect(companion.readRenderedPage).toHaveBeenCalledOnce();
  }

  // 6. Aborted signal or missing pinnedBrowserId never switches to companion.
  {
    const { runtime, builtIn, companion, preference } = dual(
      "auto_switch_on_issue",
    );
    const controller = new AbortController();
    builtIn.readRenderedPage.mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new DiscoveryPageReadError(403, url));
    });
    await expect(
      runtime.readRenderedPage!(url, { signal: controller.signal }),
    ).rejects.toThrow("HTTP 403");
    expect(companion.readRenderedPage).not.toHaveBeenCalled();

    preference.pinnedBrowserId = null;
    builtIn.readRenderedPage.mockRejectedValueOnce(
      new DiscoveryPageReadError(403, url),
    );
    await expect(runtime.readRenderedPage!(url)).rejects.toThrow("HTTP 403");
    expect(companion.readRenderedPage).not.toHaveBeenCalled();
  }
});

function searchOptions(overrides: Partial<AgentDiscoveryOptions> = {}) {
  return {
    startingUrls: [url],
    siteLabel: "Careers",
    dedicatedPage: true,
    searchRequest: { sourceIds: ["12"] },
    signal: new AbortController().signal,
    ...overrides,
  } as AgentDiscoveryOptions;
}
function discovered(blocker?: string) {
  return {
    source,
    jobs: [],
    querySummary: "Search",
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    warning: null,
    inventoryCompleteness: "unknown",
    agentMetadata: blocker
      ? {
          accessBlockerReason: blocker,
          parkedTab: { tabId: "held", url, title: "Careers" },
        }
      : null,
  } as DiscoveryRunResult;
}

test.each([
  ["built_in_only", true, "builtIn"],
  ["auto_switch_on_issue", false, "builtIn"],
  ["auto_switch_on_issue", true, "companion"],
  ["always_external", false, "companion"],
] as const)(
  "interactive Search follows %s when escalating from rendered=%s",
  async (mode, afterRenderedRead, expected) => {
    const hosts = dual(mode);
    hosts[expected].runAgentDiscovery.mockResolvedValueOnce(discovered());
    const options = searchOptions({ afterRenderedRead });
    await hosts.runtime.runAgentDiscovery!(source, options);
    expect(hosts[expected].runAgentDiscovery).toHaveBeenCalledOnce();
    expect(
      hosts[expected === "companion" ? "builtIn" : "companion"]
        .runAgentDiscovery,
    ).not.toHaveBeenCalled();
  },
);
test("interactive browser fallback preserves earlier postings, retires the old page and cannot cross a profile change", async () => {
  const { runtime, builtIn, companion, state } = dual();
  const first = discovered("site_protection");
  first.jobs.push({ canonicalUrl: url } as DiscoveryRunResult["jobs"][number]);
  builtIn.runAgentDiscovery.mockResolvedValueOnce(first);
  companion.runAgentDiscovery.mockResolvedValueOnce(discovered());
  const found = await runtime.runAgentDiscovery!(source, searchOptions());
  expect(found.jobs).toEqual(first.jobs);
  expect(builtIn.closeParkedTab).toHaveBeenCalledWith(
    source,
    first.agentMetadata?.parkedTab,
  );
  state.pinnedBrowserId = "different";
  await expect(
    runtime.runAgentDiscovery!(
      source,
      searchOptions({ afterRenderedRead: true }),
    ),
  ).rejects.toThrow("pinned profile changed");
  expect(companion.runAgentDiscovery).toHaveBeenCalledOnce();
});
test.each(["auth_required", "site_protection"])(
  "Chrome holds only its own %s page through Continue and closes on success",
  async (reason) => {
    const { runtime, transport, proceed, detached } = external();
    const first = new AbortController();
    discovery.mockResolvedValueOnce(discovered(reason));
    const result = await runtime.runAgentDiscovery!(
      source,
      searchOptions({ signal: first.signal }),
    );
    const id = result.agentMetadata!.parkedTab!.tabId!;
    first.abort();
    expect(runtime.discoveryTabs!.has(id)).toBe(true);
    expect(transport.closeTab).not.toHaveBeenCalled();
    const retry = vi.fn().mockResolvedValue(undefined);
    runtime.discoveryTabs!.onContinue(id, retry);
    await runtime.discoveryTabs!.focus(id);
    expect(transport.focusTab).toHaveBeenCalledWith("pinned", 1);
    proceed.get(1)!();
    proceed.get(1)!();
    expect(retry).toHaveBeenCalledOnce();
    discovery.mockResolvedValueOnce(discovered());
    await runtime.runAgentDiscovery!(
      source,
      searchOptions({ resumeDiscoveryTabId: id }),
    );
    expect(transport.createTab).toHaveBeenCalledOnce();
    expect(transport.closeTab).toHaveBeenCalledExactlyOnceWith("pinned", 1);
    expect(detached.size).toBe(0);
    expect(proceed.size).toBe(0);
    await runtime.close();
  },
);
test("a withdrawn Chrome tab stops Search without closing a tab the person owns", async () => {
  const { runtime, transport, detached } = external();
  discovery.mockResolvedValueOnce(discovered("auth_required"));
  const result = await runtime.runAgentDiscovery!(source, searchOptions());
  const id = result.agentMetadata!.parkedTab!.tabId!;
  detached.get(1)!({ tabId: 1, reason: "user_takeover" });
  expect(runtime.discoveryTabs!.has(id)).toBe(false);
  await runtime.close();
  expect(transport.closeTab).not.toHaveBeenCalled();
});
test("reopening a source from a prior session binds the new tab to the exact source and profile", async () => {
  const { runtime, transport } = external();
  const id = await runtime.discoveryTabs!.reopen!(
    { id: 12, url, label: "Careers" },
    true,
    vi.fn(),
  );
  expect(transport.focusTab).toHaveBeenCalledExactlyOnceWith("pinned", 1);
  const options = searchOptions({ resumeDiscoveryTabId: id! });
  options.searchRequest!.sourceIds = ["23"];
  await expect(runtime.runAgentDiscovery!(source, options)).rejects.toThrow(
    "another job site",
  );
  await runtime.discoveryTabs!.release(id!);
  expect(transport.closeTab).toHaveBeenCalledExactlyOnceWith("pinned", 1);
});

test("Stop closes a late Chrome search tab without attaching or disturbing another tab", async () => {
  const { runtime, transport } = external();
  const stop = new AbortController();
  let complete!: (value: { tabId: number; windowId: number }) => void;
  const creating = new Promise<{ tabId: number; windowId: number }>((done) => {
    complete = done;
  });
  transport.createTab.mockReturnValueOnce(creating);
  const search = runtime.runAgentDiscovery!(
    source,
    searchOptions({ signal: stop.signal }),
  );
  await vi.waitFor(() => expect(transport.createTab).toHaveBeenCalledOnce());
  stop.abort();
  await expect(search).rejects.toMatchObject({ name: "AbortError" });
  complete({ tabId: 88, windowId: 7 });
  await vi.waitFor(() =>
    expect(transport.closeTab).toHaveBeenCalledExactlyOnceWith("pinned", 88),
  );
  expect(transport.attachDebugger).not.toHaveBeenCalled();
  expect(transport.focusTab).not.toHaveBeenCalled();
  await runtime.close();
});

test("a Continue click before the source task is recorded is delivered once after the task arrives", async () => {
  const { runtime, transport, proceed } = external();
  discovery.mockResolvedValueOnce(discovered("site_protection"));
  const result = await runtime.runAgentDiscovery!(source, searchOptions());
  const id = result.agentMetadata!.parkedTab!.tabId!;
  const retry = vi.fn().mockResolvedValue(undefined);
  proceed.get(1)!();
  proceed.get(1)!();
  runtime.discoveryTabs!.onContinue(id, retry);
  expect(retry).toHaveBeenCalledOnce();
  expect(transport.createTab).toHaveBeenCalledOnce();
  expect(transport.focusTab).not.toHaveBeenCalled();
  await runtime.close();
  expect(transport.closeTab).toHaveBeenCalledExactlyOnceWith("pinned", 1);
});
