import {
  DesktopCrashRecordSchema,
  type DesktopCrashRecord,
} from "@nestor/contracts";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const RECORD_FILE = "last-desktop-crash.json";
const MAX_RECORD_BYTES = 1024;

export function readDesktopCrashRecord(directory: string) {
  const file = path.join(directory, RECORD_FILE);
  try {
    if (statSync(file).size > MAX_RECORD_BYTES) return;
    const result = DesktopCrashRecordSchema.safeParse(
      JSON.parse(readFileSync(file, "utf8")),
    );
    if (result.success) return result.data;
  } catch {
    // A missing or unreadable record must not block diagnostics.
  }
}

export function openDesktopCrashRecord(directory: string) {
  const file = path.join(directory, RECORD_FILE);
  const pending = path.join(directory, "desktop-run-pending");
  const record = (event: Omit<DesktopCrashRecord, "recordedAt">) => {
    try {
      // Export only fixed event names and codes, never exception or page text.
      const entry = DesktopCrashRecordSchema.parse({
        ...event,
        recordedAt: new Date().toISOString(),
      });
      mkdirSync(directory, { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(entry), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch {
      // Crash recording is best effort, including when disk space runs out.
    }
  };
  try {
    mkdirSync(directory, { recursive: true });
    if (existsSync(pending)) {
      // What that run reported before it ended may be why it ended.
      const last = readDesktopCrashRecord(directory);
      const sameRun =
        last && Date.parse(last.recordedAt) >= statSync(pending).mtimeMs;
      record({
        kind: "previous-run-interrupted",
        ...(sameRun ? { lastError: last.kind } : {}),
      });
    }
    writeFileSync(pending, "", { mode: 0o600 });
  } catch {
    // Disk errors must not interfere with startup.
  }

  return {
    record,
    finish(code: number) {
      if (code !== 0) record({ kind: "main-exit", exitCode: code });
      try {
        rmSync(pending, { force: true });
      } catch {
        // An uncleared marker may be reported at the next startup.
      }
    },
  };
}
