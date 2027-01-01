import {
  runTraceEnabled,
  traceEvent,
  traceSafe,
} from "@nestor/core/run-trace";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  truncateSync,
} from "node:fs";
import path from "node:path";
import type {
  Details as ChildProcessGoneDetails,
  Event,
  RenderProcessGoneDetails,
  WebContents,
} from "electron";
import {
  getConfiguredDesktopUserDataDirectory,
  resolveDesktopUserDataDirectory,
} from "./user-data-directory";

import { openDesktopCrashRecord } from "./desktop-crash-record";

const MAIN_ERROR_LOG_FILENAME = "main-errors.log";
const MAX_MAIN_ERROR_LOG_BYTES = 1024 * 1024;

interface DesktopProcessEvents {
  on(event: "quit", listener: (event: Event, exitCode: number) => void): void;
  getPath?(name: "userData"): string;
  on(
    event: "render-process-gone",
    listener: (
      event: Event,
      contents: WebContents,
      details: RenderProcessGoneDetails,
    ) => void,
  ): void;
  on(
    event: "child-process-gone",
    listener: (event: Event, details: ChildProcessGoneDetails) => void,
  ): void;
}

interface MainProcessEvents {
  pid: number;
  on(
    event: "uncaughtExceptionMonitor",
    listener: NodeJS.UncaughtExceptionListener,
  ): void;
  on(
    event: "unhandledRejection",
    listener: NodeJS.UnhandledRejectionListener,
  ): void;
  on(event: "exit", listener: NodeJS.ExitListener): void;
}

function readBuildStamp(file: string) {
  try {
    const stamp: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!stamp || typeof stamp !== "object") return;
    if (
      "head" in stamp &&
      typeof stamp.head === "string" &&
      "dirty" in stamp &&
      (typeof stamp.dirty === "string" || stamp.dirty === null) &&
      "builtAt" in stamp &&
      typeof stamp.builtAt === "string"
    ) {
      return { head: stamp.head, dirty: stamp.dirty, builtAt: stamp.builtAt };
    }
  } catch {
    // Development builds can run without a verification stamp.
  }
}

function resolveMainErrorLogPath(
  app: DesktopProcessEvents,
  explicitPath?: string,
): string | null {
  if (explicitPath) return explicitPath;
  try {
    const dir = app.getPath
      ? resolveDesktopUserDataDirectory(app as { getPath(name: "userData"): string })
      : getConfiguredDesktopUserDataDirectory();
    return dir ? path.join(dir, MAIN_ERROR_LOG_FILENAME) : null;
  } catch {
    const configured = getConfiguredDesktopUserDataDirectory();
    return configured ? path.join(configured, MAIN_ERROR_LOG_FILENAME) : null;
  }
}

function formatConciseRedactedError(error: unknown): string {
  if (error instanceof Error) {
    const safeName = String(traceSafe(error.name || "Error"));
    const safeMessage = String(traceSafe(error.message || ""));
    const firstFrames = (error.stack ?? "")
      .split(/\r?\n/u)
      .slice(1, 5)
      .map((line) => String(traceSafe(line.trim())))
      .filter(Boolean)
      .join(" | ");
    return firstFrames
      ? `${safeName}: ${safeMessage} (${firstFrames})`
      : `${safeName}: ${safeMessage}`;
  }
  const safe = traceSafe(error);
  if (typeof safe === "string") return safe.replace(/[\r\n]+/gu, " ").trim();
  try {
    return JSON.stringify(safe);
  } catch {
    return String(safe);
  }
}

function appendMainErrorLog(
  app: DesktopProcessEvents,
  pid: number,
  origin: string,
  error: unknown,
  explicitPath?: string,
): void {
  const file = resolveMainErrorLogPath(app, explicitPath);
  if (!file) return;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    if (existsSync(file) && statSync(file).size > MAX_MAIN_ERROR_LOG_BYTES) {
      truncateSync(file, 0);
    }
    const line = `${new Date().toISOString()} [pid=${pid}] [${origin}] ${formatConciseRedactedError(error)}\n`;
    appendFileSync(file, line, "utf8");
  } catch {
    // Error logging must never throw inside an exception monitor.
  }
}

export function registerDesktopProcessTrace(
  app: DesktopProcessEvents,
  buildStampFile: string,
  desktopProcess: MainProcessEvents = process,
  options?: { errorLogFile?: string },
): void {
  const { pid } = desktopProcess;
  const traced = runTraceEnabled();
  const logFile = resolveMainErrorLogPath(app, options?.errorLogFile);
  const crash = logFile ? openDesktopCrashRecord(path.dirname(logFile)) : null;
  app.on("quit", (_event, code) => crash?.finish(code));
  desktopProcess.on("uncaughtExceptionMonitor", (error, origin) => {
    crash?.record({ kind: "uncaughtException" });
    appendMainErrorLog(app, pid, origin, error, options?.errorLogFile);
    if (runTraceEnabled()) {
      traceEvent("desktop_process_exception", { pid, error, origin });
    }
  });
  desktopProcess.on("unhandledRejection", (reason) => {
    crash?.record({ kind: "unhandledRejection" });
    appendMainErrorLog(
      app,
      pid,
      "unhandledRejection",
      reason,
      options?.errorLogFile,
    );
    if (runTraceEnabled()) {
      traceEvent("desktop_process_exception", {
        pid,
        error: reason,
        origin: "unhandledRejection",
      });
    }
  });
  if (traced) {
    traceEvent("desktop_process_started", {
      pid,
      buildStamp: readBuildStamp(buildStampFile),
    });
  }
  desktopProcess.on("exit", (code) => {
    if (traced) traceEvent("desktop_process_exit", { pid, code });
  });
  app.on("render-process-gone", (_event, contents, details) => {
    if (details.reason !== "clean-exit") {
      crash?.record({
        kind: "renderer-gone",
        reason: details.reason,
        exitCode: details.exitCode,
      });
    }
    if (!traced) return;
    traceEvent("desktop_renderer_gone", {
      pid,
      webContentsId: contents.id,
      reason: details.reason,
      exitCode: details.exitCode,
    });
  });
  app.on("child-process-gone", (_event, details) => {
    if (details.reason === "oom") {
      crash?.record({ kind: "child-oom", exitCode: details.exitCode });
    }
    if (!traced) return;
    traceEvent("desktop_child_process_gone", {
      pid,
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
    });
  });
}
