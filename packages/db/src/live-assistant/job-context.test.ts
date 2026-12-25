import { LiveSourceDefaults, LiveSourcesFor } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { createLiveAssistantStore } from "./live-assistant-store";

test("live context only reads bounded saved data for this exact job", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-test-memory-"));
  const store = createLiveAssistantStore({
    filePath: path.join(folder, "test.sqlite"),
  });
  const job = { id: 7, company: "Example", title: "Engineer" };
  try {
    const jobs = [
      ...Array.from({ length: 7 }, () => job),
      { ...job, company: "Another" },
      { ...job, title: "Director" },
      { ...job, id: 8 },
    ];
    for (const [i, role] of jobs.entries()) {
      const id = String(i),
        at = new Date(1000 * i).toISOString();
      store.insertSession({
        id,
        job: role,
        title: "Round",
        status: "ended",
        startedAt: at,
        endedAt: at,
        context: "secret",
        lineCount: 0,
        turnCount: 0,
      });
      store.saveSummary(id, "Summary " + id, null);
      store.prepChat.append(role, { question: "Q" + id, answer: id });
    }
    expect(store.previousSummaries(job).map((row) => row.summary)).toEqual([
      "Summary 4",
      "Summary 5",
      "Summary 6",
    ]);
    expect(store.prepChat.recent(job).map((row) => row.answer)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
    ]);
    store.linkJob("6", undefined);
    expect(store.previousSummaries(job).map((row) => row.summary)).toEqual([
      "Summary 3",
      "Summary 4",
      "Summary 5",
    ]);
    expect(store.prepChat.list(job)).toHaveLength(7);

    store.linkJob("6", job, "7:12");
    expect(store.getSession("6")?.roundKey).toBe("7:12");
    expect(store.completedRounds()).toEqual(new Set(["7:12"]));
    store.linkJob("6", undefined, "7:12");
    expect(store.getSession("6")?.roundKey).toBeUndefined();

    // What a call could use stays with it, and is unknown for an older one.
    const used = { ...LiveSourceDefaults(true), resume: false };
    store.sources.save("6", used);
    store.linkJob("6", job);
    expect(store.sources.read("6")).toEqual(used);
    expect(store.sources.read("5")).toBeUndefined();

    // A call from before "My projects" had none. Its job, once linked again, offers them.
    const none = { posting: false, resume: false, summaries: false };
    const withJob = { posting: true, resume: false, summaries: true };
    const older = { ...none, prep: true, examples: false, withJob };
    const file = new DatabaseSync(path.join(folder, "test.sqlite"));
    file
      .prepare("UPDATE sessions SET sources=? WHERE id=?")
      .run(JSON.stringify(older), "5");
    file.close();
    const read = store.sources.read("5")!;
    expect(read.projects).toBe(false);
    expect(LiveSourcesFor(read, { before: false, now: true })).toMatchObject({
      ...withJob,
      projects: true,
    });
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
