import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createLiveAssistantStore } from "./live-assistant-store";

test("what was set for calls to come outlasts a restart, except for rounds that are gone", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-test-plans-"));
  const open = () =>
    createLiveAssistantStore({ filePath: path.join(folder, "test.sqlite") });
  const job = { id: 7, company: "Example", title: "Engineer" };
  const rounds = [{ id: "added", job, name: "Second talk" }];
  const off = { posting: false, resume: false, context: " Notes " };
  try {
    const before = open();
    expect(before.plans.read(new Set())).toEqual({ calls: {}, rounds: [] });
    before.plans.save({
      calls: { "7:1": off, "9:2": off, added: { prep: false }, "": { job } },
      rounds,
    });
    before.close();
    const after = open();
    expect(after.plans.read(new Set(["7:1"]))).toEqual({
      calls: { "7:1": off, added: { prep: false }, "": { job } },
      rounds,
    });
    after.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
