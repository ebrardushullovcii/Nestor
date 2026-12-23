import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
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

test("the file as it was before an update is kept for a month", () => {
  const backup = `${filePath}.before-update`;
  reopened();
  expect(existsSync(backup)).toBe(false);

  // As the version before the newest one left it.
  const old = new DatabaseSync(filePath);
  old.exec("ALTER TABLE turns DROP COLUMN is_update");
  const { user_version: version } = old
    .prepare("PRAGMA user_version")
    .get() as { user_version: number };
  old.exec(`PRAGMA user_version = ${version - 1}`);
  old.close();
  reopened();
  const kept = new DatabaseSync(backup, { readOnly: true });
  expect(kept.prepare("PRAGMA user_version").get()).toEqual({
    user_version: version - 1,
  });
  kept.close();

  reopened();
  expect(existsSync(backup)).toBe(true);
  const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  utimesSync(backup, longAgo, longAgo);
  reopened();
  expect(existsSync(backup)).toBe(false);
});
