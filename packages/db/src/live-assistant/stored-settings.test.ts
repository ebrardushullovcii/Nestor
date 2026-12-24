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

  const acknowledgedAt = "2026-12-01T10:00:00.000Z";
  const broken = { ...before.questions, mode: "nonsense" };
  write({ ...before, acknowledgedAt, questions: broken });
  expect(reopened().questions.screenQuestions).toBe(false);
  expect(reopened().ownSpeech).toMatchObject({ checkUnclear: false });

  // Another broken section leaves this one as the person set it.
  const chosen = { ...before.questions, screenQuestions: true };
  write({ ...before, questions: chosen, capture: "nonsense" });
  expect(reopened().questions).toEqual(chosen);

  edit("UPDATE settings SET value = ?", "{ not json");
  expect(reopened().questions.screenQuestions).toBe(false);
  expect(reopened().ownSpeech).toBe(false);
});

interface Saved {
  speechContext: object;
  questions: object;
}
test("what was chosen per kind of call holds until they answer, here and in an older Nestor", () => {
  reopened();
  const stored = () => {
    const database = new DatabaseSync(filePath, { readOnly: true });
    const row = database.prepare("SELECT value FROM settings").get();
    database.close();
    return JSON.parse(String(row?.value)) as Saved;
  };
  const save = (change: object) => {
    const store = createLiveAssistantStore({ filePath });
    store.writeSettings({ ...store.readSettings(), ...change });
    store.close();
  };
  const from = (speechContext: object | undefined, checkUnclear?: string) => {
    save({ acknowledgedAt: "2026-12-01T10:00:00.000Z" });
    const questions = { ...stored().questions, checkUnclear };
    const old = { ...stored(), speechContext, questions };
    edit("UPDATE settings SET value = ?", JSON.stringify(old));
    return reopened().ownSpeech;
  };
  const both = { interviews: true, general: true };
  const none = { interviews: false, general: false };
  const usual = { interviews: false, general: true };
  // Before the first call nobody agreed to it, so an older one doesn't send it.
  save({ keepPictures: "week" });
  expect(stored().speechContext).toEqual(usual);
  expect(reopened().ownSpeech).toBe(true);

  // Nothing changes for them, so nothing is asked.
  expect(from(both, "on")).toBe(true);
  expect(from(none, "on")).toBe(false);
  expect(from(undefined)).toEqual({ ...usual, checkUnclear: true });
  for (const check of ["off", "offer"])
    expect(from(both, check)).toEqual({ ...both, checkUnclear: false });

  // Saving something else changes none of it, for either version.
  expect(from(usual, "off")).toEqual({ ...usual, checkUnclear: false });
  save({ afterCall: "every" });
  expect(reopened().ownSpeech).toEqual({ ...usual, checkUnclear: false });
  expect(stored()).toMatchObject({
    speechContext: usual,
    questions: { checkUnclear: "off" },
  });
  save({ ownSpeech: false });
  expect(reopened().ownSpeech).toBe(false);
  expect(stored().speechContext).toEqual(none);
});

/** The file as the version before the newest one left it. */
function beforeNewest() {
  reopened();
  const old = new DatabaseSync(filePath);
  old.exec("ALTER TABLE sessions DROP COLUMN sources");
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
  edit("DROP TABLE call_reviews");
  edit("DROP TABLE call_pictures");
  edit("ALTER TABLE sessions ADD COLUMN sources TEXT");
  edit(`PRAGMA user_version = ${newest - 2}`);
  expect(reopened).toThrow("sources");
  expect(storedVersion()).toBe(newest - 2);
  edit("ALTER TABLE sessions DROP COLUMN sources");
  reopened();
  expect(storedVersion()).toBe(newest);
});

test("settings from before the text size keep the popup as it was", () => {
  const store = createLiveAssistantStore({ filePath });
  const { popup, ...before } = store.readSettings();
  store.writeSettings({ ...before, popup });
  store.close();
  const { textSize, ...older } = { ...popup, opacity: 40 };
  expect(textSize).toBe(100);
  edit(
    "UPDATE settings SET value = ?",
    JSON.stringify({ ...before, popup: older }),
  );
  expect(reopened().popup).toEqual({ ...older, textSize: 100 });
});
