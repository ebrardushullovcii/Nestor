import type { LiveImageInput, LiveTurn } from "@nestor/contracts";
import { createLiveAssistantStore } from "@nestor/db";
import {
  createLiveAssistant,
  type PictureFile,
  type PictureFiles,
} from "@nestor/live-assistant";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { pictureFiles } from "./picture-files";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-12-01T10:00:00.000Z");
const same = (image: LiveImageInput) => image;
const image = (name: string, ...bytes: number[]): LiveImageInput => ({
  name: `${name}.png`,
  mimeType: "image/png",
  bytes: new Uint8Array(bytes),
});

let home: string;
let now: number;
let close: () => void;
const pictures = () => path.join(home, "call-pictures");

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "nestor-pictures-"));
  now = START;
  close = () => undefined;
  vi.spyOn(console, "warn").mockReturnValue(undefined);
  vi.spyOn(console, "error").mockReturnValue(undefined);
});
afterEach(() => {
  close();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

/** Nestor as it starts, with the files and rows an earlier start left. */
function open(
  change: (files: PictureFiles) => Partial<PictureFiles> = () => ({}),
) {
  close();
  const store = createLiveAssistantStore({
    filePath: path.join(home, "live-assistant.sqlite"),
  });
  const files = pictureFiles(pictures(), same);
  const core = createLiveAssistant({
    store,
    pictures: { ...files, ...change(files) },
    clock: () => now,
    routes: {
      transcription: () => ({ ready: false, detail: null, engine: null }),
      answer: () => ({ ready: false, detail: null, model: null }),
    } as never,
    captureScreen: () => Promise.reject(new Error("No screen.")),
  });
  const { pictures: saved } = core;
  if (!saved) throw new Error("No pictures.");
  close = () => {
    core.shutdown();
    close = () => undefined;
  };
  /** A finished call whose one question went out with these. */
  const call = (...sent: LiveImageInput[]) => {
    const sessionId = crypto.randomUUID();
    store.insertSession({
      ...{ id: sessionId, status: "ended", title: "Call", context: "" },
      ...{ startedAt: iso(), endedAt: iso(), lineCount: 0, turnCount: 1 },
    });
    saved.save({ id: "turn", sessionId } as LiveTurn, sent);
    return { sessionId, rows: () => store.pictures.ofCall(sessionId) };
  };
  const only = (made: ReturnType<typeof call>) => {
    const [row] = made.rows();
    if (!row) throw new Error("Nothing was saved.");
    return row;
  };
  return { core, store, saved, call, only };
}
const iso = () => new Date(now).toISOString();
const filesOf = (sessionId: string) => {
  const folder = path.join(pictures(), sessionId);
  return existsSync(folder) ? readdirSync(folder) : [];
};

test("a picture is written once per question, for this person only, and read back", () => {
  const { call, saved, only } = open();
  const made = call(image("a", 1, 2, 3), image("copy", 1, 2, 3), image("b", 4));
  expect(made.rows().map(({ name }) => name)).toEqual(["a.png", "b.png"]);
  const row = only(made);
  expect(filesOf(made.sessionId)).toHaveLength(2);
  expect(saved.read(row.id)).toEqual(image("a", 1, 2, 3));
  expect(saved.used()).toEqual({ count: 2, bytes: 4 });
  if (process.platform === "win32") return;
  const folder = path.join(pictures(), made.sessionId);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(statSync(path.join(folder, `${row.id}.png`)).mode & 0o777).toBe(0o600);
});

test("7 days after the call its pictures go, except the kept ones, and what they showed stays", () => {
  const { call, saved, store, only } = open();
  const made = call(image("a", 1), image("b", 2));
  const [a, b] = made.rows();
  store.pictures.describe(a!.id, "a login form");
  saved.keep({ id: b!.id, kept: true });
  now = START + 7 * DAY;
  saved.clean();
  expect(filesOf(made.sessionId)).toHaveLength(2);

  now += 1;
  saved.clean();
  expect(only(made)).toMatchObject({ gone: true, shows: "a login form" });
  expect(saved.read(a!.id)).toBeNull();
  expect(filesOf(made.sessionId)).toEqual([`${b!.id}.png`]);
  expect(() => saved.keep({ id: a!.id, kept: true })).toThrow("deleted");
});

test("an open call and the other choices keep theirs, and with “Don’t keep” nothing is written", () => {
  const { call, core, saved, store } = open();
  const made = call(image("a", 1));
  const { id } = core.startSession({} as never);
  saved.save({ id: "turn", sessionId: id } as LiveTurn, [image("b", 2)]);
  now += 30 * DAY;
  core.updateSettings({ keepPictures: "call" });
  saved.clean();
  expect(filesOf(made.sessionId)).toHaveLength(1);
  core.updateSettings({ keepPictures: "never" });
  saved.clean();
  expect(filesOf(made.sessionId)).toHaveLength(1);
  expect(call(image("c", 3)).rows()).toEqual([]);
  core.updateSettings({ keepPictures: "week" });
  saved.clean();
  expect(filesOf(made.sessionId)).toEqual([]);
  expect(store.pictures.left().map(({ name }) => name)).toEqual(["b.png"]);
});

test("a deleted call, one deleted picture, and all of them", () => {
  const { call, core, saved, only } = open();
  const first = call(image("a", 1));
  const second = call(image("b", 2), image("c", 3));
  const third = call(image("d", 4));
  core.deleteSession(first.sessionId);
  expect(readdirSync(pictures())).not.toContain(first.sessionId);
  expect(first.rows()).toEqual([]);

  saved.remove(only(second).id);
  expect(filesOf(second.sessionId)).toHaveLength(1);
  saved.keep({ id: only(third).id, kept: true });
  saved.removeAll();
  expect(readdirSync(pictures())).toEqual([]);
  expect(saved.used()).toEqual({ count: 0, bytes: 0 });
  expect(second.rows().every(({ gone }) => gone)).toBe(true);
});

test("the next start removes what a crash left, and nothing that isn’t Nestor’s", () => {
  const first = open();
  const made = first.call(image("a", 1), image("b", 2));
  const [a, b] = made.rows();
  close();
  const folder = path.join(pictures(), made.sessionId);
  const lost = path.join(pictures(), crypto.randomUUID());
  mkdirSync(lost);
  writeFileSync(path.join(lost, `${crypto.randomUUID()}.jpg`), "x");
  writeFileSync(path.join(folder, `${crypto.randomUUID()}.jpg.part`), "x");
  writeFileSync(path.join(folder, `${crypto.randomUUID()}.png`), "x");
  writeFileSync(path.join(folder, "my own.png"), "x");
  mkdirSync(path.join(pictures(), "my folder"));
  rmSync(path.join(folder, `${a!.id}.png`));

  const { store } = open();
  expect(readdirSync(pictures()).sort()).toEqual(
    [made.sessionId, "my folder"].sort(),
  );
  expect(filesOf(made.sessionId).sort()).toEqual(
    [`${b!.id}.png`, "my own.png"].sort(),
  );
  expect(store.pictures.ofCall(made.sessionId)).toMatchObject([
    { id: a!.id, gone: true },
    { id: b!.id, gone: false },
  ]);
});

test("a file in use goes the next time, and a full disk is told once", () => {
  let broken = true;
  const failing = <T>(run: () => T) => {
    if (broken) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return run();
  };
  const { call, core, saved } = open((files) => ({
    remove: (file) => failing(() => files.remove(file)),
    write: (place, sent) =>
      sent.name === "full.png"
        ? failing(() => files.write(place, sent))
        : files.write(place, sent),
  }));
  const problems: unknown[] = [];
  core.subscribe((event) => event.type === "problem" && problems.push(event));
  const made = call(image("a", 1));
  saved.remove(made.rows()[0]!.id);
  expect(made.rows()).toMatchObject([{ gone: true }]);
  expect(filesOf(made.sessionId)).toHaveLength(1);
  saved.clean();
  expect(filesOf(made.sessionId)).toEqual([]);

  expect(call(image("full", 1)).rows()).toEqual([]);
  expect(call(image("full", 1)).rows()).toEqual([]);
  expect(problems).toHaveLength(1);
  broken = false;
  expect(call(image("full", 1)).rows()).toHaveLength(1);
});

test("a folder that can’t be read right now loses no picture", () => {
  if (process.platform === "win32") return;
  const { call, saved } = open();
  const made = call(image("a", 1));
  const folder = path.join(pictures(), made.sessionId);
  chmodSync(folder, 0o000);
  saved.clean();
  chmodSync(folder, 0o700);
  expect(made.rows()).toMatchObject([{ gone: false }]);
});

test("no id leaves the folder", () => {
  const files = pictureFiles(pictures(), same);
  const outside = path.join(home, "outside.png");
  writeFileSync(outside, "x");
  const good = crypto.randomUUID();
  for (const bad of [
    "..",
    "../..",
    "outside",
    `../${good}`,
    "/tmp",
    "",
    "a\\b",
  ]) {
    const file = (change: Partial<PictureFile>): PictureFile => ({
      ...{ id: good, sessionId: good, mimeType: "image/png" },
      ...change,
    });
    expect(() => files.write(file({ id: bad }), image("a", 1))).toThrow();
    expect(() =>
      files.write(file({ sessionId: bad }), image("a", 1)),
    ).toThrow();
    expect(() => files.remove(file({ id: bad }))).toThrow();
    expect(() => files.removeCall(bad)).toThrow();
    expect(files.read(file({ id: bad }))).toBeNull();
  }
  expect(existsSync(outside)).toBe(true);
});
