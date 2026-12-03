import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { registerDesktopProcessTrace } from "./desktop-process-trace";

test("a traced desktop run records process starts, failures and ordinary exit", () => {
  const dir = mkdtempSync(join(tmpdir(), "nestor-process-trace-"));
  const app = new EventEmitter();
  const desktopProcess = Object.assign(new EventEmitter(), {
    pid: process.pid,
  });
  try {
    vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
    registerDesktopProcessTrace(
      app,
      join(dir, ".verify-build.json"),
      desktopProcess,
    );

    desktopProcess.emit(
      "uncaughtExceptionMonitor",
      Error("Synthetic failure"),
      "uncaughtException",
    );
    app.emit(
      "render-process-gone",
      {},
      { id: 7 },
      { reason: "oom", exitCode: 9 },
    );
    app.emit(
      "child-process-gone",
      {},
      { type: "GPU", reason: "crashed", exitCode: 11 },
    );
    desktopProcess.emit("exit", 1);

    const events = readFileSync(
      join(dir, `events-${process.pid}.jsonl`),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(events).toMatchObject([
      { event: "desktop_process_started", pid: process.pid },
      {
        event: "desktop_process_exception",
        error: { message: "Synthetic failure" },
        origin: "uncaughtException",
      },
      {
        event: "desktop_renderer_gone",
        webContentsId: 7,
        reason: "oom",
        exitCode: 9,
      },
      {
        event: "desktop_child_process_gone",
        type: "GPU",
        reason: "crashed",
        exitCode: 11,
      },
      { event: "desktop_process_exit", code: 1 },
    ]);
    expect(desktopProcess.listenerCount("uncaughtException")).toBe(0);
    expect(events[0]).not.toHaveProperty("buildStamp");
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([null, "a123b456c789"])(
  "the primary trace starts with the running build stamp (dirty %s)",
  (dirty) => {
    const dir = mkdtempSync(join(tmpdir(), "nestor-process-stamp-"));
    const stamp = {
      head: "a".repeat(40),
      dirty,
      builtAt: "2026-12-03T02:00:00.000Z",
    };
    try {
      vi.stubEnv("NESTOR_RUN_TRACE_DIR", dir);
      const file = join(dir, ".verify-build.json");
      writeFileSync(file, JSON.stringify(stamp));
      registerDesktopProcessTrace(
        new EventEmitter(),
        file,
        Object.assign(new EventEmitter(), { pid: process.pid }),
      );
      const [first] = readFileSync(
        join(dir, `events-${process.pid}.jsonl`),
        "utf8",
      ).split("\n");
      expect(JSON.parse(first!)).toMatchObject({
        event: "desktop_process_started",
        buildStamp: stamp,
      });
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
