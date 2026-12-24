import {
  chmodSync,
  constants,
  copyFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/** Long enough to notice a problem with the new version and go back. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const backupOf = (filePath: string) => `${filePath}.before-update`;

/**
 * An older Nestor can't open the file once it has new columns, so the last state
 * it could read stays beside it. One copy; where the disk can, it shares its
 * space with the original. It is only a way back: without one (a full disk, a
 * locked file) Live Assistant still opens, and an earlier copy stays as it was.
 */
export function keepBackup(database: DatabaseSync, filePath: string) {
  const backup = backupOf(filePath);
  const unfinished = `${backup}.part`;
  try {
    const written = database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (written?.busy) throw new Error("the database is in use");
    copyFileSync(filePath, unfinished, constants.COPYFILE_FICLONE);
    if (process.platform !== "win32") chmodSync(unfinished, 0o600);
    const now = new Date();
    utimesSync(unfinished, now, now);
    renameSync(unfinished, backup);
  } catch (error) {
    console.warn("[Live Assistant] No copy before the update:", error);
    tidy(unfinished);
  }
}

/** Something in the way of a copy never keeps Live Assistant shut. */
function tidy(file: string) {
  try {
    rmSync(file, { force: true });
  } catch (error) {
    console.warn("[Live Assistant] An old copy could not be removed:", error);
  }
}

/** Also when a call is deleted: it is gone everywhere then. */
export const forgetBackup = (filePath: string) =>
  rmSync(backupOf(filePath), { force: true });

export function dropOldBackup(filePath: string) {
  const made = statSync(backupOf(filePath), { throwIfNoEntry: false });
  if (made && Date.now() - made.mtimeMs > KEPT_MS) tidy(backupOf(filePath));
}
