import type { JobSearchStatus } from "@nestor/contracts";
import { JobSearchSettingsSchema } from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import { lastSearchLine, lastSearchLines } from "./search-panel";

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
