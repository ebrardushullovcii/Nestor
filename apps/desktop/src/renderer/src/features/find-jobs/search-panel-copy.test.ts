import type { JobSearchStatus } from "@nestor/contracts";
import { JobSearchSettingsSchema } from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import {
  continueReadingTooltip,
  lastSearchLine,
  lastSearchLines,
} from "./search-panel";

function status(search: {
  added: number;
  merged: number;
  alreadySaved?: number;
}): JobSearchStatus {
  return {
    search: {
      id: "s1",
      state: "done",
      settings: JobSearchSettingsSchema.parse({}),
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      sourcesTotal: 3,
      sourcesDone: 3,
      found: 10,
      scored: 0,
      error: null,
      ...search,
    },
    sources: [],
    progress: null,
    sourceRevision: 0,
  };
}

describe("the last search line", () => {
  it("shows unfinished work after stopping before the first site responds, even in a narrow panel", () => {
    const stopped = status({ added: 0, merged: 0 });
    if (!stopped.search) throw new Error("missing fixture");
    stopped.search.state = "stopped";
    stopped.search.sourcesDone = 0;
    const lines = lastSearchLines(stopped);
    expect(lines[0]).toContain("3 sites unfinished");
    for (const line of lines) {
      expect(line).toMatch(/stopped/i);
      expect(line).not.toContain("nothing new");
    }
    stopped.search.sourcesDone = 2;
    stopped.search.added = 4;
    expect(lastSearchLine(stopped)).toMatch(/4 new jobs.*1 site unfinished/);
  });

  it.each(["failed", "needsYou", "partial"] as const)(
    "keeps an incomplete %s search distinct from a successful empty search at every width",
    (reason) => {
      const run = status({ added: 0, merged: 0 });
      expect(lastSearchLine(run)).toContain("nothing new");
      run.progress = {
        httpQueued: 0,
        httpActive: 0,
        browserQueued: 0,
        browserActive: 0,
        processing: 0,
        fitQueued: 0,
        fitActive: 0,
        needsYou: 0,
        failed: 0,
        partial: 0,
      };
      run.progress[reason] = 1;
      const lines = lastSearchLines(run);
      expect(lines.join(" ")).not.toMatch(/nothing new|Searched today/);
      expect(lines[0]).toMatch(/could not be read|needs you|more to read/);
    },
  );

  it.each([
    [
      1,
      14,
      "0 new jobs, 14 already saved. Merged 1 duplicate sighting.",
      "1 updated",
    ],
    [0, 14, "0 new jobs, 14 already saved.", "14 already saved"],
  ] as const)(
    "reports %i updates and %i saved matches at both line widths",
    (merged, alreadySaved, full, compact) => {
      const lines = lastSearchLines(status({ added: 0, merged, alreadySaved }));
      expect(lines).toContain(`Last search today: ${full}`);
      expect(lines).toContain(`Last search today: ${compact}.`);
      expect(lines.join(" ")).not.toContain("nothing new");
    },
  );
  it("makes counts and nouns agree", () => {
    expect(lastSearchLine(status({ added: 1, merged: 1 }))).toBe(
      "Last search today: 1 new job. Merged 1 duplicate sighting.",
    );
    expect(
      lastSearchLine(status({ added: 14, merged: 2, alreadySaved: 1 })),
    ).toBe(
      "Last search today: 14 new jobs, 1 already saved. Merged 2 duplicate sightings.",
    );
  });

  it("counts a previously saved job once in the outcome when it was also merged", () => {
    expect(
      lastSearchLine(status({ added: 6, merged: 1, alreadySaved: 1 })),
    ).toBe(
      "Last search today: 6 new jobs, 1 already saved. Merged 1 duplicate sighting.",
    );
  });
});

describe("continueReadingTooltip", () => {
  it("lists unfinished site names from the last search and caps overflow cleanly", () => {
    const run = status({ added: 4, merged: 0 });
    run.sources = [
      {
        sourceId: "1",
        label: "Greenhouse",
        state: "partial",
        found: 20,
        added: 2,
        hidden: 0,
        message: null,
      },
      {
        sourceId: "2",
        label: "Lever",
        state: "failed",
        found: 0,
        added: 0,
        hidden: 0,
        message: "Timed out",
      },
      {
        sourceId: "3",
        label: "Ashby",
        state: "done",
        found: 10,
        added: 2,
        hidden: 0,
        message: null,
      },
    ];
    run.progress = {
      httpQueued: 0,
      httpActive: 0,
      browserQueued: 0,
      browserActive: 0,
      processing: 0,
      fitQueued: 0,
      fitActive: 0,
      needsYou: 0,
      failed: 1,
      partial: 4,
    };

    expect(continueReadingTooltip(run, false)).toBe(
      "Finish reading 5 sites from the last search: Greenhouse, Lever, and 3 more",
    );
  });

  it("explains unfinished count clearly when source names are unavailable and blocks while Daily run is active", () => {
    const run = status({ added: 0, merged: 0 });
    run.progress = {
      httpQueued: 0,
      httpActive: 0,
      browserQueued: 0,
      browserActive: 0,
      processing: 0,
      fitQueued: 0,
      fitActive: 0,
      needsYou: 0,
      failed: 0,
      partial: 5,
    };

    expect(continueReadingTooltip(run, false)).toBe(
      "Finish reading 5 sites that didn't complete in the last search",
    );
    expect(continueReadingTooltip(run, true)).toBe(
      "Daily run is active — wait for it to finish or stop it first",
    );
  });
});
