import { expect, test } from "vitest";
import { openJobStore, createJobSitesStore } from "./job-store";

test("source-health counts use enabled site rows and their current health", () => {
  const store = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(store);
    sites.add({
      text: "https://healthy.example.test/jobs\nhttps://blocked.example.test/jobs\nhttps://disabled.example.test/jobs",
    });
    const rows = sites.list().rows;
    sites.record(rows.find((row) => row.url.includes("blocked"))!.id, {
      health: "needs_sign_in",
    });
    sites.update({
      id: rows.find((row) => row.url.includes("disabled"))!.id,
      enabled: false,
    });
    expect(sites.healthCounts()).toEqual({
      total: 2,
      healthy: 1,
      needsAttention: 1,
      running: 0,
    });
  } finally {
    store.close();
  }
});

test("bulk add explains duplicates and invalid entries; editing a site touches only that site", () => {
  const store = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(store);
    const added = sites.add({
      text: "https://jobs.example.test/one#jobs\nhttps://jobs.example.test/one\nnot a site\nhttps://jobs.example.test/two",
    });
    expect(added).toMatchObject({
      added: 2,
      duplicates: 1,
      duplicateUrls: ["https://jobs.example.test/one"],
      invalid: ["not a site"],
    });
    expect(sites.add({ text: "https://jobs.example.test/one" })).toMatchObject({
      added: 0,
      duplicates: 1,
      duplicateUrls: ["https://jobs.example.test/one"],
    });
    const before = sites.list();
    const first = before.rows.find((site) => site.url.endsWith("/one"))!;
    const other = before.rows.find((site) => site.url.endsWith("/two"))!;
    expect(
      sites.update({ id: first.id, enabled: false, label: "My employer" }),
    ).toMatchObject({ enabled: false, label: "My employer" });
    expect(sites.get(other.id)).toEqual(other);
    expect(
      sites.list({ filter: "disabled" }).rows.map((site) => site.id),
    ).toEqual([first.id]);
    expect(
      sites.list({ text: "employer" }).rows.map((site) => site.id),
    ).toEqual([first.id]);
    expect(sites.list({ text: "https://jobs.example.test/two" }).rows).toEqual([
      other,
    ]);
    expect(() => sites.update({ id: first.id, url: other.url })).toThrow(
      "already in your list",
    );
    expect(sites.remove(first.id)).toBe(true);
    expect(sites.enabled()).toEqual([other]);
  } finally {
    store.close();
  }
});

test("900 sites are read one indexed page at a time without loading a profile", () => {
  const store = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(store);
    expect(
      sites.add({
        text: Array.from(
          { length: 900 },
          (_, index) =>
            `https://board-${String(index).padStart(3, "0")}.example.test/jobs`,
        ).join("\n"),
      }).added,
    ).toBe(900);
    const first = sites.list();
    expect(first.rows).toHaveLength(25);
    expect(first.counts).toEqual({
      all: 900,
      enabled: 900,
      disabled: 0,
      needs_attention: 0,
    });
    const second = sites.list({ cursor: first.nextCursor });
    expect(second.rows).toHaveLength(25);
    expect(
      second.rows.some((site) =>
        first.rows.some((seen) => seen.id === site.id),
      ),
    ).toBe(false);
    expect(
      sites.list({ text: "board-899" }).rows.map((site) => site.url),
    ).toEqual(["https://board-899.example.test/jobs"]);
  } finally {
    store.close();
  }
});

test("each site edit has its own persisted Undo, with later edits and reused URLs protected", () => {
  const store = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(store);
    sites.add({ text: "http://127.0.0.1/board/\nhttp://127.0.0.1/lever/" });
    const addition = sites.takeUndo();
    const [first, second] = sites.list().rows;
    sites.setEnabled({ selection: { all: true, except: [] }, enabled: false });
    const switching = sites.takeUndo();
    sites.update({ id: first!.id, label: "Later name" });
    const rename = sites.takeUndo();
    // A newly created store instance reads the same persisted journal.
    const reopened = createJobSitesStore(store);
    expect(reopened.undo(switching.undoId!)).toEqual({
      changed: 2,
      skipped: 0,
    });
    expect(sites.get(first!.id)).toMatchObject({
      enabled: true,
      label: "Later name",
    });
    expect(sites.get(second!.id)?.enabled).toBe(true);
    sites.remove(second!.id);
    const removal = sites.takeUndo();
    sites.add({ text: second!.url });
    expect(reopened.undo(removal.undoId!)).toEqual({ changed: 0, skipped: 1 });
    expect(reopened.undo(addition.undoId!)).toEqual({ changed: 0, skipped: 2 });
    expect(reopened.undo(rename.undoId!)).toEqual({ changed: 1, skipped: 0 });
    expect(sites.list().total).toBe(2);
  } finally {
    store.close();
  }
});

