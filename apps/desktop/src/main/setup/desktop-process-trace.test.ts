import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { readDesktopCrashRecord } from "./desktop-crash-record";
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

test("unexpected main-process errors always append redacted lines to main-errors.log even without run trace", () => {
  const dir = mkdtempSync(join(tmpdir(), "nestor-main-errors-"));
  const app = Object.assign(new EventEmitter(), {
    getPath: () => dir,
  });
  const desktopProcess = Object.assign(new EventEmitter(), {
    pid: process.pid,
  });
  try {
    vi.stubEnv("NESTOR_RUN_TRACE_DIR", "");
    registerDesktopProcessTrace(
      app,
      join(dir, ".verify-build.json"),
      desktopProcess,
    );
    desktopProcess.emit(
      "uncaughtExceptionMonitor",
      new Error("Crash with Bearer secret-token-123"),
      "uncaughtException",
    );
    desktopProcess.emit(
      "unhandledRejection",
      new Error("Rejected https://user:pass@example.test/job"),
      Promise.resolve(),
    );

    expect(desktopProcess.listenerCount("uncaughtException")).toBe(0);
    const lines = readFileSync(join(dir, "main-errors.log"), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("[uncaughtException]");
    expect(lines[0]).toContain("Bearer [secret omitted]");
    expect(lines[0]).not.toContain("secret-token-123");
    expect(lines[1]).toContain("[unhandledRejection]");
    expect(lines[1]).toContain("https://[secret omitted]@example.test/job");
    expect(lines[1]).not.toContain("user:pass");
    expect(readDesktopCrashRecord(dir)?.kind).toBe("unhandledRejection");

    app.emit("render-process-gone", {}, {}, { reason: "oom", exitCode: 9 });
    app.emit("render-process-gone", {}, {}, { reason: "clean-exit", exitCode: 0 });
    expect(readDesktopCrashRecord(dir)).toMatchObject({
      kind: "renderer-gone",
      reason: "oom",
      exitCode: 9,
    });

    app.emit("quit", {}, 0);
    registerDesktopProcessTrace(app, "", desktopProcess, {
      errorLogFile: join(dir, "main-errors.log"),
    });
    expect(readDesktopCrashRecord(dir)?.kind).toBe("renderer-gone");

    registerDesktopProcessTrace(app, "", desktopProcess, {
      errorLogFile: join(dir, "main-errors.log"),
    });
    expect(readDesktopCrashRecord(dir)?.kind).toBe("previous-run-interrupted");
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
