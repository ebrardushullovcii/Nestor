import {
  chmodSync,
  constants,
  copyFileSync,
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
 * space with the original.
 */
export function keepBackup(database: DatabaseSync, filePath: string) {
  const backup = backupOf(filePath);
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  copyFileSync(filePath, backup, constants.COPYFILE_FICLONE);
  if (process.platform !== "win32") chmodSync(backup, 0o600);
  const now = new Date();
  utimesSync(backup, now, now);
}

/** Also when a call is deleted: it is gone everywhere then. */
export const forgetBackup = (filePath: string) =>
  rmSync(backupOf(filePath), { force: true });

export function dropOldBackup(filePath: string) {
  const made = statSync(backupOf(filePath), { throwIfNoEntry: false });
  if (made && Date.now() - made.mtimeMs > KEPT_MS) forgetBackup(filePath);
}