test("bulk add preserves commas inside an address and still separates explicit URL lists", () => {
  const store = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(store),
      url =
        "https://jobs.example.test/search/engineer,3,8?places=Berlin,London";
    const result = sites.add({
      text:
        url +
        ", https://other.example.test/jobs\nhttps://third.example.test/jobs",
    });
    expect(result).toMatchObject({ added: 3, invalid: [] });
    expect(sites.list().rows.map((row) => row.url)).toContain(url);
    expect(sites.add({ text: url }).duplicateUrls).toEqual([url]);
    expect(sites.list().counts.all).toBe(3);
  } finally {
    store.close();
  }
});

test("batchManage adds sites idempotently with provenance, dedupes trailing slashes, and supports atomic Undo and batch removal", () => {
  const store = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(store);
    sites.add({ text: "https://boards.greenhouse.io/existing/" });
    const existingSite = sites.list().rows[0]!;
    expect(existingSite).toMatchObject({
      addedBy: "user",
      batchId: null,
      addedReason: null,
      addedRequestSummary: null,
    });

    const firstBatch = sites.batchManage({
      action: "add",
      batchId: "batch_ai_remote_1",
      requestSummary: "Remote TypeScript & AI boards",
      sources: [
        {
          url: "https://boards.greenhouse.io/existing",
          label: "Existing Co",
          reason: "Already added without trailing slash",
        },
        {
          url: "https://jobs.ashbyhq.com/acme",
          label: "Acme AI",
          reason: "Strong TypeScript & AI openings",
          region: "Remote EU",
          provider: "ashby",
        },
        {
          url: "https://jobs.ashbyhq.com/acme/",
          label: "Acme AI Duplicate In Same Call",
        },
        {
          url: "https://careers.example.test/jobs",
          label: "Example Careers",
          region: "Berlin",
        },
        {
          url: "not a valid url",
        },
      ],
    });
    const addUndo = sites.takeUndo();

    expect(firstBatch.batchId).toBe("batch_ai_remote_1");
    expect(firstBatch.added).toHaveLength(2);
    expect(firstBatch.added[0]).toMatchObject({
      label: "Acme AI",
      url: "https://jobs.ashbyhq.com/acme",
      provider: "ashby",
      addedBy: "assistant",
      batchId: "batch_ai_remote_1",
      reason: "Strong TypeScript & AI openings",
      region: "Remote EU",
    });
    expect(firstBatch.skippedDuplicates).toHaveLength(2);
    expect(firstBatch.skippedDuplicates[0]).toMatchObject({
      canonicalUrl: "https://boards.greenhouse.io/existing",
      existingId: existingSite.id,
    });
    expect(firstBatch.invalid).toEqual(["not a valid url"]);
    expect(typeof addUndo.undoId).toBe("number");
    expect(addUndo.undoCount).toBe(2);

    const storedAshby = sites.get(firstBatch.added[0]!.id)!;
    expect(storedAshby).toMatchObject({
      label: "Acme AI",
      provider: "ashby",
      addedBy: "assistant",
      batchId: "batch_ai_remote_1",
      addedReason: "Strong TypeScript & AI openings (Remote EU)",
      addedRequestSummary: "Remote TypeScript & AI boards",
    });

    // Existing user-added row stayed untouched.
    expect(sites.get(existingSite.id)).toEqual(existingSite);

    // Re-running the same batch is completely idempotent and records no Undo.
    const repeat = sites.batchManage({
      action: "add",
      batchId: "batch_ai_remote_1",
      sources: [
        { url: "https://jobs.ashbyhq.com/acme", label: "Acme AI" },
        { url: "https://careers.example.test/jobs", label: "Example Careers" },
      ],
    });
    expect(repeat.added).toEqual([]);
    expect(repeat.skippedDuplicates).toHaveLength(2);
    expect(sites.takeUndo()).toEqual({ undoId: null, undoCount: 0 });

    // Undo batch removes both assistant-added sites cleanly.
    expect(sites.undo(addUndo.undoId!)).toEqual({ changed: 2, skipped: 0 });
    expect(sites.counts().all).toBe(1);
    expect(sites.get(existingSite.id)?.url).toBe(
      "https://boards.greenhouse.io/existing/",
    );

    // Re-add and remove whole batch by batchId, then Undo removal to restore them.
    const secondBatch = sites.batchManage({
      action: "add",
      batchId: "batch_remove_test",
      sources: [
        {
          url: "https://jobs.lever.co/alpha",
          label: "Alpha",
          provider: "lever",
        },
        { url: "https://jobs.lever.co/beta", label: "Beta", provider: "lever" },
      ],
    });
    expect(secondBatch.added).toHaveLength(2);

    const removedByBatch = sites.batchManage({
      action: "remove",
      batchId: "batch_remove_test",
      sources: [],
    });
    const removeUndo = sites.takeUndo();
    expect(removedByBatch.removed.map((row) => row.label)).toEqual([
      "Alpha",
      "Beta",
    ]);
    expect(sites.counts().all).toBe(1);

    // Idempotent second remove does nothing.
    expect(
      sites.batchManage({
        action: "remove",
        batchId: "batch_remove_test",
        sources: [],
      }).removed,
    ).toEqual([]);

    // Undo removal restores both rows with provenance intact.
    expect(sites.undo(removeUndo.undoId!)).toEqual({ changed: 2, skipped: 0 });
    expect(sites.counts().all).toBe(3);
    expect(sites.list({ text: "Alpha" }).rows[0]).toMatchObject({
      label: "Alpha",
      provider: "lever",
      addedBy: "assistant",
      batchId: "batch_remove_test",
    });

    // Dedupes http vs https, www vs bare host, tracking query params, and path casing.
    const dupVariants = sites.batchManage({
      action: "add",
      batchId: "batch_variants",
      sources: [
        { url: "http://jobs.lever.co/alpha" },
        {
          url: "https://www.jobs.lever.co/Alpha/?utm_source=google&ref=search",
        },
      ],
    });
    expect(dupVariants.added).toEqual([]);
    expect(dupVariants.skippedDuplicates).toHaveLength(2);

    // Removing with both sources and batchId only removes matching sites in that batch.
    const scopedRemove = sites.batchManage({
      action: "remove",
      batchId: "other_batch",
      sources: [{ url: "https://jobs.lever.co/alpha" }],
    });
    expect(scopedRemove.removed).toEqual([]);
    expect(sites.counts().all).toBe(3);
  } finally {
    store.close();
  }
});

