import type { WebContents } from "electron";
import { expect, test, vi } from "vitest";
import { TabLifecycle } from "./tab-lifecycle";

test("an in-flight freeze completes before a wake and its following browser read", async () => {
  let finishFreeze!: () => void;
  const gate = new Promise<void>((resolve) => {
    finishFreeze = resolve;
  });
  const sendCommand = vi.fn(
    (method: string, params: Record<string, unknown>) =>
      method === "Page.setWebLifecycleState" && params.state === "frozen"
        ? gate
        : Promise.resolve(),
  );
  const contents = {
    id: 1,
    isDestroyed: () => false,
    debugger: { isAttached: () => true, sendCommand },
  } as unknown as WebContents;
  const lifecycle = new TabLifecycle();
  const freeze = lifecycle.setFrozen(contents, true);
  const wake = lifecycle.setFrozen(contents, false);
  await vi.waitFor(() =>
    expect(sendCommand).toHaveBeenCalledWith("Page.setWebLifecycleState", {
      state: "frozen",
    }),
  );
  finishFreeze();
  await Promise.all([freeze, wake]);
  expect(
    sendCommand.mock.calls
      .filter((call) => call[0] === "Page.setWebLifecycleState")
      .map((call) => call[1].state),
  ).toEqual(["frozen", "active"]);
});

test("freezing collects unreachable garbage first and still freezes if GC is rejected", async () => {
  const sendCommand = vi.fn((method: string) =>
    method === "HeapProfiler.collectGarbage"
      ? Promise.reject(new Error("GC unavailable"))
      : Promise.resolve(),
  );
  const contents = {
    id: 2,
    isDestroyed: () => false,
    debugger: { isAttached: () => true, sendCommand },
  } as unknown as WebContents;
  const lifecycle = new TabLifecycle();
  await lifecycle.setFrozen(contents, true);
  expect(sendCommand.mock.calls.map((call) => call[0])).toEqual([
    "Emulation.setFocusEmulationEnabled",
    "HeapProfiler.collectGarbage",
    "Page.setWebLifecycleState",
  ]);
});

test("destroyed pages never receive deferred lifecycle commands", async () => {
  let destroyed = false;
  const sendCommand = vi.fn();
  const contents = {
    id: 1,
    isDestroyed: () => destroyed,
    debugger: { isAttached: () => true, sendCommand },
  } as unknown as WebContents;
  const lifecycle = new TabLifecycle();
  const pending = lifecycle.setFrozen(contents, true);
  destroyed = true;
  lifecycle.forget(1);
  await pending;
  expect(sendCommand).not.toHaveBeenCalled();
});

test("a failed wake is retried by the next wake instead of failing every later read", async () => {
  let failWake = true;
  const sendCommand = vi.fn((method: string, params: Record<string, unknown>) =>
    method === "Page.setWebLifecycleState" && params.state === "active" && failWake
      ? Promise.reject(new Error("Target closed"))
      : Promise.resolve(),
  );
  const contents = {
    id: 1,
    isDestroyed: () => false,
    debugger: { isAttached: () => true, sendCommand },
  } as unknown as WebContents;
  const lifecycle = new TabLifecycle();
  await lifecycle.setFrozen(contents, true);
  await expect(lifecycle.setFrozen(contents, false)).rejects.toThrow("Target closed");
  failWake = false;
  await lifecycle.setFrozen(contents, false);
  expect(
    sendCommand.mock.calls
      .filter((call) => call[0] === "Page.setWebLifecycleState")
      .map((call) => call[1].state),
  ).toEqual(["frozen", "active", "active"]);
});

test("forget cancels queued lifecycle work before isDestroyed turns true and never re-attaches debugger", async () => {
  let finishFreeze!: () => void;
  const gate = new Promise<void>((resolve) => {
    finishFreeze = resolve;
  });
  let attached = true;
  const attach = vi.fn(() => {
    attached = true;
  });
  const sendCommand = vi.fn(
    (method: string, params?: Record<string, unknown>) =>
      method === "Page.setWebLifecycleState" && params?.state === "frozen"
        ? gate
        : Promise.resolve(),
  );
  const contents = {
    id: 7,
    isDestroyed: () => false,
    debugger: { isAttached: () => attached, attach, sendCommand },
  } as unknown as WebContents;
  const lifecycle = new TabLifecycle();
  const freeze = lifecycle.setFrozen(contents, true);
  await vi.waitFor(() =>
    expect(sendCommand).toHaveBeenCalledWith("Page.setWebLifecycleState", {
      state: "frozen",
    }),
  );
  // Queue a wake, then detach & forget before native destroyed fires.
  const wake = lifecycle.setFrozen(contents, false);
  attached = false;
  lifecycle.forget(7);
  finishFreeze();
  await Promise.all([freeze, wake]);
  expect(attach).not.toHaveBeenCalled();
  expect(
    sendCommand.mock.calls.filter(
      (call) =>
        call[0] === "Page.setWebLifecycleState" && call[1]?.state === "active",
    ),
  ).toHaveLength(0);
});

test("external debugger detach resets frozen state so wake avoids orphaned attach and re-freeze re-runs GC", async () => {
  let attached = true;
  const attach = vi.fn(() => {
    attached = true;
  });
  const sendCommand = vi.fn<
    (method: string, params?: Record<string, unknown>) => Promise<void>
  >(() => Promise.resolve());
  const contents = {
    id: 9,
    isDestroyed: () => false,
    debugger: { isAttached: () => attached, attach, sendCommand },
  } as unknown as WebContents;
  const lifecycle = new TabLifecycle();
  await lifecycle.setFrozen(contents, true);
  sendCommand.mockClear();
  attach.mockClear();

  // Simulate bridge releasing the page to the person by detaching DevTools.
  attached = false;
  await lifecycle.setFrozen(contents, false);
  expect(attach).not.toHaveBeenCalled();
  expect(sendCommand).not.toHaveBeenCalled();

  // Freezing again later must re-attach, collect garbage, and freeze.
  await lifecycle.setFrozen(contents, true);
  expect(attach).toHaveBeenCalledExactlyOnceWith("1.3");
  expect(sendCommand.mock.calls.map((call) => call[0])).toEqual([
    "Emulation.setFocusEmulationEnabled",
    "HeapProfiler.collectGarbage",
    "Page.setWebLifecycleState",
  ]);
});

test("clear drops all tracked lifecycle states", async () => {
  const sendCommand = vi.fn<
    (method: string, params?: Record<string, unknown>) => Promise<void>
  >(() => Promise.resolve());
  const contents = {
    id: 11,
    isDestroyed: () => false,
    debugger: { isAttached: () => true, sendCommand },
  } as unknown as WebContents;
  const lifecycle = new TabLifecycle();
  await lifecycle.setFrozen(contents, true);
  expect(sendCommand).toHaveBeenCalledTimes(3);
  lifecycle.clear();
  await lifecycle.setFrozen(contents, true);
  expect(sendCommand).toHaveBeenCalledTimes(6);
});
