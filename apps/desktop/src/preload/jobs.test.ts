import { EventEmitter } from "node:events";
import {
  JOBS_CHANGED_CHANNEL,
  JOBS_SEARCH_STATUS_CHANNEL,
  JOBS_SUBSCRIBE_CHANNEL,
  type JobChange,
  type JobSearchStatus,
} from "@nestor/contracts";
import { describe, expect, it, vi } from "vitest";

import { createJobsBridge } from "./jobs";

function createMockIpc() {
  const emitter = new EventEmitter();
  const invoke = vi.fn(() => Promise.resolve({ ok: true }));
  const on = vi.fn(
    (channel: string, listener: (event: unknown, payload: unknown) => void) => {
      emitter.on(channel, listener);
    },
  );
  const removeListener = vi.fn(
    (channel: string, listener: (event: unknown, payload: unknown) => void) => {
      emitter.removeListener(channel, listener);
    },
  );
  return { emitter, invoke, on, removeListener };
}

describe("createJobsBridge IPC listener multiplexing", () => {
  it("attaches only one underlying jobs:changed listener for 15 concurrent subscribers and cleans up to 0", () => {
    const ipc = createMockIpc();
    const warnings: Error[] = [];
    const onWarning = (warning: Error) => {
      warnings.push(warning);
    };
    process.on("warning", onWarning);
    try {
      const bridge = createJobsBridge(ipc);
      const callbacks = Array.from({ length: 15 }, () => vi.fn());
      const unsubscribes = callbacks.map((cb) => bridge.onChange(cb));

      expect(ipc.invoke).toHaveBeenCalledTimes(1);
      expect(ipc.invoke).toHaveBeenCalledWith(JOBS_SUBSCRIBE_CHANNEL);
      expect(ipc.on).toHaveBeenCalledTimes(1);
      expect(ipc.emitter.listenerCount(JOBS_CHANGED_CHANNEL)).toBe(1);

      const change: JobChange = {
        ids: [42],
        stages: ["found"],
        searchId: null,
        cause: "found",
      };
      ipc.emitter.emit(JOBS_CHANGED_CHANNEL, {}, change);

      for (const cb of callbacks) {
        expect(cb).toHaveBeenCalledTimes(1);
        expect(cb).toHaveBeenCalledWith(change);
      }

      // Unsubscribing 14 keeps the single shared IPC listener attached.
      for (let i = 0; i < 14; i++) unsubscribes[i]!();
      expect(ipc.removeListener).not.toHaveBeenCalled();
      expect(ipc.emitter.listenerCount(JOBS_CHANGED_CHANNEL)).toBe(1);

      ipc.emitter.emit(JOBS_CHANGED_CHANNEL, {}, change);
      for (let i = 0; i < 14; i++)
        expect(callbacks[i]).toHaveBeenCalledTimes(1);
      expect(callbacks[14]).toHaveBeenCalledTimes(2);

      // Unsubscribing the last subscriber detaches the underlying IPC listener.
      unsubscribes[14]!();
      expect(ipc.removeListener).toHaveBeenCalledTimes(1);
      expect(ipc.emitter.listenerCount(JOBS_CHANGED_CHANNEL)).toBe(0);

      // Idempotent double-unsubscribe does not call removeListener again.
      unsubscribes[14]!();
      expect(ipc.removeListener).toHaveBeenCalledTimes(1);

      // Re-subscribing after 0 attaches a fresh shared listener.
      const fresh = vi.fn();
      const offFresh = bridge.onChange(fresh);
      expect(ipc.on).toHaveBeenCalledTimes(2);
      expect(ipc.emitter.listenerCount(JOBS_CHANGED_CHANNEL)).toBe(1);
      ipc.emitter.emit(JOBS_CHANGED_CHANNEL, {}, change);
      expect(fresh).toHaveBeenCalledTimes(1);
      offFresh();
      expect(ipc.emitter.listenerCount(JOBS_CHANGED_CHANNEL)).toBe(0);

      expect(
        warnings.filter((w) => w.name === "MaxListenersExceededWarning"),
      ).toEqual([]);
    } finally {
      process.off("warning", onWarning);
    }
  });

  it("multiplexes onSearchStatus independently and cleans up to 0 on unsubscribe", () => {
    const ipc = createMockIpc();
    const bridge = createJobsBridge(ipc);
    const callbacks = Array.from({ length: 15 }, () => vi.fn());
    const unsubscribes = callbacks.map((cb) => bridge.onSearchStatus(cb));

    expect(ipc.on).toHaveBeenCalledTimes(1);
    expect(ipc.emitter.listenerCount(JOBS_SEARCH_STATUS_CHANNEL)).toBe(1);
    expect(ipc.emitter.listenerCount(JOBS_CHANGED_CHANNEL)).toBe(0);

    const status = {
      search: null,
      progress: null,
      fitChecking: 3,
      fitRechecking: 1,
      fitRunning: true,
      fitError: null,
    } as unknown as JobSearchStatus;
    ipc.emitter.emit(JOBS_SEARCH_STATUS_CHANNEL, {}, status);

    for (const cb of callbacks) {
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb).toHaveBeenCalledWith(status);
    }

    for (const off of unsubscribes) off();
    expect(ipc.removeListener).toHaveBeenCalledTimes(1);
    expect(ipc.emitter.listenerCount(JOBS_SEARCH_STATUS_CHANNEL)).toBe(0);
  });

  it("supports duplicate callback registration and unsubscribing during dispatch", () => {
    const ipc = createMockIpc();
    const bridge = createJobsBridge(ipc);
    const shared = vi.fn();
    const offFirst = bridge.onChange(shared);
    const offSecond = bridge.onChange(shared);

    const third = vi.fn();
    const unsubscriber = vi.fn(() => offThird());
    const offUnsub = bridge.onChange(unsubscriber);
    const offThird = bridge.onChange(third);

    const change: JobChange = {
      ids: [7],
      stages: ["found"],
      searchId: null,
      cause: "fit",
    };
    ipc.emitter.emit(JOBS_CHANGED_CHANNEL, {}, change);

    expect(shared).toHaveBeenCalledTimes(2);
    expect(unsubscriber).toHaveBeenCalledTimes(1);
    expect(third).not.toHaveBeenCalled();

    offFirst();
    ipc.emitter.emit(JOBS_CHANGED_CHANNEL, {}, change);
    expect(shared).toHaveBeenCalledTimes(3);

    offSecond();
    offUnsub();
    expect(ipc.emitter.listenerCount(JOBS_CHANGED_CHANNEL)).toBe(0);
  });
});