test("undoing newly added sites still succeeds after search runner updates runtime metadata, while user edits stay protected", () => {
  const store = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(store);
    const added = sites.batchManage({
      action: "add",
      batchId: "batch_search_meta",
      sources: [
        { url: "https://boards.greenhouse.io/searched", label: "Searched Co" },
        { url: "https://jobs.ashbyhq.com/renamed", label: "Renamed Co" },
      ],
    });
    const undoToken = sites.takeUndo();
    const [searchedSite, renamedSite] = added.added;

    // Simulate search runner updating runtime-only metadata on searchedSite.
    sites.record(searchedSite!.id, {
      health: "healthy",
      lane: "http",
      provider: "greenhouse",
      signInState: "not_required",
      lastSearchedAt: "2026-12-09T18:00:00.000Z",
    });
    // Simulate person editing a user-owned field on renamedSite.
    sites.update({ id: renamedSite!.id, label: "My Custom Label" });

    // Searched-only site undoes cleanly; user-edited site is protected.
    expect(sites.undo(undoToken.undoId!)).toEqual({ changed: 1, skipped: 1 });
    expect(sites.get(searchedSite!.id)).toBeNull();
    expect(sites.get(renamedSite!.id)?.label).toBe("My Custom Label");
  } finally {
    store.close();
  }
});
