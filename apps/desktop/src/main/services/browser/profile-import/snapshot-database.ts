import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export async function snapshotDatabase(source: string): Promise<{
  path: string;
  dispose: () => Promise<void>;
}> {
  // The browser may hold the live file open; a private copy is read instead.
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-import-"));
  const target = path.join(directory, "cookies.sqlite");
  try {
    await copyFile(source, target);
    for (const suffix of ["-wal", "-journal"]) {
      try {
        await copyFile(`${source}${suffix}`, `${target}${suffix}`);
      } catch (error) {
        // A locked WAL is not an absent WAL: using just the base file could
        // silently omit recent sign-ins/passwords or read an inconsistent copy.
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
        )
          throw error;
      }
    }
    return {
      path: target,
      dispose: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
