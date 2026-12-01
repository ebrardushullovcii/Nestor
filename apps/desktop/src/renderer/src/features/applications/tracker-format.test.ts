import { describe, expect, it } from "vitest";

import {
  describeNext,
  describeSince,
  describeStatus,
  WORK_HINT,
} from "./tracker-format";

describe("tracker-format blocked handoff copy", () => {
  it("explains that a blocked application is waiting in Needs you with the link and resume file", () => {
    expect(WORK_HINT.blocked).toContain("Needs you");
    expect(WORK_HINT.blocked).toMatch(/application link/i);
    expect(WORK_HINT.blocked).toMatch(/resume file/i);
    expect(WORK_HINT.blocked).toMatch(/finish in your browser/i);
  });

  it("keeps the Blocked badge label and date line while pointing the next step at Needs you", () => {
    expect(describeStatus({ status: "applying", work: "blocked" })).toEqual({
      label: "Blocked",
      tone: "warning",
    });
    expect(
      describeSince({
        status: "applying",
        work: "blocked",
        statusAt: "2026-11-02T10:00:00.000Z",
      }),
    ).toMatch(/^Blocked /u);
    expect(
      describeNext({
        status: "applying",
        work: "blocked",
        nextAt: null,
        nextTitle: null,
      }),
    ).toEqual({
      text: "Finish in your browser from Needs you",
      act: true,
    });
  });
});
