import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createLiveAssistantStore } from "./live-assistant-store";

let folder: string;
let filePath: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), "nestor-live-settings-"));
  filePath = path.join(folder, "live.sqlite");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function edit(sql: string, ...values: string[]) {
  const database = new DatabaseSync(filePath);
  database.prepare(sql).run(...values);
  database.close();
}
const reopened = () => {
  const store = createLiveAssistantStore({ filePath });
  const settings = store.readSettings();
  store.close();
  return settings;
};

test("one unreadable setting never lets pictures or speech out by itself", () => {
  const store = createLiveAssistantStore({ filePath });
  const before = store.readSettings();
  store.writeSettings({
    ...before,
    questions: { ...before.questions, mode: "manual", screenQuestions: false },
  });
  store.close();
  const write = (value: unknown) =>
    edit("UPDATE settings SET value = ?", JSON.stringify(value));

  write({ ...before, questions: { ...before.questions, mode: "nonsense" } });
  expect(reopened().questions).toMatchObject({
    screenQuestions: false,
    checkUnclear: "offer",
  });

  // Another broken section leaves this one as the person set it.
  const chosen = { ...before.questions, screenQuestions: true };
  write({ ...before, questions: chosen, capture: "nonsense" });
  expect(reopened().questions).toEqual(chosen);

  edit("UPDATE settings SET value = ?", "{ not json");
  expect(reopened().questions.screenQuestions).toBe(false);
});

/** The file as the version before the newest one left it. */
function beforeNewest() {
  reopened();
  const old = new DatabaseSync(filePath);
  old.exec("ALTER TABLE prep_turns DROP COLUMN stopped");
  const newest = versionOf(old);
  old.exec(`PRAGMA user_version = ${newest - 1}`);
  old.close();
  return newest;
}
const versionOf = (database: DatabaseSync) =>
  Number(database.prepare("PRAGMA user_version").get()?.user_version);
function storedVersion(file = filePath) {
  const database = new DatabaseSync(file, { readOnly: true });
  const version = versionOf(database);
  database.close();
  return version;
}

test("the file as it was before an update is kept for a month", () => {
  const backup = `${filePath}.before-update`;
  reopened();
  expect(existsSync(backup)).toBe(false);

  const newest = beforeNewest();
  reopened();
  expect(storedVersion(backup)).toBe(newest - 1);

  reopened();
  expect(existsSync(backup)).toBe(true);
  const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  utimesSync(backup, longAgo, longAgo);
  reopened();
  expect(existsSync(backup)).toBe(false);
});

test("it opens and updates when no copy can be made", () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const backup = `${filePath}.before-update`;
  const newest = beforeNewest();
  mkdirSync(path.join(backup, "in the way"), { recursive: true });
  reopened();
  expect(storedVersion()).toBe(newest);
  expect(existsSync(`${backup}.part`)).toBe(false);
  // Too old to keep, and still not removable.
  const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  utimesSync(backup, longAgo, longAgo);
  reopened();
});

test("an update that stops half-way leaves the file as it was", () => {
  const newest = beforeNewest();
  // Two steps behind, and the second of them can't be done.
  edit("ALTER TABLE turns DROP COLUMN is_update");
  edit("ALTER TABLE prep_turns ADD COLUMN stopped INTEGER");
  edit(`PRAGMA user_version = ${newest - 2}`);
  expect(reopened).toThrow("stopped");
  expect(storedVersion()).toBe(newest - 2);
  edit("ALTER TABLE prep_turns DROP COLUMN stopped");
  reopened();
  expect(storedVersion()).toBe(newest);
});
