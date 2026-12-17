/**
 * The owner's opt-in "My CV history is complete — answer No for unlisted
 * employers" setting (Dec 16, 2026). It is off by default, survives a
 * restart, and counts as an applying-permission change so waiting forms
 * read it. Apply receives it as an instruction only.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import { openJobStore, type JobStore } from "./job-store";
import {
  createPreferencesStore,
  readApplyingPermissions,
} from "./preferences-store";
import { JOB_STORE_ADDED_COLUMNS } from "./schema";

const stores: JobStore[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function open(file: string) {
  const store = openJobStore(file);
  stores.push(store);
  return store;
}

it("keeps complete CV history off by default, saves it across a restart and reports it with applying permissions", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-work-history-"));
  folders.push(dir);
  const file = path.join(dir, "jobs.sqlite");
  expect(
    JOB_STORE_ADDED_COLUMNS.some(
      (entry) =>
        entry.table === "profile_settings" &&
        entry.column === "ai_behavior_applying_work_history_complete",
    ),
  ).toBe(true);

  // A file from before the setting existed gains the column, still off.
  const legacy = open(file);
  legacy.db.exec(
    "ALTER TABLE profile_settings DROP COLUMN ai_behavior_applying_work_history_complete",
  );
  legacy.close();

  const first = open(file);
  const prefs = createPreferencesStore(first);
  expect(prefs.settings.read().aiBehavior?.applying.workHistoryComplete).toBe(
    false,
  );
  // Off adds nothing, so permission snapshots taken before the setting
  // existed compare unchanged.
  expect(readApplyingPermissions(first)).not.toHaveProperty(
    "workHistoryComplete",
  );

  prefs.settings.patch({
    fields: { "aiBehavior.applying.workHistoryComplete": true },
    lists: {},
  });
  expect(prefs.settings.read().aiBehavior?.applying.workHistoryComplete).toBe(
    true,
  );
  expect(readApplyingPermissions(first)).toMatchObject({
    workHistoryComplete: true,
  });
  first.close();

  const reopened = open(file);
  expect(
    createPreferencesStore(reopened).settings.read().aiBehavior?.applying
      .workHistoryComplete,
  ).toBe(true);
  createPreferencesStore(reopened).settings.patch({
    fields: { "aiBehavior.applying.workHistoryComplete": false },
    lists: {},
  });
  expect(readApplyingPermissions(reopened)).not.toHaveProperty(
    "workHistoryComplete",
  );
});
